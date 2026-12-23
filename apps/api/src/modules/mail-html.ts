import type { MailAddressDTO } from '@tiecoms/contracts';
import { upTo, without, withoutComments } from '../page-html.ts';

/**
 * HTML de un correo listo para pintarlo (docs/CORREO.md › Ver el correo con su diseño). Lo escribe cualquiera de afuera: ninguna
 * expresión puede volver a leer el correo entero por cada etiqueta sin cerrar, o abrirlo deja el servidor sin contestarle a nadie.
 */
const MAX_HTML = 600_000;
/** rewrite: lleva cada imagen http(s) al proxy de chaggu (la app solo carga imágenes propias; el remitente no ve la IP). */
export function safeHtml(html: string, rewrite?: (url: string) => string): string {
  const whole = without(withoutComments(html.slice(0, MAX_HTML)), ['script', 'iframe', 'object', 'embed', 'applet', 'form', 'noscript', 'template', 'svg', 'math']);
  const clean = upTo(upTo(whole, '>', (s) => s.replace(/<\/?(script|iframe|object|embed|applet|form|input|button|select|textarea|base|meta|link|frame|frameset)\b[^>]*>/gi, ''))
    .replace(/\s(on[a-z]+|srcdoc|formaction)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\s(href|src|action|background|xlink:href)\s*=\s*("\s*(javascript|vbscript|data:text\/html)[^"]*"|'\s*(javascript|vbscript|data:text\/html)[^']*'|(javascript|vbscript|data:text\/html)[^\s>]*)/gi, '')
    // Imágenes incrustadas por cid: no se pueden servir aquí; se quitan para no dejar cajas rotas.
    .replace(/\ssrc\s*=\s*(["'])cid:[^"']*\1/gi, '')
    .replace(/expression\s*\(/gi, ''), ')', (s) => s.replace(/url\s*\(\s*(?:["']\s*)?javascript:[^)]*\)/gi, 'none'));
  if (!rewrite) return clean;
  const ent = (u: string) => u.replace(/&amp;/g, '&');
  return clean
    .replace(/\s(src|background)\s*=\s*(["'])(https?:\/\/[^"']+)\2/gi, (_, a: string, q: string, u: string) => ` ${a}=${q}${rewrite(ent(u))}${q}`)
    .replace(/url\(\s*(["']?)(https?:\/\/[^()"']+)\1\s*\)/gi, (_, q: string, u: string) => `url(${q}${rewrite(ent(u))}${q})`);
}

/** El texto de un correo en HTML. */
const ENTITIES: Record<string, string> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'" };
export function htmlToText(html: string): string {
  return upTo(without(html, ['script', 'style', 'head']), '>', (s) => s
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6]|blockquote)>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, ''))
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+|#39);/gi, (m, e: string) => {
      if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ''; }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/(?<![ \t])[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

export const flat = (s: string) => s.replace(/\s+/g, ' ').trim();
/** «Jorge Ramírez <jorge@x.co>» → { name, email }. */
export function parseAddress(raw: string | null | undefined): MailAddressDTO | null {
  if (!raw) return null;
  const m = flat(raw).match(/^"?([^"<]*?)"? ?<([^>]+)>$/);
  if (m) return { name: m[1]!.trim() || null, email: m[2]!.trim().toLowerCase() };
  const e = raw.trim().toLowerCase();
  return e.includes('@') ? { name: null, email: e } : null;
}
