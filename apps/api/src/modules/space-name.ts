/**
 * Cómo se llama un espacio según quién lo mira (CH125). Quien abre una relación escribe el nombre de la otra empresa y
 * así queda guardado el espacio; para la gente de esa otra empresa el espacio es con quien lo abrió, no con ella misma.
 * Se resuelve aquí, y no en cada app, para que también lo vean bien las versiones que ya están instaladas.
 */
export interface SpaceRow { name: string; counterpart_name: string | null; is_org_home: boolean; owning_name: string }

const fold = (s: string) => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().toLowerCase();
/** ¿Se llama igual que la otra empresa de la relación? Entonces el nombre solo tiene sentido para quien la abrió. */
const isCounterpart = (w: SpaceRow) => !w.is_org_home && !!w.counterpart_name && fold(w.name) === fold(w.counterpart_name);

/** `ours`: quien mira es de la empresa que abrió el espacio. `mine`: los nombres de sus empresas. */
export function spaceNameFor(w: SpaceRow, ours: boolean, mine: readonly string[]): string {
  if (ours || w.is_org_home) return w.name;
  const name = fold(w.name);
  return isCounterpart(w) || mine.some((x) => fold(x) === name) ? w.owning_name : w.name;
}

/** Para quien aún no se sabe de qué lado está (el enlace o el correo de una invitación): las dos empresas. */
export const spaceNameOpen = (w: SpaceRow) => (isCounterpart(w) && fold(w.owning_name) !== fold(w.name) ? `${w.owning_name} + ${w.name}` : w.name);
