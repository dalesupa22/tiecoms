import { useState } from 'react';

type Sheet = { name: string; rows: string[][]; truncated: boolean };
const xml = (text: string) => { const result = new DOMParser().parseFromString(text, 'application/xml'); if (result.querySelector('parsererror')) throw Error('Invalid XML'); return result; };
const all = (node: Document | Element, name: string) => Array.from(node.getElementsByTagNameNS('*', name));
const child = (node: Element, name: string) => Array.from(node.children).find(x => x.localName === name);
const colNumber = (col: string) => [...col].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
const colName = (n: number) => { let out = ''; while (n) { n--; out = String.fromCharCode(65 + n % 26) + out; n = Math.floor(n / 26); } return out; };

export async function readSpreadsheet(bytes: ArrayBuffer): Promise<Sheet[]> {
  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(bytes);
  const read = async (name: string) => { const f = zip.file(name); if (!f) throw Error('Missing worksheet'); return xml(await f.async('string')); };
  const workbook = await read('xl/workbook.xml');
  const rels = await read('xl/_rels/workbook.xml.rels');
  const paths = new Map(all(rels, 'Relationship').filter(r => r.getAttribute('TargetMode') !== 'External').map(r => [r.getAttribute('Id'), r.getAttribute('Target') || '']));
  const sharedFile = zip.file('xl/sharedStrings.xml');
  const shared = sharedFile ? all(xml(await sharedFile.async('string')), 'si').map(si => all(si, 't').map(t => t.textContent || '').join('')) : [];
  const entries = all(workbook, 'sheet').filter(x => !['hidden', 'veryHidden'].includes(x.getAttribute('state') || ''));
  const stylesFile = zip.file('xl/styles.xml');
  const styles = stylesFile ? xml(await stylesFile.async('string')) : null;
  const cellXfs = styles ? all(styles, 'cellXfs')[0] : null;
  const formats = cellXfs ? Array.from(cellXfs.children).filter(x => x.localName === 'xf').map(x => Number(x.getAttribute('numFmtId') || 0)) : [];
  const date1904 = ['1', 'true'].includes(all(workbook, 'workbookPr')[0]?.getAttribute('date1904') || '');
  if (!entries.length || entries.length > 100) throw Error('Too many worksheets');
  const sheets: Sheet[] = [];
  let totalGrid = 0;
  for (const entry of entries) {
    const id = entry.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
    const rel = paths.get(id) || '';
    const path = (rel.startsWith('/') ? rel.slice(1) : 'xl/' + rel).split('/').reduce<string[]>((p, part) => { if (part === '..') p.pop(); else if (part && part !== '.') p.push(part); return p; }, []).join('/');
    if (!path.startsWith('xl/worksheets/')) throw Error('Invalid worksheet');
    const sheet = await read(path), cells = all(sheet, 'c');
    if (cells.length > 100_000) throw Error('Too many cells');
    let maxRow = 0, maxCol = 0, truncated = false;
    const hiddenRows = new Set(all(sheet, 'row').filter(r => ['1', 'true'].includes(r.getAttribute('hidden') || '')).map(r => Number(r.getAttribute('r'))));
    const hiddenColumns = new Set<number>();
    for (const col of all(sheet, 'col')) if (['1', 'true'].includes(col.getAttribute('hidden') || '')) {
      const min = Math.max(1, Number(col.getAttribute('min'))), max = Math.min(50, Number(col.getAttribute('max')));
      for (let n = min; n <= max; n++) hiddenColumns.add(n);
    }
    const values = new Map<string, string>();
    for (const cell of cells) {
      const ref = cell.getAttribute('r')?.match(/^([A-Z]{1,3})([1-9][0-9]{0,6})$/);
      if (!ref) continue;
      const column = colNumber(ref[1]!), row = Number(ref[2]);
      if (hiddenRows.has(row) || hiddenColumns.has(column)) continue;
      if (row > 500 || column > 50) { truncated = true; continue; }
      maxRow = Math.max(row, maxRow); maxCol = Math.max(column, maxCol);
      const type = cell.getAttribute('t'), v = child(cell, 'v')?.textContent || '';
      let value = type === 's' ? shared[Number(v)] || '' : type === 'inlineStr' ? all(cell, 't').map(x => x.textContent || '').join('') : type === 'b' ? (v === '1' ? 'TRUE' : 'FALSE') : v;
      if ((!type || type === 'n') && v !== '' && Number.isFinite(Number(v))) {
        const number = Number(v), fmt = formats[Number(cell.getAttribute('s') || 0)] ?? 0;
        if (fmt === 9 || fmt === 10) value = (number * 100).toFixed(fmt === 9 ? 0 : 2) + '%';
        else if ([14,15,16,17,22].includes(fmt) && number >= 0 && number < 2_000_000 && (date1904 || number !== 60)) {
          const ms = Math.round((number - (date1904 ? 0 : number < 60 ? 25568 : 25569)) * 86400000) + (date1904 ? Date.UTC(1904,0,1) : 0);
          const d = new Date(ms);
          if (Number.isFinite(d.getTime())) value = d.toISOString().replace('T', ' ').replace('.000Z', ' UTC');
        }
      }
      values.set(row + ':' + column, value.slice(0, 10_000));
    }
    totalGrid += maxRow * maxCol;
    if (totalGrid > 250_000) throw Error('Spreadsheet too large');
    const rows = Array.from({length:maxRow}, (_,r) => Array.from({length:maxCol}, (_,c) => values.get((r+1) + ':' + (c+1)) || ''));
    sheets.push({name:entry.getAttribute('name') || 'Hoja', rows, truncated});
  }
  return sheets;
}

export default function OfficeSpreadsheet({ sheets, en }: { sheets: Sheet[]; en: boolean }) {
  const [selected, setSelected] = useState(0);
  const current = sheets[selected]!;
  return <><div className="office-sheets" role="tablist" aria-label={en ? 'Worksheets' : 'Hojas'}>{sheets.map((s, index) => <button key={index} type="button" role="tab" aria-selected={selected === index} onClick={() => setSelected(index)}>{s.name}</button>)}</div><div className="office-grid" role="region" aria-label={current.name} tabIndex={0}>{current.truncated && <p>{en ? 'Showing up to 500 rows and 50 columns.' : 'Se muestran hasta 500 filas y 50 columnas.'}</p>}<table><thead><tr><th scope="col">#</th>{current.rows[0]?.map((_,i) => <th key={i} scope="col">{colName(i+1)}</th>)}</tr></thead><tbody>{current.rows.map((row,i) => <tr key={i}><th scope="row">{i+1}</th>{row.map((value,j) => <td key={j}>{value}</td>)}</tr>)}</tbody></table></div></>;
}
