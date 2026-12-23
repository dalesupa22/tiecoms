/** CH125 Confirmar recibido y respuesta obligatoria (docs/CH125-COMUNIDADES-Y-RESPUESTAS.md). */
import { createHash, randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import type { AskDTO, AskProofDTO } from '@tiecoms/contracts';
import { call, cantSend, chat, colleague, direct, fails, group, live, message, ok, send, settled, signup, type Actor } from './social-help.ts';

let ana: Actor, beto: Actor, caro: Actor, dani: Actor, otto: Actor, obra: string, con: string;
beforeAll(async () => {
  ana = await signup('Ana');
  [beto, caro, dani] = [await colleague(ana, 'Beto'), await colleague(ana, 'Caro'), await colleague(ana, 'Dani')];
  otto = await signup('Otto');
  obra = await group(ana, 'Obra', [beto, caro, dani]);
  con = await direct(ana, beto);
});
const detail = async (a: Actor, id: string) => (await ok<{ ask: AskDTO }>(a, `/messages/${id}/ask`)).ask;

describe('respuesta obligatoria', () => {
  it('no deja seguir escribiendo en ese chat hasta contestar citando el mensaje', async () => {
    const m = await send(ana, con, '¿Apruebas el presupuesto de $12.000.000?', { ask: { kind: 'answer' } });
    expect(m.ask).toMatchObject({ kind: 'answer', forAll: true, total: 1, done: 0, people: [{ userId: beto.id, doneAt: null }] });
    const pending = (await chat(beto, con))!.asks!;
    expect(pending).toMatchObject([{ messageId: m.id, authorId: ana.id, kind: 'answer', excerpt: '¿Apruebas el presupuesto de $12.000.000?' }]);

    const no = await cantSend(beto, con, 'Hola, otra cosa');
    // Código que las apps anteriores ya entienden como «no se reintenta».
    expect(no.error.code).toBe('conflict');
    expect(no.error.message).toContain('Ana pide tu respuesta');
    expect(no.error.details).toMatchObject({ reason: 'answer_required', asks: [{ messageId: m.id }] });
    // Citar otro mensaje no es contestar.
    const antes = await send(ana, con, 'Es para hoy');
    await cantSend(beto, con, 'ok', { replyTo: antes.id });
    // A quien lo pidió no lo frena, y en otros chats se sigue igual.
    await send(beto, obra, 'En la obra sí puedo escribir');

    const r = await send(beto, con, 'Sí, aprobado', { replyTo: m.id });
    expect((await message(ana, con, m.id)).ask).toMatchObject({ done: 1, people: [{ userId: beto.id, how: 'reply', replyId: r.id }] });
    expect((await chat(beto, con))!.asks).toBeUndefined();
    await send(beto, con, 'Y ahora sí, otra cosa');
  });

  it('en vivo: a quien le toca le llega y a quien preguntó le cuenta', async () => {
    const [a, b] = [await live(ana), await live(beto)];
    const m = await send(ana, con, '¿Vienes el jueves?', { ask: { kind: 'answer' } });
    expect((await b.wait((e) => e.type === 'ask.updated' && e.asks.length)).asks[0].messageId).toBe(m.id);
    await send(beto, con, 'Voy', { replyTo: m.id });
    await b.wait((e) => e.type === 'ask.updated' && e.asks.length === 0);
    expect((await a.wait((e) => e.type === 'message.updated' && e.message.id === m.id && e.message.ask.done === 1)).message.ask.total).toBe(1);
    a.close(); b.close();
  });

  it('por el canal en vivo también frena, con el mismo detalle', async () => {
    const m = await send(ana, con, '¿Confirmas la dirección?', { ask: { kind: 'answer' } });
    const b = await live(beto);
    const ack: any = await new Promise((r) => b.socket.emit('message.send', { conversationId: con, clientMessageId: randomUUID(), body: 'otra cosa', showsAsks: true }, r));
    expect(ack).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'answer_required' } } });
    const si: any = await new Promise((r) => b.socket.emit('message.send', { conversationId: con, clientMessageId: randomUUID(), body: 'Calle 12', replyTo: m.id }, r));
    expect(si.ok).toBe(true);
    b.close();
  });

  it('una app que no muestra lo que le piden no se queda trabada, y lo que escribe no pasa por respuesta', async () => {
    const m = await send(ana, con, '¿Autorizas el pago?', { ask: { kind: 'answer' } });
    const old = { showsAsks: undefined };
    await send(beto, con, 'Sí, claro, almorcemos', old);
    const b = await live(beto);
    const ack: any = await new Promise((r) => b.socket.emit('message.send', { conversationId: con, clientMessageId: randomUUID(), body: 'llego a la 1' }, r));
    expect(ack.ok).toBe(true);
    b.close();
    // Ana sigue viendo que no le ha contestado, y en la app nueva Beto sigue debiéndola.
    expect((await message(ana, con, m.id)).ask).toMatchObject({ done: 0 });
    await cantSend(beto, con, 'desde la app nueva');
    // Citando sí contesta, desde cualquier app.
    await send(beto, con, 'Autorizo', { replyTo: m.id, ...old });
    expect((await message(ana, con, m.id)).ask).toMatchObject({ done: 1 });
  });

  it('bloquear a quien preguntó suelta el chat; al desbloquearlo vuelve a quedar pendiente', async () => {
    const m = await send(caro, obra, '¿Quién trae las llaves?', { ask: { kind: 'answer' } });
    await cantSend(beto, obra, 'hola');
    const b = await live(beto);
    await ok(beto, `/blocks/${caro.id}`, undefined, 'PUT');
    await b.wait((e) => e.type === 'scope.changed');
    b.close();
    expect((await chat(beto, obra))!.asks).toBeUndefined();
    await send(beto, obra, 'hola a los demás');
    // A los otros se les sigue pidiendo, y Caro ve que Beto no contestó.
    await cantSend(dani, obra, 'hola');
    expect((await message(caro, obra, m.id)).ask).toMatchObject({ total: 3, done: 0 });
    await ok(beto, `/blocks/${caro.id}`, undefined, 'DELETE');
    expect((await chat(beto, obra))!.asks).toMatchObject([{ messageId: m.id }]);
    await ok(caro, `/messages/${m.id}/ask/withdraw`, {});
  });

  it('un programado sale pidiendo lo que se eligió al programarlo', async () => {
    const at = new Date(Date.now() + 3_600_000).toISOString();
    const s = await ok(ana, `/conversations/${con}/scheduled`, { body: '¿Listos para mañana?', sendAt: at, ask: { kind: 'answer' } });
    expect(s.ask).toMatchObject({ kind: 'answer' });
    const sent = await ok(ana, `/scheduled/${s.id}/send`, {});
    expect((await message(ana, con, sent.messageId)).ask).toMatchObject({ kind: 'answer', total: 1, done: 0 });
    await send(beto, con, 'Listos', { replyTo: sent.messageId });
    const plain = await ok(ana, `/conversations/${con}/scheduled`, { body: 'Sin pedir nada', sendAt: at });
    expect(plain.ask).toBeUndefined();
    expect((await message(ana, con, (await ok(ana, `/scheduled/${plain.id}/send`, {})).messageId)).ask ?? null).toBeNull();
  });

  it('lo de una sola vista no sirve de respuesta: se borra al verlo', async () => {
    const m = await send(ana, con, '¿Cuál es el valor final?', { ask: { kind: 'answer' } });
    await cantSend(beto, con, 'Mira', { replyTo: m.id, viewOnce: true });
    await send(beto, con, '$12.000.000', { replyTo: m.id });
    expect((await message(ana, con, m.id)).ask).toMatchObject({ done: 1 });
  });

  it('«no puedo responder ahora» libera el chat; la nota solo la ve quien preguntó o administra', async () => {
    const m = await send(ana, obra, '¿Quién cubre el sábado?', { ask: { kind: 'answer', userIds: [beto.id, caro.id] } });
    const r = await ok(beto, `/messages/${m.id}/ask/decline`, { note: 'Estoy en el médico' });
    expect(r.message.ask).toMatchObject({ declined: 1, done: 0 });
    expect(JSON.stringify(r.message)).not.toContain('médico');
    await send(beto, obra, 'Sigo por aquí');
    expect((await detail(ana, m.id)).people!.find((p) => p.userId === beto.id)).toMatchObject({ how: 'declined', note: 'Estoy en el médico' });
    expect(JSON.stringify(await detail(caro, m.id))).not.toContain('médico');
    // A quien no se lo pidieron no lo frena.
    await send(dani, obra, 'Yo no puedo');
    await cantSend(caro, obra, 'mmm');
    await ok(ana, `/messages/${m.id}/ask/withdraw`, {});
    await send(caro, obra, 'Ya puedo escribir');
  });

  it('retirarla: quien preguntó o quien administra, nadie más', async () => {
    const m = await send(caro, obra, '¿Me prestan el andamio?', { ask: { kind: 'answer' } });
    expect(m.ask).toMatchObject({ forAll: true, total: 3 });
    await fails(dani, 403, `/messages/${m.id}/ask/withdraw`, {});
    await fails(otto, 404, `/messages/${m.id}/ask/withdraw`, {});
    const r = await ok(ana, `/messages/${m.id}/ask/withdraw`, {});
    expect(r.message.ask.withdrawnAt).toBeTruthy();
    await send(dani, obra, 'Listo');
  });

  it('borrar el mensaje suelta a todos', async () => {
    const m = await send(ana, obra, 'Me equivoqué', { ask: { kind: 'answer' } });
    await cantSend(dani, obra, 'no puedo');
    await ok(ana, `/messages/${m.id}`, undefined, 'DELETE');
    await send(dani, obra, 'ahora sí');
    await fails(ana, 404, `/messages/${m.id}/ask`);
  });

  it('hasta cinco mensajes esperando por chat; el sexto avisa', async () => {
    const sent = [];
    for (let i = 0; i < 5; i++) sent.push(await send(ana, con, `Pregunta ${i}`, { ask: { kind: 'answer' } }));
    expect((await cantSend(ana, con, 'La sexta', { ask: { kind: 'answer' } })).error.message).toContain('5 mensajes');
    await send(ana, con, 'Sin pedir nada sí sale');
    // Contestar una no contesta las demás.
    await send(beto, con, 'a la primera', { replyTo: sent[0]!.id });
    expect((await chat(beto, con))!.asks!.map((p) => p.excerpt)).toEqual(['Pregunta 1', 'Pregunta 2', 'Pregunta 3', 'Pregunta 4']);
    for (const m of sent.slice(1)) await ok(ana, `/messages/${m.id}/ask/withdraw`, {});
  });

  it('«pedir siempre»: contestar el último cubre los anteriores', async () => {
    await ok(ana, `/conversations/${con}/prefs`, { alwaysAsk: 'answer' }, 'PUT');
    expect((await chat(ana, con))!.alwaysAsk).toBe('answer');
    expect((await chat(beto, con))!.alwaysAsk).toBeUndefined();
    const all = [];
    for (let i = 0; i < 7; i++) all.push(await send(ana, con, `Auto ${i}`, { ask: { kind: 'answer', auto: true } }));
    expect((await chat(beto, con))!.asks).toHaveLength(7);
    await send(beto, con, 'Todo bien', { replyTo: all[6]!.id });
    expect((await chat(beto, con))!.asks).toBeUndefined();
    expect((await message(ana, con, all[0]!.id)).ask!.done).toBe(1);
    await ok(ana, `/conversations/${con}/prefs`, { alwaysAsk: null }, 'PUT');
    expect((await chat(ana, con))!.alwaysAsk).toBeUndefined();
  });

  it('se le pide solo a quien está en el chat', async () => {
    await cantSend(ana, obra, 'Otto no está', { ask: { kind: 'answer', userIds: [otto.id] } }, 400);
    const notas = (await ok(ana, '/me/notes', {})).id;
    await cantSend(ana, notas, 'a mí misma', { ask: { kind: 'answer' } }, 400);
    // «Siempre» en un chat sin nadie más: el mensaje sale normal.
    expect((await send(ana, notas, 'nota', { ask: { kind: 'answer', auto: true } })).ask ?? null).toBeNull();
  });
});

describe('confirmar recibido', () => {
  it('con el botón, con 👍 desde una app anterior o contestando', async () => {
    const m = await send(ana, obra, 'Mañana entra el concreto a las 6', { ask: { kind: 'receipt' } });
    await cantSend(beto, obra, 'otra cosa');
    expect((await ok(beto, `/messages/${m.id}/ask/confirm`, {})).message.ask).toMatchObject({ done: 1 });
    await ok(beto, `/messages/${m.id}/ask/confirm`, {});
    await call(`/messages/${m.id}/reactions/${encodeURIComponent('👍🏽')}`, { method: 'PUT', token: caro.token });
    await send(dani, obra, 'Recibido', { replyTo: m.id });
    const ask = (await message(ana, obra, m.id)).ask!;
    expect(ask).toMatchObject({ total: 3, done: 3, declined: 0 });
    expect(Object.fromEntries(ask.people!.map((p) => [p.userId, p.how]))).toEqual({ [beto.id]: 'button', [caro.id]: 'reaction', [dani.id]: 'reply' });
  });

  it('una reacción no contesta una pregunta, y «no puedo ahora» no aplica a un recibido', async () => {
    const q = await send(ana, con, '¿Sí o no?', { ask: { kind: 'answer' } });
    await call(`/messages/${q.id}/reactions/${encodeURIComponent('👍')}`, { method: 'PUT', token: beto.token });
    await cantSend(beto, con, 'sigo frenado');
    await fails(beto, 400, `/messages/${q.id}/ask/confirm`, {});
    await send(beto, con, 'sí', { replyTo: q.id });
    const r = await send(ana, con, 'Aviso', { ask: { kind: 'receipt' } });
    await fails(beto, 400, `/messages/${r.id}/ask/decline`, {});
    await ok(beto, `/messages/${r.id}/ask/confirm`, {});
  });

  it('«confirmar los N» deja al día el chat, menos las preguntas', async () => {
    for (let i = 0; i < 3; i++) await send(ana, con, `Aviso ${i}`, { ask: { kind: 'receipt' } });
    const q = await send(ana, con, '¿Y tú?', { ask: { kind: 'answer' } });
    const r = await ok(beto, `/conversations/${con}/asks/confirm`, {});
    expect(r.confirmed).toBe(3);
    expect(r.asks.map((p: any) => p.messageId)).toEqual([q.id]);
    await send(beto, con, 'yo también', { replyTo: q.id });
  });

  it('visto: al leerlo, quien lo pidió ve cuántos y quién', async () => {
    const m = await send(ana, obra, 'Leer el plano nuevo', { ask: { kind: 'receipt' } });
    expect(m.ask!.seen).toBe(0);
    await ok(beto, `/conversations/${obra}/read`, { seq: m.seq });
    expect((await message(ana, obra, m.id)).ask).toMatchObject({ seen: 1, done: 0 });
    expect((await detail(ana, m.id)).people!.find((p) => p.userId === beto.id)!.seenAt).toBeTruthy();
    // Quién lo vio y cuándo no lo ve cualquiera.
    expect((await detail(caro, m.id)).people!.every((p) => p.seenAt === undefined)).toBe(true);
    for (const who of [beto, caro, dani]) await ok(who, `/conversations/${obra}/asks/confirm`, {});
  });

  it('«visto» se avisa en vivo cuando se le pidió a una persona; en un grupo no se le manda a todos cada vez', async () => {
    const a = await live(ana);
    const uno = await send(ana, con, 'Te llegó el plano?', { ask: { kind: 'receipt' } });
    await ok(beto, `/conversations/${con}/read`, { seq: uno.seq });
    await a.wait((e) => e.type === 'message.updated' && e.message.id === uno.id && e.message.ask.seen === 1);
    const todos = await send(ana, obra, 'Leer el acta', { ask: { kind: 'receipt' } });
    for (const who of [beto, caro]) await ok(who, `/conversations/${obra}/read`, { seq: todos.seq });
    await settled();
    expect(a.events.filter((e: any) => e.type === 'message.updated' && e.message.id === todos.id)).toHaveLength(0);
    // La cuenta sí queda, y confirmar sí se avisa.
    expect((await detail(ana, todos.id)).seen).toBe(2);
    await ok(beto, `/messages/${todos.id}/ask/confirm`, {});
    await a.wait((e) => e.type === 'message.updated' && e.message.id === todos.id && e.message.ask.done === 1 && e.message.ask.seen === 2);
    a.close();
    await ok(beto, `/messages/${uno.id}/ask/confirm`, {});
    for (const who of [caro, dani]) await ok(who, `/conversations/${obra}/asks/confirm`, {});
  });

  it('confirmado no se puede cambiar el texto', async () => {
    const m = await send(ana, con, 'El pago es de 100', { ask: { kind: 'receipt' } });
    await ok(ana, `/messages/${m.id}`, { body: 'El pago es de 200' }, 'PATCH');
    await ok(beto, `/messages/${m.id}/ask/confirm`, {});
    await fails(ana, 409, `/messages/${m.id}`, { body: 'El pago es de 300' }, 'PATCH');
  });
});

describe('constancia', () => {
  const huella = (t: string) => createHash('sha256').update(t).digest('hex');
  it('trae el texto, las horas, quién contestó y la huella; y avisa si la respuesta cambió', async () => {
    const m = await send(ana, obra, 'Entregamos el 30 de enero. ¿De acuerdo?', { ask: { kind: 'answer', userIds: [beto.id, caro.id] } });
    const r = await send(beto, obra, 'De acuerdo', { replyTo: m.id });
    const p = await ok<AskProofDTO>(ana, `/messages/${m.id}/ask/proof`);
    expect(p).toMatchObject({ kind: 'answer', text: m.body, textSha256: huella(m.body), author: { name: 'Ana' }, conversationName: 'Obra' });
    expect(p.people).toHaveLength(2);
    expect(p.people[0]).toMatchObject({ name: 'Beto', how: 'reply', reply: 'De acuerdo', replySha256: huella('De acuerdo') });
    expect(p.people[0]!.replyChanged).toBeUndefined();
    await ok(beto, `/messages/${r.id}`, { body: 'No estoy de acuerdo' }, 'PATCH');
    expect((await ok<AskProofDTO>(ana, `/messages/${m.id}/ask/proof`)).people[0]).toMatchObject({ replyChanged: true, replySha256: huella('De acuerdo') });
    // A quien se lo pidieron ve solo lo suyo; a los demás no les corresponde.
    expect((await ok<AskProofDTO>(beto, `/messages/${m.id}/ask/proof`)).people.map((x) => x.name)).toEqual(['Beto']);
    await fails(dani, 403, `/messages/${m.id}/ask/proof`);
    await fails(otto, 404, `/messages/${m.id}/ask/proof`);
    await ok(ana, `/messages/${m.id}/ask/withdraw`, {});
  });
});

describe('escribir deja leído el chat', () => {
  it('reenviar algo a un chat sin abrirlo no lo deja leído', async () => {
    const g = await group(ana, 'Proveedores', [beto]);
    await send(ana, g, 'Ojo @Beto', { mentions: [{ userId: beto.id, start: 4, length: 5 }] });
    await send(ana, g, 'Otra cosa sin leer');
    const antes = (await chat(beto, g))!.unread;
    expect(antes).toBeGreaterThan(1);
    const src = await send(beto, con, 'La cotización');
    await send(beto, g, 'La cotización', { forwarded: { source: 'tiecoms', author: 'Beto', sentAt: src.createdAt, fromConversationId: con } });
    // Lo suyo no cuenta como sin leer, y lo de antes sigue pendiente.
    expect((await chat(beto, g))!.unread).toBeGreaterThanOrEqual(antes);
    expect((await chat(beto, g))!.unreadMentions).toBe(1);
  });

  it('quien contesta sin bajar hasta el final ya no lo ve pendiente, pero sí sus menciones', async () => {
    const g = await group(ana, 'Comunicaciones', [beto]);
    for (let i = 0; i < 6; i++) await send(ana, g, `Mensaje ${i}`);
    await send(ana, g, 'Ojo @Beto', { mentions: [{ userId: beto.id, start: 4, length: 5 }] });
    expect((await chat(beto, g))!.unread).toBeGreaterThan(5);
    const b = await live(beto);
    await send(beto, g, 'Ya les escribo');
    await b.wait((e) => e.type === 'read.updated' && e.conversationId === g);
    b.close();
    const c = (await chat(beto, g))!;
    expect(c.unread).toBe(0);
    const inbox = await ok(beto, '/mentions');
    expect(JSON.stringify(inbox)).toContain('Ojo @Beto');
  });

  it('lo que marqué «no leído» a mano se queda así aunque escriba; se quita al leer', async () => {
    const g = await group(ana, 'Para después', [beto]);
    await send(ana, g, 'Uno');
    const pide = await send(ana, g, '¿Quedamos en eso?', { ask: { kind: 'receipt' } });
    const marked = await ok(beto, `/conversations/${g}/unread`, { seq: pide.seq });
    // Desde una app anterior, que no se frena por lo que le piden.
    const old = (body: string) => send(beto, g, body, { showsAsks: undefined });
    await old('Luego lo miro');
    expect(await chat(beto, g)).toMatchObject({ lastReadSeq: marked.lastReadSeq, readRevision: marked.readRevision, unread: 2 });
    // Tampoco figura como visto lo que me piden confirmar.
    expect((await detail(ana, pide.id)).seen).toBe(0);
    // Volver a decir que leí hasta donde ya iba no la quita; leer lo que quedaba, sí. Desde ahí escribir vuelve a dejarlo leído.
    await ok(beto, `/conversations/${g}/read`, { seq: marked.lastReadSeq });
    const mine = await old('Sigue pendiente');
    expect((await chat(beto, g))!.unread).toBe(3);
    await ok(beto, `/conversations/${g}/read`, { seq: mine.seq });
    expect((await detail(ana, pide.id)).seen).toBe(1);
    await send(ana, g, 'Dos'); await send(ana, g, 'Tres');
    await old('Ya');
    expect((await chat(beto, g))!.unread).toBe(0);
  });
});
