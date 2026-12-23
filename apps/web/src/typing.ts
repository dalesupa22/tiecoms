/**
 * Los campos en los que alguien escribió y siguen en pantalla con texto (CH125). Lo usa la app de computador antes de volver a abrirse para
 * actualizarse: así también cuentan los formularios que se agreguen después, sin que cada uno tenga que avisar. No cuentan los buscadores, el
 * correo y la clave de una entrada, ni lo que se guarda solo.
 */
const typed = new Set<HTMLElement>();
const SEARCH = /^(busca|filtra|search|find|filter)/i;
type Field = Pick<HTMLElement, 'tagName' | 'getAttribute' | 'closest' | 'isContentEditable'>;
/** ¿Lo que se escriba ahí se perdería? */
export function losable(el: Field): boolean {
  if (el.closest('[data-kept]')) return false;
  if (el.isContentEditable || el.tagName === 'TEXTAREA') return true;
  if (el.tagName !== 'INPUT' || !['text', 'url', 'tel', 'number', null, ''].includes(el.getAttribute('type'))) return false;
  return !SEARCH.test((el.getAttribute('aria-label') || el.getAttribute('placeholder') || '').trim()) && el.getAttribute('role') !== 'combobox';
}
const text = (el: HTMLElement) => ('value' in el ? String((el as HTMLInputElement).value) : el.textContent ?? '').trim();
/** Empieza a mirar. Una sola vez, en escritorio. */
export function watchTyping() {
  document.addEventListener('input', (e) => {
    const el = e.target;
    if (!(el instanceof HTMLElement) || !losable(el)) return;
    if (typed.size > 30) for (const x of typed) if (!x.isConnected) typed.delete(x);
    typed.add(el);
  }, true);
}
export function typing(): boolean {
  for (const el of typed) { if (!el.isConnected) typed.delete(el); else if (text(el)) return true; }
  return false;
}
