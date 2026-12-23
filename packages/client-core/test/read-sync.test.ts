import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TieComsClient } from '../src/client.ts';
import { ApiRequestError } from '../src/api.ts';
import { MemoryStorage } from '../src/storage.ts';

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

describe('what I write myself', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  const created = (seq: number, extra: object) => ({ type: 'message.created', conversationId: 'chat', eventSeq: seq + 3, message: { id: `m${seq}`, conversationId: 'chat', seq, kind: 'text', body: 'hola', createdAt: '2026-12-22T17:00:00Z', ...extra } });

  it('leaves the chat read, but not one I marked unread by hand', async () => {
    for (const marked of [false, true]) {
      const { c, current } = fixture();
      c.request = vi.fn(async () => ({ lastReadSeq: 11, readRevision: 4 }));
      if (marked) { await c.markUnread('chat', 12); expect(current()).toMatchObject({ lastReadSeq: 11, unread: 1 }); }
      c.state.pending = [{ clientMessageId: 'mine', conversationId: 'chat' }];
      c.onConversationEvent(created(13, { authorId: 'me', clientMessageId: 'mine' }));
      expect(current()).toMatchObject(marked ? { lastReadSeq: 11, unread: 2 } : { lastReadSeq: 13, unread: 0, unreadMentions: 0 });
      // Reading it is what takes the mark away.
      c.releaseUnreadHold('chat');
      c.markRead('chat', 13);
      expect(current().unread).toBe(0);
    }
  });

  const mine = { key: 'hoy' }, other = { key: 'otro' };
  const anonymous = (patch = {}) => {
    const f = fixture();
    f.c.state.data = f.boot({ lastReadSeq: 12, unread: 0, unreadMentions: 0, ...patch });
    f.c.state.anonMe = { chat: { alias: mine, mine: [], missing: 0, mutedUntil: null } };
    f.c.request = vi.fn(async (_: string, init: any) => ({ lastReadSeq: init.json.seq, readRevision: 9 }));
    return f;
  };
  it('under an alias it is not new to me, and the server hears of it later, not at that moment', async () => {
    const { c, current } = anonymous();
    c.onConversationEvent(created(13, { authorId: 'anon', anon: mine }));
    expect(current()).toMatchObject({ lastMessageSeq: 13, unread: 0 });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(c.request).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(50_000);
    expect(c.request.mock.calls.map((x: any) => [x[0], x[1].json])).toEqual([['/conversations/chat/read', { seq: 13 }]]);
    // Somebody else's alias does count.
    c.onConversationEvent(created(14, { authorId: 'anon', anon: other }));
    expect(current().unread).toBe(1);
  });
  it('under an alias it does not swallow what I had not read', async () => {
    const { c, current } = anonymous({ lastReadSeq: 9, unread: 3 });
    c.onConversationEvent(created(13, { authorId: 'anon', anon: mine }));
    expect(current()).toMatchObject({ lastReadSeq: 9, unread: 3 });
    await vi.advanceTimersByTimeAsync(70_000);
    expect(c.request).not.toHaveBeenCalled();
  });
  it('reading on, or leaving the app, does not wait for that minute', async () => {
    const { c } = anonymous();
    c.onConversationEvent(created(13, { authorId: 'anon', anon: mine }));
    c.onConversationEvent(created(14, { authorId: 'ana' }));
    c.markRead('chat', 14);
    await vi.advanceTimersByTimeAsync(500);
    expect(c.request.mock.calls.map((x: any) => x[1].json.seq)).toEqual([14]);
    c.onConversationEvent(created(15, { authorId: 'anon', anon: mine }));
    c.flushReads();
    expect(c.request.mock.calls.map((x: any) => x[1].json.seq)).toEqual([14, 15]);
  });
  it('written in another tab or device it does not alert me: which alias is mine is asked first, once a day', async () => {
    const { c, current } = anonymous(), heard: number[] = [];
    let today = mine;
    c.opts.onNotice = (n: any) => heard.push(n.message.seq);
    c.state.anonMe = {};
    c.request = vi.fn(async (path: string, init: any) => (path.endsWith('/me') ? { alias: today, mine: [], missing: 0, mutedUntil: null } : { lastReadSeq: init.json.seq, readRevision: 9 }));
    const asked = () => c.request.mock.calls.filter((x: any) => x[0] === '/anon/conversations/chat/me').length;
    c.onConversationEvent(created(13, { authorId: 'anon', anon: mine }));
    c.onConversationEvent(created(14, { authorId: 'anon', anon: other }));
    expect(heard).toEqual([]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(heard).toEqual([14]);
    expect(current().unread).toBe(1);
    c.onConversationEvent(created(15, { authorId: 'anon', anon: other }));
    await vi.advanceTimersByTimeAsync(0);
    expect(heard).toEqual([14, 15]);
    expect(asked()).toBe(1);
    // Another day, another alias.
    today = { key: 'manana' };
    vi.setSystemTime(Date.now() + 26 * 3_600_000);
    c.onConversationEvent(created(16, { authorId: 'anon', anon: today }));
    await vi.advanceTimersByTimeAsync(2000);
    expect(heard).toEqual([14, 15]);
    expect(asked()).toBe(2);
    // Without an answer it is better to alert than to keep quiet about somebody else's message.
    vi.setSystemTime(Date.now() + 26 * 3_600_000);
    c.request = vi.fn(async () => { throw new TypeError('offline'); });
    c.onConversationEvent(created(17, { authorId: 'anon', anon: other }));
    await vi.advanceTimersByTimeAsync(2000);
    expect(heard).toEqual([14, 15, 17]);
  });
  it('the answer of the server is enough to know it is mine', async () => {
    const { c, current } = anonymous();
    c.state.anonMe = {};
    c.request = vi.fn(async () => ({ message: created(13, { authorId: 'anon', anon: mine }).message }));
    await c.sendAnon('chat', 'hola', null, 'intento-1', 'tema-1');
    expect(c.request.mock.calls[0][1].json).toEqual({ clientMessageId: 'intento-1', body: 'hola', topicId: 'tema-1' });
    expect(current()).toMatchObject({ lastMessageSeq: 13, unread: 0 });
  });
});

describe('what I send and the server does not take', () => {
  const queue = () => {
    const { c } = fixture();
    c.opts.storage = new MemoryStorage();
    c.scheduleFlush = vi.fn();
    return c;
  };
  it('tells whoever sent it how it ended', async () => {
    const c = queue();
    const id = await c.send('chat', 'hola');
    const ended = c.sent(id);
    c.updatePending(id, { status: 'failed', error: 'Primero responde' });
    expect(await ended).toMatchObject({ body: 'hola', error: 'Primero responde' });
    const again = c.sent(await c.send('chat', 'otra'));
    c.state.pending = [c.state.pending[0]]; c.set({});
    expect(await again).toBeNull();
    expect(await c.send('chat', '  ')).toBeUndefined();
  });
  it('a new account never hears about the message of the one before', async () => {
    const c = queue();
    const ended = c.sent(await c.send('chat', 'hola'));
    c.sessionGeneration++; c.set({ pending: [] });
    await expect(ended).rejects.toMatchObject({ code: 'session_changed' });
  });
  it('trying again forgets that it was held back for an answer', async () => {
    const c = queue();
    await c.send('chat', 'una vez', null, null, { viewOnce: true });
    const id = c.state.pending[0].clientMessageId;
    c.updatePending(id, { status: 'failed', error: 'Primero responde', needsAnswer: true });
    c.retry(id);
    expect(c.state.pending[0]).toMatchObject({ status: 'pending', viewOnce: true });
    expect(c.state.pending[0].needsAnswer).toBeUndefined();
  });
});

describe('what the chat list says about the last message', () => {
  const text = (seq: number, body: string, extra = {}) => ({ id: `m${seq}`, conversationId: 'chat', seq, authorId: 'ana', kind: 'text', body, createdAt: `2026-12-22T17:00:${seq}Z`, editedAt: null, deletedAt: null, ...extra });
  const alias = { key: 'a1', name: 'Lobo lila', nameEn: 'Lilac Wolf', emoji: '🐺', color: '#7c4d9e' };
  const updated = (message: object, eventSeq: number) => ({ type: 'message.updated', conversationId: 'chat', eventSeq, message });
  const open = (c: any, messages: object[]) => { c.state.conversations = { chat: { loaded: true, messages, lastEventSeq: 15 } }; };

  it('a live message keeps the alias it was written with', () => {
    const { c, current } = fixture();
    c.onConversationEvent({ type: 'message.created', conversationId: 'chat', eventSeq: 16, message: text(13, 'hola', { authorId: 'nadie', anon: alias }) });
    expect(current().lastHumanPreview).toMatchObject({ messageId: 'm13', body: 'hola', anon: alias });
  });
  it('editing the last message changes it, open or not', () => {
    for (const loaded of [true, false]) {
      const { c, current, boot } = fixture();
      c.state.data = boot({ lastHumanPreview: { messageId: 'm12', seq: 12, authorId: 'ana', body: 'viejo' }, lastMessagePreview: 'viejo' });
      if (loaded) open(c, [text(12, 'viejo')]);
      c.onConversationEvent(updated(text(12, 'nuevo'), 16));
      expect(current()).toMatchObject({ lastMessagePreview: 'nuevo', lastHumanPreview: { body: 'nuevo' } });
    }
  });
  it('a deleted message leaves the list: the one before it takes its place', () => {
    const { c, current, boot } = fixture();
    c.state.data = boot({ lastHumanPreview: { messageId: 'm12', seq: 12, authorId: 'ana', body: 'no debía' }, lastMessagePreview: 'no debía' });
    open(c, [text(10, 'antes'), text(11, 'borrado', { deletedAt: '2026-12-22T17:00:00Z' }), text(12, 'no debía')]);
    c.onConversationEvent(updated(text(12, '', { deletedAt: '2026-12-22T17:01:00Z' }), 16));
    expect(current()).toMatchObject({ lastMessagePreview: '', lastHumanPreview: { messageId: 'm10', body: 'antes' } });
  });
  it('without the earlier ones at hand it shows nothing rather than the deleted text; older messages change nothing', () => {
    const { c, current, boot } = fixture();
    c.state.data = boot({ lastHumanPreview: { messageId: 'm12', seq: 12, authorId: 'ana', body: 'no debía' }, lastMessagePreview: 'no debía' });
    c.onConversationEvent(updated(text(9, 'otro texto'), 16));
    expect(current()).toMatchObject({ lastMessagePreview: 'no debía', lastHumanPreview: { messageId: 'm12' } });
    c.onConversationEvent(updated(text(12, '', { deletedAt: '2026-12-22T17:01:00Z' }), 17));
    expect(current()).toMatchObject({ lastMessagePreview: '', lastHumanPreview: null });
  });
});
