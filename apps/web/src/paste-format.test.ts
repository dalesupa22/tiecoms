import { describe, expect, it } from 'vitest';
import { stripChatFormat } from '@tiecoms/contracts';
import { emoticonAfterTyping, emoticonAtEnd } from './paste-format.ts';
import { richBlocks } from './rich-text.ts';

const type = (prev: string, ch: string) => emoticonAfterTyping(prev, prev + ch, prev.length + 1);

describe('caritas', () => {
  it('cambia «:)» y «:(» al escribir el espacio', () => {
    expect(type('hola :)', ' ')).toEqual({ text: 'hola 🙂 ', caret: 'hola 🙂 '.length });
    expect(type(':(', ' ')?.text).toBe('😞 ');
    expect(type('te quiero <3', '\n')?.text).toBe('te quiero ❤️\n');
  });
  it('no toca enlaces, listas ni código', () => {
    expect(type('http://x.co/:)', ' ')).toBeNull();
    expect(type('opción B)', ' ')).toBeNull();
    expect(type('paso 8)', ' ')).toBeNull();
    expect(type('`a :)', ' ')).toBeNull();
    expect(type('```\nx :)', ' ')).toBeNull();
    expect(type('hola:)', ' ')).toBeNull();
  });
  it('al enviar convierte la del final', () => {
    expect(emoticonAtEnd('listo :D')).toBe('listo 😃');
    expect(emoticonAtEnd('listo')).toBe('listo');
  });
});

describe('texto sin marcas para vistas previas y avisos', () => {
  it('quita negrilla, cursiva, tachado, código y títulos', () => {
    expect(stripChatFormat('*Hola* _mundo_ ~viejo~ `x` **doble**')).toBe('Hola mundo viejo x doble');
    expect(stripChatFormat('## Resumen\n- uno\n* dos')).toBe('Resumen\n• uno\n• dos');
  });
  it('respeta lo que no es formato', () => {
    expect(stripChatFormat('nombre_de_archivo.pdf')).toBe('nombre_de_archivo.pdf');
    expect(stripChatFormat('2 * 3 = 6')).toBe('2 * 3 = 6');
  });
});

describe('títulos de Markdown', () => {
  it('se vuelven bloque de título sin los #', () => {
    const text = '# Plan\nTexto';
    const h = richBlocks(text).find((b) => b.kind === 'heading')!;
    expect(text.slice(h.start, h.end)).toBe('Plan');
  });
});
