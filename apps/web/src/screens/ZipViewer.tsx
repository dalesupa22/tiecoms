import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { AttachmentDTO } from '@tiecoms/contracts';
import { client, useClient } from '../app-client.ts';
import { getLang } from '../i18n.ts';
import { downloadAttachment } from './Attachments.tsx';
import { extractMember, imageKind, openZip, type SafeZip } from './zip-contents.ts';
import './ZipViewer.css';

/** Explorador de solo lectura. El archivo original se conserva sin cambios. */
export default function ZipViewer({ a, onClose }: { a: AttachmentDTO; onClose: () => void }) {
  const en = getLang() === 'en';
  const identity = useClient(() => client.getSessionIdentity());
  const privacy = useClient(() => client.getWaPathPrivacyIdentity(a.url));
  const [owner] = useState(() => ({ identity, privacy, url: a.url }));
  const [result, setResult] = useState<SafeZip | null>(null);
  const [path, setPath] = useState('');
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState('');
  const [memberError, setMemberError] = useState(false);
  const [preview, setPreview] = useState<{ name: string; text?: string; image?: string } | null>(null);
  const active = useRef(true);
  const busyRef = useRef(false);
  const live = () => owner.identity === client.getSessionIdentity() && owner.privacy === client.getWaPathPrivacyIdentity(a.url) && owner.url === a.url;
  useEffect(() => {
    active.current = true;
    (async () => {
      if (a.sizeBytes > 25 * 1024 * 1024) throw Error('archive-limit');
      const file = await client.fetchBlob(a.url);
      if (!active.current || !live()) return;
      if (file.size > 25 * 1024 * 1024) throw Error('archive-limit');
      const safe = await openZip(await file.arrayBuffer());
      if (active.current && live()) setResult(safe);
    })().catch(() => { if (active.current && live()) setFailed(true); });
    return () => { active.current = false; };
  }, [a.url]);
  useEffect(() => () => { if (preview?.image) URL.revokeObjectURL(preview.image); }, [preview]);
  useEffect(() => { const key = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); }; window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key); }, [onClose]);
  if (owner.identity !== identity || owner.privacy !== privacy || owner.url !== a.url) return null;
  const prefix = path ? path + '/' : '';
  const items = result?.entries.filter(e => e.path.startsWith(prefix) && !e.path.slice(prefix.length).includes('/'))
    .sort((x,y) => Number(y.directory) - Number(x.directory) || x.name.localeCompare(y.name));
  async function action(entry: {path:string; name:string}, view: boolean) {
    if (!result || busyRef.current || !live()) return;
    busyRef.current = true; setBusy(entry.path); setMemberError(false);
    try {
      // Volver a pedir el adjunto asegura que el permiso aún existe antes de extraer.
      const file = await client.fetchBlob(a.url);
      if (!active.current || !live()) return;
      if (file.size > 25 * 1024 * 1024) throw Error('archive-limit');
      const fresh = await openZip(await file.arrayBuffer());
      const textFile = /\.(txt|md|json|csv|log|xml|html?|css|js|ts|tsx|jsx|py|java|rs|yml|yaml|ini|sql)$/i.test(entry.name);
      const blob = await extractMember(fresh, entry.path, view ? (textFile ? 1024 * 1024 : 5 * 1024 * 1024) : undefined);
      if (!active.current || !live()) return;
      if (view) {
        if (textFile) { const text = await blob.text(); if (active.current && live()) setPreview({ name: entry.name, text }); return; }
        const type = await imageKind(blob);
        if (!active.current || !live()) return;
        setPreview({ name: entry.name, image: URL.createObjectURL(blob.slice(0, blob.size, type)) }); return;
      }
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url; link.download = entry.name; document.body.appendChild(link); link.click(); link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch { if (active.current && live()) setMemberError(true); } finally { busyRef.current = false; if (active.current && live()) setBusy(''); }
  }
  return createPortal(<div className="zip-reader" role="dialog" aria-modal="true" aria-label={a.name}>
    <header className="zip-reader-bar"><button type="button" className="icon-btn" onClick={onClose} aria-label={en ? 'Close' : 'Cerrar'}>×</button><strong className="zip-title">{a.name}</strong><button type="button" className="btn small" onClick={() => void downloadAttachment(a)}>{en ? 'Download ZIP' : 'Descargar ZIP'}</button></header>
    <div className="zip-content"><p className="zip-note">{en ? 'Browse the ZIP and choose individual files to download. Files up to 25 MB.' : 'Explora el ZIP y elige qué archivos descargar. Hasta 25 MB por archivo.'}</p>
      {path && <button type="button" className="btn small" onClick={() => setPath(path.split('/').slice(0,-1).join('/'))}>← {en ? 'Back' : 'Volver'}</button>}
      <p className="zip-path">{path || (en ? 'ZIP contents' : 'Contenido del ZIP')}</p>
      {failed ? <p role="alert">{en ? 'Unable to open this ZIP. It may be protected, damaged or too large.' : 'No se puede abrir este ZIP. Puede estar protegido, dañado o ser demasiado grande.'}</p> : !result ? <p>{en ? 'Opening ZIP…' : 'Abriendo ZIP…'}</p> : !items?.length ? <p>{en ? 'This folder is empty.' : 'Esta carpeta está vacía.'}</p> : <ul className="zip-list">{items.map(entry => <li key={entry.path}><span aria-hidden="true">{entry.directory ? '📁' : '📄'}</span><span className="zip-entry-name">{entry.name}</span>{entry.directory ? <button type="button" className="btn small" onClick={() => setPath(entry.path)}>{en ? 'Open' : 'Abrir'}</button> : <><button type="button" className="btn small" disabled={!!busy} hidden={!/\.(txt|md|json|csv|log|xml|html?|css|js|ts|tsx|jsx|py|java|rs|yml|yaml|ini|sql|png|jpe?g)$/i.test(entry.name)} onClick={() => void action(entry, true)}>{en ? 'Preview' : 'Ver'}</button><button type="button" className="btn small" disabled={!!busy} onClick={() => void action(entry, false)}>{busy === entry.path ? '…' : en ? 'Download' : 'Descargar'}</button></>}</li>)}</ul>}
      {preview && <section className="zip-preview"><div className="zip-preview-heading"><strong>{preview.name}</strong><button type="button" className="btn small" onClick={() => setPreview(null)}>{en ? 'Close preview' : 'Cerrar vista'}</button></div>{preview.image ? <img src={preview.image} alt={preview.name} /> : <pre>{preview.text}</pre>}</section>}
      {memberError && <p role="alert">{en ? 'Could not open this file. It may be damaged, unsupported or too large.' : 'No se pudo abrir este archivo. Puede estar dañado, no ser compatible o ser demasiado grande.'}</p>}
    </div>
  </div>, document.body);
}
