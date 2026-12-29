import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bouncedIn, isRobot, leftIn } from '@tiecoms/contracts';
import { pool } from '../src/db.ts';

/** Quién ya no trabaja en su empresa (docs/GRUPOS.md › Quien ya no está). Frases inventadas. */
describe('lo que dice que alguien ya no trabaja ahí', () => {
  const SELF = ['Hola, les cuento que ya no trabajo en Sur Legal desde el lunes.', 'Buenos días. Ya no laboro en la compañía, por favor escribir a mesa@sur.example', 'Ya no hago parte de la firma.', 'Ya no me encuentro laborando en la entidad',
    'Dejé de trabajar en Sur Legal en octubre', 'Hoy es mi último día en la empresa, fue un gusto', 'Mañana es mi último día laboral. Quedan con Rosa.', 'Ya no trabajo aquí, escríbele a Rosa', 'I no longer work at Sur Legal.', "I'm no longer with the company", 'I have left the firm', 'My last day at Sur Legal was Friday',
    'La persona a la que escribe ya no labora con nosotros', 'El funcionario ya no trabaja en esta entidad.', 'Este correo ya no está en uso', 'Esta cuenta de correo fue desactivada', 'This mailbox is no longer monitored', 'This email address is no longer active.'];
  const OTHER: [string, string][] = [['Luz Mora ya no trabaja con nosotros, ahora sigo yo', 'Luz Mora'], ['Danny, Luz ya no está en la firma.', 'Luz'], ['Les cuento que Luz renunció la semana pasada', 'Luz'], ['Luz Mora del Río dejó la empresa', 'Luz Mora del Río'],
    ['Luz se retiró de la compañía', 'Luz'], ['Luz Mora is no longer with us', 'Luz Mora'], ['Luz has left the company', 'Luz'], ['María José, ya no labora en Sur Legal', 'María José']];
  const NOT = ['Ya no trabajo en ese proyecto, lo lleva Rosa', 'Ya no trabajo con Excel', 'Ya no trabajo los viernes', 'El botón ya no trabaja', 'Ya no está disponible el archivo', 'Luz ya no está en la oficina, llega mañana', 'Hoy es mi último día en Lima', 'Es el último día para pagar', 'Luz renunció a la cláusula 8',
    'Ya no necesitamos la firma', 'Trabajo en Sur Legal', 'Luz trabaja con nosotros', 'I no longer need this', 'I left the file in the folder', 'Ya no me llega el código', 'La empresa ya no usa ese correo para facturas', '', '👍'];
  it.each(SELF)('de quien escribe: %s', (s) => { expect(leftIn(s)).toEqual({ who: null }); });
  it.each(OTHER)('de alguien más: %s', (s, who) => { expect(leftIn(s)).toEqual({ who }); });
  it.each(NOT)('no dice eso: %s', (s) => { expect(leftIn(s)).toBeNull(); });
  it('un texto larguísimo o raro no la traba', () => {
    const t0 = performance.now();
    for (const s of ['Ana '.repeat(5000), 'ya no '.repeat(5000), 'A'.repeat(50_000), 'Ana de la '.repeat(3000), 'persona a la '.repeat(3000)]) leftIn(s);
    expect(performance.now() - t0).toBeLessThan(200);
  });
});

describe('un correo que rebota porque la dirección ya no existe', () => {
  const google = 'mailer-daemon@googlemail.com', exchange = 'microsoftexchange329e71ec88ae4615bbc36ab6ce41109e@sur.example';
  it.each([
    [google, "Address not found Your message wasn't delivered to luz@sur.example because the address couldn't be found, or is unable to receive mail."],
    [google, 'No se ha encontrado la dirección Tu mensaje no se ha entregado a luz@sur.example porque no se ha podido encontrar la dirección'],
    [google, 'No se encontró la dirección. No se entregó tu mensaje a Luz@Sur.example porque no se encontró la dirección o esta no puede recibir correos'],
    [exchange, "Your message to luz@sur.example couldn't be delivered. luz wasn't found at sur.example."],
    ['postmaster@sur.example', 'luz@sur.example: 550 5.1.1 User unknown in virtual mailbox table'],
  ])('%s: %s', (from, text) => { expect(bouncedIn(from, text)).toEqual(['luz@sur.example']); });
  it('un buzón lleno, una demora o un bloqueo no dicen que se fue, y una persona tampoco rebota', () => {
    expect(bouncedIn(google, "Recipient inbox full Your message couldn't be delivered to luz@sur.example. Their inbox is full")).toEqual([]);
    expect(bouncedIn(google, 'Delivery incomplete There was a temporary problem delivering your message to luz@sur.example. Gmail will retry for 47 more hours')).toEqual([]);
    expect(bouncedIn(google, 'Message blocked Your message to luz@sur.example has been blocked')).toEqual([]);
    expect(bouncedIn('ana@sur.example', 'El correo luz@sur.example no existe')).toEqual([]);
  });
  it('quien avisa del rebote no es alguien con quien se hable', () => { expect([google, exchange, 'postmaster@sur.example'].map(isRobot)).toEqual([true, true, true]); });
});

/** Necesita el API (API_URL) con su base (DATABASE_URL). */
describe('quien ya no está, con el API', () => {
  const API = process.env.API_URL ?? 'http://localhost:3097', run = randomUUID().slice(0, 8), ip = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`, FROM = ip();
  interface Actor { token: string; id: string; orgId: string }
  const call = async (path: string, a: Actor, body?: unknown) => {
    const r = await fetch(`${API}/api/v1${path}`, { method: body ? 'POST' : 'GET', headers: { 'x-forwarded-for': FROM, authorization: `Bearer ${a.token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, json: (await r.json().catch(() => ({}))) as any };
  };
  const signup = async (name: string): Promise<Actor> => {
    const r = await fetch(`${API}/api/v1/auth/signup`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip() }, body: JSON.stringify({ name, email: `${name.toLowerCase().replace(/\s/g, '.')}.pl.${run}@example.com`, password: 'clave-segura-123', orgName: `${name} SAS ${run}`, device: { deviceId: randomUUID(), name: 'vitest', platform: 'web' } }) });
    const j: any = await r.json(); expect(r.status).toBe(200);
    return { token: j.accessToken, id: j.user.id, orgId: j.user.primaryOrgId };
  };
  let leo: Actor, ana: Actor, luz: Actor, eva: Actor, group: string;
  const boot = async (a = leo) => (await call('/bootstrap', a)).json, who = (list: any[] | undefined, id: string) => list?.find((p) => p.id === id);
  const mark = (body: object, a = leo) => call('/people/left', a, body), marks = async (a = leo) => (await call('/people/left', a)).json.marks as { key: string; state: string; at: string }[];
  const team = (what: 'suspend' | 'reactivate') => call(`/organizations/${ana.orgId}/members/${luz.id}/${what}`, ana, {});
  beforeAll(async () => {
    [leo, ana, luz, eva] = [await signup('Leo Ruiz'), await signup('Ana Torres'), await signup('Luz Mora'), await signup('Eva Paz')];
    // Luz trabaja con Ana. Los tres comparten un grupo; Eva no conoce a nadie.
    await pool.query("UPDATE users SET primary_org_id = $2, profile_phone = '+573001112233', profile_bio = 'Hola' WHERE id = $1", [luz.id, ana.orgId]);
    await pool.query("INSERT INTO organization_memberships (org_id, user_id, role) VALUES ($1,$2,'member') ON CONFLICT DO NOTHING", [ana.orgId, luz.id]);
    group = randomUUID();
    await pool.query("INSERT INTO conversations (id, kind, name, created_by) VALUES ($1,'multi',$2,$3)", [group, `Obra ${run}`, leo.id]);
    for (const u of [leo, ana, luz]) await pool.query('INSERT INTO conversation_memberships (conversation_id, user_id) VALUES ($1,$2)', [group, u.id]);
    expect((await call(`/conversations/${group}/messages`, luz, { clientMessageId: randomUUID(), body: '¿Quién recibe los planos?' })).status).toBeLessThan(300);
  });
  afterAll(async () => { await pool.end(); });

  it('su empresa le cierra la cuenta: sale aparte, con su nombre y desde cuándo, sin su teléfono; y vuelve si la reabren', async () => {
    expect(who((await boot()).people, luz.id)).toMatchObject({ name: 'Luz Mora', phone: '+573001112233' });
    expect((await team('suspend')).status).toBe(200);
    const b = await boot(), l = who(b.former, luz.id);
    expect(who(b.people, luz.id)).toBeUndefined();
    expect(l).toMatchObject({ name: 'Luz Mora', orgId: ana.orgId, phone: null, bio: null, sleep: null, left: { by: 'company' } });
    expect(Math.abs(Date.now() - Date.parse(l.left.at))).toBeLessThan(60_000);
    expect(b.organizations.some((o: any) => o.id === ana.orgId)).toBe(true);
    expect(b.conversations.find((c: any) => c.id === group).memberIds).toContain(luz.id);
    // Quien no la conocía sigue sin saber de ella.
    expect((await boot(eva)).former).toBeUndefined();
  });
  it('lo que se habló con ella sigue ahí', async () => {
    const said = (await call('/people/said', leo, { people: [luz.id], chats: [group], orgs: [ana.orgId] })).json.people;
    expect(said).toMatchObject([{ personId: luz.id, said: { body: '¿Quién recibe los planos?' } }]);
    for (const path of [`/mail/with/person/${luz.id}`, `/whatsapp/with/person/${luz.id}`]) expect([path, (await call(path, leo)).status]).toEqual([path, 200]);
    expect((await call(`/mail/with/person/${luz.id}`, eva)).status).toBe(404);
  });
  it('al reabrirla vuelve a la lista; una cuenta borrada o cerrada por chaggu no sale en ninguna', async () => {
    expect((await team('reactivate')).status).toBe(200);
    let b = await boot();
    expect([!!who(b.people, luz.id), b.former]).toEqual([true, undefined]);
    await pool.query('UPDATE users SET disabled_at = now() WHERE id = $1', [luz.id]);
    b = await boot();
    expect([who(b.people, luz.id), b.former]).toEqual([undefined, undefined]);
    await pool.query('UPDATE users SET disabled_at = NULL WHERE id = $1', [luz.id]);
  });
  it('si no, la marco yo: solo lo veo yo, y se puede deshacer', async () => {
    const r = await mark({ personId: luz.id, state: 'gone' });
    expect(r.status).toBe(200); expect(r.json.marks).toMatchObject([{ key: `p:${luz.id}`, state: 'gone' }]);
    expect(who((await boot()).people, luz.id).left).toMatchObject({ by: 'me' });
    expect(who((await boot(ana)).people, luz.id).left).toBeUndefined(); expect(await marks(ana)).toEqual([]);
    await mark({ personId: luz.id, state: 'here' });
    expect(who((await boot()).people, luz.id).left).toBeUndefined(); expect(await marks()).toMatchObject([{ state: 'here' }]);
    await mark({ personId: luz.id, state: 'none' }); expect(await marks()).toEqual([]);
  });
  it('si cambia de empresa, la marca ya no dice nada', async () => {
    await mark({ personId: luz.id, state: 'gone' });
    await pool.query('UPDATE users SET primary_org_id = $2 WHERE id = $1', [luz.id, eva.orgId]);
    expect(who((await boot()).people, luz.id).left).toBeUndefined(); expect(await marks()).toEqual([]);
    await pool.query('UPDATE users SET primary_org_id = $2 WHERE id = $1', [luz.id, ana.orgId]);
    await mark({ personId: luz.id, state: 'none' });
  });
  it('quien no está en chaggu va por su correo y sus números; nunca con fecha de mañana', async () => {
    const at = new Date(Date.now() + 86_400_000).toISOString();
    expect((await mark({ emails: ['Rosa@Sur.example'], phones: ['573009998877'], state: 'gone', at })).status).toBe(200);
    const l = await marks();
    expect(l.map((m) => m.key).sort()).toEqual(['m:rosa@sur.example', 'w:573009998877']);
    expect(l.every((m) => Date.parse(m.at) <= Date.now() + 1000)).toBe(true);
    const old = new Date(Date.now() - 5 * 86_400_000).toISOString();
    await mark({ emails: ['rosa@sur.example'], state: 'gone', at: old });
    expect((await marks()).find((m) => m.key.startsWith('m:'))!.at).toBe(old);
    await mark({ emails: ['rosa@sur.example'], phones: ['573009998877'], state: 'none' }); expect(await marks()).toEqual([]);
  });
  it('no se marca a quien no conozco, ni a nadie', async () => {
    expect((await mark({ personId: eva.id, state: 'gone' })).status).toBe(404);
    expect((await mark({ state: 'gone' })).status).toBe(400);
    expect(await marks()).toEqual([]);
  });
});
