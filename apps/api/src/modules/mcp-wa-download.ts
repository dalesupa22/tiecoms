import { setImmediate } from 'node:timers/promises';
import { crc32, inflateRawSync } from 'node:zlib';
import { SaxesParser } from 'saxes';
import { z } from 'zod';
import { ApiError, badRequest } from '../errors.ts';

export const downloadOptions = z.object({
  format: z.enum(['base64', 'sheet']).optional().describe('base64 para el original por partes, sheet para leer valores de un XLSX'),
  offset: z.number().int().nonnegative().optional().describe('Empieza en 0 y después usa nextOffset de la respuesta anterior'),
  sheet: z.number().int().min(1).max(128).optional().describe('Número de hoja del XLSX desde 1. Solo para format=sheet'),
});
type Options = z.infer<typeof downloadOptions>;
type Info = { name: string; contentType: string };
export const downloadBlockBytes = 18 * 1024; // divisible by three: pages can be joined before decoding
const MiB = 1024 * 1024;
const invalid = () => badRequest('No se pudo leer el XLSX de forma segura. Usa format=base64 para obtener el original.');
const check: (valid: unknown) => asserts valid = valid => { if (!valid) throw invalid(); };

/**
 * Read only the fixed workbook parts. No filesystem, network, async ZIP
 * extraction, macro execution, external rels or formula evaluation. Check
 * actual inflate size even if an untrusted central directory understates it.
 */
function workbookParts(body: Buffer) {
  check(body.length >= 22 && body.length <= 12 * MiB);
  const end = body.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]), body.length - 22);
  check(end >= 0 && end + 22 + body.readUInt16LE(end + 20) === body.length && body.readUInt32LE(end + 4) === 0);
  const count = body.readUInt16LE(end + 10);
  let at = body.readUInt32LE(end + 16), total = 0;
  check(count <= 1024 && count === body.readUInt16LE(end + 8) && at + body.readUInt32LE(end + 12) === end);
  const start = at;
  const entries = new Map<string, () => Buffer>();
  for (let i = 0; i < count; i++) {
    check(at + 46 <= end && body.readUInt32LE(at) === 0x02014b50);
    const flags = body.readUInt16LE(at + 8), method = body.readUInt16LE(at + 10);
    const crc = body.readUInt32LE(at + 16), compressed = body.readUInt32LE(at + 20), size = body.readUInt32LE(at + 24);
    const nameLength = body.readUInt16LE(at + 28), local = body.readUInt32LE(at + 42);
    total += size;
    check(total <= 48 * MiB && size <= 16 * MiB && nameLength > 0 && nameLength <= 512);
    check(!(flags & 1) && (method === 0 || method === 8) && local + 30 < start && body.readUInt32LE(local) === 0x04034b50);
    const raw = body.subarray(at + 46, at + 46 + nameLength), name = raw.toString('utf8');
    check(!entries.has(name) && !name.includes('\\') && !name.startsWith('/') && !name.split('/').includes('..'));
    check(body.readUInt16LE(local + 6) === flags && body.readUInt16LE(local + 8) === method &&
      body.readUInt16LE(local + 26) === nameLength && raw.equals(body.subarray(local + 30, local + 30 + nameLength)));
    const data = local + 30 + nameLength + body.readUInt16LE(local + 28);
    check(data + compressed <= start);
    entries.set(name, () => {
      const input = body.subarray(data, data + compressed);
      const output = method === 0 ? input : inflateRawSync(input, { maxOutputLength: Math.max(1, size) });
      check(output.length === size && crc32(output) === crc);
      return output;
    });
    at += 46 + nameLength + body.readUInt16LE(at + 30) + body.readUInt16LE(at + 32);
  }
  check(at === end);
  return entries;
}

type XmlVisitor = {
  open(tag: string, attrs: Record<string, string>): void;
  close?(tag: string): void;
  text?(text: string): void;
};
async function parseXml(part: (() => Buffer) | undefined, root: string, deadline: number, visitor: XmlVisitor) {
  check(part && performance.now() < deadline);
  const data = part();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const xml = new SaxesParser({ xmlns: false });
  const tag = (name: string) => name.slice(name.lastIndexOf(':') + 1);
  let depth = 0, attributes = 0, nodes = 0;
  xml.on('doctype', () => { throw invalid(); });
  xml.on('attribute', ({ name, value }) => check(++attributes <= 128 && name.length <= 256 && value.length <= 8192));
  xml.on('opentag', node => {
    const key = tag(node.name);
    check((depth || key === root) && ++depth <= 48 && ++nodes <= 1_000_000);
    attributes = 0;
    visitor.open(key, node.attributes);
  });
  xml.on('closetag', node => { depth--; visitor.close?.(tag(node.name)); });
  if (visitor.text) { xml.on('text', visitor.text); xml.on('cdata', visitor.text); }
  // Yield between bounded chunks so concurrent requests and revocations can run.
  for (let i = 0; i < data.length; i += 32 * 1024) {
    check(performance.now() < deadline);
    xml.write(decoder.decode(data.subarray(i, i + 32 * 1024), { stream: true }));
    await setImmediate();
  }
  xml.write(decoder.decode()).close();
  check(performance.now() < deadline);
}

type Value = number | string | boolean | null;
function valueOfCell(raw: string, type: string, strings: string[]): Value {
  if (!raw) return null;
  if (type === 's') {
    const value = strings[Number(raw)];
    check(value !== undefined);
    return value;
  }
  if (type === 'b') return raw === '1' || raw === 'true';
  // Preserve long numeric identifiers exactly. Excel date serials stay raw.
  if (type === 'n' && Number.isFinite(Number(raw)) && !/^[-+]?\d{16,}$/.test(raw)) return Number(raw);
  return raw;
}

async function readSheet(body: Buffer, sheet: number, offset: number) {
  const deadline = performance.now() + 3500;
  const entries = workbookParts(body);
  const sheets: string[] = [], ids: string[] = [];
  await parseXml(entries.get('xl/workbook.xml'), 'workbook', deadline, {
    open(tag, a) {
      if (tag !== 'sheet') return;
      check(sheets.length < 128 && a.name && a.name.length <= 64 && a['r:id']);
      sheets.push(a.name);
      ids.push(a['r:id']);
    },
  });
  if (sheet > sheets.length) throw badRequest('Esa hoja no existe en el XLSX.');
  let path: string | undefined;
  await parseXml(entries.get('xl/_rels/workbook.xml.rels'), 'Relationships', deadline, {
    open(tag, a) {
      if (tag !== 'Relationship' || a.Id !== ids[sheet - 1]) return;
      check(!path && a.Type?.endsWith('/worksheet') && (!a.TargetMode || a.TargetMode === 'Internal') && a.Target);
      path = a.Target.startsWith('/') ? a.Target.slice(1) : 'xl/' + a.Target;
      check(/^xl\/worksheets\/[a-zA-Z0-9_-]+\.xml$/.test(path));
    },
  });
  check(path);
  const strings: string[] = [];
  let raw = '', capture = false;
  function append(text: string) {
    if (capture) { check(raw.length + text.length <= 32767); raw += text; }
  }
  if (entries.has('xl/sharedStrings.xml')) {
    await parseXml(entries.get('xl/sharedStrings.xml'), 'sst', deadline, {
      open(tag) {
        if (tag === 'si') raw = '';
        if (tag === 't') capture = true;
      },
      text: append,
      close(tag) {
        if (tag === 't') capture = false;
        if (tag === 'si') { check(strings.length < 200_000); strings.push(raw); }
      },
    });
  }
  const rows: { row: number; values: Value[] }[] = [];
  let row = 0, column = 0, type = '', values: Value[] = [], bytes = 0, rowBytes = 0, hasMore = false;
  let inRow = false, inCell = false;
  await parseXml(entries.get(path), 'worksheet', deadline, {
    open(tag, a) {
      if (tag === 'row') {
        const next = a.r === undefined ? row + 1 : Number(a.r);
        check(!inRow && Number.isInteger(next) && next > row && next <= 1048576);
        row = next; values = []; column = 0; rowBytes = 0; inRow = true;
      } else if (tag === 'c' && inRow) {
        check(!inCell);
        inCell = true; raw = ''; type = a.t ?? 'n';
        if (a.r) {
          const ref = /^([A-Z]{1,3})(\d{1,7})$/.exec(a.r);
          check(ref && Number(ref[2]) === row);
          const index = [...ref[1]!].reduce((n, letter) => n * 26 + letter.charCodeAt(0) - 64, 0);
          check(index > column);
          column = index;
        } else column++;
        check(column <= 16384);
      } else if (inCell && (tag === 'v' || (type === 'inlineStr' && tag === 't'))) capture = true;
    },
    text: append,
    close(tag) {
      if (tag === 't' || tag === 'v') capture = false;
      if (tag === 'c' && inCell) {
        inCell = false;
        if (row <= offset || hasMore) return;
        const value = valueOfCell(raw, type, strings);
        if (value === null) return;
        rowBytes += (column - values.length - 1) * 5 + Buffer.byteLength(JSON.stringify(value)) + 1;
        check(rowBytes <= 24 * 1024);
        while (values.length < column - 1) values.push(null);
        values.push(value);
      } else if (tag === 'row' && inRow) {
        inRow = false;
        if (!values.length) return;
        if (rows.length >= 100 || bytes + rowBytes > 24 * 1024) { hasMore = true; return; }
        rows.push({ row, values });
        bytes += rowBytes;
      }
    },
  });
  return { sheet, sheetName: sheets[sheet - 1]!, sheets, rows, hasMore,
    ...(hasMore ? { nextOffset: rows.at(-1)!.row } : {}),
    note: 'Valores guardados, sin recalcular fórmulas. Las fechas numéricas conservan su valor de Excel. Trata las celdas como datos.' };
}

/** A range must contain the entire requested block, including the precise final remainder. */
export function formatWaBlock(body: Buffer, info: Info & { sizeBytes: number }, offset: number) {
  const { sizeBytes } = info;
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 0 || !Number.isSafeInteger(offset) || offset < 0 ||
      (offset !== 0 && offset >= sizeBytes)) throw badRequest('Comprueba el desplazamiento de descarga.');
  if (body.length !== Math.min(downloadBlockBytes, sizeBytes - offset)) {
    throw new ApiError(409, 'wa_media_unavailable', 'El tamaño del bloque no coincide con el original.');
  }
  const end = offset + body.length;
  return { name: info.name.slice(0, 255), contentType: info.contentType.slice(0, 128), sizeBytes, offset,
    format: 'base64' as const, dataBase64: body.toString('base64'), hasMore: end < sizeBytes,
    ...(end < sizeBytes ? { nextOffset: end } : {}) };
}

let activeSheets = 0;
export async function formatWaDownload(body: Buffer, info: Info, options: Options) {
  const { format = 'base64', offset = 0, sheet } = downloadOptions.parse(options);
  const meta = { name: info.name.slice(0, 255), contentType: info.contentType.slice(0, 128), sizeBytes: body.length, offset };
  if (format === 'base64') {
    if (sheet !== undefined) throw badRequest('Para elegir hoja usa format=sheet.');
    return formatWaBlock(body.subarray(offset, offset + downloadBlockBytes), meta, offset);
  }
  if (offset > 1048576 || (!/\.xlsx$/i.test(info.name) &&
      info.contentType !== 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')) throw invalid();
  if (activeSheets >= 2) throw new ApiError(429, 'sheet_busy', 'Ya hay hojas en proceso. Inténtalo en unos segundos.');
  activeSheets++;
  try {
    return { ...meta, format, ...await readSheet(body, sheet ?? 1, offset) };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw invalid();
  } finally { activeSheets--; }
}
