/**
 * CH102 Empresas en un grupo de WhatsApp: quién es quién, de qué empresa, su rol en el grupo, grupos y tareas en
 * común, las tareas del grupo y la lista de espera de los agentes. Todo se calcula para quien mira (su cuenta de
 * WhatsApp, su libreta y sus correcciones); no se envía nada a WhatsApp.
 *
 * Empresa de cada participante, en este orden:
 *  1. La que quien mira le puso a mano (wa_contact_orgs).
 *  2. Si el número es el de una persona de chaggu (perfil), su empresa principal.
 */
import { CreateGroupInput } from '@tiecoms/contracts';
import type { OrgProfileDTO, WaGroupAgentDTO, WaGroupCompaniesDTO, WaGroupCompanyDTO, WaGroupPersonDTO, WaGroupTaskDTO, WaTaskStatus } from '@tiecoms/contracts';
import { audit, pool, tx } from '../db.ts';
import { badRequest, notFound } from '../errors.ts';
import { orgLook } from '../security.ts';
import { loadProfiles } from './company.ts';
import { avatarUrl } from './profile.ts';
import { ownChat, phoneLabel, whoSql } from './whatsapp.ts';
import { visibleWaChatSql } from './wa-privacy.ts';
import { OVERSIGHT_SCOPE } from './oversight-scope.ts';
import { createGroup } from './groups.ts';
import { createInvitation } from './workspaces.ts';
import { waMediaDTO } from './wa-media.ts';

/** Agentes de grupo que vienen (aún no disponibles: lista de espera). */
export const GROUP_AGENTS: Omit<WaGroupAgentDTO, 'joined'>[] = [
  { id: 'minutes', icon: '📝', name: 'Actas automáticas', desc: 'Escucha las llamadas y deja el acta con decisiones y responsables en el grupo.', eta: 'enero' },
  { id: 'task-hunter', icon: '🎯', name: 'Cazador de tareas', desc: 'Detecta compromisos en los mensajes («yo me encargo…») y los vuelve tareas con fecha.', eta: 'enero', hot: true },
  { id: 'daily-digest', icon: '☀️', name: 'Resumen del día', desc: 'Cada mañana: qué se habló, qué quedó pendiente y quién está bloqueado.', eta: 'febrero' },
  { id: 'iso-copilot', icon: '🛡️', name: 'Copiloto de normas', desc: 'Responde dudas de la norma (ISO 27001, 9001…), arma la lista de evidencias y avisa qué falta.', eta: 'febrero' },
  { id: 'follow-up', icon: '⏰', name: 'Seguimiento amable', desc: 'Recuerda a quien tiene tareas vencidas, con el tono de tu empresa.', eta: 'marzo' },
];
const AGENT_IDS = new Set(GROUP_AGENTS.map((a) => a.id));

const DEFAULT_ROLES = ['Sponsor', 'Líder del proyecto', 'Responsable técnico', 'Cliente', 'Proveedor', 'Consultor', 'Auditor', 'Observador'];

const digitsOf = (pn: string | null | undefined) => {
  const d = pn?.split('@')[0]?.replace(/\D/g, '') ?? '';
  return /^\d{6,16}$/.test(d) ? d : null;
};
const tail10 = (d: string) => d.slice(-10);
const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);
const statusOf = (s: string): WaTaskStatus => (s === 'done' ? 'done' : s === 'in_progress' ? 'doing' : 'open');
/** Id estable para una empresa que solo es un nombre (no está en chaggu). */
const nameId = (name: string) => `name:${name.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`;

interface Raw { jid: string; phone: string | null; name: string | null; admin: boolean; messages: number; lastAt: Date | null; me: boolean }

/** Participantes: los metadatos del grupo (si el puente ya los trajo) más quienes han escrito. */
async function participants(accountId: string, jid: string, accountPhone: string | null): Promise<Raw[]> {
  const g = (await pool.query('SELECT members FROM wa_chats WHERE account_id = $1 AND jid = $2', [accountId, jid])).rows[0];
  const members = (Array.isArray(g?.members) ? g.members : []) as { jid: string; pn?: string | null; admin?: string | null }[];
  const stats = await pool.query(
    `SELECT m.author_jid, count(*)::int AS n, max(m.sent_at) AS last_at, max(m.author_name) AS author_name FROM wa_messages m
      WHERE m.account_id = $1 AND m.chat_jid = $2 AND NOT m.from_me AND m.author_jid IS NOT NULL GROUP BY m.author_jid`,
    [accountId, jid]);
  const mine = await pool.query('SELECT count(*)::int AS n, max(sent_at) AS last_at FROM wa_messages WHERE account_id = $1 AND chat_jid = $2 AND from_me', [accountId, jid]);
  const jids = [...new Set([...members.map((m) => m.jid), ...stats.rows.map((r) => r.author_jid as string)])].slice(0, 1100);
  const who = jids.length ? await pool.query(
    `SELECT x.jid, w.name, w.pn FROM unnest($2::text[]) AS x(jid) LEFT JOIN LATERAL ${whoSql('$1::uuid', 'x.jid')} w ON true`, [accountId, jids]) : { rows: [] as any[] };
  const byJid = new Map<string, Raw>();
  const byPhone = new Map<string, Raw>();
  for (const r of who.rows) {
    const meta = members.find((m) => m.jid === r.jid);
    const phone = digitsOf(r.pn ?? meta?.pn ?? null);
    const prev = phone ? byPhone.get(phone) : undefined;
    const raw: Raw = prev ?? { jid: r.jid, phone, name: r.name ?? null, admin: !!meta?.admin, messages: 0, lastAt: null, me: !!phone && phone === accountPhone };
    if (prev) { prev.admin ||= !!meta?.admin; prev.name ??= r.name ?? null; }
    byJid.set(r.jid, raw);
    if (phone) byPhone.set(phone, raw);
  }
  for (const s of stats.rows) {
    const raw = byJid.get(s.author_jid);
    if (!raw) continue;
    raw.messages += s.n;
    if (!raw.lastAt || new Date(s.last_at) > raw.lastAt) raw.lastAt = new Date(s.last_at);
    raw.name ??= s.author_name ?? null;
  }
  const out = [...new Set(byJid.values())];
  let me = out.find((p) => p.me);
  if (!me) { me = { jid: 'me', phone: accountPhone, name: null, admin: false, messages: 0, lastAt: null, me: true }; out.unshift(me); }
  me.messages += mine.rows[0]?.n ?? 0;
  if (mine.rows[0]?.last_at) me.lastAt = new Date(mine.rows[0].last_at);
  return out;
}

export async function groupCompanies(userId: string, accountId: string, jid: string): Promise<WaGroupCompaniesDTO> {
  const chat = await ownChat(userId, accountId, jid);
  if (!chat.is_group) throw badRequest('Ese chat no es un grupo');
  const acc = (await pool.query('SELECT phone FROM wa_accounts WHERE id = $1', [accountId])).rows[0];
  const meUser = (await pool.query(
    `SELECT u.id, u.name, u.email, u.primary_org_id, u.avatar_file_id, om.title FROM users u
       LEFT JOIN organization_memberships om ON om.user_id = u.id AND om.org_id = u.primary_org_id WHERE u.id = $1`, [userId])).rows[0];
  const raws = await participants(accountId, jid, digitsOf(acc?.phone));
  const phones = raws.map((r) => r.phone).filter((p): p is string => !!p);

  // Personas de chaggu con ese número en su perfil (las cuentas desactivadas no cuentan).
  const users = phones.length ? (await pool.query(
    `SELECT u.id, u.name, u.email, u.primary_org_id, u.avatar_file_id, om.title, regexp_replace(u.profile_phone, '\\D', '', 'g') AS digits
       FROM users u LEFT JOIN organization_memberships om ON om.user_id = u.id AND om.org_id = u.primary_org_id
      WHERE u.kind = 'human' AND u.disabled_at IS NULL AND u.profile_phone IS NOT NULL
        AND right(regexp_replace(u.profile_phone, '\\D', '', 'g'), 10) = ANY($1::text[])`, [[...new Set(phones.map(tail10))]])).rows : [];
  const userOf = (phone: string | null) => {
    if (!phone) return null;
    return users.find((u) => u.digits === phone) ?? users.find((u) => u.digits.length >= 10 && tail10(u.digits) === tail10(phone)) ?? null;
  };
  // Correos: solo de quienes ya veo en chaggu (mi empresa o un espacio compartido).
  const seen = new Set<string>((await pool.query(
    `SELECT DISTINCT om2.user_id FROM organization_memberships om1 JOIN organization_memberships om2 ON om2.org_id = om1.org_id WHERE om1.user_id = $1
     UNION SELECT DISTINCT wm2.user_id FROM workspace_memberships wm1 JOIN workspace_memberships wm2 ON wm2.workspace_id = wm1.workspace_id AND wm2.revoked_at IS NULL
      WHERE wm1.user_id = $1 AND wm1.revoked_at IS NULL`, [userId])).rows.map((r) => r.user_id));

  const manual = phones.length ? (await pool.query('SELECT phone, org_id, company_name FROM wa_contact_orgs WHERE user_id = $1 AND phone = ANY($2::text[])', [userId, phones])).rows : [];
  const roles = (await pool.query('SELECT phone, role FROM wa_group_roles WHERE account_id = $1 AND chat_jid = $2', [accountId, jid])).rows;

  // Empresa de cada persona.
  const companyKey = new Map<Raw, string | null>();
  const customNames = new Map<string, string>();
  for (const r of raws) {
    const fix = r.phone ? manual.find((m) => m.phone === r.phone) : null;
    const u = r.me ? meUser : userOf(r.phone);
    let key: string | null = null;
    if (fix?.org_id) key = fix.org_id;
    else if (fix?.company_name) { key = nameId(fix.company_name); customNames.set(key, fix.company_name); }
    else if (u?.primary_org_id) key = u.primary_org_id;
    companyKey.set(r, key);
  }
  const orgIds = [...new Set([...companyKey.values()].filter((k): k is string => !!k && !k.startsWith('name:')))];
  const profiles = await loadProfiles(pool, orgIds);
  const companies: WaGroupCompanyDTO[] = [
    ...profiles.map((p): WaGroupCompanyDTO => ({ ...p, onChaggu: true, mine: p.id === meUser?.primary_org_id, groupsInCommon: 0, commonGroups: [] })),
    ...[...customNames].map(([id, name]): WaGroupCompanyDTO => {
      const look = orgLook(name);
      const empty: OrgProfileDTO = { id, name, mark: look.mark, colorBg: look.bg, colorFg: look.fg, logoUrl: null, color: null, tagline: null, website: null, description: null, industry: null, city: null, size: null, founded: null, offers: [], verified: false, domain: null };
      return { ...empty, onChaggu: false, mine: false, groupsInCommon: 0, commonGroups: [] };
    }),
  ];
  // Mi empresa primero; luego por cuántas personas tiene en el grupo.
  const count = (id: string) => [...companyKey.values()].filter((k) => k === id).length;
  companies.sort((a, b) => Number(b.mine) - Number(a.mine) || count(b.id) - count(a.id) || a.name.localeCompare(b.name));

  // Grupos en común (WhatsApp de mis cuentas + grupos de chaggu con quienes están en chaggu).
  const others = raws.filter((r) => !r.me && r.phone);
  const pnJids = others.map((r) => `${r.phone}@s.whatsapp.net`);
  const waCommon = pnJids.length ? (await pool.query(
    `SELECT c.account_id, c.jid, c.name, c.participants, c.last_message_at, m->>'pn' AS pn
       FROM wa_chats c JOIN wa_accounts a ON a.id = c.account_id, jsonb_array_elements(COALESCE(c.members, '[]'::jsonb)) m
      WHERE a.user_id = $1 AND a.removed_at IS NULL AND c.is_group AND NOT (c.account_id = $2 AND c.jid = $3)
        AND ${visibleWaChatSql()} AND m->>'pn' = ANY($4::text[])
      ORDER BY c.last_message_at DESC NULLS LAST LIMIT 2000`, [userId, accountId, jid, pnJids])).rows : [];
  const matchedIds = [...new Set(others.map((r) => userOf(r.phone)?.id).filter((x): x is string => !!x && x !== userId))];
  const chagguCommon = matchedIds.length ? (await pool.query(
    `SELECT cm2.user_id, cv.id, cv.name AS title, cv.last_message_at,
            (SELECT count(*)::int FROM conversation_memberships x WHERE x.conversation_id = cv.id AND x.removed_at IS NULL) AS members
       FROM conversation_memberships cm1 JOIN conversation_memberships cm2 ON cm2.conversation_id = cm1.conversation_id AND cm2.removed_at IS NULL
       JOIN conversations cv ON cv.id = cm1.conversation_id
      WHERE cm1.user_id = $1 AND cm1.removed_at IS NULL AND cm2.user_id = ANY($2::uuid[]) AND cv.kind IN ('group', 'internal', 'multi') AND cv.archived_at IS NULL
      ORDER BY cv.last_message_at DESC NULLS LAST LIMIT 1000`, [userId, matchedIds])).rows : [];

  // Tareas en común con quienes están en chaggu (las que veo: mías o donde ambos somos responsables o la creamos).
  const commonTasks = matchedIds.length ? (await pool.query(
    `SELECT i.id, i.title, i.status, i.due_date, i.assignee_ids, i.created_by, t.uid FROM issues i
       JOIN unnest($2::uuid[]) AS t(uid) ON (t.uid = ANY(i.assignee_ids) OR i.created_by = t.uid)
      WHERE ($1 = ANY(i.assignee_ids) OR i.created_by = $1) AND i.status <> 'cancelled'
        AND (i.visibility = 'all' OR EXISTS (SELECT 1 FROM issue_viewers v WHERE v.issue_id = i.id AND v.user_id = $1))
      ORDER BY (i.status = 'done'), i.due_date NULLS LAST, i.updated_at DESC LIMIT 400`, [userId, matchedIds])).rows : [];

  const people: WaGroupPersonDTO[] = raws.map((r) => {
    const u = r.me ? meUser : userOf(r.phone);
    const key = companyKey.get(r) ?? null;
    const pnJid = r.phone ? `${r.phone}@s.whatsapp.net` : null;
    const wa = pnJid ? waCommon.filter((g) => g.pn === pnJid) : [];
    const ch = u && !r.me ? chagguCommon.filter((g) => g.user_id === u.id) : [];
    const groups = [
      ...ch.map((g) => ({ name: g.title ?? 'Grupo', kind: 'chaggu' as const, members: g.members, lastAt: iso(g.last_message_at), conversationId: g.id as string })),
      ...wa.map((g) => ({ name: g.name ?? 'Grupo', kind: 'wa' as const, members: g.participants ?? 0, lastAt: iso(g.last_message_at), accountId: g.account_id as string, jid: g.jid as string })),
    ].sort((a, b) => (b.lastAt ?? '').localeCompare(a.lastAt ?? ''));
    const tasks = u && !r.me ? commonTasks.filter((t) => t.uid === u.id).slice(0, 8).map((t) => {
      const mine = t.assignee_ids.includes(userId), theirs = t.assignee_ids.includes(u.id);
      return { id: t.id, title: t.title, status: statusOf(t.status), due: t.due_date ? `${t.due_date instanceof Date ? t.due_date.toISOString().slice(0, 10) : t.due_date}T12:00:00.000Z` : null,
        who: (mine && theirs ? 'both' : mine ? 'me' : theirs ? 'them' : 'both') as 'me' | 'them' | 'both' };
    }) : [];
    return {
      name: r.me ? (meUser?.name ?? 'Tú') : (r.name ?? u?.name ?? phoneLabel(r.phone) ?? 'Alguien'),
      phone: phoneLabel(r.phone) ?? '', title: u?.title ?? null, me: r.me, admin: r.admin, companyId: key,
      userId: u?.id ?? null, onChaggu: !!u, email: u && (r.me || seen.has(u.id)) ? u.email ?? null : null, avatarUrl: u ? avatarUrl(u.avatar_file_id) : null,
      messages: r.messages, lastAt: iso(r.lastAt), groupRole: (r.phone && roles.find((x) => x.phone === r.phone)?.role) || null,
      groupsInCommon: groups.length, commonGroups: groups.slice(0, 30), commonTasks: tasks,
    };
  });
  // Quien más escribe, arriba (yo primero).
  people.sort((a, b) => Number(b.me) - Number(a.me) || b.messages - a.messages || a.name.localeCompare(b.name));
  // Supervisión: solo dueños y administradores de mi empresa (la principal).
  const myRole = meUser?.primary_org_id ? (await pool.query('SELECT role FROM organization_memberships WHERE org_id = $1 AND user_id = $2 AND suspended_at IS NULL', [meUser.primary_org_id, userId])).rows[0]?.role : null;
  const oversight = (myRole === 'owner' || myRole === 'admin') && matchedIds.length ? (await pool.query(
    `SELECT cm.user_id, c.id, c.name AS title, c.last_message_at,
            (SELECT count(*)::int FROM conversation_memberships x WHERE x.conversation_id = c.id AND x.removed_at IS NULL) AS members
       FROM conversations c JOIN workspaces w ON w.id = c.workspace_id AND w.archived_at IS NULL
       JOIN conversation_memberships cm ON cm.conversation_id = c.id AND cm.removed_at IS NULL AND cm.user_id = ANY($2::uuid[])
      WHERE ${OVERSIGHT_SCOPE.replaceAll('$ORG', '$1')}
        AND NOT EXISTS (SELECT 1 FROM conversation_memberships me WHERE me.conversation_id = c.id AND me.user_id = $3 AND me.removed_at IS NULL)
      ORDER BY c.last_message_at DESC NULLS LAST LIMIT 1000`, [meUser.primary_org_id, matchedIds, userId])).rows : [];
  const theirIds = (companyId: string) => new Set(people.filter((x) => x.companyId === companyId && !x.me && x.userId).map((x) => x.userId as string));
  // Grupos que comparto con la gente de cada empresa (con cuántas de sus personas hay en cada uno).
  for (const c of companies) {
    const byKey = new Map<string, WaGroupCompanyDTO['commonGroups'][number]>();
    for (const p of people.filter((x) => x.companyId === c.id && !x.me)) {
      for (const g of p.commonGroups) {
        const k = g.conversationId ?? `${g.accountId}:${g.jid}`;
        const prev = byKey.get(k);
        if (prev) prev.people += 1; else byKey.set(k, { ...g, people: 1 });
      }
    }
    // Quien administra mi empresa ve además los grupos de chaggu de mi empresa con ellos aunque no esté
    // (mismo alcance que la supervisión: nunca internos de otras empresas, directos ni WhatsApp de colegas).
    for (const g of oversight.filter((o) => theirIds(c.id).has(o.user_id))) {
      const prev = byKey.get(g.id);
      if (prev) { if (!prev.iAmMember) prev.people += 1; continue; }
      byKey.set(g.id, { name: g.title ?? 'Grupo', kind: 'chaggu', members: g.members, lastAt: iso(g.last_message_at), conversationId: g.id, people: 1, iAmMember: false });
    }
    c.commonGroups = [...byKey.values()].sort((a, b) => b.people - a.people || (b.lastAt ?? '').localeCompare(a.lastAt ?? '')).slice(0, 40);
    c.groupsInCommon = byKey.size;
  }

  // Tareas del grupo: las creadas desde este grupo y las del grupo de chaggu vinculado (o al que se invitó).
  const linked: string | null = chat.linked_conversation_id ?? chat.invite_conversation_id ?? null;
  const t = await pool.query(
    `SELECT i.id, i.title, i.status, i.due_date, i.origin_message_id, i.wa_chat_jid, u.name AS owner_name, regexp_replace(COALESCE(u.profile_phone, ''), '\\D', '', 'g') AS owner_digits
       FROM issues i LEFT JOIN users u ON u.id = i.owner_id
      WHERE i.status <> 'cancelled' AND (
              (i.wa_account_id = $1 AND i.wa_chat_jid = $2 AND (i.created_by = $3 OR $3 = ANY(i.assignee_ids) OR i.visibility = 'all'))
           OR ($4::uuid IS NOT NULL AND i.conversation_id = $4 AND i.visibility = 'all'
               AND EXISTS (SELECT 1 FROM conversation_memberships cm WHERE cm.conversation_id = $4 AND cm.user_id = $3 AND cm.removed_at IS NULL)))
      ORDER BY (i.status = 'done'), i.due_date NULLS LAST, i.created_at DESC LIMIT 200`, [accountId, jid, userId, linked]);
  const tasks: WaGroupTaskDTO[] = t.rows.map((r) => ({
    id: r.id, title: r.title, status: statusOf(r.status), owner: r.owner_name ?? null,
    ownerPhone: r.owner_digits ? (people.find((p) => p.phone && p.phone.replace(/\D/g, '').slice(-10) === r.owner_digits.slice(-10))?.phone ?? null) : null,
    due: r.due_date ? `${r.due_date instanceof Date ? r.due_date.toISOString().slice(0, 10) : r.due_date}T12:00:00.000Z` : null,
    fromMsg: !!r.origin_message_id,
  }));

  const joined = new Set((await pool.query('SELECT agent_key FROM agent_waitlist WHERE user_id = $1', [userId])).rows.map((r) => r.agent_key));
  const wait = (await pool.query('SELECT count(DISTINCT COALESCE(org_id::text, user_id::text))::int AS n FROM agent_waitlist')).rows[0]?.n ?? 0;
  const used = [...new Set(roles.map((r) => r.role as string))];
  return {
    companies, people, roles: [...used, ...DEFAULT_ROLES.filter((r) => !used.includes(r))],
    tasks, agents: GROUP_AGENTS.map((a) => ({ ...a, joined: joined.has(a.id) })), waitlist: wait,
  };
}

/** PUT /whatsapp/chats/:acc/:jid/people · rol en el grupo y/o empresa de un participante (para quien mira). */
export async function setGroupPerson(userId: string, accountId: string, jid: string, input: { phone: string; role?: string | null; companyId?: string | null; companyName?: string | null }) {
  const chat = await ownChat(userId, accountId, jid);
  if (!chat.is_group) throw badRequest('Ese chat no es un grupo');
  const phone = input.phone.replace(/\D/g, '');
  if (!/^\d{6,16}$/.test(phone)) throw badRequest('Número inválido');
  return tx(async (c) => {
    if (input.role !== undefined) {
      const role = input.role?.trim().slice(0, 40) || null;
      if (role) await c.query(
        `INSERT INTO wa_group_roles (account_id, chat_jid, phone, role, set_by) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (account_id, chat_jid, phone) DO UPDATE SET role = EXCLUDED.role, set_by = EXCLUDED.set_by, updated_at = now()`, [accountId, jid, phone, role, userId]);
      else await c.query('DELETE FROM wa_group_roles WHERE account_id = $1 AND chat_jid = $2 AND phone = $3', [accountId, jid, phone]);
    }
    if (input.companyId !== undefined || input.companyName !== undefined) {
      let orgId: string | null = null, name: string | null = null;
      if (input.companyId && !input.companyId.startsWith('name:')) {
        const ok = await c.query('SELECT 1 FROM organizations WHERE id = $1', [input.companyId]).catch(() => ({ rowCount: 0 }));
        if (!ok.rowCount) throw notFound('Empresa');
        orgId = input.companyId;
      } else if (input.companyName) name = input.companyName.trim().replace(/\s+/g, ' ');
      if (orgId || name) await c.query(
        `INSERT INTO wa_contact_orgs (user_id, phone, org_id, company_name) VALUES ($1,$2,$3,$4)
         ON CONFLICT (user_id, phone) DO UPDATE SET org_id = EXCLUDED.org_id, company_name = EXCLUDED.company_name, updated_at = now()`, [userId, phone, orgId, name]);
      else await c.query('DELETE FROM wa_contact_orgs WHERE user_id = $1 AND phone = $2', [userId, phone]);
    }
    await audit(c, userId, 'wa.group_person.updated', { type: 'wa_chat', id: `${accountId}:${jid}` }, { role: input.role !== undefined, company: input.companyId !== undefined || input.companyName !== undefined });
    return { ok: true };
  });
}

/** POST /agents/waitlist · apuntarse (o salirse) de la lista de espera de un agente de grupo. */
export async function agentWaitlist(userId: string, agent: string, join: boolean) {
  if (!AGENT_IDS.has(agent)) throw notFound('Agente');
  if (join) await pool.query(
    `INSERT INTO agent_waitlist (user_id, agent_key, org_id) SELECT $1, $2, primary_org_id FROM users WHERE id = $1 ON CONFLICT DO NOTHING`, [userId, agent]);
  else await pool.query('DELETE FROM agent_waitlist WHERE user_id = $1 AND agent_key = $2', [userId, agent]);
  const n = (await pool.query('SELECT count(DISTINCT COALESCE(org_id::text, user_id::text))::int AS n FROM agent_waitlist')).rows[0]?.n ?? 0;
  return { joined: join, waitlist: n };
}

/**
 * Relaciones (espacios con otra empresa) donde participo con mi empresa, con sus grupos compartidos: de aquí cuelga
 * el grupo al que se invita un grupo de WhatsApp (Grupos → Relaciones → <Empresa> → grupo). La empresa es la otra
 * organización del espacio o, si aún no entra nadie de ella, el nombre con que se creó la relación.
 */
async function myRelationships(userId: string, onlyWs?: string) {
  const { rows } = await pool.query(
    `SELECT w.id, w.name, w.counterpart_name,
            (SELECT o.name FROM workspace_organizations wo JOIN organizations o ON o.id = wo.org_id
              WHERE wo.workspace_id = w.id AND NOT EXISTS (SELECT 1 FROM organization_memberships om WHERE om.org_id = wo.org_id AND om.user_id = $1)
              ORDER BY o.name LIMIT 1) AS other_org,
            COALESCE((SELECT json_agg(json_build_object('conversationId', c.id, 'name', c.name) ORDER BY c.last_message_at DESC NULLS LAST)
               FROM conversations c JOIN conversation_memberships cm ON cm.conversation_id = c.id AND cm.user_id = $1 AND cm.removed_at IS NULL
              WHERE c.workspace_id = w.id AND c.kind = 'group' AND c.archived_at IS NULL AND c.derive_kind IS NULL), '[]'::json) AS groups
       FROM workspaces w JOIN workspace_memberships wm ON wm.workspace_id = w.id AND wm.user_id = $1 AND wm.role <> 'guest'
            AND wm.revoked_at IS NULL AND (wm.expires_at IS NULL OR wm.expires_at > now())
      WHERE NOT w.is_org_home AND w.archived_at IS NULL AND ($2::uuid IS NULL OR w.id = $2)
      ORDER BY w.created_at DESC LIMIT 200`, [userId, onlyWs ?? null]);
  return rows
    .map((r) => ({ workspaceId: r.id as string, company: (r.other_org ?? r.counterpart_name ?? null) as string | null, groups: r.groups as { conversationId: string; name: string | null }[] }))
    .filter((r): r is typeof r & { company: string } => !!r.company);
}
const fold = (s: string) => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().toLowerCase();
const sameName = (a: string, b: string) => fold(a) === fold(b);
/** «🔐 Certificación ISO 27001» y «🔐 Certificación ISO 27001 – Xertify» son el mismo grupo. */
const looseMatch = (a: string, b: string) => { const x = fold(a), y = fold(b); return x.length >= 4 && y.length >= 4 && (x === y || x.startsWith(`${y} `) || y.startsWith(`${x} `)); };

/** El grupo de chaggu al que ya se invitó este grupo de WhatsApp (o el vinculado), si sigue siendo un grupo compartido donde estoy. */
async function currentInviteGroup(userId: string, chat: { invite_conversation_id?: string | null; linked_conversation_id?: string | null }) {
  for (const id of [chat.invite_conversation_id, chat.linked_conversation_id]) {
    if (!id) continue;
    const r = await pool.query(
      `SELECT c.id, c.name, c.workspace_id FROM conversations c JOIN workspaces w ON w.id = c.workspace_id AND NOT w.is_org_home AND w.archived_at IS NULL
         JOIN conversation_memberships m ON m.conversation_id = c.id AND m.user_id = $2 AND m.removed_at IS NULL
        WHERE c.id = $1 AND c.kind = 'group' AND c.archived_at IS NULL`, [id, userId]);
    if (r.rows[0]) return { conversationId: r.rows[0].id as string, name: r.rows[0].name as string | null, workspaceId: r.rows[0].workspace_id as string };
  }
  return null;
}

/**
 * CH102e «Invitar este grupo a chaggu»: un enlace para todas las personas del grupo de WhatsApp (14 días, varias
 * personas). Quien entra con el correo de su empresa queda en su empresa (ver placeNewUser).
 * El grupo cuelga de la relación con la otra empresa (Grupos → Relaciones → <Empresa>): un grupo que ya existe
 * (conversationId), uno nuevo en una relación (workspaceId) o, lo normal, la empresa que el panel detecta en el grupo
 * (companyName): se usa su relación (y su grupo del mismo nombre, si ya existe) o se crea. La elección se recuerda en wa_chats.invite_conversation_id; NO vincula el chat (vincular copia
 * cada mensaje de WhatsApp al grupo de chaggu, y eso lo decide la persona aparte).
 */
export async function groupInviteLink(userId: string, accountId: string, jid: string, input: {
  lang?: 'es' | 'en'; conversationId?: string; workspaceId?: string; companyName?: string; groupName?: string;
} = {}) {
  const lang = input.lang ?? 'es';
  const chat = await ownChat(userId, accountId, jid);
  if (!chat.is_group) throw badRequest('Ese chat no es un grupo');
  const chatName = String(chat.name ?? '').trim().slice(0, 120);
  const groupName = (input.groupName?.trim() || chatName).length >= 2 ? (input.groupName?.trim() || chatName) : 'Grupo de WhatsApp';
  let target = await currentInviteGroup(userId, chat);
  let created = false;
  if (target && input.conversationId && input.conversationId !== target.conversationId) target = null; // se cambia de grupo
  if (!target && input.conversationId) {
    const rels = await myRelationships(userId);
    const rel = rels.find((r) => r.groups.some((g) => g.conversationId === input.conversationId));
    if (!rel) throw notFound('Grupo');
    const g = rel.groups.find((x) => x.conversationId === input.conversationId)!;
    target = { conversationId: g.conversationId, name: g.name, workspaceId: rel.workspaceId };
  }
  if (!target) {
    let workspaceId: string | null = null;
    if (input.workspaceId) {
      if (!(await myRelationships(userId, input.workspaceId)).length) throw notFound('Relación');
      workspaceId = input.workspaceId;
    } else {
      const company = (input.companyName?.trim() || '').slice(0, 120);
      const rels = await myRelationships(userId);
      let rel = company.length >= 2 ? rels.find((r) => sameName(r.company, company)) : undefined;
      // Si en esa relación ya hay un grupo con el nombre del grupo de WhatsApp (o al revés), es ese. Sin empresa
      // detectada (nadie de la otra empresa está aún en chaggu), se busca ese grupo en todas mis relaciones.
      let same = rel?.groups.find((g) => g.name && looseMatch(g.name, groupName));
      if (!rel) for (const r of rels) { const g = r.groups.find((x) => x.name && looseMatch(x.name, groupName)); if (g) { rel = r; same = g; break; } }
      if (rel && same) target = { conversationId: same.conversationId, name: same.name, workspaceId: rel.workspaceId };
      else workspaceId = rel?.workspaceId ?? null;
      if (!workspaceId && !target) {
        // Relación nueva con esa empresa (o, sin empresa, con el nombre del grupo como antes).
        const g = await createGroup(userId, CreateGroupInput.parse({ name: groupName, target: { kind: 'company', companyName: company.length >= 2 ? company : groupName }, lang }));
        target = { conversationId: g.conversationId, name: groupName, workspaceId: g.workspaceId };
        created = true;
      }
    }
    if (!target) {
      const g = await createGroup(userId, CreateGroupInput.parse({ name: groupName, target: { kind: 'workspace', workspaceId: workspaceId! }, lang }));
      target = { conversationId: g.conversationId, name: groupName, workspaceId: g.workspaceId };
      created = true;
    }
  }
  await pool.query('UPDATE wa_chats SET invite_conversation_id = $3 WHERE account_id = $1 AND jid = $2', [accountId, jid, target.conversationId]);
  const link = await createInvitation(userId, target.workspaceId, { role: 'member', conversationIds: [target.conversationId], expiresInDays: 14, history: 'all', lang, multiUse: true });
  await tx((c) => audit(c, userId, 'wa.group_invite_link', { type: 'conversation', id: target!.conversationId }, { created }));
  const company = (await myRelationships(userId, target.workspaceId))[0]?.company ?? null;
  return { url: link.url, code: link.code, conversationId: target.conversationId, workspaceId: target.workspaceId, groupName: target.name, company, created, expiresAt: link.expiresAt.toISOString() };
}

/**
 * CH102g Pestañas «Enlaces», «Archivos» y «Calendario» del grupo de WhatsApp (para quien mira, de su cuenta):
 * los enlaces que se compartieron en el chat, sus archivos y fotos ya descargados, y el grupo de chaggu del que
 * cuelga (el de la invitación o el vinculado) para su calendario —solo las reuniones de ese grupo—.
 */
const URL_RE = /\bhttps?:\/\/[^\s<>"'`]+/gi;
export async function groupLibrary(userId: string, accountId: string, jid: string) {
  const chat = await ownChat(userId, accountId, jid);
  const { rows } = await pool.query(
    `SELECT account_id, chat_jid, id, from_me, author_name, author_jid, kind, body, sent_at, media_state, media_info FROM wa_messages
      WHERE account_id = $1 AND chat_jid = $2 AND wa_chat_visible(account_id, chat_jid)
        AND (body ~* 'https?://' OR (media_state = 'ready' AND kind IN ('image', 'video', 'document')))
      ORDER BY sent_at DESC LIMIT 1500`, [accountId, jid]);
  const me = (await pool.query('SELECT push_name FROM wa_accounts WHERE id = $1', [accountId])).rows[0]?.push_name ?? null;
  const who = (r: any) => (r.from_me ? (me ?? 'Tú') : (r.author_name ?? phoneLabel(String(r.author_jid ?? '').split('@')[0] ?? null) ?? null));
  const seen = new Set<string>();
  const links: { url: string; host: string; author: string | null; at: string; messageId: string }[] = [];
  const files: { attachment: NonNullable<ReturnType<typeof waMediaDTO>>['attachment']; image: boolean; author: string | null; at: string }[] = [];
  for (const r of rows) {
    for (const raw of String(r.body ?? '').match(URL_RE) ?? []) {
      const url = raw.replace(/[).,;:!?\]]+$/, '');
      let host: string;
      try { host = new URL(url).hostname.replace(/^www\./, ''); } catch { continue; }
      if (seen.has(url) || links.length >= 300) continue;
      seen.add(url);
      links.push({ url, host, author: who(r), at: iso(r.sent_at)!, messageId: r.id });
    }
    const a = r.media_state === 'ready' ? waMediaDTO(r)?.attachment : undefined;
    if (a && files.length < 300) files.push({ attachment: a, image: a.contentType.startsWith('image/'), author: who(r), at: iso(r.sent_at)! });
  }
  const g = await currentInviteGroup(userId, chat);
  return { links, files, group: g ? { conversationId: g.conversationId, name: g.name } : null };
}
