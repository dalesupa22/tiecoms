import { readFileSync, readdirSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

// Nada sale con el nombre propio sin aviso mientras el chat está en anónimo (CH125).
vi.hoisted(() => { vi.stubGlobal('document', { documentElement: {} }); vi.stubGlobal('location', { origin: 'https://chat.ejemplo.test' }); vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} }); });
// useSyncExternalStore sin getServerSnapshot no pinta en el servidor: se lee directo.
vi.mock('react', async (importOriginal) => { const m: any = await importOriginal(); return { ...m, useSyncExternalStore: (_: unknown, get: () => unknown) => get() }; });
const sent = vi.hoisted(() => ({ getState: () => ({ data: { conversations: [{ id: 'oculto' }, { id: 'hilo', parentId: 'oculto' }, { id: 'hilo del hilo', parentId: 'hilo' }] } }), send: vi.fn(async () => 'id'), sent: vi.fn(async (): Promise<unknown> => null), shareMail: vi.fn(async () => ({})), shareWhatsApp: vi.fn(async () => ({})) }));
vi.mock('../src/app-client.ts', () => ({ client: sent, apiUrl: (p: string) => p, useClient: () => null }));
vi.mock('../src/menu.tsx', () => ({ toast: vi.fn(), openMenuAbove: vi.fn(), openMenuAt: vi.fn() }));
vi.mock('../src/router.ts', () => ({ navigate: vi.fn(), asset: (p: string) => p }));
vi.mock('../src/split.ts', () => ({}));
vi.mock('../src/later.tsx', () => ({ openAnonHow: vi.fn() }));
vi.mock('../src/asking.tsx', () => ({ onYes: vi.fn() }));
vi.mock('../src/ui.tsx', () => ({ Avatar: () => null, personById: () => null }));

const { anonModeOf, setWritesAnon, tellsItIsMe } = await import('../src/anon-mode.ts');
const { asMyself, comesFrom, NamedHere } = await import('../src/screens/AnonMode.tsx');
const { shareToChat } = await import('../src/grid-actions.ts');
const { toast } = await import('../src/menu.tsx');
const { onYes } = await import('../src/asking.tsx');
const { question } = await import('../src/question.ts');
const { setLang, t } = await import('../src/i18n.ts');
await setLang('es');

const said = () => vi.mocked(toast).mock.calls.map((c) => c[0]);
/** Lo que se preguntó: el título, lo que lo explica, qué dice el botón y qué hace. */
const asked = () => vi.mocked(onYes).mock.calls.map(([text, yes, run]) => ({ ...question(text), yes, run }));
beforeEach(() => { vi.clearAllMocks(); anonModeOf(null); anonModeOf('ana'); setWritesAnon('oculto', true); });

describe('lo que sale con mi nombre', () => {
  it('con mi nombre no se pregunta nada', () => {
    const run = vi.fn();
    asMyself('normal', 'do', run); asMyself(['normal', 'otro'], 'do', run);
    expect(run).toHaveBeenCalledTimes(2);
    expect(onYes).not.toHaveBeenCalled();
  });
  it('a varios chats a la vez: basta con que en uno escriba en anónimo', () => {
    const run = vi.fn();
    asMyself(['normal', 'oculto'], 'do', run);
    expect(run).not.toHaveBeenCalled();
    expect(asked()).toMatchObject([{ title: '¿Seguir con tu nombre?', more: t('am.doName'), yes: t('am.doGo') }]);
    asked()[0]!.run();
    expect(run).toHaveBeenCalledTimes(1);
  });
  it('es una pregunta con el foco, no un aviso con botón: ese se va solo y con el teclado no se alcanza desde una ventana', async () => {
    for (const lang of ['es', 'en'] as const) {
      await setLang(lang);
      for (const what of ['react', 'vote', 'do'] as const) {
        vi.clearAllMocks();
        asMyself('oculto', what, () => {});
        expect(toast).not.toHaveBeenCalled();
        expect(asked()[0]!.title).toMatch(/\?$/);
        expect(asked()[0]!.more).toBe(t(`am.${what}Name`));
      }
    }
    await setLang('es');
  });
  it('un hilo lo lee la misma gente del grupo del que salió, y ahí no hay alias: se dice también en el hilo de un hilo', () => {
    expect(comesFrom({ id: 'hilo del hilo', parentId: 'hilo' } as any)).toEqual(['hilo', 'oculto']);
    expect(renderToStaticMarkup(<NamedHere id={comesFrom({ id: 'hilo del hilo', parentId: 'hilo' } as any)} />)).toContain(t('am.doName'));
    expect(comesFrom({ id: 'oculto', parentId: null } as any)).toEqual([]);
  });
  it('en un hilo de un grupo donde escribo en anónimo también pregunta y avisa: llamar, reaccionar, comentar', () => {
    const run = vi.fn();
    asMyself('hilo del hilo', 'do', run);
    expect(run).not.toHaveBeenCalled();
    expect(asked()).toHaveLength(1);
    expect(renderToStaticMarkup(<NamedHere id="hilo" />)).toContain(t('am.doName'));
  });
  it('no se borra de una vez lo de mi nombre con lo de un alias, ni lo de dos alias', () => {
    const named = { }, fox = { anon: { key: 'a' } } as any, deer = { anon: { key: 'b' } } as any;
    for (const together of [[named, fox], [fox, deer]]) expect(tellsItIsMe(together)).toBe(true);
    for (const together of [[named, named], [fox, fox], [fox], []]) expect(tellsItIsMe(together)).toBe(false);
  });
  it('la ventana desde donde se manda lo dice, para uno o para varios', () => {
    expect(renderToStaticMarkup(<NamedHere id="oculto" />)).toContain(t('am.doName'));
    expect(renderToStaticMarkup(<NamedHere id={['normal', 'oculto']} />)).toContain(t('am.doName'));
    for (const id of ['normal', ['normal'], [], null, undefined]) expect(renderToStaticMarkup(<NamedHere id={id} />)).toBe('');
  });
  it('quien usa un lector de pantalla también se entera', () => {
    expect(renderToStaticMarkup(<NamedHere id="oculto" />)).toContain('role="alert"');
  });
});

describe('soltar algo sobre un chat', () => {
  const things = [
    { kind: 'task', id: 't1', title: 'Cambiar las llaves' },
    { kind: 'mail', provider: 'google', id: 'm1', subject: 'Factura', from: 'ana@ejemplo.test' },
    { kind: 'wamsg', accountId: 'a1', jid: 'j1', messageId: 'w1', chatName: 'Proveedor', text: 'Listo' },
  ] as const;
  const calls = () => sent.send.mock.calls.length + sent.shareMail.mock.calls.length + sent.shareWhatsApp.mock.calls.length;
  it('en un chat normal sale de una vez', async () => {
    for (const x of things) shareToChat(x, 'normal', 'Ventas');
    await vi.waitFor(() => expect(said()).toHaveLength(3));
    expect(calls()).toBe(3);
    expect(new Set(said())).toEqual(new Set([t('grid.sharedTo', { name: 'Ventas' })]));
  });
  it('si el servidor no la quiso, no dice que la llevó', async () => {
    sent.sent.mockResolvedValueOnce({ clientMessageId: 'id', conversationId: 'normal', error: 'Ya no puedes escribir aquí' });
    shareToChat(things[0], 'normal', 'Ventas');
    await vi.waitFor(() => expect(said()).toEqual([`${t('chat.notSent')} · Ya no puedes escribir aquí`]));
  });
  it('en uno donde escribo en anónimo pregunta antes: una tarea, un correo o un WhatsApp', async () => {
    for (const x of things) {
      vi.clearAllMocks();
      shareToChat(x, 'oculto', 'Buzón');
      await Promise.resolve();
      expect([calls(), asked()[0]?.more]).toEqual([0, t('am.doName')]);
      asked()[0]!.run();
      await vi.waitFor(() => expect(said().at(-1)).toBe(t('grid.sharedTo', { name: 'Buzón' })));
      expect(calls()).toBe(1);
    }
  });
});

// Una pantalla nueva que deje algo con mi nombre en un chat tiene que decidir cómo lo avisa.
it('toda pantalla que deja algo a mi nombre en un chat avisa o pregunta', () => {
  const src = new URL('../src/', import.meta.url);
  const mine = /client\.(send|scheduleMessage|createIssue|createChildIssue|updateIssue|reviewIssue|commentIssue|createEvent|updateEvent|cancelEvent|rsvp|commentEvent|createTopic|createMeeting|startCall|joinCall|derive|returnResult|openSide|shareMail|shareWhatsApp|shareCall|forwardShared|commentMail|replyMail|mailTask|react|setMessagePinned|votePoll|createSignature)\(|\b(startCall|joinCall|enterCall)\(/;
  const fine: Record<string, string> = {
    'call.ts': 'solo conecta la llamada: quien la pide pasa por callIn (Call.tsx)',
    'screens/Info.tsx': 'desde el perfil de una persona se llama en su directo; en el grupo, callIn',
    'screens/Meetings.tsx': 'se abre con el ＋ de la caja, que en anónimo no está',
    'screens/Scheduled.tsx': 'lo programado se escribió con mi nombre: en anónimo no se programa',
    'screens/Sign.tsx': 'una firma es mi nombre',
    'screens/Voice.tsx': 'en anónimo no se graba, y la caja no la deja salir (Composer.tsx)',
  };
  const silent = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f) && f !== 'harness.tsx')
    .filter((f) => { const code = readFileSync(new URL(f, src), 'utf8'); return mine.test(code) && !/asMyself\(|<NamedHere /.test(code); });
  expect(silent.sort()).toEqual(Object.keys(fine).sort());
});
