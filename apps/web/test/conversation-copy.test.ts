import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BootstrapDTO, MessageDTO } from '@tiecoms/contracts';
import { conversationText, fullMessageText } from '../src/conversation-copy.ts';
import { setLang } from '../src/i18n.ts';

// Cargar el idioma y los selectores reales sin iniciar el cliente ni el enrutador.
vi.hoisted(() => vi.stubGlobal('document', { documentElement: {} }));
vi.mock('../src/app-client.ts', () => ({ apiUrl: vi.fn() }));
vi.mock('../src/router.ts', () => ({ asset: vi.fn() }));
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => setLang('es'));

const d: BootstrapDTO = {
  contract: 'test', serverTime: '', workspaces: [], conversations: [],
  me: { id: 'me', name: 'Ana Ruiz', kind: 'human', primaryOrgId: null },
  people: [
    { id: 'a', name: 'Luis Rojas', orgId: 'o', kind: 'human', guest: false, guestUntil: null, title: null, area: null },
    { id: 'b', name: 'Luz', orgId: null, kind: 'human', guest: true, guestUntil: null, title: null, area: null },
  ],
  organizations: [{ id: 'o', name: 'Norte', mark: 'N', colorBg: '#000', colorFg: '#fff' }],
};
const m: MessageDTO = {
  id: 'm', conversationId: 'chat', seq: 1, authorId: 'a', kind: 'text', body: 'Antes. Hola @Ana. Después.',
  createdAt: '2026-12-31T23:59:00', editedAt: null, deletedAt: null, clientMessageId: null,
  replyTo: null, forwarded: null, mergedFrom: null,
};
const file = { id: 'file', name: 'plan.pdf', contentType: 'application/pdf', sizeBytes: 10,
  url: '/private/file', thumbUrl: null, width: null, height: null };

describe('copiar una conversación de Chaggu', () => {
  it('atribuye desde la primera fila, incluso para el mismo autor y al cambiar de año', () => {
    const text = conversationText(d, 'Equipo', [
      { message: m, text: 'Hola @Ana.' },
      { message: { ...m, id: 'm2', createdAt: '2027-01-01T00:01:00' }, text: '¿Todo listo?' },
    ]);
    const [title, first, last] = text.split('\n\n');
    expect(title).toBe('Conversación de Chaggu · Equipo');
    expect(first).toMatch(/^\[31.*2026.*11:59.*\] Luis Rojas · Norte\nHola @Ana\.$/);
    expect(last).toMatch(/^\[1.*2027.*12:01.*\] Luis Rojas · Norte\n¿Todo listo\?$/);
    expect(text).not.toMatch(/Antes|Después/);
  });

  it('mantiene el idioma, las líneas de código y los nombres de adjuntos sin URL ni créditos internos', async () => {
    await setLang('en');
    const displayBody = 'Prueba\n```js\n  const s = "**";\n```';
    const message = { ...m, authorId: 'me', displayBody, attachments: [file] };
    expect(fullMessageText(message)).toBe(displayBody + '\n📎 plan.pdf');
    expect(conversationText(d, 'Team', [{ message }])).toMatch(
      /^Chaggu Conversation · Team\n\n\[Dec 31, 2026.*11:59.*PM\] Ana Ruiz\nPrueba\n/,
    );
    expect(fullMessageText({ ...message, displayBody: '' })).toBe('📎 plan.pdf');
  });

  it('distingue los autores históricos, invitados y participantes que ya no están', () => {
    const archived = { ...m, historicalAuthor: { id: 'a', kind: 'agent', name: 'Agente anterior' } };
    const text = conversationText(d, 'Equipo', [
      { message: archived }, { message: { ...m, authorId: 'b' } }, { message: { ...m, authorId: 'unknown' } },
    ]);
    expect(text).toContain('] Agente anterior\n');
    expect(text).not.toMatch(/Luis Rojas|Norte|unknown/);
    expect(text).toContain('] Luz · Tercero invitado\n');
    expect(text).toContain('] Participante anterior\n');
  });

  it.each([{ viewOnce: true }, { deletedAt: m.createdAt }, { kind: 'system' as const }])(
    'omite contenido protegido, eliminado o del sistema, incluso con texto seleccionado (%o)', flags => {
      const message = { ...m, ...flags, displayBody: 'privado', attachments: [file] };
      expect(fullMessageText(message)).toBe('');
      expect(conversationText(d, 'Equipo', [{ message, text: 'privado' }])).toBe('');
    },
  );
});
