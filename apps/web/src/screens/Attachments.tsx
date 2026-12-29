import { useLoose } from '../unsaved.ts';
import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import type { AttachmentDTO } from '@tiecoms/contracts';
import { MAX_ATTACHMENTS_PER_MESSAGE, MAX_ATTACHMENT_BYTES, MAX_LARGE_FILE_BYTES } from '@tiecoms/contracts';
import { matchesWaPrivacy, waPathScope } from '@tiecoms/client-core';
import { client, useClient } from '../app-client.ts';
import { invalidateWaBlobCache } from '../wa-blob-cache.ts';
import { errorText, getLang, t } from '../i18n.ts';
import { menuProps, toast } from '../menu.tsx';
import { VoiceNote } from './Voice.tsx';
import { formatBytes, formatDuration } from '../video.ts';
import { ImageViewer } from './ImageViewer.tsx';
import { setFileDrag } from '../file-links.ts';
import { MAX_TEXT_BYTES, fileExt, isTextFile } from '../text-files.ts';
import { fileLogo } from '../file-logos.ts';
import { openCodeViewer } from '../code-viewer.tsx';
import { isEditableDocument, openOfficeEditor, useOfficeEdit } from '../office-editor.tsx';
import { InOverlayHost } from '../overlay-host.tsx';

/** Un adjunto de chaggu se puede arrastrar a un chat de WhatsApp (se manda un enlace para verlo). Los de WhatsApp no. */
const dragProps = (a: AttachmentDTO) => waPathScope(a.url) ? {} : { draggable: true, onDragStart: (e: React.DragEvent) => { e.stopPropagation(); setFileDrag(e, { attachmentId: a.id, name: a.name }); } };

// ---------- Descarga autenticada con caché en memoria ----------
type BlobEntry = { path: string; promise: Promise<string>; url?: string; bytes: number; refs: number; used: number };
const blobs = new Map<string, BlobEntry>();
const cacheKey = (path: string) => `${client.getWaPathPrivacyIdentity(path)}:${path}`;
client.subscribeWaPrivacy((event) => invalidateWaBlobCache(blobs, event, (url) => URL.revokeObjectURL(url)));
function trimBlobs() {
  let bytes = [...blobs.values()].reduce((sum, e) => sum + e.bytes, 0);
  for (const [key, entry] of [...blobs].sort((a,b) => a[1].used - b[1].used)) {
    if (bytes <= 64 * 1024 * 1024 && blobs.size <= 64) break;
    if (entry.refs || !entry.url) continue;
    URL.revokeObjectURL(entry.url); blobs.delete(key); bytes -= entry.bytes;
  }
}
function entryFor(path: string) {
  const key = cacheKey(path);
  let entry = blobs.get(key);
  if (!entry) {
    entry = { path, promise: Promise.resolve(''), bytes: 0, refs: 0, used: Date.now() };
    const created = entry;
    entry.promise = client.fetchBlob(path).then((blob) => {
      if (cacheKey(path) !== key || blobs.get(key) !== created) throw new Error('Private media is no longer available');
      created.url = URL.createObjectURL(blob); created.bytes = blob.size;
      // Consumers get the resolved URL before unused entries are considered for eviction.
      window.setTimeout(trimBlobs, 0);
      return created.url;
    }).catch((error) => { if (blobs.get(key) === created) blobs.delete(key); throw error; });
    blobs.set(key, entry);
  }
  entry.used = Date.now();
  return entry;
}
/** Mounted consumers hold a lease; only unused URLs may be evicted. */
export function acquireBlob(path: string) {
  const entry = entryFor(path); entry.refs++; let released = false;
  return { url: entry.promise, release: () => { if (released) return; released = true; entry.refs--; entry.used = Date.now(); trimBlobs(); } };
}
export function useBlobUrl(path: string | null) {
  const identity = useClient(() => path ? client.getWaPathPrivacyIdentity(path) : '');
  const [loaded, setLoaded] = useState<{ identity: string; url: string } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    setLoaded(null); setFailed(false);
    const lease = path ? acquireBlob(path) : null;
    lease?.url.then((url) => alive && setLoaded({ identity, url })).catch(() => alive && setFailed(true));
    return () => { alive = false; lease?.release(); };
  }, [path, identity]);
  const scope = path ? waPathScope(path) : null;
  const allowed = !scope || client.isWaChatVisible(scope.accountId, scope.jid);
  return { url: allowed && loaded?.identity === identity ? loaded.url : null, failed };
}

export const isImage = (a: { contentType: string }) => { const mime = a.contentType.split(';')[0]!.trim().toLowerCase(); return mime.startsWith('image/') && !['image/heic', 'image/heif'].includes(mime); };
export const isVideo = (a: { contentType: string }) => a.contentType.startsWith('video/');
export const isPdf = (a: { contentType: string; name: string }) => a.contentType === 'application/pdf' || /\.pdf$/i.test(a.name);
/** Visor y firma de PDFs: pdf.js se descarga solo cuando alguien abre uno. */
const isChatOffice = (a: AttachmentDTO) => /\.(docx?|xlsx?)$/i.test(a.name)
  && a.url === `/api/v1/attachments/${a.id}` && a.sizeBytes <= MAX_ATTACHMENT_BYTES;
const PdfSheet = lazy(() => import('./Sign.tsx'));
const OfficeViewer = lazy(() => import('./OfficeViewer.tsx'));
const ZipViewer = lazy(() => import('./ZipViewer.tsx'));
const isVisual = (a: AttachmentDTO) => isImage(a) || isVideo(a);

export function fileSize(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}
type FileKind = 'word' | 'excel' | 'powerpoint' | 'pdf' | 'archive' | 'code' | 'file';
function fileKind(a: { contentType: string; name: string }): FileKind {
  const ext = fileExt(a.name).toLowerCase();
  const mime = a.contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (['doc', 'docx', 'docm', 'dot', 'dotx'].includes(ext) || mime === 'application/msword' || mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') return 'word';
  if (['xls', 'xlsx', 'xlsm', 'xlt', 'xltx'].includes(ext) || mime === 'application/vnd.ms-excel' || mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') return 'excel';
  if (['ppt', 'pptx', 'pptm', 'pps', 'ppsx'].includes(ext) || mime === 'application/vnd.ms-powerpoint' || mime === 'application/vnd.openxmlformats-officedocument.presentationml.presentation') return 'powerpoint';
  if (ext === 'pdf' || mime === 'application/pdf') return 'pdf';
  if (['zip', 'rar', '7z', 'gz', 'tar'].includes(ext) || ['application/zip', 'application/x-zip-compressed'].includes(mime)) return 'archive';
  if (isTextFile(a)) return 'code';
  return 'file';
}
function FileBadge({ a }: { a: { name: string; contentType: string } }) {
  const kind = fileKind(a);
  const logo = kind === 'code' || kind === 'file' ? fileLogo(a.name) : undefined;
  return <span className={`file-badge file-badge--${kind}`} aria-hidden="true">
    <svg viewBox="0 0 32 38" fill="none"><path d="M5 1.5h14l8 8V34a2.5 2.5 0 0 1-2.5 2.5h-19A2.5 2.5 0 0 1 3 34V4a2.5 2.5 0 0 1 2-2.5Z" fill="currentColor" opacity=".16"/><path d="M19 2v8h8" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" opacity=".55"/><path d="M5 1.5h14l8 8V34a2.5 2.5 0 0 1-2.5 2.5h-19A2.5 2.5 0 0 1 3 34V4a2.5 2.5 0 0 1 2-2.5Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" opacity=".55"/></svg>
    {logo ? <svg className="file-badge-logo" viewBox="0 0 24 24">{logo.key === 'javascript' && <rect x=".7" y=".7" width="22.6" height="22.6" fill="#333330"/>}<path fill={logo.color} d={logo.path}/></svg>
    : <span>{kind === 'word' ? 'W' : kind === 'excel' ? 'X' : kind === 'powerpoint' ? 'P' : kind === 'pdf' ? 'PDF' : kind === 'archive' ? (['zip', 'rar', '7z', 'gz', 'tar'].includes(fileExt(a.name)) ? fileExt(a.name).toUpperCase() : 'ZIP') : kind === 'code' ? '‹/›' : '•'}</span>}
  </span>;
}
function fileLabel(a: { name: string; contentType: string }) {
  const ext = fileExt(a.name).toUpperCase();
  if (ext && ext.length <= 8) return ext;
  const kind = fileKind(a);
  return kind === 'word' ? 'WORD' : kind === 'excel' ? 'EXCEL' : kind === 'powerpoint' ? 'POWERPOINT' : kind === 'pdf' ? 'PDF' : kind === 'archive' ? 'ZIP' : '';
}

export async function downloadAttachment(a: AttachmentDTO) {
  try {
    const lease = acquireBlob(a.url);
    let href: string;
    try { href = await lease.url; } catch (error) { lease.release(); throw error; }
    window.setTimeout(lease.release, 30_000);
    const link = document.createElement('a');
    link.href = href; link.download = a.name; document.body.appendChild(link); link.click(); link.remove();
  } catch (e) { toast(errorText(e) || t('att.unavailable')); }
}

/** Clipboard uses a PNG image; downloading always preserves the original (including GIF animation). */
export async function copyAttachmentImage(a: AttachmentDTO) {
  const es = getLang() !== 'en';
  const session = client.getSessionIdentity();
  const privacy = client.getWaPathPrivacyIdentity(a.url);
  const sameSession = () => { if (session !== client.getSessionIdentity() || privacy !== client.getWaPathPrivacyIdentity(a.url)) throw new Error('Private media is no longer available'); };
  try {
    if (a.sizeBytes > 24 * 1024 * 1024 || (a.width && a.height && a.width * a.height > 20_000_000)) throw new Error(es ? 'Imagen demasiado grande para copiar. Descarga el original.' : 'Image too large to copy. Download the original.');
    const png = async () => {
      const blob = await client.fetchBlob(a.url);
      sameSession();
      if (blob.size > 24 * 1024 * 1024) throw new Error(es ? 'Imagen demasiado grande para copiar. Descarga el original.' : 'Image too large to copy. Download the original.');
      if (blob.type === 'image/png') {
        const bytes = new DataView(await blob.slice(0, 24).arrayBuffer());
        if (bytes.byteLength < 24 || bytes.getUint32(0) !== 0x89504e47 || bytes.getUint32(4) !== 0x0d0a1a0a || bytes.getUint32(16) * bytes.getUint32(20) > 20_000_000) throw new Error(es ? 'La imagen no se puede copiar. Descarga el original.' : 'This image cannot be copied. Download the original.');
        sameSession(); return blob;
      }
      const bitmap = await createImageBitmap(blob);
      try {
        if (bitmap.width * bitmap.height > 20_000_000) throw new Error('Image too large');
        const canvas = document.createElement('canvas'); canvas.width = bitmap.width; canvas.height = bitmap.height;
        const context = canvas.getContext('2d'); if (!context) throw new Error('Canvas unavailable'); context.drawImage(bitmap, 0, 0);
        const result = await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => b ? resolve(b) : reject(new Error('Image unavailable')), 'image/png'));
        if (result.size > 24 * 1024 * 1024) throw new Error(es ? 'Imagen demasiado grande para copiar. Descarga el original.' : 'Image too large to copy. Download the original.');
        sameSession(); return result;
      } finally { bitmap.close(); }
    };
    if ('__TAURI_INTERNALS__' in window) {
      const { invoke } = await import('@tauri-apps/api/core');
      const blob = await png(); const bytes = Array.from(new Uint8Array(await blob.arrayBuffer())); sameSession(); await invoke('copy_image', { png: bytes });
    } else {
      if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') throw new Error(es ? 'Este navegador no permite copiar imágenes. Abre o descarga el original.' : 'This browser cannot copy images. Open or download the original.');
      // Start clipboard permission during the gesture, before the authenticated image fetch.
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': png() })]);
    }
    sameSession();
    toast(es ? (a.contentType.includes('gif') ? 'Imagen copiada (fotograma del GIF)' : 'Imagen copiada') : (a.contentType.includes('gif') ? 'Image copied (GIF frame)' : 'Image copied'));
  } catch (e) { if (session === client.getSessionIdentity()) toast(e instanceof Error ? e.message : es ? 'No se pudo copiar la imagen' : 'Could not copy image'); }
}
const imageMenu = (a: AttachmentDTO) => [
  { label: getLang() === 'en' ? 'Copy image' : 'Copiar imagen', icon: '⧉', onSelect: () => void copyAttachmentImage(a) },
  { label: getLang() === 'en' ? 'Download original' : 'Descargar original', icon: '↓', onSelect: () => void downloadAttachment(a) },
];

// ---------- En la burbuja ----------
function Tile({ a, more, onOpen, plain }: { a: AttachmentDTO; more?: number; onOpen: () => void; plain?: boolean }) {
  const tile = useRef<HTMLButtonElement>(null);
  const seen = useSeen(tile);
  const { url, failed } = useBlobUrl(seen ? (a.contentType.split(';')[0]?.toLowerCase() === 'image/gif' ? a.url : isImage(a) ? a.thumbUrl ?? a.url : a.thumbUrl) : null);
  const ratio = a.width && a.height ? a.width / a.height : 4 / 3;
  return (
    <button ref={tile} type="button" className="att-tile" onClick={onOpen} {...menuProps(() => imageMenu(a))} {...(plain ? {} : dragProps(a))} aria-label={a.name} style={{ aspectRatio: String(Math.min(2, Math.max(0.6, ratio))) }}>
      {url ? <img src={url} alt="" draggable={false} /> : <span className="att-tile-ph">{failed ? '⚠' : isVideo(a) ? '🎬' : ''}</span>}
      {isVideo(a) && <span className="att-play">▶</span>}
      {more ? <span className="att-more">{t('att.more', { n: more })}</span> : null}
    </button>
  );
}

export function FileChip({ a, onRemove, status }: { a: { name: string; contentType: string; sizeBytes: number; signing?: AttachmentDTO['signing'] }; onRemove?: () => void; status?: string }) {
  return (
    <span className="att-file">
      <FileBadge a={a} />
      <span className="att-file-info">
        <b className="att-file-name">{a.name}</b>
        <span className="att-file-meta">{fileLabel(a) && <span className={`att-file-type att-file-type--${fileKind(a)}`}>{fileLabel(a)}</span>}<span>{status ?? (a.signing ? <><span className="att-signed">{t('att.signedBy', { name: a.signing.signerName })}</span> · {fileSize(a.sizeBytes)}</> : fileSize(a.sizeBytes))}</span></span>
      </span>
      {onRemove && <button type="button" className="icon-btn" aria-label={t('att.remove')} onClick={onRemove}>×</button>}
    </span>
  );
}

/** Fotos y videos en cuadrícula (1–4 visibles + «+N») y archivos como fichas con descarga. */
/** `plain`: archivos que no están en chaggu (los de un correo). Se ven y se bajan; no se firman, ni se editan, ni se pasan a otro chat. */
export function AttachmentsView({ list, onCreateIssue, conversationId, plain }: { list: AttachmentDTO[]; onCreateIssue?: (title: string) => void; conversationId?: string; plain?: boolean }) {
  const [viewing, setViewing] = useState<number | null>(null);
  const [office, setOffice] = useState<AttachmentDTO | null>(null);
  const [zip, setZip] = useState<AttachmentDTO | null>(null);
  const canEdit = useOfficeEdit() && !plain, fileDragProps = plain ? () => ({}) : dragProps;
  const [pdf, setPdf] = useState<{ a: AttachmentDTO; sign: boolean; office?: { original: AttachmentDTO } } | null>(null);
  function openOffice(original: AttachmentDTO) {
    const a = { ...original, name: original.name.replace(/\.(docx?|xlsx?)$/i, '.pdf'),
      contentType: 'application/pdf', url: original.url + '/office.pdf' };
    setPdf({ a, sign: false, office: { original } });
  }
  useClient((state) => state.waRevision);
  useEffect(() => client.subscribeWaPrivacy((event) => {
    if (list.some((attachment) => { const scope = waPathScope(attachment.url); return scope && matchesWaPrivacy(event, scope); })) { setViewing(null); setPdf(null); setOffice(null); setZip(null); }
  }), [list]);
  const voices = list.filter((a) => a.kind === 'voice');
  // Los videos van aparte, cada uno con su reproductor en la burbuja (no en la cuadrícula ni en el visor).
  const videos = list.filter((a) => a.kind !== 'voice' && isVideo(a));
  const visual = list.filter((a) => a.kind !== 'voice' && isImage(a));
  const files = list.filter((a) => a.kind !== 'voice' && !isVisual(a));
  const shown = visual.slice(0, 4);
  if (list.some((attachment) => { const scope = waPathScope(attachment.url); return scope && !client.isWaChatVisible(scope.accountId, scope.jid); })) return null;
  return (
    <div className="att-wrap">
      {voices.map((a) => <VoiceNote key={a.id} a={a} onCreateIssue={onCreateIssue} />)}
      {shown.length > 0 && (
        <div className={`att-grid n${shown.length}`}>
          {shown.map((a, i) => <Tile key={a.id} a={a} plain={plain} more={i === 3 && visual.length > 4 ? visual.length - 4 : undefined} onOpen={() => setViewing(i)} />)}
        </div>
      )}
      {list.filter((a) => !!a.provenance).map((a) => <details className="media-credits" key={`credits-${a.id}`}><summary>{getLang() === 'en' ? 'Credits' : 'Créditos'}</summary><span>{a.provenance!.title} · {a.provenance!.author} · {a.provenance!.license}</span>{a.provenance!.sourceUrl && <a href={a.provenance!.sourceUrl!} target="_blank" rel="noopener noreferrer">{getLang() === 'en' ? 'Source' : 'Fuente'}</a>}{a.provenance!.licenseUrl && <a href={a.provenance!.licenseUrl!} target="_blank" rel="noopener noreferrer">{getLang() === 'en' ? 'License' : 'Licencia'}</a>}</details>)}
      {videos.map((a) => <VideoCard key={a.id} a={a} />)}
      {files.map((a) => isPdf(a) ? (
        <div key={a.id} className="att-file-btn is-pdf" {...fileDragProps(a)}>
          <button type="button" className="grow" style={{ border: 0, background: 'transparent', padding: 0, textAlign: 'left', minWidth: 0 }} title={t('att.preview')} onClick={() => setPdf({ a, sign: false })}>
            <FileChip a={a} />
          </button>
          {!plain && <button type="button" className="att-sign" onClick={() => setPdf({ a, sign: true })}>✍️ {t('att.signBtn')}</button>}
          <button type="button" className="icon-btn" aria-label={t('att.download')} onClick={() => void downloadAttachment(a)}>⤓</button>
        </div>
      ) : isChatOffice(a) ? (
        <div key={a.id} className="att-file-btn is-pdf" {...fileDragProps(a)}>
          <button type="button" className="grow" style={{ border: 0, background: 'transparent', padding: 0, textAlign: 'left', minWidth: 0 }} title={t('att.preview')} onClick={() => setOffice(a)}>
            <FileChip a={a} />
          </button>
          {canEdit && isEditableDocument(a) && <button type="button" className="att-edit" onClick={() => openOfficeEditor(a)}>{t('att.editBtn')}</button>}
          <button type="button" className="icon-btn" aria-label={t('att.download')} onClick={() => void downloadAttachment(a)}>⤓</button>
        </div>
      ) : canEdit && isEditableDocument(a) ? (
        <div key={a.id} className="att-file-btn is-pdf" {...fileDragProps(a)}>
          <button type="button" className="grow" style={{ border: 0, background: 'transparent', padding: 0, textAlign: 'left', minWidth: 0 }} title={t('att.editBtn')} onClick={() => openOfficeEditor(a)}>
            <FileChip a={a} />
          </button>
          <button type="button" className="att-edit" onClick={() => openOfficeEditor(a)}>{t('att.editBtn')}</button>
          <button type="button" className="icon-btn" aria-label={t('att.download')} onClick={() => void downloadAttachment(a)}>⤓</button>
        </div>
      ) : (/\.zip$/i.test(a.name) || ['application/zip', 'application/x-zip-compressed'].includes(a.contentType.split(';')[0]!.trim().toLowerCase())) && a.url.startsWith('/api/v1/') ? (
        <div key={a.id} className="att-file-btn is-pdf" {...fileDragProps(a)}>
          <button type="button" className="grow" style={{ border: 0, background: 'transparent', padding: 0, textAlign: 'left', minWidth: 0 }} title={getLang() === 'en' ? 'Open ZIP' : 'Abrir ZIP'} onClick={() => setZip(a)}>
            <FileChip a={a} />
          </button>
          <button type="button" className="att-sign" onClick={() => setZip(a)}>{getLang() === 'en' ? 'Open' : 'Abrir'}</button>
          <button type="button" className="icon-btn" aria-label={t('att.download')} title={t('att.download')} onClick={() => void downloadAttachment(a)}>⤓</button>
        </div>
      ) : isTextFile(a) && a.sizeBytes <= MAX_TEXT_BYTES ? (
        <div key={a.id} className="att-file-btn is-code" {...fileDragProps(a)}>
          <button type="button" className="att-code-open" title={a.name} onClick={() => openCodeViewer(a, conversationId)}>
            <FileChip a={a} />
          </button>
          <button type="button" className="att-sign" onClick={() => openCodeViewer(a, conversationId)}>{getLang() === 'en' ? 'Open' : 'Abrir'}</button>
          <button type="button" className="icon-btn" aria-label={t('att.download')} title={t('att.download')} onClick={() => void downloadAttachment(a)}>⤓</button>
        </div>
      ) : (
        <button key={a.id} type="button" className="att-file-btn" title={t('att.download')} onClick={() => void downloadAttachment(a)} {...fileDragProps(a)}>
          <FileChip a={a} />
          <span className="att-dl" aria-hidden>⤓</span>
        </button>
      ))}
      {zip && <Suspense fallback={<div className="pdf-sheet"><div className="pdf-msg">{t('common.loading')}</div></div>}><ZipViewer key={zip.id + zip.url} a={zip} onClose={() => setZip(null)} /></Suspense>}
      {office && <Suspense fallback={<div className="pdf-sheet"><div className="pdf-msg">{t('common.loading')}</div></div>}><OfficeViewer key={office.id + office.url} a={office} onClose={() => setOffice(null)} onEdit={canEdit && isEditableDocument(office) ? () => { setOffice(null); openOfficeEditor(office); } : undefined} onConvert={() => { setOffice(null); openOffice(office); }} /></Suspense>}
      {viewing !== null && <Viewer list={visual} start={viewing} onClose={() => setViewing(null)} />}
      {pdf && (
        <Suspense fallback={<div className="pdf-sheet"><div className="pdf-msg"><span className="pdf-spin" /> {t('common.loading')}</div></div>}>
          <PdfSheet key={pdf.a.url} a={pdf.a} office={pdf.office} startSigning={pdf.sign} plain={plain} onClose={() => setPdf(null)} />
        </Suspense>
      )}
    </div>
  );
}

/** Portal outside the conversation's text zoom and clipping containers. */
function Viewer({ list, start, onClose }: { list: AttachmentDTO[]; start: number; onClose: () => void }) {
  const [i, setI] = useState(start);
  const trigger = useRef(document.activeElement as HTMLElement | null);
  const a = list[i]!;
  useEffect(() => {
    return () => { if (trigger.current?.isConnected) trigger.current.focus({ preventScroll: true }); };
  }, []);
  // InOverlayHost: con la llamada en pantalla completa (chat de la llamada) el visor sale dentro de ella.
  return createPortal(<InOverlayHost><ViewerAttachment key={a.url} a={a} count={list.length > 1 ? t('att.count', { i: i + 1, n: list.length }) : ''}
    onClose={onClose} onPrevious={i > 0 ? () => setI(i - 1) : undefined} onNext={i < list.length - 1 ? () => setI(i + 1) : undefined} /></InOverlayHost>, document.body);
}

/** Remount per original so loading/errors/zoom never leak to the next image. */
function ViewerAttachment({ a, ...props }: { a: AttachmentDTO } & Pick<React.ComponentProps<typeof ImageViewer>, 'count' | 'onClose' | 'onPrevious' | 'onNext'>) {
  const { url, failed } = useBlobUrl(a.url);
  return <ImageViewer {...props} name={a.name} url={url} failed={failed} onDownload={() => void downloadAttachment(a)} imageMenu={() => imageMenu(a)} />;
}

// ---------- Videos en la burbuja (docs/VIDEO.md) ----------
/** URL prefirmada por adjunto, en caché mientras no venza (con 5 min de margen). */
const playCache = new Map<string, { url: string; until: number }>();
const playInflight = new Map<string, Promise<string>>();
export function videoPlayUrl(id: string, force = false): Promise<string> {
  const hit = playCache.get(id);
  if (!force && hit && hit.until > Date.now()) return Promise.resolve(hit.url);
  let p = playInflight.get(id);
  if (!p || force) {
    p = client.videoPlayUrl(id).then((r) => {
      playCache.set(id, { url: r.url, until: Date.now() + r.expiresIn * 1000 - 5 * 60_000 });
      return r.url;
    }).finally(() => playInflight.delete(id));
    playInflight.set(id, p);
  }
  return p;
}

/** Solo un video suena a la vez: al arrancar uno se pausa el anterior. */
let playingNow: HTMLVideoElement | null = null;
function claimPlayback(v: HTMLVideoElement) {
  if (playingNow && playingNow !== v && !playingNow.paused) playingNow.pause();
  playingNow = v;
}

/** true cuando el elemento entró (o está a 300 px de entrar) en pantalla; no vuelve a false. */
function useSeen(ref: React.RefObject<HTMLElement | null>) {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || seen) return;
    if (typeof IntersectionObserver === 'undefined') { setSeen(true); return; }
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { setSeen(true); io.disconnect(); } }, { rootMargin: '300px' });
    io.observe(el);
    return () => io.disconnect();
  }, [ref, seen]);
  return seen;
}

async function downloadVideo(a: AttachmentDTO) {
  try {
    const r = await client.videoPlayUrl(a.id, true);
    const link = document.createElement('a');
    link.href = r.url; link.rel = 'noopener'; link.download = a.name;
    document.body.appendChild(link); link.click(); link.remove();
  } catch (e) { toast(errorText(e) || t('att.unavailable')); }
}

/**
 * Tarjeta de video: póster (perezoso), ▶, duración y tamaño; sin descargar nada del video hasta tocar ▶.
 * Al tocar se monta el <video> ahí mismo con la URL prefirmada: el navegador pide rangos directo a S3 y arranca
 * sin bajarlo entero. Se pausa al salir de la vista y al cambiar de chat (se desmonta). Uno a la vez.
 */
export function VideoCard({ a }: { a: AttachmentDTO }) {
  const box = useRef<HTMLDivElement>(null);
  const vref = useRef<HTMLVideoElement>(null);
  const seen = useSeen(box);
  const { url: poster } = useBlobUrl(seen ? a.thumbUrl : null);
  const [active, setActive] = useState(false);
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const retried = useRef(false);
  const ratio = a.width && a.height ? a.width / a.height : 16 / 9;
  const portrait = ratio < 1;

  const start = async () => {
    setFailed(false);
    // El <video> se monta dentro del toque (así Safari deja reproducir con sonido cuando llegue la URL).
    flushSync(() => setActive(true));
    vref.current?.play().catch(() => {});
    try {
      const url = await videoPlayUrl(a.id);
      setSrc(url);
    } catch (e) { setActive(false); toast(errorText(e) || t('att.unavailable')); }
  };
  // Con la URL puesta: reproducir. Si el navegador no lo permite, quedan los controles para tocar ▶.
  useEffect(() => {
    const v = vref.current;
    if (!v || !src) return;
    v.play().catch(() => {});
  }, [src]);
  // Pausa al salir de la vista; al desmontar (otro chat) suelta la conexión.
  useEffect(() => {
    const v = vref.current, el = box.current;
    if (!active || !v || !el) return;
    const io = typeof IntersectionObserver !== 'undefined'
      ? new IntersectionObserver((es) => { if (es.every((e) => !e.isIntersecting) && !v.paused) v.pause(); }, { threshold: 0.15 })
      : null;
    io?.observe(el);
    return () => {
      io?.disconnect();
      v.pause();
      if (playingNow === v) playingNow = null;
      v.removeAttribute('src'); v.load();
    };
  }, [active]);
  // URL vencida o rechazada: se pide otra una vez y se sigue donde iba.
  const onError = () => {
    const v = vref.current;
    if (!v || !src) return;
    if (retried.current) { setFailed(true); return; }
    retried.current = true;
    const at = v.currentTime;
    videoPlayUrl(a.id, true).then((url) => {
      const el = vref.current;
      if (!el) return;
      el.src = url; // directo al elemento: React no lo toca si el estado ya tenía esa URL
      setSrc(url);
      el.addEventListener('loadedmetadata', () => { el.currentTime = at; void el.play().catch(() => {}); }, { once: true });
    }).catch(() => setFailed(true));
  };
  const dur = formatDuration(a.durationMs);
  return (
    <div ref={box} className={`vid-card${portrait ? ' portrait' : ''}${active ? ' is-active' : ''}`} style={{ aspectRatio: String(Math.min(16 / 9, Math.max(9 / 16, ratio))) }}>
      {active ? (
        <video
          ref={vref} src={src ?? undefined} poster={poster ?? undefined} preload="metadata" playsInline controls
          controlsList="nodownload" onPlay={(e) => claimPlayback(e.currentTarget)} onError={onError}
          onLoadedData={() => { retried.current = false; }}
        />
      ) : (
        <button type="button" className="vid-start" onClick={() => void start()} aria-label={`${t('att.play')}: ${a.name}${dur ? ` (${dur})` : ''}`}>
          {poster ? <img src={poster} alt="" draggable={false} loading="lazy" decoding="async" /> : <span className="att-tile-ph" aria-hidden>🎬</span>}
          <span className="vid-play" aria-hidden>▶</span>
          <span className="vid-meta">{dur && <span>{dur}</span>}<span>{formatBytes(a.sizeBytes, getLang())}</span></span>
        </button>
      )}
      {failed && <span className="vid-failed">{t('att.unavailable')}</span>}
      {!active && <button type="button" className="vid-dl" aria-label={t('att.download')} title={t('att.download')} onClick={() => void downloadVideo(a)}>⤓</button>}
    </div>
  );
}

// ---------- En el compositor ----------
export interface Draft {
  key: string; file: File; preview: string | null; status: 'compressing' | 'uploading' | 'done' | 'error'; dto?: AttachmentDTO; error?: string;
  /** Videos: se comprimen en el navegador y suben por la ruta de stream, con progreso 0–1 de cada fase. */
  video?: boolean; progress?: number;
}
export const isVideoFile = (f: File) => f.type.startsWith('video/') || /\.(mp4|m4v|mov|webm|mkv|3gp)$/i.test(f.name);

/** Miniatura JPEG de ≤ 480 px (se sube aparte para que las listas carguen rápido). */
async function makeThumb(file: File): Promise<Blob | null> {
  try {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, 480 / Math.max(bmp.width, bmp.height));
    if (k === 1 && file.size < 200_000) { bmp.close(); return null; }
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close();
    return await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.8));
  } catch { return null; }
}

/** Sube en cuanto se eligen; al enviar se usan los ids. */
export function useDrafts(conversationId: string) {
  const [drafts, setDrafts] = useState<Draft[]>([]);
  useLoose(drafts.length > 0);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const patch = (key: string, p: Partial<Draft>) => { if (alive.current) setDrafts((ds) => ds.map((d) => (d.key === key ? { ...d, ...p } : d))); };
  const controllers = useRef(new Map<string, AbortController>());
  useEffect(() => () => { for (const c of controllers.current.values()) c.abort(); }, []);
  /** Progreso en pasos de 1 % (no re-renderiza el compositor en cada evento). */
  const lastPct = useRef(new Map<string, number>());
  const progress = (key: string, p: number) => {
    const pct = Math.floor(Math.max(0, Math.min(1, p)) * 100);
    if (lastPct.current.get(key) === pct) return;
    lastPct.current.set(key, pct);
    patch(key, { progress: pct / 100 });
  };

  async function uploadVideoDraft(d: Draft) {
    controllers.current.get(d.key)?.abort();
    const ctrl = new AbortController();
    controllers.current.set(d.key, ctrl);
    lastPct.current.delete(d.key);
    patch(d.key, { status: 'compressing', progress: 0, error: undefined });
    try {
      const { prepareVideo } = await import('../video-prep.ts');
      let shown = false;
      const showPoster = (b: Blob) => { if (shown || ctrl.signal.aborted) return; shown = true; patch(d.key, { preview: URL.createObjectURL(b) }); };
      const prep = await prepareVideo(d.file, (p) => progress(d.key, p), ctrl.signal, showPoster);
      if (prep.poster) showPoster(prep.poster);
      lastPct.current.delete(d.key);
      patch(d.key, { status: 'uploading', progress: 0 });
      const dto = await client.uploadVideo(conversationId, prep.blob, { name: prep.name, durationMs: prep.durationMs, width: prep.width, height: prep.height },
        { onProgress: (p) => progress(d.key, p), signal: ctrl.signal });
      if (prep.poster) { try { Object.assign(dto, await client.uploadAttachmentThumb(dto.id, prep.poster)); } catch { /* sin póster */ } }
      patch(d.key, { status: 'done', dto, progress: 1 });
    } catch (e: any) {
      if (ctrl.signal.aborted || e?.code === 'canceled') return;
      patch(d.key, { status: 'error', error: e?.code === 'too_big' ? t('att.videoTooBig', { name: d.file.name }) : errorText(e) });
    } finally { if (controllers.current.get(d.key) === ctrl) controllers.current.delete(d.key); }
  }

  async function uploadOne(d: Draft) {
    if (d.video) return uploadVideoDraft(d);
    patch(d.key, { status: 'uploading', error: undefined });
    try {
      const dto = await client.uploadAttachment(conversationId, d.file, d.file.name || 'archivo');
      if (d.file.type.startsWith('image/')) {
        const th = await makeThumb(d.file);
        if (th) { try { Object.assign(dto, await client.uploadAttachmentThumb(dto.id, th)); } catch { /* sin miniatura, se usa la original */ } }
      }
      patch(d.key, { status: 'done', dto });
    } catch (e) { patch(d.key, { status: 'error', error: errorText(e) }); }
  }

  function add(files: File[] | FileList) {
    const list = [...files];
    const room = MAX_ATTACHMENTS_PER_MESSAGE - drafts.length;
    if (list.length > room) toast(t('att.max'));
    const next: Draft[] = [];
    for (const file of list.slice(0, Math.max(0, room))) {
      // Los videos se comprimen antes de subir: el límite (150 MB) se revisa después de comprimir.
      if (isVideoFile(file)) { next.push({ key: `${Date.now()}-${Math.random()}`, file, preview: null, status: 'compressing', video: true, progress: 0 }); continue; }
      if (file.size > MAX_LARGE_FILE_BYTES) { toast(t('att.tooBig', { name: file.name })); continue; }
      next.push({ key: `${Date.now()}-${Math.random()}`, file, preview: file.type.startsWith('image/') ? URL.createObjectURL(file) : null, status: 'uploading' });
    }
    setDrafts((ds) => [...ds, ...next]);
    for (const d of next) void uploadOne(d);
  }
  const remove = (key: string) => {
    controllers.current.get(key)?.abort();
    controllers.current.delete(key);
    setDrafts((ds) => { const d = ds.find((x) => x.key === key); if (d?.preview) URL.revokeObjectURL(d.preview); return ds.filter((x) => x.key !== key); });
  };
  const clear = () => setDrafts([]);
  const retry = (key: string) => { const d = drafts.find((x) => x.key === key); if (d) void uploadOne(d); };
  return {
    drafts, add, remove, clear, retry,
    busy: drafts.some((d) => d.status === 'uploading' || d.status === 'compressing'),
    ready: drafts.filter((d) => d.status === 'done').map((d) => d.dto!),
    failed: drafts.some((d) => d.status === 'error'),
  };
}

export function DraftTray({ drafts, onRemove, onRetry }: { drafts: Draft[]; onRemove: (key: string) => void; onRetry: (key: string) => void }) {
  if (!drafts.length) return null;
  return (
    <div className="att-tray">
      {drafts.map((d) => d.video ? (
        <div key={d.key} className={`att-draft vid is-${d.status}`} title={d.error ?? d.file.name}>
          {d.preview ? <img src={d.preview} alt="" /> : <span className="att-tile-ph" aria-hidden>🎬</span>}
          {(d.status === 'compressing' || d.status === 'uploading') && (
            <span className="att-vstate" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((d.progress ?? 0) * 100)}
              aria-label={d.status === 'compressing' ? t('att.compressing', { p: Math.round((d.progress ?? 0) * 100) }) : t('att.uploadingPct', { p: Math.round((d.progress ?? 0) * 100) })}>
              <span className="att-vlabel">{d.status === 'compressing' ? t('att.compressing', { p: Math.round((d.progress ?? 0) * 100) }) : t('att.uploadingPct', { p: Math.round((d.progress ?? 0) * 100) })}</span>
              <span className="att-vbar"><span style={{ width: `${Math.round((d.progress ?? 0) * 100)}%` }} /></span>
            </span>
          )}
          {d.status === 'done' && d.dto && <span className="att-vstate done"><span className="att-vlabel">🎬 {[formatDuration(d.dto.durationMs), formatBytes(d.dto.sizeBytes, getLang())].filter(Boolean).join(' · ')}</span></span>}
          {d.status === 'error' && <button type="button" className="att-retry" onClick={() => onRetry(d.key)}>{t('att.retry')}</button>}
          <button type="button" className="att-x" aria-label={d.status === 'done' || d.status === 'error' ? t('att.remove') : t('att.cancel')} onClick={() => onRemove(d.key)}>×</button>
        </div>
      ) : d.preview ? (
        <div key={d.key} className={`att-draft img is-${d.status}`} title={d.error ?? d.file.name}>
          <img src={d.preview} alt="" />
          {d.status === 'uploading' && <span className="att-spin" aria-label={t('att.uploading')} />}
          {d.status === 'error' && <button type="button" className="att-retry" onClick={() => onRetry(d.key)}>{t('att.retry')}</button>}
          <button type="button" className="att-x" aria-label={t('att.remove')} onClick={() => onRemove(d.key)}>×</button>
        </div>
      ) : (
        <div key={d.key} className={`att-draft file is-${d.status}`} title={d.error ?? d.file.name}>
          <FileChip a={{ name: d.file.name, contentType: d.file.type, sizeBytes: d.file.size }} onRemove={() => onRemove(d.key)}
            status={d.status === 'uploading' ? t('att.uploading') : d.status === 'error' ? t('att.failed', { name: d.file.name }) : undefined} />
          {d.status === 'error' && <button type="button" className="btn ghost small" onClick={() => onRetry(d.key)}>{t('att.retry')}</button>}
        </div>
      ))}
    </div>
  );
}

/** Abre el selector del sistema. accept: 'media' (fotos y videos) o 'any'. */
export function pickFiles(kind: 'media' | 'any', onPick: (files: File[]) => void) {
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  if (kind === 'media') input.accept = 'image/*,video/*';
  input.onchange = () => { if (input.files?.length) onPick([...input.files]); };
  input.click();
}
