import type { MailProvider } from '@tiecoms/contracts';
import { emailDomain, isPersonalDomain } from '@tiecoms/contracts';
import { pool } from '../db.ts';

/**
 * Quién puede conectar su correo y su Teams (docs/CORREO.md, «A quién le sale»).
 * - CHANNELS_ORGS, ids de empresa separados por comas, los deja solo para la gente activa de esas empresas. Vacía: para todo el mundo. Es
 *   para mientras Google y Microsoft verifican la app: a los demás Google les muestra un aviso que asusta y Microsoft no los deja pasar.
 * - Si el administrador de una empresa aprueba chaggu en Microsoft (ms-approval.ts), a su gente ya no la detiene nada: Outlook y Teams se le
 *   abren solos. Su gente es la que entró a chaggu con esa cuenta de Microsoft o la que comprobó un correo de un dominio suyo.
 * - Quien ya tiene una cuenta conectada la conserva.
 */
export const CLOSED = 'Todavía estamos probando esto con pocas empresas y aún no está abierto para la tuya.';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export const isTenant = (x: string) => UUID.test(x);
/** Las empresas de la lista, o `null` si no hay lista. Una lista mal escrita no abre nada: se queda sin nadie, no con todo el mundo. */
function onlyOrgs(): string[] | null {
  const raw = (process.env.CHANNELS_ORGS ?? '').trim().toLowerCase();
  return raw ? raw.split(',').map((x) => x.trim()).filter(isTenant) : null;
}

export interface Channels {
  /** Lo que puede conectar. */
  google: boolean; microsoft: boolean; teams: boolean;
}
const domainOf = `split_part(u.email::text, '@', 2)`;
export async function channelsOf(userId: string): Promise<Channels> {
  const orgs = onlyOrgs();
  if (!orgs) return { google: true, microsoft: true, teams: true };
  const { rows: [r] } = await pool.query(
    `SELECT EXISTS (SELECT 1 FROM organization_memberships m WHERE m.user_id = u.id AND m.suspended_at IS NULL AND m.org_id = ANY($2::uuid[])) AS team,
            EXISTS (SELECT 1 FROM ms_approvals a WHERE a.tenant_id IN (
              SELECT i.tenant_id FROM user_identities i WHERE i.user_id = u.id AND i.provider = 'microsoft'
              UNION ALL SELECT d.tenant_id FROM ms_domains d WHERE d.domain = ${domainOf}::citext AND u.email_verified_at IS NOT NULL)) AS approved,
            ARRAY(SELECT DISTINCT c.provider FROM mail_connections c WHERE c.user_id = u.id) AS boxes,
            EXISTS (SELECT 1 FROM teams_connections t WHERE t.user_id = u.id) AS teams,
            CASE WHEN u.email_verified_at IS NOT NULL AND EXISTS (SELECT 1 FROM ms_approvals)
                  AND NOT EXISTS (SELECT 1 FROM ms_domains d WHERE d.domain = ${domainOf}::citext AND d.checked_at > now() - interval '30 days') THEN u.email::text END AS ask
       FROM users u WHERE u.id = $1`, [userId, orgs]);
  if (!r) return { google: false, microsoft: false, teams: false };
  // Alguien nuevo cuyo dominio no se ha averiguado: se pregunta aparte, sin hacerlo esperar, y lo ve la próxima vez que abra.
  if (r.ask && !r.team && !r.approved) void learn(emailDomain(r.ask));
  const ms = r.team || r.approved;
  return { google: r.team || r.boxes.includes('google'), microsoft: ms || r.boxes.includes('microsoft'), teams: ms || r.teams };
}
export const canUse = async (userId: string, what: MailProvider | 'teams') => (await channelsOf(userId))[what];

/**
 * Por qué volvió sin conectar. `admin_consent`: la empresa de esa cuenta pide que su administrador apruebe chaggu primero (AADSTS65001, 90094
 * y 90095), y a eso la persona no le puede hacer nada sola.
 */
export function connectError(q: Record<string, string | undefined>): 'admin_consent' | 'cancelled' | 'denied' {
  if (q.error === 'consent_required' || /AADSTS(65001|90094|90095)/.test(q.error_description ?? '')) return 'admin_consent';
  return q.error === 'access_denied' ? 'cancelled' : 'denied';
}

// ---------- De quién es un dominio ----------
const login = () => (process.env.TEAMS_MS_LOGIN ?? 'https://login.microsoftonline.com').replace(/\/$/, '');
/** Lo responde Microsoft sin cuenta ni permisos. Falla si no pudo preguntar; `null` es que ese dominio no es de Microsoft. */
async function ask(domain: string): Promise<string | null> {
  const r = await fetch(`${login()}/${domain}/v2.0/.well-known/openid-configuration`, { signal: AbortSignal.timeout(5_000) });
  if (!r.ok) { if (r.status === 400 || r.status === 404) return null; throw new Error(`HTTP ${r.status}`); }
  return /\/([0-9a-f-]{36})\/v2\.0\/?$/.exec(String(((await r.json()) as any)?.issuer ?? ''))?.[1]?.toLowerCase() ?? null;
}
const tenants = new Map<string, { at: number; id: Promise<string | null> }>();
function asked(domain: string): Promise<string | null> {
  if (!/^[a-z0-9][a-z0-9.-]{0,250}\.[a-z]{2,24}$/.test(domain)) return Promise.resolve(null);
  const had = tenants.get(domain);
  if (had && Date.now() - had.at < 86_400_000) return had.id;
  if (tenants.size >= 5000) tenants.clear();
  const id = ask(domain);
  id.catch(() => tenants.delete(domain));
  tenants.set(domain, { at: Date.now(), id });
  return id;
}
/**
 * De qué organización de Microsoft es un dominio de correo. Solo lo tiene la que probó que es suyo: así se sabe si el correo que trae una
 * cuenta de afuera es de verdad o lo escribió cualquiera.
 */
export const domainTenant = (domain: string): Promise<string | null> => asked(domain).catch(() => null);

const learning = new Set<string>();
async function learn(domain: string): Promise<void> {
  if (learning.has(domain) || isPersonalDomain(domain)) return;
  learning.add(domain);
  try {
    const tenant = await asked(domain);
    await pool.query('INSERT INTO ms_domains (domain, tenant_id) VALUES ($1,$2) ON CONFLICT (domain) DO UPDATE SET tenant_id = EXCLUDED.tenant_id, checked_at = now()', [domain, tenant]);
  } catch { /* Sin respuesta no se guarda nada: se vuelve a preguntar otro día. */ } finally { learning.delete(domain); }
}
/** Los dominios de la gente que ya está en chaggu, al llegar una aprobación: así a esa empresa le sale la próxima vez que abra. */
export async function learnKnown(): Promise<void> {
  const { rows } = await pool.query(
    `SELECT DISTINCT lower(${domainOf}) AS domain FROM users u WHERE u.email_verified_at IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM ms_domains d WHERE d.domain = ${domainOf}::citext AND d.checked_at > now() - interval '30 days') LIMIT 1000`);
  const left = rows.map((r) => r.domain as string);
  await Promise.all(Array.from({ length: 4 }, async () => { for (let d = left.pop(); d; d = left.pop()) await learn(d); }));
}
