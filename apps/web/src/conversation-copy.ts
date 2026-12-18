import type { BootstrapDTO, MessageDTO } from '@tiecoms/contracts';
import { historicalPerson } from './historical-author.ts';
import { locale, t } from './i18n.ts';
import { orgById, personById } from './ui.tsx';

type Entry = { message: MessageDTO; text?: string };

const copyable = (m: MessageDTO) => m.kind === 'text' && !m.deletedAt && !m.viewOnce;

export function fullMessageText(m: MessageDTO) {
  if (!copyable(m)) return '';
  return [m.displayBody ?? m.body, ...(m.attachments ?? []).map(a => '📎 ' + a.name)].filter(Boolean).join('\n');
}

/** La cabecera de una fila puede estar fuera de la selección o escondida por agrupación. */
export function conversationText(d: BootstrapDTO, title: string, entries: Entry[]) {
  const when = new Intl.DateTimeFormat(locale(), {
    day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });
  const lines: string[] = [];
  for (const { message: m, text } of entries) {
    if (!copyable(m)) continue;
    const body = text ?? fullMessageText(m);
    if (!body) continue;
    const historical = (m as MessageDTO & { historicalAuthor?: unknown }).historicalAuthor;
    const author = historicalPerson(historical, m.authorId) ?? personById(d, m.authorId);
    const name = author?.name || (m.authorId === d.me.id ? d.me.name || t('common.youShort') : t('chat.formerParticipant'));
    const company = orgById(d, author?.orgId)?.name ?? (author?.guest ? t('common.guest') : '');
    const who = [name, company].filter(Boolean).join(' · ');
    lines.push(`[${when.format(new Date(m.createdAt))}] ${who}\n${body}`);
  }
  return lines.length ? [t('sel.conversation', { title }), ...lines].join('\n\n') : '';
}

/** Lee sólo el texto marcado dentro de RichText. Las menciones y referencias también son botones. */
function selectedBody(body: Element, range: Range) {
  let complete = true;
  const read = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) {
      const raw = node.nodeValue ?? '';
      const start = node === range.startContainer ? range.startOffset : 0;
      const end = node === range.endContainer ? range.endOffset : raw.length;
      const part = range.intersectsNode(node) ? raw.slice(start, end) : '';
      if (part !== raw) complete = false;
      return part;
    }
    if (!(node instanceof Element) || node.matches('.code-toolbar, .fmt-mark, .btn')) return '';
    const text = Array.from(node.childNodes, read).join('');
    if (!text) return '';
    // RichText representa estos saltos con display:block. El contenido del código queda literal.
    if (node.matches('.code-block')) return '```' + (node.getAttribute('data-language') ?? '') + '\n' + text + '\n```\n';
    return node.matches('.rich-bullet') ? text + '\n' : text;
  };
  const text = read(body).replace(/\n$/, '');
  return { text, complete };
}

/** Acota la copia al panel activo y a las filas renderizadas, nunca a un intervalo de secuencias. */
export function conversationSelection(
  log: HTMLElement, byId: ReadonlyMap<string, MessageDTO>, d: BootstrapDTO, title: string, menuMessage?: MessageDTO,
) {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return '';
  const range = selection.getRangeAt(0);
  const common = range.commonAncestorContainer;
  if (!log.contains(common)) return '';
  const parent = common instanceof Element ? common : common.parentElement;
  const single = parent?.closest<HTMLElement>('.msg[data-mid]');
  const entries: Entry[] = [];
  for (const row of single ? [single] : log.querySelectorAll<HTMLElement>(':scope > .msg[data-mid]')) {
    if (!range.intersectsNode(row)) continue;
    const message = byId.get(row.dataset.mid!);
    if (!message || !copyable(message) || (single && menuMessage && message !== menuMessage)) continue;
    const body = row.querySelector('.msg-body > .rich-text');
    if (!body || !range.intersectsNode(body)) continue;
    if (body.contains(common) && parent?.closest('.code-block pre')) return range.toString();
    const { text, complete } = selectedBody(body, range);
    // Una palabra o parte de un mensaje sigue siendo útil tal cual, por ejemplo al copiar un comando.
    if (!complete && body.contains(common)) return text;
    if (text.trim()) entries.push({ message, text });
  }
  // El menú de otra fila nunca debe ofrecer copiar una selección ajena.
  if (menuMessage && !entries.some(entry => entry.message === menuMessage)) return '';
  return entries.length ? conversationText(d, title, entries) : '';
}
