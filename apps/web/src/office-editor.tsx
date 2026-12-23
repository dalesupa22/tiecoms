/**
 * Editar Word, Excel y PowerPoint del chat (docs/EDITAR-OFFICE.md). La pantalla de edición la sirve el API
 * (la misma que usan iPhone y Android); aquí solo va a pantalla completa en un marco, en su propia raíz para
 * que no se cierre cuando llega un mensaje o se cambia de chat.
 */
import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { AttachmentDTO } from '@tiecoms/contracts';
import { apiUrl, client, useClient } from './app-client.ts';
import { errorText, getLang, t } from './i18n.ts';
import { toast } from './menu.tsx';

const EDITABLE = /\.(docx?|xlsx?|pptx?|odt|ods|odp)$/i;
export const isEditableDocument = (a: AttachmentDTO) => EDITABLE.test(a.name) && a.url === `/api/v1/attachments/${a.id}` && a.sizeBytes <= 25 * 1024 * 1024;

let status: { identity: unknown; edit: Promise<boolean> } | null = null;
/** ¿El servidor tiene editor? Se pregunta una vez por sesión. */
export function useOfficeEdit() {
  const identity = useClient(() => client.getSessionIdentity());
  const [on, setOn] = useState(false);
  useEffect(() => {
    let alive = true;
    if (status?.identity !== identity) {
      const next = { identity, edit: client.officeStatus().then((s) => s.edit) };
      next.edit.catch(() => { if (status === next) status = null; });
      status = next;
    }
    status.edit.then((v) => { if (alive) setOn(v); }, () => { if (alive) setOn(false); });
    return () => { alive = false; };
  }, [identity]);
  return on;
}

export function openOfficeEditor(a: AttachmentDTO) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  root.render(<OfficeEditor a={a} onClose={() => { root.unmount(); host.remove(); }} />);
}

function OfficeEditor({ a, onClose }: { a: AttachmentDTO; onClose: () => void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const identity = useClient(() => client.getSessionIdentity());
  const [owner] = useState(identity);
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    client.officeSession(a.id, getLang() === 'en' ? 'en' : 'es')
      .then((s) => { if (alive) setSrc(apiUrl(s.path)); })
      .catch((e) => { if (alive) { toast(errorText(e)); onClose(); } });
    return () => { alive = false; };
  }, [a.id]);
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.source === frame.current?.contentWindow && e.data?.type === 'chaggu-office-close') onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      try { (frame.current?.contentWindow as (Window & { chagguOfficeClose?: () => void }) | null)?.chagguOfficeClose?.(); } catch { /* otro origen (escritorio): se cierra con × */ }
    };
    window.addEventListener('message', onMessage);
    window.addEventListener('keydown', onKey, true);
    return () => { window.removeEventListener('message', onMessage); window.removeEventListener('keydown', onKey, true); };
  }, [onClose]);
  useEffect(() => { if (identity !== owner) onClose(); }, [identity]);
  return (
    <div className="office-editor" role="dialog" aria-modal="true" aria-label={a.name}>
      {src ? <iframe ref={frame} src={src} title={a.name} allow="clipboard-read; clipboard-write; fullscreen" />
        : <div className="pdf-msg"><span className="pdf-spin" /> {t('common.loading')}</div>}
    </div>
  );
}
