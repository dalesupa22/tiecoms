import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { MessageDTO, PersonDTO, ReceiptLocation, ReceiptView } from '@tiecoms/contracts';
import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser';
import { openDialog } from '../actions.tsx';
import { client, platform, useClient } from '../app-client.ts';
import { messageLink } from '../app-links.ts';
import { errorText, locale, t } from '../i18n.ts';
import { toast } from '../menu.tsx';
import { canRespond, matchesReceipt } from '../receipts.ts';
import { Modal } from '../ui.tsx';
import './Receipts.css';

type Choice = NonNullable<ReceiptView['decision']>;
type Close = { onClose: () => void };
const post = <T,>(path: string, json: object) => client.request<T>(path, { method: 'POST', json });

function failure(e: unknown, sending = false) {
  const err = e as { code?: string; status?: number; name?: string };
  if (err?.code === 'receipt_unavailable' || err?.code === 'passkeys_unavailable') return t('receipt.unavailable');
  if (err?.code === 'recent_login_required') return t('receipt.signIn');
  if (err?.code === 'receipt_integrity') return t('receipt.invalid');
  if (err?.status === 409) return t(sending ? 'receipt.changed' : 'receipt.conflict');
  if (err?.code === 'invalid_passkey' || err?.name === 'WebAuthnError' || e instanceof DOMException) return t('receipt.notVerified');
  return errorText(e);
}

function MessageText({ text }: { text: string }) {
  // La misma cadena UTF-8 que se verifica antes de decidir. No interpretar formato, enlaces ni menciones.
  return <div className="receipt-text" translate="no" role="region" aria-label={t('receipt.body')} dir="auto">{text}</div>;
}

export function NewReceipt({ source, recipient, onClose }: Close & { source: MessageDTO; recipient: PersonDTO }) {
  const [clientMessageId] = useState(() => crypto.randomUUID());
  const [session] = useState(client.getSessionIdentity);
  const current = useClient(client.getSessionIdentity);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (session !== current) return null;
  async function send() {
    if (busy || client.getSessionIdentity() !== session) return;
    setBusy(true); setError('');
    try {
      await post<ReceiptView>('/receipts', {
        conversationId: source.conversationId, sourceMessageId: source.id, recipientId: recipient.id, clientMessageId, text: source.body,
      });
      if (client.getSessionIdentity() === session) { toast(t('receipt.sentToast')); onClose(); }
    } catch (e) { setError(failure(e, true)); } finally { setBusy(false); }
  }
  return <Modal title={t('receipt.request')} onClose={() => !busy && onClose()}>
    <div className="receipt-form">
      <div>{t('receipt.to')} <b>{recipient.name}</b></div>
      <MessageText text={source.body} />
      <p>{t('receipt.notice')}</p>
      <p className="small muted">{t('receipt.method')}</p>
      {error && <div className="error" role="alert">{error}</div>}
      <div className="modal-actions">
        <button className="btn ghost" disabled={busy} onClick={onClose}>{t('common.cancel')}</button>
        <button className="btn accent" disabled={busy} onClick={send}>{busy ? t('common.wait') : t('receipt.send')}</button>
      </div>
    </div>
  </Modal>;
}

export function ReceiptCard({ id, message, decided }: { id: string; message: MessageDTO; decided: boolean }) {
  const mine = useClient((s) => s.data?.me.id === message.authorId);
  const open = () => openDialog((close) => <ReceiptDialog key={id} id={id} message={message} onClose={close} />);
  return <div className="msg-card-row" id={`msg-${message.conversationId}-${message.seq}`}>
    <div className="card receipt-card">
      <svg aria-hidden width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
        <path d="M6 2.5h8l5 5v13a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-17a1 1 0 0 1 1-1ZM14 3v5h5M9 12h6M9 16h4" />
      </svg>
      <div className="grow">
        <b>{decided ? t('sys.receipt.decided') : t('receipt.title')}</b>
        {!decided && <div className="small muted">{mine ? t('receipt.sent') : t('receipt.openNotice')}</div>}
      </div>
      <button className="btn small" onClick={open}>{decided || mine ? t('receipt.review') : t('receipt.open')}</button>
    </div>
  </div>;
}

const status = (v: ReceiptView) => v.decision === 'accepted' ? t('receipt.accepted') : v.decision === 'declined' ? t('receipt.declined') : t('receipt.pending');
const statement = (choice: Choice) => choice === 'accepted' ? t('receipt.acceptance') : t('receipt.rejection');

function Stamp({ stamp }: { stamp: string }) {
  const instant = new Date(stamp);
  return <time dateTime={stamp}>{instant.toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'medium' })}
    <small>{instant.toISOString()}</small></time>;
}

function Coordinates({ location }: { location: ReceiptLocation }) {
  return <span dir="ltr">{location.latitude}, {location.longitude} · {t('receipt.precision', { n: Math.ceil(location.accuracy) })}</span>;
}

function RecordView({ view: v, paper = false }: { view: ReceiptView; paper?: boolean }) {
  const facts = <dl className="receipt-facts">
    <dt>{t('receipt.identifier')}</dt><dd><code>{v.id}</code></dd>
    <dt>{t('receipt.source')}</dt><dd><Stamp stamp={v.sourceCreatedAt} /><code>{v.sourceMessageId}</code></dd>
    <dt>{t('receipt.from')}</dt><dd>{v.sender.name}<small>{v.sender.id}</small></dd>
    <dt>{t('receipt.to')}</dt><dd>{v.recipient.name}<small>{v.recipient.id}</small></dd>
    <dt>{t('receipt.digest')}</dt><dd><code>{v.sha256}</code></dd>
  </dl>;
  return <>
    <div className="receipt-heading">
      <div><b>{v.sender.name}</b> → <b>{v.recipient.name}</b></div>
      <strong className={`receipt-status ${v.decision ?? 'pending'}`}>{status(v)}</strong>
    </div>
    <MessageText text={v.text} />
    <div className="receipt-dates">
      <div><b>{t('receipt.sent')}</b><Stamp stamp={v.sentAt} /></div>
      <div><b>{t('receipt.opened')}</b>{v.openedAt ? <Stamp stamp={v.openedAt} /> : t('receipt.noOpen')}</div>
      <div><b>{t('receipt.answer')}</b>{v.decidedAt ? <Stamp stamp={v.decidedAt} /> : t('receipt.noAnswer')}</div>
    </div>
    <p className="small muted">{t('receipt.clock')} · {Intl.DateTimeFormat().resolvedOptions().timeZone} · UTC</p>
    {v.decision && <div className="receipt-result">
      <b>{statement(v.decision)}</b>
      <div>{t('receipt.proof')}</div>
      {v.timeZone && <div>{t('receipt.zone')} · {v.timeZone}</div>}
      {v.location && <div>{t('receipt.coordinates')} · <Coordinates location={v.location} /><p>{t('receipt.locationCaveat')}</p></div>}
    </div>}
    {paper ? facts : <details className="receipt-details"><summary>{t('receipt.detail')} · SHA-256</summary>{facts}</details>}
    <p className="small muted">{t('receipt.method')}</p>
  </>;
}

async function download(path: string, filename: string) {
  // El JSON firmado se conserva byte por byte. No volver a serializar los campos ni almacenarlos en la caché de adjuntos.
  const blob = await client.fetchBlob('/api/v1' + path);
  const link = document.createElement('a');
  const url = URL.createObjectURL(blob);
  link.href = url; link.download = filename; document.body.appendChild(link);
  try { link.click(); } finally { link.remove(); window.setTimeout(() => URL.revokeObjectURL(url), 30_000); }
}

type Task = (operation: () => Promise<ReceiptView | void>) => void;

function PrintView({ view }: { view: ReceiptView }) {
  // Ocultar todo salvo la hoja de impresión, incluso en motores que no admiten :has().
  useEffect(() => {
    document.body.classList.add('receipt-printing');
    return () => document.body.classList.remove('receipt-printing');
  }, []);
  return createPortal(<article className="receipt-paper">
    <h1>{t('receipt.record')}</h1>
    <RecordView view={view} paper />
  </article>, document.body);
}

function ReceiptDialog({ id, message, onClose }: Close & { id: string; message: MessageDTO }) {
  const [session] = useState(client.getSessionIdentity);
  const current = useClient(client.getSessionIdentity);
  const me = useClient((s) => s.data?.me.id);
  const [view, setView] = useState<ReceiptView | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);
  const path = '/receipts/' + id;
  const open = () => post<ReceiptView>(path + '/open', {});
  const reload = () => client.request<ReceiptView>(path);
  const first = useRef<Promise<ReceiptView> | null>(null);
  async function run(operation: () => Promise<ReceiptView | void>) {
    if (busy || session !== client.getSessionIdentity() || !me) return;
    setBusy(true); setError('');
    try {
      const result = await operation();
      if (result) {
        if (!await matchesReceipt(result, id, message.conversationId, me)) {
          setView(null); setError(t('receipt.invalid')); return;
        }
        setView(result); setStale(false);
      }
    } catch (e) {
      if ((e as {status?: number}).status === 409) setStale(true);
      setError(failure(e));
    } finally { setBusy(false); }
  }
  // El montaje del diálogo solo ocurre tras el clic. Una misma promesa también durante el doble efecto de StrictMode.
  useEffect(() => { void run(() => first.current ??= open()); }, []);
  if (current !== session || !me) return null;
  return <Modal title={t('receipt.record')} onClose={onClose}>
    <div className="receipt-form">
      {view && <RecordView view={view} />}
      {view && !stale && canRespond(view, me) && <ResponseForm key={view.sha256} view={view} message={message} busy={busy} run={run} reload={reload} />}
      {busy && <div role="status" className="small muted">{t('common.wait')}</div>}
      {error && <div role="alert" className="error">{error}</div>}
      <div className="receipt-actions">
        {(view || error) && <button className="btn small" disabled={busy} onClick={() => run(view ? reload : open)}>{t('receipt.refresh')}</button>}
        {view && !stale && <>
          <button className="btn small" disabled={busy} onClick={() => run(() => download(path + '/evidence', 'chaggu-' + id + '.json'))}>{t('receipt.json')}</button>
          <button className="btn small" disabled={busy} onClick={() => window.print()}>{t('receipt.print')}</button>
          <button className="link-btn small" disabled={busy} onClick={() => run(() => download('/receipts/key.pem', 'chaggu.pem'))}>{t('receipt.key')}</button>
        </>}
      </div>
    </div>
    {view && !stale && <PrintView view={view} />}
  </Modal>;
}

function ResponseForm({ view, message, busy, run, reload }: {
  view: ReceiptView; message: MessageDTO; busy: boolean; run: Task; reload: () => Promise<ReceiptView>;
}) {
  const [password, setPassword] = useState('');
  const [choice, setChoice] = useState<Choice | null>(null);
  const [consent, setConsent] = useState(false);
  const [position, setPosition] = useState<ReceiptLocation | 'loading' | 'failed' | null>(null);
  const requestId = useRef(0);
  const { hasKey, recent, hasPassword } = view.keys;
  const session = client.getSessionIdentity();
  const active = useRef(true);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const stillActive = () => active.current && session === client.getSessionIdentity();
  if (platform !== 'web' || !window.isSecureContext || !window.PublicKeyCredential) {
    return <div>{t('receipt.unsupported')} <a href={messageLink(message)} target="_blank" rel="noopener noreferrer">{t('receipt.web')}</a></div>;
  }
  async function register() {
    setPassword('');
    const { startRegistration } = await import('@simplewebauthn/browser');
    if (!stillActive()) return;
    const optionsJSON = await post<PublicKeyCredentialCreationOptionsJSON>('/receipts/keys/options', recent ? {} : { password });
    if (!stillActive()) return;
    const response = await startRegistration({ optionsJSON });
    if (!stillActive()) return;
    await post('/receipts/keys/register', { response });
    return reload();
  }
  if (!hasKey) return <div className="receipt-response">
    <p>{t('receipt.enrollHint')}</p>
    {!recent && !hasPassword ? <p>{t('receipt.signIn')}</p> : <>
      {!recent && <label className="field">{t('receipt.password')}
        <input className="input" type="password" autoComplete="current-password" maxLength={200} disabled={busy} value={password} onChange={(e) => setPassword(e.target.value)} />
      </label>}
      <button className="btn primary" disabled={busy || (!recent && !password)} onClick={() => run(register)}>{t('receipt.enroll')}</button>
    </>}
  </div>;

  function shareLocation(enabled: boolean) {
    const request = ++requestId.current;
    setConsent(false);
    if (!enabled) { setPosition(null); return; }
    if (!navigator.geolocation) { setPosition('failed'); return; }
    setPosition('loading');
    const fail = () => { if (request === requestId.current && stillActive()) setPosition('failed'); };
    try {
      navigator.geolocation.getCurrentPosition(({ coords: { latitude, longitude, accuracy } }) => {
        if (request === requestId.current && stillActive()) setPosition({ latitude, longitude, accuracy });
      }, fail, { maximumAge: 0, timeout: 12000 });
    } catch { fail(); }
  }
  const ready = choice && consent && typeof position !== 'string';
  async function decide() {
    if (!choice || !consent || typeof position === 'string') return;
    const intent = {
      sha256: view.sha256, decision: choice, consent: true, location: position,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    };
    const path = '/receipts/' + view.id;
    const { startAuthentication } = await import('@simplewebauthn/browser');
    if (!stillActive()) return;
    const optionsJSON = await post<PublicKeyCredentialRequestOptionsJSON>(path + '/options', intent);
    if (!stillActive()) return;
    const response = await startAuthentication({ optionsJSON });
    if (!stillActive()) return;
    return post<ReceiptView>(path + '/decide', { ...intent, response });
  }
  return <fieldset disabled={busy} className="receipt-response">
    <legend>{t('receipt.decide')}</legend>
    <div className="receipt-choices">
      {(['accepted','declined'] as const).map((value) => <label key={value}>
        <input type="radio" name="receipt-response" checked={choice === value} onChange={() => { setChoice(value); shareLocation(false); }} />
        {value === 'accepted' ? t('receipt.accept') : t('receipt.decline')}
      </label>)}
    </div>
    {choice && <>
      <p className="small">{t('receipt.privacy')}</p>
      <label className="receipt-check">
        <input type="checkbox" checked={position !== null} onChange={(e) => shareLocation(e.target.checked)} />
        <span>{t('receipt.location')}</span>
      </label>
      {position && <div role="status" className="small">{position === 'loading' ? t('receipt.locating') : position === 'failed'
        ? t('receipt.noLocation') : <Coordinates location={position} />}</div>}
      <label className="receipt-check">
        <input type="checkbox" disabled={typeof position === 'string'} checked={consent} onChange={(e) => setConsent(e.target.checked)} />
        <b>{statement(choice)}</b>
      </label>
      <button className="btn primary" disabled={!ready} onClick={() => run(decide)}>
        {choice === 'accepted' ? t('receipt.confirmAccept') : t('receipt.confirmDecline')}
      </button>
    </>}
  </fieldset>;
}
