import { useCallback, useEffect, useRef, useState } from 'react';
import type { TeamsChatDTO, TeamsConnectionDTO, TeamsMessageDTO } from '@tiecoms/contracts';
import { client } from '../app-client.ts';
import { errorText, locale, t } from '../i18n.ts';
import { toast } from '../menu.tsx';
import { prepareMeetingProof, takeMeetingProof, clearMeetingProof } from '../meeting-oauth.ts';

/**
 * Microsoft Teams (docs/TEAMS.md): conectar la cuenta de trabajo, ver los chats y responder.
 * Todo se lee en vivo de Microsoft; la lista se refresca cada pocos segundos mientras la pantalla está abierta.
 */
const enc = (id: string) => encodeURIComponent(id);
const api = {
  connection: () => client.request<TeamsConnectionDTO>('/teams/connection'),
  start: (proofChallenge: string) => client.request<{ url: string }>('/teams/connect', { method: 'POST', json: { platform: 'web', proofChallenge } }),
  confirm: (receipt: string, proofVerifier: string) => client.request<{ ok: true; accountEmail: string | null }>('/teams/connect/confirm', { method: 'POST', json: { receipt, proofVerifier } }),
  disconnect: () => client.request('/teams/connection', { method: 'DELETE' }),
  chats: (fresh = false) => client.request<{ chats: TeamsChatDTO[]; nextPage: string | null }>(`/teams/chats${fresh ? '?fresh=1' : ''}`),
  messages: (id: string) => client.request<{ messages: TeamsMessageDTO[]; nextPage: string | null }>(`/teams/chats/${enc(id)}/messages`),
  send: (id: string, text: string) => client.request<TeamsMessageDTO>(`/teams/chats/${enc(id)}/messages`, { method: 'POST', json: { text } }),
  read: (id: string) => client.request(`/teams/chats/${enc(id)}/read`, { method: 'POST', json: {} }),
};
const LIST_EVERY = 15_000;
const CHAT_EVERY = 6_000;

function when(iso: string | null) {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString(locale(), { day: 'numeric', month: 'short' });
}
const queryParam = (k: string) => new URLSearchParams(location.search).get(k);
const initials = (s: string) => s.split(/[\s,]+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || 'T';

export async function connectTeams() {
  const session = client.getSessionIdentity();
  try {
    const userId = client.getState().data?.me.id;
    if (!userId) return;
    const proof = await prepareMeetingProof(sessionStorage, userId, 'teams', () => client.getSessionIdentity() === session);
    const { url } = await api.start(proof);
    if (client.getSessionIdentity() === session) window.location.assign(url);
  } catch (e) { clearMeetingProof(sessionStorage); toast(errorText(e)); }
}

/** Al volver de Microsoft a /teams?teams=1&receipt=…: canjea el recibo con la prueba de este navegador. */
function useConfirmReturn(onDone: () => void) {
  useEffect(() => {
    if (!queryParam('teams')) return;
    const receipt = queryParam('receipt'); const error = queryParam('error');
    history.replaceState(null, '', location.pathname);
    const userId = client.getState().data?.me.id;
    if (receipt && userId) {
      try {
        const verifier = takeMeetingProof(sessionStorage, userId, 'teams');
        void api.confirm(receipt, verifier).then(() => { toast(t('teams.connectedToast')); onDone(); }).catch((e) => toast(errorText(e)));
      } catch (e) { toast(errorText(e)); }
    } else {
      clearMeetingProof(sessionStorage);
      if (error) toast(error === 'cancelled' ? t('teams.cancelledToast') : error === 'admin_consent' ? t('teams.adminToast') : t('teams.failedToast', { code: error }));
    }
  }, []);
}

export function TeamsScreen() {
  const [conn, setConn] = useState<TeamsConnectionDTO | null>(null);
  const [chats, setChats] = useState<TeamsChatDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [onlyUnread, setOnlyUnread] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const loadConn = useCallback(() => api.connection().then((c) => { if (alive.current) setConn(c); }).catch((e) => setError(errorText(e))), []);
  const loadChats = useCallback((fresh = false) => api.chats(fresh)
    .then((r) => { if (alive.current) { setChats(r.chats); setError(null); } })
    .catch((e) => { if (alive.current) setError(errorText(e)); }), []);
  useConfirmReturn(() => { void loadConn(); });
  useEffect(() => { void loadConn(); }, [loadConn]);
  const active = conn?.status === 'active';
  useEffect(() => {
    if (!active) return;
    void loadChats(true);
    const h = setInterval(() => { if (document.visibilityState === 'visible') void loadChats(); }, LIST_EVERY);
    return () => clearInterval(h);
  }, [active, loadChats]);

  const needle = q.trim().toLowerCase();
  const visible = (chats ?? []).filter((c) => !c.hidden || c.unread)
    .filter((c) => !onlyUnread || c.unread)
    .filter((c) => !needle || c.title.toLowerCase().includes(needle) || c.members.some((m) => m.toLowerCase().includes(needle)) || (c.lastPreview ?? '').toLowerCase().includes(needle));
  const open = chats?.find((c) => c.id === openId) ?? null;
  const unread = (chats ?? []).filter((c) => c.unread).length;

  async function disconnect() {
    if (!confirm(t('teams.disconnectConfirm'))) return;
    try { await api.disconnect(); setChats(null); setOpenId(null); void loadConn(); } catch (e) { toast(errorText(e)); }
  }
  /** Lo que se lee aquí queda leído también en Teams. */
  function openChat(c: TeamsChatDTO) {
    setOpenId(c.id);
    if (c.unread) {
      setChats((l) => l?.map((x) => (x.id === c.id ? { ...x, unread: false } : x)) ?? l);
      void api.read(c.id).catch(() => {});
    }
  }

  return (
    <div className="page"><div className="page-narrow">
      <div className="row" style={{ flexWrap: 'wrap' }}>
        <h1 className="grow">{t('teams.title')}</h1>
        {active && <button className="btn small" onClick={() => void loadChats(true)}>↻ {t('teams.refresh')}</button>}
      </div>
      <p className="muted" style={{ margin: '0 0 16px', maxWidth: 680 }}>{t('teams.intro')}</p>

      <div className="wa-accounts">
        {conn && (
          <div className={`card wa-account is-${active ? 'connected' : conn.status === 'reconnect' ? 'expired' : 'pending'}`}>
            <div className="row">
              <span className="wa-logo teams-logo" aria-hidden>T</span>
              <span className="grow" style={{ minWidth: 0 }}>
                <b>{conn.displayName ?? 'Microsoft Teams'}</b> <span className="tag">Teams</span>
                {conn.accountEmail && <span className="small muted ellipsis" style={{ display: 'block' }}>{conn.accountEmail}</span>}
              </span>
              {active && <span className="wa-dot is-connected" title={t('teams.connected')} />}
            </div>
            <div className="small" style={{ marginTop: 8 }}>
              <b>{active ? t('teams.connected') : conn.status === 'reconnect' ? t('teams.reconnectNeeded') : t('teams.notConnected')}</b>
              {active && chats && <span className="muted"> · {t('teams.counts', { chats: chats.length, unread })}</span>}
            </div>
            {!conn.available && <div className="hint" style={{ marginTop: 8 }}>{conn.unavailableReason}</div>}
            {conn.available && !active && (
              <div style={{ marginTop: 10, display: 'grid', gap: 8 }}>
                <div className="hint">🔒 {t('teams.privacy')}</div>
                <div className="row"><button className="btn primary" onClick={() => void connectTeams()}>{conn.status === 'reconnect' ? t('teams.reconnect') : t('teams.connect')}</button></div>
              </div>
            )}
            {conn.status !== 'none' && (
              <div className="row" style={{ marginTop: 10, justifyContent: 'flex-end' }}>
                <button className="btn ghost small" onClick={() => void disconnect()}>{t('teams.disconnect')}</button>
              </div>
            )}
          </div>
        )}
      </div>

      {error && <div className="error" style={{ marginTop: 12 }}>{error}</div>}

      {active && (
        <>
          <div className="row wa-toolbar" style={{ margin: '22px 0 12px', flexWrap: 'wrap' }}>
            <input className="input grow" style={{ minWidth: 180 }} placeholder={t('teams.search')} value={q} onChange={(e) => setQ(e.target.value)} />
            <div className="seg" style={{ minWidth: 220 }}>
              <button className={!onlyUnread ? 'on' : ''} onClick={() => setOnlyUnread(false)}>{t('teams.all')}</button>
              <button className={onlyUnread ? 'on' : ''} onClick={() => setOnlyUnread(true)}>{t('teams.unread')}{unread ? ` · ${unread}` : ''}</button>
            </div>
          </div>
          <div className={`wa-split ${open ? 'has-open' : ''}`}>
            <div className="list wa-list">
              {chats === null && <div className="empty">{t('common.loading')}</div>}
              {chats && visible.length === 0 && <div className="empty">{t('teams.noChats')}</div>}
              {visible.map((c) => (
                <div key={c.id} className={`card wa-chat ${open?.id === c.id ? 'active' : ''} ${c.unread ? 'unread' : ''}`}>
                  <button className="wa-chat-main" onClick={() => openChat(c)}>
                    <span className="wa-av teams-av" aria-hidden>{c.kind === 'oneOnOne' ? initials(c.title) : c.kind === 'meeting' ? '📅' : '👥'}</span>
                    <span className="grow" style={{ minWidth: 0 }}>
                      <span className="row" style={{ gap: 6 }}>
                        <b className="ellipsis grow">{c.title}</b>
                        <span className="small muted">{when(c.lastMessageAt)}</span>
                      </span>
                      <span className="small muted ellipsis" style={{ display: 'block' }}>{c.lastPreview ?? ''}</span>
                      {c.kind !== 'oneOnOne' && c.memberCount > 0 && (
                        <span className="row" style={{ gap: 6, marginTop: 4 }}><span className="tag">{t('teams.members', { n: c.memberCount })}</span></span>
                      )}
                    </span>
                    {c.unread && <span className="pill teams-pill">●</span>}
                  </button>
                </div>
              ))}
            </div>
            {open && <ChatPanel key={open.id} c={open} onClose={() => setOpenId(null)} onSent={() => void loadChats(true)} />}
          </div>
        </>
      )}
    </div></div>
  );
}

function ChatPanel({ c, onClose, onSent }: { c: TeamsChatDTO; onClose: () => void; onSent: () => void }) {
  const [messages, setMessages] = useState<TeamsMessageDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const last = useRef<string | null>(null);
  const load = useCallback(() => api.messages(c.id).then((r) => {
    setMessages(r.messages); setError(null);
    const top = r.messages[r.messages.length - 1]?.id ?? null;
    if (top !== last.current) { last.current = top; requestAnimationFrame(() => box.current?.scrollTo({ top: box.current.scrollHeight })); }
  }).catch((e) => { setError(errorText(e)); setMessages((m) => m ?? []); }), [c.id]);
  useEffect(() => {
    void load();
    const h = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, CHAT_EVERY);
    return () => clearInterval(h);
  }, [load]);

  async function send() {
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true);
    try {
      const m = await api.send(c.id, body);
      setText('');
      setMessages((l) => [...(l ?? []), m]);
      last.current = m.id;
      requestAnimationFrame(() => box.current?.scrollTo({ top: box.current.scrollHeight }));
      onSent();
    } catch (e) { toast(errorText(e)); } finally { setBusy(false); }
  }

  return (
    <aside className="card wa-panel">
      <div className="row" style={{ padding: '12px 14px', borderBottom: '1px solid var(--line)' }}>
        <b className="grow ellipsis">{c.title}</b>
        {c.webUrl && <a className="icon-btn" href={c.webUrl} target="_blank" rel="noreferrer noopener" title={t('teams.openInTeams')} aria-label={t('teams.openInTeams')}>↗</a>}
        <button className="icon-btn" onClick={onClose} aria-label={t('common.close')}>×</button>
      </div>
      {c.kind !== 'oneOnOne' && c.members.length > 0 && (
        <div className="small muted ellipsis" style={{ padding: '6px 14px', borderBottom: '1px solid var(--line)' }}>{c.members.join(', ')}</div>
      )}
      <div className="wa-msgs" ref={box}>
        {messages === null && <div className="hint">{t('common.loading')}</div>}
        {error && <div className="error">{error}</div>}
        {messages?.length === 0 && !error && <div className="hint">{t('teams.noMessages')}</div>}
        {messages?.filter((m) => !m.system).map((m) => (
          <div key={m.id} className={`wa-msg ${m.fromMe ? 'me' : ''}`}>
            {!m.fromMe && c.kind !== 'oneOnOne' && <div className="wa-author">{m.author ?? t('teams.someone')}</div>}
            {m.deleted
              ? <div className="muted" style={{ fontStyle: 'italic' }}>{t('teams.deleted')}</div>
              : <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{m.body}</div>}
            {m.attachments.map((a, i) => (
              <div key={i} className="small">📎 {a.url ? <a href={a.url} target="_blank" rel="noreferrer noopener">{a.name}</a> : a.name}</div>
            ))}
            <div className="wa-time">{new Date(m.sentAt).toLocaleString(locale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}{m.edited ? ` · ${t('teams.edited')}` : ''}</div>
          </div>
        ))}
      </div>
      <div className="wa-panel-foot">
        <div className="row" style={{ alignItems: 'flex-end' }}>
          <textarea className="input grow" rows={2} placeholder={t('teams.writePh')} value={text} disabled={busy}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }} />
          <button className="btn primary" disabled={busy || !text.trim()} onClick={() => void send()}>{t('teams.send')}</button>
        </div>
        <div className="small muted" style={{ marginTop: 6 }}>{t('teams.sendHint')}</div>
      </div>
    </aside>
  );
}
