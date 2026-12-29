import { existsSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

/**
 * Abrir un chat tiene que ser igual de rápido con cinco canales que con uno (CH140): lo que va con el arranque solo sabe en qué canales hay
 * algo (canales-base.ts). Lo demás —los mensajes de WhatsApp y de Teams, los hilos de correo y sus pantallas— se descarga después
 * (later.tsx) y se pide al tocar su pestaña.
 */
const src = fileURLToPath(new URL('../src/', import.meta.url));
const code = (f: string) => readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
/** Lo que trae un archivo consigo. Un `import type` no trae nada, ni un `import()`. */
function brings(file: string): string[] {
  const out: string[] = [];
  for (const m of code(file).matchAll(/^\s*(?:import|export)\s+(?!type\b)(?:([^'";]*?)\s+from\s+)?'(\.[^']+)'/gm)) {
    const names = m[1]?.match(/^\{([^}]*)\}$/)?.[1];
    if (names?.split(',').every((x) => !x.trim() || x.trim().startsWith('type '))) continue;
    const to = resolve(dirname(file), m[2]!);
    if (/\.tsx?$/.test(to) && existsSync(to)) out.push(to);
  }
  return out;
}
const start = new Map<string, string | null>([[resolve(src, 'main.tsx'), null]]);
for (const f of start.keys()) for (const x of brings(f)) if (!start.has(x)) start.set(x, f);
const name = (f: string) => relative(src, f);
const why = (f: string) => { const path: string[] = []; for (let x: string | null | undefined = resolve(src, f); x; x = start.get(x)) path.unshift(name(x)); return path.join(' → '); };

it('con la app no viene nada de los otros canales más que saber si hay', () => {
  expect(start.size).toBeGreaterThan(80); expect(start.has(resolve(src, 'canales-base.ts'))).toBe(true);
  const heavy = ['canales.ts', 'correo-nuevo.ts', 'gente.ts', 'canales-ejemplo.ts', 'screens/Canales.tsx', 'screens/CanalesFicha.tsx', 'screens/Escribir.tsx', 'screens/Gente.tsx', 'screens/InviteOne.tsx', 'screens/Teams.tsx', 'screens/Info.tsx', 'screens/Mail.tsx'];
  for (const f of heavy) expect(existsSync(resolve(src, f)), f).toBe(true);
  expect(heavy.filter((f) => start.has(resolve(src, f))).map(why)).toEqual([]);
});

it('ni se le pregunta nada a WhatsApp, a Teams ni al correo, fuera de las tres libretas', () => {
  const ask = /client\.(wa(?!ChatVisible)[A-Z]\w*|teams\w*|mail\w*|peopleSaid|suggestMailContacts|leftMarks)\(/g;
  const asks = [...start.keys()].flatMap((f) => [...code(f).matchAll(ask)].map((m) => `${name(f)}: ${m[1]}`));
  expect(asks.filter((x) => x.startsWith('canales-base.ts')).sort()).toEqual(['canales-base.ts: mailBook', 'canales-base.ts: teamsBook', 'canales-base.ts: waBook']);
  // El número de correos sin leer de la barra ya se pedía antes de los canales. Uno nuevo tiene que justificar que va con el arranque.
  expect(asks.filter((x) => !x.startsWith('canales-base.ts'))).toEqual(['screens/Rail.tsx: mailUnread']);
});

it('cada texto de los canales está en los dos idiomas', async () => {
  const [{ canales }, { canalesEn }] = await Promise.all([import('../src/i18n-canales.ts'), import('../src/i18n-canales-en.ts')]);
  expect(Object.keys(canalesEn).sort()).toEqual(Object.keys(canales).sort());
  const holes = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join();
  // «Desde ayer» y «Since yesterday» no arman igual la fecha: ese texto recibe las dos.
  expect(Object.keys(canales).filter((k) => holes((canales as Record<string, string>)[k]!) !== holes((canalesEn as Record<string, string>)[k]!))).toEqual(['left.byMe']);
});
