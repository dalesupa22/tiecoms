import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { question } from '../src/question.ts';

const src = new URL('../src/', import.meta.url);
/** Los textos de un idioma, leídos de los archivos (i18n.ts toca el navegador al cargar). */
const texts = (files: string[]) => new Map(files.flatMap((f) => [...readFileSync(new URL(f, src), 'utf8').matchAll(/'([a-zA-Z0-9.]+)':\s*'((?:[^'\\]|\\.)*)'/g)].map((m) => [m[1]!, m[2]!.replace(/\\n/g, '\n').replace(/\\'/g, "'")] as const)));
const es = texts(['i18n.ts', 'i18n-community.ts', 'i18n-social.ts', 'i18n-show.ts', 'i18n-canales.ts']), en = texts(['i18n-en.ts', 'i18n-community-en.ts', 'i18n-social-en.ts', 'i18n-show-en.ts', 'i18n-canales-en.ts']);

describe('la pregunta va de título', () => {
  it('lo que la explica queda debajo, esté antes o después', () => {
    expect(question('¿Salir de Ventas? También sales de sus grupos.')).toEqual({ title: '¿Salir de Ventas?', more: 'También sales de sus grupos.' });
    expect(question('Leave Sales? You also leave its groups.')).toEqual({ title: 'Leave Sales?', more: 'You also leave its groups.' });
    expect(question('Tienes compras vigentes en Red. Si sales no se te devuelve la plata. ¿Salir de todas formas?')).toEqual({ title: '¿Salir de todas formas?', more: 'Tienes compras vigentes en Red. Si sales no se te devuelve la plata.' });
    expect(question('You have purchases in Red. If you leave, you lose them. Leave anyway?')).toEqual({ title: 'Leave anyway?', more: 'You have purchases in Red. If you leave, you lose them.' });
    expect(question('Con esto sale desde tu WhatsApp.\n\nPuedes apagarlo cuando quieras. ¿Activarlo?')).toEqual({ title: '¿Activarlo?', more: 'Con esto sale desde tu WhatsApp.\n\nPuedes apagarlo cuando quieras.' });
  });
  it('los signos del nombre de algo no la parten', () => {
    expect(question('¿Eliminar «¿Quién va? Confirmen.» y sus 2 subtareas? No se puede deshacer.')).toEqual({ title: '¿Eliminar «¿Quién va? Confirmen.» y sus 2 subtareas?', more: 'No se puede deshacer.' });
    expect(question('Delete “Who’s in? Tell me.”? Its messages stay.')).toEqual({ title: 'Delete “Who’s in? Tell me.”?', more: 'Its messages stay.' });
    expect(question('¿Enviar este correo desde ana@acme.co a luis@otra.co?')).toEqual({ title: '¿Enviar este correo desde ana@acme.co a luis@otra.co?', more: '' });
  });
  it('sin pregunta, el texto va entero', () => { expect(question('  Nada que preguntar.  ')).toEqual({ title: 'Nada que preguntar.', more: '' }); });

  it('todas las de la app tienen título corto en los dos idiomas', () => {
    const keys = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.tsx')).flatMap((f) => [...readFileSync(new URL(f, src), 'utf8').matchAll(/(?:askYes|onYes)\(t\(([^)]*)/g)].flatMap((m) => [...m[1]!.matchAll(/'([a-z][a-zA-Z0-9]*\.[a-zA-Z0-9.]+)'/g)].map((k) => k[1]!)));
    expect(keys.length).toBeGreaterThan(30);
    for (const dict of [es, en]) for (const k of new Set(keys)) {
      const text = dict.get(k);
      expect(text, k).toBeTruthy();
      const { title } = question(text!);
      expect(title.endsWith('?'), `${k}: ${title}`).toBe(true);
      expect(title.length, `${k}: ${title}`).toBeLessThan(130);
      if (dict === es) expect(title.startsWith('¿'), `${k}: ${title}`).toBe(true);
    }
  });
  it('ninguna pantalla usa las preguntas del navegador: la app de Mac no las muestra', () => {
    const found = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f)).flatMap((f) => {
      const code = readFileSync(new URL(f, src), 'utf8');
      // Una función propia que se llame igual (la de confirmar el correo) no es la del navegador.
      const own = ['confirm', 'prompt', 'alert'].filter((x) => new RegExp(`(?:const|function) ${x}\\b`).test(code));
      return code.split('\n').filter((l) => [...l.matchAll(/(?<![\w.$])(window\.)?(confirm|prompt|alert)\(/g)].some((m) => m[1] || !own.includes(m[2]!))).map((l) => `${f}: ${l.trim().slice(0, 90)}`);
    });
    expect(found).toEqual([]);
  });
});
