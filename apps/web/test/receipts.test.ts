import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { BootstrapDTO, ConversationDTO, MessageDTO, ReceiptView } from '@tiecoms/contracts';
import { canRespond, matchesReceipt, receiptId, receiptRecipient } from '../src/receipts.ts';

const data = { receiptsEnabled: true, me: { id: 'a', kind: 'human' }, people: [{ id: 'b', kind: 'human' }] } as BootstrapDTO;
const dm = { id: 'dm', kind: 'direct', canPost: true, memberIds: ['a','b'] } as ConversationDTO;
const message = { id: 'm', conversationId: 'dm', kind: 'text', authorId: 'a', body: '  Un mensaje.\n', seq: 1 } as MessageDTO;
const id = '051d57c4-ce5a-484b-8ef5-7c4e2c19cbb7';
const receipt = {
  id, conversationId: 'dm', sender: { id: 'a' }, recipient: { id: 'b' },
  text: message.body, sha256: createHash('sha256').update(message.body).digest('hex'), decision: null,
} as ReceiptView;

describe('Solicitar constancia', () => {
  it('solo admite un mensaje propio en un chat directo entre dos personas activas', () => {
    expect(receiptRecipient(data, dm, message)?.id).toBe('b');
    expect(receiptRecipient({ ...data, receiptsEnabled: false }, dm, message)).toBeNull();
    expect(receiptRecipient({ ...data, receiptsEnabled: undefined }, dm, message)).toBeNull();
    for (const patch of [
      { canPost: false }, { kind: 'multi' }, { kind: 'group' }, { parentId: 'other' }, { deriveKind: 'side' },
      { memberIds: ['a'] }, { memberIds: ['a','a'] }, { memberIds: ['b','c'] }, { memberIds: ['a','b','c'] },
    ] as Partial<ConversationDTO>[]) expect(receiptRecipient(data, { ...dm, ...patch }, message)).toBeNull();
    expect(receiptRecipient({ ...data, me: { ...data.me, kind: 'agent' } }, dm, message)).toBeNull();
    expect(receiptRecipient({ ...data, people: [{ ...data.people[0]!, kind: 'agent' }] }, dm, message)).toBeNull();
  });
  it('excluye adjuntos, reenvíos, mensajes protegidos, ajenos o pendientes y textos no válidos', () => {
    for (const patch of [
      { authorId: 'b' }, { conversationId: 'otro' }, { kind: 'system' }, { seq: 0 }, { seq: -1 },
      { deletedAt: 'ahora' }, { viewOnce: true }, { mergedFrom: 'parent' }, { forwarded: {} },
      { displayBody: '' }, { displayBody: message.body }, { attachments: [{}] },
      { body: ' ' }, { body: 'a'.repeat(8001) },
    ] as Partial<MessageDTO>[]) expect(receiptRecipient(data, dm, { ...message, ...patch })).toBeNull();
    expect(receiptRecipient(data, dm, { ...message, body: 'a'.repeat(8000), attachments: [] })?.id).toBe('b');
  });
  it('solo crea tarjetas para eventos del sistema con UUID', () => {
    const sys = { ...message, kind: 'system' as const };
    const event = { k: 'receipt.sent', id };
    expect(receiptId(sys, event)).toBe(id);
    expect(receiptId(sys, { ...event, k: 'receipt.decided' })).toBe(id);
    expect(receiptId(message, event)).toBeNull();
    expect(receiptId({ ...sys, deletedAt: 'ahora' }, event)).toBeNull();
    expect(receiptId({ ...sys, viewOnce: true }, event)).toBeNull();
    expect(receiptId(sys, { ...event, id: '../otro' })).toBeNull();
    expect(receiptId(sys, { ...event, k: 'otro' })).toBeNull();
  });
  it('reserva la decisión para el destinatario mientras está pendiente', () => {
    expect(canRespond(receipt, 'a')).toBe(false);
    expect(canRespond(receipt, 'c')).toBe(false);
    expect(canRespond(receipt, 'b')).toBe(true);
    expect(canRespond({ ...receipt, decision: 'accepted' }, 'b')).toBe(false);
    expect(canRespond({ ...receipt, decision: 'declined' }, 'b')).toBe(false);
  });
  it('comprueba el contexto, la cuenta y el texto exacto antes de mostrar la constancia', async () => {
    expect(await matchesReceipt(receipt, id, dm.id, 'a')).toBe(true);
    expect(await matchesReceipt(receipt, id, dm.id, 'b')).toBe(true);
    expect(await matchesReceipt(receipt, id, dm.id, 'c')).toBe(false);
    expect(await matchesReceipt(receipt, 'other', dm.id, 'b')).toBe(false);
    expect(await matchesReceipt(receipt, id, 'group', 'b')).toBe(false);
    expect(await matchesReceipt({ ...receipt, text: message.body.trim() }, id, dm.id, 'b')).toBe(false);
  });
});
