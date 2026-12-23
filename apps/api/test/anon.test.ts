/** CH125 Grupos anónimos de una comunidad (docs/CH125-COMUNIDADES-Y-RESPUESTAS.md). Lo primero: que no se sepa quién escribió. */
import { beforeAll, describe, expect, it } from 'vitest';
import type { AnonCommentDTO, AnonFeedDTO, AnonPostDTO, AnonReportDTO, AnonThreadDTO, CommunityDTO } from '@tiecoms/contracts';
import { boot, colleague, fails, live, localDb, mail, ok, settled, signup, type Actor } from './social-help.ts';

let ana: Actor, beto: Actor, caro: Actor, dani: Actor, eva: Actor, otto: Actor, all: Actor[], com: string;
const community = async (members: Actor[], name = 'Voces', rooms = [name]) => (await ok(ana, '/communities', { name, anonRooms: rooms.map((x) => ({ name: x })), memberIds: members.map((m) => m.id) })).id as string;
const roomsOf = async (id: string, a: Actor = ana) => (await ok<CommunityDTO>(a, `/communities/${id}`)).anon?.rooms ?? [];
beforeAll(async () => {
  ana = await signup('Ana');
  [beto, caro, dani, eva] = [await colleague(ana, 'Beto'), await colleague(ana, 'Caro'), await colleague(ana, 'Dani'), await colleague(ana, 'Eva')];
  otto = await signup('Otto');
  all = [ana, beto, caro, dani, eva];
  com = await community([beto, caro, dani, eva]);
});
const feed = (a: Actor, q = '', id = com) => ok<AnonFeedDTO>(a, `/communities/${id}/anon${q}`);
const thread = (a: Actor, id: string) => ok<AnonThreadDTO>(a, `/anon/posts/${id}`);
const post = async (a: Actor, title: string, extra: object = {}, id = com): Promise<AnonPostDTO> => (await ok(a, `/communities/${id}/anon/posts`, { title, ...extra })).post;
const comment = async (a: Actor, postId: string, body: string, parentId?: string): Promise<AnonCommentDTO> => (await ok(a, `/anon/posts/${postId}/comments`, { body, ...(parentId ? { parentId } : {}) })).comment;
const vote = (a: Actor, kind: 'posts' | 'comments', id: string, value: number) => ok(a, `/anon/${kind}/${id}/vote`, { value }, 'PUT');
const moderate = (a: Actor, kind: 'posts' | 'comments', id: string, action: string, extra: object = {}) => ok(a, `/anon/${kind}/${id}/moderate`, { action, ...extra });
/** Nada de lo que recibe otra persona dice quién fue. */
const hides = (seen: unknown, who: Actor) => { const s = JSON.stringify(seen); for (const x of [who.id, who.name, mail(who.name)]) expect(s).not.toContain(x); };

describe('nadie sabe quién escribió', () => {
  it('la publicación sale con un alias; ni la gente ni quien administra ve de quién es', async () => {
    await settled();
    const [a, c] = [await live(ana), await live(caro)];
    const p = await post(beto, '¿Por qué no nos avisan de los cambios de horario?', { body: 'Nos enteramos tarde', tag: 'concern' });
    expect(p).toMatchObject({ mine: true, tag: 'concern', score: 0, comments: 0, alias: { name: expect.stringMatching(/^\p{L}+/u) } });
    const mia = await comment(beto, p.id, 'Agrego: pasó dos veces este mes');
    for (const who of [ana, caro, dani, eva]) {
      const t = await thread(who, p.id);
      hides(t, beto);
      expect(t.post).toMatchObject({ mine: false, title: p.title, alias: { key: p.alias!.key } });
      expect(t.comments[0]).toMatchObject({ mine: false, op: true, alias: { key: mia.alias!.key } });
      hides(await feed(who), beto);
    }
    // En vivo llega qué cambió, no quién.
    for (const s of [a, c]) {
      const e = await s.wait((x) => x.type === 'anon.updated' && x.what === 'post');
      expect(e).toEqual({ type: 'anon.updated', communityId: com, roomId: p.roomId, postId: p.id, what: 'post', seq: p.seq });
      hides(s.events, beto);
      s.close();
    }
  });

  it('en la base, en los avisos y en la auditoría tampoco queda', async () => {
    if (!localDb) return;
    const { pool } = await import('../src/db.ts');
    const p = await post(dani, 'Una idea para la cafetería', { poll: { options: ['Más fruta', 'Más café'] } });
    await comment(eva, p.id, 'Apoyo');
    await vote(eva, 'posts', p.id, 1);
    await ok(eva, `/anon/posts/${p.id}/poll`, { optionIds: [p.poll!.options[0]!.id] }, 'PUT');
    await ok(eva, `/anon/posts/${p.id}/report`, { reason: 'Prueba' });
    await ok(eva, `/communities/${com}/anon/seen`, {});
    const dump = async (sql: string, args: unknown[] = []) => JSON.stringify((await pool.query(sql, args)).rows);
    for (const t of ['anon_rooms', 'anon_aliases', 'anon_posts', 'anon_comments', 'anon_votes', 'anon_reports', 'anon_mutes', 'anon_seen', 'anon_days']) for (const who of all) expect(await dump(`SELECT * FROM ${t}`)).not.toContain(who.id);
    expect(await dump('SELECT v.* FROM poll_votes v JOIN polls p ON p.id = v.poll_id WHERE p.post_id = $1', [p.id])).toBe('[]');
    const votes = await dump('SELECT v.* FROM poll_ballots v JOIN polls p ON p.id = v.poll_id WHERE p.post_id = $1', [p.id]);
    expect(votes).toContain('sealed');
    for (const x of [eva.id, ...p.poll!.options.map((o) => o.id)]) expect(votes).not.toContain(x);
    // Lo que se anuncia o se audita nunca junta a la persona con la publicación.
    for (const who of [dani, eva]) {
      expect(await dump(`SELECT payload FROM outbox WHERE payload::text LIKE '%' || $1 || '%' AND payload::text LIKE '%' || $2 || '%'`, [p.id, who.id])).toBe('[]');
      expect(await dump(`SELECT a.* FROM audit_events a WHERE a::text LIKE '%' || $1 || '%' AND a::text LIKE '%anon%'`, [who.id])).toBe('[]');
    }
    // «Hasta dónde leí» va por huella y no lleva hora.
    const { rows } = await pool.query("SELECT column_name FROM information_schema.columns WHERE table_name = 'anon_seen' ORDER BY 1");
    expect(rows.map((r) => r.column_name)).toEqual(['last_seq', 'reader_key', 'room_id']);
  });

  it('entrar a mirar no deja rastro: el alias queda asignado al escribir', async () => {
    const id = await community([beto, caro, dani, eva], 'Solo miro');
    const [room] = await roomsOf(id), look = async (a: Actor) => (await feed(a, `?room=${room!.id}`, id)).space.me!;
    const before = await look(beto);
    expect(await look(beto)).toEqual(before);
    if (localDb) {
      const { pool } = await import('../src/db.ts');
      expect((await pool.query('SELECT 1 FROM anon_aliases WHERE room_id = $1', [room!.id])).rowCount).toBe(0);
    }
    // El que se le mostraba es el que le queda.
    expect((await post(beto, 'Ahora sí escribo', {}, id)).alias).toEqual(before);
    expect(await look(beto)).toEqual(before);
  });

  it('el alias es el mismo en el grupo y otro en cualquier otro', async () => {
    const [p1, p2] = [await post(caro, 'Primera de Caro'), await post(caro, 'Segunda de Caro')];
    expect(p2.alias!.key).toBe(p1.alias!.key);
    expect((await feed(caro, `?room=${p1.roomId}`)).space.me).toEqual(p1.alias);
    const p3 = await post(dani, 'De otra persona');
    expect(p3.alias!.key).not.toBe(p1.alias!.key);
    expect(p3.alias!.name).not.toBe(p1.alias!.name);
    const otra = await community([beto, caro, dani, eva], 'Otra');
    const p4 = await post(caro, 'En otra comunidad', {}, otra);
    expect(p4.alias!.key).not.toBe(p1.alias!.key);
  });

  it('mientras alcancen, no hay dos personas con el mismo animal', async () => {
    const p = await post(beto, '¿Cuántos somos?');
    const mine = await Promise.all(all.map(async (a) => (await comment(a, p.id, 'Yo')).alias!.emoji));
    expect(new Set(mine).size).toBe(all.length);
  });

  it('alias de una sola vez: no se ata a lo demás que escribí, y quien abrió sigue siendo quien abrió', async () => {
    const fija = await post(caro, 'Con mi alias de siempre');
    const once = await post(caro, 'Esto es más delicado', { oneTime: true });
    expect(once.alias).toMatchObject({ emoji: '🎭', oneTime: true, name: expect.stringMatching(/^Anónimo \d+$/) });
    expect(once.alias!.key).not.toBe(fija.alias!.key);
    expect(once.mine).toBe(true);
    const c = await comment(caro, once.id, 'Agrego un dato');
    expect(c).toMatchObject({ op: true, mine: true, alias: { key: once.alias!.key } });
    // Otra más, otro alias; y en lo de otra persona uso el de siempre.
    expect((await post(caro, 'Otra delicada', { oneTime: true })).alias!.key).not.toBe(once.alias!.key);
    const deOtra = await post(dani, 'Tema de Dani');
    expect((await comment(caro, deOtra.id, 'Yo opino')).alias!.key).toBe(fija.alias!.key);
    const seen = await thread(dani, once.id);
    expect(JSON.stringify(seen)).not.toContain(fija.alias!.key);
    // «Las mías» las junta todas, solo para mí.
    const mias = (await feed(caro, '?mine=1&sort=new&limit=50')).posts;
    expect(mias.map((x) => x.id)).toEqual(expect.arrayContaining([fija.id, once.id, deOtra.id]));
    expect((await feed(eva, '?mine=1')).posts.map((x) => x.id)).not.toContain(once.id);
  });
});

describe('quién entra', () => {
  it('sin grupos anónimos no hay nada que ver; los abre y los cierra quien administra', async () => {
    const id = (await ok(ana, '/communities', { name: 'Sin anónimos', memberIds: [beto.id, caro.id, dani.id, eva.id] })).id;
    await fails(beto, 404, `/communities/${id}/anon`);
    await fails(beto, 403, `/communities/${id}/rooms`, { name: 'Confesiones' });
    const { roomId } = await ok(ana, `/communities/${id}/rooms`, { name: 'Confesiones', icon: '🤫', description: 'Lo que no se dice' });
    expect((await boot(beto)).workspaces.find((w) => w.id === id)!.community!.anon).toEqual({ rooms: [{ id: roomId, name: 'Confesiones', icon: '🤫', description: 'Lo que no se dice', unread: 0 }], unread: 0 });
    expect((await feed(beto, '', id)).space).toMatchObject({ roomId: null, me: null, missing: 0, canModerate: false, rooms: [{ id: roomId }] });
    expect((await feed(beto, '', id)).space.reports).toBeUndefined();
    const p = await post(beto, 'Ya se puede', {}, id);
    await fails(beto, 403, `/communities/${id}/rooms/${roomId}`, { name: 'Otra cosa' }, 'PATCH');
    await ok(ana, `/communities/${id}/rooms/${roomId}`, { name: 'Sin filtro', archived: true }, 'PATCH');
    await fails(beto, 404, `/anon/posts/${p.id}`);
    // Cerrarlo no borra: al abrirlo de nuevo, todo sigue ahí.
    await ok(ana, `/communities/${id}/rooms/${roomId}`, { archived: false }, 'PATCH');
    expect((await thread(caro, p.id)).post.title).toBe('Ya se puede');
    expect((await roomsOf(id))[0]).toMatchObject({ name: 'Sin filtro', icon: '🤫' });
  });

  it('varios grupos anónimos: en cada uno un alias distinto, y la portada los junta', async () => {
    const id = await community([beto, caro, dani, eva], 'Varios', ['Preguntas', 'Quejas']);
    const [preguntas, quejas] = (await roomsOf(id)).map((r) => r.id) as [string, string];
    await fails(beto, 400, `/communities/${id}/anon/posts`, { title: '¿Dónde publico?' });
    const [p, q] = [await post(beto, '¿Cuándo pagan la prima?', { roomId: preguntas }, id), await post(beto, 'Nunca hay café', { roomId: quejas }, id)];
    expect(p.alias!.key).not.toBe(q.alias!.key);
    expect([p.roomId, q.roomId, p.seq, q.seq]).toEqual([preguntas, quejas, 1, 1]);
    const [soloUno, todo] = [await feed(caro, `?room=${quejas}&sort=new`, id), await feed(caro, '?sort=new', id)];
    expect(soloUno.posts.map((x) => x.title)).toEqual(['Nunca hay café']);
    expect(soloUno.space).toMatchObject({ roomId: quejas, me: { key: expect.any(String) } });
    expect(todo.posts.map((x) => [x.title, x.roomId])).toEqual([['Nunca hay café', quejas], ['¿Cuándo pagan la prima?', preguntas]]);
    // Cada quien reconoce lo suyo en la portada, aunque sean alias distintos.
    expect((await feed(beto, '?mine=1&sort=new', id)).posts.map((x) => x.mine)).toEqual([true, true]);
    expect((await roomsOf(id, caro)).map((r) => r.unread)).toEqual([1, 1]);
    await ok(caro, `/communities/${id}/anon/seen`, { roomId: quejas });
    expect((await roomsOf(id, caro)).map((r) => r.unread)).toEqual([1, 0]);
    // Fijar es de cada grupo: en la portada no se adelanta.
    await moderate(ana, 'posts', p.id, 'pin');
    expect((await feed(caro, `?room=${preguntas}`, id)).posts[0]!.pinned).toBe(true);
    expect((await feed(caro, '?sort=new', id)).posts[0]!.title).toBe('Nunca hay café');
    // Silenciar en uno no calla en el otro: nadie sabe que es la misma persona.
    await moderate(ana, 'posts', q.id, 'mute', { days: 2 });
    await fails(beto, 403, `/communities/${id}/anon/posts`, { title: 'Otra queja', roomId: quejas });
    await post(beto, 'Otra pregunta', { roomId: preguntas }, id);
    await fails(beto, 404, `/communities/${id}/anon?room=${(await roomsOf(com))[0]!.id}`);
  });

  it('con menos de cinco personas se lee y no se publica', async () => {
    const id = await community([beto, caro], 'Chiquita');
    expect((await feed(beto, '', id)).space.missing).toBe(2);
    expect((await fails(beto, 409, `/communities/${id}/anon/posts`, { title: 'Hola' })).error).toMatchObject({ code: 'anon_few_people', message: expect.stringContaining('Faltan 2 personas') });
    await ok(ana, `/communities/${id}/members`, { userIds: [dani.id, eva.id] });
    await post(beto, 'Ahora sí', {}, id);
  });

  it('quien no está en la comunidad no ve ni toca nada', async () => {
    const p = await post(beto, 'Solo para la comunidad');
    const c = await comment(caro, p.id, 'De acuerdo');
    await fails(otto, 404, `/communities/${com}/anon`);
    await fails(otto, 404, `/communities/${com}/anon/posts`, { title: 'Me cuelo' });
    await fails(otto, 404, `/anon/posts/${p.id}`);
    await fails(otto, 404, `/anon/posts/${p.id}/comments`, { body: 'hola' });
    await fails(otto, 404, `/anon/posts/${p.id}/vote`, { value: 1 }, 'PUT');
    await fails(otto, 404, `/anon/comments/${c.id}/vote`, { value: 1 }, 'PUT');
    await fails(otto, 404, `/anon/posts/${p.id}/report`, { reason: 'nada' });
    await fails(otto, 404, `/anon/posts/${p.id}/moderate`, { action: 'remove' });
    await fails(otto, 404, `/communities/${com}/anon/reports`);
  });
});

describe('como Reddit', () => {
  it('votos arriba y abajo, y el orden por los más votados', async () => {
    const id = await community([beto, caro, dani, eva], 'Votos');
    const [uno, dos, tres] = [await post(beto, 'Una', {}, id), await post(caro, 'Dos', {}, id), await post(dani, 'Tres', {}, id)];
    await vote(ana, 'posts', dos.id, 1); await vote(beto, 'posts', dos.id, 1);
    expect(await vote(eva, 'posts', dos.id, 1)).toEqual({ score: 3, myVote: 1 });
    await vote(ana, 'posts', uno.id, -1);
    await vote(ana, 'posts', tres.id, 1);
    expect(await vote(eva, 'posts', dos.id, -1)).toEqual({ score: 1, myVote: -1 });
    expect(await vote(eva, 'posts', dos.id, 0)).toEqual({ score: 2, myVote: 0 });
    // Lo propio no se vota, ni aunque sea con alias de una sola vez.
    await fails(beto, 400, `/anon/posts/${uno.id}/vote`, { value: 1 }, 'PUT');
    const once = await post(beto, 'Con otro alias', { oneTime: true }, id);
    await fails(beto, 400, `/anon/posts/${once.id}/vote`, { value: 1 }, 'PUT');
    expect((await feed(ana, '?sort=top', id)).posts.map((p) => p.title)).toEqual(['Dos', 'Tres', 'Con otro alias', 'Una']);
    expect((await feed(ana, '?sort=new', id)).posts.map((p) => p.title)).toEqual(['Con otro alias', 'Tres', 'Dos', 'Una']);
    expect((await feed(ana, '?sort=hot', id)).posts[0]!.title).toBe('Dos');
    // Cada quien ve su voto y nadie el de otra persona.
    expect((await feed(ana, '?sort=top', id)).posts.map((p) => p.myVote)).toEqual([1, 1, 0, -1]);
    expect((await feed(eva, '?sort=top', id)).posts.every((p) => p.myVote === 0)).toBe(true);
    // De a páginas.
    const page = await feed(ana, '?sort=new&limit=3', id);
    expect([page.posts.length, page.hasMore]).toEqual([3, true]);
    expect((await feed(ana, '?sort=new&limit=3&offset=3', id)).posts.map((p) => p.title)).toEqual(['Una']);
  });

  it('comentarios dentro de comentarios; al borrar queda el hueco solo si alguien contestó', async () => {
    const p = await post(beto, 'Hablemos del parqueadero');
    const a = await comment(caro, p.id, 'No alcanza para todos');
    const b = await comment(dani, p.id, 'Se podría rifar cada mes', a.id);
    const c = await comment(beto, p.id, 'Me gusta la rifa', b.id);
    expect(await vote(eva, 'comments', b.id, 1)).toEqual({ score: 1, myVote: 1 });
    await fails(dani, 400, `/anon/comments/${b.id}/vote`, { value: 1 }, 'PUT');
    expect((await thread(eva, p.id)).comments.map((x) => [x.body, x.parentId, x.op, x.myVote])).toEqual([
      ['No alcanza para todos', null, false, 0], ['Se podría rifar cada mes', a.id, false, 1], ['Me gusta la rifa', b.id, true, 0]]);
    await fails(caro, 403, `/anon/comments/${b.id}`, undefined, 'DELETE');
    await ok(dani, `/anon/comments/${b.id}`, undefined, 'DELETE');
    const t = await thread(eva, p.id);
    expect(t.post.comments).toBe(2);
    expect(t.comments[1]).toMatchObject({ id: b.id, body: '', alias: null, removed: 'author' });
    await fails(eva, 409, `/anon/posts/${p.id}/comments`, { body: 'a eso', parentId: b.id });
    await ok(beto, `/anon/comments/${c.id}`, undefined, 'DELETE');
    // Ya nadie cuelga de ese hueco: se van los dos.
    expect((await thread(eva, p.id)).comments.map((x) => x.id)).toEqual([a.id]);
    if (localDb) {
      const { pool } = await import('../src/db.ts');
      expect((await pool.query('SELECT body FROM anon_comments WHERE id = $1', [b.id])).rows[0].body).toBe('');
    }
    // El de otra publicación no sirve de padre.
    const otra = await post(eva, 'Otro tema');
    await fails(eva, 400, `/anon/posts/${otra.id}/comments`, { body: 'x', parentId: a.id });
    expect((await ok(caro, `/anon/comments/${a.id}`, { body: 'No alcanza para la mitad' }, 'PATCH')).comment.editedAt).toBeTruthy();
    await fails(dani, 403, `/anon/comments/${a.id}`, { body: 'cambio lo de otra persona' }, 'PATCH');
  });

  it('reintentar con el mismo borrador devuelve lo que ya salió, sin publicarlo dos veces ni avisar otra vez', async () => {
    const fabio = await colleague(ana, 'Fabio'), aparte = await community([fabio, caro, dani, eva], 'Reintentos');
    const borrador = 'borrador-de-fabio-1', body = { title: 'Publicada una sola vez', body: 'y nada más', clientId: borrador };
    // La respuesta se perdió, y la app insiste: también con las dos en camino.
    const [a, b] = await Promise.all([post(fabio, body.title, body, aparte), post(fabio, body.title, body, aparte)]);
    const again = await post(fabio, body.title, body, aparte);
    expect([b.id, again.id]).toEqual([a.id, a.id]);
    expect((await feed(caro, '', aparte)).posts.map((p) => p.id)).toEqual([a.id]);
    await settled();
    const c = await live(caro), say = (who: Actor, text: string, clientId: string, parentId?: string) => ok(who, `/anon/posts/${a.id}/comments`, { body: text, clientId, parentId }).then((r) => r.comment as AnonCommentDTO);
    const uno = await say(fabio, 'esto lo digo una vez', borrador);
    await c.wait((e) => e.type === 'anon.updated' && e.what === 'comment');
    const seen = c.events.length;
    expect(await say(fabio, 'esto lo digo una vez', borrador)).toMatchObject({ id: uno.id, mine: true });
    // El de otra persona nunca se confunde con el mío, aunque su borrador se llame igual; y otro borrador es otro comentario.
    const deCaro = await say(caro, 'yo también', borrador);
    expect(deCaro.id).not.toBe(uno.id);
    expect((await say(fabio, 'y esto otro', 'borrador-de-fabio-2', uno.id)).id).not.toBe(uno.id);
    expect((await thread(dani, a.id)).post.comments).toBe(3);
    await settled();
    expect(c.events.slice(seen).filter((e) => e.type === 'anon.updated')).toHaveLength(2);
    c.close();
    // Lo que ya salió se devuelve aunque después cerraran la conversación; lo que quité no revive.
    await moderate(ana, 'posts', a.id, 'lock');
    expect((await say(fabio, 'esto lo digo una vez', borrador)).id).toBe(uno.id);
    await fails(fabio, 409, `/anon/posts/${a.id}/comments`, { body: 'nuevo', clientId: 'borrador-de-fabio-3' });
    await ok(fabio, `/anon/comments/${uno.id}`, undefined, 'DELETE');
    await fails(fabio, 409, `/anon/posts/${a.id}/comments`, { body: 'esto lo digo una vez', clientId: borrador });
    await ok(fabio, `/anon/posts/${a.id}`, undefined, 'DELETE');
    await fails(fabio, 409, `/communities/${aparte}/anon/posts`, body);
    // Con alias de una sola vez también se reconoce.
    const once = { oneTime: true, clientId: 'borrador-de-fabio-4' }, p = await post(fabio, 'Con otro alias', once, aparte);
    expect(await post(fabio, 'Con otro alias', once, aparte)).toMatchObject({ id: p.id, mine: true, alias: { key: p.alias!.key } });
    if (!localDb) return;
    // El borrador no queda en ninguna parte.
    const { pool } = await import('../src/db.ts');
    for (const t of ['anon_posts', 'anon_comments', 'anon_aliases', 'outbox']) expect((await pool.query(`SELECT 1 FROM ${t} x WHERE x::text LIKE '%borrador-de-fabio%'`)).rowCount).toBe(0);
  });

  it('editar y borrar lo mío; borrada no deja ni el texto ni la encuesta', async () => {
    const p = await post(dani, 'Con encuesta', { body: 'texto largo y muy mío', poll: { options: ['Sí', 'No'] } });
    await fails(beto, 403, `/anon/posts/${p.id}`, { body: 'no es mía' }, 'PATCH');
    await fails(ana, 403, `/anon/posts/${p.id}`, undefined, 'DELETE');
    expect((await ok(dani, `/anon/posts/${p.id}`, { body: 'corregido' }, 'PATCH')).post).toMatchObject({ body: 'corregido', editedAt: expect.any(String) });
    await comment(beto, p.id, 'Queda mi comentario');
    await ok(dani, `/anon/posts/${p.id}`, undefined, 'DELETE');
    const t = await thread(beto, p.id);
    expect(t.post).toMatchObject({ title: '', body: '', alias: null, removed: 'author' });
    expect(t.post.poll).toBeUndefined();
    expect(t.comments.map((c) => c.body)).toEqual(['Queda mi comentario']);
    expect((await feed(beto, '?sort=new&limit=50')).posts.some((x) => x.id === p.id)).toBe(false);
    await fails(beto, 409, `/anon/posts/${p.id}/comments`, { body: 'tarde' });
  });

  it('encuesta, etiquetas y buscar', async () => {
    const p = await post(eva, '¿Jornada flexible?', { tag: 'idea', poll: { options: ['Sí', 'No', 'Me da igual'] } });
    expect(p.poll).toMatchObject({ secret: true, voters: 0 });
    const r = await ok<{ post: AnonPostDTO }>(beto, `/anon/posts/${p.id}/poll`, { optionIds: [p.poll!.options[0]!.id] }, 'PUT');
    expect(r.post.poll).toMatchObject({ voters: 1, mine: [p.poll!.options[0]!.id] });
    const visto = (await thread(ana, p.id)).post.poll!;
    expect(visto).toMatchObject({ voters: 1, mine: [] });
    expect(visto.options.every((o) => o.voterIds === undefined)).toBe(true);
    expect((await feed(ana, '?tag=idea&limit=50')).posts.every((x) => x.tag === 'idea')).toBe(true);
    expect((await feed(ana, `?q=${encodeURIComponent('jornada FLEXIBLE')}`)).posts.map((x) => x.id)).toEqual([p.id]);
  });

  it('avisa cuántas hay nuevas y se apaga al mirar', async () => {
    const id = await community([beto, caro, dani, eva], 'Nuevas');
    const unread = async (a: Actor) => (await boot(a)).workspaces.find((w) => w.id === id)!.community!.anon!.unread;
    expect(await unread(beto)).toBe(0);
    await post(caro, 'Una nueva', {}, id); await post(dani, 'Y otra', {}, id);
    expect(await unread(beto)).toBe(2);
    await ok(beto, `/communities/${id}/anon/seen`, {});
    expect(await unread(beto)).toBe(0);
    expect(await unread(eva)).toBe(2);
  });
});

describe('cuidarlo sin saber quién es', () => {
  // Gente nueva: cada persona publica hasta quince veces por hora.
  beforeAll(async () => {
    [beto, caro, dani, eva] = [await colleague(ana, 'Bruno'), await colleague(ana, 'Celia'), await colleague(ana, 'Dora'), await colleague(ana, 'Elio')];
    com = await community([beto, caro, dani, eva], 'Cuidar');
  });
  it('no deja publicar insultos, amenazas, teléfonos ni correos', async () => {
    const no = async (title: string, id = com) => (await fails(beto, 400, `/communities/${id}/anon/posts`, { title })).error.message;
    expect(await no('Ese tipo es un malparido')).toContain('insultos');
    expect(await no('es un m4lparid0')).toContain('insultos');
    expect(await no('Te voy a matar')).toContain('insultos');
    expect(await no('Escríbeme al 300 123 45 67')).toContain('teléfonos');
    expect(await no('beto@empresa.com sabe todo')).toContain('teléfonos ni correos');
    await post(beto, 'Pagamos $3.001.234.567 en computadores el año 2025');
    await ok(ana, `/communities/${com}`, { anonWords: ['proyecto fénix'] }, 'PATCH');
    expect(await no('Se cayó el Proyecto Fenix')).toContain('insultos');
    await fails(beto, 400, `/communities/${com}/anon/posts`, { title: 'Encuesta', poll: { options: ['Beto', 'el malparido'] } });
    const p = await post(beto, 'Todo bien');
    await fails(caro, 400, `/anon/posts/${p.id}/comments`, { body: 'gonorrea' });
    await fails(beto, 400, `/anon/posts/${p.id}`, { body: 'gonorrea' }, 'PATCH');
  });

  it('reportar es anónimo; quien modera decide sin ver quién escribió ni quién reportó', async () => {
    const id = await community([beto, caro, dani, eva], 'Cuidado');
    const p = await post(beto, 'Rumor sobre alguien', { body: 'dicen que…' }, id);
    const [a, d] = [await live(ana), await live(dani)];
    await ok(caro, `/anon/posts/${p.id}/report`, { reason: 'Es un chisme' });
    await ok(caro, `/anon/posts/${p.id}/report`, { reason: 'Es un chisme y es falso' });
    await a.wait((e) => e.type === 'anon.updated' && e.postId === p.id);
    await new Promise((r) => setTimeout(r, 150));
    // A los demás no les llega nada: se sabría que alguien reportó.
    expect(d.events.some((e: any) => e.type === 'anon.updated')).toBe(false);
    a.close(); d.close();
    await fails(dani, 403, `/communities/${id}/anon/reports`);
    const { reports } = await ok<{ reports: AnonReportDTO[] }>(ana, `/communities/${id}/anon/reports`);
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ reason: 'Es un chisme y es falso', target: 'post', targetId: p.id, excerpt: 'Rumor sobre alguien\ndicen que…' });
    hides(reports, beto); hides(reports, caro);
    expect((await feed(ana, '', id)).space).toMatchObject({ reports: 1, canModerate: true });

    await fails(dani, 403, `/anon/posts/${p.id}/moderate`, { action: 'remove' });
    await moderate(ana, 'posts', p.id, 'remove');
    expect((await feed(ana, '', id)).space.reports).toBe(0);
    // El resto ve el hueco; quien la escribió y quien modera, el texto.
    expect((await thread(dani, p.id)).post).toMatchObject({ title: '', body: '', removed: 'moderator' });
    expect((await thread(beto, p.id)).post).toMatchObject({ title: 'Rumor sobre alguien', removed: 'moderator', mine: true });
    expect((await feed(dani, '', id)).posts).toEqual([]);
    expect((await feed(beto, '?mine=1', id)).posts.map((x) => x.id)).toEqual([p.id]);
    await moderate(ana, 'posts', p.id, 'restore');
    expect((await feed(dani, '', id)).posts.map((x) => x.id)).toEqual([p.id]);
  });

  it('borrar lo que ya reportaron no salva a quien lo escribió', async () => {
    const id = await community([beto, caro, dani, eva], 'Borra y se va');
    const p = await post(eva, 'Una amenaza velada', { body: 'ya verán' }, id), q = await post(dani, 'Otra cosa', {}, id);
    const c = await comment(eva, q.id, 'Y a usted también');
    await ok(caro, `/anon/posts/${p.id}/report`, { reason: 'Amenaza' });
    await ok(caro, `/anon/comments/${c.id}/report`, { reason: 'Amenaza' });
    await ok(eva, `/anon/posts/${p.id}`, undefined, 'DELETE');
    await ok(eva, `/anon/comments/${c.id}`, undefined, 'DELETE');
    const list = async () => (await ok<{ reports: AnonReportDTO[] }>(ana, `/communities/${id}/anon/reports`)).reports;
    expect((await list()).map((r) => [r.target, r.excerpt, r.gone, r.alias!.key]).sort()).toEqual([['comment', 'Y a usted también', true, p.alias!.key], ['post', 'Una amenaza velada\nya verán', true, p.alias!.key]]);
    // Ya no hay qué quitar ni qué devolver, pero sí se puede pausar a quien fue.
    for (const action of ['remove', 'restore', 'pin']) await fails(ana, 409, `/anon/posts/${p.id}/moderate`, { action });
    await moderate(ana, 'comments', c.id, 'mute');
    await fails(eva, 403, `/communities/${id}/anon/posts`, { title: 'Sigo aquí' });
    await moderate(ana, 'comments', c.id, 'dismiss');
    await moderate(ana, 'posts', p.id, 'dismiss');
    expect(await list()).toEqual([]);
    // Al resolverlo se va también la copia.
    if (localDb) {
      const { pool } = await import('../src/db.ts');
      expect((await pool.query('SELECT DISTINCT excerpt FROM anon_reports WHERE post_id = ANY($1)', [[p.id, q.id]])).rows).toEqual([{ excerpt: null }]);
    }
  });

  it('fijar (hasta tres), cerrar y quitar comentarios', async () => {
    const id = await community([beto, caro, dani, eva], 'Moderar');
    const ps = []; for (let i = 0; i < 4; i++) ps.push(await post(beto, `Tema ${i}`, {}, id));
    for (const p of ps.slice(0, 3)) await moderate(ana, 'posts', p.id, 'pin');
    await fails(ana, 409, `/anon/posts/${ps[3]!.id}/moderate`, { action: 'pin' });
    expect((await feed(caro, `?sort=new&room=${ps[0]!.roomId}`, id)).posts.map((p) => p.pinned)).toEqual([true, true, true, false]);
    await moderate(ana, 'posts', ps[0]!.id, 'unpin');
    const c = await comment(caro, ps[1]!.id, 'Comentario');
    await comment(dani, ps[1]!.id, 'Le contesto', c.id);
    await moderate(ana, 'comments', c.id, 'remove');
    expect((await thread(eva, ps[1]!.id)).comments[0]).toMatchObject({ body: '', removed: 'moderator' });
    expect((await thread(caro, ps[1]!.id)).comments[0]).toMatchObject({ body: 'Comentario', removed: 'moderator', mine: true });
    await moderate(ana, 'posts', ps[1]!.id, 'lock');
    await fails(caro, 409, `/anon/posts/${ps[1]!.id}/comments`, { body: 'más' });
    await moderate(ana, 'posts', ps[1]!.id, 'unlock');
    await comment(caro, ps[1]!.id, 'más');
  });

  it('silenciar por el alias calla a la persona, también si era de una sola vez, y sin decir quién es', async () => {
    const id = await community([beto, caro, dani, eva], 'Silencio');
    const p = await post(dani, 'Con alias nuevo', { oneTime: true }, id);
    const r = await moderate(ana, 'posts', p.id, 'mute', { days: 3 });
    hides(r, dani);
    const no = await fails(dani, 403, `/communities/${id}/anon/posts`, { title: 'Otra más' });
    expect(no.error).toMatchObject({ code: 'anon_muted', details: { until: expect.any(String) } });
    await fails(dani, 403, `/anon/posts/${p.id}/comments`, { body: 'hola' });
    expect((await feed(dani, `?room=${p.roomId}`, id)).space.mutedUntil).toBeTruthy();
    // Sigue leyendo y votando; los demás no notan nada.
    const otra = await post(caro, 'De Caro', {}, id);
    await vote(dani, 'posts', otra.id, 1);
    expect((await feed(caro, `?room=${p.roomId}`, id)).space.mutedUntil).toBeNull();
    await moderate(ana, 'posts', p.id, 'unmute');
    expect((await feed(dani, `?room=${p.roomId}`, id)).space.mutedUntil).toBeNull();
    await ok(dani, `/anon/posts/${p.id}/comments`, { body: 'volví' });
  });
  it('pausar a la persona no cierra el reporte: falta decidir qué pasa con lo que escribió', async () => {
    const id = await community([beto, caro, dani, eva], 'Reporte y pausa');
    const p = await post(dani, 'Algo feo', {}, id);
    await ok(caro, `/anon/posts/${p.id}/report`, { reason: 'other' });
    await moderate(ana, 'posts', p.id, 'mute', { days: 1 });
    expect((await feed(ana, '', id)).space.reports).toBe(1);
    await moderate(ana, 'posts', p.id, 'remove');
    expect((await feed(ana, '', id)).space.reports).toBe(0);
  });
});
