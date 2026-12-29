/**
 * /microsoft — quien administra Microsoft en una empresa aprueba chaggu por toda su gente, una sola vez (CH140, docs/CORREO.md). Se abre sin
 * cuenta: ese enlace se lo manda alguien de su equipo, y casi nunca es de chaggu. API: ms-approval.ts.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { apiUrl } from '../app-client.ts';
import { getLang } from '../i18n.ts';
import { Icon } from '../icons.tsx';
import { asset, queryParam } from '../router.ts';
import { copyApprove } from './MsAdmin.tsx';
import './Microsoft.css';

const tr = (es: string, en: string) => (getLang() === 'en' ? en : es);
type End = 'ok' | 'cancelled' | 'failed' | 'expired' | 'off';
const endOf = (): End | null => { const e = queryParam('error'); return queryParam('ok') ? 'ok' : !e ? null : e === 'cancelled' || e === 'expired' || e === 'off' ? e : 'failed'; };

/** Lo que Microsoft le va a mostrar, dicho en palabras y con el nombre que tiene allá. */
const ASKS = (): { icon: string; name: string; what: string; as: string }[] => [
  { icon: 'mail', name: tr('Correo', 'Email'), what: tr('Leer, buscar, escribir y enviar correos.', 'Read, search, write and send email.'), as: 'Mail.ReadWrite, Mail.Send' },
  { icon: 'thread', name: 'Teams', what: tr('Leer y responder sus chats. Los canales no.', 'Read and reply to their chats. Not channels.'), as: 'Chat.ReadWrite' },
  { icon: 'calendar', name: tr('Calendario', 'Calendar'), what: tr('Ver sus horas ocupadas y crear reuniones.', 'See their busy times and create meetings.'), as: 'Calendars.ReadWrite' },
  { icon: 'person', name: tr('Perfil', 'Profile'), what: tr('Su nombre y su correo, para saber qué cuenta es.', 'Their name and email, to know which account it is.'), as: 'User.Read' },
];

export default function MicrosoftScreen() {
  const [end] = useState(endOf);
  // Copiar la dirección de la barra no debe llevarse el resultado.
  useEffect(() => { document.title = tr('Aprobar chaggu en Microsoft', 'Approve chaggu in Microsoft'); if (location.search) history.replaceState(null, '', location.pathname); return () => { document.title = 'chaggu'; }; }, []);
  const go = (label: string) => <a className="btn primary msa-go" href={apiUrl('/api/v1/auth/microsoft/approve')}>{label}</a>;
  if (end === 'ok') return (
    <Page>
      <span className="msa-mark is-ok"><Icon name="check" size={26} /></span>
      <h1>{tr('Listo, tu empresa ya lo aprobó', 'Done, your company approved it')}</h1>
      <p>{tr('Quien lo necesite ya puede conectar su Outlook y su Teams desde chaggu. No tienes que hacer nada más: puedes cerrar esta página.', 'Whoever needs it can now connect their Outlook and Teams from chaggu. There’s nothing else to do: you can close this page.')}</p>
      <Undo />
    </Page>
  );
  if (end) return (
    <Page>
      <span className="msa-mark"><Icon name="shield" size={24} /></span>
      <h1>{end === 'cancelled' ? tr('No se aprobó', 'It wasn’t approved') : end === 'off' ? tr('Ahora no se puede', 'Not available right now') : tr('No se pudo terminar', 'It couldn’t be completed')}</h1>
      <p>{end === 'cancelled' ? tr('Se canceló en Microsoft y no cambió nada.', 'It was cancelled in Microsoft and nothing changed.')
        : end === 'off' ? tr('La conexión con Microsoft está apagada en este momento. Intenta más tarde.', 'The Microsoft connection is off at the moment. Try again later.')
        : end === 'expired' ? tr('Pasó mucho tiempo o se abrió en otro navegador. No cambió nada: empieza otra vez.', 'It took too long or was opened in another browser. Nothing changed: start again.')
        : tr('Microsoft no lo aceptó y no cambió nada. Revisa que entras con la cuenta que administra tu empresa.', 'Microsoft didn’t accept it and nothing changed. Check that you sign in with the account that manages your company.')}</p>
      {end !== 'off' && go(tr('Intentar otra vez', 'Try again'))}
    </Page>
  );
  return (
    <Page>
      <h1>{tr('Aprueba chaggu para tu empresa', 'Approve chaggu for your company')}</h1>
      <p>{tr('Alguien de tu equipo quiere usar su Outlook o su Teams dentro de chaggu, el chat para trabajar con otras empresas. Microsoft pide que lo apruebe quien administra la empresa, una sola vez.',
        'Someone on your team wants to use their Outlook or Teams inside chaggu, the chat for working with other companies. Microsoft asks whoever manages the company to approve it, just once.')}</p>
      {go(tr('Aprobar en Microsoft', 'Approve in Microsoft'))}
      <p className="msa-who">{tr('Entra con una cuenta que administre la empresa o sus aplicaciones. No necesitas cuenta de chaggu.', 'Sign in with an account that manages the company or its apps. You don’t need a chaggu account.')}</p>
      <section aria-labelledby="msa-asks"><h2 id="msa-asks">{tr('Lo que chaggu podrá hacer con la cuenta de quien la conecte', 'What chaggu can do with the account of whoever connects it')}</h2>
        <ul className="msa-asks">{ASKS().map((a) => <li key={a.as}><Icon name={a.icon as 'mail'} size={20} /><div><b>{a.name}</b><span>{a.what}</span><small>{a.as}</small></div></li>)}</ul></section>
      <section aria-labelledby="msa-know"><h2 id="msa-know">{tr('Antes de aprobar', 'Before you approve')}</h2>
        <ul className="msa-know">
          <li>{tr('Aprobar no conecta a nadie. Cada persona decide si conecta su cuenta, y nadie más ve lo suyo.', 'Approving doesn’t connect anyone. Each person decides whether to connect their account, and nobody else sees what’s theirs.')}</li>
          <li>{tr('chaggu no copia buzones ni chats: los lee en el momento. Solo guarda lo que esa persona lleva a un chat, fija o responde desde chaggu.', 'chaggu doesn’t copy mailboxes or chats: it reads them live. It only keeps what that person brings into a chat, pins or replies from chaggu.')}</li>
          <li>{tr('Microsoft va a decir que la app no está verificada. Es cierto: todavía no hemos hecho ese trámite.', 'Microsoft will say the app is unverified. That’s true: we haven’t completed that process yet.')}</li>
          <li><Undo /></li>
        </ul></section>
      <p className="msa-foot">{tr('¿No administras Microsoft en tu empresa?', 'Don’t manage Microsoft at your company?')} <button type="button" className="link-btn" onClick={copyApprove}>{tr('Copia el enlace', 'Copy the link')}</button> {tr('y mándaselo a quien sí.', 'and send it to whoever does.')}</p>
    </Page>
  );
}
const Undo = () => <span className="msa-undo">{tr('Se puede quitar cuando quieras en Microsoft Entra › Aplicaciones empresariales › Chaggu.', 'You can remove it anytime in Microsoft Entra › Enterprise applications › Chaggu.')}</span>;
function Page({ children }: { children: ReactNode }) {
  const es = getLang() !== 'en', site = 'https://www.chaggu.com';
  return (
    <main className="msa">
      <a href={site} className="msa-logo"><img src={asset('/chaggu-logo.svg')} alt="chaggu" width={112} height={49} /></a>
      {children}
      <footer><a href={`${site}${es ? '/privacidad/' : '/en/privacy/'}`} target="_blank" rel="noreferrer">{tr('Privacidad', 'Privacy')}</a><a href={`${site}${es ? '/terminos/' : '/en/terms/'}`} target="_blank" rel="noreferrer">{tr('Términos', 'Terms')}</a></footer>
    </main>
  );
}
