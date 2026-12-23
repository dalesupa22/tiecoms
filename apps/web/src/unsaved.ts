import { useEffect } from 'react';
import { loose } from './leaving.ts';

/** Algo que se perdería si la app se cierra ahora (archivos sin enviar, una nota de voz): actualizar la de computador pregunta antes. */
export function useLoose(on: boolean) {
  useEffect(() => {
    if (!on) return;
    const me = {};
    loose.add(me);
    return () => { loose.delete(me); };
  }, [on]);
}
