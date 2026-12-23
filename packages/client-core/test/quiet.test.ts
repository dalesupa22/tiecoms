import { describe, expect, it, vi } from 'vitest';
import { TieComsClient } from '../src/client.ts';
import { isQuietNotice, isQuietPreview } from '../src/quiet.ts';

const base = { id: 'chat', lastMessageSeq: 12, lastEventSeq: 15, lastReadSeq: 7, historyFromSeq: 0, readRevision: 3, unread: 5, unreadMentions: 0, lastMessagePreview: 'Hola', lastHumanPreview: { seq: 12 } };
function fixture(patch: object = {}) {
  const c: any = new TieComsClient({ storage: {} } as any);
  const boot = (more: object = {}) => ({ me: { id: 'me', dndUntil: null }, people: [], conversations: [{ ...base, ...patch, ...more }] });
  c.state = { ...c.state, status: 'ready', data: boot() };
  c.schedulePersist = vi.fn(); c.scheduleBootstrap = vi.fn();
  return { c, boot, chat: () => c.state.data.conversations[0] };
}
const task = '{"k":"issue.created","title":"Enviar la lista","issueId":"i"}';
const live = (seq: number, body: string, kind = 'text') => ({ id: `m${seq}`, conversationId: 'chat', seq, authorId: 'other', kind, body, createdAt: '2026-12-22T20:00:00Z', attachments: [] });

describe('notices the chat does not show', () => {
  it('knows them by their key, and never mistakes a person for one', () => {
    expect([task, '{"k":"issue.overdue"}', '{"k":"derived.from","childId":"x"}'].every((body) => isQuietNotice({ kind: 'system', body }))).toBe(true);
    expect(isQuietNotice({ kind: 'text', body: task })).toBe(false);
    expect(['{"k":"event.created"}', '{"k":"member.joined"}', 'issue.created', ''].some((body) => isQuietNotice({ kind: 'system', body }))).toBe(false);
    // La lista trae el cuerpo recortado: ya no es un JSON completo.
    expect(isQuietPreview(task.slice(0, 30))).toBe(true); expect(isQuietPreview('Hola')).toBe(false); expect(isQuietPreview(null)).toBe(false);
  });

  it('do not add to the unread number: with the list, live, and after reading part of it', async () => {
    const { c, boot, chat } = fixture();
    c.request = vi.fn(async () => boot({ quietSeqs: [9, 11] }));
    await c.loadBootstrap();
    expect(chat().unread).toBe(3);
    // Otro aviso no suma; un mensaje de alguien, sí.
    c.bumpMeta(live(13, task, 'system')); expect(chat()).toMatchObject({ unread: 3, lastMessageSeq: 13 });
    c.bumpMeta(live(14, 'Buenas')); expect(chat().unread).toBe(4);
    c.patchConversationMeta('chat', { unread: c.unreadAfter('chat', 14, 9, 0) }); expect(chat().unread).toBe(3); // 10, 12 y 14
    // Volver a bajar la lista no los suma de nuevo, ni pierde el que llegó mientras se descargaba.
    c.request = vi.fn(async () => boot({ quietSeqs: [9, 11] }));
    await c.loadBootstrap();
    expect(chat()).toMatchObject({ unread: 4, lastMessageSeq: 14 });
  });

  it('what I already saw ahead of the mark is not taken off twice', () => {
    const { c } = fixture();
    c.learnQuiet([{ id: 'chat', lastMessageSeq: 12, quietSeqs: [9, 11] }]);
    c.seenAhead('chat').add(9).add(10);
    expect(c.unreadAfter('chat', 12, 7, 0)).toBe(2); // 8 y 12
  });

  it('a chat with nothing but notices is not unread; an older server that does not say so changes nothing', async () => {
    const { c, boot, chat } = fixture();
    c.request = vi.fn(async () => boot({ quietSeqs: [8, 9, 10, 11, 12] }));
    await c.loadBootstrap(); expect(chat().unread).toBe(0);
    c.request = vi.fn(async () => boot());
    await c.loadBootstrap(); expect(chat().unread).toBe(5);
  });

  it('marking a chat as unread from the list goes to the last message of a person, not to a notice nobody would see', async () => {
    const { c, chat } = fixture({ lastReadSeq: 12, unread: 0, lastMessagePreview: task.slice(0, 140), lastHumanPreview: { seq: 10 } });
    c.request = vi.fn(async (_: string, { json }: any) => ({ lastReadSeq: json.seq - 1, readRevision: 4 }));
    await c.markUnread('chat', 12);
    expect(c.request.mock.calls[0][1].json).toEqual({ seq: 10 });
    expect(chat().lastReadSeq).toBe(9); expect(chat().unread).toBeGreaterThan(0);
    // Con un mensaje normal de último, o escogiendo uno del chat, queda el que se pidió.
    const b = fixture({ lastReadSeq: 12, unread: 0 });
    b.c.request = vi.fn(async (_: string, { json }: any) => ({ lastReadSeq: json.seq - 1, readRevision: 4 }));
    await b.c.markUnread('chat', 12); expect(b.c.request.mock.calls[0][1].json).toEqual({ seq: 12 }); expect(b.chat().unread).toBe(1);
  });
});
