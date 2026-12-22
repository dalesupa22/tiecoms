import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TieComsClient } from '../src/client.ts';
import { ApiRequestError } from '../src/api.ts';

const chat = { id: 'chat', lastMessageSeq: 12, lastEventSeq: 15, lastReadSeq: 2, historyFromSeq: 0, readRevision: 3, unread: 10, unreadMentions: 1 };
function fixture() {
  const c: any = new TieComsClient({ storage: {} } as any);
  const boot = (patch = {}) => ({ me: { id: 'me', dndUntil: null }, conversations: [{ ...chat, ...patch }] });
  c.state = { ...c.state, status: 'ready', data: boot() };
  c.schedulePersist = vi.fn();
  const current = () => c.state.data.conversations[0];
  const event = (seq: number, readRevision: number, extra = {}) =>
    c.onAccountEvent({ type: 'read.updated', conversationId: 'chat', seq, readRevision, ...extra });
  return { c, current, event, boot };
}

describe('marking a group and its threads as read', () => {
  it('covers a thread that came out of another thread, each through the chat it hangs from', async () => {
    const { c } = fixture();
    const row = (id: string, parentId: string | null, patch = {}) => ({ ...chat, id, parentId, deriveKind: parentId ? 'same' : null, unreadMentions: 0, ...patch });
    c.state.data.conversations = [
      row('chat', null, { lastReadSeq: 12, unread: 0 }), row('hilo', 'chat'), row('nieto', 'hilo'),
      row('leido', 'chat', { lastReadSeq: 12, unread: 0 }), row('side', 'chat', { deriveKind: 'side' }), row('otro', null),
    ];
    expect(c.derivedOf('chat').map((x: any) => x.id)).toEqual(['hilo', 'leido', 'nieto']);
    c.request = vi.fn(async (_: string, { json }: any) => ({ marked: json.items.map((x: any) => ({ conversationId: x.conversationId, lastReadSeq: x.seq, readRevision: 9 })) }));
    await c.markTreeRead('chat');
    expect(c.request.mock.calls.map((v: any) => [v[0], v[1].json.items.map((x: any) => x.conversationId)])).toEqual([
      ['/conversations/chat/read-tree', ['hilo']], ['/conversations/hilo/read-tree', ['nieto']],
    ]);
    const unread = Object.fromEntries(c.state.data.conversations.map((x: any) => [x.id, x.unread]));
    expect(unread).toEqual({ chat: 0, hilo: 0, nieto: 0, leido: 0, side: 10, otro: 10 });
  });
});

describe('read receipts while scrolling', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('a late socket echo cannot freeze the next scroll, even when its HTTP ack arrived first', async () => {
    const { c, current, event } = fixture();
    c.request = vi.fn(async (_: string, { json }: any) => ({ lastReadSeq: json.seq, readRevision: json.seq }));
    c.markRead('chat', 6);
    await vi.advanceTimersByTimeAsync(410);
    c.markRead('chat', 11);
    event(6, 6, { unreadMentions: 1 });
    event(3, 4);
    c.markRead('chat', 12);
    await vi.advanceTimersByTimeAsync(500);
    expect(c.request.mock.calls.map((v: any) => v[1].json.seq)).toEqual([6, 12]);
    expect(current()).toMatchObject({ lastReadSeq: 12, unread: 0, unreadMentions: 0 });
  });

  it('keeps the highest visible row across partial HTTP confirmation, socket and bootstrap', async () => {
    const { c, current, boot, event } = fixture();
    let complete: (value: any) => void;
    c.request = vi.fn().mockImplementationOnce(() => new Promise(r => { complete = r; }))
      .mockResolvedValueOnce(boot()).mockResolvedValueOnce({ lastReadSeq: 12, readRevision: 5, unreadMentions: 0 });
    c.markRead('chat', 7);
    await vi.advanceTimersByTimeAsync(410);
    c.markRead('chat', 12);
    await c.loadBootstrap();
    expect(current()).toMatchObject({ lastReadSeq: 12, unread: 0, unreadMentions: 0 });
    event(7, 4, { unreadMentions: 1 });
    complete!({ lastReadSeq: 7, readRevision: 4, unreadMentions: 1 });
    await vi.advanceTimersByTimeAsync(10);
    expect(current()).toMatchObject({ lastReadSeq: 12, unread: 0, unreadMentions: 0 });
    await vi.advanceTimersByTimeAsync(500);
    expect(current().readRevision).toBe(5);
    expect(c.request).toHaveBeenCalledTimes(3);
  });

  it('sends progress during continuous scrolling and retries a temporary failure with the latest seq', async () => {
    const { c, current } = fixture();
    c.request = vi.fn().mockRejectedValueOnce(new TypeError('offline'))
      .mockImplementation(async (_: string, { json }: any) => ({ lastReadSeq: json.seq, readRevision: json.seq }));
    for (let seq = 3; seq <= 12; seq++) {
      c.markRead('chat', seq);
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(c.request.mock.calls[0]?.[1].json.seq).toBeLessThan(12);
    await vi.advanceTimersByTimeAsync(3000);
    expect(c.request.mock.calls.at(-1)[1].json.seq).toBe(12);
    expect(current()).toMatchObject({ lastReadSeq: 12, unread: 0, readRevision: 12 });
  });

  it('a real remote rewind cancels pending progress and holds until reopening', async () => {
    const { c, current, event } = fixture();
    c.request = vi.fn();
    c.markRead('chat', 11);
    event(1, 4);
    c.markRead('chat', 12);
    await vi.advanceTimersByTimeAsync(1000);
    expect(c.request).not.toHaveBeenCalled();
    expect(current()).toMatchObject({ lastReadSeq: 1, unread: 11 });
    c.releaseUnreadHold('chat');
    c.markRead('chat', 4);
    expect(current().unread).toBe(8);
  });

  it('does not write after loss of access, and never retries a permanent rejection', async () => {
    const { c, boot } = fixture();
    c.request = vi.fn().mockRejectedValueOnce(new ApiRequestError(403, 'forbidden', 'No access'))
      .mockResolvedValue({ ...boot(), conversations: [] });
    c.markRead('chat', 10);
    await vi.advanceTimersByTimeAsync(5000);
    expect(c.state.data.conversations).toHaveLength(0);
    expect(c.request.mock.calls.map((v: any) => v[0])).toEqual(['/conversations/chat/read', '/bootstrap']);
  });

  it('retains a new unread message arriving during a bootstrap and ignores its duplicate', async () => {
    const { c, current, boot } = fixture();
    const notice = vi.fn();
    c.opts.onNotice = notice;
    c.request = vi.fn().mockResolvedValue(boot());
    const inFlight = c.loadBootstrap();
    const changed = vi.fn();
    c.subscribe(changed);
    const message = { id: 'm13', seq: 13, conversationId: 'chat', authorId: 'other', kind: 'text', body: 'hola', createdAt: new Date().toISOString() };
    const event = { type: 'message.created', conversationId: 'chat', eventSeq: 16, message };
    c.onConversationEvent(event);
    c.onConversationEvent(event);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(notice).toHaveBeenCalledTimes(1);
    await inFlight;
    expect(current()).toMatchObject({ lastMessageSeq: 13, lastEventSeq: 16, lastReadSeq: 2, unread: 11 });
  });

  it('a pending timer cannot post to a chat removed at resync', async () => {
    const { c, boot } = fixture();
    c.request = vi.fn().mockResolvedValue({ ...boot(), conversations: [] });
    c.markRead('chat', 10);
    await c.loadBootstrap();
    await vi.advanceTimersByTimeAsync(1000);
    expect(c.request).toHaveBeenCalledTimes(1);
  });

  it('the same confirmation received twice causes one state change', () => {
    const { c, event } = fixture();
    const changed = vi.fn();
    c.subscribe(changed);
    event(6, 4, { unreadMentions: 0 });
    event(6, 4, { unreadMentions: 0 });
    expect(changed).toHaveBeenCalledTimes(1);
  });
});
