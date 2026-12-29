/**
 * Lo último que dijo cada persona en los chats de chaggu que comparto con ella, y lo que espera respuesta mía en nuestro directo (CH140):
 * lo usan la ficha y la vista con toda la gente de una relación.
 * Solo chats donde sigo y desde que entré; nada borrado, de una sola vista ni con alias (eso sale a nombre de otra cuenta, no de alguien).
 */
import type { z } from 'zod';
import { pendingIn, type AroundInput, type OwedDoneInput, type PersonSaidDTO, type SaidDTO } from '@tiecoms/contracts';
import { conversationAccess } from '../access.ts';
import { pool } from '../db.ts';
import { summarize } from './attachments.ts';
import { knownAmong } from './contact-book.ts';
import { unwrapId } from './mailbox.ts';
import { doneIn, owedRef, saveDone } from './owed.ts';
import { ownTeamsChat } from './teams-people.ts';
import { ownChat } from './whatsapp.ts';

/** Hasta dónde se mira hacia atrás en cada chat: más atrás ya no dice cómo va la relación. */
const BACK = 1000, TAIL = 8;
/** Mis chats con esa gente: los pedidos y el directo con cada quien. `$1` yo, `$2` la gente, `$3` los chats. */
const HERE = `here AS (
  SELECT c.id, c.kind, c.last_message_seq, cm.history_from_seq, o.user_id AS other
    FROM conversation_memberships cm JOIN conversations c ON c.id = cm.conversation_id AND c.archived_at IS NULL
    LEFT JOIN workspace_memberships wm ON wm.workspace_id = c.workspace_id AND wm.user_id = cm.user_id AND wm.revoked_at IS NULL AND (wm.expires_at IS NULL OR wm.expires_at > now())
    LEFT JOIN conversation_memberships o ON c.kind = 'direct' AND o.conversation_id = c.id AND o.user_id <> $1 AND o.removed_at IS NULL
   WHERE cm.user_id = $1 AND cm.removed_at IS NULL AND (c.workspace_id IS NULL OR wm.user_id IS NOT NULL)
     AND (c.id = ANY($3::uuid[]) OR o.user_id = ANY($2::uuid[])))`;

export async function said(userId: string, input: z.infer<typeof AroundInput>): Promise<{ people: PersonSaidDTO[] }> {
  const folks = await knownAmong(userId, input.people), ids = [...folks.keys()];
  if (!ids.length) return { people: [] };
  const args = [userId, ids, input.chats];
  const [last, direct, me] = await Promise.all([
    pool.query(
      `WITH ${HERE} SELECT DISTINCT ON (m.author_id) m.author_id, m.conversation_id, m.id, m.seq, m.body, m.attachments, m.created_at
         FROM here JOIN LATERAL (SELECT x.author_id, x.conversation_id, x.id, x.seq, left(COALESCE(x.display_body, x.body), 300) AS body, x.attachments, x.created_at FROM messages x
           WHERE x.conversation_id = here.id AND x.seq > GREATEST(here.history_from_seq, here.last_message_seq - ${BACK}) AND x.author_id = ANY($2::uuid[]) AND x.kind = 'text' AND x.deleted_at IS NULL AND NOT x.view_once) m ON true
        ORDER BY m.author_id, m.created_at DESC`, args),
    pool.query(
      `WITH ${HERE} SELECT here.other, here.id AS conversation_id, t.tail FROM here JOIN LATERAL (SELECT jsonb_agg(jsonb_build_object('id', x.id, 'seq', x.seq, 'mine', x.author_id = $1, 'text', x.body, 'attachments', x.attachments, 'voice', x.voice, 'at', x.created_at, 'seen', x.reacted) ORDER BY x.seq DESC) AS tail FROM (
           SELECT x.id, x.author_id, x.seq, x.created_at, left(x.body, 300) AS body, x.attachments, COALESCE(x.attachments, '[]'::jsonb) @? '$[*].contentType ? (@ starts with "audio/")' AS voice, EXISTS (SELECT 1 FROM message_reactions r WHERE r.message_id = x.id AND r.user_id = $1) AS reacted FROM messages x
            WHERE x.conversation_id = here.id AND x.seq > here.history_from_seq AND x.kind = 'text' AND x.deleted_at IS NULL ORDER BY x.seq DESC LIMIT ${TAIL}) x) t ON true
        WHERE here.kind = 'direct' AND here.other = ANY($2::uuid[])`, args),
    pool.query('SELECT name FROM users WHERE id = $1', [userId])]);
  const by = new Map(last.rows.map((r) => [r.author_id as string, r])), chat = new Map(direct.rows.map((r) => [r.other as string, r as { conversation_id: string; tail: Tail[] | null }]));
  const done = await doneIn(userId, 'chaggu', direct.rows.map((r) => r.conversation_id));
  const dto = (author: string, conversationId: string, m: { id: string; seq: unknown; body: string; attachments: unknown; at: string | Date }): SaidDTO =>
    ({ conversationId, messageId: m.id, seq: Number(m.seq), authorId: author, body: m.body, attachments: summarize(m.attachments as Parameters<typeof summarize>[0]), createdAt: new Date(m.at).toISOString() });
  return { people: [...folks.values()].flatMap((p): PersonSaidDTO[] => {
    const m = by.get(p.id), c = chat.get(p.id), due = c && pendingIn(c.tail ?? [], [me.rows[0]?.name, p.name], done.get(c.conversation_id));
    if (!m && !due) return [];
    return [{ personId: p.id, said: m ? dto(p.id, m.conversation_id, { ...m, at: m.created_at }) : null, owed: due ? dto(p.id, c.conversation_id, { ...due, body: due.text }) : null }];
  }) };
}
interface Tail { id: string; seq: number; mine: boolean; text: string; attachments: unknown; voice: boolean; at: string; /** Ya le reaccioné. */ seen: boolean }

/** «Ya está», venga de donde venga. Solo en lo que yo puedo ver. */
export async function done(userId: string, { of, at, undo }: z.infer<typeof OwedDoneInput>) {
  let ref: string;
  if (of.channel === 'chaggu') { await conversationAccess(pool, userId, of.conversationId, 'read'); ref = of.conversationId; }
  else if (of.channel === 'whatsapp') { await ownChat(userId, of.accountId, of.jid); ref = owedRef(of.accountId, of.jid); }
  else if (of.channel === 'teams') { await ownTeamsChat(userId, of.chatId); ref = of.chatId; }
  else { const { account, raw } = await unwrapId(userId, of.provider, of.threadId); ref = owedRef(account.id, raw); }
  await saveDone(userId, of.channel, ref, at, undo);
  return { ok: true as const };
}
