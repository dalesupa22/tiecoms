/** CH125 Encuestas y Guardados (docs/CH125-COMUNIDADES-Y-RESPUESTAS.md). */
import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import type { MessageDTO, PollDTO, SavedIndexDTO, SavedPageDTO } from '@tiecoms/contracts';
import { call, chat, colleague, direct, fails, group, live, localDb, message, ok, send, signup, type Actor } from './social-help.ts';

let ana: Actor, beto: Actor, caro: Actor, dina: Actor, otto: Actor, obra: string, equipo: string;
beforeAll(async () => {
  ana = await signup('Ana');
  [beto, caro, dina] = [await colleague(ana, 'Beto'), await colleague(ana, 'Caro'), await colleague(ana, 'Dina')];
  otto = await signup('Otto');
  obra = await group(ana, 'Obra', [beto, caro]);
  equipo = await group(ana, 'Equipo', [beto, caro, dina]);
});
const vote = async (a: Actor, m: MessageDTO, ...texts: string[]) =>
  (await ok(a, `/messages/${m.id}/poll/vote`, { optionIds: texts.map((t) => m.poll!.options.find((o) => o.text === t)!.id) }, 'PUT')).message.poll as PollDTO;
const count = (p: PollDTO) => Object.fromEntries(p.options.map((o) => [o.text, o.votes]));
const ask = (question: string, options: string[], extra: object = {}) => ({ poll: { question, options, ...extra } });

describe('encuestas', () => {
  it('se ve como texto en las apps anteriores y suma los votos con nombres', async () => {
    const m = await send(ana, obra, '', ask('¿Qué día?', ['Lunes', 'Martes', 'Jueves']));
    expect(m.body).toBe('📊 ¿Qué día?\n1. Lunes\n2. Martes\n3. Jueves');
    expect((await chat(beto, obra))!.lastMessagePreview).toContain('📊 ¿Qué día?');
    const [b] = [await live(beto)];
    expect(await vote(beto, m, 'Martes')).toMatchObject({ voters: 1, mine: [m.poll!.options[1]!.id] });
    await vote(caro, m, 'Martes');
    // En vivo va igual para todos: con quiénes votaron y sin «lo mío».
    const e = await b.wait((x) => x.type === 'message.updated' && x.message.id === m.id && x.message.poll.voters === 2);
    expect(e.message.poll.options[1].voterIds.sort()).toEqual([beto.id, caro.id].sort());
    expect(e.message.poll.mine).toBeUndefined();
    expect((await b.wait((x) => x.type === 'poll.voted')).optionIds).toEqual([m.poll!.options[1]!.id]);
    b.close();
    // Cambiar de idea y quitar el voto.
    expect(count(await vote(beto, m, 'Jueves'))).toEqual({ Lunes: 0, Martes: 1, Jueves: 1 });
    expect(await vote(beto, m)).toMatchObject({ voters: 1, mine: [] });
    // Votar no cuenta como mensaje nuevo ni como edición.
    const now = await message(ana, obra, m.id);
    expect(now.editedAt).toBeNull();
    expect((await chat(caro, obra))!.lastMessageSeq).toBe(m.seq);
  });

  it('una o varias opciones, y solo las de esa encuesta', async () => {
    const una = await send(ana, obra, '', ask('¿Cuál?', ['A', 'B']));
    const varias = await send(ana, obra, '', ask('¿Cuáles?', ['A', 'B', 'C'], { multiple: true }));
    await fails(beto, 400, `/messages/${una.id}/poll/vote`, { optionIds: una.poll!.options.map((o) => o.id) }, 'PUT');
    expect(await vote(beto, varias, 'A', 'C')).toMatchObject({ voters: 1 });
    await fails(beto, 400, `/messages/${una.id}/poll/vote`, { optionIds: [varias.poll!.options[0]!.id] }, 'PUT');
    await fails(otto, 404, `/messages/${una.id}/poll/vote`, { optionIds: [una.poll!.options[0]!.id] }, 'PUT');
    await fails(otto, 404, `/messages/${una.id}/poll`);
  });

  it('voto secreto: nadie ve quién, y no queda guardado', async () => {
    const m = await send(ana, obra, '', ask('¿Cómo va el jefe?', ['Bien', 'Mal'], { secret: true }));
    const mine = await vote(beto, m, 'Mal');
    expect(mine).toMatchObject({ voters: 1, hidden: true, mine: [m.poll!.options[1]!.id] });
    expect(JSON.stringify(mine)).not.toContain(beto.id);
    expect(await vote(beto, m, 'Bien')).toMatchObject({ voters: 1, mine: [m.poll!.options[0]!.id] });
    const full = await ok<{ poll: PollDTO }>(ana, `/messages/${m.id}/poll`);
    expect(full.poll.options.every((o) => o.voterIds === undefined)).toBe(true);
    expect(full.poll.mine).toEqual([]);
    // Al volver a abrir el chat, cada quien ve lo suyo.
    expect((await message(beto, obra, m.id)).poll!.mine).toEqual([m.poll!.options[0]!.id]);
    expect((await message(caro, obra, m.id)).poll!.mine).toEqual([]);
    if (localDb) {
      const { pool } = await import('../src/db.ts');
      await vote(caro, m, 'Bien');
      const all = async (table: string) => (await pool.query(`SELECT v.* FROM ${table} v JOIN polls p ON p.id = v.poll_id WHERE p.message_id = $1`, [m.id])).rows;
      expect(await all('poll_votes')).toEqual([]);
      // Ni la persona ni lo que eligió: dos votos iguales no se parecen, y ninguno dice qué opción fue.
      const rows = await all('poll_ballots');
      expect(rows.map((r) => Object.keys(r).sort())).toEqual([['poll_id', 'sealed', 'voter_key'], ['poll_id', 'sealed', 'voter_key']]);
      expect(rows[0].sealed).not.toBe(rows[1].sealed);
      expect(rows[0].sealed).toHaveLength(rows[1].sealed.length);
      for (const x of [beto.id, caro.id, ...m.poll!.options.map((o) => o.id)]) expect(JSON.stringify(rows)).not.toContain(x);
      // Copiado a la fila de otra persona no abre: cuenta como que votó, sin sumarle a ninguna opción.
      await pool.query('UPDATE poll_ballots SET sealed = $3 WHERE poll_id = $1 AND voter_key = $2', [rows[0].poll_id, rows[0].voter_key, rows[1].sealed]);
      const { loadPolls } = await import('../src/modules/polls.ts');
      expect((await loadPolls(pool, [m.poll!.id])).get(m.poll!.id)).toMatchObject({ voters: 2 });
      expect(await vote(beto, m)).toMatchObject({ mine: [] });
      expect(await all('poll_ballots')).toHaveLength(1);
    }
  });

  it('secreta y obligatoria: mirar los avisos en vivo no dice qué votó cada quien', async () => {
    const m = await send(ana, equipo, '', { ...ask('¿Renovamos el contrato?', ['Sí', 'No'], { secret: true }), ask: { kind: 'answer' } });
    expect(m.poll).toMatchObject({ hidden: true, voters: 0 });
    const w = await live(caro);
    await vote(beto, m, 'No');
    await vote(caro, m, 'Sí');
    // Se sabe quién contestó y cuántas personas votaron, pero ninguna opción se mueve.
    const e = await w.wait((x) => x.type === 'message.updated' && x.message.id === m.id && x.message.poll.voters === 2);
    w.close();
    expect(e.message.ask.people.filter((p: { doneAt: string | null }) => p.doneAt)).toHaveLength(2);
    expect(e.message.poll).toMatchObject({ hidden: true, options: [{ votes: 0 }, { votes: 0 }] });
    // Tampoco al pedirla aparte, ni al ponerse al día con todo lo que pasó.
    expect(count((await ok<{ poll: PollDTO }>(ana, `/messages/${m.id}/poll`)).poll)).toEqual({ 'Sí': 0, 'No': 0 });
    await vote(dina, m, 'No');
    const seen = async () => (await ok<{ events: any[] }>(caro, `/conversations/${equipo}/events?after=0&limit=200`)).events.filter((x) => x.message?.id === m.id).map((x) => x.message.poll as PollDTO);
    const before = await seen();
    expect(before.at(-1)!.voters).toBe(3);
    expect(before.filter((p) => !p.hidden || p.options.some((o) => o.votes))).toEqual([]);
    // Al cerrar sale el resultado, una sola vez.
    expect((await ok(ana, `/messages/${m.id}/poll/close`, {})).message.poll).not.toHaveProperty('hidden');
    expect(count((await message(beto, equipo, m.id)).poll!)).toEqual({ 'Sí': 1, 'No': 2 });
    expect((await seen()).filter((p) => !p.hidden)).toHaveLength(1);
  });

  it('una secreta con muy pocos votos cierra sin mostrar el resultado', async () => {
    const m = await send(ana, equipo, '', ask('¿Quién sigue?', ['A', 'B'], { secret: true }));
    await vote(beto, m, 'A');
    await vote(caro, m, 'A');
    expect((await ok(ana, `/messages/${m.id}/poll/close`, {})).message.poll).toMatchObject({ hidden: true, voters: 2, options: [{ votes: 0 }, { votes: 0 }] });
    expect(count((await ok<{ poll: PollDTO }>(ana, `/messages/${m.id}/poll`)).poll)).toEqual({ A: 0, B: 0 });
  });

  it.runIf(localDb)('una secreta con hora: el resultado sale solo cuando llega', async () => {
    const [{ pool }, { closeOnTime }] = [await import('../src/db.ts'), await import('../src/modules/polls.ts')];
    const m = await send(ana, equipo, '', ask('¿A qué hora?', ['8', '9'], { secret: true, closesAt: new Date(Date.now() + 3_600_000).toISOString() }));
    for (const [who, what] of [[beto, '8'], [caro, '9'], [dina, '8']] as const) await vote(who, m, what);
    const job = (await pool.query("SELECT run_at FROM jobs WHERE kind = 'poll.close' AND payload->>'pollId' = $1", [m.poll!.id])).rows;
    expect(job.map((j) => new Date(j.run_at).toISOString())).toEqual([m.poll!.closesAt]);
    // Antes de la hora no pasa nada, aunque el aviso se adelante.
    await closeOnTime(m.poll!.id);
    expect((await message(ana, equipo, m.id)).poll).toMatchObject({ hidden: true, closedAt: null });
    await pool.query("UPDATE polls SET closes_at = now() - interval '1 second' WHERE id = $1", [m.poll!.id]);
    const w = await live(caro);
    await closeOnTime(m.poll!.id);
    const e = await w.wait((x) => x.type === 'message.updated' && x.message.id === m.id && x.message.poll.closedAt);
    w.close();
    expect(count(e.message.poll)).toEqual({ '8': 2, '9': 1 });
    // Un segundo aviso no repite el mensaje.
    const last = (await ok(ana, `/conversations/${equipo}/messages?limit=1`)).lastEventSeq;
    await closeOnTime(m.poll!.id);
    expect((await ok(ana, `/conversations/${equipo}/messages?limit=1`)).lastEventSeq).toBe(last);
  });

  it('se cierra a la hora o cuando lo decide quien la hizo', async () => {
    await call(`/conversations/${obra}/messages`, { token: ana.token, body: { clientMessageId: randomUUID(), body: '', ...ask('Tarde', ['A', 'B'], { closesAt: new Date(Date.now() - 1000).toISOString() }) } }).then((r) => expect(r.status).toBe(400));
    const m = await send(beto, obra, '', ask('¿Pizza?', ['Sí', 'No'], { closesAt: new Date(Date.now() + 86_400_000).toISOString() }));
    await vote(caro, m, 'Sí');
    await fails(caro, 403, `/messages/${m.id}/poll/close`, {});
    expect((await ok(beto, `/messages/${m.id}/poll/close`, {})).message.poll.closedAt).toBeTruthy();
    await fails(ana, 409, `/messages/${m.id}/poll/vote`, { optionIds: [m.poll!.options[0]!.id] }, 'PUT');
    expect(count((await message(ana, obra, m.id)).poll!)).toEqual({ 'Sí': 1, 'No': 0 });
  });

  it('no se edita, no repite opciones, un reintento no la duplica y borrarla se lleva los votos', async () => {
    const clientMessageId = randomUUID();
    const body = { clientMessageId, body: '', ...ask('¿Reintento?', ['A', 'B']) };
    const one = await ok(ana, `/conversations/${obra}/messages`, body, 'POST', 201);
    const two = await ok(ana, `/conversations/${obra}/messages`, body, 'POST', 200);
    expect(two).toMatchObject({ duplicate: true, message: { id: one.message.id, poll: { id: one.message.poll.id } } });
    await fails(ana, 409, `/messages/${one.message.id}`, { body: 'otra' }, 'PATCH');
    await fails(ana, 400, `/conversations/${obra}/messages`, { clientMessageId: randomUUID(), body: '', ...ask('¿?', ['Sí', 'sí']) });
    await fails(ana, 400, `/conversations/${obra}/messages`, { clientMessageId: randomUUID(), body: '', ...ask('¿?', ['Sola']) });
    await vote(beto, one.message, 'A');
    await ok(ana, `/messages/${one.message.id}`, undefined, 'DELETE');
    const gone = await message(beto, obra, one.message.id);
    expect(gone.poll ?? null).toBeNull();
    expect(gone.body).toBe('');
  });

  it('una encuesta obligatoria se contesta votando', async () => {
    const m = await send(ana, obra, '', { ...ask('¿Vas al evento?', ['Sí', 'No']), ask: { kind: 'answer', userIds: [caro.id] } });
    expect((await chat(caro, obra))!.asks).toHaveLength(1);
    const r = await ok(caro, `/messages/${m.id}/poll/vote`, { optionIds: [m.poll!.options[0]!.id] }, 'PUT');
    expect(r.message).toMatchObject({ poll: { voters: 1 }, ask: { done: 1, people: [{ userId: caro.id, how: 'vote' }] } });
    expect((await chat(caro, obra))!.asks).toBeUndefined();
  });
});

describe('guardados', () => {
  const list = (a: Actor, q = '') => ok<SavedPageDTO>(a, `/saved${q}`);
  it('se guardan, se ordenan en carpetas y solo los ve quien guarda', async () => {
    const [uno, dos, tres] = [await send(ana, obra, 'La clave del portón está en la bodega'), await send(ana, obra, 'Plano: https://ejemplo.com/plano'), await send(beto, obra, 'Reunión el miércoles')];
    const f = await ok(caro, '/saved/folders', { name: 'Proveedores' });
    await fails(caro, 409, '/saved/folders', { name: 'proveedores' });
    await ok(caro, `/saved/messages/${uno!.id}`, {}, 'PUT');
    await ok(caro, `/saved/messages/${dos!.id}`, { folderId: f.id }, 'PUT');
    await ok(caro, `/saved/messages/${tres!.id}`, undefined, 'PUT');
    const idx = await ok<SavedIndexDTO>(caro, '/saved/index');
    expect(idx).toMatchObject({ total: 3, folders: [{ id: f.id, name: 'Proveedores', count: 1 }], messages: { [uno!.id]: null, [dos!.id]: f.id, [tres!.id]: null } });
    // El más reciente que guardé, primero.
    expect((await list(caro)).items.map((x) => x.message.id)).toEqual([tres!.id, dos!.id, uno!.id]);
    expect((await list(caro, `?folder=${f.id}`)).items.map((x) => x.message.id)).toEqual([dos!.id]);
    expect((await list(caro, '?folder=none')).items).toHaveLength(2);
    expect((await list(caro, '?kind=link')).items.map((x) => x.message.id)).toEqual([dos!.id]);
    expect((await list(caro, `?q=${encodeURIComponent('PORTON')}`)).items.map((x) => x.message.id)).toEqual([uno!.id]);
    expect((await list(caro, `?q=${encodeURIComponent('beto miercoles')}`)).items.map((x) => x.message.id)).toEqual([tres!.id]);
    const page = await list(caro, '?limit=2');
    expect(page.hasMore).toBe(true);
    expect((await list(caro, `?limit=2&before=${encodeURIComponent(page.items[1]!.savedAt)}`)).items.map((x) => x.message.id)).toEqual([uno!.id]);
    // Volver a guardar no lo saca de su carpeta; moverlo, sí.
    await ok(caro, `/saved/messages/${dos!.id}`, {}, 'PUT');
    expect((await ok<SavedIndexDTO>(caro, '/saved/index')).messages[dos!.id]).toBe(f.id);
    await ok(caro, `/saved/folders/${f.id}`, { name: 'Obra' }, 'PATCH');
    await ok(caro, `/saved/folders/${f.id}`, undefined, 'DELETE');
    expect((await ok<SavedIndexDTO>(caro, '/saved/index'))).toMatchObject({ total: 3, folders: [], messages: { [dos!.id]: null } });
    // Nadie más se entera.
    expect((await ok<SavedIndexDTO>(ana, '/saved/index')).total).toBe(0);
    await fails(otto, 404, `/saved/messages/${uno!.id}`, {}, 'PUT');
    await ok(caro, `/saved/messages/${uno!.id}`, undefined, 'DELETE');
    expect((await list(caro)).items).toHaveLength(2);
  });

  it('avisa a mis otros dispositivos; carpetas ajenas y una sola vista, no', async () => {
    const m = await send(ana, obra, 'Guárdame');
    const b = await live(beto);
    await ok(beto, `/saved/messages/${m.id}`, {}, 'PUT');
    await b.wait((e) => e.type === 'saved.updated');
    b.close();
    const f = await ok(caro, '/saved/folders', { name: 'Mía' });
    await fails(beto, 404, `/saved/messages/${m.id}`, { folderId: f.id }, 'PUT');
    const once = await send(ana, obra, 'secreto', { viewOnce: true });
    await fails(beto, 409, `/saved/messages/${once.id}`, {}, 'PUT');
  });

  it('si salgo del chat o borran el mensaje, deja de verse', async () => {
    const g = await group(ana, 'Temporal', [beto]);
    const [m, n] = [await send(ana, g, 'Uno'), await send(ana, g, 'Dos')];
    await ok(beto, `/saved/messages/${m.id}`, {}, 'PUT');
    await ok(beto, `/saved/messages/${n.id}`, {}, 'PUT');
    const total = async () => (await ok<SavedIndexDTO>(beto, '/saved/index')).total;
    const before = await total();
    await ok(ana, `/messages/${m.id}`, undefined, 'DELETE');
    expect(await total()).toBe(before - 1);
    await call(`/conversations/${g}/members/${beto.id}`, { method: 'DELETE', token: ana.token });
    expect(await total()).toBe(before - 2);
    expect((await list(beto)).items.some((x) => x.message.id === n.id)).toBe(false);
  });

  it('también de un directo', async () => {
    const d = await direct(ana, caro);
    const m = await send(ana, d, 'Dato importante');
    await ok(caro, `/saved/messages/${m.id}`, {}, 'PUT');
    expect((await list(caro)).items[0]!.message.id).toBe(m.id);
  });
});
