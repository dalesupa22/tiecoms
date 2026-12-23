import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PendingMessage } from '@tiecoms/client-core';

// La respuesta obligatoria donde el mensaje no ha salido: programado, o rechazado porque debo una (CH125).
const state = vi.hoisted(() => { vi.stubGlobal('document', { documentElement: {} }); return { data: { me: { id: 'ana' }, people: [], organizations: [], conversations: [], workspaces: [] }, scheduled: [] as unknown[] }; });
vi.mock('../src/app-client.ts', () => ({ client: { getState: () => state }, apiUrl: (p: string) => p, onOtherAccount: () => {}, useClient: (pick: (s: unknown) => unknown) => pick(state) }));
vi.mock('../src/router.ts', () => ({ navigate: vi.fn(), asset: (p: string) => p }));
vi.mock('../src/actions.tsx', () => ({ openDialog: vi.fn(), personMenu: vi.fn() }));
vi.mock('../src/minute-clock.ts', () => ({ useMinuteClock: () => 0 }));
vi.mock('../src/menu.tsx', () => ({ menuProps: () => ({}), openMenuAt: vi.fn(), toast: vi.fn() }));
// La fila de un mensaje trae medio chat: aquí solo importa lo que dice cuando no salió.
const parts = {
  'later.tsx': 'EventChatCard IssueChatCard MailSharedRow WaSharedRow openCompany openEvent openMailDrawer openPollVotes', 'mail-bits.tsx': 'CommentsNoticeLine WaIcon cardQuote',
  'screens/Attachments.tsx': 'AttachmentsView', 'screens/Ask.tsx': 'AskLine', 'screens/Call.tsx': 'openTranscript', 'screens/Chat17.tsx': 'Notice17Row ViewOnceBubble parseNotice', 'screens/ChatBar.tsx': 'ThreadChip',
  'screens/Assistant.tsx': 'GgActionsRow', 'screens/Lineage.tsx': 'MergedCard', 'screens/Links.tsx': 'LinkGroup MessageLinks isLinkOnly', 'screens/Mentions.tsx': 'MessageText mentionsMe', 'screens/Poll.tsx': 'PollCard',
  'screens/Reactions.tsx': 'ReactionBar isJumbo', 'screens/Side.tsx': 'SideChip', 'screens/Topics.tsx': 'TopicTag', 'screens/Welcome.tsx': 'CompanyWelcomeCard GroupWelcomeCard',
};
for (const [file, names] of Object.entries(parts)) vi.doMock(`../src/${file}`, () => Object.fromEntries(names.split(' ').map((n) => [n, () => null])));

const { ScheduledList } = await import('../src/screens/Scheduled.tsx');
const { MessageList, pendingMessage } = await import('../src/screens/Messages.tsx');
const { setLang, t } = await import('../src/i18n.ts');
await setLang('es');

describe('un mensaje programado', () => {
  const draw = (ask?: object) => {
    state.scheduled = [{ id: 's1', conversationId: 'c', body: '¿Quién va el jueves?', mentions: [], replyTo: null, sendAt: '2027-01-04T13:00:00Z', status: 'pending', messageId: null, error: null, createdAt: '2026-12-23T00:00:00Z', sentAt: null, ask }];
    return renderToStaticMarkup(<ScheduledList conversationId="c" />);
  };
  it('dice qué va a pedir cuando salga', () => {
    expect(draw({ kind: 'answer' })).toContain('Pide respuesta');
    expect(draw({ kind: 'receipt' })).toContain('Pide confirmar');
  });
  it('si no pide nada, no lo dice', () => expect(draw()).not.toMatch(/Pide/));
});

describe('no salió porque debo una respuesta', () => {
  const draw = (x: Partial<PendingMessage>) => {
    const p = { clientMessageId: 'p1', conversationId: 'c', body: 'La clave es 1234', replyTo: null, createdAt: '2026-12-23T00:00:00Z', attempts: 1, nextAttemptAt: 0, status: 'failed', error: 'Primero responde a Beto', ...x } as PendingMessage;
    const none = new Map(), setup = { conversationId: 'c', direct: true, canPost: true } as never;
    return renderToStaticMarkup(<MessageList rows={[{ kind: 'msg', key: 'p1', m: pendingMessage(p, 'ana'), cont: false, pending: p }]} d={state.data as never} setup={setup} api={{} as never} selected={new Set()} highlight={null} pinned={new Set()} saved={undefined}
      anchorId={null} editingId={null} byId={none} bySeq={none} topics={none} issues={none} kids={none} newLabel="" liveFrom={null} />);
  };
  it('lo que escribí puede salir como esa respuesta', () => {
    const html = draw({ needsAnswer: true });
    expect(html).toContain(t('ask.sendAsAnswer'));
    expect(html).not.toContain(t('chat.retry'));
  });
  it('lo de una sola vista no: se vuelve a enviar tal cual cuando ya no deba nada', () => {
    const html = draw({ needsAnswer: true, viewOnce: true });
    expect(html).toContain('Primero responde a Beto');
    expect(html).toContain(t('chat.retry'));
    expect(html).not.toContain(t('ask.sendAsAnswer'));
  });
  it('por otra razón se reintenta, como siempre', () => expect(draw({})).toContain(t('chat.retry')));
});
