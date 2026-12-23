import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { AttachmentDTO } from '@tiecoms/contracts';
import { client, useClient } from '../app-client.ts';
import { getLang } from '../i18n.ts';
import { downloadAttachment } from './Attachments.tsx';
import OfficeSpreadsheet, { readSpreadsheet } from './OfficeSpreadsheet.tsx';

const MAX_UNPACKED = 64 * 1024 * 1024;
const MAX_XML_TAGS = 200_000;

/** Valida la expansión real antes de que el renderizador descomprima el documento. */
async function validateOffice(bytes: ArrayBuffer, documentPath: string) {
  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(bytes);
  const files = Object.values(zip.files).filter((f) => !f.dir);
  if (files.length > 1000 || !zip.file(documentPath) || !zip.file('[Content_Types].xml')) throw Error('invalid');
  let total = 0, tags = 0;
  for (const file of files) {
    await new Promise<void>((resolve, reject) => {
      const stream = (file as typeof file & { internalStream: (type: string) => { on: (event: string, cb: (...args: any[]) => void) => any; pause: () => void; resume: () => void } }).internalStream('uint8array');
      stream.on('data', (chunk: Uint8Array) => {
        total += chunk.length;
        if (/\.(xml|rels)$/i.test(file.name)) for (const b of chunk) if (b === 60) tags++;
        if (total > MAX_UNPACKED || tags > MAX_XML_TAGS) { stream.pause(); reject(Error('limit')); }
      }).on('error', reject).on('end', resolve).resume();
    });
  }
}

export default function OfficeViewer({ a, onClose, onConvert, onEdit }: { a: AttachmentDTO; onClose: () => void; onConvert: () => void; onEdit?: () => void }) {
  const en = getLang() === 'en';
  const identity = useClient(() => client.getSessionIdentity());
  const [owner] = useState(identity);
  const [html, setHtml] = useState('');
  const [failed, setFailed] = useState(false);
  const [sheets, setSheets] = useState<Awaited<ReturnType<typeof readSpreadsheet>> | null>(null);
  const docx = /\.docx$/i.test(a.name);
  const xlsx = /\.xlsx$/i.test(a.name);
  useEffect(() => {
    if (!docx && !xlsx) return;
    let active = true;
    setHtml(''); setSheets(null); setFailed(false);
    (async () => {
      const file = await client.fetchBlob(a.url);
      if (file.size > 25 * 1024 * 1024) throw Error('limit');
      const bytes = await file.arrayBuffer();
      await validateOffice(bytes, xlsx ? 'xl/workbook.xml' : 'word/document.xml');
      if (xlsx) { const result = await readSpreadsheet(bytes); if (active && identity === client.getSessionIdentity()) setSheets(result); return; }
      const { renderAsync } = await import('docx-preview');
      const container = document.createElement('div');
      await renderAsync(bytes, container, undefined, { renderAltChunks: false, renderComments: false, useBase64URL: true, ignoreLastRenderedPageBreak: false });
      // Documento aislado, sin scripts, navegación, formularios ni solicitudes de red.
      container.querySelectorAll('a').forEach((el) => el.removeAttribute('href'));
      if (!active || identity !== client.getSessionIdentity()) return;
      setHtml('<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; font-src data:; form-action \'none\'; base-uri \'none\'"><style>body{margin:0;background:#e4e0d7} .docx-wrapper{padding:18px!important} .docx-wrapper>section{max-width:100%;box-sizing:border-box}</style></head><body>' + container.innerHTML + '</body></html>');
    })().catch(() => { if (active && identity === client.getSessionIdentity()) setFailed(true); });
    return () => { active = false; };
  }, [a, docx, xlsx, identity]);
  useEffect(() => { const key = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); }; window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key); }, [onClose]);
  if (owner !== identity) return null;
  return createPortal(<div className="office-reader" role="dialog" aria-modal="true" aria-label={a.name}>
    <header className="office-reader-bar"><button type="button" className="icon-btn" onClick={onClose} aria-label={en ? 'Close' : 'Cerrar'}>×</button><strong className="office-reader-name">{a.name}</strong><button type="button" className="btn small" onClick={() => void downloadAttachment(a)}>{en ? 'Download original' : 'Descargar original'}</button><button type="button" className={onEdit ? 'btn small' : 'btn small primary'} onClick={onConvert}>{en ? 'Convert to PDF' : 'Convertir a PDF'}</button>{onEdit && <button type="button" className="btn small primary" onClick={onEdit}>{en ? 'Edit' : 'Editar'}</button>}</header>
    {xlsx && !failed ? <><p className="office-reader-note">{en ? 'Approximate preview. Formulas are not recalculated, some dates and number formats may differ, and hidden sheets, rows and columns are omitted.' : 'Vista aproximada. No se recalculan fórmulas, algunas fechas y formatos numéricos pueden variar y se omiten hojas, filas y columnas ocultas.'}</p>{sheets ? <OfficeSpreadsheet sheets={sheets} en={en} /> : <div className="pdf-msg">{en ? 'Opening spreadsheet…' : 'Abriendo hoja de cálculo…'}</div>}</> : docx && !failed ? <><p className="office-reader-note">{en ? 'Approximate preview. Some formatting may differ from Word.' : 'Vista aproximada. Algunos elementos pueden verse distintos a Word.'}</p>{html ? <iframe title={a.name} sandbox="" srcDoc={html} className="office-reader-frame" /> : <div className="pdf-msg">{en ? 'Opening document…' : 'Abriendo documento…'}</div>}</> : <div className="pdf-msg">{failed ? (en ? 'Could not open this document. Download the original or convert it to PDF.' : 'No se pudo abrir este documento. Descarga el original o conviértelo a PDF.') : (en ? 'Open the original with an app on your device, or choose to convert it to PDF.' : 'Abre el original con una aplicación de tu dispositivo o elige convertirlo a PDF.')}</div>}
  </div>, document.body);
}
