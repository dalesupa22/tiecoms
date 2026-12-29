/**
 * Con quién hablo (CH140): WhatsApp y correo de una persona, un grupo y una relación con mucha gente. Necesita el API (API_URL) con su
 * base (DATABASE_URL) y test/fake-mail.mjs (FAKE_MAIL). WhatsApp entra como lo guarda el puente, sin hablar con WhatsApp de verdad.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asksFor, brandOf, cleanSnippet, isCourtesy, isRobot, mayAsk, namedAfter, pendingIn, phoneText, sameName, waDigits, waSame } from '@tiecoms/contracts';
import { pool } from '../src/db.ts';
import { storeAliases, storeMessages, upsertChats, upsertContacts, type MsgRow, type Session } from '../src/modules/wa-sync.ts';

const API = process.env.API_URL ?? 'http://localhost:3097', FAKE = process.env.FAKE_MAIL ?? 'http://localhost:59397', run = randomUUID().slice(0, 8);
interface Actor { token: string; id: string; orgId: string }
const ip = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
// Desde otra dirección: los topes por minuto son por IP, y otros archivos usan el mismo servidor.
const FROM = ip();
async function call(path: string, o: { method?: string; token?: string; body?: unknown } = {}) {
  const res = await fetch(`${API}/api/v1${path}`, { method: o.method ?? (o.body ? 'POST' : 'GET'), headers: { 'x-forwarded-for': FROM, ...(o.body ? { 'content-type': 'application/json' } : {}), ...(o.token ? { authorization: `Bearer ${o.token}` } : {}) }, body: o.body ? JSON.stringify(o.body) : undefined });
  return { status: res.status, json: (await res.json().catch(() => ({}))) as any };
}
async function signup(name: string): Promise<Actor> {
  const res = await fetch(`${API}/api/v1/auth/signup`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip() }, body: JSON.stringify({
    name, email: `${name.toLowerCase().replace(/\s/g, '.')}.pc.${run}@example.com`, password: 'clave-segura-123', orgName: `${name} SAS ${run}`, device: { deviceId: randomUUID(), name: 'vitest', platform: 'web' } }) });
  const j: any = await res.json(); expect(res.status).toBe(200);
  return { token: j.accessToken, id: j.user.id, orgId: j.user.primaryOrgId };
}
const jid = (d: string) => `${d}@s.whatsapp.net`, DAY = 86_400_000, MIN = 60_000;
let n = 0;
const msg = (chat: string, body: string, ago: number, more: Partial<MsgRow> = {}): MsgRow => ({ chat, id: `m${run}${n++}`, fromMe: false, authorJid: null, authorName: null, kind: 'text', body, sentAt: new Date(Date.now() - ago), ...more });
async function group(owner: Actor, name: string, members: Actor[]) {
  const id = randomUUID();
  await pool.query("INSERT INTO conversations (id, kind, name, created_by) VALUES ($1,'multi',$2,$3)", [id, name, owner.id]);
  for (const u of [owner, ...members]) await pool.query('INSERT INTO conversation_memberships (conversation_id, user_id) VALUES ($1,$2)', [id, u.id]);
  return id;
}

describe('reglas', () => {
  it('espera quien pide algo; quien solo cuenta algo, no', () => {
    const names = ['Danny Suárez', 'Valeria Quispe'], yes = ['¿Quién firma por ustedes?', 'Me confirmas el correo', 'me confirma por favor', 'Nos ayudan con el comprobante', 'avísame', 'Avisame cuando salga', 'Mándamelo porfa', 'Cuénteme cómo le fue', 'Dime', 'digame', 'Gracias llámame', 'Lo necesito para el permiso.', 'Necesitamos el poder del representante', 'Me falta el certificado bancario',
  'falta tu firma', 'Señor Danny, el doctor pregunta si la reunión es virtual.', 'Quería preguntarte algo', 'quisiera saber si ya salió', 'Le agradezco me confirme', 'Le agradecería la respuesta', 'solicitamos el documento', 'Cuando puedas me llamas', 'Tienes un minuto', 'como vas', 'Hola Danny como vas', 'Buenas tardes doctor, qué pasó con el contrato', 'cuando sale el pago', 'Cuándo sale el pago', 'Listo, y cuándo nos vemos',
  'Buenos días', 'Hola', 'Hola Danny buen día', 'Danny', '🎤 Nota de voz', 'puedes revisar el contrato', 'ya puedes firmar', 'Podrías enviarme el RUT', 'Quedo pendiente de tu respuesta', 'Quedamos atentos a sus comentarios', 'Es urgente', 'a qué hora', 'te pido el favor', 'será que llega hoy', 'Can you send it', 'please advise', 'let me know', 'we need the file', 'Any update', 'could you call me', 'Danny me regalas el número', 'Envíenos el soporte', 'Espero tu confirmación'];
    const no = ['Ya radiqué los papeles, te paso el cargo.', '📎 Cargo de recepción.pdf', '📷 Foto', 'Te aviso apenas salga. Gracias.', 'Unas tres semanas. Te aviso apenas salga. Gracias.', 'Les comparto el resumen de los cambios que empiezan en enero. El que más los toca es el de servicios digitales.', 'Te mando el contrato', 'Nos vemos el viernes.', 'El doctor confirma para el jueves.', 'El banco nos confirma que ya salió el pago', 'Gracias', 'ok 👍', 'Perfecto, gracias.', 'Listo, quedo atenta', 'Va adjunto. Quedo atento a cualquier inquietud', 'Feliz fin de semana', 'Un abrazo', 'Que tengas buen día', 'Saludos', 'Subí el cuadro comparativo.', 'La minuta está conforme.', 'Milagros, el informe queda el lunes. Me falta ver el código fuente.', 'No necesitamos nada más', 'Mira https://x.co/a?b=1', 'https://x.co/?q=hola', 'Radicada. El pago sale el viernes, les mando el soporte por aquí.', 'Qué bueno, me alegra', 'Claro, cómo no', 'Como acordamos, va el contrato', 'Cuando llegue te aviso', 'Mañana a mediodía la tiene.', 'See you tomorrow', 'I sent the file', '', '😂'];
    expect(yes.filter((x) => !asksFor(x, names))).toEqual([]); expect(no.filter((x) => asksFor(x, names))).toEqual([]);
    // Un correo largo llega recortado: puede pedir algo al final, así que cuenta hasta abrirlo.
    expect([mayAsk('Les comparto el resumen de los cambios.'), mayAsk(`Les comparto el resumen ${'de los cambios '.repeat(12)}`)]).toEqual([false, true]);
  });
  it('un texto raro no la demora', () => {
    const t = Date.now();
    for (const x of ['a '.repeat(10000), 'me '.repeat(7000), 'x'.repeat(20000), 'hola, '.repeat(4000), 'https://'.repeat(3000), 'necesit'.repeat(3000), ' y '.repeat(7000), '.\n'.repeat(10000)]) asksFor(x);
    expect(Date.now() - t).toBeLessThan(500);
  });
  it('un «gracias» cierra; una pregunta o un saludo no', () => {
    const names = ['Leo Ruiz', 'Ana Torres'];
    for (const x of ['Gracias', 'Muchas gracias Leo!', 'ok 👍', '👍', 'Listo, quedo atenta', 'Gracias, buen día', 'Sí']) expect([x, isCourtesy(x, names)]).toEqual([x, true]);
    for (const x of ['Buenos días', '¿Ok?', 'Gracias, ¿me mandas la factura?', 'Gracias llámame', 'Te mando el contrato', '🎤 Nota de voz', '📷 Foto']) expect([x, isCourtesy(x, names)]).toEqual([x, false]);
  });
  it('lo pendiente es lo que pidió, no el «gracias» de después; ni lo contestado, ni lo viejo, ni lo que ya marqué', () => {
    const at = (days: number) => new Date(Date.now() - days * DAY).toISOString(), m = (text: string, days: number, more = {}) => ({ mine: false, text, at: at(days), ...more });
    const tail = [m('Gracias, Leo', 1), m('Ya la vi', 1.5), m('¿Me la mandas?', 2), m('¿Y el contrato?', 3), m('Listo', 4, { mine: true }), m('¿Vienes?', 5)];
    expect(pendingIn(tail, ['Leo'])?.text).toBe('¿Me la mandas?');
    expect(pendingIn(tail, ['Leo'], Date.parse(at(2)))).toBeNull();
    expect(pendingIn([m('Ok', 1, { seen: true }), ...tail.slice(1)], [])).toBeNull();
    expect(pendingIn([m('Gracias', 1), m('¿Sigue en pie?', 200)], [])).toBeNull();
    expect(pendingIn([m('', 1, { voice: true })], [])?.text).toBe(''); expect(pendingIn([m('', 1)], [])).toBeNull(); expect(pendingIn([], [])).toBeNull();
  });
  it('el resumen de un correo queda sin lo citado, y una reacción es su emoji', () => {
    expect(cleanSnippet('Muchas gracias. El mié, 2 dic 2026 a la(s) 12:54 p.m., Ana (ana@sur.example) es')).toBe('Muchas gracias.');
    expect(cleanSnippet('Ok thanks On Wed, Dec 2, 2026 at 3:00 PM Leo')).toBe('Ok thanks');
    expect(cleanSnippet('Nos vemos. El miércoles, si quieres, almorzamos')).toBe('Nos vemos. El miércoles, si quieres, almorzamos');
    expect(cleanSnippet('👍 Ana Torres reaccionó a través de Gmail El mar')).toBe('👍');
    expect(cleanSnippet('Listo. El 2 de diciembre de 2026, 12:54, Ana Torres <ana@sur.example> escribió: Hola')).toBe('Listo.');
    expect(cleanSnippet('Ok. On Wednesday, December 2, 2026 at 3:00 PM, Ana Torres wrote: Hi')).toBe('Ok.');
    // Una fecha en una frase no es una cita, y lo que se pregunta después cuenta.
    for (const x of ['La audiencia es el 15 de enero de 2027, ¿puedes ir?', 'Te pago el 15 de enero', 'Confirmo que el 3 de marzo de 2027 firmamos. ¿Me envías el contrato?', 'Hola. El 15 de enero de 2027 firmamos, ¿te sirve?']) { expect(cleanSnippet(x)).toBe(x); expect(mayAsk(cleanSnippet(x))).toBe(mayAsk(x)); }
    // Tampoco la despedida con la firma, que además haría creer que falta responder.
    expect(cleanSnippet('Va el anexo con los cambios. Saludos, *Ana Torres* Datos personales Sur <https://sur.example>')).toBe('Va el anexo con los cambios.');
    expect(cleanSnippet('Perfecto, gracias. Atentamente, Ana Torres Gerente')).toBe('Perfecto, gracias.');
    expect(cleanSnippet('I will send it tomorrow. Best regards, Ana')).toBe('I will send it tomorrow.');
    // Lo que abre el correo, o va en la mitad, se queda.
    for (const x of ['Buenos días Leo. Cordial saludo, Adjunto el contrato', 'Gracias por todo. Un abrazo. Mañana te llamo', 'Dale saludos a Ana de mi parte', 'Buenas tardes Leo, Saludos, Te cuento que ya quedó', 'Son 3*4*5 cajas']) expect(cleanSnippet(x)).toBe(x);
    const t0 = performance.now(); for (const x of ['Saludos '.repeat(75), `Uno dos tres Saludos,${' '.repeat(560)}`, '*'.repeat(600)]) for (let i = 0; i < 200; i++) cleanSnippet(x);
    expect(performance.now() - t0).toBeLessThan(300);
  });
  it('cómo guarda uno a la gente de una empresa', () => {
    expect([brandOf('Andina Legal'), brandOf('Estudio Quito'), brandOf('Notaría Central S.A.S.'), brandOf('Central')]).toEqual([['andina'], ['estudio', 'quito'], ['notaria', 'central'], []]);
    for (const [name, company] of [['Teresa Andina Pagos', 'Andina Legal'], ['Andina Legal recepción', 'Andina Legal'], ['Juan Estudio Quito', 'Estudio Quito'], ['Ana Banco Cali', 'Banco de Cali']] as const) expect(namedAfter(name, company)).toBe(true);
    // Un nombre de pila, un país o una palabra suelta no dicen nada.
    for (const [name, company] of [['Carmen Pérez', 'Colegio del Carmen'], ['Juan Quito', 'Estudio Quito'], ['Juan Cali', 'Banco de Cali'], ['Wilmer Notaría', 'Notaría Central']] as const) expect(namedAfter(name, company)).toBe(false);
    expect([namedAfter('Andina · urgentes', 'Andina Legal', true), namedAfter('Norte – Estudio Quito', 'Estudio Quito', true), namedAfter('Paseo Quito', 'Estudio Quito', true)]).toEqual([true, true, false]);
  });
  it('números: con indicativo, sin él se usa el mío, y los que WhatsApp guarda de dos formas', () => {
    expect([waDigits('300 123 4567'), waDigits('+1 305 555 1234'), waDigits('(305) 555-1234', '13055550000'), waDigits('5551234')]).toEqual(['573001234567', '13055551234', '13055551234', null]);
    expect(waSame('525512345678')).toContain('5215512345678'); expect(waSame('573001234567')).toEqual(['573001234567']);
    expect(['573005750500', '51987654301', '13055551234', '5215512345678', '442071234567'].map(phoneText)).toEqual(['+57 300 5750500', '+51 987 654 301', '+1 305 555 1234', '+521 55 1234 5678', '+442071234567']);
    expect([sameName('Ana Torres', 'Torres, Ana María'), sameName('Ana Torres', 'Ana Gómez')]).toEqual([true, false]);
    expect(['no-reply@x.co', 'notificaciones@x.co', 'noelia@x.co'].map(isRobot)).toEqual([true, true, false]);
  });
});

describe('con el API', () => {
  let leo: Actor, ana: Actor, eva: Actor, luz: Actor, dm: string, work: string, personal: any, business: any, sp: Session, sb: Session;
  // Números propios de esta corrida: la base de pruebas se comparte con otros archivos.
  const tail = String(Math.floor(Math.random() * 9e6) + 1e6), ANA1 = `57300${tail}`, ANA2 = `57310${tail}`, EVA = `57320${tail}`, LUZ = `57315${tail}`, NEW = `57301${tail}`, BANK = `57302${tail}`;
  const wa = (path: string, a = leo) => call(`/whatsapp/with${path}`, { token: a.token });
  const done = (of: object, at: string, more = {}, a = leo) => call('/people/done', { token: a.token, body: { of, at, ...more } });
  const save = (a: Actor, personId: string, address: string, more = {}) => call('/mail/contacts', { token: a.token, body: { personId, channel: 'whatsapp', address, ...more } });
  const locked = (s: Session, chat: string, on: boolean) => pool.query('UPDATE wa_chats SET wa_locked = $3 WHERE account_id = $1 AND jid = $2', [s.id, chat, on]);

  beforeAll(async () => {
    [leo, ana, eva, luz] = [await signup('Leo Ruiz'), await signup('Ana Torres'), await signup('Eva Paz'), await signup('Luz Mora')];
    await pool.query('UPDATE users SET primary_org_id = $2, profile_phone = $3 WHERE id = $1', [eva.id, leo.orgId, `+${EVA}`]);
    await pool.query("INSERT INTO organization_memberships (org_id, user_id, role) VALUES ($1,$2,'member') ON CONFLICT DO NOTHING", [leo.orgId, eva.id]);
    // En su perfil está sin indicativo, como lo escribe casi todo el mundo.
    await pool.query('UPDATE users SET profile_phone = $2 WHERE id = $1', [ana.id, ANA1.slice(2)]);
    work = await group(leo, `Cobros ${run}`, [ana, eva]); dm = randomUUID();
    await pool.query("INSERT INTO conversations (id, kind, dm_key, created_by) VALUES ($1,'direct',$2,$3)", [dm, [leo.id, ana.id].sort().join(':'), leo.id]);
    for (const u of [leo, ana]) await pool.query('INSERT INTO conversation_memberships (conversation_id, user_id) VALUES ($1,$2)', [dm, u.id]);
    personal = (await call('/whatsapp/accounts', { token: leo.token, body: { label: 'Personal', kind: 'personal' } })).json;
    business = (await call('/whatsapp/accounts', { token: leo.token, body: { label: 'Empresa', kind: 'business' } })).json;
    await pool.query("UPDATE wa_accounts SET status='connected', phone='573009999999', privacy_synced_at=now(), lease_owner='fixture', lease_until=now()+interval '1 hour' WHERE id = ANY($1)", [[personal.id, business.id]]);
    const session = (acc: any): Session => ({ id: acc.id, userId: leo.id, kind: acc.kind, pairPhone: null, sock: null, stopping: false, retries: 0, registered: true, me: '573009999999@s.whatsapp.net', notifyTimer: null });
    sp = session(personal); sb = session(business);
  });
  afterAll(async () => { await pool.end(); });

  it('sin chats no inventa nada: dice qué número tiene y qué cuentas miró', async () => {
    const r = await wa(`/person/${ana.id}`);
    expect(r.json).toMatchObject({ numbers: [{ id: null, address: ANA1 }], chats: [], groups: [] });
    expect(r.json.accounts.map((a: any) => [a.label, a.ready])).toEqual([['Personal', true], ['Empresa', true]]);
    expect((await wa('')).json).toEqual({ accounts: 2, people: [], chats: [] });
  });
  it('dos números y dos cuentas: cada chat con lo último, si falta responder, y sin marcar nada como leído', async () => {
    await storeMessages(sp, [msg(jid(ANA1), 'Listo, te aviso', 3 * DAY, { fromMe: true }), msg(jid(ANA1), '¿Me mandas la factura?', 50 * MIN), msg(jid(ANA1), 'Gracias', 49 * MIN)], true);
    // Lo que llegó y lo que contesté, traídos de una vez: el contador del chat queda en 1, pero ya lo vi.
    await storeMessages(sb, [msg(jid(ANA2), 'Hola', 2 * DAY), msg(jid(ANA2), 'Ya quedó', DAY, { fromMe: true })], true);
    expect((await pool.query('SELECT unread FROM wa_chats WHERE account_id = $1 AND jid = $2', [sb.id, jid(ANA2)])).rows[0].unread).toBe(1);
    // El número del perfil sale solo; el otro, cuando lo guardo.
    expect((await wa(`/person/${ana.id}`)).json.chats.map((c: any) => c.phone)).toEqual([ANA1]);
    expect((await save(leo, ana.id, `+57 ${ANA2.slice(2, 5)} ${ANA2.slice(5)}`, { label: 'personal' })).json).toMatchObject({ channel: 'whatsapp', address: ANA2, label: 'personal' });
    for (let i = 0; i < 2; i++) {
      const r = (await wa(`/person/${ana.id}`)).json;
      expect(r.numbers.map((x: any) => x.address)).toEqual([ANA2, ANA1]);
      expect(r.chats.map((c: any) => [c.phone, c.accountLabel, c.unread, c.owed?.text, c.last.mine, c.last.text, c.personId === ana.id])).toEqual([[ANA1, 'Personal', 2, '¿Me mandas la factura?', false, 'Gracias', true], [ANA2, 'Empresa', 0, undefined, true, 'Ya quedó', true]]);
    }
    expect((await wa('')).json).toMatchObject({ accounts: 2, people: [ana.id] });
    // Eva, con sus propias cuentas (ninguna), no ve nada de lo de Leo.
    expect((await wa(`/person/${ana.id}`, eva)).json).toMatchObject({ accounts: [], chats: [] });
    expect((await wa(`/person/${luz.id}`)).status).toBe(404); expect((await save(leo, luz.id, LUZ)).status).toBe(404);
  });
  it('si ya reaccioné a lo último, no falta responder', async () => {
    const last = (await pool.query('SELECT id FROM wa_messages WHERE account_id = $1 AND chat_jid = $2 ORDER BY sent_at DESC LIMIT 1', [sp.id, jid(ANA1)])).rows[0].id;
    await pool.query("UPDATE wa_messages SET reactions = jsonb_build_object('573009999999@s.whatsapp.net', jsonb_build_object('emoji','👍','name','Leo')) WHERE account_id = $1 AND id = $2", [sp.id, last]);
    expect((await wa(`/person/${ana.id}`)).json.chats[0].owed).toBeNull();
    await pool.query('UPDATE wa_messages SET reactions = NULL WHERE account_id = $1 AND id = $2', [sp.id, last]);
  });
  it('«Ya está»: deja de faltar solo para mí, se puede deshacer, y vuelve si escribe algo después', async () => {
    const owed = async () => (await wa(`/person/${ana.id}`)).json.chats[0].owed, was = await owed(), of = { channel: 'whatsapp', accountId: personal.id, jid: jid(ANA1) };
    expect(was.text).toBe('¿Me mandas la factura?');
    expect((await done(of, was.at, {}, eva)).status).toBe(404); expect(await owed()).toEqual(was);
    expect((await done(of, was.at)).status).toBe(200); expect(await owed()).toBeNull();
    expect((await call('/whatsapp/with/many', { token: leo.token, body: { people: [ana.id], orgs: [ana.orgId] } })).json.chats.map((c: any) => c.owed)).toEqual([null, null]);
    await done(of, was.at, { undo: true }); expect(await owed()).toEqual(was);
    // Aunque digan una fecha de mañana, lo que escriba después de hoy sí falta.
    await done(of, new Date(Date.now() + 5 * DAY).toISOString()); expect(await owed()).toBeNull();
    await storeMessages(sp, [msg(jid(ANA1), '¿Pudiste?', -1000)], true); expect((await owed()).text).toBe('¿Pudiste?');
    await pool.query("DELETE FROM wa_messages WHERE account_id = $1 AND body = '¿Pudiste?'", [sp.id]); await pool.query('UPDATE wa_chats SET unread = 2 WHERE account_id = $1 AND jid = $2', [sp.id, jid(ANA1)]);
    await done(of, was.at, { undo: true });
  });
  it('la misma persona con dirección LID es un solo chat', async () => {
    const lid = `99${tail}@lid`;
    await storeAliases(sb, [{ lid, pn: jid(ANA1) }]);
    await pool.query("INSERT INTO wa_chats (account_id, jid, is_group, last_message_at) VALUES ($1,$2,false,now()) ON CONFLICT DO NOTHING", [sb.id, lid]);
    await pool.query("INSERT INTO wa_messages (account_id, chat_jid, id, from_me, kind, body, sent_at) VALUES ($1,$2,$3,false,'text','Desde la otra','2026-01-01')", [sb.id, lid, `lid${run}`]);
    const chats = (await wa(`/person/${ana.id}`)).json.chats.filter((c: any) => c.accountId === business.id);
    expect(chats.map((c: any) => c.phone).sort()).toEqual([ANA1, ANA2].sort());
    await pool.query('DELETE FROM wa_messages WHERE chat_jid = $1', [lid]); await pool.query('DELETE FROM wa_chats WHERE jid = $1', [lid]); await pool.query('DELETE FROM wa_jid_alias WHERE lid = $1', [lid]);
  });
  it('un chat bloqueado en WhatsApp no aparece en ninguna parte', async () => {
    await upsertContacts(sp, [{ id: jid(ANA1), name: 'Ana Torres' }]);
    await locked(sp, jid(ANA1), true);
    const seen = JSON.stringify([(await wa(`/person/${ana.id}`)).json.chats, (await wa(`/chat/${dm}`)).json.chats, (await wa('/contacts?q=ana')).json, (await call('/whatsapp/with/many', { token: leo.token, body: { people: [ana.id], orgs: [ana.orgId] } })).json.chats]);
    expect(seen).not.toContain(ANA1); expect(seen).not.toContain('factura');
    await locked(sp, jid(ANA1), false);
    expect((await wa(`/person/${ana.id}`)).json.chats).toHaveLength(2);
    // Mientras una cuenta comprueba lo privado, de ella no sale nada, y se dice.
    await pool.query('UPDATE wa_accounts SET privacy_synced_at = NULL WHERE id = $1', [sp.id]);
    const r = (await wa(`/person/${ana.id}`)).json;
    expect(r.accounts.map((a: any) => a.ready)).toEqual([false, true]); expect(r.chats.map((c: any) => c.phone)).toEqual([ANA2]);
    await pool.query('UPDATE wa_accounts SET privacy_synced_at = now() WHERE id = $1', [sp.id]);
  });
  it('un chat que oculté en chaggu tampoco aparece, aunque lo haya ocultado por su otra dirección', async () => {
    const lid = `98${tail}@lid`, hide = (chat: string, on: boolean) => pool.query('UPDATE wa_chats SET hidden = $3 WHERE account_id = $1 AND jid = $2', [sp.id, chat, on]);
    const all = async () => JSON.stringify([(await wa(`/person/${ana.id}`)).json.chats, (await wa(`/chat/${dm}`)).json.chats, (await wa('/contacts?q=ana')).json, (await wa('')).json.chats, (await call('/whatsapp/with/many', { token: leo.token, body: { people: [ana.id], orgs: [ana.orgId] } })).json.chats]);
    expect(await all()).toContain('factura');
    await hide(jid(ANA1), true); expect(await all()).not.toContain('factura'); await hide(jid(ANA1), false);
    await storeAliases(sp, [{ lid, pn: jid(ANA1) }]); await pool.query('INSERT INTO wa_chats (account_id, jid, is_group, hidden) VALUES ($1,$2,false,true) ON CONFLICT (account_id, jid) DO UPDATE SET hidden = true', [sp.id, lid]);
    expect(await all()).not.toContain('factura');
    await pool.query('DELETE FROM wa_chats WHERE jid = $1', [lid]); await pool.query('DELETE FROM wa_jid_alias WHERE lid = $1', [lid]);
    expect(await all()).toContain('factura');
  });
  it('sugiere números de mis contactos con su nombre, y lo que rechazo o quito no vuelve', async () => {
    await upsertContacts(sp, [{ id: jid(NEW), name: 'Ana Torres (casa)' }, { id: jid(BANK), name: 'Ana Gómez' }]);
    const ask = async () => (await wa(`/person/${ana.id}/suggest`)).json.suggestions.map((s: any) => s.phone);
    expect(await ask()).toEqual([NEW]);
    await save(leo, ana.id, NEW, { rejected: true }); expect(await ask()).toEqual([]);
    const c = (await save(leo, ana.id, NEW)).json; expect(c.address).toBe(NEW);
    expect((await save(leo, eva.id, NEW)).status).toBe(409);
    expect((await call(`/mail/contacts/${c.id}`, { token: leo.token, method: 'DELETE' })).status).toBe(200); expect(await ask()).toEqual([]);
    expect((await save(leo, ana.id, '3009999999')).status).toBe(400); expect((await save(leo, ana.id, '555')).status).toBe(400);
    // «Ese no es»: el del perfil también se puede quitar.
    await save(leo, ana.id, ANA1, { rejected: true });
    expect((await wa(`/person/${ana.id}`)).json.numbers.map((x: any) => x.address)).toEqual([ANA2]);
    await save(leo, ana.id, ANA1); expect((await wa('/contacts?q=ana%20tor')).json.people.map((p: any) => p.name)).toContain('Ana Torres (casa)');
  });
  it('en un grupo: solo el que pongo a mano; sugiere el que tiene a la misma gente, y en uno anónimo ni eso', async () => {
    const G = `g${run}@g.us`, BIG = `big${run}@g.us`;
    await upsertChats(sp, [{ jid: G, name: 'Cobros Sur', isGroup: true, participants: 4 }, { jid: BIG, name: 'Copropiedad', isGroup: true, participants: 300 }]);
    const members = JSON.stringify([ANA1, EVA, LUZ].map((d) => ({ jid: jid(d), pn: jid(d), admin: null })));
    await pool.query('UPDATE wa_chats SET members = $2 WHERE jid = ANY($1)', [[G, BIG], members]);
    await storeMessages(sp, [msg(G, 'Subo el contrato', 30 * MIN, { authorJid: jid(LUZ), authorName: 'Luz M.' })], true);
    const at = async () => { const r = (await wa(`/chat/${work}`)).json; return [r.chats.map((c: any) => c.name), r.groups.map((c: any) => [c.name, c.common])]; };
    expect(await at()).toEqual([[], [['Cobros Sur', 2]]]);
    const link = (state: string | null, who = leo) => call(`/whatsapp/with/chat/${work}/link`, { token: who.token, method: 'PUT', body: { accountId: personal.id, jid: G, state } });
    expect((await link('linked', eva)).status).toBe(404);
    expect((await link('linked')).status).toBe(200); expect(await at()).toEqual([['Cobros Sur'], []]);
    const chat = (await wa(`/chat/${work}`)).json.chats[0];
    expect(chat).toMatchObject({ linked: true, isGroup: true, owed: null, unread: 1, last: { author: 'Luz M.', text: 'Subo el contrato' } });
    expect((await wa('')).json.chats).toEqual([work]);
    // Es solo para quien lo puso.
    expect((await wa(`/chat/${work}`, eva)).json.chats).toEqual([]);
    await link('hidden'); expect(await at()).toEqual([[], []]);
    await link(null);
    const place = (await pool.query("INSERT INTO workspaces (name, owning_org_id, created_by) VALUES ('C', $1, $2) RETURNING id", [leo.orgId, leo.id])).rows[0].id;
    await pool.query('INSERT INTO communities (workspace_id) VALUES ($1)', [place]);
    await pool.query('INSERT INTO anon_rooms (community_id, conversation_id) VALUES ($1,$2)', [place, work]);
    expect((await wa(`/chat/${work}`)).json).toMatchObject({ chats: [], groups: [], numbers: [] });
    await pool.query('UPDATE anon_rooms SET archived_at = now() WHERE conversation_id = $1', [work]);
    // En la ficha de Ana: los grupos donde coincidimos.
    expect((await wa(`/person/${ana.id}`)).json.groups.map((g: any) => g.name)).toEqual(['Cobros Sur', 'Copropiedad']);
    expect((await wa(`/chat/${dm}`)).json.chats.map((c: any) => c.phone)).toEqual([ANA1, ANA2]);
  });
  it('lo último que dijo cada quien en chaggu: solo en mis chats, y en el directo si espera respuesta', async () => {
    const say = async (a: Actor, chat: string, body: string) => { const r = await call(`/conversations/${chat}/messages`, { token: a.token, body: { clientMessageId: randomUUID(), body } }); expect(r.status).toBeLessThan(300); return (r.json.message ?? r.json) as any; };
    const ask = async (a = leo) => (await call('/people/said', { token: a.token, body: { people: [ana.id, eva.id, luz.id], chats: [work] } })).json.people;
    expect(await ask()).toEqual([]);
    const other = await group(ana, `Sin Leo ${run}`, [eva]);
    await say(ana, work, 'El contrato ya está firmado'); await say(eva, work, 'Lo subo hoy'); await say(ana, other, 'Esto Leo no lo ve');
    const seen = await ask();
    expect(seen.map((x: any) => [x.personId, x.said.body, x.said.conversationId === work, x.owed]).sort()).toEqual([[ana.id, 'El contrato ya está firmado', true, null], [eva.id, 'Lo subo hoy', true, null]].sort());
    // El directo entra solo, sin pedirlo.
    const q = await say(ana, dm, '¿Me confirmas la hora?'), hers = async () => (await ask()).find((x: any) => x.personId === ana.id), due = { body: '¿Me confirmas la hora?', conversationId: dm };
    expect(await hers()).toMatchObject({ owed: due, said: due });
    // Aunque después escriba en un grupo, lo que me preguntó a mí sigue pendiente.
    await say(ana, work, 'Subí el anexo'); expect(await hers()).toMatchObject({ owed: due, said: { body: 'Subí el anexo', conversationId: work } });
    const react = (method: string) => call(`/messages/${q.id}/reactions/${encodeURIComponent('👍')}`, { token: leo.token, method });
    expect((await react('PUT')).status).toBe(200); expect((await hers()).owed).toBeNull();
    expect((await react('DELETE')).status).toBe(200); expect((await hers()).owed).toMatchObject(due);
    const of = { channel: 'chaggu', conversationId: dm }, at = (await hers()).owed.createdAt;
    expect((await done(of, at, {}, luz)).status).toBe(404); expect((await done(of, at)).status).toBe(200); expect((await hers()).owed).toBeNull();
    await done(of, at, { undo: true }); expect((await hers()).owed).toMatchObject(due);
    await say(leo, dm, 'A las 3'); expect((await hers()).owed).toBeNull();
    await say(ana, dm, 'Gracias, Leo'); expect(await hers()).toMatchObject({ owed: null, said: { body: 'Gracias, Leo' } });
    // Lo borrado y lo de antes de que yo entrara no cuentan. Quien no conozco no sale, y a otro no le cuentan lo mío.
    await pool.query("UPDATE messages SET deleted_at = now() WHERE conversation_id = ANY($1) AND body IN ('Gracias, Leo', 'Subí el anexo')", [[dm, work]]);
    expect((await ask()).find((x: any) => x.personId === ana.id).said.body).toBe('¿Me confirmas la hora?');
    await pool.query('UPDATE conversation_memberships SET history_from_seq = 100 WHERE conversation_id = $1 AND user_id = $2', [work, leo.id]);
    expect((await ask()).map((x: any) => x.personId)).toEqual([ana.id]);
    await pool.query('UPDATE conversation_memberships SET history_from_seq = 0 WHERE conversation_id = $1 AND user_id = $2', [work, leo.id]);
    expect((await ask(luz))).toEqual([]); expect(JSON.stringify(await ask(eva))).not.toContain('confirmas la hora');
  });
  it('contestar por chaggu también es contestar lo que pidió por WhatsApp; lo que escriba después vuelve a faltar', async () => {
    const owed = async () => (await wa(`/person/${ana.id}`)).json.chats.find((c: any) => c.phone === ANA1).owed, all = async () => (await call('/whatsapp/with/many', { token: leo.token, body: { people: [ana.id], orgs: [ana.orgId] } })).json.chats.map((c: any) => c.owed?.text ?? null);
    // Leo acaba de escribirle en el directo, después de «¿Me mandas la factura?».
    expect(await owed()).toBeNull(); expect(await all()).toEqual([null, null]);
    await storeMessages(sp, [msg(jid(ANA1), '¿Y la copia?', -1000)], true);
    expect((await owed()).text).toBe('¿Y la copia?'); expect(await all()).toEqual(['¿Y la copia?', null]);
    await pool.query("DELETE FROM wa_messages WHERE account_id = $1 AND body = '¿Y la copia?'", [sp.id]); await pool.query('UPDATE wa_chats SET unread = 2 WHERE account_id = $1 AND jid = $2', [sp.id, jid(ANA1)]);
    // Solo cuenta lo que yo le escribí a solas: ni lo de un grupo, ni lo que borré.
    await pool.query("UPDATE messages SET deleted_at = now() WHERE conversation_id = $1 AND author_id = $2", [dm, leo.id]);
    expect((await owed()).text).toBe('¿Me mandas la factura?');
    await pool.query("UPDATE messages SET deleted_at = NULL WHERE conversation_id = $1 AND author_id = $2", [dm, leo.id]); expect(await owed()).toBeNull();
  });
  it('la gente de una relación por WhatsApp: también quien no está en chaggu, y no la de una multitud', async () => {
    const r = (await call('/whatsapp/with/many', { token: leo.token, body: { people: [ana.id, eva.id, luz.id], orgs: [ana.orgId], chats: [work] } })).json;
    // Solo Ana es de allá: un grupo con ella sola no dice que sea de la relación. Al ponerlo en su chat, sí.
    expect(r.groups).toEqual([]);
    // Una entrada por número: Ana tiene dos.
    expect(r.people.map((p: any) => [p.name, p.phone, !!p.chat])).toEqual([['Ana Torres', ANA1, true], ['Ana Torres', ANA2, true], ['Eva Paz', EVA, false]]);
    expect(r.chats.map((c: any) => c.phone)).toEqual([ANA1, ANA2]);
    await call(`/whatsapp/with/chat/${work}/link`, { token: leo.token, method: 'PUT', body: { accountId: personal.id, jid: `g${run}@g.us`, state: 'linked' } });
    const more = (await call('/whatsapp/with/many', { token: leo.token, body: { people: [ana.id, eva.id], orgs: [ana.orgId], chats: [work] } })).json;
    expect(more.groups.map((g: any) => g.name)).toEqual(['Cobros Sur']);
    const l = more.people.find((p: any) => p.phone === LUZ);
    expect(l).toMatchObject({ name: 'Luz M.', personId: null, groups: 1, said: { text: 'Subo el contrato', group: 'Cobros Sur' } });
    // Mi propio número nunca sale como alguien más, y a quien no conozco no se le nombra.
    expect(JSON.stringify([more.people, more.chats, more.groups])).not.toContain('573009999999'); expect(JSON.stringify(r)).not.toContain(luz.id);
    expect((await call('/whatsapp/with/many', { token: eva.token, body: { people: [ana.id], orgs: [ana.orgId], chats: [work] } })).json).toMatchObject({ people: [], chats: [], groups: [] });
  });

  it('quien tengo guardado con el nombre de la empresa, y el grupo que se llama como ella: se pregunta, y lo que diga es solo para mí', async () => {
    const T = `57304${tail}`, OLD = `57305${tail}`, G = `h${run}@g.us`, firm = `Ana Torres ${run}`, many = async (a = leo) => (await call('/whatsapp/with/many', { token: a.token, body: { people: [ana.id], orgs: [ana.orgId] } })).json;
    const org = (ref: string, state: 'in' | 'out' | null, a = leo) => call('/whatsapp/with/org', { token: a.token, method: 'PUT', body: { ref, orgId: ana.orgId, state } }), asked = async (a = leo) => ((await many(a)).maybe ?? []).map((x: any) => x.ref);
    await upsertContacts(sp, [{ id: jid(T), name: `Teresa ${firm}` }, { id: jid(OLD), name: `Pilar ${firm}` }]);
    await upsertChats(sp, [{ jid: G, name: `Cierre ${firm}`, isGroup: true, participants: 3 }]);
    await storeMessages(sp, [msg(jid(T), 'Hola Leo', DAY), msg(G, 'La sala queda para el martes', 2 * DAY, { authorJid: jid(T), authorName: 'Teresa' })], true);
    // Con Pilar nunca se ha hablado: no se pregunta. Mientras no conteste, nadie más sale.
    const first = await many();
    expect(first.maybe).toMatchObject([{ ref: G, jid: G, name: `Cierre ${firm}`, isGroup: true, participants: 3 }, { ref: T, jid: jid(T), accountId: personal.id, name: `Teresa ${firm}`, isGroup: false }]);
    expect(first.people.map((p: any) => p.phone)).not.toContain(T);
    // Con el chat bloqueado en WhatsApp, ni la pregunta. (Sin saber su otra dirección, chaggu escondería la cuenta entera.)
    await storeAliases(sp, [{ lid: `9${tail}77@lid`, pn: jid(T) }]);
    await locked(sp, jid(T), true); expect(await asked()).toEqual([G]); await locked(sp, jid(T), false);
    expect((await org(T, 'in')).status).toBe(200);
    const yes = await many();
    expect(yes.maybe.map((x: any) => x.ref)).toEqual([G]);
    expect(yes.people.find((p: any) => p.phone === T)).toMatchObject({ name: `Teresa ${firm}`, personId: null, orgId: ana.orgId, said: { text: 'Hola Leo', group: null } });
    // Contestarle no borra lo que dijo.
    await storeMessages(sp, Array.from({ length: 9 }, (_, i) => msg(jid(T), `Va ${i}`, DAY - (i + 1) * MIN, { fromMe: true })), true);
    const after = await many(), hers = after.chats.find((c: any) => c.phone === T);
    expect(after.people.find((p: any) => p.phone === T).said).toMatchObject({ text: 'Hola Leo', group: null }); expect(hers).toMatchObject({ last: { mine: true, text: 'Va 8' }, heard: { text: 'Hola Leo' } }); expect(after.groups.every((c: any) => c.heard === null)).toBe(true);
    // «No» no se vuelve a preguntar; «sí» a un grupo trae a los que escriben ahí, y no dice de qué empresa son.
    await org(G, 'out'); expect(await asked()).toEqual([]);
    await org(G, 'in'); await org(T, 'out');
    const both = await many();
    expect(both.groups.map((g: any) => g.name)).toContain(`Cierre ${firm}`); expect(both.maybe).toBeUndefined();
    expect(both.people.find((p: any) => p.phone === T)).toMatchObject({ orgId: null, chat: null, said: { group: `Cierre ${firm}` } });
    await org(T, null); await org(G, null); expect(await asked()).toEqual([G, T]);
    // Con alguien de allá adentro no hace falta preguntar por el grupo.
    await pool.query('UPDATE wa_chats SET members = $3 WHERE account_id = $1 AND jid = $2', [sp.id, G, JSON.stringify([{ jid: jid(ANA1) }, { jid: jid(T) }])]);
    const known = await many(); expect(known.groups.map((g: any) => g.name)).toContain(`Cierre ${firm}`); expect(known.people.find((p: any) => p.phone === T)).toMatchObject({ orgId: null, groups: 1 });
    await pool.query('DELETE FROM wa_chats WHERE account_id = $1 AND jid = $2', [sp.id, G]);
    expect(await asked(eva)).toEqual([]);
    expect((await org('hola', 'in')).status).toBe(400); expect((await call('/whatsapp/with/org', { token: leo.token, method: 'PUT', body: { ref: T, orgId: randomUUID(), state: 'in' } })).status).toBe(404);
  });

  it('a quien no está en chaggu también se le agregan números y correos: van con la dirección por la que se le conoce', async () => {
    const MARTA = `m:marta@afuera${run}.example`, M1 = `57306${tail}`, M2 = `57307${tail}`, HOME = `marta.${run}@casa.example`, all = [M1, M2, HOME, MARTA.slice(2), `otro.${run}@casa.example`];
    const put = (outside: string, address: string, more = {}, a = leo) => call('/mail/contacts', { token: a.token, body: { outside, channel: address.includes('@') ? 'mail' : 'whatsapp', address, ...more } });
    const list = async (a = leo) => (await call('/mail/contacts', { token: a.token })).json.contacts.filter((c: any) => all.includes(c.address)).map((c: any) => [c.address, c.personId ?? c.outside]).sort();
    const many = async (a = leo) => (await call('/whatsapp/with/many', { token: a.token, body: { people: [ana.id], orgs: [ana.orgId] } })).json;
    await storeAliases(sp, [{ lid: `8${tail}66@lid`, pn: jid(M1) }]);
    await storeMessages(sp, [msg(jid(M1), '¿Me confirmas la dirección?', 10 * MIN)], true);
    // Todavía no se sabe que ese chat sea suyo. Desde un grupo se llega a su ficha por su número, y ahí sí sale; solo a quien es la cuenta.
    expect((await many()).outside).toBeUndefined();
    const byPhone = async (phones: unknown, a = leo) => call('/whatsapp/with/many', { token: a.token, body: { phones } });
    expect((await byPhone([M1])).json).toMatchObject({ people: [], groups: [], outside: [{ phone: M1, personId: null, owed: { text: '¿Me confirmas la dirección?' } }] });
    expect((await byPhone([M2])).json.outside).toBeUndefined(); expect((await byPhone([M1], eva)).json.outside).toBeUndefined();
    await locked(sp, jid(M1), true); expect((await byPhone([M1])).json.outside).toBeUndefined(); await locked(sp, jid(M1), false);
    for (const bad of [['+57 300'], ['hola'], [`${M1}000000000`], M1, Array(21).fill(M1)]) expect((await byPhone(bad)).status).toBe(400);
    // Se escribe como salga: aquí, sin el indicativo.
    const one = await put(MARTA, `${M1.slice(2, 5)} ${M1.slice(5)}`);
    expect([one.status, one.json]).toEqual([201, { id: expect.any(String), personId: null, outside: MARTA, channel: 'whatsapp', address: M1, label: 'work' }]);
    expect((await put(MARTA, HOME.toUpperCase(), { label: 'personal' })).json).toMatchObject({ outside: MARTA, channel: 'mail', address: HOME, label: 'personal' });
    expect(await list()).toEqual([[HOME, MARTA], [M1, MARTA]].sort()); expect(await list(eva)).toEqual([]);
    // Su chat ya sale con la gente de la relación, con lo que espera respuesta; con el chat bloqueado en WhatsApp, no.
    expect((await many()).outside).toMatchObject([{ phone: M1, accountId: personal.id, personId: null, owed: { text: '¿Me confirmas la dirección?' } }]);
    await locked(sp, jid(M1), true); expect((await many()).outside).toBeUndefined(); await locked(sp, jid(M1), false);
    expect((await many(eva)).outside).toBeUndefined();
    // Si en ese chat va un enlace mío para entrar a chaggu, ya está invitada. Uno que mande esa persona no dice nada.
    const space = (await pool.query("INSERT INTO workspaces (name, owning_org_id, created_by) VALUES ('S', $1, $2) RETURNING id", [leo.orgId, leo.id])).rows[0].id, invited = async () => (await many()).outside[0].invited;
    await pool.query("INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1,$2,'admin') ON CONFLICT DO NOTHING", [space, leo.id]);
    for (const [path, ago] of [[`/organizations/${leo.orgId}/invitations`, 9], [`/workspaces/${space}/invitations`, 6]] as const) {
      const made = await call(path, { token: leo.token, body: {} }), body = `Hola Marta, te invito a chaggu. Entra con este enlace: ${made.json.url}`; expect(made.status).toBeLessThan(300);
      await storeMessages(sp, [msg(jid(M1), `¿Es este? ${made.json.url}`, ago * MIN + 1000)], true); expect(await invited()).toBeUndefined();
      await storeMessages(sp, [msg(jid(M1), body, ago * MIN, { fromMe: true })], true); expect(Math.round((Date.now() - Date.parse(await invited())) / MIN)).toBe(ago);
      await pool.query('DELETE FROM wa_messages WHERE account_id = $1 AND chat_jid = $2 AND body LIKE $3', [sp.id, jid(M1), `%${made.json.url}%`]);
    }
    // Cada dirección es de una sola persona, y lo que falta o sobra se dice.
    expect((await put(`m:otra@afuera${run}.example`, M1)).status).toBe(409); expect((await put(MARTA, MARTA.slice(2))).status).toBe(409);
    for (const body of [{ outside: MARTA, personId: ana.id, address: HOME }, { address: HOME }, { outside: MARTA, address: HOME, rejected: true }, { outside: 'marta', address: HOME }, { outside: `w:${M1}`, address: 'hola' }]) expect((await call('/mail/contacts', { token: leo.token, body })).status).toBe(400);
    expect((await put(MARTA, '3009999999')).status).toBe(400);
    // Al número que se le agrega ya se le había puesto un correo: es la misma persona.
    const other = `otro.${run}@casa.example`;
    await put(`w:${M2}`, other); await put(MARTA, M2);
    expect(await list()).toEqual([[HOME, MARTA], [M1, MARTA], [M2, MARTA], [other, MARTA]].sort());
    // Entrar por cualquiera de sus direcciones lleva a la misma persona.
    expect((await put(`m:${HOME}`, HOME)).json).toMatchObject({ outside: MARTA, address: HOME }); expect((await put(`w:${M2}`, M1, { label: 'personal' })).json).toMatchObject({ outside: MARTA, label: 'personal' });
    expect(await list()).toHaveLength(4);
    // Quitarla la borra: se puede volver a poner, aquí o en otra persona.
    const id = (await call('/mail/contacts', { token: leo.token })).json.contacts.find((c: any) => c.address === M2).id;
    expect((await call(`/mail/contacts/${id}`, { token: eva.token, method: 'DELETE' })).status).toBe(404);
    expect((await call(`/mail/contacts/${id}`, { token: leo.token, method: 'DELETE' })).status).toBe(200); expect((await pool.query('SELECT 1 FROM contact_addresses WHERE id = $1', [id])).rowCount).toBe(0);
    // Ya entró a chaggu: al guardar una de sus direcciones en su ficha, las demás pasan con ella.
    expect((await save(leo, eva.id, M1)).json).toMatchObject({ personId: eva.id, address: M1 });
    expect(await list()).toEqual([[HOME, eva.id], [M1, eva.id], [MARTA.slice(2), eva.id], [other, eva.id]].sort());
    // Y lo que se agregue por la dirección de alguien que ya está en chaggu va directo a su ficha.
    expect((await put(MARTA, M2)).json).toMatchObject({ personId: eva.id, address: M2 }); expect((await many()).outside).toBeUndefined();
    await pool.query('DELETE FROM contact_addresses WHERE user_id = $1 AND address = ANY($2)', [leo.id, all]);
    await pool.query('DELETE FROM wa_chats WHERE account_id = $1 AND jid = $2', [sp.id, jid(M1)]);
  });

  describe('correo', () => {
    async function connect(a: Actor, provider: 'google' | 'microsoft', email: string) {
      const verifier = randomBytes(32).toString('base64url'), start = await call(`/mail/connect/${provider}`, { token: a.token, body: { platform: 'web', proofChallenge: createHash('sha256').update(verifier).digest('base64url') } });
      await fetch(`${FAKE}/__account`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email }) });
      const cb = await fetch((await fetch(start.json.url, { redirect: 'manual' })).headers.get('location')!, { redirect: 'manual' });
      expect((await call('/mail/connect/confirm', { token: a.token, body: { receipt: new URL(cb.headers.get('location')!).searchParams.get('receipt')!, proofVerifier: verifier } })).json.ok).toBe(true);
    }
    const prove = (org: string, domain: string) => pool.query("INSERT INTO org_domains (org_id, domain, status, token) VALUES ($1,$2,'email',$3) ON CONFLICT DO NOTHING", [org, domain, run]);
    const many = (a: Actor, body: object) => call('/mail/with/many', { token: a.token, body });
    const mail = (id: string, thread: string, from: string, to: string, cc: string, text: string, at = Date.now() - 60_000, more: object = {}) => fetch(`${FAKE}/__mail`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...more, id: `${id}${run}`, thread: `${thread}${run}`, from, to, cc, subject: `${thread} ${run}`, text, at, box: BOX }) });
    const BOX = `leo.${run}@norte.example`, ME = `Leo Ruiz <${BOX}>`, D = `sur${run}.example`;

    it('por el correo de la empresa: toda su gente, aunque no esté en chaggu, y quién espera respuesta', async () => {
      await connect(leo, 'google', BOX);
      expect((await many(leo, { people: [ana.id], orgs: [ana.orgId] })).json).toMatchObject({ threads: [], people: [], domains: [] });
      await prove(ana.orgId, D);
      await mail('a1', 'Contrato', `Ana Torres <ana@${D}>`, ME, `Socio <socio@${D}>, Notaría Paz <info@notariapaz.example>, Eva Paz <eva@norte.example>`, 'Adjunto el contrato para firma', Date.now() - 3 * DAY);
      await mail('a2', 'Contrato', ME, `Ana Torres <ana@${D}>`, '', 'Recibido, lo reviso', Date.now() - 2 * DAY);
      await mail('a3', 'Contrato', `Marta Ríos <marta@${D}>`, ME, `Ana Torres <ana@${D}>`, '¿Lo pudiste revisar?\n\nEl lun, 5 ene 2026 a las 10:00, Leo escribió:\n> Recibido', Date.now() - DAY);
      await mail('b1', 'Gracias', `Ana Torres <ana@${D}>`, ME, '', 'Muchas gracias Leo');
      await mail('c1', 'Copia', `Marta Ríos <marta@${D}>`, `Ana Torres <ana@${D}>`, ME, '¿Lo ves tú?');
      await mail('r1', 'Aviso', `Sur <no-reply@${D}>`, ME, '', 'Tu factura está lista');
      await mail('v1', 'Viejo', `Ana Torres <ana@${D}>`, ME, '', '¿Sigue en pie?', Date.now() - 200 * DAY);
      const r = (await many(leo, { people: [ana.id, eva.id], orgs: [ana.orgId] })).json, by = Object.fromEntries(r.people.map((p: any) => [p.email.split('@')[0], p]));
      expect(r.domains).toEqual([D]);
      expect(r.threads.map((t: any) => [t.subject.split(' ')[0], t.owed]).sort()).toEqual([['Aviso', false], ['Contrato', true], ['Copia', false], ['Gracias', false], ['Viejo', false]]);
      expect(r.threads.filter((t: any) => t.auto).map((t: any) => t.subject.split(' ')[0])).toEqual(['Aviso']);
      expect(r.threads.find((t: any) => t.subject.startsWith('Contrato')).last).toMatchObject({ mine: false, ours: false, snippet: '¿Lo pudiste revisar?' });
      expect(by.marta).toMatchObject({ name: 'Marta Ríos', personId: null, ours: false, threads: 2 });
      expect(by.socio).toMatchObject({ said: null, threads: 1 }); expect(by.info.name).toBe('Notaría Paz'); expect(by.eva.ours).toBe(true);
      // El que avisa solo viene aparte y al final: no es gente.
      expect(by['no-reply']).toMatchObject({ auto: true, name: 'Sur' }); expect(r.people.at(-1).email).toBe(`no-reply@${D}`); expect(r.people.filter((p: any) => p.auto)).toHaveLength(1); expect(JSON.stringify(r.people)).not.toContain(BOX);
      // Firma con su nombre y desde el correo de su empresa: es ella, sin preguntar. Si digo que no, no vuelve.
      expect(by.ana).toMatchObject({ personId: ana.id });
      const c = (await call('/mail/contacts', { token: leo.token })).json.contacts.find((x: any) => x.address === `ana@${D}`);
      expect(c.personId).toBe(ana.id);
      await call(`/mail/contacts/${c.id}`, { token: leo.token, method: 'DELETE' });
      expect((await many(leo, { people: [ana.id], orgs: [ana.orgId] })).json.people.find((p: any) => p.email === `ana@${D}`).personId).toBeNull();
      expect((await call(`/mail/with/person/${ana.id}/suggest`, { token: leo.token, method: 'POST' })).json).toEqual({ added: [], suggestions: [] });
      await pool.query('DELETE FROM contact_addresses WHERE id = $1', [c.id]);
      expect((await call(`/mail/with/person/${ana.id}/suggest`, { token: leo.token, method: 'POST' })).json.added.map((x: any) => x.address)).toEqual([`ana@${D}`]);
      // «Ya está» en un correo: en la lista y al abrirlo.
      const ref = (await many(leo, { people: [ana.id], orgs: [ana.orgId] })).json.threads.find((t: any) => t.owed), of = { channel: 'mail', provider: 'google', threadId: ref.id };
      const owed = async () => [(await many(leo, { people: [ana.id], orgs: [ana.orgId] })).json.threads.some((t: any) => t.owed), (await call(`/mail/threads/google/${encodeURIComponent(ref.id)}`, { token: leo.token })).json.owed];
      expect(await owed()).toEqual([true, true]);
      expect((await done(of, ref.last.at)).status).toBe(200); expect(await owed()).toEqual([false, false]);
      await done(of, ref.last.at, { undo: true }); expect(await owed()).toEqual([true, true]);
    });
    it('en un hilo, quien ya está en chaggu se reconoce por su nombre y el correo de su empresa; si dije que no es, no', async () => {
      const ref = (await many(leo, { emails: [`marta@${D}`] })).json.threads.find((t: any) => t.subject.startsWith('Copia')), read = async () => (await call(`/mail/threads/google/${encodeURIComponent(ref.id)}`, { token: leo.token })).json;
      const saved = async () => (await call('/mail/contacts', { token: leo.token })).json.contacts.filter((c: any) => c.address.endsWith(`@${D}`)).map((c: any) => [c.address, c.personId]), drop = () => pool.query('DELETE FROM contact_addresses WHERE user_id = $1 AND address = $2', [leo.id, `ana@${D}`]);
      await drop();
      expect((await read()).met).toBe(true); expect(await saved()).toEqual([[`ana@${D}`, ana.id]]);
      // Ya se sabía: no hay nada que volver a leer.
      expect((await read()).met).toBeUndefined();
      await drop(); await call('/mail/contacts', { token: leo.token, body: { personId: ana.id, address: `ana@${D}`, rejected: true } });
      expect((await read()).met).toBeUndefined(); expect(await saved()).toEqual([]);
      await drop(); await call(`/mail/with/person/${ana.id}/suggest`, { token: leo.token, method: 'POST' });
    });
    it('lo que le agregué antes de saber que estaba en chaggu pasa a su ficha cuando se reconoce su correo', async () => {
      const X = `57308${tail}`, contacts = async () => (await call('/mail/contacts', { token: leo.token })).json.contacts.filter((c: any) => [X, `ana@${D}`].includes(c.address)).map((c: any) => [c.address, c.personId, c.outside]).sort();
      await pool.query('DELETE FROM contact_addresses WHERE user_id = $1 AND address = $2', [leo.id, `ana@${D}`]);
      await call('/mail/contacts', { token: leo.token, body: { outside: `m:ana@${D}`, channel: 'whatsapp', address: X } });
      expect(await contacts()).toEqual([[X, null, `m:ana@${D}`]]);
      expect((await call(`/mail/with/person/${ana.id}/suggest`, { token: leo.token, method: 'POST' })).json.added.map((x: any) => x.address)).toEqual([`ana@${D}`]);
      expect(await contacts()).toEqual([[X, ana.id, undefined], [`ana@${D}`, ana.id, undefined]].sort());
      await pool.query('DELETE FROM contact_addresses WHERE user_id = $1 AND address = $2', [leo.id, X]);
    });
    it('el otro correo que le puse a alguien de afuera también se busca, solo en la relación de su correo principal', async () => {
      const HOME = `marta.casa.${run}@casa.example`, subjects = async (orgs: string[]) => (await many(leo, { people: [], orgs })).json.threads?.map((t: any) => t.subject.split(' ')[0]) ?? [];
      await mail('h1', 'Casa', `Marta Ríos <${HOME}>`, ME, '', '¿Te sirve el martes?');
      expect(await subjects([ana.orgId])).not.toContain('Casa');
      const c = (await call('/mail/contacts', { token: leo.token, body: { outside: `m:marta@${D}`, address: HOME } })).json;
      expect(await subjects([ana.orgId])).toContain('Casa'); expect(await subjects([luz.orgId])).not.toContain('Casa');
      await call(`/mail/contacts/${c.id}`, { token: leo.token, method: 'DELETE' }); expect(await subjects([ana.orgId])).not.toContain('Casa');
    });
    it('la publicidad va aparte y no espera respuesta, menos la de alguien que guardé', async () => {
      const T = `tienda${run}.example`, PROMO = { labels: ['INBOX', 'CATEGORY_PROMOTIONS'] }, subjects = (r: any, auto: boolean) => r.threads.filter((t: any) => !!t.auto === auto).map((t: any) => t.subject.split(' ')[0]).sort();
      await mail('p1', 'Rebajas', `Tienda <hola@${T}>`, ME, '', '¿Listo para ahorrar?', Date.now() - 2 * DAY, PROMO);
      await mail('p2', 'Pedido', `Rosa Mora <rosa@${T}>`, ME, '', '¿Te llegó el pedido?');
      await mail('p3', 'Catálogo', `Rosa Mora <rosa@${T}>`, ME, '', 'Mira lo nuevo', Date.now() - DAY, PROMO);
      const r = (await many(leo, { domains: [`correo.${T}`] })).json;
      expect(r.domains).toEqual([T]); expect(subjects(r, true)).toEqual(['Catálogo', 'Rebajas']); expect(subjects(r, false)).toEqual(['Pedido']);
      expect(r.threads.filter((t: any) => t.owed).map((t: any) => t.subject.split(' ')[0])).toEqual(['Pedido']);
      // Quien además escribe de verdad es alguien.
      expect(r.people.map((p: any) => [p.email.split('@')[0], !!p.auto])).toEqual([['rosa', false], ['hola', true]]);
      const c = (await call('/mail/contacts', { token: leo.token, body: { outside: `m:hola@${T}`, channel: 'whatsapp', address: `57309${tail}` } })).json;
      const now = (await many(leo, { domains: [T] })).json; expect(subjects(now, true)).toEqual(['Catálogo']); expect(now.threads.find((t: any) => t.subject.startsWith('Rebajas')).owed).toBe(true);
      await call(`/mail/contacts/${c.id}`, { token: leo.token, method: 'DELETE' });
    });
    it('de quien no está en chaggu se pide por sus direcciones o por su empresa; ni todo mi buzón, ni el de otro', async () => {
      const subjects = async (body: object, a = leo) => (await many(a, body)).json.threads.map((t: any) => t.subject.split(' ')[0]).sort();
      expect(await subjects({ emails: [`marta@${D}`.toUpperCase()] })).toEqual(['Contrato', 'Copia']);
      expect(await subjects({ emails: ['info@notariapaz.example'] })).toEqual(['Contrato']);
      // Los míos, los de mi empresa y los correos personales no son una empresa.
      expect(await subjects({ emails: [BOX], domains: ['norte.example', 'gmail.com', 'hotmail.com'] })).toEqual([]);
      expect((await many(luz, { domains: [D] })).json).toMatchObject({ threads: [], people: [] });
      for (const bad of [{ domains: ['sur'] }, { domains: ['a b.co'] }, { domains: ['x.co OR in:anywhere'] }, { emails: ['marta'] }, { emails: Array(21).fill(`marta@${D}`) }]) expect((await many(leo, bad)).status).toBe(400);
    });
    it('dos personas con el mismo nombre en la empresa: se pregunta', async () => {
      const twin = await signup('Ana Torres Gil');
      await pool.query('UPDATE users SET primary_org_id = $2 WHERE id = $1', [twin.id, ana.orgId]);
      await pool.query('INSERT INTO conversation_memberships (conversation_id, user_id) VALUES ($1,$2)', [work, twin.id]);
      await pool.query("DELETE FROM contact_addresses WHERE user_id = $1 AND channel = 'mail'", [leo.id]);
      expect((await call(`/mail/with/person/${ana.id}/suggest`, { token: leo.token, method: 'POST' })).json).toMatchObject({ added: [], suggestions: [{ email: `ana@${D}` }] });
      await pool.query('UPDATE conversation_memberships SET removed_at = now() WHERE user_id = $1', [twin.id]);
    });
    it('ni la de mi empresa, ni un correo personal, ni una empresa que no veo; Outlook igual', async () => {
      await prove(leo.orgId, 'norte.example');
      expect((await many(leo, { people: [eva.id], orgs: [leo.orgId] })).json).toMatchObject({ threads: [], domains: [] });
      await prove(luz.orgId, D);
      expect((await many(leo, { orgs: [luz.orgId] })).json).toMatchObject({ threads: [], domains: [] });
      await call('/mail/contacts', { token: leo.token, body: { personId: ana.id, address: 'ana.personal@gmail.com' } });
      expect((await many(leo, { people: [ana.id] })).json.domains).toEqual([]);
      await connect(eva, 'microsoft', BOX);
      const r = (await many(eva, { people: [ana.id], orgs: [ana.orgId] })).json;
      expect(r.threads.map((t: any) => t.subject.split(' ')[0]).sort()).toEqual(['Aviso', 'Contrato', 'Copia', 'Gracias', 'Viejo']);
      expect(r.people.find((p: any) => p.email === `marta@${D}`)).toMatchObject({ said: { snippet: '¿Lo ves tú?' } });
    });
  });
});
