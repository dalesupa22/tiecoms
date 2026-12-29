import { randomBytes, timingSafeEqual } from 'node:crypto';
import { config } from '../config.ts';
import { pool } from '../db.ts';
import { isTenant, learnKnown } from './channel-access.ts';
import { MS_MAIL_SCOPE } from './mailbox.ts';
import { MS_SCOPE as MS_CALENDAR_SCOPE } from './meetings.ts';
import { TEAMS_SCOPE } from './teams.ts';

/**
 * Que el administrador de una empresa apruebe chaggu en Microsoft, una vez por toda su gente (docs/CORREO.md, «Que lo apruebe el
 * administrador»). Se entra por un enlace público, app.chaggu.com/microsoft: quien aprueba casi nunca tiene cuenta en chaggu.
 * - Se pide de una vez todo lo que chaggu le pide después a cada persona: el correo, Teams y el calendario. Son permisos delegados: valen solo
 *   para la cuenta de quien la conecte, y aprobar no conecta ninguna.
 * - Vuelve por la misma dirección que el inicio de sesión; la distingue el state `admin_`, que debe ser el de la cookie de ese navegador.
 * - Lo que se guarda (qué organización aprobó) solo sirve para no esconderle Outlook y Teams a su gente: quien decide es Microsoft cada vez.
 */
export const APPROVAL_COOKIE = 'tc_ms_admin';
export const APPROVAL_TTL_SECONDS = 1800;
/** En un día no aprueban más empresas que estas. Lo demás sería alguien llenando la tabla a mano. */
const MAX_A_DAY = 200;

export const approvalScope = () => [...new Set([TEAMS_SCOPE, MS_MAIL_SCOPE, MS_CALENDAR_SCOPE].join(' ').split(' '))].join(' ');
const page = (p: Record<string, string>) => `${config.publicOrigin}/microsoft?${new URLSearchParams(p)}`;

export function startApproval(): { url: string; state: string | null } {
  if (!config.microsoft.clientId || !config.microsoft.clientSecret) return { url: page({ error: 'off' }), state: null };
  const state = `admin_${randomBytes(32).toString('base64url')}`;
  const url = `${process.env.MS_ADMIN_CONSENT ?? 'https://login.microsoftonline.com/organizations/v2.0/adminconsent'}?${new URLSearchParams({
    client_id: config.microsoft.clientId, scope: approvalScope(), redirect_uri: `${config.apiPublicOrigin}/api/v1/auth/microsoft/callback`, state,
  })}`;
  return { url, state };
}
export const isApprovalState = (state: string | undefined) => !!state && state.startsWith('admin_');

const same = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };
/** Microsoft vuelve con `admin_consent=True` y la organización. Cuando algo salió mal también los puede traer: primero se mira el error. */
export async function finishApproval(query: Record<string, string | undefined>, cookie: string | undefined): Promise<string> {
  if (!cookie || !same(cookie, query.state ?? '')) return page({ error: 'expired' });
  if (query.error) return page({ error: /^(access_denied|permission_denied)$/.test(query.error) || /AADSTS65004/.test(query.error_description ?? '') ? 'cancelled' : 'failed' });
  const tenant = (query.tenant ?? '').toLowerCase();
  if (query.admin_consent?.toLowerCase() !== 'true' || !isTenant(tenant)) return page({ error: 'failed' });
  await pool.query(
    `INSERT INTO ms_approvals (tenant_id) SELECT $1 WHERE (SELECT count(*) FROM ms_approvals WHERE approved_at > now() - interval '1 day') < $2
     ON CONFLICT (tenant_id) DO UPDATE SET approved_at = now()`, [tenant, MAX_A_DAY]);
  void learnKnown().catch(() => {});
  return page({ ok: '1' });
}
