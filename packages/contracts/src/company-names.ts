/**
 * Cómo se escribe una empresa cuando hay poco espacio. La misma regla en la web, en las notificaciones y en los
 * teléfonos (Companies.swift, Companies.kt): si cambia aquí, cambia allá.
 */
const LEGAL = /[\s,]+(?:s\.?\s?a\.?\s?s|s\.?\s?a|s\.?\s?de\s?r\.?\s?l|ltda|e\.?\s?s\.?\s?p|inc|llc|corp|gmbh)\.?$/i;
/** El nombre como se dice en una lista: «U. de los Andes» por «Universidad de los Andes», y sin el «S.A.S.». */
export function shortCompany(name: string): string {
  let x = name.trim();
  for (let i = 0; i < 2; i++) x = x.replace(LEGAL, '').trim() || x;
  const short = x.replace(/^(?:pontificia\s+)?universidad\s+/i, 'U. ');
  return short.length >= 3 ? short : name.trim();
}
/** Cuando van varias en el mismo renglón: «Los Andes», «Rosario». Con el «U. de los» de ambas no se alcanzaba a leer ninguna. */
export function briefCompany(name: string): string {
  const x = shortCompany(name).replace(/^U\.\s+(?:de\s+(?=los?\s|las?\s)|del?\s+)?/i, '');
  return x.length >= 3 ? x[0]!.toUpperCase() + x.slice(1) : shortCompany(name);
}
/** «U. de los Andes», «Los Andes + Rosario» o «Los Andes + 3». */
export const companyNames = (names: readonly string[]): string =>
  names.length > 2 ? `${briefCompany(names[0]!)} + ${names.length - 1}` : names.length === 2 ? names.map(briefCompany).join(' + ') : names.map(shortCompany).join('');
