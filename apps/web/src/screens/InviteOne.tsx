/**
 * Invitar a alguien que todavía no está en chaggu (CH140, docs/GRUPOS.md › Su gente): a qué grupo entra, por dónde le llega, y ya. Se le
 * manda por donde ya se habla con esa persona: el correo lo envía chaggu y WhatsApp se abre con el mensaje escrito.
 */
import { useMemo, useRef, useState, type ReactNode } from 'react';
import { phoneText, type ConversationDTO } from '@tiecoms/contracts';
import { openDialog } from '../actions.tsx';
import { cachedLink, inviteCall, inviteGroups, kindFor, linkKey, rememberLink, type InviteHow, type InviteKind } from '../add-invite.ts';
import { client, useClient } from '../app-client.ts';
import { canMail, noteInvited } from '../canales.ts';
import { errorText, getLang, locale, t } from '../i18n.ts';
import { Icon } from '../icons.tsx';
import { openNewMail } from '../later.tsx';
import { ChagguIcon, WaIcon } from '../mail-bits.tsx';
import { copyText, dropToast, toast } from '../menu.tsx';
import { Modal, conversationTitle } from '../ui.tsx';
import { firstName, waLink } from './Canales.tsx';
import { SAVED } from './CanalesFicha.tsx';
import { InviteResult, OwnNameNote } from './Invitations.tsx';

export interface Guest { name: string; mails: readonly string[]; phones: readonly string[]; /** De qué empresa es, si está en chaggu. */ orgId?: string | null; /** Por dónde se habla con esa persona. */ by?: 'whatsapp' | 'mail' }
const SITE = 'https://chaggu.com';
/** Con quién: a uno de estos chats, si puedo invitar. Si no, la invitación es a abrir su cuenta. */
export const openInvite = (who: Guest, chats: readonly string[]) => { dropToast(SAVED); openDialog((close) => <InviteOne who={who} chats={chats} onClose={close} />); };

async function create(conv: ConversationDTO, as: InviteKind, how: InviteHow) {
  const c = inviteCall(as, conv.workspaceId!, conv.id, 'now', getLang(), how);
  return c.scope === 'organizations' ? client.createOrgInvitation(c.id, c.body) : client.createInvitation(c.id, c.body);
}
/** Un solo enlace para los que faltan: se pega en el grupo de WhatsApp o en un correo para todos. */
export async function copyForAll(chats: readonly string[]) {
  const d = client.getState().data!, conv = inviteGroups(d, chats)[0];
  if (!conv) return;
  try {
    const as = kindFor(d, conv, {})!, key = linkKey(as.key, conv.id, 'now'), name = conversationTitle(d, conv);
    let l = cachedLink(key);
    if (!l) { const r = await create(conv, as, { link: true }); l = { url: r.url ?? '', code: r.code ?? null, expiresAt: r.expiresAt }; rememberLink(key, l); }
    if (await copyText(t(l.code ? 'share.text' : 'share.textNoCode', { name, url: l.url, code: l.code ?? '' }))) toast(t('iv.allCopied', { group: name, date: new Date(l.expiresAt).toLocaleDateString(locale(), { day: 'numeric', month: 'long' }) }), undefined, 6000);
  } catch (e) { toast(errorText(e)); }
}

function InviteOne({ who, chats, onClose }: { who: Guest; chats: readonly string[]; onClose: () => void }) {
  const d = useClient((s) => s.data)!, known = who.orgId ? { orgId: who.orgId } : { email: who.mails[0] }, groups = useMemo(() => inviteGroups(d, chats, known), [d.conversations, d.workspaces, chats, known.orgId, known.email]), [at, setAt] = useState(''), conv = groups.find((c) => c.id === at) ?? groups[0] ?? null;
  const [busy, setBusy] = useState(''), [error, setError] = useState(''), [unsent, setUnsent] = useState<{ email: string; link: string } | null>(null), made = useRef(new Map<string, string>()), name = firstName(who.name), title = conv ? conversationTitle(d, conv) : '';
  /** Cómo entra: por correo, lo que diga ese correo; con un enlace, lo que se sepa de la persona. */
  const as = (email?: string) => (email ? kindFor(d, conv!, { email, orgId: who.orgId }) : null) ?? kindFor(d, conv!, known)!;
  /** El mensaje con su enlace, que sirve una sola vez. */
  const words = async () => {
    if (!conv) return t('iv.textAny', { name, url: SITE });
    const url = made.current.get(conv.id) ?? (await create(conv, as(), { once: true })).url ?? '';
    made.current.set(conv.id, url);
    return t('iv.text', { name, group: title, url });
  };
  const run = async (key: string, go: () => Promise<void>) => { if (busy) return; setBusy(key); setError(''); try { await go(); } catch (e) { setError(errorText(e)); } setBusy(''); };
  const now = () => new Date().toISOString();
  const byWa = (phone: string) => {
    // La pestaña se abre con el toque; si se abriera después de crear el enlace, el navegador la bloquea.
    const tab = window.open('about:blank', '_blank');
    void run(phone, async () => {
      try {
        const url = `${waLink(phone)}?text=${encodeURIComponent(await words())}`;
        if (tab) { tab.opener = null; tab.location.href = url; } else window.open(url, '_blank', 'noopener');
      } catch (e) { tab?.close(); throw e; }
      noteInvited([[phone, now()]]); onClose();
    });
  };
  const byMail = (email: string) => {
    if (!conv) { onClose(); return openNewMail({ to: [{ email, name: who.name }], letter: { subject: t('iv.subject'), body: t('iv.textAny', { name, url: SITE }) } }); }
    void run(email, async () => {
      const r = await create(conv, as(email), { email });
      if (!r.emailSent) return setUnsent({ email, link: r.url ?? '' });
      noteInvited([[email, now()]]); toast(t('dlg.emailSent', { email })); onClose();
    });
  };
  const copy = () => void run('copy', async () => { if (await copyText(await words())) { toast(t(conv ? 'iv.copied' : 'iv.copiedAny')); onClose(); } });
  // A un grupo la manda chaggu; sin grupo sale de mi propio correo, si puedo conectarlo.
  const mails = conv || canMail(d) ? who.mails : [];
  const wa = who.phones.map((x) => ({ key: x, icon: <WaIcon size={24} />, title: 'WhatsApp', sub: phoneText(x), act: t('iv.open'), go: () => byWa(x) })), mail = mails.map((x) => ({ key: x, icon: <Icon name="mail" size={21} />, title: t('ch.mail'), sub: x, act: t('ch.send'), go: () => byMail(x) }));
  const ways: { key: string; icon: ReactNode; title: string; sub: string; act: string; go: () => void }[] = [...(who.by === 'mail' ? [...mail, ...wa] : [...wa, ...mail]), { key: 'copy', icon: <Icon name="link" size={20} />, title: t('add.copyLink'), sub: t('iv.linkHow'), act: t('common.copy'), go: copy }];
  return (
    <Modal title={t('iv.title', { name })} onClose={onClose}>
      <div className="ch-share iv">
        <div className="iv-into"><ChagguIcon size={30} /><span className="grow">
          {!conv ? t('iv.toAny') : groups.length > 1 ? <label><span>{t('iv.into')}</span><select className="input" value={conv.id} onChange={(e) => { setAt(e.target.value); setUnsent(null); }}>{groups.map((c) => <option key={c.id} value={c.id}>{conversationTitle(d, c)}</option>)}</select></label> : <b>{t('iv.intoOne', { group: title })}</b>}
          {conv && <small>{t('iv.sees')}</small>}</span></div>
        <OwnNameNote />
        <div className="iv-ways" aria-label={t('iv.how')} role="group">{ways.map((w, n) => (
          <button key={w.key} type="button" className="ch-opt" disabled={!!busy} aria-busy={busy === w.key} onClick={w.go}>
            <span className="iv-ico">{w.icon}</span><span className="grow"><b className="ellipsis">{w.title}</b><small className="ellipsis">{w.sub}</small></span><span className={`btn small ${n ? '' : 'primary'}`} aria-hidden>{busy === w.key ? t('common.wait') : w.act}</span>
          </button>))}</div>
        {unsent && <InviteResult email={unsent.email} emailSent={false} link={unsent.link} />}
        {error && <p className="error" role="alert">{error}</p>}
      </div>
    </Modal>
  );
}
