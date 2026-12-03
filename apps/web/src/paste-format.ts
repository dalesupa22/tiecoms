/**
 * Pegar con formato: lo copiado de Word, Google Docs, Outlook, una página o ChatGPT llega como HTML; aquí se vuelve
 * el formato del chat (*negrilla*, _cursiva_, ~tachado~, `código`, ```bloques```, viñetas «- » y listas «1. »),
 * que luego se pinta sin marcas. Solo se lee la estructura del HTML (DOMParser, sin ejecutar nada ni cargar imágenes).
 */
const BLOCK = new Set(['P', 'DIV', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER', 'MAIN', 'ASIDE', 'NAV', 'BLOCKQUOTE', 'FIGURE', 'FIGCAPTION',
  'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'LI', 'TABLE', 'THEAD', 'TBODY', 'TFOOT', 'TR', 'PRE', 'HR', 'DL', 'DT', 'DD', 'ADDRESS']);
const SKIP = new Set(['SCRIPT', 'STYLE', 'HEAD', 'TITLE', 'META', 'LINK', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'BUTTON', 'SELECT', 'TEXTAREA', 'IFRAME', 'OBJECT']);
const MAX_HTML = 2_000_000;

type Style = { bold: boolean; italic: boolean; strike: boolean; code: boolean };

function styleOf(el: HTMLElement, parent: Style): Style {
  const tag = el.tagName, css = el.style;
  let { bold, italic, strike, code } = parent;
  if (tag === 'B' || tag === 'STRONG' || /^H[1-6]$/.test(tag) || tag === 'TH' || tag === 'DT') bold = true;
  if (tag === 'I' || tag === 'EM' || tag === 'CITE' || tag === 'DFN') italic = true;
  if (tag === 'S' || tag === 'DEL' || tag === 'STRIKE') strike = true;
  if (tag === 'CODE' || tag === 'KBD' || tag === 'SAMP' || tag === 'TT') code = true;
  // Google Docs envuelve todo en <b style="font-weight:normal"> y marca el formato con estilos en línea.
  const w = css.fontWeight;
  if (w) bold = w === 'bold' || w === 'bolder' || Number(w) >= 600;
  if (css.fontStyle) italic = css.fontStyle === 'italic' || css.fontStyle === 'oblique';
  const deco = `${css.textDecoration} ${css.textDecorationLine}`;
  if (/line-through/.test(deco)) strike = true;
  if (/monospace|courier|consolas|menlo/i.test(css.fontFamily)) code = true;
  return { bold, italic, strike, code };
}

/** Envuelve el texto con la marca dejando los espacios de los bordes por fuera (si no, «*hola *» no sería negrilla). */
function wrap(text: string, mark: string) {
  const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(text)!;
  if (!m[2]) return text;
  // Una marca no cruza saltos de línea: se envuelve cada línea por separado.
  return m[1] + m[2].split('\n').map((line) => (line.trim() ? line.replace(/^(\s*)(.*?)(\s*)$/, `$1${mark}$2${mark}$3`) : line)).join('\n') + m[3];
}

export function htmlToChatText(html: string): string {
  if (!html || html.length > MAX_HTML) return '';
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const out: string[] = [];
  const lists: { ordered: boolean; n: number }[] = [];
  const nl = (count = 1) => {
    const cur = out.join('');
    const have = /\n*$/.exec(cur)![0].length;
    if (!cur.trim()) return;
    out.push('\n'.repeat(Math.max(0, count - have)));
  };

  const inline = (node: Node, st: Style): string => {
    if (node.nodeType === Node.TEXT_NODE) return (node.nodeValue ?? '').replace(/[ \t\r\n ]+/g, ' ');
    if (node.nodeType !== Node.ELEMENT_NODE) return '';
    const el = node as HTMLElement;
    if (SKIP.has(el.tagName)) return '';
    if (el.tagName === 'BR') return '\n';
    if (el.tagName === 'IMG') return (el.getAttribute('alt') ?? '').trim();
    const s = styleOf(el, st);
    let text = Array.from(el.childNodes).map((c) => inline(c, s)).join('');
    if (el.tagName === 'A') {
      const href = el.getAttribute('href') ?? '';
      if (/^https?:\/\//i.test(href) && !text.includes(href) && text.trim() !== href) text = `${text.trim()} (${href})`;
    }
    // Solo se marca donde el estilo cambia respecto al padre, para no duplicar marcas anidadas.
    if (s.code && !st.code) return wrap(text, '`');
    if (s.code) return text;
    if (s.strike && !st.strike) text = wrap(text, '~');
    if (s.italic && !st.italic) text = wrap(text, '_');
    if (s.bold && !st.bold) text = wrap(text, '*');
    return text;
  };

  const block = (node: Node, st: Style) => {
    if (node.nodeType !== Node.ELEMENT_NODE) { out.push(inline(node, st)); return; }
    const el = node as HTMLElement, tag = el.tagName;
    if (SKIP.has(tag)) return;
    if (!BLOCK.has(tag) && !Array.from(el.querySelectorAll('*')).some((c) => BLOCK.has(c.tagName))) { out.push(inline(el, st)); return; }
    const s = styleOf(el, st);
    if (tag === 'PRE') {
      nl(); out.push('```\n', (el.textContent ?? '').replace(/\n$/, ''), '\n```'); nl(); return;
    }
    if (tag === 'HR') { nl(); out.push('———'); nl(); return; }
    if (tag === 'UL' || tag === 'OL') {
      nl(); lists.push({ ordered: tag === 'OL', n: Number(el.getAttribute('start')) || 1 });
      el.childNodes.forEach((c) => block(c, s)); lists.pop(); nl(); return;
    }
    if (tag === 'LI') {
      nl(); const list = lists[lists.length - 1];
      const indent = '  '.repeat(Math.max(0, lists.length - 1));
      out.push(indent + (list?.ordered ? `${list.n++}. ` : '- '));
      // El texto del ítem va en la misma línea que la viñeta.
      el.childNodes.forEach((c) => {
        const t = c.nodeType === Node.ELEMENT_NODE && (c as HTMLElement).tagName === 'P' ? inline(c, s) : null;
        if (t !== null) out.push(t.trim()); else block(c, s);
      });
      nl(); return;
    }
    if (tag === 'TR') {
      nl(); out.push(Array.from(el.children).map((c) => inline(c, styleOf(c as HTMLElement, s)).trim()).join(' · ')); nl(); return;
    }
    if (/^H[1-6]$/.test(tag)) { nl(2); out.push(inline(el, st).trim()); nl(2); return; }
    const para = tag === 'P' || tag === 'BLOCKQUOTE';
    nl(para ? 2 : 1);
    el.childNodes.forEach((c) => block(c, s));
    nl(para ? 2 : 1);
  };

  const root = doc.body;
  const base: Style = { bold: false, italic: false, strike: false, code: false };
  root.childNodes.forEach((c) => block(c, base));
  return out.join('')
    .split('\n').map((l) => l.replace(/[ \t]+$/g, '').replace(/^ (?=\S)/, '')).join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** ¿Vale la pena usar la versión con formato en vez del texto plano del portapapeles? */
export function formattedPaste(data: DataTransfer): string | null {
  const html = data.getData('text/html');
  if (!html || !/<(b|strong|i|em|s|del|strike|u|code|pre|ul|ol|li|h[1-6]|table)\b|font-weight|font-style|line-through/i.test(html)) return null;
  const text = htmlToChatText(html);
  if (!text) return null;
  const plain = data.getData('text/plain');
  return text === plain.trim() ? null : text;
}

/**
 * Inserta texto en el textarea donde está el cursor conservando «deshacer» (⌘Z). execCommand dispara el mismo evento
 * input que teclear, así React se entera por onChange. Si el navegador no lo soporta, usa el respaldo.
 */
export function insertAtCaret(el: HTMLTextAreaElement, text: string, fallback: (next: string, caret: number) => void) {
  el.focus();
  const ok = typeof document.execCommand === 'function' && document.execCommand('insertText', false, text);
  if (!ok) {
    const a = el.selectionStart, b = el.selectionEnd;
    fallback(el.value.slice(0, a) + text + el.value.slice(b), a + text.length);
  }
}

// ---------- Caritas: «:)» → 🙂 al escribir el espacio, como Teams o Slack ----------
const EMOTICONS: Record<string, string> = {
  ':)': '🙂', ':-)': '🙂', '(:': '🙂', ':(': '😞', ':-(': '😞', '):': '😞', ':D': '😃', ':-D': '😃', ';)': '😉', ';-)': '😉',
  ':P': '😛', ':p': '😛', ':-P': '😛', ':-p': '😛', ":'(": '😢', ':O': '😮', ':o': '😮', ':-O': '😮', 'xD': '😆', 'XD': '😆',
  '<3': '❤️', '</3': '💔', ':*': '😘', ':-*': '😘', ':|': '😐', ':-|': '😐', ':/': '😕', ':-/': '😕',
  '>:(': '😠', ':S': '😖', ':s': '😖', 'o:)': '😇', 'O:)': '😇', '^^': '😊', '^_^': '😊',
};
const EMOTICON_AT_END = new RegExp(`(^|\\s)(${Object.keys(EMOTICONS).sort((a, b) => b.length - a.length).map((k) => k.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).join('|')})$`);

/** Dentro de `código` o de un bloque ``` no se tocan las caritas. */
function inCode(before: string) {
  if ((before.match(/```/g)?.length ?? 0) % 2 === 1) return true;
  const line = before.slice(before.lastIndexOf('\n') + 1);
  return (line.match(/`/g)?.length ?? 0) % 2 === 1;
}

/**
 * Si lo recién tecleado es un espacio o salto de línea justo después de una carita, la cambia por el emoji.
 * Devuelve el texto nuevo y la posición del cursor, o null si no hay nada que cambiar.
 */
export function emoticonAfterTyping(prev: string, next: string, caret: number): { text: string; caret: number } | null {
  if (next.length !== prev.length + 1 || caret < 2) return null;
  const typed = next[caret - 1]!;
  if (typed !== ' ' && typed !== '\n') return null;
  const before = next.slice(0, caret - 1);
  const m = EMOTICON_AT_END.exec(before);
  if (!m || inCode(before)) return null;
  const emoji = EMOTICONS[m[2]!]!, start = before.length - m[2]!.length;
  const text = next.slice(0, start) + emoji + next.slice(caret - 1);
  return { text, caret: start + emoji.length + 1 };
}

/** Al enviar: una carita al final del mensaje (sin espacio después) también se convierte. */
export function emoticonAtEnd(text: string): string {
  const m = EMOTICON_AT_END.exec(text);
  if (!m || inCode(text)) return text;
  return text.slice(0, text.length - m[2]!.length) + EMOTICONS[m[2]!]!;
}
