import { useEffect, useRef, type ReactNode } from 'react';
import { arrows, tabStop } from '../arrows.ts';
import { errorText, t } from '../i18n.ts';
import { Icon, type IconName } from '../icons.tsx';
import { openMenuAt, toast, type MenuItem } from '../menu.tsx';
import { openEmojiPicker } from './Reactions.tsx';

/** Piezas que comparten las pantallas de una comunidad: grupos, anónimos, tableros y tienda (CH125). */
export const fail = (e: unknown) => toast(errorText(e));
/** Un menú que sale debajo del botón, alineado a su derecha. */
export const under = (el: HTMLElement, items: MenuItem[], width = 260) => { const r = el.getBoundingClientRect(); openMenuAt(Math.max(8, r.right - width), r.bottom + 4, items); };
export const Waiting = () => <div className="info-wait cm-wait" role="status" aria-label={t('common.loading')}><i /><i /><i /></div>;

/** Cerraron la comunidad, o me sacaron, con una ventana suya abierta: la ventana se cierra y se dice por qué. */
export function useGone(gone: boolean, onClose: () => void) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => { if (gone) { toast(t('cm.notFound'), undefined, 5000, 'cm-gone'); close.current(); } }, [gone]);
}
/** De un formulario, solo lo que cambié (`was`: como estaba al abrirlo). Lo que otra persona guardó mientras tanto no se deshace. */
export const onlyChanged = <T extends object>(now: T, was: { [K in keyof T]: unknown }) =>
  Object.fromEntries(Object.entries(now).filter(([k, v]) => v !== was[k as keyof T])) as Partial<T>;

/** Escoger un emoji: unos a la vista y todos los demás detrás del ＋. `none`: qué se ve sin emoji. */
export function IconPick({ label, value, options, onChange, none }: { label: string; value: string | null; options: readonly string[]; onChange: (icon: string | null) => void; none?: { face: ReactNode; label: string } }) {
  return (
    <div className="cm-icons" role="group" aria-label={label}>
      {none && <button type="button" className={value ? '' : 'on'} aria-pressed={!value} title={none.label} aria-label={none.label} onClick={() => onChange(null)}><b>{none.face}</b></button>}
      {[...(value && !options.includes(value) ? [value] : []), ...options].map((x) => <button key={x} type="button" className={value === x ? 'on' : ''} aria-pressed={value === x} onClick={() => onChange(x)}>{x}</button>)}
      <button type="button" title={t('react.insert')} aria-label={t('react.insert')} onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); openEmojiPicker(r.left, r.bottom + 4, onChange); }}><Icon name="plus" size={17} /></button>
    </div>
  );
}

/** Escoger una de varias, con lo que significa cada una. */
export function Radios<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { key: T; icon: IconName; label: string; hint: string }[]; onChange: (key: T) => void }) {
  return (
    <div className="info-box" role="radiogroup" aria-label={label} onKeyDown={arrows}>
      {options.map((x) => (
        <button key={x.key} type="button" role="radio" aria-checked={value === x.key} tabIndex={tabStop(options.map((o) => o.key), value, x.key)} className={`info-line cm-radio ${value === x.key ? 'is-on' : ''}`} onClick={() => onChange(x.key)}>
          <span className="info-ico"><Icon name={x.icon} size={17} /></span>
          <span className="grow"><span className="info-label">{x.label}</span><span className="info-value">{x.hint}</span></span>
          <span className={`poll-mark ${value === x.key ? 'is-on' : ''}`} aria-hidden>{value === x.key && <Icon name="check" size={13} />}</span>
        </button>
      ))}
    </div>
  );
}
