import { callsEnabled, missedCount, myActiveCall } from './calls.ts';
import { mailEnabled } from './mailbox.ts';
import { teamsEnabled } from './teams.ts';
import { channelsOf } from './channel-access.ts';
import { ANON_USER_ID, CONTRACT_VERSION, openAccess, type BootstrapDTO, type ConversationDTO, type OrganizationDTO, type PersonDTO, type WorkspaceDTO } from '@tiecoms/contracts';
import { closedBot } from '../access.ts';
import { pool } from '../db.ts';
import { orgMark } from '../security.ts';
import { loadUser } from './auth.ts';
import { orgVerification } from './domains.ts';
import { summarize } from './attachments.ts';
import { activeDnd, toSleep, effectiveAvailability, AVAILABILITY_SQL } from './prefs.ts';
import { inboxChats } from './whatsapp.ts';
import { listPins } from './mail-pins.ts';
import { isPlatformAdmin } from './announcements.ts';
import { pendingByConversation } from './asks.ts';
import { communitiesFor } from './communities.ts';
import { spaceNameFor } from './space-name.ts';

const ACTIVE_WM = `wm.revoked_at IS NULL AND (wm.expires_at IS NULL OR wm.expires_at > now())`;

/**
 * Snapshot autorizado de la cuenta: todo lo que el cliente necesita para
 * dibujar la barra lateral y reconciliar tras una desconexión larga.
 * Nada fuera del alcance de la persona sale de aquí (ni nombres de grupos).
 */
export async function bootstrap(userId: string): Promise<BootstrapDTO> {
  const me = await loadUser(pool, userId);
  const digest = await pool.query(`SELECT ${AVAILABILITY_SQL}, link_digest, sleep_on, sleep_start, sleep_end, sleep_tz, sleep_tz_auto, message_sound, ringtone, ai_consent_at,
    ARRAY(SELECT mo.name FROM organization_memberships m JOIN organizations mo ON mo.id = m.org_id WHERE m.user_id = u.id) AS my_companies FROM users u WHERE id = $1`, [userId]);
  me.linkDigest = !!digest.rows[0]?.link_digest;
  me.dndUntil = activeDnd(digest.rows[0]?.dnd_until);
  me.sleep = toSleep(digest.rows[0]);
  me.messageSound = digest.rows[0]?.message_sound ?? null;
  me.ringtone = digest.rows[0]?.ringtone ?? null;
  me.availability = effectiveAvailability(digest.rows[0]);
  me.aiConsent = !!digest.rows[0]?.ai_consent_at;
  if (await isPlatformAdmin(userId)) me.platformAdmin = true;

  const [ws, convs, people, prefs] = await Promise.all([
    pool.query(
      `SELECT w.id, w.name, w.department, w.glyph, w.owning_org_id, w.created_at, wm.role, w.is_org_home, w.counterpart_name, own.name AS owning_name,
              EXISTS (SELECT 1 FROM organization_memberships om WHERE om.org_id = w.owning_org_id AND om.user_id = wm.user_id) AS ours,
              (SELECT wp.pinned_at FROM workspace_prefs wp WHERE wp.workspace_id = w.id AND wp.user_id = wm.user_id) AS pinned_at,
              ARRAY(SELECT org_id FROM workspace_organizations wo WHERE wo.workspace_id = w.id AND wo.left_at IS NULL ORDER BY wo.joined_at) AS org_ids,
              CASE WHEN wm.role = 'guest' THEN '{}'::uuid[] ELSE ARRAY(SELECT o.user_id FROM workspace_memberships o WHERE o.workspace_id = w.id
                AND o.revoked_at IS NULL AND (o.expires_at IS NULL OR o.expires_at > now()) AND NOT ${closedBot('o.user_id')} ORDER BY o.joined_at) END AS member_ids
         FROM workspace_memberships wm JOIN workspaces w ON w.id = wm.workspace_id JOIN organizations own ON own.id = w.owning_org_id
        WHERE wm.user_id = $1 AND ${ACTIVE_WM} AND w.archived_at IS NULL
        ORDER BY w.created_at`,
      [userId],
    ),
    pool.query(
      `SELECT c.id, c.workspace_id, c.kind, c.level, c.name, c.internal_org_id, c.last_message_seq, c.last_event_seq, c.last_message_at,
              c.parent_conversation_id, c.parent_message_id, c.side_issue_id, (SELECT pm.seq FROM messages pm WHERE pm.id = c.parent_message_id) AS parent_message_seq, c.derive_kind, c.derive_reason, c.returned_at, c.avatar_file_id,
              (SELECT count(*) FROM issues i WHERE i.conversation_id = c.id AND i.visibility = 'all' AND i.status NOT IN ('done','cancelled'))::int AS open_issues,
              (SELECT count(*) FROM message_mentions mm JOIN messages mmm ON mmm.id = mm.message_id AND mmm.deleted_at IS NULL
                WHERE mm.user_id = m.user_id AND mm.conversation_id = c.id
                  AND mm.seq > GREATEST(COALESCE(rc.last_read_seq, 0), m.history_from_seq))::int AS unread_mentions,
              -- De lo que falta por leer, los avisos que la web no muestra en el chat (client-core/src/quiet.ts). Más atrás ya dice «99+».
              ARRAY(SELECT q.seq::int FROM messages q
                WHERE q.conversation_id = c.id AND q.seq > GREATEST(COALESCE(rc.last_read_seq, 0), m.history_from_seq, c.last_message_seq - 200)
                  AND q.kind = 'system' AND (q.body LIKE '{"k":"issue.%' OR q.body LIKE '{"k":"derived.from"%') ORDER BY q.seq) AS quiet_seqs,
              m.can_post, m.can_manage, m.history_from_seq, wm.role AS workspace_role, cp.pinned_at, cp.muted_until, cp.link_previews, cp.sound, cp.always_ask,
              (SELECT count(*) FROM message_links ml WHERE ml.conversation_id = c.id AND ml.seq > m.history_from_seq)::int AS link_count,
              COALESCE(rc.last_read_seq, 0) AS last_read_seq, COALESCE(rc.revision,0) AS read_revision,
              ARRAY(SELECT user_id FROM conversation_memberships x WHERE x.conversation_id = c.id AND x.removed_at IS NULL ORDER BY x.joined_at) AS member_ids,
              ARRAY(SELECT user_id FROM conversation_memberships x WHERE x.conversation_id = c.id AND x.removed_at IS NULL AND x.can_manage ORDER BY x.joined_at) AS admin_ids, c.created_by,
              -- En un hilo, el rol que cada quien escogió en el grupo (activeMemberTags en workspaces.ts).
              (SELECT jsonb_object_agg(x.user_id, COALESCE(x.tag, g.tag)) FROM conversation_memberships x
                 LEFT JOIN conversation_memberships g ON c.derive_kind IN ('same','internal') AND g.conversation_id = c.parent_conversation_id AND g.user_id = x.user_id AND g.removed_at IS NULL
                WHERE x.conversation_id = c.id AND x.removed_at IS NULL AND COALESCE(x.tag, g.tag) IS NOT NULL) AS member_tags,
              (SELECT CASE WHEN lm.deleted_at IS NOT NULL THEN '' WHEN lm.view_once THEN '①' ELSE left(COALESCE(lm.display_body,lm.body), 140) END FROM messages lm
                WHERE lm.conversation_id = c.id AND lm.seq = c.last_message_seq AND lm.seq > m.history_from_seq) AS preview,
              (SELECT lm.attachments FROM messages lm
                WHERE lm.conversation_id = c.id AND lm.seq = c.last_message_seq AND lm.seq > m.history_from_seq AND lm.deleted_at IS NULL) AS preview_attachments,
              -- Último mensaje de una persona (o agente) entre los últimos 20 visibles, aunque después haya avisos de sistema.
              (SELECT json_build_object('id', hm.id, 'seq', hm.seq, 'authorId', hm.author_id, 'body', left(COALESCE(hm.display_body,hm.body), 140), 'attachments', hm.attachments, 'createdAt', hm.created_at, 'viewOnce', hm.view_once, 'anon', hm.anon)
                 FROM messages hm WHERE hm.conversation_id = c.id AND hm.kind = 'text' AND hm.deleted_at IS NULL
                  AND hm.seq > GREATEST(m.history_from_seq, c.last_message_seq - 20)
                ORDER BY hm.seq DESC LIMIT 1) AS human
         FROM conversation_memberships m
         JOIN conversations c ON c.id = m.conversation_id AND c.archived_at IS NULL
         LEFT JOIN workspace_memberships wm ON wm.workspace_id = c.workspace_id AND wm.user_id = m.user_id
         LEFT JOIN read_cursors rc ON rc.conversation_id = c.id AND rc.user_id = m.user_id
         LEFT JOIN conversation_prefs cp ON cp.conversation_id = c.id AND cp.user_id = m.user_id
        WHERE m.user_id = $1 AND m.removed_at IS NULL
          AND (c.workspace_id IS NULL OR (wm.user_id IS NOT NULL AND ${ACTIVE_WM}))
        ORDER BY c.last_message_at DESC NULLS LAST`,
      [userId],
    ),
    // Directorio: quienes comparten un grupo conmigo y, si no soy tercero, todo el espacio.
    pool.query(
      `WITH visible AS (
         SELECT DISTINCT other.user_id FROM conversation_memberships mine
           JOIN conversation_memberships other ON other.conversation_id = mine.conversation_id AND other.removed_at IS NULL
           JOIN conversations visible_chat ON visible_chat.id = mine.conversation_id AND visible_chat.archived_at IS NULL
           LEFT JOIN workspace_memberships visible_space ON visible_space.workspace_id = visible_chat.workspace_id AND visible_space.user_id = mine.user_id
           LEFT JOIN workspaces visible_workspace ON visible_workspace.id = visible_chat.workspace_id AND visible_workspace.archived_at IS NULL
          WHERE mine.user_id = $1 AND mine.removed_at IS NULL
            AND (visible_chat.workspace_id IS NULL OR (visible_workspace.id IS NOT NULL AND visible_space.user_id IS NOT NULL
              AND visible_space.revoked_at IS NULL AND (visible_space.expires_at IS NULL OR visible_space.expires_at > now())))
         UNION
         SELECT DISTINCT o.user_id FROM workspace_memberships wm
           JOIN workspaces directory_space ON directory_space.id = wm.workspace_id AND directory_space.archived_at IS NULL
           JOIN workspace_memberships o ON o.workspace_id = wm.workspace_id AND o.revoked_at IS NULL AND (o.expires_at IS NULL OR o.expires_at > now())
          WHERE wm.user_id = $1 AND wm.role <> 'guest' AND ${ACTIVE_WM} AND NOT ${closedBot('o.user_id')}
         UNION
         -- Colegas de mis empresas.
         SELECT DISTINCT o.user_id FROM organization_memberships mine
           JOIN organization_memberships o ON o.org_id = mine.org_id
          WHERE mine.user_id = $1
         UNION SELECT $1::uuid
         -- gg, el asistente (docs/GG-CHAT.md).
         UNION SELECT '0a9a9a9a-0000-4000-8000-000000000066'::uuid
         -- La cuenta «Anónimo», si estoy en algún grupo donde se puede participar con un alias.
         UNION SELECT '${ANON_USER_ID}'::uuid WHERE EXISTS (SELECT 1 FROM anon_rooms r JOIN conversation_memberships cm ON cm.conversation_id = r.conversation_id AND cm.user_id = $1 AND cm.removed_at IS NULL)
       )
       SELECT ${AVAILABILITY_SQL}, u.id, u.name, u.kind, CASE WHEN po.solo THEN NULL ELSE u.primary_org_id END AS org_id, u.avatar_file_id, u.profile_phone, u.profile_company, u.profile_bio, om.title, om.area, u.disabled_at, om.suspended_at, gone.at AS left_at, u.sleep_on, u.sleep_start, u.sleep_end, u.sleep_tz,
              (SELECT bool_and(g.role = 'guest') FROM workspace_memberships g WHERE g.user_id = u.id AND g.revoked_at IS NULL) AS guest,
              (SELECT max(g.expires_at) FROM workspace_memberships g WHERE g.user_id = u.id AND g.role = 'guest' AND g.revoked_at IS NULL) AS guest_until
         FROM visible v JOIN users u ON u.id = v.user_id
         LEFT JOIN organization_memberships om ON om.user_id = u.id AND om.org_id = u.primary_org_id
         LEFT JOIN organizations po ON po.id = u.primary_org_id
         -- A quien marqué que ya no trabaja ahí (left.ts), mientras siga en esa empresa.
         LEFT JOIN people_left gone ON gone.user_id = $1 AND gone.key = 'p:' || u.id AND gone.state = 'gone' AND gone.org_id IS NOT DISTINCT FROM u.primary_org_id
        WHERE u.disabled_at IS NULL OR (om.suspended_at IS NOT NULL AND u.kind = 'human')
        ORDER BY u.name`,
      [userId],
    ),
    // Lo que archivé (preferencias personales): las apps no lo listan ni lo cuentan.
    pool.query(`SELECT COALESCE(array_agg(k.key), '{}') AS ids FROM user_personal_preferences pp, jsonb_each(COALESCE(pp.preferences->'conversations', '{}')) k
                 WHERE pp.user_id = $1 AND k.value->>'archived' = 'true'`, [userId]),
  ]);
  const archived = new Set<string>(prefs.rows[0]?.ids ?? []);
  const [asks, communities] = await Promise.all([pendingByConversation(userId), communitiesFor(userId)]);

  // Cada empresa ve el nombre de la otra: el espacio lleva el que escribió quien abrió la relación (space-name.ts).
  const workspaces: WorkspaceDTO[] = ws.rows.map((r) => ({
    id: r.id, name: communities.info.has(r.id) ? r.name : spaceNameFor(r, r.ours, digest.rows[0]?.my_companies ?? []), department: r.department, glyph: r.glyph, owningOrgId: r.owning_org_id,
    organizationIds: r.org_ids, memberIds: r.member_ids, myRole: r.role, createdAt: new Date(r.created_at).toISOString(),
    pinnedAt: r.pinned_at ? new Date(r.pinned_at).toISOString() : null,
    isOrgHome: r.is_org_home, counterpartName: r.ours ? r.counterpart_name : null, ...(communities.info.has(r.id) ? { community: communities.info.get(r.id)! } : {}),
  }));

  const conversations: ConversationDTO[] = convs.rows.map((r) => {
    const readFrom = Math.max(r.last_read_seq, r.history_from_seq);
    // La misma regla que CLOSED_GROUP (access.ts): en un grupo privado de una comunidad manda solo quien lo lleva por dentro.
    const how = communities.access.get(r.id) ?? communities.access.get(r.parent_conversation_id);
    const closed = communities.info.has(r.workspace_id) && !(how && openAccess(how));
    return {
      id: r.id, workspaceId: r.workspace_id, kind: r.kind, level: r.level, name: r.name, internalOrgId: r.internal_org_id,
      memberIds: r.member_ids, ...(r.kind !== 'direct' ? { adminIds: r.admin_ids, createdBy: r.created_by, memberTags: r.member_tags ?? {} } : {}), ...(archived.has(r.id) ? { archived: true } : {}), lastMessageSeq: r.last_message_seq, lastEventSeq: r.last_event_seq,
      lastMessageAt: r.last_message_at ? new Date(r.last_message_at).toISOString() : null,
      // Clientes viejos: un mensaje solo con adjuntos muestra un ícono en vez de quedar vacío.
      lastMessagePreview: r.preview === '' && r.preview_attachments?.length ? legacyAttachmentPreview(r.preview_attachments) : r.preview,
      lastReadSeq: r.last_read_seq, readRevision:Number(r.read_revision ?? 0),
      unread: Math.max(0, r.last_message_seq - readFrom),
      canPost: r.can_post, canManage: r.can_manage || (!closed && ['lead', 'admin'].includes(r.workspace_role)),
      historyFromSeq: r.history_from_seq,
      parentId: r.parent_conversation_id, parentMessageId: r.parent_message_id, sideIssueId: r.side_issue_id ?? null, parentMessageSeq: r.parent_message_seq ?? null, deriveKind: r.derive_kind,
      deriveReason: r.derive_reason, returnedAt: r.returned_at ? new Date(r.returned_at).toISOString() : null,
      openIssues: r.open_issues,
      pinnedAt: r.pinned_at ? new Date(r.pinned_at).toISOString() : null,
      mutedUntil: r.muted_until && new Date(r.muted_until) > new Date() ? new Date(r.muted_until).toISOString() : null,
      avatarUrl: r.avatar_file_id ? `/api/v1/avatars/${r.avatar_file_id}` : null,
      unreadMentions: r.unread_mentions ?? 0,
      ...(r.quiet_seqs?.length ? { quietSeqs: r.quiet_seqs } : {}),
      ...(r.link_previews ? { linkPreviews: r.link_previews } : {}),
      ...(r.sound ? { sound: r.sound } : {}),
      ...(r.always_ask ? { alwaysAsk: r.always_ask } : {}),
      ...(asks.has(r.id) ? { asks: asks.get(r.id)! } : {}),
      ...(communities.access.has(r.id) ? { communityAccess: communities.access.get(r.id)! } : {}), ...(communities.anon.has(r.id) ? { anonAllowed: true } : {}),
      linkCount: r.link_count ?? 0,
      lastHumanPreview: r.human ? {
        messageId: r.human.id, seq: Number(r.human.seq), authorId: r.human.authorId, body: r.human.body ?? '',
        attachments: summarize(r.human.attachments), createdAt: new Date(r.human.createdAt).toISOString(),
        ...(r.human.viewOnce ? { viewOnce: true } : {}), ...(r.human.anon ? { anon: r.human.anon } : {}),
      } : null,
    };
  });

  const everyone: PersonDTO[] = people.rows.map((r) => ({
    id: r.id, name: r.name, kind: r.kind, phone: r.profile_phone, company: r.profile_company, bio: r.profile_bio, orgId: r.guest ? null : r.org_id, title: r.title, area: r.area,
    availability: effectiveAvailability(r), guest: Boolean(r.guest), guestUntil: r.guest_until ? new Date(r.guest_until).toISOString() : null,
    avatarUrl: r.avatar_file_id ? `/api/v1/avatars/${r.avatar_file_id}` : null,
    sleep: r.kind === 'human' && r.sleep_on && r.sleep_start ? { start: String(r.sleep_start).slice(0, 5), end: String(r.sleep_end).slice(0, 5), tz: r.sleep_tz } : null,
    ...(r.disabled_at ? { left: { at: new Date(r.suspended_at).toISOString(), by: 'company' as const } } : r.left_at ? { left: { at: new Date(r.left_at).toISOString(), by: 'me' as const } } : {}),
  }));
  // A quien su empresa le cerró la cuenta va aparte: las apps lo muestran en lo que escribió, pero no lo ofrecen para nada nuevo.
  const personList = everyone.filter((p) => p.left?.by !== 'company'), former = everyone.filter((p) => p.left?.by === 'company').map((p): PersonDTO => ({ ...p, phone: null, bio: null, availability: undefined, sleep: null }));

  const orgIds = new Set<string>();
  workspaces.forEach((w) => w.organizationIds.forEach((o) => orgIds.add(o)));
  everyone.forEach((p) => p.orgId && orgIds.add(p.orgId));
  if (me.primaryOrgId) orgIds.add(me.primaryOrgId);
  if (me.primaryOrgId) orgIds.add(me.primaryOrgId);
  // Organizaciones y lo que no depende del resto, en paralelo (antes eran 6 consultas en serie al final). Va después
  // de las 3 grandes para no ocupar más conexiones del pool a la vez.
  const extras = Promise.all([
    myActiveCall(userId).catch(() => null), missedCount(userId).catch(() => 0),
    inboxChats(userId).catch(() => []), listPins(userId).catch(() => []), channelsOf(userId).catch(() => null),
  ]);
  const [orgs, verified, [activeCall, missedCalls, waInbox, mailPins, may]] = await Promise.all([
    pool.query(
      `SELECT o.id, o.name, o.mark, o.color_bg, o.color_fg, o.join_policy, o.reaction_actions, o.logo_file_id, om.role AS my_role,
              CASE WHEN o.solo THEN (SELECT x.user_id FROM organization_memberships x WHERE x.org_id = o.id ORDER BY (x.role = 'owner') DESC, x.joined_at LIMIT 1) END AS person_id FROM organizations o
         LEFT JOIN organization_memberships om ON om.org_id = o.id AND om.user_id = $2 WHERE o.id = ANY($1) ORDER BY o.name`,
      [[...orgIds], userId],
    ),
    orgVerification(pool, [...orgIds]),
    extras,
  ]);
  const organizations: OrganizationDTO[] = orgs.rows.map((r) => ({
    id: r.id, name: r.name, mark: orgMark(r.name), colorBg: r.color_bg, colorFg: r.color_fg, logoUrl: r.logo_file_id ? `/api/v1/avatars/${r.logo_file_id}` : null, ...(r.my_role ? { myRole: r.my_role } : {}),
    verification: verified.get(r.id)?.level ?? 'none', verifiedDomain: verified.get(r.id)?.domain ?? null, mailDomain: verified.get(r.id)?.mail ?? null, ...(r.person_id ? { personId: r.person_id } : {}),
    ...(['owner', 'admin'].includes(r.my_role) ? { joinPolicy: r.join_policy } : {}),
    ...(r.my_role ? { reactionActions: r.reaction_actions } : {}),
  }));

  return { contract: CONTRACT_VERSION, serverTime: new Date().toISOString(), me, organizations, workspaces, conversations, people: personList, ...(former.length ? { former } : {}), features: { calls: callsEnabled(), mail: mailEnabled(), mailbox: mailEnabled() && !!(may?.google || may?.microsoft), teams: teamsEnabled() && !!may?.teams }, assistantId: '0a9a9a9a-0000-4000-8000-000000000066', myActiveCall: activeCall, missedCalls, waInbox, mailPins };
}

function legacyAttachmentPreview(list: { contentType: string; name: string }[]) {
  const s = summarize(list as any)!;
  if (s.voices && s.voices === s.count) return '🎤';
  if (s.images === s.count) return s.count === 1 ? '📷' : `📷 ×${s.count}`;
  if (s.videos === s.count) return s.count === 1 ? '🎬' : `🎬 ×${s.count}`;
  return s.count === 1 ? `📎 ${s.firstName ?? ''}`.trim() : `📎 ×${s.count}`;
}
