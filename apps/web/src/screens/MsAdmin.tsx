import { useState } from 'react';
import { appLink } from '../app-links.ts';
import { getLang } from '../i18n.ts';
import { Icon } from '../icons.tsx';
import { copyText, toast } from '../menu.tsx';
import './MsAdmin.css';

const tr = (es: string, en: string) => (getLang() === 'en' ? en : es);
/** La página que abre quien administra Microsoft en esa empresa (Microsoft.tsx). No pide cuenta de chaggu. */
export const approveLink = () => appLink('/microsoft');
export const copyApprove = () => void copyText(approveLink()).then((ok) => toast(ok ? tr('Enlace copiado', 'Link copied') : tr('No se pudo copiar', 'Could not copy')));

/**
 * En muchas empresas Microsoft no deja conectar Outlook ni Teams hasta que alguien de sistemas lo apruebe, y ahí la persona se queda sin saber
 * qué hacer. `asked`: acaba de pasarle. Si no, es una línea para quien se encontró con eso y cerró la página de Microsoft.
 */
export function MsAdmin({ asked = false }: { asked?: boolean }) {
  const [open, setOpen] = useState(false);
  if (!asked && !open) return <button type="button" className="link-btn small ms-ask" onClick={() => setOpen(true)}>{tr('¿Microsoft te pide un administrador?', 'Is Microsoft asking for an admin?')}</button>;
  return (
    <div className="ms-admin" role={asked ? 'alert' : undefined}>
      <Icon name="shield" size={18} />
      <div>
        <b>{tr('Falta que tu empresa lo apruebe', 'Your company needs to approve it')}</b>
        <p>{tr('Lo hace una sola vez quien administra Microsoft en tu empresa, casi siempre alguien de sistemas. Mándale este enlace: no necesita cuenta de chaggu.',
          'Whoever manages Microsoft at your company, usually someone in IT, does it just once. Send them this link: they don’t need a chaggu account.')}</p>
        <div className="ms-admin-do">
          <button type="button" className="btn small primary" onClick={copyApprove}>{tr('Copiar enlace', 'Copy link')}</button>
          <a className="link-btn small" href={approveLink()} target="_blank" rel="noreferrer">{tr('Ver lo que va a aprobar', 'See what they’ll approve')}</a>
        </div>
      </div>
    </div>
  );
}
