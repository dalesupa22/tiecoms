/** El ícono del sistema es asíncrono. Si se lee mientras se escribe un número
 * anterior, la última operación debe ser la del número actual (incluido cero). */
export function badgeWriter(write: (n: number) => Promise<void> | undefined) {
  let queued: number | undefined;
  let busy = false;
  return async (n: number) => {
    queued = n;
    if (busy) return;
    busy = true;
    while (queued != null) {
      const next = queued;
      queued = undefined;
      try { await write(next); } catch { /* Permisos o sistema no disponible. Se reconcilia al volver al frente. */ }
    }
    busy = false;
  };
}
