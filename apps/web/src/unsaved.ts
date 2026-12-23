import { useEffect } from 'react';
import { onYes } from './asking.tsx';
import { t } from './i18n.ts';
import { loose, pending } from './leaving.ts';

/** Una ventana con algo escrito sin guardar (CH125): cerrarla, volver atrás o recargar pregunta primero. */
export const discard = (go: () => void) => onYes(`${t('common.unsaved')}. ${t('common.discardChanges')}`, t('common.discard'), go, false, t('common.keepEditing'));

/** Al recargar o cerrar la pestaña pregunta el navegador; la app de computador, antes de actualizarse. */
export function useStay(dirty: boolean) {
  useLoose(dirty);
  useEffect(() => {
    if (!dirty) return;
    const stay = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener('beforeunload', stay);
    return () => window.removeEventListener('beforeunload', stay);
  }, [dirty]);
}
/** Algo que se perdería si la app se cierra ahora: actualizar la de computador espera o pregunta (updater.ts). */
export function useLoose(on: boolean) {
  useEffect(() => {
    if (!on) return;
    const me = {};
    loose.add(me);
    return () => { loose.delete(me); };
  }, [on]);
}
/** Para el `ask` de su Modal: cierra, y si hay algo sin guardar pregunta antes. */
export function useUnsaved(dirty: boolean): (go: () => void) => void {
  useStay(dirty);
  useEffect(() => {
    if (!dirty) return;
    const me = {};
    pending.add(me);
    return () => { pending.delete(me); };
  }, [dirty]);
  return (go) => (dirty ? discard(go) : go());
}
