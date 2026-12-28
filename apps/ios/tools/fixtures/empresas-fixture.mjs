// Grupos por empresa, perfiles, comunidades y mensajes con alias (CH125) para la app iOS.
// Solo contra un API de pruebas local que ya tenga comunidades con grupos públicos y privados:
//   API_URL=http://localhost:3944 FIXTURE_OUT=/tmp/fx-empresas.json node apps/ios/tools/fixtures/empresas-fixture.mjs
import { randomUUID, randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
const API = process.env.API_URL ?? 'http://localhost:3944';
if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(API)) throw new Error('solo pruebas locales');
if (!process.env.FIXTURE_OUT) throw new Error('falta FIXTURE_OUT: el JSON lleva la contraseña y no se imprime');
const tag = randomBytes(3).toString('hex');
const password = randomBytes(12).toString('base64url');
async function call(p, path, body, method) {
  const res = await fetch(`${API}/api/v1${path}`, {
    method: method ?? (body ? 'POST' : 'GET'),
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(p ? { authorization: `Bearer ${p.token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${path} → ${res.status} ${JSON.stringify(json)}`);
  return json;
}
async function signup(key, name, extra) {
  const email = `${key}.${tag}@qa.tiecoms.test`;
  const r = await call(null, '/auth/signup', { name, email, password, ...extra, device: { deviceId: randomUUID(), name: 'Fixture empresas', platform: 'agent' } });
  return { email, id: r.user.id, orgId: r.user.primaryOrgId, token: r.accessToken };
}
/** Una persona más de la empresa de `boss`. */
async function mate(boss, key, name) {
  const inv = await call(boss, `/organizations/${boss.orgId}/invitations`, { email: `${key}.${tag}@qa.tiecoms.test` });
  return signup(key, name, { orgInviteToken: inv.token });
}
const say = (p, conv, body) => call(p, `/conversations/${conv}/messages`, { clientMessageId: randomUUID(), body });
const hidden = (p, conv, body) => call(p, `/anon/conversations/${conv}/messages`, { clientMessageId: randomUUID(), body });
const accept = (p, token) => call(p, `/invitations/${encodeURIComponent(token)}/accept`, {});
const bring = async (host, ws, convs, role, p) => accept(p, (await call(host, `/workspaces/${ws}/invitations`, { email: p.email, role, conversationIds: convs, history: 'all' })).token);

// Ana y Carlos en «Xertify QA»; Bruno y Diana en «Ongoing»; Gloria en «Acelera».
const a = await signup('ana', 'Ana Márquez', { orgName: `Xertify QA ${tag}` }), c = await mate(a, 'carlos', 'Carlos Rincón');
const b = await signup('bruno', 'Bruno Ortega', { orgName: `Ongoing ${tag}` }), e = await mate(b, 'diana', 'Diana Vélez');
const g = await signup('gloria', 'Gloria Paz', { orgName: `Acelera ${tag}` });

const own = await call(a, '/groups', { name: 'Pagos', target: { kind: 'org' }, memberIds: [c.id] });
await say(c, own.conversationId, 'Ya subí las facturas');
// Con Ongoing: su grupo, uno que ellos no ven y uno donde también está Acelera.
const relation = await call(a, '/groups', { name: 'Soporte credenciales', target: { kind: 'company', companyName: `Ongoing ${tag}` }, memberIds: [c.id] });
const wsOf = async (conv) => (await call(a, '/bootstrap')).conversations.find((x) => x.id === conv).workspaceId;
const ws = await wsOf(relation.conversationId);
await bring(a, ws, [relation.conversationId], 'member', b);
await say(b, relation.conversationId, '¿Movemos la entrega al jueves?');
const inside = (name, memberIds, internal = false) => call(a, '/groups', { name, target: { kind: 'workspace', workspaceId: ws }, memberIds, internal });
const onlyUs = await inside('Preparar renovación', [c.id], true);
const shared = await inside('Comité de formatos', [b.id]);
await bring(a, ws, [shared.conversationId], 'guest', g);
await say(g, shared.conversationId, 'Propongo un solo formato para las tres');
// Una empresa invitada que todavía no entra, y un grupo de equipo donde se puede escribir en anónimo (el servidor pide cinco
// personas o más): ahí también escribió Ana.
const pending = await call(a, '/groups', { name: 'Piloto', target: { kind: 'company', companyName: `Nestlé ${tag}` }, memberIds: [] });
const crew = [];
for (const [key, name] of [['elena', 'Elena Soto'], ['fabio', 'Fabio Luna'], ['hugo', 'Hugo Mesa']]) crew.push((await mate(a, key, name)).id);
const everyone = await call(a, '/groups', { name: 'Toda la casa', target: { kind: 'org' }, memberIds: [c.id, ...crew] });
await call(a, `/anon/conversations/${everyone.conversationId}`, { on: true }, 'PUT');
await hidden(c, everyone.conversationId, 'Me preocupa el parqueadero');
await hidden(a, everyone.conversationId, 'A mí también');

// Con qué se presenta Ongoing: su página, una red, dos cosas que ofrece y quién atiende ventas. Y un enlace a su grupo para quien no tiene cuenta.
await call(b, `/organizations/${b.orgId}/profile`, { tagline: 'Soporte que contesta', website: 'https://example.com/ongoing', links: ['https://www.linkedin.com/company/ongoing-qa'],
  offers: [{ icon: '🎧', name: 'Mesa de ayuda', desc: 'Respondemos en menos de una hora' }, { icon: '🖨️', name: 'Impresión de diplomas' }], contacts: [{ userId: e.id, topic: 'Ventas' }] }, 'PUT');
const joinUrl = await call(a, `/workspaces/${ws}/invitations`, { role: 'guest', conversationIds: [relation.conversationId], multiUse: true });

// La comunidad de Ana: todos en «Dudas», y dos personas piden entrar a la «Junta».
const red = await call(a, '/communities', { name: 'Red QA', description: 'Dudas, formatos y buenas prácticas.', icon: '🎓', color: '#0A7C87', joinPolicy: 'invite', memberIds: [c.id],
  groups: [{ name: 'Dudas', description: 'Carga de listas y plantillas', access: 'everyone', anon: true }] });
const link = async (host, id) => (await call(host, `/communities/${id}/invite`, {})).url.split('/').pop();
const open = await link(a, red.id);
for (const p of [b, e, g]) await accept(p, open);
const group = async (p, id, x) => (await call(p, `/communities/${id}/groups`, x)).conversationId;
const board = await group(a, red.id, { name: 'Junta', description: 'Presupuesto', access: 'private', memberIds: [c.id] });
for (const p of [b, g]) await call(p, `/communities/${red.id}/groups/${board}/request`, {});
const doubts = (await call(a, `/communities/${red.id}`)).groups.find((x) => x.name === 'Dudas').conversationId;
await say(b, doubts, '¿Alguien ha cargado más de mil listas de una vez?');
await hidden(e, doubts, 'Pregunta tonta: ¿qué pasa si firmamos una con un error?');
await hidden(g, doubts, 'A nosotros nos pasó con 14');

// La de Bruno, donde Ana es una persona más: uno público y uno privado en los que no está.
const club = await call(b, '/communities', { name: 'Club QA', description: 'Para vernos fuera del trabajo.', icon: '📚', color: '#7C4DDB', joinPolicy: 'invite', memberIds: [e.id] });
await accept(a, await link(b, club.id));
const reading = await group(b, club.id, { name: 'Lectura', description: 'Un libro al mes', access: 'open' });
const plans = await group(b, club.id, { name: 'Cierre de año', description: 'La fiesta', access: 'private' });

const who = ({ email, id }) => ({ email, id });
writeFileSync(process.env.FIXTURE_OUT, JSON.stringify({ apiUrl: API, password, tag, a: who(a), b: who(b), c: who(c), e: who(e), g: who(g), orgA: a.orgId, orgB: b.orgId, orgG: g.orgId,
  ownId: own.conversationId, relationId: relation.conversationId, insideId: onlyUs.conversationId, sharedId: shared.conversationId, pendingId: pending.conversationId, everyoneId: everyone.conversationId,
  redId: red.id, doubtsId: doubts, boardId: board, clubId: club.id, readingId: reading, plansId: plans, joinToken: joinUrl.token }, null, 2), { mode: 0o600 });
console.log('ok', tag);
