import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type MouseEvent as RMouseEvent, type ReactNode, type TouchEvent as RTouchEvent } from 'react';
import { t } from './i18n.ts';
import { Glyph, Icon } from './icons.tsx';
import './screens/Toasts.css';
import { InOverlayHost } from './overlay-host.tsx';

/**
 * Menú contextual global (clic derecho, tecla de menú o pulsación larga en táctil)
 * y avisos breves. Un solo menú abierto a la vez; se cierra con Esc, clic fuera,
 * scroll o cambio de tamaño.
 */
export interface MenuItem {
  label?: string;
  icon?: string;
  /** Un ícono propio en vez del símbolo: el logo de un canal, el emoji de un tema. */
  face?: ReactNode;
  onSelect?: () => void;
  items?: MenuItem[];
  danger?: boolean;
  disabled?: boolean;
  divider?: boolean;
  hint?: string;
  /** Una fila de opciones cortas en vez de un renglón (las reacciones de siempre, arriba del menú de un mensaje). */
  strip?: { label: string; on?: boolean; hint?: string; onSelect: () => void }[];
}

/** Sin líneas dobles ni sueltas al principio o al final: las opciones que no aplican no dejan huecos. */
const tidy = (items: MenuItem[]) => items.filter((i) => i.divider || i.label || i.strip?.length)
  .filter((it, i, all) => !it.divider || (i > 0 && i < all.length - 1 && !all[i - 1]!.divider));

interface MenuState { x: number; y: number; items: MenuItem[]; up?: boolean }
let menu: MenuState | null = null;
/** Identity only: owners of scoped menus can close their own menu after a revocation. */
export const getMenuIdentity = (): object | null => menu;
const menuListeners = new Set<() => void>();
const emitMenu = () => menuListeners.forEach((l) => l());
/** Dónde estaba el foco al abrirlo: ahí vuelve al cerrarse, y una ventana que salga del menú sabe a dónde volver después. */
let home: HTMLElement | null = null;
const show = (next: MenuState) => {
  const at = document.activeElement;
  if (!at?.closest('.ctx-menu')) home = at instanceof HTMLElement && at !== document.body ? at : null;
  menu = next;
  emitMenu();
};

export function openMenuAt(x: number, y: number, items: MenuItem[]) {
  const list = tidy(items);
  if (!list.length) return closeMenu();
  show({ x, y, items: list });
}
/** Hacia arriba de un botón que está abajo en la pantalla (la caja de escribir), sin tapar lo que se está escribiendo. */
export function openMenuAbove(el: HTMLElement, items: MenuItem[]) {
  const r = el.getBoundingClientRect();
  show({ x: r.left, y: r.top - 8, items: tidy(items), up: true });
}
export function closeMenu() {
  if (!menu) return;
  menu = null;
  // En el teléfono no se vuelve a una caja de texto: saldría otra vez el teclado.
  if (home?.isConnected && document.activeElement?.closest('.ctx-menu') && !(home.matches('input, textarea') && matchMedia('(pointer: coarse)').matches)) home.focus({ preventScroll: true });
  home = null;
  emitMenu();
}

/** Manejador listo para onContextMenu. */
export function contextHandler(build: () => MenuItem[]) {
  return (e: RMouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    // Con teclado (Shift+F10 o tecla de menú) el evento llega sin coordenadas.
    const x = e.clientX || r.left + 16, y = e.clientY || r.top + r.height / 2;
    openMenuAt(x, y, build());
  };
}

/** Pulsación larga en táctil (iOS no dispara contextmenu). */
export function longPress(build: () => MenuItem[], ms = 480) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let start = { x: 0, y: 0 };
  const cancel = () => { if (timer) clearTimeout(timer); timer = null; };
  return {
    onTouchStart: (e: RTouchEvent) => {
      const t = e.touches[0]!;
      start = { x: t.clientX, y: t.clientY };
      cancel();
      timer = setTimeout(() => { timer = null; navigator.vibrate?.(10); openMenuAt(start.x, start.y, build()); }, ms);
    },
    onTouchMove: (e: RTouchEvent) => {
      const t = e.touches[0]!;
      if (Math.abs(t.clientX - start.x) > 10 || Math.abs(t.clientY - start.y) > 10) cancel();
    },
    onTouchEnd: cancel,
  };
}

/** Clic derecho + pulsación larga en un solo objeto para esparcir en el elemento. */
export function menuProps(build: () => MenuItem[]) {
  return { onContextMenu: contextHandler(build), ...longPress(build) };
}

function MenuList({ items: all, x, y, up, depth, onDone }: { items: MenuItem[]; x: number; y: number; up?: boolean; depth: number; onDone: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const items = useMemo(() => tidy(all), [all]);
  /** Con el teclado, cuál de la fila corta está señalada. */
  const [cell, setCell] = useState(0);
  const [pos, setPos] = useState({ x, y });
  const [active, setActive] = useState(-1);
  const [sub, setSub] = useState<{ i: number; x: number; y: number } | null>(null);
  const enabled = items.map((it, i) => (!it.divider && !it.disabled ? i : -1)).filter((i) => i >= 0);

  useLayoutEffect(() => {
    const el = ref.current!;
    const w = el.offsetWidth, h = el.offsetHeight;
    const vw = window.innerWidth, vh = window.innerHeight;
    setPos({ x: Math.max(6, Math.min(x, vw - w - 6)), y: Math.max(6, Math.min(up ? y - h : y, vh - h - 6)) });
    if (depth === 0) el.focus();
  }, [x, y, up, depth]);

  // Con flechas, la opción activa queda a la vista dentro del menú (cuando se desplaza por dentro).
  useEffect(() => { if (active >= 0) ref.current?.querySelector<HTMLElement>(`[data-mi="${active}"]`)?.scrollIntoView({ block: 'nearest' }); }, [active]);
  const openSub = (i: number) => {
    const row = ref.current?.querySelector<HTMLElement>(`[data-mi="${i}"]`);
    if (!row) return;
    const r = row.getBoundingClientRect();
    const right = r.right + 220 < window.innerWidth;
    setSub({ i, x: right ? r.right - 4 : r.left - 216, y: r.top - 6 });
  };
  const choose = (it: MenuItem, i: number) => {
    if (it.disabled || it.divider) return;
    if (it.strip) { onDone(); it.strip[cell]?.onSelect(); return; }
    if (it.items) { openSub(i); return; }
    onDone();
    it.onSelect?.();
  };
  const onKey = (e: React.KeyboardEvent) => {
    const at = enabled.indexOf(active);
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive(enabled[(at + 1) % enabled.length] ?? -1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(enabled[(at - 1 + enabled.length) % enabled.length] ?? -1); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); const it = items[active]; if (it) choose(it, active); }
    else if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && items[active]?.strip) { e.preventDefault(); const n = items[active]!.strip!.length; setCell((c) => (c + (e.key === 'ArrowRight' ? 1 : n - 1)) % n); }
    else if (e.key === 'ArrowRight' && items[active]?.items) { e.preventDefault(); openSub(active); }
    else if (e.key === 'ArrowLeft' && depth > 0) { e.preventDefault(); onDone(); }
    else if (e.key === 'Escape') { e.preventDefault(); onDone(); }
  };

  return (
    <>
      <div ref={ref} className="ctx-menu" role="menu" tabIndex={-1} style={{ left: pos.x, top: pos.y }} onKeyDown={onKey} onContextMenu={(e) => e.preventDefault()}>
        {items.map((it, i) => it.divider
          ? <div key={i} className="ctx-sep" role="separator" />
          : it.strip ? (
            <div key={i} data-mi={i} className="ctx-strip" role="group" onMouseEnter={() => { setActive(-1); setSub(null); }}>
              {it.strip.map((s, k) => <button key={k} type="button" role="menuitem" title={s.hint} aria-label={s.hint ? `${s.label} ${s.hint}` : s.label}
                className={`${s.on ? 'is-on' : ''} ${active === i && cell === k ? 'is-active' : ''}`} onClick={() => { onDone(); s.onSelect(); }}>{s.label}</button>)}
            </div>
          ) : (
            <button key={i} data-mi={i} type="button" role="menuitem" aria-haspopup={it.items ? 'menu' : undefined} disabled={it.disabled}
              className={`ctx-item${it.danger ? ' is-danger' : ''}${active === i ? ' is-active' : ''}`}
              onMouseEnter={() => { setActive(i); if (it.items) openSub(i); else setSub(null); }}
              onClick={() => choose(it, i)}>
              <span className="ctx-ico">{it.face ?? <Glyph of={it.icon} />}</span>
              <span className="grow">{it.label}</span>
              {it.hint && <span className="ctx-hint">{it.hint}</span>}
              {it.items && <span className="ctx-more"><Icon name="down" size={14} /></span>}
            </button>
          ))}
      </div>
      {sub && items[sub.i]?.items && (
        <MenuList items={items[sub.i]!.items!} x={sub.x} y={sub.y} depth={depth + 1} onDone={() => { setSub(null); if (depth === 0) onDone(); }} />
      )}
    </>
  );
}

export function MenuHost() {
  const m = useSyncExternalStore((l) => { menuListeners.add(l); return () => menuListeners.delete(l); }, () => menu);
  useEffect(() => {
    if (!m) return;
    const close = (e: Event) => { if (!(e.target as HTMLElement)?.closest?.('.ctx-menu')) closeMenu(); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') closeMenu(); };
    window.addEventListener('pointerdown', close, true);
    window.addEventListener('keydown', esc);
    window.addEventListener('resize', closeMenu);
    // Solo el desplazamiento hecho por la persona cierra el menú (no el scroll automático por mensajes nuevos).
    const userScroll = (e: Event) => { if (!(e.target as HTMLElement)?.closest?.('.ctx-menu')) closeMenu(); };
    window.addEventListener('wheel', userScroll, { capture: true, passive: true });
    window.addEventListener('touchmove', userScroll, { capture: true, passive: true });
    return () => {
      window.removeEventListener('pointerdown', close, true);
      window.removeEventListener('keydown', esc);
      window.removeEventListener('resize', closeMenu);
      window.removeEventListener('wheel', userScroll, true);
      window.removeEventListener('touchmove', userScroll, true);
    };
  }, [m]);
  if (!m) return null;
  return <InOverlayHost><MenuList items={m.items} x={m.x} y={m.y} up={m.up} depth={0} onDone={closeMenu} /></InOverlayHost>;
}

// ---------- Avisos breves ----------
interface Toast { id: number; text: string; action?: { label: string; run: () => void }; key?: string }
let toasts: Toast[] = [];
const toastListeners = new Set<() => void>();
let nextToast = 1;
/** `key`: el aviso nuevo reemplaza al anterior de esa misma clase en vez de amontonarse (guardar tres mensajes seguidos). */
export function toast(text: string, action?: Toast['action'], ms = 3200, key?: string) {
  const id = nextToast++;
  toasts = [...(key ? toasts.filter((x) => x.key !== key) : toasts).slice(-2), { id, text, action, key }];
  toastListeners.forEach((l) => l());
  setTimeout(() => { toasts = toasts.filter((x) => x.id !== id); toastListeners.forEach((l) => l()); }, ms);
}
export function dismissToast(id: number) { toasts = toasts.filter((y) => y.id !== id); toastListeners.forEach((l) => l()); }
/** Quita un aviso cuyo botón ya no corresponde a lo que hay en pantalla. */
export function dropToast(key: string) { if (toasts.some((x) => x.key === key)) { toasts = toasts.filter((x) => x.key !== key); toastListeners.forEach((l) => l()); } }
export function ToastHost() {
  const list = useSyncExternalStore((l) => { toastListeners.add(l); return () => toastListeners.delete(l); }, () => toasts);
  return (
    <InOverlayHost><div className="toasts" role="status" aria-live="polite">
      {list.map((x) => (
        <div key={x.id} className="toast">
          <span>{x.text}</span>
          {x.action && <button onClick={() => { x.action!.run(); dismissToast(x.id); }}>{x.action.label}</button>}
          {/* Cada aviso se cierra solo (2-oct-2026). */}
          <button className="toast-x" aria-label={t('common.close')} title={t('common.close')} onClick={() => dismissToast(x.id)}>×</button>
        </div>
      ))}
    </div></InOverlayHost>
  );
}

export async function copyText(text: string) {
  try { await navigator.clipboard.writeText(text); return true; } catch {
    const ta = document.createElement('textarea');
    ta.value = text; document.body.appendChild(ta); ta.select();
    try { return document.execCommand('copy'); } catch { return false; } finally { ta.remove(); }
  }
}

/** Guarda en un archivo un texto que se arma aquí mismo (una constancia, una lista, un evento). */
export function saveText(text: string, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type })), a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export async function copyLink(url: string, success = t('toast.linkCopied')) {
  toast(await copyText(url) ? success : t('toast.linkCopyFailed'));
}
