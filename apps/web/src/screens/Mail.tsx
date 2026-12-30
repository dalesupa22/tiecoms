import { AttachmentsView } from './Attachments.tsx';
import { MailLiveReply } from './MailLiveReply.tsx';
import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { cleanSnippet, cleanSubject, isMailer, pathTo } from '@tiecoms/contracts';
import type { MailConnectionDTO, MailListItemDTO, MailMessageDTO, MailProvider, MessageDTO, SharedMailDTO, SharedMailCommentDTO, WaSharedItemDTO, AttachmentDTO } from '@tiecoms/contracts';
import { client, useClient } from '../app-client.ts';
import { errorText, locale, t } from '../i18n.ts';
import { Icon } from '../icons.tsx';
import { menuProps, openMenuAt, toast } from '../menu.tsx';
import { MailPinButton, MailPinRows, mailPinItems } from './MailPins.tsx';
/** Los pines al momento de abrir el menú (sin suscribirse). */
const pinsNow = () => client.getState().data?.mailPins ?? [];
import { navigate, queryParam } from '../router.ts';
import { Avatar, DialogBack, Modal, conversationTitle, initials, orgById, personById, personColor } from '../ui.tsx';
import { openCard, openDialog, quickTimes } from '../actions.tsx';
import { IssueDrawer } from '../later.tsx';
import { mailParts, mailSnippet } from '../mail-text.ts';
import { prepareMeetingProof, takeMeetingProof, clearMeetingProof } from '../meeting-oauth.ts';
import { OAUTH_FROM, leaveTo, useOauthReturn } from '../oauth-return.ts';
import { setDrag, type DragPayload } from '../grid-actions.ts';
import { NamedHere } from './AnonMode.tsx';
import { GgConsentBanner } from './Assistant.tsx';
import { GridSideButton, PinToGrid } from './Tray.tsx';
import { byThread, canMail, changed, loadBook, loadThread, personOf, threadKey, useCanales, type MailRow, type ThreadRef } from '../canales.ts';
import { toName } from '../correo-ramas.ts';
import { openWaDialog } from '../wa-privacy-ui.tsx';
import { MailOrThread, ThreadInCard, ThreadPane, names, snip } from './Canales.tsx';
import { MsAdmin } from './MsAdmin.tsx';
import { FilesIn } from './Escribir.tsx';
import { MailMeta } from './MailHead.tsx';
import { CommentsNoticeLine, ProviderIcon, WaIcon, cardQuote, openRemoteFile, type CardActions, type WaShared } from '../mail-bits.tsx';
export { CommentsNoticeLine, MailMeta, ProviderIcon, WaIcon, cardQuote, type CardActions, type WaShared };
import './MailReader.css';

/**
 * Correo en el chat (docs/CORREO.md): la lista es tu Gmail u Outlook en vivo; al llevar un correo a un chat
 * aparece como tarjeta con su icono, se comenta en su hilo y quien lo trajo lo responde o lo programa desde ahí.
 */

// ---------- Iconos de Gmail y Outlook ----------
const LABEL: Record<MailProvider | 'whatsapp', string> = { google: 'Gmail', microsoft: 'Outlook', whatsapp: 'WhatsApp' };
const SrcIcon = ({ provider, size = 22 }: { provider: MailProvider | 'whatsapp'; size?: number }) => (provider === 'whatsapp' ? <WaIcon size={size} /> : <ProviderIcon provider={provider} size={size} />);
/** Recibido ↙ o enviado ↗: se distingue de un vistazo en la lista y en la tarjeta. */
export const DirBadge = ({ out }: { out: boolean }) => <span className={`mail-dir ${out ? 'out' : 'in'}`} title={t(out ? 'mail.dir.out' : 'mail.dir.in')} aria-label={t(out ? 'mail.dir.out' : 'mail.dir.in')}>{out ? '↗' : '↙'}</span>;
const fmtDate = (iso: string | null) => {
  if (!iso) return '';
  const d = new Date(iso); const now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' });
  return d.toLocaleDateString(locale(), { day: 'numeric', month: 'short', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) });
};
const fmtWhen = (iso: string) => new Date(iso).toLocaleString(locale(), { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const who = (a: { name: string | null; email: string } | null | undefined) => (a ? a.name || a.email : '');
export const kb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
function Highlight({ text, q }: { text: string; q?: string }) {
  const words = (q ?? '').split(/\s+/).filter((w) => w.length > 1 && !w.includes(':'));
  if (!words.length) return <>{text}</>;
  const re = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
  return <>{text.split(re).map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : part))}</>;
}

// ---------- Conexión ----------
export function useMailConnections() {
  const [list, setList] = useState<MailConnectionDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () => client.mailConnections().then((l) => { setList(l); setError(null); }).catch((e) => setError(errorText(e)));
  useEffect(() => { void load(); }, []);
  return { list, error, reload: load };
}
export async function connectMail(p: MailProvider) {
  const session = client.getSessionIdentity();
  try {
    const userId = client.getState().data?.me.id;
    if (!userId) return;
    const proof = await prepareMeetingProof(sessionStorage, userId, p, () => client.getSessionIdentity() === session);
    const { url } = await client.connectMailProvider(p, proof, OAUTH_FROM);
    if (client.getSessionIdentity() === session) leaveTo(url);
  } catch (e) { clearMeetingProof(sessionStorage); toast(errorText(e)); }
}
/** Al volver del consentimiento a /correo?mail=1&provider=…&receipt=…: canjea el recibo con la prueba de este navegador.
 *  `onStuck`: su empresa pide que un administrador lo apruebe primero, o en Google quedaron casillas sin marcar. */
type Stuck = 'admin_consent' | 'missing_permission';
function useConfirmReturn(onDone: () => void, onStuck: (why: Stuck) => void) {
  useOauthReturn('/correo', () => {
    if (!queryParam('mail')) return;
    const p = queryParam('provider'); const receipt = queryParam('receipt'); const error = queryParam('error');
    history.replaceState(null, '', location.pathname);
    const userId = client.getState().data?.me.id;
    if (receipt && p && userId) {
      try {
        const verifier = takeMeetingProof(sessionStorage, userId, p);
        void client.confirmMailProvider(receipt, verifier).then((r) => { toast(t('mail.connectedToast', { name: LABEL[r.provider] })); void loadBook(true); onDone(); }).catch((e) => toast(errorText(e)));
      } catch (e) { toast(errorText(e)); }
    } else {
      clearMeetingProof(sessionStorage);
      if (error === 'admin_consent' || error === 'missing_permission') onStuck(error);
      else if (error) toast(error === 'cancelled' ? t('mail.cancelledToast') : t('mail.failedToast', { code: error }));
    }
  });
}

/** Ninguno está abierto todavía para su empresa: se dice una sola vez. */
const closedFor = (list: MailConnectionDTO[]) => list.length > 0 && list.every((c) => c.closed);
export function ConnectCards({ list, reload, stuck }: { list: MailConnectionDTO[]; reload: () => void; stuck?: Stuck | null }) {
  const admin = stuck === 'admin_consent', unticked = (c: MailConnectionDTO) => stuck === 'missing_permission' && c.provider === 'google' && c.status === 'none';
  const outlook = list.find((c) => c.provider === 'microsoft');
  const drop = (p: MailProvider, account?: string) => void changed(client.disconnectMailProvider(p, account)).then(reload).catch((e) => toast(errorText(e)));
  if (closedFor(list)) return <p className="muted">{t('err.provider_closed')}</p>;
  return (
    <div className="mail-connect">
      {list.map((c) => (
        <div key={c.provider} className="card conv-card">
          <ProviderIcon provider={c.provider} size={26} />
          <span className="grow" style={{ minWidth: 0 }}>
            <b style={{ display: 'block' }}>{c.label}</b>
            <span className={`small ${c.status === 'reconnect' || !c.available || unticked(c) ? 'error' : 'muted'}`} role={unticked(c) ? 'alert' : undefined} style={{ display: 'block' }}>
              {!c.available ? c.unavailableReason : c.status === 'active' ? t('mail.connectedAs', { email: c.accountEmail ?? '' }) : c.status === 'reconnect' ? t('mail.reconnectHint') : unticked(c) ? t('mail.unticked') : `${t('mail.connectHint')}${c.provider === 'google' ? ` ${t('mail.tickAll')}` : ''}`}
            </span>
          </span>
          {c.available && c.status !== 'active' && <button className="btn small primary" onClick={() => void connectMail(c.provider)}>{c.status === 'reconnect' ? t('mail.reconnect') : t('mail.connect')}</button>}
          {c.status !== 'none' && !(c.accounts && c.accounts.length > 1) && <button className="btn small ghost" onClick={() => drop(c.provider)}>{t('mail.disconnect')}</button>}
          {(c.accounts?.length ?? 0) > 1 && <ul className="mail-accounts">{c.accounts!.map((a) => <li key={a.id}><span className="grow ellipsis">{a.email}</span>{a.status === 'reconnect' && <span className="small error">{t('mail.reconnectHint')}</span>}<button className="btn small ghost" aria-label={`${t('mail.disconnect')} ${a.email ?? ''}`} onClick={() => drop(c.provider, a.id)}>{t('mail.disconnect')}</button></li>)}</ul>}
          {c.available && c.status === 'active' && <button className="link-btn small mail-other" onClick={() => void connectMail(c.provider)}>{t('ch.otherAccount', { name: c.label })}</button>}
        </div>
      ))}
      {outlook?.available && (outlook.status === 'none' || (admin && outlook.status !== 'active')) && <MsAdmin asked={admin} />}
      <div className="hint">{t('mail.privacyHint')}</div>
    </div>
  );
}

// ---------- Lista con búsqueda y filtros ----------
// Caché de esta pestaña (en memoria): volver a Correo o a un filtro ya visto pinta al instante y se refresca
// por detrás si tiene más de 20 s. La vista previa se precarga al pasar el cursor por la fila.
const LIST_CACHE = new Map<string, { items: MailListItemDTO[]; next: string | null; at: number }>();
const PREVIEW_CACHE = new Map<string, Promise<MailMessageDTO>>();
export const previewOf = (provider: MailProvider, id: string) => {
  const k = `${provider}:${id}`;
  let p = PREVIEW_CACHE.get(k);
  if (!p) {
    p = client.getMail(provider, id);
    p.catch(() => PREVIEW_CACHE.delete(k));
    PREVIEW_CACHE.set(k, p);
    if (PREVIEW_CACHE.size > 60) PREVIEW_CACHE.delete(PREVIEW_CACHE.keys().next().value!);
  }
  return p;
};
const HTML_PREVIEW_CACHE = new Map<string, Promise<string | null>>();
/** El diseño (HTML limpio) del correo en vivo; se pide aparte del texto para que el texto salga de una vez. */
export const liveHtmlOf = (provider: MailProvider, id: string) => {
  const k = `${provider}:${id}`;
  let p = HTML_PREVIEW_CACHE.get(k);
  if (!p) {
    p = client.liveMailHtml(provider, id).then((r) => r.html);
    p.catch(() => HTML_PREVIEW_CACHE.delete(k));
    HTML_PREVIEW_CACHE.set(k, p);
    if (HTML_PREVIEW_CACHE.size > 30) HTML_PREVIEW_CACHE.delete(HTML_PREVIEW_CACHE.keys().next().value!);
  }
  return p;
};
type Filters = { box: 'inbox' | 'sent' | 'all'; q: string; from: string; to: string; after: string; before: string; attachments: boolean; unread: boolean; label: string; range: string | null };
const EMPTY: Filters = { box: 'inbox', q: '', from: '', to: '', after: '', before: '', attachments: false, unread: false, label: '', range: null };

/** inPane: dentro de un panel de la cuadrícula: tocar un correo lo abre con `onOpen` (en vez de la vista previa) y se puede arrastrar. */
export function MailBrowser({ connections, onPick, pickLabel, compact, inPane, onOpen }: { connections: MailConnectionDTO[]; onPick: (provider: MailProvider, item: MailListItemDTO) => void; pickLabel: string; compact?: boolean; inPane?: boolean; onOpen?: (provider: MailProvider, item: MailListItemDTO) => void }) {
  const ready = connections.filter((c) => c.status === 'active');
  const [provider, setProvider] = useState<MailProvider | null>(ready[0]?.provider ?? null);
  const [account, setAccount] = useState<string | undefined>(undefined);
  const [f, setF] = useState<Filters>(EMPTY);
  // Pestaña de Recibidos: por defecto Principal (sin promociones). Al buscar, todas, salvo que se haya elegido una.
  const [cat, setCat] = useState<string | null>(null);
  const [qText, setQText] = useState('');
  const [open, setOpen] = useState<null | 'from' | 'to' | 'label' | 'range'>(null);
  const [items, setItems] = useState<MailListItemDTO[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<MailListItemDTO | null>(null);
  const seq = useRef(0);
  useEffect(() => { if (!provider && ready[0]) setProvider(ready[0].provider); }, [connections]);
  // Escribir busca solo, a los 400 ms.
  useEffect(() => { const h = setTimeout(() => setF((x) => (x.q === qText.trim() ? x : { ...x, q: qText.trim() })), 400); return () => clearTimeout(h); }, [qText]);
  const cats = provider === 'microsoft' ? ['focused', 'other', 'any'] : ['primary', 'updates', 'promotions', 'social', 'forums', 'any'];
  const category = f.box !== 'inbox' ? undefined : cat ?? (f.q || f.from || f.to || f.label ? 'any' : cats[0]);
  const query = (page?: string) => ({ provider: provider!, account, box: f.box, category, q: f.q, from: f.from, to: f.to, after: f.after, before: f.before, attachments: f.attachments, unread: f.unread, label: f.label, page });
  const cacheKey = provider ? JSON.stringify(query()) : '';
  const load = async (page?: string, fresh = false) => {
    if (!provider) return;
    const my = ++seq.current;
    setBusy(true); setError(null);
    try {
      const r = await client.listMail({ ...query(page), fresh });
      if (my !== seq.current) return;
      setItems((x) => {
        const list = page ? [...(x ?? []), ...r.items] : r.items;
        LIST_CACHE.set(cacheKey, { items: list, next: r.nextPage, at: Date.now() });
        if (LIST_CACHE.size > 30) LIST_CACHE.delete(LIST_CACHE.keys().next().value!);
        return list;
      });
      setNext(r.nextPage);
    } catch (e) { if (my === seq.current) { setError(errorText(e)); if (!page) setItems((x) => x ?? []); } }
    finally { if (my === seq.current) setBusy(false); }
  };
  useEffect(() => { setCat(null); }, [provider]);
  useEffect(() => {
    const hit = LIST_CACHE.get(cacheKey);
    if (hit) { setItems(hit.items); setNext(hit.next); if (Date.now() - hit.at > 20_000) void load(); else seq.current++; }
    else { setItems(null); void load(); }
  }, [cacheKey]);
  const hover = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prefetch = (m: MailListItemDTO) => { if (hover.current) clearTimeout(hover.current); hover.current = setTimeout(() => { void previewOf(provider!, m.id).catch(() => {}); void liveHtmlOf(provider!, m.id).catch(() => {}); }, 250); };
  const filtered = !!(f.q || f.from || f.to || f.after || f.before || f.attachments || f.unread || f.label);
  const setRange = (key: string, after: string, before = '') => { setF((x) => ({ ...x, after, before, range: key })); setOpen(null); };
  const dateMenu = (e: React.MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const now = new Date(); const back = (days: number) => ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() - days));
    openMenuAt(r.left, r.bottom + 4, [
      { label: t('mail.date.today'), icon: '·', onSelect: () => setRange('today', back(0)) },
      { label: t('mail.date.7'), icon: '·', onSelect: () => setRange('7', back(7)) },
      { label: t('mail.date.30'), icon: '·', onSelect: () => setRange('30', back(30)) },
      { label: t('mail.date.year'), icon: '·', onSelect: () => setRange('year', `${now.getFullYear()}-01-01`) },
      { label: t('mail.date.older'), icon: '·', onSelect: () => setRange('older', '', back(365)) },
      { divider: true },
      { label: t('mail.date.between'), icon: '📅', onSelect: () => { setF((x) => ({ ...x, range: 'custom' })); setOpen('range'); } },
      ...(f.after || f.before ? [{ label: t('mail.date.any'), icon: '✕', onSelect: () => setRange('', '', '') }] : []),
    ]);
  };
  const rangeLabel = f.range === 'today' ? t('mail.date.today') : f.range === '7' ? t('mail.date.7') : f.range === '30' ? t('mail.date.30') : f.range === 'year' ? t('mail.date.year')
    : f.range === 'older' ? t('mail.date.older') : f.after || f.before ? `${f.after || '…'} – ${f.before || '…'}` : t('mail.f.date');
  // Para llevar un correo al chat se escoge cuál; para leer, un renglón por conversación.
  const rows = useMemo(() => (compact ? (items ?? []).map((m): MailRow => ({ m, n: 1, unread: m.unread, who: [] })) : byThread(items ?? [])), [items, compact]);
  const conn = connections.find((c) => c.provider === provider), accounts = (conn?.accounts ?? []).filter((a) => a.status === 'active');
  if (!ready.length) return <ConnectCards list={connections} reload={() => location.reload()} />;
  return (
    <div className={`mail-browser ${compact ? 'is-compact' : ''} ${inPane ? 'is-pane' : ''}`}>
      <div className="mail-bar">
        {ready.length > 1 && (
          <div className="seg" role="tablist">
            {ready.map((c) => <button key={c.provider} className={provider === c.provider ? 'on' : ''} onClick={() => { setProvider(c.provider); setAccount(undefined); }}><ProviderIcon provider={c.provider} size={14} /> {c.label}</button>)}
          </div>
        )}
        {accounts.length > 1 && <select className="input mail-account-pick" aria-label={t('ch.account')} value={account ?? accounts[0]!.id} onChange={(e) => setAccount(e.target.value === accounts[0]!.id ? undefined : e.target.value)}>{accounts.map((a) => <option key={a.id} value={a.id}>{a.email}</option>)}</select>}
        {ready.length === 1 && accounts.length < 2 && conn && <span className="mail-account"><ProviderIcon provider={conn.provider} size={16} /> {conn.accountEmail}</span>}
        <div className="seg" role="radiogroup" aria-label={t('mail.box')}>
          {(['inbox', 'sent', 'all'] as const).map((b) => <button key={b} className={f.box === b ? 'on' : ''} onClick={() => setF((x) => ({ ...x, box: b }))}>{t(`mail.box.${b}`)}</button>)}
        </div>
      </div>
      {f.box === 'inbox' && (
        <div className="mail-cats" role="tablist" aria-label={t('mail.cat')}>
          {cats.map((c) => <button key={c} role="tab" aria-selected={category === c} className={category === c ? 'on' : ''} onClick={() => setCat(c)}>{t(`mail.cat.${c}` as 'mail.cat.any')}</button>)}
        </div>
      )}
      <div className="mail-search">
        <span aria-hidden>🔎</span>
        <input className="input" value={qText} placeholder={t('mail.searchPh')} onChange={(e) => setQText(e.target.value)} aria-label={t('mail.search')} />
        {(qText || filtered) && <button className="icon-btn" aria-label={t('mail.clear')} onClick={() => { setQText(''); setF({ ...EMPTY, box: f.box }); setOpen(null); }}>✕</button>}
      </div>
      <div className="chips mail-chips">
        <button className={`chip ${f.after || f.before ? 'on' : ''}`} onClick={dateMenu}>{rangeLabel} ▾</button>
        <button className={`chip ${f.from ? 'on' : ''}`} onClick={() => setOpen(open === 'from' ? null : 'from')}>{f.from ? `${t('mail.f.from')}: ${f.from}` : t('mail.f.from')} ▾</button>
        <button className={`chip ${f.to ? 'on' : ''}`} onClick={() => setOpen(open === 'to' ? null : 'to')}>{f.to ? `${t('mail.f.to')}: ${f.to}` : t('mail.f.to')} ▾</button>
        <button className={`chip ${f.attachments ? 'on' : ''}`} aria-pressed={f.attachments} onClick={() => setF((x) => ({ ...x, attachments: !x.attachments }))}>📎 {t('mail.f.attachments')}</button>
        <button className={`chip ${f.unread ? 'on' : ''}`} aria-pressed={f.unread} onClick={() => setF((x) => ({ ...x, unread: !x.unread }))}>{t('mail.f.unread')}</button>
        <button className={`chip ${f.label ? 'on' : ''}`} onClick={() => setOpen(open === 'label' ? null : 'label')}>{f.label ? `${provider === 'microsoft' ? t('mail.f.category') : t('mail.f.label')}: ${f.label}` : provider === 'microsoft' ? t('mail.f.category') : t('mail.f.label')} ▾</button>
      </div>
      {open && open !== 'range' && <FilterInput key={open} label={t(`mail.f.${open === 'label' && provider === 'microsoft' ? 'category' : open}`)} value={f[open]} onApply={(v) => { setF((x) => ({ ...x, [open]: v })); setOpen(null); }} />}
      {open === 'range' && (
        <div className="mail-filter-row">
          <label className="small">{t('mail.date.from')} <input className="input" type="date" value={f.after} max={f.before || undefined} onChange={(e) => setF((x) => ({ ...x, after: e.target.value, range: 'custom' }))} /></label>
          <label className="small">{t('mail.date.until')} <input className="input" type="date" value={f.before} min={f.after || undefined} onChange={(e) => setF((x) => ({ ...x, before: e.target.value, range: 'custom' }))} /></label>
          <button className="btn small" onClick={() => setOpen(null)}>{t('common.done')}</button>
        </div>
      )}
      <div className="mail-res-h"><button className="link-btn mail-refresh" disabled={busy} title={t('mail.refresh')} aria-label={t('mail.refresh')} onClick={() => void load(undefined, true)}>{busy ? '…' : '↻'}</button> {filtered ? (items ? t('mail.results', { n: rows.length + (next ? '+' : ''), name: LABEL[provider!] }) : t('mail.searching')) : (f.box === 'inbox' && category && category !== 'any' ? `${t('mail.latest.inbox')} · ${t(`mail.cat.${category}` as 'mail.cat.any')}` : t(`mail.latest.${f.box}`))}</div>
      {error && <div className="error" style={{ padding: '8px 12px' }}>{error}</div>}
      <div className="mail-list">
        {/* Fijados en Correo (2-oct-2026): arriba de la bandeja, sin buscar ni filtrar. */}
        {!filtered && f.box === 'inbox' && <MailPinRows where="mail" provider={provider!} onOpen={(p, item) => (onOpen ? onOpen(p, item) : setPreview(item))} />}
        {items === null && <div className="hint" style={{ padding: 16 }}>{t('common.loading')}</div>}
        {items?.length === 0 && !error && <div className="empty" style={{ padding: 16 }}>{filtered ? t('mail.noResults') : t('mail.empty')}</div>}
        {rows.map(({ m, n, unread, who: from }) => {
          const other = m.box === 'sent' ? m.to[0] : from[0] ?? m.from, lost = !!m.from && isMailer(m.from.email);
          return (
            <div key={m.id} className={`mail-row ${unread ? 'is-unread' : ''}`} {...menuProps(() => mailPinItems(m, pinsNow()))} {...(compact && !inPane ? {} : { draggable: true, onDragStart: (e: React.DragEvent) => setDrag(e, 'mail', { provider: provider!, id: m.id, subject: m.subject, from: who(other) }, m.subject || t('mail.noSubject')) })} onMouseEnter={() => prefetch(m)} onMouseLeave={() => { if (hover.current) clearTimeout(hover.current); }} onTouchStart={() => prefetch(m)}>
              <button className="mail-row-main" onClick={() => (onOpen ? onOpen(provider!, m) : setPreview(m))}>
                <span className="avatar" style={{ width: 32, height: 32, fontSize: 12, background: personColor(other?.email ?? m.id) }} aria-hidden>{initials(who(other) || '?')}</span>
                <span className="grow" style={{ minWidth: 0 }}>
                  <span className="row" style={{ gap: 6 }}>{f.box !== 'inbox' && <DirBadge out={m.box === 'sent'} />}<b className="ellipsis grow">{m.box === 'sent' ? `${t('mail.toShort')} ${who(other)}` : from.length > 1 ? from.map((p) => who(p).split(' ')[0]).join(', ') : who(other)}{n > 1 && <span className="mail-many" title={t('ch.inList', { n })}>{n}</span>}</b><span className="small muted mail-date">{fmtDate(m.date)}</span></span>
                  <span className="ellipsis mail-subj" style={{ display: 'block' }}><Highlight text={m.subject || t('mail.noSubject')} q={f.q} /></span>
                  <span className="small muted ellipsis" style={{ display: 'block' }}>{m.hasAttachments ? '📎 ' : ''}{lost ? t('ch.bouncedSome') : <Highlight text={f.q ? m.snippet : snip(cleanSnippet(m.snippet))} q={f.q} />}</span>
                </span>
              </button>
              {!compact && !inPane && <PinToGrid payload={{ kind: 'mail', provider: provider!, id: m.id, subject: m.subject, from: who(other) }} name={m.subject || t('mail.noSubject')} />}
              <MailPinButton m={m} />
              <button className="btn small primary mail-pick" onClick={() => onPick(provider!, m)}>{pickLabel}</button>
            </div>
          );
        })}
        {next && <div className="mail-more"><button className="btn small" disabled={busy} onClick={() => void load(next)}>{busy ? t('common.loading') : t('mail.more')}</button></div>}
      </div>
      <div className="mail-foot"><ProviderIcon provider={provider!} size={13} /> {filtered ? t('mail.searchFoot', { name: LABEL[provider!] }) : t('mail.liveFoot', { name: LABEL[provider!] })}</div>
      {preview && <MailPreview provider={provider!} item={preview} pickLabel={pickLabel} pin={compact ? undefined : { kind: 'mail', provider: provider!, id: preview.id, subject: preview.subject, from: who(preview.box === 'sent' ? preview.to[0] : preview.from) }} onPick={() => { const p = preview; setPreview(null); onPick(provider!, p); }} onClose={() => setPreview(null)} />}
    </div>
  );
}

function FilterInput({ label, value, onApply }: { label: string; value: string; onApply: (v: string) => void }) {
  const [v, setV] = useState(value);
  return (
    <form className="mail-filter-row" onSubmit={(e) => { e.preventDefault(); onApply(v.trim()); }}>
      <input className="input" autoFocus value={v} placeholder={label} onChange={(e) => setV(e.target.value)} aria-label={label} />
      <button className="btn small primary">{t('mail.apply')}</button>
      {value && <button type="button" className="btn small ghost" onClick={() => onApply('')}>{t('mail.remove')}</button>}
    </form>
  );
}

/** Vista previa del correo completo (en vivo) antes de llevarlo al chat. */
function MailPreview({ provider, item, pickLabel, pin, onPick, onClose }: { provider: MailProvider; item: MailListItemDTO; pickLabel: string; pin?: DragPayload; onPick: () => void; onClose: () => void }) {
  const [m, setM] = useState<MailMessageDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  // null = solo texto (o no se pudo traer el diseño): se queda el texto de siempre.
  const [html, setHtml] = useState<string | null | undefined>(undefined);
  const [asText, setAsText] = useState(false);
  useEffect(() => { previewOf(provider, item.id).then(setM).catch((e) => setError(errorText(e))); }, [item.id]);
  useEffect(() => {
    let live = true;
    liveHtmlOf(provider, item.id).then((h) => live && setHtml(h)).catch(() => live && setHtml(null));
    return () => { live = false; };
  }, [item.id]);
  return (
    <Modal title={cleanSubject(item.subject) || t('mail.noSubject')} onClose={onClose} className="mail-open">
      <MailOrThread mail={item.id} r={item.threadId ? { provider, id: item.threadId } : null}>
      <MailMeta from={item.from} to={m?.to ?? item.to} cc={m?.cc ?? []} date={item.date} provider={provider} about={item.threadId ? { provider, id: item.threadId } : null} />
      {error && <div className="error">{error}</div>}
      {html && !asText ? <MailHtml html={html} maxHeight={560} /> : <div className="mail-body" aria-busy={!m || html === undefined}>{m ? m.body || t('mail.noBody') : t('common.loading')}</div>}
      {html && <button className="link-btn" style={{ alignSelf: 'flex-start' }} onClick={() => setAsText((v) => !v)}>{asText ? t('mail.asDesign') : t('mail.asText')}</button>}
      {!!m?.attachments.length && <div className="att-chips">{m.attachments.map((a) => <span key={a.id} className="file-chip">📎 {a.name} · {kb(a.size)}</span>)}</div>}
      {m && <MailLiveReply provider={provider} id={item.id} m={m} onSent={() => LIST_CACHE.clear()} />}
      </MailOrThread>
      <div className="modal-actions"><button className="btn ghost" onClick={onClose}>{t('common.close')}</button>{pin && <PinToGrid payload={pin} name={item.subject || t('mail.noSubject')} className="is-lg" />}<button className="btn primary" onClick={onPick}>{pickLabel}</button></div>
    </Modal>
  );
}

// ---------- Llevar a un chat ----------
/** Elegir uno o varios chats (hasta 10) para llevar un correo o un WhatsApp. */
function ChatPicker({ picked, setPicked, exclude }: { picked: string[]; setPicked: (v: string[]) => void; exclude?: string }) {
  const d = useClient((s) => s.data)!;
  const [q, setQ] = useState('');
  const list = useMemo(() => d.conversations.filter((c) => c.canPost && c.id !== exclude && (!q || conversationTitle(d, c).toLowerCase().includes(q.toLowerCase()))).slice(0, 80), [d, q, exclude]);
  const toggle = (id: string) => setPicked(picked.includes(id) ? picked.filter((x) => x !== id) : picked.length >= 10 ? picked : [...picked, id]);
  return (
    <>
      <input className="input" placeholder={t('mail.pickChat')} value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
      {picked.length > 0 && (
        <div className="chips">{picked.map((id) => { const c = d.conversations.find((x) => x.id === id); return c ? <button key={id} className="chip on" onClick={() => toggle(id)}>{conversationTitle(d, c)} ✕</button> : null; })}</div>
      )}
      <div className="list" style={{ maxHeight: 220, overflow: 'auto' }}>
        {list.map((c) => (
          <label key={c.id} className={`check ${picked.includes(c.id) ? 'derive-opt is-on' : ''}`}>
            <input type="checkbox" checked={picked.includes(c.id)} onChange={() => toggle(c.id)} />
            <span className="grow"><b>{conversationTitle(d, c)}</b><span className="small muted" style={{ display: 'block' }}>{d.workspaces.find((w) => w.id === c.workspaceId)?.name ?? t('kind.direct')}</span></span>
          </label>
        ))}
      </div>
    </>
  );
}
function WhoSees({ picked }: { picked: string[] }) {
  const d = useClient((s) => s.data)!;
  const convs = picked.map((id) => d.conversations.find((c) => c.id === id)).filter(Boolean) as typeof d.conversations;
  if (!convs.length) return null;
  const people = new Set(convs.flatMap((c) => c.memberIds));
  return <><NamedHere id={picked} /><div className="warn-box">{convs.length === 1 ? t('mail.whoSees', { n: convs[0]!.memberIds.length, name: conversationTitle(d, convs[0]!) }) : t('mail.whoSeesMany', { n: people.size, chats: convs.length })}</div></>;
}
const shareLabel = (d: NonNullable<ReturnType<typeof client.getState>['data']>, picked: string[]) => {
  if (picked.length === 1) { const c = d.conversations.find((x) => x.id === picked[0]); return c ? t('mail.shareIn', { name: conversationTitle(d, c) }) : t('mail.share'); }
  return picked.length > 1 ? t('mail.shareInMany', { n: picked.length }) : t('mail.share');
};

/**
 * Lo que verán en el chat. De un hilo que se abrió en varios se dice además qué de lo hablado aparte va con ese correo y qué no, con las
 * mismas reglas del servidor (`pathTo`). Y si en el camino siguieron sin alguien, también: lo que va después no lo recibió.
 */
export function ThreadSees({ r, id, picked }: { r: ThreadRef; id: string; picked: string[] }) {
  const th = useCanales((s) => s.threads[threadKey(r)]?.data), book = useCanales((s) => s.book), d = useClient((s) => s.data)!;
  useEffect(() => { void loadBook(); void loadThread(r); }, [threadKey(r)]);
  if (!th) return <p className="hint">{t('ch.threadSees')}</p>;
  const [, ...asides] = th.circles ?? [], goes = new Set(pathTo(th.items, new Map(asides.map((c) => [c.id!, c.of])), id));
  const [yes, no] = [true, false].map((x) => names(toName(th, asides.filter((c) => goes.has(c.id!) === x).flatMap((c) => c.people)), th.people));
  const out = th.items.flatMap((i) => (goes.has(i.id) ? i.left ?? [] : [])), there = new Set(d.conversations.flatMap((c) => (picked.includes(c.id) ? c.memberIds : []))), reads = out.filter((p) => there.has(personOf(book, p.email) ?? ''));
  return <>
    <p className="hint">{t(asides.length ? 'ch.threadSeesAll' : 'ch.threadSees')}{yes && <> <b>{t('ch.sharesApart', { names: yes })}</b></>}{no && ` ${t('ch.sharesMain', { names: no })}`}{out.length > reads.length && <> <b>{t('ch.sharesWithout', { names: names(out, th.people) })}</b></>}</p>
    {reads.length > 0 && <div className="warn-box" role="status">{t(new Set(reads.map((p) => p.email)).size > 1 ? 'ch.sharesToMany' : 'ch.sharesTo', { names: names(reads, th.people) })}</div>}
  </>;
}
export function ShareStep({ provider, item, conversationId, whole: all, onDone, onBack }: { provider: MailProvider; item: MailListItemDTO; conversationId?: string; /** Se llega desde el hilo entero: no se pregunta cuánto llevar. */ whole?: boolean; onDone: (convId: string) => void; onBack: () => void }) {
  const d = useClient((s) => s.data)!;
  const [picked, setPicked] = useState<string[]>(conversationId ? [conversationId] : []);
  const [comment, setComment] = useState('');
  const [whole, setWhole] = useState(!!all);
  const [busy, setBusy] = useState(false);
  const share = async () => {
    if (!picked.length || busy) return;
    setBusy(true);
    try {
      await client.shareMail({ provider, messageId: item.id, ...(whole && item.threadId ? { threadId: item.threadId } : {}), conversationIds: picked, comment: comment.trim() || undefined });
      toast(picked.length > 1 ? t('mail.sharedMany', { n: picked.length }) : t('mail.shared'));
      onDone(conversationId && picked.includes(conversationId) ? conversationId : picked[0]!);
    } catch (e) { toast(errorText(e)); } finally { setBusy(false); }
  };
  return (
    <>
      <div className="xcard mini">
        <div className="xcard-top"><span className="src-ico"><ProviderIcon provider={provider} size={20} /></span>
          <div style={{ minWidth: 0 }}><b className="ellipsis" style={{ display: 'block' }}><DirBadge out={item.box === 'sent'} /> {item.subject || t('mail.noSubject')}</b><span className="small muted">{who(item.box === 'sent' ? item.to[0] : item.from)} · {fmtDate(item.date)}{item.hasAttachments ? ' · 📎' : ''}</span></div></div>
      </div>
      {!all && item.threadId && <div className="ch-seg" role="radiogroup">
        {[false, true].map((x) => <button key={String(x)} type="button" role="radio" aria-checked={whole === x} className={whole === x ? 'is-on' : ''} onClick={() => setWhole(x)}>{t(x ? 'ch.untilHere' : 'ch.justThis')}</button>)}
      </div>}
      {whole && item.threadId && <ThreadSees r={{ provider, id: item.threadId }} id={item.id} picked={picked} />}
      <ChatPicker picked={picked} setPicked={setPicked} />
      <textarea className="input" rows={3} maxLength={4000} placeholder={t('mail.commentPh')} value={comment} onChange={(e) => setComment(e.target.value)} />
      <WhoSees picked={picked} />
      <div className="modal-actions">
        <button className="btn ghost" onClick={onBack}>{t('common.back')}</button>
        <button className="btn primary" disabled={!picked.length || busy} onClick={() => void share()}>{busy ? t('mail.sharing') : shareLabel(d, picked)}</button>
      </div>
    </>
  );
}

/** Desde el ＋ del chat: elegir un correo (con búsqueda) y compartirlo en este chat. */
export function MailPickDialog({ conversationId, onClose }: { conversationId?: string; onClose: () => void }) {
  const { list, error } = useMailConnections();
  const [pick, setPick] = useState<{ provider: MailProvider; item: MailListItemDTO } | null>(null);
  return (
    <Modal title={pick ? t('mail.shareTitle') : t('mail.pickTitle')} onClose={onClose}>
      {!list && (error ? <div className="error">{error}</div> : <div className="muted">{t('common.loading')}</div>)}
      {list && !pick && <MailBrowser connections={list} compact pickLabel={conversationId ? t('mail.pickHere') : t('mail.bring')} onPick={(provider, item) => setPick({ provider, item })} />}
      {pick && <ShareStep {...pick} conversationId={conversationId} onBack={() => setPick(null)} onDone={(id) => { onClose(); if (id !== conversationId) navigate(`/c/${id}`); }} />}
    </Modal>
  );
}

/** Llevar al chat un correo o su hilo, desde la conversación (Canales.tsx). */
export const openMailShare = (p: { provider: MailProvider; item: MailListItemDTO; conversationId?: string; whole?: boolean }) => openDialog((close) => (
  <Modal title={t('mail.shareTitle')} onClose={close}><ShareStep {...p} onBack={close} onDone={(id) => { close(); if (id !== p.conversationId) navigate(`/c/${id}`); }} /></Modal>
));
/** El correo tal como llegó, en vivo. */
export const openMailOriginal = (provider: MailProvider, id: string, subject: string) => openDialog((close) => <MailOriginal provider={provider} id={id} subject={subject} onClose={close} />);
function MailOriginal({ provider, id, subject, onClose }: { provider: MailProvider; id: string; subject: string; onClose: () => void }) {
  const [m, setM] = useState<MailMessageDTO | null>(null), [html, setHtml] = useState<string | null | undefined>(undefined), [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    previewOf(provider, id).then((x) => live && setM(x)).catch((e) => live && setError(errorText(e)));
    liveHtmlOf(provider, id).then((h) => live && setHtml(h)).catch(() => live && setHtml(null));
    return () => { live = false; };
  }, [provider, id]);
  // Las imágenes pegadas ya se ven dentro del correo; sin su diseño, van con los demás archivos.
  const files = useMemo(() => (m?.attachments ?? []).flatMap((f, n) => (f.inline && html ? [] : [{ name: f.name, type: f.contentType, size: f.size, path: client.mailFilePath(provider, id, n) }])), [m, html]);
  return (
    <Modal title={m?.subject || subject || t('mail.noSubject')} onClose={onClose}>
      {m && <MailMeta from={m.from} to={m.to} cc={m.cc} bcc={m.bcc} date={m.date} provider={provider} about={m.threadId ? { provider, id: m.threadId } : null} />}
      {error && <div className="error">{error}</div>}
      {!error && (html ? <MailHtml html={html} maxHeight={560} /> : <div className="mail-body" aria-busy={!m || html === undefined}>{m && html !== undefined ? <MailText text={m.body || t('mail.noBody')} /> : t('common.loading')}</div>)}
      {files.length > 0 && <FilesIn id={id} files={files} />}
      <div className="modal-actions"><button className="btn ghost" onClick={onClose}>{t('common.close')}</button></div>
    </Modal>
  );
}
/** Poner a mano un hilo en un chat: solo lo ve quien lo pone. */
export const openMailLink = (conversationId: string) => openDialog((close) => <MailLinkDialog conversationId={conversationId} onClose={close} />);
function MailLinkDialog({ conversationId, onClose }: { conversationId: string; onClose: () => void }) {
  const { list, error } = useMailConnections();
  const pick = (provider: MailProvider, item: MailListItemDTO) => {
    if (!item.threadId) return;
    void changed(client.linkMailThread(conversationId, { provider, threadId: item.threadId, state: 'linked' })).then(() => { toast(t('ch.linked')); onClose(); }).catch((e) => toast(errorText(e)));
  };
  return (
    <Modal title={t('ch.link')} onClose={onClose}>
      <p className="hint">{t('ch.linkHow')}</p>
      {!list && (error ? <div className="error">{error}</div> : <div className="muted">{t('common.loading')}</div>)}
      {list && <MailBrowser connections={list} compact pickLabel={t('ch.linkPick')} onPick={pick} />}
    </Modal>
  );
}

/** Más › Correo: la lista en vivo, con búsqueda y filtros; «Llevar a un chat» en cada correo. */
export function MailScreen() {
  const { list, error, reload } = useMailConnections();
  const [stuck, setStuck] = useState<Stuck | null>(null);
  useConfirmReturn(() => { setStuck(null); void reload(); }, setStuck);
  const ready = list?.some((c) => c.status === 'active');
  return (
    <div className="page mail-page">
      <div className="page-head">
        <h1 className="serif">{t('mail.title')}</h1>
        <PinToGrid payload={{ kind: 'section', section: 'inbox' }} name={t('nav.mail')} />
        <GridSideButton />
        {ready && <button className="btn small ghost" onClick={() => openDialog((close) => <Modal title={t('mail.accounts')} onClose={close}><ConnectCards list={list!} stuck={stuck} reload={() => { close(); void reload(); }} /></Modal>)}>{t('mail.accounts')}</button>}
      </div>
      {error && <div className="error">{error}</div>}
      {!list && !error && <div className="muted">{t('common.loading')}</div>}
      {list && !ready && <>{!closedFor(list) && <p className="muted" style={{ maxWidth: 560 }}>{t('mail.intro')}</p>}<ConnectCards list={list} stuck={stuck} reload={() => void reload()} /></>}
      {ready && stuck === 'admin_consent' && list?.some((c) => c.provider === 'microsoft' && c.status !== 'active') && <MsAdmin asked />}
      {ready && stuck === 'missing_permission' && <div className="error" role="alert">{t('mail.unticked')} <button type="button" className="link-btn" onClick={() => void connectMail('google')}>{t('mail.connect')}</button></div>}
      {list && ready && <MailBrowser connections={list} pickLabel={t('mail.bring')} onPick={(provider, item) => openDialog((close) => (
        <Modal title={t('mail.shareTitle')} onClose={close}><ShareStep provider={provider} item={item} onBack={close} onDone={(id) => { close(); navigate(`/c/${id}`); }} /></Modal>
      ))} />}
    </div>
  );
}

// ---------- La tarjeta en el chat ----------
function useSharedMail(id: string) {
  const email = useClient((s) => s.mails[id]);
  const [missing, setMissing] = useState(false);
  useEffect(() => { if (!email) client.loadSharedMail(id).catch(() => setMissing(true)); }, [id, !!email]);
  return { email, missing };
}
const openAttachment = (emailId: string, a: { id: string; name: string; contentType: string }) => openRemoteFile(client.mailAttachmentPath(emailId, a.id), a.name, a.contentType);

export function MailStatus({ email }: { email: SharedMailDTO }) {
  const d = useClient((s) => s.data)!;
  if (email.status === 'replied') return <span className="pill-state ok">{email.repliedBy === d.me.id ? t('mail.repliedByYou', { when: fmtDate(email.repliedAt) }) : t('mail.repliedBy', { name: personById(d, email.repliedBy)?.name.split(' ')[0] ?? '', when: fmtDate(email.repliedAt) })}</span>;
  if (email.status === 'scheduled') return <span className="pill-state sched">{email.scheduledReply ? t('mail.scheduledFor', { when: fmtWhen(email.scheduledReply.sendAt) }) : t('mail.scheduled')}</span>;
  if (email.direction === 'out') return <span className="pill-state out">{email.sharedBy === d.me.id ? t('mail.sentByYou') : t('mail.sentMail')}</span>;
  return <span className="pill-state wait">{t('mail.pending')}</span>;
}

/** Comentarios en la tarjeta, como en la tarjeta de tarea: los 2 últimos, «Ver los N comentarios» y comentar ahí mismo. */
function CardComments({ email, canPost }: { email: SharedMailDTO; canPost: boolean }) {
  const d = useClient((s) => s.data)!;
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const send = async () => {
    const body = text.trim(); if (!body || busy) return;
    setBusy(true);
    try { await client.commentMail(email.id, body); setText(''); } catch (e) { toast(errorText(e)); } finally { setBusy(false); }
  };
  const last = email.lastComments.slice(-2);
  return (
    <>
      {last.length > 0 && (
        <div className="task-card-comments">
          {last.map((c) => <div key={c.id} className="task-card-comment"><b>{c.authorId === d.me.id ? t('common.youShort') : personById(d, c.authorId)?.name.split(' ')[0]}</b> {c.body}</div>)}
          {email.commentCount > last.length && <button className="link-btn small" onClick={() => openMailDrawer(email.id, 'comments')}>{t('task.cardAll', { n: email.commentCount })}</button>}
        </div>
      )}
      {canPost && !!text && <NamedHere id={email.conversationId} />}
      {canPost && (
        <div className="task-card-reply">
          <input className="input" value={text} placeholder={email.provider === 'whatsapp' ? t('mail.commentWaPh') : t('mail.commentCardPh')} onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }} />
          <button className="btn small" disabled={!text.trim() || busy} onClick={() => void send()}>{t('comments.send')}</button>
        </div>
      )}
    </>
  );
}

/** Cuerpo del correo con los enlaces como «dominio ↗» y sin las direcciones de las imágenes. */
export function MailText({ text }: { text: string }) {
  const parts = useMemo(() => mailParts(text), [text]);
  return <>{parts.map((p, i) => ('href' in p
    ? <a key={i} className="mail-link" href={p.href} title={p.href} target="_blank" rel="noopener noreferrer nofollow">{p.label} ↗</a>
    : <span key={i}>{p.text}</span>))}</>;
}

/**
 * El correo con su diseño. Iframe con sandbox sin scripts (el API ya quitó scripts y on*): solo deja abrir enlaces
 * en otra pestaña. allow-same-origin permite medir el cuerpo; el texto mantiene su tamaño y los diseños anchos pueden desplazarse.
 */
const HTML_HEAD = `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https: http: data:; style-src 'unsafe-inline' https:; font-src https: data:"><base target="_blank"><meta name="color-scheme" content="light"><style>:root{color-scheme:light}html,body{margin:0;background:#fff;color:#1f1f1f;font:14px/1.45 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;overflow-wrap:anywhere;min-width:0}body{padding:12px;box-sizing:border-box}img{max-width:100%;height:auto}table{max-width:100%!important}td,th{overflow-wrap:anywhere}pre{white-space:pre-wrap;overflow-wrap:anywhere}a{color:#1a5fd6}.mail-image-placeholder{display:inline-block;box-sizing:border-box;max-width:100%;padding:8px 10px;border:1px dashed #bcc4ce;border-radius:6px;color:#596473;background:#f6f7f9;font:13px/1.4 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif}.mail-empty-image-wrapper{height:auto!important;min-height:0!important;max-height:none!important}</style>`;
const htmlCache = new Map<string, string | null>();
function useMailHtml(id: string, on: boolean) {
  const [html, setHtml] = useState<string | null | undefined>(htmlCache.get(id));
  useEffect(() => {
    if (!on || htmlCache.has(id)) return;
    let live = true;
    client.mailHtml(id).then((r) => { htmlCache.set(id, r.html); if (live) setHtml(r.html); }).catch(() => live && setHtml(null));
    return () => { live = false; };
  }, [id, on]);
  return html;
}
export function MailHtml({ html, maxHeight }: { html: string; maxHeight?: number }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const bodyObserver = useRef<ResizeObserver | null>(null);
  const imageCleanup = useRef<(() => void) | null>(null);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const measureFrame = useRef<number | null>(null);
  const [h, setH] = useState(160);
  const fit = () => {
    const f = ref.current, doc = f?.contentDocument;
    if (!f || !doc?.body) return;
    const height = Math.max(80, Math.ceil(Math.max(doc.body.offsetHeight, doc.body.scrollHeight, doc.body.getBoundingClientRect().height)) + 2);
    setH((previous) => previous === height ? previous : height);
  };
  const scheduleFit = () => {
    if (measureFrame.current !== null) return;
    measureFrame.current = requestAnimationFrame(() => { measureFrame.current = null; fit(); });
  };
  useEffect(() => {
    const f = ref.current;
    if (!f) return;
    let width = -1;
    const ro = new ResizeObserver(() => { if (f.clientWidth !== width) { width = f.clientWidth; scheduleFit(); } });
    ro.observe(f);
    return () => {
      ro.disconnect(); bodyObserver.current?.disconnect(); imageCleanup.current?.();
      if (settleTimer.current) clearTimeout(settleTimer.current);
      if (measureFrame.current !== null) cancelAnimationFrame(measureFrame.current);
    };
  }, []);
  const loaded = () => {
    const doc = ref.current?.contentDocument;
    if (!doc?.body) return;
    bodyObserver.current?.disconnect(); imageCleanup.current?.();
    if (settleTimer.current) clearTimeout(settleTimer.current);
    let current = true;
    const cleanups: (() => void)[] = [];
    const resize = () => { if (current && ref.current?.contentDocument === doc) scheduleFit(); };
    const unavailable = (img: HTMLImageElement) => {
      if (!img.isConnected) return;
      const placeholder = doc.createElement('span');
      placeholder.className = 'mail-image-placeholder';
      placeholder.textContent = img.alt?.trim() || (locale().startsWith('en') ? 'Image unavailable' : 'Imagen no disponible');
      placeholder.setAttribute('role', 'img');
      placeholder.setAttribute('aria-label', locale().startsWith('en') ? 'Image unavailable' : 'Imagen no disponible');
      img.replaceWith(placeholder);
      // Only collapse wrappers devoted to this missing image. Never alter a
      // surrounding section that also contains message text or other media.
      let wrapper = placeholder.parentElement;
      for (let depth = 0; wrapper && wrapper !== doc.body && depth < 4; depth++, wrapper = wrapper.parentElement) {
        if (wrapper.childElementCount !== 1 || wrapper.textContent?.trim() !== placeholder.textContent) break;
        wrapper.classList.add('mail-empty-image-wrapper');
        wrapper.removeAttribute('height');
      }
      resize();
    };
    doc.querySelectorAll('img').forEach((img) => {
      const src = img.getAttribute('src')?.trim();
      if (!src || /^cid:/i.test(src) || (img.complete && img.naturalWidth === 0)) { unavailable(img); return; }
      const failed = () => unavailable(img);
      img.addEventListener('load', resize);
      img.addEventListener('error', failed);
      cleanups.push(() => { img.removeEventListener('load', resize); img.removeEventListener('error', failed); });
    });
    imageCleanup.current = () => { current = false; cleanups.forEach((cleanup) => cleanup()); };
    // Email CSS can keep changing geometry forever. Observe only its initial
    // settling period; later images/fonts and user width changes resize explicitly.
    let updates = 0;
    const observer = new ResizeObserver(() => {
      if (++updates > 24) { observer.disconnect(); return; }
      resize();
    });
    bodyObserver.current = observer;
    observer.observe(doc.body);
    settleTimer.current = setTimeout(() => { observer.disconnect(); settleTimer.current = null; }, 2000);
    void doc.fonts.ready.then(resize);
    resize();
  };
  return (
    <iframe ref={ref} className="mail-html" title={t('mail.title')} sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      referrerPolicy="no-referrer" srcDoc={`<!doctype html><html><head>${HTML_HEAD}</head><body>${html}</body></html>`}
      style={{ height: maxHeight ? Math.min(h, maxHeight) : h }} scrolling="auto" onLoad={loaded} />
  );
}

/** Varios mensajes de WhatsApp en una sola tarjeta: autor · hora, texto y su archivo; los primeros 8 y «Ver los N». */
const WA_ITEMS_SHOWN = 8;
function WaItems({ items, files }: { items: WaSharedItemDTO[]; files: AttachmentDTO[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, WA_ITEMS_SHOWN);
  return (
    <div className="wa-items">
      {shown.map((it) => {
        const file = it.attachmentId ? files.find((f) => f.id === it.attachmentId) : undefined;
        return (
          <div key={it.waMessageId} className={`wa-item ${it.fromMe ? 'me' : ''}`}>
            <div className="wa-item-meta"><b className="wa-item-who">{it.fromMe ? t('common.youShort') : it.author ?? t('wa.someone')}</b>{it.sentAt && <span className="muted"> · {new Date(it.sentAt).toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' })}</span>}</div>
            {it.text && <div className="wa-item-text">{it.text}</div>}
            {file && <AttachmentsView list={[file]} />}
          </div>
        );
      })}
      {items.length > WA_ITEMS_SHOWN && <button className="link-btn small" aria-expanded={all} onClick={() => setAll((v) => !v)}>{all ? `▴ ${t('wa.seeLess')}` : `▾ ${t('wa.seeAll', { n: items.length })}`}</button>}
    </div>
  );
}

export function MailCard({ emailId, banner, onIssue }: { emailId: string; banner?: React.ReactNode; onIssue?: (id: string) => void }) {
  const d = useClient((s) => s.data)!;
  const { email, missing } = useSharedMail(emailId);
  // «Ver correo» lo abre ahí mismo, dentro de la tarjeta; el panel queda para responder o ver el hilo.
  const [peek, setPeek] = useState(false);
  const html = useMailHtml(emailId, peek && email?.provider !== 'whatsapp');
  useEffect(() => { if (peek && email && !email.full) client.loadSharedMailFull(emailId).catch((e) => toast(errorText(e))); }, [peek, !!email, email?.full]);
  if (!email) return missing ? <div className="card mail-card is-missing small muted">{t('mail.unavailable')}</div> : <div className="card mail-card is-loading" aria-busy>…</div>;
  const mine = email.sharedBy === d.me.id;
  const conv = d.conversations.find((c) => c.id === email.conversationId);
  const isWa = email.provider === 'whatsapp';
  const other = email.direction === 'out' ? email.to[0] : email.from;
  const open = (mode: DrawerMode) => openMailDrawer(email.id, mode);
  const taskBtn = email.issueId
    ? <button className="btn small" onClick={() => onIssue?.(email.issueId!)}>◆ {t('mail.seeTask')}</button>
    : conv?.canPost ? <button className="btn small" onClick={() => openDialog((close) => <MailTaskDialog email={email} onClose={close} />)}>◆ {t('mail.task')}</button> : null;
  if (isWa) {
    const wa = email.wa;
    const author = email.direction === 'out' ? (mine ? t('common.youShort') : personById(d, email.sharedBy)?.name.split(' ')[0]) : email.from?.name ?? t('wa.someone');
    return (
      <div className="card mail-card wa-card">
        {banner}
        <div className="mail-card-top">
          <span className="src-ico wa"><WaIcon size={22} /></span>
          <div style={{ minWidth: 0 }}>
            <div className="mail-card-kind">WhatsApp{wa?.accountKind === 'business' ? ' Business' : ''} · {wa?.isGroup ? `👥 ${t('wa.groupShort')}` : ''}{wa?.chatName ?? email.subject}</div>
            <div className="small muted ellipsis">{(wa?.items?.length ?? 0) > 1 ? <b>{t('wa.nMessages', { n: wa!.items!.length })}</b> : <b>{author}</b>} · {fmtDate(email.sentAt)}</div>
          </div>
        </div>
        {(wa?.items?.length ?? 0) > 1
          ? <WaItems items={wa!.items!} files={email.chagguAttachments ?? []} />
          : <>
            <button className="wa-quote link-quote" onClick={() => open('read')}>{email.snippet}</button>
            {!!email.chagguAttachments?.length && <AttachmentsView list={email.chagguAttachments} />}
          </>}
        {email.mediaStatus && email.mediaStatus !== 'ready' && <div className="small muted" role="status">{email.mediaStatus === 'pending' ? (locale().startsWith('en') ? 'Preparing attachment…' : 'Preparando adjunto…') : (locale().startsWith('en') ? 'Original attachment unavailable' : 'Adjunto original no disponible')}</div>}
        <CardComments email={email} canPost={!!conv?.canPost} />
        <div className="mail-card-foot">
          <span className="grow" />
          {taskBtn}
          {mine && wa && <button className="btn small" onClick={() => navigate('/whatsapp')}>{t('wa.seeIn')}</button>}
        </div>
      </div>
    );
  }
  return (
    <div className={`card mail-card ${email.direction === 'out' ? 'is-out' : 'is-in'}`}>
      {banner}
      <div className="mail-card-top">
        <span className="src-ico"><SrcIcon provider={email.provider} size={22} /></span>
        <div style={{ minWidth: 0 }}>
          <div className="mail-card-kind"><DirBadge out={email.direction === 'out'} /> {email.thread ? t('ch.threadKind', { name: LABEL[email.provider] }) : t(email.direction === 'out' ? 'mail.kind.out' : 'mail.kind.in', { name: LABEL[email.provider] })}</div>
          <button className="mail-card-title" onClick={() => open('read')}>{cleanSubject(email.subject) || t('mail.noSubject')}</button>
          <div className="small muted ellipsis">{email.direction === 'out' ? `${t('mail.toShort')} ` : ''}{who(other)}{other?.name ? ` · ${other.email}` : ''} · {fmtDate(email.sentAt)}</div>
        </div>
      </div>
      {email.thread ? <ThreadInCard email={email} /> : peek
        ? html ? <MailHtml html={html} maxHeight={460} />
          : <div className="mail-peek" aria-busy={!email.full || html === undefined}>{email.full ? (email.body ? <MailText text={email.body} /> : t('mail.noBody')) : `${mailSnippet(email.snippet)}…`}</div>
        : <button className="mail-card-snip" onClick={() => setPeek(true)}>{mailSnippet(email.snippet) || t('mail.noBody')}</button>}
      {!email.thread && <div className="mail-peek-bar">
        <button className="link-btn small" aria-expanded={peek} onClick={() => setPeek((v) => !v)}>{peek ? `▴ ${t('mail.peekHide')}` : `▾ ${t('mail.peek')}`}</button>
        {peek && <button className="link-btn small" onClick={() => open('read')}>⤢ {t('mail.peekPanel')}</button>}
      </div>}
      {!email.thread && !!email.attachments.length && (
        <div className="att-chips">
          {email.attachments.slice(0, 4).map((a) => <button key={a.id} className="file-chip" title={t('mail.openAttachment')} onClick={() => void openAttachment(email.id, a)}>📎 {a.name} · {kb(a.size)}</button>)}
          {email.attachments.length > 4 && <button className="file-chip" onClick={() => open('read')}>+{email.attachments.length - 4}</button>}
        </div>
      )}
      <CardComments email={email} canPost={!!conv?.canPost} />
      <div className="mail-card-foot">
        <MailStatus email={email} />
        <span className="grow" />
        {taskBtn}
        {mine && email.status !== 'replied' && email.status !== 'scheduled' && <button className="btn small primary" onClick={() => open('reply')}>{t('mail.reply')}</button>}
      </div>
    </div>
  );
}

/** Mensaje de sistema «mail.shared»: se ve como un mensaje de quien lo trajo, con su comentario y la tarjeta. */
function CardHoverBar({ a }: { a: CardActions }) {
  return (
    <div className="card-actions-bar" role="toolbar">
      <button onClick={a.reply} title={t('menu.reply')} aria-label={t('menu.reply')}><Icon name="reply" size={17} /></button>
      {a.replyPrivately && <button onClick={a.replyPrivately} title={t('preply.action')} aria-label={t('preply.action')}>✉</button>}
      <button onClick={a.forward} title={t('card.forward')} aria-label={t('card.forward')}><Icon name="forward" size={17} /></button>
    </div>
  );
}
export const openForwardCard = (emailId: string) => openDialog((close) => <ForwardCardDialog emailId={emailId} onClose={close} />);
function ForwardCardDialog({ emailId, onClose }: { emailId: string; onClose: () => void }) {
  const d = useClient((s) => s.data)!;
  const email = useClient((s) => s.mails[emailId]);
  const [picked, setPicked] = useState<string[]>([]);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async () => {
    if (!picked.length || busy) return;
    setBusy(true);
    try {
      await client.forwardShared(emailId, picked, comment.trim() || undefined);
      const first = picked[0]!;
      toast(picked.length > 1 ? t('mail.sharedMany', { n: picked.length }) : t('mail.shared'), { label: t('lin.open'), run: () => navigate(`/c/${first}`) });
      onClose();
    } catch (e) { toast(errorText(e)); } finally { setBusy(false); }
  };
  return (
    <Modal title={t('card.forwardTitle')} onClose={onClose}>
      {email && (
        <div className="xcard mini"><div className="xcard-top"><span className={`src-ico ${email.provider === 'whatsapp' ? 'wa' : ''}`}><SrcIcon provider={email.provider} size={20} /></span>
          <div style={{ minWidth: 0 }}><b className="ellipsis" style={{ display: 'block' }}>{email.provider === 'whatsapp' ? email.wa?.chatName ?? email.subject : email.subject || t('mail.noSubject')}</b><span className="small muted ellipsis" style={{ display: 'block' }}>{email.snippet}</span></div></div></div>
      )}
      <ChatPicker picked={picked} setPicked={setPicked} exclude={email?.conversationId} />
      <textarea className="input" rows={2} maxLength={4000} placeholder={t('mail.commentPh')} value={comment} onChange={(e) => setComment(e.target.value)} />
      <WhoSees picked={picked} />
      <div className="modal-actions"><button className="btn ghost" onClick={onClose}>{t('common.cancel')}</button><button className="btn primary" disabled={!picked.length || busy} onClick={() => void go()}>{busy ? t('mail.sharing') : shareLabel(d, picked)}</button></div>
    </Modal>
  );
}

export function MailSharedRow({ m, p, onIssue, actions }: { m: MessageDTO; p: { emailId: string; comment?: string }; onIssue: (id: string) => void; actions?: CardActions }) {
  const d = useClient((s) => s.data)!;
  const author = personById(d, m.authorId);
  return (
    <div id={`msg-${m.conversationId}-${m.seq}`} data-mid={m.id} className="msg card-msg" {...(actions?.menu ?? {})}>
      {actions && <CardHoverBar a={actions} />}
      <div><Avatar person={author} org={orgById(d, author?.orgId)} size={34} /></div>
      <div style={{ minWidth: 0 }}>
        <div className="msg-meta"><span className="msg-author">{author?.name ?? t('common.participant')}</span><span className="msg-time">{new Date(m.createdAt).toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' })}</span></div>
        {p.comment && <div className="msg-body">{p.comment}</div>}
        <MailCard emailId={p.emailId} onIssue={onIssue} />
      </div>
    </div>
  );
}

// ---------- Panel del correo: leer, comentar, responder o programar ----------
type DrawerMode = 'read' | 'comments' | 'reply';
/** Se abre como una ficha: lo que se abra desde el correo (una persona, su tarea) queda encima, y «‹» vuelve aquí. */
export const openMailDrawer = (id: string, mode: DrawerMode = 'read') => openCard((close) => <MailDrawer id={id} mode={mode} onClose={close} />);

function MailDrawer({ id, mode, onClose }: { id: string; mode: DrawerMode; onClose: () => void }) {
  const d = useClient((s) => s.data)!, back = useContext(DialogBack);
  const { email, missing } = useSharedMail(id);
  // Para leer, abajo solo están los botones: el correo tiene todo el espacio y en el celular no salta el teclado.
  const [tab, setTab] = useState<'comment' | 'reply' | null>(mode === 'reply' ? 'reply' : mode === 'comments' ? 'comment' : null);
  const [note, setNote] = useState('');
  /** La respuesta empezada sigue viva aunque se oculte: su texto, el CC y los adjuntos escogidos. */
  const [began, setBegan] = useState(mode === 'reply'), reply = () => { setBegan(true); setTab('reply'); };
  // Siempre entero; solo si se vino a leer los comentarios sale recortado, para llegar a ellos de una.
  const [bodyOpen, setBodyOpen] = useState(mode !== 'comments');
  const [orig, setOrig] = useState<string | null>(null);
  const [origBusy, setOrigBusy] = useState(false);
  const [asText, setAsText] = useState(false);
  /** El asunto ya salió por arriba: pasa a la barra. */
  const [past, setPast] = useState(false);
  const html = useMailHtml(id, !!email && email.provider !== 'whatsapp');
  const box = useRef<HTMLElement>(null), page = useRef<HTMLDivElement>(null), title = useRef<HTMLHeadingElement>(null), commentsRef = useRef<HTMLDivElement>(null);
  // La tarjeta llega sin cuerpo: se pide al abrir el panel.
  useEffect(() => { if (email && !email.full) client.loadSharedMailFull(id).catch(() => {}); }, [id, !!email, email?.full]);
  const showOriginal = async () => {
    setOrigBusy(true);
    try { setOrig((await client.mailOriginal(id)).body); setBodyOpen(true); } catch (e) { toast(errorText(e)); } finally { setOrigBusy(false); }
  };
  // Con una ficha o un menú encima, Esc es de ellos.
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented && !box.current?.closest('[hidden]') && !document.querySelector('.ctx-menu')) (back ?? onClose)(); }; addEventListener('keydown', k); return () => removeEventListener('keydown', k); }, []);
  // El foco entra al correo: se puede bajar con las flechas.
  useEffect(() => { if (mode === 'comments') commentsRef.current?.scrollIntoView({ block: 'start' }); if (!box.current?.contains(document.activeElement)) page.current?.focus({ preventScroll: true }); }, [!!email]);
  useEffect(() => { if (tab === 'reply') box.current?.querySelector<HTMLElement>('.mail-reply-text')?.focus({ preventScroll: true }); }, [tab]);
  const mine = email?.sharedBy === d.me.id, isWa = email?.provider === 'whatsapp';
  const conv = email ? d.conversations.find((c) => c.id === email.conversationId) : null;
  const other = email ? (email.direction === 'out' ? email.to[0] : email.from) : null;
  const gmailLink = mine ? email?.webLink ?? null : null;
  // Un WhatsApp se responde en WhatsApp: el API da 400 a /reply (docs/CORREO.md).
  const canReply = mine && !isWa && !!conv?.canPost, due = canReply && email!.status === 'pending' && email!.direction === 'in';
  const subject = email ? (isWa ? email.subject : cleanSubject(email.subject)) || t('mail.noSubject') : t('mail.title');
  const kind = !email ? t('mail.title') : isWa ? 'WhatsApp' : email.thread ? t('ch.threadKind', { name: LABEL[email.provider] }) : t(email.direction === 'out' ? 'mail.kind.out' : 'mail.kind.in', { name: LABEL[email.provider] });
  const long = !!email && (email.body.length > 400 || email.body.split('\n').length > 6);
  const replyTo = t('mail.replyTo', { name: who(other).split(' ')[0] || '…' });
  return (
    <div className="drawer-shade" onClick={onClose}>
      <aside ref={box} className="mail-drawer" role="dialog" aria-label={subject} onClick={(e) => e.stopPropagation()}>
        <header className="mail-drawer-h">
          {back && <button type="button" className="icon-btn" onClick={back} aria-label={t('common.back')} title={t('common.back')}><Icon name="back" size={19} /></button>}
          {email && <span className={`src-ico ${isWa ? 'wa' : ''}`}><SrcIcon provider={email.provider} size={20} /></span>}
          <span className="grow ellipsis">{past ? <b>{subject}</b> : kind}</span>
          {gmailLink && <a className="mail-act" href={gmailLink} target="_blank" rel="noopener noreferrer" aria-label={t('mail.openIn', { name: LABEL[email!.provider] })} title={t('mail.openIn', { name: LABEL[email!.provider] })}><span>{t('mail.openIn', { name: LABEL[email!.provider] })}</span><Icon name="open" size={16} /></a>}
          <button type="button" className="icon-btn" onClick={onClose} aria-label={t('common.close')} title={t('common.close')}><Icon name="close" size={20} /></button>
        </header>
        {!email && <div className="hint" style={{ padding: 16 }}>{missing ? t('mail.unavailable') : t('common.loading')}</div>}
        {email && (
          <div ref={page} className="mail-drawer-b" tabIndex={-1} onScroll={(e) => setPast(!!title.current && title.current.getBoundingClientRect().bottom < e.currentTarget.getBoundingClientRect().top)}>
            <NamedHere id={email.conversationId} />
            <h2 ref={title} className="mail-subject">{subject}</h2>
            <MailMeta from={email.from} to={email.to} cc={email.cc} date={email.sentAt} provider={email.provider} owner={{ email: email.accountEmail, id: email.sharedBy }} />
            <div className="mail-acts">
              {due ? <button type="button" className="mail-act is-due" onClick={reply}><Icon name="reply" size={16} />{t('mail.pending')}</button> : <MailStatus email={email} />}
              {email.scheduledReply && <button type="button" className="mail-act" onClick={() => void client.cancelMailReply(email.id).then(() => toast(t('mail.scheduleCancelled'))).catch((e) => toast(errorText(e)))}>{t('mail.cancelSchedule')}</button>}
              {email.issueId ? <button type="button" className="mail-act" onClick={() => openCard((close) => <IssueDrawer id={email.issueId!} onClose={close} />)}><Icon name="task" size={16} />{t('mail.seeTask')}</button>
                : conv?.canPost && <button type="button" className="mail-act" onClick={() => openDialog((close) => <MailTaskDialog email={email} onClose={close} />)}><Icon name="task" size={16} />{t('mail.taskCreate')}</button>}
            </div>
            {html && !asText && !orig ? <MailHtml html={html} /> : <div className={`mail-body ${bodyOpen || orig || !long ? '' : 'is-clamped'}`} aria-busy={!email.full}>{orig != null ? <MailText text={orig} /> : email.full ? (email.body ? <MailText text={email.body} /> : t('mail.noBody')) : `${mailSnippet(email.snippet)}…`}</div>}
            <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
              {html && !orig && <button className="link-btn" onClick={() => setAsText((v) => !v)}>{asText ? t('mail.asDesign') : t('mail.asText')}</button>}
              {(!html || asText) && email.full && !orig && long && mode === 'comments' && <button className="link-btn" onClick={() => setBodyOpen((v) => !v)}>{bodyOpen ? t('mail.less') : t('mail.moreBody')}</button>}
              {(!html || asText) && email.full && email.trimmed && !orig && <button className="link-btn" disabled={origBusy} onClick={() => void showOriginal()}>{origBusy ? t('common.loading') : t('mail.showHistory')}</button>}
              {orig && <button className="link-btn" onClick={() => setOrig(null)}>{t('mail.hideHistory')}</button>}
            </div>
            {!!email.attachments.length && (
              <>
                <div className="eyebrow">{t('mail.attachmentsOnDemand', { name: LABEL[email.provider] })}</div>
                {email.attachments.map((a) => (
                  <div key={a.id} className="mail-file">
                    <span className="mail-file-ico">{(a.name.split('.').pop() ?? '').slice(0, 4).toUpperCase()}</span>
                    <span className="grow" style={{ minWidth: 0 }}><b className="ellipsis" style={{ display: 'block' }}>{a.name}</b><span className="small muted">{kb(a.size)}</span></span>
                    <button className="btn small" onClick={() => void openAttachment(email.id, a)}>{t('mail.open')}</button>
                  </div>
                ))}
              </>
            )}
            {(email.comment || email.commentCount > 0 || tab === 'comment') && <>
              <div ref={commentsRef} className="eyebrow" style={{ marginTop: 6 }}>{t('comments.title')}{email.commentCount ? ` · ${email.commentCount}` : ''}</div>
              <MailComments email={email} />
            </>}
          </div>
        )}
        {email && conv?.canPost && (
          <div className={`mail-composer ${tab ? '' : 'is-shut'}`}>
            {tab ? (
              <div className="row">
                <div className="seg mail-seg grow" role="tablist">
                  <button role="tab" aria-selected={tab === 'comment'} className={tab === 'comment' ? 'on' : ''} onClick={() => setTab('comment')}>{t('mail.toTeam')}</button>
                  {canReply && <button role="tab" aria-selected={tab === 'reply'} className={tab === 'reply' ? 'on' : ''} onClick={reply}>{replyTo}</button>}
                </div>
                <button type="button" className="icon-btn" onClick={() => setTab(null)} aria-label={t('wa.hide')} title={t('wa.hide')}><Icon name="down" size={18} /></button>
              </div>
            ) : <>
              {canReply && <button type="button" className={`btn ${due ? 'primary' : ''}`} onClick={reply}><Icon name="reply" size={18} /><span className="ellipsis">{replyTo}</span></button>}
              <button type="button" className="btn" onClick={() => setTab('comment')}><Icon name="people" size={18} /><span className="ellipsis">{t('mail.toTeam')}</span></button>
            </>}
            {canReply && began && <div className="mail-replying" hidden={tab !== 'reply'}><ReplyBox email={email} onSent={onClose} /></div>}
            {tab === 'comment' && <CommentBox email={email} text={note} setText={setNote} />}
          </div>
        )}
      </aside>
    </div>
  );
}

function MailComments({ email }: { email: SharedMailDTO }) {
  const d = useClient((s) => s.data)!;
  const [list, setList] = useState<SharedMailCommentDTO[] | null>(null);
  useEffect(() => { let live = true; client.mailComments(email.id).then((c) => live && setList(c)).catch(() => live && setList(email.lastComments)); return () => { live = false; }; }, [email.id, email.commentCount]);
  const person = (id: string) => personById(d, id);
  return (
    <div className="mail-comments">
      {email.comment && (
        <div className="mail-comment">
          <Avatar person={person(email.sharedBy)} org={null} size={26} />
          <div><div className="small"><b>{person(email.sharedBy)?.name.split(' ')[0]}</b> <span className="muted">{fmtDate(email.createdAt)}</span></div>{email.comment}</div>
        </div>
      )}
      {list === null && <div className="hint">{t('common.loading')}</div>}
      {list?.length === 0 && !email.comment && <div className="hint">{t('mail.noComments')}</div>}
      {list?.map((c) => (
        <div key={c.id} className="mail-comment">
          <Avatar person={person(c.authorId)} org={null} size={26} />
          <div><div className="small"><b>{c.authorId === d.me.id ? t('common.youShort') : person(c.authorId)?.name.split(' ')[0]}</b> <span className="muted">{fmtDate(c.createdAt)}</span></div>{c.body}</div>
        </div>
      ))}
    </div>
  );
}

/** Lo escrito vive en el panel: no se pierde al pasar a responder ni al ocultar la caja. */
function CommentBox({ email, text, setText }: { email: SharedMailDTO; text: string; setText: (v: string) => void }) {
  const [busy, setBusy] = useState(false);
  const send = async () => {
    const body = text.trim(); if (!body || busy) return;
    setBusy(true);
    try { await client.commentMail(email.id, body); setText(''); } catch (e) { toast(errorText(e)); } finally { setBusy(false); }
  };
  return (
    <>
      <textarea className="input" rows={2} autoFocus value={text} placeholder={t('mail.commentTeamPh')} onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }} />
      <div className="row"><span className="small muted grow">{t('mail.teamOnly', { name: who(email.direction === 'out' ? email.to[0] : email.from).split(' ')[0] ?? '' })}</span><button className="btn small primary" disabled={!text.trim() || busy} onClick={() => void send()}>{t('comments.send')}</button></div>
    </>
  );
}

function ReplyBox({ email, onSent }: { email: SharedMailDTO; onSent: () => void }) {
  const d = useClient((s) => s.data)!;
  const conv = useClient((s) => s.conversations[email.conversationId]);
  const me = (email.accountEmail ?? '').toLowerCase();
  const to = email.direction === 'out' ? email.to : email.from ? [email.from] : [];
  const defaultCc = useMemo(() => [...email.to, ...email.cc].map((a) => a.email).filter((e, i, l) => e !== me && !to.some((x) => x.email === e) && l.indexOf(e) === i), [email.id]);
  const draftKey = `chaggu:mail-draft:${email.id}`;
  const [body, setBody] = useState(() => { try { return localStorage.getItem(draftKey) ?? ''; } catch { return ''; } });
  const [cc, setCc] = useState(defaultCc.join(', '));
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState<null | 'draft' | 'send'>(null);
  const [custom, setCustom] = useState(false);
  const [at, setAt] = useState('');
  useEffect(() => { try { body ? localStorage.setItem(draftKey, body) : localStorage.removeItem(draftKey); } catch {} }, [body]);
  // Adjuntos del chat (lo que el equipo subió al hilo): los últimos de los mensajes cargados.
  const files = useMemo(() => (conv?.messages ?? []).flatMap((m) => (m.attachments ?? []).filter((a) => a.kind !== 'voice').map((a) => ({ ...a, by: m.authorId }))).slice(-12).reverse(), [conv?.messages]);
  const ccList = cc.split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean);
  const badCc = ccList.some((x) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x));
  // El correo solo sale hacia la IA con el permiso de la persona; al darlo, sigue solo.
  const allowed = useClient((s) => s.data?.me.aiConsent === true), [asks, setAsks] = useState(false);
  useEffect(() => { if (allowed && asks) { setAsks(false); void gg(); } }, [allowed]);
  const gg = async () => {
    if (!allowed) return setAsks(true);
    setBusy('draft');
    try { const r = await client.draftMailReply(email.id); setBody(r.body); } catch (e) { toast(errorText(e)); } finally { setBusy(null); }
  };
  const send = async (sendAt?: Date) => {
    if (!body.trim() || busy || badCc) return;
    setBusy('send');
    try {
      await client.replyMail(email.id, { body: body.trim(), cc: ccList, attachmentIds: picked, sendAt: sendAt?.toISOString(), notifyChat: true });
      try { localStorage.removeItem(draftKey); } catch {}
      toast(sendAt ? t('mail.scheduledToast', { when: fmtWhen(sendAt.toISOString()) }) : t('mail.sentToast'));
      onSent();
    } catch (e) { toast(errorText(e)); } finally { setBusy(null); }
  };
  const scheduleMenu = (e: React.MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    openMenuAt(r.left - 160, r.top - 8, [
      ...quickTimes().filter((q) => q.key !== '20m').map((q) => ({ label: q.label, icon: '🕒', onSelect: () => void send(q.date) })),
      { divider: true }, { label: t('mail.pickTime'), icon: '📅', onSelect: () => setCustom(true) },
    ]);
  };
  return (
    <>
      <div className="small muted">{t('mail.meta.to')}: {to.map(who).join(', ')} · {t('mail.from')}: {email.accountEmail}</div>
      <label className="mail-cc small">CC <input className="input" value={cc} onChange={(e) => setCc(e.target.value)} placeholder={t('mail.ccPh')} /></label>
      {badCc && <div className="error small">{t('mail.badCc')}</div>}
      <textarea data-kept="" className="input mail-reply-text" rows={6} value={body} maxLength={20000} autoFocus placeholder={t('mail.replyPh')} onChange={(e) => setBody(e.target.value)} />
      <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
        <button className="btn small" disabled={!!busy} onClick={() => void gg()}>{busy === 'draft' ? t('mail.ggWorking') : `✨ ${t('mail.gg')}`}</button>
        <span className="small muted">{email.commentCount ? t('mail.ggHint', { n: email.commentCount }) : t('mail.ggHintNone')}</span>
      </div>
      {asks && <GgConsentBanner text={t('mail.ggConsent')} />}
      {!!files.length && (
        <details className="mail-attach-pick">
          <summary className="small">📎 {picked.length ? t('mail.attachN', { n: picked.length }) : t('mail.attachFromChat')}</summary>
          {files.map((a) => (
            <label key={a.id} className="check small">
              <input type="checkbox" checked={picked.includes(a.id)} onChange={(e) => setPicked((l) => (e.target.checked ? [...l, a.id].slice(0, 10) : l.filter((x) => x !== a.id)))} />
              <span className="grow ellipsis">{a.name} · {kb(a.sizeBytes ?? 0)} · {personById(d, a.by)?.name.split(' ')[0]}</span>
            </label>
          ))}
        </details>
      )}
      {custom && (
        <div className="row" style={{ gap: 6 }}>
          <input className="input" type="datetime-local" value={at} min={new Date(Date.now() + 60_000 - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 16)} onChange={(e) => setAt(e.target.value)} aria-label={t('mail.pickTime')} />
          <button className="btn small primary" disabled={!at || !body.trim() || !!busy} onClick={() => void send(new Date(at))}>{t('mail.schedule')}</button>
        </div>
      )}
      <div className="row">
        <span className="small muted grow">{t('mail.sentVia', { name: LABEL[email.provider] })}</span>
        <div className="split-btn">
          <button className="btn small primary" disabled={!body.trim() || !!busy || badCc} onClick={() => void send()}>{busy === 'send' ? t('mail.sending') : t('mail.send')}</button>
          <button className="btn small primary" disabled={!body.trim() || !!busy || badCc} aria-label={t('mail.scheduleMenu')} title={t('mail.scheduleMenu')} onClick={scheduleMenu}>▾</button>
        </div>
      </div>
    </>
  );
}

// ---------- Tarea desde el correo ----------
function MailTaskDialog({ email, onClose }: { email: SharedMailDTO; onClose: () => void }) {
  const d = useClient((s) => s.data)!;
  const conv = d.conversations.find((c) => c.id === email.conversationId);
  const [title, setTitle] = useState(email.direction === 'in' ? `${t('mail.taskPrefix')} ${who(email.from).split(' ')[0]}: ${email.subject.replace(/^\s*((re|rv|fw|fwd|aw)\s*:\s*)+/i, '')}`.slice(0, 200) : email.subject.slice(0, 200));
  const [owner, setOwner] = useState<string>(d.me.id);
  const [due, setDue] = useState('');
  const [close, setClose] = useState(true);
  const [busy, setBusy] = useState(false);
  const create = async () => {
    setBusy(true);
    try { await client.mailTask(email.id, { title: title.trim(), ownerId: owner || null, dueDate: due || null, closeOnReply: close }); toast(t('mail.taskCreated')); onClose(); }
    catch (e) { toast(errorText(e)); } finally { setBusy(false); }
  };
  return (
    <Modal title={t('mail.taskTitle')} onClose={onClose}>
      <NamedHere id={email.conversationId} />
      <label className="field"><span>{t('mail.taskName')}</span><input className="input" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} autoFocus /></label>
      <label className="field"><span>{t('mail.taskOwner')}</span>
        <select className="input" value={owner} onChange={(e) => setOwner(e.target.value)}>
          <option value="">{t('mail.taskNoOwner')}</option>
          {(conv?.memberIds ?? [d.me.id]).map((id) => <option key={id} value={id}>{personById(d, id)?.name ?? id}</option>)}
        </select>
      </label>
      <label className="field"><span>{t('mail.taskDue')}</span><input className="input" type="date" value={due} min={ymd(new Date())} onChange={(e) => setDue(e.target.value)} /></label>
      <label className="check"><input type="checkbox" checked={close} onChange={(e) => setClose(e.target.checked)} /> {t('mail.taskClose')}</label>
      <div className="hint">{t('mail.taskHint')}</div>
      <div className="modal-actions"><button className="btn ghost" onClick={onClose}>{t('common.cancel')}</button><button className="btn primary" disabled={busy || title.trim().length < 2} onClick={() => void create()}>{t('mail.taskCreate')}</button></div>
    </Modal>
  );
}

// ---------- WhatsApp ----------
export function WaSharedRow({ m, p, onIssue, actions }: { m: MessageDTO; p: WaShared & { emailId?: string }; onIssue?: (id: string) => void; actions?: CardActions }) {
  const d = useClient((s) => s.data)!;
  const author = personById(d, m.authorId);
  return (
    <div id={`msg-${m.conversationId}-${m.seq}`} data-mid={m.id} className="msg card-msg" {...(actions?.menu ?? {})}>
      {actions && <CardHoverBar a={actions} />}
      <div><Avatar person={author} org={orgById(d, author?.orgId)} size={34} /></div>
      <div style={{ minWidth: 0 }}>
        <div className="msg-meta"><span className="msg-author">{author?.name ?? t('common.participant')}</span><span className="msg-time">{new Date(m.createdAt).toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' })}</span></div>
        {p.comment && <div className="msg-body">{p.comment}</div>}
        {/* Desde la 040 el mensaje compartido tiene registro propio (hilo y tarea); los viejos se pintan del payload. */}
        {p.emailId ? <MailCard emailId={p.emailId} onIssue={onIssue} /> : (
          <div className="card mail-card wa-card">
            <div className="mail-card-top">
              <span className="src-ico wa"><WaIcon size={22} /></span>
              <div style={{ minWidth: 0 }}>
                <div className="mail-card-kind">WhatsApp{p.accountKind === 'business' ? ' Business' : ''}{p.chatName ? ` · ${p.isGroup ? `👥 ${t('wa.groupShort')}` : ''}${p.chatName}` : ''}</div>
                <div className="small muted">{p.fromMe ? t('common.youShort') : p.author ?? t('wa.someone')}{p.sentAt ? ` · ${fmtDate(p.sentAt)}` : ''}</div>
              </div>
            </div>
            <blockquote className="wa-quote">{p.text}</blockquote>
          </div>
        )}
      </div>
    </div>
  );
}

type WaShareMsg = { id: string; body: string; author: string | null; fromMe: boolean; sentAt?: string };
/** Llevar uno o varios mensajes de WhatsApp (del mismo chat, en su orden) a uno o varios chats, igual que un correo. Varios llegan en una sola tarjeta. */
export function WaShareDialog({ accountId, jid, message, messages, chatName, isGroup, conversationId, onClose, onDone }: { accountId: string; jid: string; message?: WaShareMsg; messages?: WaShareMsg[]; chatName: string; isGroup?: boolean; /** El chat que ya viene escogido. */ conversationId?: string; onClose: () => void; onDone?: () => void }) {
  const d = useClient((s) => s.data)!;
  const list = messages ?? (message ? [message] : []);
  const many = list.length > 1;
  const [picked, setPicked] = useState<string[]>(conversationId ? [conversationId] : []);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const share = async () => {
    if (!picked.length || busy) return;
    setBusy(true);
    try {
      await client.shareWhatsApp({ accountId, jid, ...(many ? { messageIds: list.map((m) => m.id) } : { messageId: list[0]!.id }), conversationIds: picked, comment: comment.trim() || undefined });
      const first = picked[0]!;
      toast(picked.length > 1 ? t('mail.sharedMany', { n: picked.length }) : t('mail.shared'), { label: t('lin.open'), run: () => navigate(`/c/${first}`) });
      onDone?.();
      onClose();
    } catch (e) { toast(errorText(e)); } finally { setBusy(false); }
  };
  return (
    <Modal title={many ? t('wa.bringTitleN', { n: list.length }) : t('wa.bringTitle')} onClose={onClose}>
      {many ? (
        <div className="xcard mini"><div className="xcard-top"><span className="src-ico wa"><WaIcon size={20} /></span><div style={{ minWidth: 0 }}><b className="ellipsis" style={{ display: 'block' }}>{isGroup ? '👥 ' : ''}{chatName}</b><span className="small muted">{t('wa.nMessages', { n: list.length })}</span></div></div>
          <div className="wa-items is-preview">
            {list.slice(0, 4).map((m) => <div key={m.id} className="wa-item"><b className="wa-item-who">{m.fromMe ? t('common.youShort') : m.author ?? t('wa.someone')}:</b> <span className="wa-item-text">{m.body.slice(0, 160) || '📎'}</span></div>)}
            {list.length > 4 && <div className="small muted">+{list.length - 4}</div>}
          </div></div>
      ) : list[0] && (
        <div className="xcard mini"><div className="xcard-top"><span className="src-ico wa"><WaIcon size={20} /></span><div style={{ minWidth: 0 }}><b className="ellipsis" style={{ display: 'block' }}>{isGroup ? '👥 ' : ''}{chatName}</b><span className="small muted">{list[0].fromMe ? t('common.youShort') : list[0].author ?? t('wa.someone')}{list[0].sentAt ? ` · ${fmtDate(list[0].sentAt)}` : ''}</span></div></div>
          <blockquote className="wa-quote">{list[0].body.slice(0, 400)}</blockquote></div>
      )}
      <ChatPicker picked={picked} setPicked={setPicked} />
      <textarea className="input" rows={2} maxLength={4000} placeholder={t('wa.commentPh')} value={comment} onChange={(e) => setComment(e.target.value)} />
      <WhoSees picked={picked} />
      <div className="modal-actions"><button className="btn ghost" onClick={onClose}>{t('common.cancel')}</button><button className="btn primary" disabled={!picked.length || busy} onClick={() => void share()}>{busy ? t('mail.sharing') : shareLabel(d, picked)}</button></div>
    </Modal>
  );
}

/** Llevar al chat un mensaje de WhatsApp, desde la conversación (Canales.tsx). Si ese chat se bloquea, la ventana se cierra. */
export const openWaShare = (p: { accountId: string; jid: string; name: string; isGroup: boolean; message: WaShareMsg; conversationId?: string }) =>
  openWaDialog(p, (close) => <WaShareDialog accountId={p.accountId} jid={p.jid} chatName={p.name} isGroup={p.isGroup} message={p.message} conversationId={p.conversationId} onClose={close} />);

/** Hoy: invitación a conectar el correo. Solo si nadie está conectado; se cierra con ✕ y no vuelve. */
const NUDGE_KEY = 'chaggu:mail-nudge-off';
export function MailConnectNudge() {
  const on = useClient((s) => canMail(s.data));
  const [off, setOff] = useState(() => { try { return localStorage.getItem(NUDGE_KEY) === '1'; } catch { return false; } });
  const [list, setList] = useState<MailConnectionDTO[] | null>(null);
  useEffect(() => { if (on && !off) client.mailConnections().then(setList).catch(() => {}); }, [on, off]);
  if (!on || off || !list || list.some((c) => c.status === 'active') || !list.some((c) => c.available)) return null;
  const close = () => { setOff(true); try { localStorage.setItem(NUDGE_KEY, '1'); } catch {} };
  return (
    <div className="card mail-nudge">
      <span className="row" style={{ gap: 4 }} aria-hidden><ProviderIcon provider="google" size={22} /><ProviderIcon provider="microsoft" size={22} /></span>
      <span className="grow" style={{ minWidth: 0 }}><b style={{ display: 'block' }}>{t('mail.nudgeTitle')}</b><span className="small muted">{t('mail.nudgeBody')}</span></span>
      <button className="btn small primary" onClick={() => navigate('/correo')}>{t('mail.connect')}</button>
      <button className="icon-btn" aria-label={t('common.close')} onClick={close}>×</button>
    </div>
  );
}

