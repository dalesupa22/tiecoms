/**
 * Mi libreta (CH140): a qué correos, a qué números de WhatsApp y a qué cuenta de Teams responde cada persona. Es privada de quien la escribe: sale de lo que
 * esa persona guardó, de su propio buzón, de su propio WhatsApp o de su Teams. Chaggu no le dice a nadie el correo ni el número de otra persona;
 * lo único que se toma del perfil es el teléfono que cada quien puso para que lo vean (users.profile_phone).
 */
import type { z } from 'zod';
import { emailDomain, isPersonalDomain, mainDomain, sameName, waDigits, waSame, type ContactAddressDTO, type ContactAddressInput, type WaNumberDTO } from '@tiecoms/contracts';
import { pool, tx, type Tx } from '../db.ts';
import { badRequest, conflict, notFound } from '../errors.ts';
import { seesCompany } from './company-profile.ts';
import { orgVerification } from './domains.ts';

export const contactDTO = (r: any): ContactAddressDTO => ({ id: r.id, personId: r.person_id, ...(r.outside ? { outside: r.outside } : {}), channel: r.channel, address: r.address, label: r.label });
export async function listContacts(userId: string): Promise<ContactAddressDTO[]> {
  const { rows } = await pool.query("SELECT * FROM contact_addresses WHERE user_id = $1 AND NOT rejected AND channel <> 'teams' ORDER BY created_at, id LIMIT 10000", [userId]);
  return rows.map(contactDTO);
}

/**
 * Su cuenta está abierta, o se la cerró su empresa porque ya no trabaja ahí: lo hablado con esa persona se sigue viendo. No entra quien
 * borró su cuenta ni a quien se le cerró por moderación. `u`: el alias de users.
 */
export const WORKED = (u: string) => `(${u}.disabled_at IS NULL OR EXISTS (SELECT 1 FROM organization_memberships closed WHERE closed.user_id = ${u}.id AND closed.org_id = ${u}.primary_org_id AND closed.suspended_at IS NOT NULL))`;
export interface Known { id: string; name: string; orgId: string | null; phone: string | null }
/** De esos, a quiénes conozco: compartimos un chat, un espacio o la empresa. */
export async function knownAmong(userId: string, ids: string[]): Promise<Map<string, Known>> {
  if (!ids.length) return new Map();
  const { rows } = await pool.query(
    `SELECT u.id, u.name, u.primary_org_id, u.profile_phone FROM users u WHERE u.id = ANY($2::uuid[]) AND u.id <> $1 AND ${WORKED('u')} AND u.kind = 'human' AND (
        EXISTS (SELECT 1 FROM conversation_memberships a JOIN conversation_memberships b ON b.conversation_id = a.conversation_id AND b.removed_at IS NULL
                 WHERE a.user_id = $1 AND a.removed_at IS NULL AND b.user_id = u.id)
        OR EXISTS (SELECT 1 FROM workspace_memberships a JOIN workspace_memberships b ON b.workspace_id = a.workspace_id AND b.revoked_at IS NULL AND (b.expires_at IS NULL OR b.expires_at > now())
                 WHERE a.user_id = $1 AND a.role <> 'guest' AND a.revoked_at IS NULL AND (a.expires_at IS NULL OR a.expires_at > now()) AND b.user_id = u.id)
        OR EXISTS (SELECT 1 FROM organization_memberships a JOIN organization_memberships b ON b.org_id = a.org_id WHERE a.user_id = $1 AND b.user_id = u.id))`, [userId, [...new Set(ids)]]);
  return new Map(rows.map((r) => [r.id, { id: r.id, name: r.name, orgId: r.primary_org_id, phone: r.profile_phone }]));
}
/** Toda la gente que conozco, para reconocer a quien aparece con su nombre y el correo de su empresa. */
export async function everyone(userId: string): Promise<Known[]> {
  const { rows } = await pool.query(
    `SELECT b.user_id AS id FROM organization_memberships a JOIN organization_memberships b ON b.org_id = a.org_id WHERE a.user_id = $1
     UNION SELECT b.user_id FROM conversation_memberships a JOIN conversation_memberships b ON b.conversation_id = a.conversation_id AND b.removed_at IS NULL WHERE a.user_id = $1 AND a.removed_at IS NULL
     UNION SELECT b.user_id FROM workspace_memberships a JOIN workspace_memberships b ON b.workspace_id = a.workspace_id WHERE a.user_id = $1 AND a.role <> 'guest' AND a.revoked_at IS NULL LIMIT 10000`, [userId]);
  return [...(await knownAmong(userId, rows.map((r) => r.id))).values()];
}
/** Alguien que ya conozco. Responde igual si no existe que si no lo conozco. */
export async function known(userId: string, personId: string): Promise<Known> {
  const p = (await knownAmong(userId, [personId])).get(personId);
  if (!p) throw notFound('Persona');
  return p;
}

/** Mis números, para no guardarlos como de otra persona y para saber mi indicativo. */
export const myPhones = async (userId: string): Promise<string[]> =>
  (await pool.query('SELECT phone FROM wa_accounts WHERE user_id = $1 AND removed_at IS NULL AND phone IS NOT NULL ORDER BY created_at', [userId])).rows.map((r) => String(r.phone).replace(/\D/g, '')).filter(Boolean);
const myMails = async (userId: string): Promise<string[]> =>
  (await pool.query('SELECT lower(account_email) AS email FROM mail_connections WHERE user_id = $1 AND account_email IS NOT NULL', [userId])).rows.map((r) => r.email);

/** Cómo se nombra a quien no está en chaggu: por esa dirección. El mismo número se puede escribir de dos formas (waSame). */
const keysOf = (channel: 'mail' | 'whatsapp', address: string) => (channel === 'mail' ? [`m:${address}`] : waSame(address).map((d) => `w:${d}`));
const OWN_KEY = "(CASE channel WHEN 'mail' THEN 'm:' WHEN 'whatsapp' THEN 'w:' ELSE 't:' END || address)";
/** Ya se sabe quién es: lo que se le había agregado cuando no estaba en chaggu, y la dirección por la que se le conocía, pasan a su ficha. */
async function adopt(c: Tx, userId: string, personId: string, channel: 'mail' | 'whatsapp', address: string) {
  const keys = keysOf(channel, address), root = (await c.query(`SELECT outside FROM contact_addresses WHERE user_id = $1 AND outside IS NOT NULL AND ${OWN_KEY} = ANY($2::text[])`, [userId, keys])).rows[0]?.outside as string | undefined;
  const { rows } = await c.query('DELETE FROM contact_addresses WHERE user_id = $1 AND outside = ANY($2::text[]) RETURNING channel, address, label', [userId, root ? [root] : keys]);
  const also = [...rows, ...(root ? [{ channel: root[0] === 'm' ? 'mail' : 'whatsapp', address: root.slice(2), label: 'work' }] : [])].filter((x) => !keys.includes(keysOf(x.channel, x.address)[0]!));
  for (const x of also) await c.query('INSERT INTO contact_addresses (user_id, person_id, channel, address, label) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING', [userId, personId, x.channel, x.address, x.label]);
}
export async function saveContact(userId: string, input: z.infer<typeof ContactAddressInput>): Promise<ContactAddressDTO | { ok: true }> {
  if (input.personId) await known(userId, input.personId);
  let address = input.address.toLowerCase();
  if (input.channel === 'mail') { if (!input.rejected && (await myMails(userId)).includes(address)) throw badRequest('Ese es tu propio correo'); }
  else {
    const mine = await myPhones(userId), digits = waDigits(input.address, mine[0] ?? null);
    if (!digits) throw badRequest('Escribe el número con indicativo de país, p. ej. +57 300 123 4567');
    if (!input.rejected && mine.some((x) => waSame(digits).includes(x))) throw badRequest('Ese es tu propio número');
    address = digits;
  }
  try {
    return await tx(async (c) => {
      let personId = input.personId, root = input.outside?.toLowerCase();
      if (root) {
        // Se le conoce por una dirección que ya estaba: es de alguien de chaggu, o va con otra que se guardó antes.
        const had = (await c.query(`SELECT person_id, outside FROM contact_addresses WHERE user_id = $1 AND NOT rejected AND ${OWN_KEY} = $2`, [userId, root])).rows[0], own = keysOf(input.channel, address);
        personId = had?.person_id ?? undefined; root = had?.outside ?? root;
        if (own.includes(root!)) throw conflict(`Ese ya es su ${input.channel === 'mail' ? 'correo' : 'número'}`);
        if (!personId) {
          const { rows } = await c.query(
            `INSERT INTO contact_addresses (user_id, outside, channel, address, label) VALUES ($1,$2,$3,$4,$5)
             ON CONFLICT (user_id, channel, address) WHERE NOT rejected DO UPDATE SET label = EXCLUDED.label WHERE contact_addresses.outside = EXCLUDED.outside RETURNING *`, [userId, root, input.channel, address, input.label]);
          if (!rows[0]) throw Object.assign(new Error('taken'), { code: '23505' });
          // Si a esa dirección ya se le había agregado algo, son la misma persona.
          await c.query('UPDATE contact_addresses SET outside = $2 WHERE user_id = $1 AND outside = ANY($3::text[])', [userId, root, own]);
          return contactDTO(rows[0]);
        }
      }
      if (!input.rejected) await adopt(c, userId, personId!, input.channel, address);
      const { rows } = await c.query(
        `INSERT INTO contact_addresses (user_id, person_id, channel, address, label, rejected) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (user_id, person_id, channel, address) DO UPDATE SET label = EXCLUDED.label, rejected = EXCLUDED.rejected RETURNING *`,
        [userId, personId, input.channel, address, input.label, input.rejected]);
      return input.rejected ? { ok: true as const } : contactDTO(rows[0]);
    });
  } catch (e: any) {
    if (e?.code !== '23505') throw e;
    const who = (await pool.query('SELECT u.name FROM contact_addresses c JOIN users u ON u.id = c.person_id WHERE c.user_id = $1 AND c.channel = $2 AND c.address = $3 AND NOT c.rejected', [userId, input.channel, address])).rows[0]?.name;
    throw conflict(`Ya guardaste ese ${input.channel === 'mail' ? 'correo' : 'número'} como de ${who ?? 'otra persona'}`);
  }
}
export async function editContact(userId: string, id: string, label: 'work' | 'personal'): Promise<ContactAddressDTO> {
  const { rows } = await pool.query('UPDATE contact_addresses SET label = $3 WHERE id = $1 AND user_id = $2 AND NOT rejected RETURNING *', [id, userId, label]);
  if (!rows[0]) throw notFound('Contacto');
  return contactDTO(rows[0]);
}
/**
 * Quitarla es decir que no es suya: si se borrara, la que se supo sola volvería a aparecer. Guardarla de nuevo a mano la recupera. A quien
 * no está en chaggu no se le supone ninguna: ahí sí se borra.
 */
export async function removeContact(userId: string, id: string) {
  const { rowCount } = await pool.query('UPDATE contact_addresses SET rejected = true WHERE id = $1 AND user_id = $2 AND NOT rejected AND outside IS NULL', [id, userId]);
  if (!rowCount && !(await pool.query('DELETE FROM contact_addresses WHERE id = $1 AND user_id = $2 AND outside IS NOT NULL', [id, userId])).rowCount) throw notFound('Contacto');
  return { ok: true as const };
}

/**
 * Se elimina la cuenta: se va lo que anotó de su gente. En la libreta de los demás sigue siendo un contacto suyo, pero como alguien de
 * fuera: por su correo o su número, sin nada que lo una a la cuenta anonimizada. Si algún día vuelve, `adopt` lo pasa a su ficha nueva.
 */
export async function forget(c: Tx, userId: string) {
  for (const table of ['contact_addresses', 'people_left', 'owed_done', 'wa_chat_links', 'wa_org_marks']) await c.query(`DELETE FROM ${table} WHERE user_id = $1`, [userId]);
  await c.query('DELETE FROM people_left WHERE key = $1', [`p:${userId}`]);
  await c.query("DELETE FROM contact_addresses WHERE person_id = $1 AND (rejected OR channel = 'teams')", [userId]);
  await c.query(
    `UPDATE contact_addresses a SET person_id = NULL, outside = k.key
       FROM (SELECT user_id, (array_agg(${OWN_KEY} ORDER BY channel, created_at, id))[1] AS key FROM contact_addresses WHERE person_id = $1 GROUP BY user_id) k
      WHERE a.person_id = $1 AND a.user_id = k.user_id`, [userId]);
}

/** Cómo se llaman los dueños de esos correos, si están en mi libreta: así el correo les sale con su nombre y no solo con la dirección. */
export async function namesOf(userId: string, mails: string[]): Promise<Map<string, string | null>> {
  const { rows } = await pool.query("SELECT c.address, u.name FROM contact_addresses c JOIN users u ON u.id = c.person_id WHERE c.user_id = $1 AND c.channel = 'mail' AND NOT c.rejected AND c.address = ANY($2::text[])", [userId, mails.map((m) => m.toLowerCase())]);
  return new Map(rows.map((r) => [r.address, r.name]));
}
export async function mailsOf(userId: string, people: string[]): Promise<Map<string, string[]>> {
  const { rows } = await pool.query("SELECT person_id, address FROM contact_addresses WHERE user_id = $1 AND channel = 'mail' AND NOT rejected AND person_id = ANY($2::uuid[]) ORDER BY created_at, id", [userId, people]);
  const by = new Map<string, string[]>();
  for (const r of rows) by.set(r.person_id, [...(by.get(r.person_id) ?? []), r.address]);
  return by;
}
/** Los números de cada persona: los que guardé y el que tiene en su perfil, si no dije que no es suyo. */
export async function numbersOf(userId: string, people: Iterable<Known>): Promise<WaNumberDTO[]> {
  const list = [...people];
  if (!list.length) return [];
  const [{ rows }, mine] = await Promise.all([
    pool.query("SELECT id, person_id, address, label, rejected FROM contact_addresses WHERE user_id = $1 AND channel = 'whatsapp' AND person_id = ANY($2::uuid[]) ORDER BY created_at, id", [userId, list.map((p) => p.id)]),
    myPhones(userId)]);
  const out: WaNumberDTO[] = rows.filter((r) => !r.rejected).map((r) => ({ id: r.id, personId: r.person_id, address: r.address, label: r.label }));
  const saved = new Map(out.flatMap((n) => waSame(n.address).map((d) => [d, n.personId] as const))), no = new Set(rows.filter((r) => r.rejected).flatMap((r) => waSame(r.address).map((d) => `${r.person_id}:${d}`)));
  for (const p of list) {
    const d = p.phone ? waDigits(p.phone, mine[0] ?? null) : null;
    // Uno guardado manda sobre el del perfil: el de la empresa puede salir en el perfil de varios.
    if (d && !saved.has(d) && !no.has(`${p.id}:${d}`) && !mine.some((x) => waSame(d).includes(x))) out.push({ id: null, personId: p.id, address: d, label: 'work' });
  }
  return out;
}

// ---------- Empresas ----------
/** Los correos de empresa que ya se saben: los que cada una probó como suyos. Ni los personales ni, salvo con `own`, los de mi empresa. */
export async function companyDomains(userId: string, orgIds: string[], own = false): Promise<Map<string, string>> {
  const { rows } = await pool.query('SELECT org_id FROM organization_memberships WHERE user_id = $1', [userId]);
  const mine = new Set(rows.map((r) => r.org_id as string)), ask = [...new Set(orgIds)].filter((id) => !mine.has(id));
  const seen = (await Promise.all(ask.map(async (id) => ((await seesCompany(pool, userId, id)) ? id : null)))).filter((x): x is string => !!x);
  const proven = await orgVerification(pool, [...seen, ...mine]), home = new Set([...mine].map((id) => proven.get(id)?.mail).filter((x): x is string => !!x).map(mainDomain));
  return new Map([...seen, ...(own ? orgIds.filter((id) => mine.has(id)) : [])].flatMap((id) => { const d = proven.get(id)?.mail; return d && !isPersonalDomain(d) && (mine.has(id) || !home.has(mainDomain(d))) ? [[id, mainDomain(d)] as const] : []; }));
}
export const atDomain = (email: string, domains: ReadonlySet<string>) => domains.has(mainDomain(emailDomain(email)));

/**
 * Seguro que es esta persona: firma con su nombre y escribe desde el dominio que su empresa probó como suyo, y allá no hay nadie más
 * que se llame igual. Solo entonces se guarda sin preguntar.
 */
export function whoSigns(sender: { email: string; name: string | null }, people: Iterable<Known>, domains: ReadonlyMap<string, string>): Known | null {
  const at = mainDomain(emailDomain(sender.email));
  const same = [...people].filter((p) => p.orgId && domains.get(p.orgId) === at && sameName(p.name, sender.name));
  return same.length === 1 ? same[0]! : null;
}
/**
 * De esos correos, cuáles son de gente que ya conozco en chaggu (`whoSigns`): quedan en mi libreta, y salen con su cara y su ficha. Solo se
 * mira la gente de las empresas que aparecen ahí, y solo lo que no se sabía. Dice si aprendió algo.
 */
export async function meet(userId: string, senders: readonly { email: string; name: string | null }[]): Promise<boolean> {
  const at = [...new Set(senders.map((p) => emailDomain(p.email)).filter((x) => x && !isPersonalDomain(x)))];
  if (!at.length) return false;
  const [told, orgs] = await Promise.all([
    pool.query("SELECT address FROM contact_addresses WHERE user_id = $1 AND channel = 'mail' AND address = ANY($2::text[])", [userId, senders.map((p) => p.email)]).then((r) => new Set(r.rows.map((x) => x.address as string))),
    pool.query("SELECT DISTINCT org_id FROM org_domains WHERE status IN ('email','idp','dns') AND domain = ANY($1::text[])", [[...new Set([...at, ...at.map(mainDomain)])]]).then((r) => r.rows.map((x) => x.org_id as string))]);
  const fresh = senders.filter((p) => !told.has(p.email));
  if (!fresh.length || !orgs.length) return false;
  const domains = await companyDomains(userId, orgs, true);
  if (!domains.size) return false;
  const { rows } = await pool.query(`SELECT id FROM users WHERE primary_org_id = ANY($1::uuid[]) AND kind = 'human' AND ${WORKED('users')} LIMIT 5000`, [[...domains.keys()]]);
  const folks = [...(await knownAmong(userId, rows.map((r) => r.id))).values()];
  return (await learnMails(userId, fresh.flatMap((p) => { const who = whoSigns(p, folks, domains); return who ? [{ personId: who.id, address: p.email }] : []; }))).length > 0;
}
/** Guarda lo que se supo solo. Nunca pisa lo que la persona ya decidió: ni un «no es», ni una dirección que ya es de alguien. */
export async function learnMails(userId: string, found: { personId: string; address: string }[]): Promise<ContactAddressDTO[]> {
  if (!found.length) return [];
  return tx(async (c) => {
    const told = new Set((await c.query("SELECT address FROM contact_addresses WHERE user_id = $1 AND channel = 'mail' AND person_id IS NOT NULL AND address = ANY($2::text[])", [userId, found.map((x) => x.address)])).rows.map((r) => r.address)), fresh = found.filter((x) => !told.has(x.address));
    // Antes de estar en chaggu se le habían agregado cosas: siguen siendo suyas.
    const had = fresh.length ? new Set((await c.query("SELECT outside, address FROM contact_addresses WHERE user_id = $1 AND outside IS NOT NULL AND (outside = ANY($2::text[]) OR (channel = 'mail' AND address = ANY($3::text[])))", [userId, fresh.map((x) => `m:${x.address}`), fresh.map((x) => x.address)])).rows.flatMap((r) => [r.address, r.outside.slice(2)])) : new Set<string>();
    for (const x of fresh) if (had.has(x.address)) await adopt(c, userId, x.personId, 'mail', x.address);
    const { rows } = await c.query(
      `INSERT INTO contact_addresses (user_id, person_id, channel, address) SELECT $1, p, 'mail', a FROM unnest($2::uuid[], $3::text[]) AS x(p, a) ON CONFLICT DO NOTHING RETURNING *`,
      [userId, fresh.map((x) => x.personId), fresh.map((x) => x.address)]);
    return rows.map(contactDTO);
  });
}
/** Lo que se le agregó a quien no está en chaggu. */
export async function outsideContacts(userId: string, channel: 'mail' | 'whatsapp'): Promise<{ outside: string; address: string }[]> {
  return (await pool.query('SELECT outside, address FROM contact_addresses WHERE user_id = $1 AND channel = $2 AND outside IS NOT NULL ORDER BY created_at DESC LIMIT 500', [userId, channel])).rows;
}

// ---------- La gente de una relación ----------
/**
 * Con qué correos se busca a la gente de una relación: los dominios de sus empresas y los correos personales de quienes están. `home`: los
 * dominios de mis propias cuentas, que no cuentan. Quien no está en chaggu entra por el dominio.
 */
export async function reachOf(userId: string, people: ReadonlyMap<string, Known>, orgIds: readonly string[], home: ReadonlySet<string>) {
  const orgs = new Set(orgIds), [saved, sign, extra, mine] = await Promise.all([
    mailsOf(userId, [...people.keys()]), companyDomains(userId, [...orgs, ...[...people.values()].flatMap((p) => (p.orgId ? [p.orgId] : []))]), outsideContacts(userId, 'mail'),
    pool.query('SELECT org_id FROM organization_memberships WHERE user_id = $1', [userId]).then((r) => new Set(r.rows.map((x) => x.org_id as string)))]);
  const domains = new Set([...orgs].flatMap((id) => (sign.has(id) ? [sign.get(id)!] : []))), single = new Set<string>();
  for (const [id, list] of saved) {
    const org = people.get(id)!.orgId;
    // De mi empresa no: saldría todo lo que hablo con mi gente. Y si se dijo de qué empresas, las demás de sus grupos tampoco.
    if (org && (mine.has(org) || (orgs.size > 0 && !orgs.has(org)))) continue;
    for (const a of list) { const at = mainDomain(emailDomain(a)); if (isPersonalDomain(emailDomain(a))) single.add(a); else if (!home.has(at)) domains.add(at); }
  }
  // El otro correo de quien no está en chaggu, si es de una de estas empresas.
  for (const x of extra) if (x.outside.startsWith('m:') && atDomain(x.outside.slice(2), domains)) single.add(x.address);
  return { saved, sign, domains, single };
}

// ---------- Cuentas de Teams ----------
/** De quién es cada cuenta de Teams que conozco, por su id de Microsoft. */
export async function teamsOwners(userId: string): Promise<Map<string, string>> {
  const { rows } = await pool.query("SELECT address, person_id FROM contact_addresses WHERE user_id = $1 AND channel = 'teams' AND NOT rejected LIMIT 10000", [userId]);
  return new Map(rows.map((r) => [r.address, r.person_id]));
}
/** Las que ya dije que no son de esa persona: no se vuelven a sugerir. */
export const teamsRejected = async (userId: string, personId: string): Promise<Set<string>> =>
  new Set((await pool.query("SELECT address FROM contact_addresses WHERE user_id = $1 AND person_id = $2 AND channel = 'teams' AND rejected", [userId, personId])).rows.map((r) => r.address as string));
/** Lo que se supo solo. Como con los correos, nunca pisa lo que la persona ya decidió. */
export async function learnTeams(userId: string, found: { personId: string; id: string }[]): Promise<{ personId: string; id: string }[]> {
  if (!found.length) return [];
  const { rows } = await pool.query(
    `INSERT INTO contact_addresses (user_id, person_id, channel, address) SELECT $1, p, 'teams', a FROM unnest($2::uuid[], $3::text[]) AS x(p, a)
      WHERE NOT EXISTS (SELECT 1 FROM contact_addresses c WHERE c.user_id = $1 AND c.channel = 'teams' AND c.address = a) ON CONFLICT DO NOTHING RETURNING address, person_id`, [userId, found.map((x) => x.personId), found.map((x) => x.id)]);
  return rows.map((r) => ({ id: r.address, personId: r.person_id }));
}
/** Esa cuenta es de esta persona, o no lo es. Una cuenta es de una sola persona. */
export async function setTeams(userId: string, personId: string, id: string, yes: boolean) {
  await known(userId, personId);
  const other = yes && (await pool.query("SELECT u.name FROM contact_addresses c JOIN users u ON u.id = c.person_id WHERE c.user_id = $1 AND c.channel = 'teams' AND c.address = $2 AND NOT c.rejected AND c.person_id <> $3", [userId, id, personId])).rows[0];
  if (other) throw conflict(`Ya dijiste que esa cuenta de Teams es de ${other.name}`);
  await pool.query(`INSERT INTO contact_addresses (user_id, person_id, channel, address, rejected) VALUES ($1,$2,'teams',$3,$4)
    ON CONFLICT (user_id, person_id, channel, address) DO UPDATE SET rejected = EXCLUDED.rejected`, [userId, personId, id, !yes]);
}
