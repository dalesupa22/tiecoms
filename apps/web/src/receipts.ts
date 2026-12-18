import type { BootstrapDTO, ConversationDTO, MessageDTO, ReceiptView } from '@tiecoms/contracts';

export function receiptRecipient(data: Pick<BootstrapDTO, 'me' | 'people' | 'receiptsEnabled'>, chat: ConversationDTO, source: MessageDTO) {
  if (data.receiptsEnabled !== true || source.authorId !== data.me.id || source.conversationId !== chat.id || source.kind !== 'text' || !(source.seq > 0)
    || source.viewOnce || source.deletedAt || source.forwarded || source.mergedFrom || source.displayBody != null
    || source.attachments?.length || !source.body.trim() || source.body.length > 8000) return null;
  if (!chat.canPost || chat.kind !== 'direct' || chat.parentId || chat.deriveKind || data.me.kind !== 'human'
    || chat.memberIds.length !== 2 || !chat.memberIds.includes(data.me.id)) return null;
  const other = chat.memberIds.find((id) => id !== data.me.id);
  return data.people.find((p) => p.id === other && p.kind === 'human') ?? null;
}

export function receiptId(message: Pick<MessageDTO, 'kind' | 'deletedAt' | 'viewOnce'>, event: { k?: unknown; id?: unknown } | null) {
  if (message.kind !== 'system' || message.deletedAt || message.viewOnce ||
    (event?.k !== 'receipt.sent' && event?.k !== 'receipt.decided')) return null;
  return typeof event.id === 'string' && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(event.id) ? event.id : null;
}

export const canRespond = (view: ReceiptView, me: string) =>
  view.decision === null && view.recipient.id === me && view.sender.id !== me;

export async function matchesReceipt(view: ReceiptView, id: string, conversationId: string, me: string) {
  if (view.id !== id || view.conversationId !== conversationId || ![view.sender.id, view.recipient.id].includes(me)) return false;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(view.text));
  return Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, '0')).join('') === view.sha256;
}
