import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { openAsk } from './actions.tsx';
import { t } from './i18n.ts';
import { question } from './question.ts';
import { Modal } from './ui.tsx';

/**
 * Las preguntas de sí o no y las de un solo dato, pintadas por chaggu (CH125). La app de Mac no muestra las del navegador
 * (`confirm`, `prompt`) y las contesta con «no»: allá, eliminar un mensaje o salir de un grupo no hacía nada. El botón dice
 * lo que va a pasar, con las palabras del que abrió la pregunta.
 */
/** Mientras hay una pregunta el teclado es de ella: Escape dice que no, y los atajos de lo que está debajo no corren. */
function Asking({ title, no, children }: { title: string; no: () => void; children: ReactNode }) {
  const now = useRef(no);
  now.current = no;
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key !== 'Escape' || e.isComposing) return; e.preventDefault(); e.stopImmediatePropagation(); now.current(); };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, []);
  return <div className="dialog-layer" onKeyDown={(e) => e.stopPropagation()}><Modal title={title} onClose={no} className="asking">{children}</Modal></div>;
}
/** «Cancelar» junto a «Cancelar reunión» no se entiende: ahí dice «Volver». */
const back = (yes: string) => t(/^cancel/i.test(yes) ? 'common.back' : 'common.cancel');

function YesNo({ text, yes, calm, stay, done }: { text: string; yes: string; calm: boolean; stay?: string; done: (ok: boolean) => void }) {
  const { title, more } = question(text), no = () => done(false);
  return <Asking title={title} no={no}>
    {more && <p className="asking-more">{more}</p>}
    <div className="modal-actions">
      <button type="button" className="btn ghost" onClick={no}>{stay ?? back(yes)}</button>
      {/* Una tecla Enter que se quedó oprimida al escoger en el menú no contesta. */}
      <button type="button" className={`btn ${calm ? 'primary' : 'danger'}`} autoFocus onKeyDown={(e) => { if (e.repeat) e.preventDefault(); }} onClick={() => done(true)}>{yes}</button>
    </div>
  </Asking>;
}
function OneLine({ title, first, yes, max, done }: { title: string; first: string; yes: string; max: number; done: (text: string | null) => void }) {
  const [text, setText] = useState(first), no = () => done(null);
  const submit = (e: FormEvent) => { e.preventDefault(); if (text.trim()) done(text.trim()); };
  // Al cambiarle el nombre a un archivo, la extensión queda fuera de lo escogido.
  const pick = (el: HTMLInputElement) => { const dot = el.value.lastIndexOf('.'); el.setSelectionRange(0, dot > 0 ? dot : el.value.length); };
  return <Asking title={title} no={no}>
    <form className="asking-form" onSubmit={submit}>
      <input className="input" aria-label={title} autoFocus maxLength={max} value={text} onFocus={(e) => pick(e.currentTarget)} onChange={(e) => setText(e.target.value)} />
      <div className="modal-actions"><button type="button" className="btn ghost" onClick={no}>{t('common.cancel')}</button><button className="btn primary" disabled={!text.trim()}>{yes}</button></div>
    </form>
  </Asking>;
}

/** Cerrarla sin contestar (Escape, tocar afuera, volver atrás, otra cuenta) es «no». */
const answer = <T,>(none: T, draw: (done: (value: T) => void) => ReactNode) => new Promise<T>((resolve) => {
  let value = none;
  openAsk((close) => draw((x) => { value = x; close(); }), () => resolve(value));
});
/** `yes`: lo que dice el botón. `calm`: no borra ni quita nada, y el botón no va en rojo. `stay`: lo que dice el otro, si «Cancelar» no se entiende. */
export const askYes = (text: string, yes: string, calm = false, stay?: string) => answer(false, (done) => <YesNo text={text} yes={yes} calm={calm} stay={stay} done={done} />);
export const onYes = (text: string, yes: string, run: () => unknown, calm = false, stay?: string) => void askYes(text, yes, calm, stay).then((ok) => { if (ok) run(); });
export const askText = (title: string, yes: string, first = '', max = 120) => answer<string | null>(null, (done) => <OneLine title={title} first={first} yes={yes} max={max} done={done} />);
