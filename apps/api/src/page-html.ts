/**
 * Leer una página ajena sin que nos trabe (CH125). Con expresiones como `<meta[^>]*>`, una página llena de etiquetas sin cerrar se
 * vuelve a leer entera por cada una: 32 KB dejaban el proceso, y a todos con él, varios segundos sin responder. Aquí todo se
 * recorre una sola vez, pese lo que pese.
 */

/** Un código imposible no tumba la lectura, y la base no guarda caracteres nulos ni medios emojis. */
const char = (n: number) => (n > 31 && n <= 0x10ffff && (n < 0xd800 || n > 0xdfff) ? String.fromCodePoint(n) : ' ');
const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
export const decodeHtml = (s: string) => s
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => char(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => char(Number(d)))
  .replace(/&([a-z]+|#39);/gi, (m, n) => ENT[n.toLowerCase()] ?? m)
  // eslint-disable-next-line no-control-regex
  .replace(/[\u0000-\u0008\u000e-\u001f\u007f]/g, '')
  .replace(/\s+/g, ' ').trim();

/** Los primeros `n` caracteres, sin partir un emoji por la mitad: medio emoji no se puede guardar. */
export const cut = (s: string, n: number) => s.slice(0, n).replace(/[\ud800-\udbff]$/, '');

/** Un atributo de una etiqueta, ya sin códigos. */
export function attrOf(tag: string, name: string): string | null {
  const m = tag.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i')), v = m?.[1] ?? m?.[2] ?? m?.[3];
  return v === undefined ? null : decodeHtml(v);
}

/** Las etiquetas `name` que abren, en orden. */
export function tagsOf(html: string, name: string, max = 2000): string[] {
  const out: string[] = [], open = new RegExp(`<${name}\\b`, 'gi');
  for (let m = open.exec(html); m && out.length < max; m = open.exec(html)) {
    const end = html.indexOf('>', m.index);
    if (end < 0) break;
    out.push(html.slice(m.index, Math.min(end + 1, m.index + 20_000)));
    open.lastIndex = end + 1;
  }
  return out;
}

/** Cada bloque `name`: su etiqueta y lo que lleva adentro. Uno sin cierre no cuenta. */
export function* blocksOf(html: string, name: string): Generator<{ tag: string; body: string }> {
  const open = new RegExp(`<${name}\\b`, 'gi'), close = new RegExp(`</${name}\\b`, 'gi');
  for (let m = open.exec(html); m; m = open.exec(html)) {
    const from = html.indexOf('>', m.index) + 1;
    if (!from) return;
    close.lastIndex = from;
    const end = close.exec(html);
    if (!end) return;
    yield { tag: html.slice(m.index, from), body: html.slice(from, end.index) };
    open.lastIndex = end.index;
  }
}
/** Lo que lleva el primer bloque `name`. */
export const insideOf = (html: string, name: string): string | null => { for (const b of blocksOf(html, name)) return b.body; return null; };

const LINE_END = new Set(['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'br', 'tr']);
/** El texto que ve una persona: sin etiquetas, sin comentarios y sin los bloques `skip`. Con `lines`, cada párrafo queda en su renglón. */
export function textOf(html: string, skip: readonly string[], lines = false): string {
  const parts: string[] = [], unclosed = new Set<string>(), tag = /<(?:(!--)|[!?]|(\/?)([a-z][a-z0-9-]*))/gi;
  let at = 0;
  for (let m = tag.exec(html); m; m = tag.exec(html)) {
    parts.push(html.slice(at, m.index), ' ');
    const name = m[3]?.toLowerCase() ?? '', end = m[1] ? html.indexOf('-->', m.index + 2) + 2 : html.indexOf('>', m.index);
    // Una etiqueta o un comentario que nunca cierra: lo que sigue no es texto.
    if (end < m.index) { at = html.length; break; }
    at = end + 1;
    if (lines && LINE_END.has(name) && (m[2] || name === 'br')) parts.push('\n');
    if (!m[2] && skip.includes(name) && !unclosed.has(name)) {
      const close = new RegExp(`</${name}\\b`, 'gi'); close.lastIndex = at;
      const c = close.exec(html), gt = c ? html.indexOf('>', c.index) : -1;
      if (!c) unclosed.add(name); else at = gt < 0 ? html.length : gt + 1;
    }
    tag.lastIndex = at;
  }
  parts.push(html.slice(at));
  return parts.join('');
}
