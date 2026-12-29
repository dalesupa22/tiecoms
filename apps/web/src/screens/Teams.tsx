/**
 * Conectar Microsoft Teams (CH140, docs/TEAMS.md). Los chats no se leen aquí sino en el de cada persona o grupo de chaggu: esta pantalla
 * conecta la cuenta de trabajo, dice en dónde ya se ve lo hablado y la desconecta.
 */
import { useEffect, useState } from 'react';
import type { TeamsConnectionDTO } from '@tiecoms/contracts';
import { client, useClient } from '../app-client.ts';
import { onYes } from '../asking.tsx';
import { dropTeams, loadTeamsBook, openTab, useCanales } from '../canales.ts';
import { withDirect } from '../direct.ts';
import { errorText, t } from '../i18n.ts';
import { Icon } from '../icons.tsx';
import { TeamsIcon } from '../mail-bits.tsx';
import { clearMeetingProof, prepareMeetingProof, takeMeetingProof } from '../meeting-oauth.ts';
import { OAUTH_FROM, leaveTo, useOauthReturn } from '../oauth-return.ts';
import { toast } from '../menu.tsx';
import { navigate } from '../router.ts';
import { Avatar, conversationTitle, personById } from '../ui.tsx';
import { MsAdmin } from './MsAdmin.tsx';
import '../canales.css';

/** Se va a Microsoft y vuelve a /teams. La prueba queda en este navegador: el regreso no sirve en ningún otro. */
async function connect() {
  const session = client.getSessionIdentity(), me = client.getState().data?.me.id;
  if (!me) return;
  try {
    const proof = await prepareMeetingProof(sessionStorage, me, 'teams', () => client.getSessionIdentity() === session);
    const { url } = await client.connectTeams(proof, OAUTH_FROM);
    if (client.getSessionIdentity() === session) leaveTo(url);
  } catch (e) { clearMeetingProof(sessionStorage); throw e; }
}
/** De vuelta de Microsoft: /teams?teams=1&receipt=… o &error=… */
function useReturn(done: () => void, admin: () => void) {
  useOauthReturn('/teams', () => {
    const q = new URLSearchParams(location.search), receipt = q.get('receipt'), error = q.get('error'), me = client.getState().data?.me.id;
    if (!q.get('teams')) return;
    history.replaceState(null, '', location.pathname);
    if (receipt && me) {
      try { void client.confirmTeams(receipt, takeMeetingProof(sessionStorage, me, 'teams')).then(() => { toast(t('teams.done')); done(); }, (e) => toast(errorText(e))); } catch (e) { toast(errorText(e)); }
      return;
    }
    clearMeetingProof(sessionStorage);
    if (error === 'admin_consent') admin(); else if (error) toast(t(error === 'cancelled' ? 'mail.cancelledToast' : 'teams.failed'));
  });
}

export function TeamsScreen() {
  const d = useClient((s) => s.data)!, book = useCanales((s) => s.teamsBook), [conn, setConn] = useState<TeamsConnectionDTO | null>(null), [error, setError] = useState<unknown>(null), [admin, setAdmin] = useState(false), [busy, setBusy] = useState(false);
  const load = () => client.teamsConnection().then((c) => { setConn(c); setError(null); }, setError);
  useEffect(() => { void load(); void loadTeamsBook(); }, []);
  useReturn(() => { setAdmin(false); void load(); void dropTeams(); }, () => setAdmin(true));
  const go = () => { setBusy(true); void connect().then(() => setBusy(OAUTH_FROM === 'web'), (e) => { setBusy(false); toast(errorText(e)); }); };
  const off = () => onYes(t('teams.offAsk'), t('mail.disconnect'), () => client.disconnectTeams().then(() => { void load(); void dropTeams(); }, (e) => toast(errorText(e))));
  const on = conn?.status === 'active', there = !on || book?.status !== 'active' ? [] : [
    ...book.people.flatMap((id) => { const p = personById(d, id); return p ? [{ key: id, name: p.name, face: <Avatar person={p} org={null} size={34} />, open: () => void withDirect(id, (c) => { openTab(c, 'teams'); navigate(`/c/${c}`); }) }] : []; }),
    ...book.chats.flatMap((id) => { const c = d.conversations.find((x) => x.id === id); return c && c.kind !== 'direct' ? [{ key: id, name: conversationTitle(d, c), face: <span className="ch-group-ico"><Icon name="people" size={17} /></span>, open: () => { openTab(id, 'teams'); navigate(`/c/${id}`); } }] : []; }),
  ];
  return (
    <div className="page mail-page teams-page">
      <div className="page-head"><h1 className="serif">Microsoft Teams</h1></div>
      <p className="muted">{t('teams.how')}</p>
      {!!error && <div className="error" role="alert">{errorText(error)} <button type="button" className="link-btn" onClick={() => void load()}>{t('chat.retry')}</button></div>}
      {!conn && !error && <div className="muted" role="status">{t('common.loading')}</div>}
      {conn && <div className="mail-connect"><div className="card conv-card">
        <TeamsIcon size={30} />
        <span className="grow teams-who"><b className="ellipsis">{(conn.status !== 'none' && (conn.accountEmail ?? conn.displayName)) || t('teams.yours')}</b>
          <span className={`small ${!conn.closed && (conn.status === 'reconnect' || !conn.available) ? 'error' : 'muted'}`}>{conn.closed ? t('err.provider_closed') : !conn.available ? conn.unavailableReason : on ? t('teams.on') : conn.status === 'reconnect' ? t('mail.reconnectHint') : t('teams.work')}</span></span>
        {conn.available && !on && <button type="button" className="btn small primary" disabled={busy} onClick={go}>{t(conn.status === 'reconnect' ? 'mail.reconnect' : 'mail.connect')}</button>}
        {conn.status !== 'none' && <button type="button" className="btn small ghost" onClick={off}>{t('mail.disconnect')}</button>}
      </div></div>}
      {conn?.available && !on && (admin || conn.status === 'none') && <MsAdmin asked={admin} />}
      {there.length > 0 && <section className="teams-there" aria-labelledby="teams-there"><h2 id="teams-there">{t('teams.there')}</h2>
        <div>{there.map((x) => <button key={x.key} type="button" onClick={x.open}>{x.face}<span className="ellipsis">{x.name}</span></button>)}</div></section>}
      {on && book?.status === 'active' && !there.length && <p className="hint">{t('teams.nobody')}</p>}
      <p className="hint"><Icon name="lock" size={14} /> {t('teams.private')}</p>
    </div>
  );
}
