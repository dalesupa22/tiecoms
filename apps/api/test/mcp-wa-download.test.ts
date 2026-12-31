import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { downloadBlockBytes, downloadOptions, formatWaBlock, formatWaDownload } from '../src/modules/mcp-wa-download.ts';

const info = { name: 'Ejemplo.XLSX', contentType: 'application/octet-stream' };
const sheet = (body: Buffer, options: { offset?: number; sheet?: number } = {}) =>
  formatWaDownload(body, info, { format: 'sheet', ...options });

async function workbook() {
  const book = new ExcelJS.Workbook();
  const first = book.addWorksheet('Carátula');
  first.addRow(['Folio', 'Activo', 'Créditos']);
  first.addRow(['0012', true, 84.5]);
  first.getCell('B7').value = { formula: 'A1+D1', result: 17 };
  first.getCell('C7').value = { hyperlink: 'https://example.invalid/private', text: 'Etiqueta' };
  first.getCell('D7').value = { formula: 'SUM(A1:D1)' };
  first.getCell('F7').value = { richText: [{ text: 'Texto ' }, { text: '& más' }] };
  const second = book.addWorksheet('Detalle');
  for (let i = 1; i <= 103; i++) second.addRow([i, i % 2 === 0]);
  return Buffer.from(await book.xlsx.writeBuffer());
}

async function xmlBook(xml: string, target = '/xl/worksheets/sheet1.xml') {
  const zip = new JSZip();
  zip.file('xl/workbook.xml', '<workbook><sheets><sheet name="A" r:id="r1"/></sheets></workbook>');
  zip.file('xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="r1" Type="x/worksheet" Target="' + target + '"/></Relationships>');
  zip.file('xl/worksheets/sheet1.xml', xml);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

describe('WhatsApp MCP original por partes', () => {
  it('reconstruye bytes exactos con bloques acotados y omite metadatos privados', async () => {
    const body = Buffer.from(Array.from({ length: 62051 }, (_, i) => i % 256));
    const internal = { ...info, key: 'private-object', sha256: 'unused' };
    let offset = 0, data = '';
    for (let i = 0; i < 4; i++) {
      const part = await formatWaDownload(body, internal, { offset });
      if (part.format !== 'base64') throw new Error('Se esperaba un bloque');
      expect(part).not.toHaveProperty('key');
      expect(part).not.toHaveProperty('sha256');
      expect(part.offset).toBe(offset);
      expect(part.sizeBytes).toBe(body.length);
      expect(part.dataBase64.length).toBeLessThanOrEqual(24 * 1024);
      data += part.dataBase64;
      if (i < 3) {
        expect(part.nextOffset).toBe(offset + 18 * 1024);
        offset = part.nextOffset!;
      } else {
        expect(part.hasMore).toBe(false);
        expect(part).not.toHaveProperty('nextOffset');
      }
    }
    expect(data).toBe(body.toString('base64'));
  });

  it('valida página, hoja y formato', async () => {
    for (const bad of [{ offset: -1 }, { offset: 1.5 }, { sheet: 0 }, { format: 'html' }]) {
      expect(downloadOptions.safeParse(bad).success).toBe(false);
    }
    await expect(formatWaDownload(Buffer.alloc(4), info, { offset: 4 })).rejects.toMatchObject({ code: 'bad_request' });
    await expect(formatWaDownload(Buffer.alloc(4), info, { sheet: 1 })).rejects.toMatchObject({ code: 'bad_request' });
  });

  it('devuelve las mismas páginas con un rango del almacén o con el original completo', async () => {
    const body = Buffer.alloc(downloadBlockBytes * 2 + 7, 22);
    const original = { ...info, key: 'private', sizeBytes: body.length };
    for (const offset of [0, downloadBlockBytes, 2 * downloadBlockBytes]) {
      const part = body.subarray(offset, offset + downloadBlockBytes);
      expect(formatWaBlock(part, original, offset)).toEqual(await formatWaDownload(body, info, { offset }));
    }
    expect(formatWaBlock(body.subarray(-7), original, body.length - 7)).toMatchObject({ hasMore: false, sizeBytes: body.length });
  });

  it('rechaza posiciones y tamaños inconsistentes, rangos truncados o una respuesta completa inesperada', () => {
    const original = { ...info, sizeBytes: downloadBlockBytes + 2 };
    for (const offset of [-1, 1.5, NaN, original.sizeBytes, Infinity]) {
      expect(() => formatWaBlock(Buffer.alloc(downloadBlockBytes), original, offset)).toThrow();
    }
    for (const sizeBytes of [-1, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => formatWaBlock(Buffer.alloc(downloadBlockBytes), { ...info, sizeBytes }, 0)).toThrow();
    }
    for (const length of [0, downloadBlockBytes - 1, original.sizeBytes]) {
      expect(() => formatWaBlock(Buffer.alloc(length), original, 0)).toThrow(/bloque/);
    }
    for (const length of [1, 3]) expect(() => formatWaBlock(Buffer.alloc(length), original, downloadBlockBytes)).toThrow(/bloque/);
  });
});

describe('WhatsApp MCP lector XLSX', () => {
  it('lee los valores guardados, respeta filas dispersas y excluye fórmulas y enlaces', async () => {
    const result = await sheet(await workbook());
    expect(result).toMatchObject({ format: 'sheet', sheet: 1, sheetName: 'Carátula', sheets: ['Carátula', 'Detalle'], hasMore: false,
      rows: [
        { row: 1, values: ['Folio', 'Activo', 'Créditos'] },
        { row: 2, values: ['0012', true, 84.5] },
        { row: 7, values: [null, 17, 'Etiqueta', null, null, 'Texto & más'] },
      ] });
    expect(JSON.stringify(result)).not.toMatch(/example\.invalid|SUM\(|A1\+D1/);
  });

  it('pagina con el último número de fila, sin repetir ni saltar', async () => {
    const body = await workbook();
    const part = await sheet(body, { sheet: 2 });
    expect(part).toMatchObject({ sheetName: 'Detalle', hasMore: true, nextOffset: 100 });
    if (part.format !== 'sheet') throw new Error('Se esperaba una hoja');
    expect(part.rows).toHaveLength(100);
    const last = await sheet(body, { sheet: 2, offset: part.nextOffset });
    expect(last).toMatchObject({ hasMore: false, rows: [
      { row: 101, values: [101, false] }, { row: 102, values: [102, true] }, { row: 103, values: [103, false] },
    ] });
    expect(last).not.toHaveProperty('nextOffset');
    await expect(sheet(body, { sheet: 3 })).rejects.toMatchObject({ code: 'bad_request' });
  });

  it('acota el JSON en bytes y lee cadenas en línea con rutas internas absolutas', async () => {
    const cell = '<row><c t="inlineStr"><is><t>' + 'ñ'.repeat(8192) + '</t></is></c></row>';
    const body = await xmlBook('<worksheet><sheetData>' + cell.repeat(2) + '</sheetData></worksheet>');
    const result = await sheet(body);
    expect(result).toMatchObject({ hasMore: true, nextOffset: 1, rows: [{ row: 1, values: ['ñ'.repeat(8192)] }] });
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(24 * 1024);
    expect(await sheet(body, { offset: 1 })).toMatchObject({ hasMore: false, rows: [{ row: 2 }] });
  });

  it('rechaza XML inválido, DTD y referencias externas sin reproducir el contenido', async () => {
    for (const body of [
      Buffer.from('private'),
      await xmlBook('<worksheet><private></worksheet>'),
      await xmlBook('<!DOCTYPE worksheet [<!ENTITY secret "private">]><worksheet/>'),
      await xmlBook('<worksheet/>', 'https://example.invalid/private'),
      await xmlBook('<worksheet/>', '../private'),
      await xmlBook('<worksheet>' + '<n>'.repeat(60) + '</n>'.repeat(60) + '</worksheet>'),
      await xmlBook('<worksheet><row><c r="ZZZ1"><v>1</v></c></row></worksheet>'),
    ]) {
      await expect(sheet(body)).rejects.toMatchObject({ code: 'bad_request', message: expect.not.stringMatching(/private/) });
    }
  });

  it('limita el tamaño real al inflar y verifica CRC sin aceptar un directorio manipulado', async () => {
    const body = await xmlBook('<worksheet>' + ' '.repeat(70000) + '</worksheet>');
    const entry = body.lastIndexOf('xl/worksheets/sheet1.xml') - 46;
    expect(body.readUInt32LE(entry)).toBe(0x02014b50);
    expect(entry).toBeGreaterThan(0);
    for (const [field, value] of [[24, 56 * 1024 * 1024], [24, 1], [16, 0]] as const) {
      const corrupt = Buffer.from(body);
      corrupt.writeUInt32LE(value, entry + field);
      await expect(sheet(corrupt)).rejects.toMatchObject({ code: 'bad_request' });
    }
    await expect(sheet(body)).resolves.toMatchObject({ rows: [], hasMore: false });
  });
});
