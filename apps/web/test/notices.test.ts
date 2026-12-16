import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ClientNotice } from '@tiecoms/client-core';

const fx = vi.hoisted(() => ({
  platform: 'web',
  me: { id: 'yo', dndUntil: null as string | null },
  sound: vi.fn(), bubble: vi.fn(), dismiss: vi.fn(), navigate: vi.fn(), nudge: vi.fn(),
}));
vi.mock('../src/app-client.ts', () => ({
  get platform() { return fx.platform; },
  client: {
    getState: () => ({ data: { me: fx.me, conversations: [{ id: 'chat', kind: 'direct' }] } }),
    setAlerts: vi.fn(),
  },
}));
vi.mock('../src/sound.ts', () => ({ soundEnabled: () => true, playMessageSound: fx.sound }));
vi.mock('../src/bubbles.tsx', () => ({ showMessageBubble: fx.bubble }));
vi.mock('../src/screens/Call.tsx', () => ({ showIncomingCall: vi.fn(), dismissIncomingCall: fx.dismiss }));
vi.mock('../src/router.ts', () => ({ BASE: '', navigate: fx.navigate }));
vi.mock('../src/split.ts', () => ({ isOpenInPanes: () => false }));
vi.mock('../src/ui.tsx', () => ({ personById: () => ({ name: 'Ana' }), conversationTitle: () => 'Ana' }));
vi.mock('../src/i18n.ts', () => ({ t: (key: string) => key }));
vi.mock('../src/desktop.ts', () => ({ nudge: fx.nudge }));
vi.mock('../src/screens/Groups.tsx', () => ({}));
vi.mock('../src/menu.tsx', () => ({}));
vi.mock('../src/call.ts', () => ({}));

function message(seq: number, viewOnce = false): ClientNotice {
  return {
    kind: 'message', conversationId: 'chat', muted: false, mentioned: false,
    message: {
      id: 'm' + seq, conversationId: 'chat', seq, authorId: 'ana', kind: 'text', body: 'Texto ' + seq, viewOnce,
      clientMessageId: null, replyTo: null, mergedFrom: null, forwarded: null,
      createdAt: '2026-12-16T12:00:00Z', editedAt: null, deletedAt: null,
    },
  };
}

async function setup(platform: 'macos' | 'windows' | 'web') {
  vi.resetModules(); // Cada ventana tiene su propio historial de avisos.
  fx.platform = platform;
  const notify = vi.fn<(title: string, options: NotificationOptions) => void>();
  const close = vi.fn();
  // tauri-plugin-notification 2.5.0 permite new Notification(), pero no implementa close().
  class TauriNotification {
    static permission = 'granted';
    constructor(title: string, options: NotificationOptions) { notify(title, options); }
  }
  class BrowserNotification extends TauriNotification {
    close() { close(this); }
  }
  const api = platform === 'web' ? BrowserNotification : TauriNotification;
  const win = Object.assign(new EventTarget(), { Notification: api }, platform === 'web' ? {} : { __TAURI_INTERNALS__: {} });
  vi.stubGlobal('window', win);
  vi.stubGlobal('Notification', api);
  vi.stubGlobal('location', { pathname: '/c/otro' });
  vi.stubGlobal('document', { visibilityState: 'visible', hasFocus: () => false });
  const { handleNotice } = await import('../src/notices.ts');
  if (platform !== 'web') (await import('../src/webpush.ts')).setOsAlerts('granted');
  handleNotice({ kind: 'devices', desktop: platform !== 'web', webFocused: false });
  return { handleNotice, notify, close, win };
}

afterEach(() => {
  fx.me.dndUntil = null;
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('avisos de chaggu en segundo plano', () => {
  it.each(['macos', 'windows'] as const)('Tauri en %s avisa cada mensaje del mismo chat sin foco', async (platform) => {
    const { handleNotice, notify, win } = await setup(platform);
    for (const seq of [1, 2, 3]) handleNotice(message(seq));
    expect(fx.sound).toHaveBeenCalledTimes(3);
    expect(notify.mock.calls.map(([, options]) => options.tag)).toEqual(['chat:1', 'chat:2', 'chat:3']);
    expect(fx.bubble.mock.calls.map(([bubble]) => bubble.seq)).toEqual([1, 2, 3]);
    win.dispatchEvent(new Event('focus'));
    expect(fx.navigate).toHaveBeenCalledWith('/c/chat?m=3');
  });

  it('si avisa el escritorio, la web sin foco conserva la burbuja sin duplicar sonido ni aviso del sistema', async () => {
    const { handleNotice, notify } = await setup('web');
    handleNotice({ kind: 'devices', desktop: true, webFocused: false });
    handleNotice(message(1));
    handleNotice(message(2));
    expect(notify).not.toHaveBeenCalled();
    expect(fx.sound).not.toHaveBeenCalled();
    expect(fx.bubble).toHaveBeenCalledTimes(2);
  });

  it('el escritorio cede el aviso a la web mientras la pestaña tiene el foco', async () => {
    const { handleNotice, notify } = await setup('macos');
    handleNotice({ kind: 'devices', desktop: true, webFocused: true });
    handleNotice(message(1));
    expect(fx.sound).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
    handleNotice({ kind: 'devices', desktop: true, webFocused: false });
    handleNotice(message(2));
    expect(notify).toHaveBeenCalledOnce();
    expect(notify).toHaveBeenCalledWith('Ana', expect.objectContaining({ tag: 'chat:2' }));
  });

  it('la web cierra el aviso anterior y cambia la etiqueta al llegar otro del mismo chat', async () => {
    const { handleNotice, notify, close } = await setup('web');
    handleNotice(message(1));
    handleNotice(message(2));
    expect(close).toHaveBeenCalledOnce();
    expect(notify.mock.calls.map(([, options]) => options.tag)).toEqual(['chat:1', 'chat:2']);
  });

  it('un fallo al cerrar el aviso anterior no impide el nuevo aviso ni la burbuja', async () => {
    const { handleNotice, notify, close } = await setup('web');
    close.mockImplementationOnce(() => { throw new Error('No se pudo cerrar'); });
    handleNotice(message(1));
    handleNotice(message(2));
    expect(close).toHaveBeenCalledOnce();
    expect(notify).toHaveBeenCalledTimes(2);
    expect(fx.bubble).toHaveBeenCalledTimes(2);
  });

  it('si falla el constructor, queda la burbuja y el siguiente mensaje vuelve a intentar avisar', async () => {
    const { handleNotice, notify } = await setup('macos');
    notify.mockImplementationOnce(() => { throw new Error('No se pudo notificar'); });
    handleNotice(message(1));
    handleNotice(message(2));
    expect(fx.bubble.mock.calls.map(([bubble]) => bubble.seq)).toEqual([1, 2]);
    expect(notify).toHaveBeenCalledTimes(2);
    await vi.dynamicImportSettled();
    expect(fx.nudge).toHaveBeenCalledOnce();
  });

  it('Tauri procesa la llamada atendida en otro dispositivo aunque el aviso no tenga close()', async () => {
    const { handleNotice, notify } = await setup('macos');
    handleNotice({
      kind: 'callRinging', callerName: 'Ana', conversationTitle: null,
      call: {
        id: 'llamada', conversationId: 'chat', kind: 'video', startedBy: 'ana', startedAt: '2026-12-16T12:00:00Z',
        endedAt: null, activeUserIds: ['ana'], transcribing: false, hasTranscript: false,
      },
    });
    expect(notify).toHaveBeenCalledOnce();
    handleNotice({ kind: 'callHandled', callId: 'llamada', how: 'answered' });
    expect(fx.dismiss).toHaveBeenCalledWith('llamada');
  });

  it('respeta No molestar', async () => {
    const { handleNotice, notify } = await setup('macos');
    fx.me.dndUntil = '9999-12-31T00:00:00Z';
    handleNotice(message(1));
    expect(fx.sound).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
    expect(fx.bubble).not.toHaveBeenCalled();
  });

  it('el segundo mensaje de una sola vista muestra solo la etiqueta en ambos avisos', async () => {
    const { handleNotice, notify } = await setup('macos');
    handleNotice(message(1));
    handleNotice(message(2, true));
    expect(notify).toHaveBeenLastCalledWith('Ana', expect.objectContaining({ body: 'once.message' }));
    expect(fx.bubble).toHaveBeenLastCalledWith(expect.objectContaining({ body: 'once.message' }));
  });
});
