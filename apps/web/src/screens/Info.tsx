import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactElement, type ReactNode } from 'react';
import { ANON_MIN_MEMBERS, openAccess, type AskKind, type BootstrapDTO, type CalendarEventDTO, type ConversationDTO, type IssueDTO, type PersonDTO } from '@tiecoms/contracts';
import { client, useClient } from '../app-client.ts';
import { onYes } from '../asking.tsx';
import { muteOptions, mutedText, openCard, openDialog, soundMenu, soundName, unmute } from '../actions.tsx';
import { byStart, groupsWith, meetingsWith, tasksWith } from '../agenda.ts';
import { askKinds } from '../asks.ts';
import { startCall } from '../call.ts';
import { errorText, locale, t, tn } from '../i18n.ts';
import { Icon } from '../icons.tsx';
import { ChagguIcon } from '../mail-bits.tsx';
import { isClosed } from '../issue-bits.tsx';
import { TAG_MAX, canTag, cleanTag, groupMembers, memberTag, saveMemberTag } from '../member-tags.ts';
import { menuProps, openMenuAt, toast, type MenuItem } from '../menu.tsx';
import { AuthorFrom } from '../author-ui.tsx';
import { ChatWith, CompanyButton } from '../companies-ui.tsx';
import { groupCards } from '../places.ts';
import { navigate, peoplePath } from '../router.ts';
import { Avatar, Modal, OrgMark, conversationSubtitle, conversationTitle, directOtherId, faceById, orgById, personById, personInk } from '../ui.tsx';
import { AddMembersDialog, ConversationIssues, EventRow, IntegrationsPanel, IssueDrawer, IssueRow, NewIssueDialog, PersonalChatDialog, newEvent, openCompany, openGroupAccess } from '../later.tsx';
import { goChaggu, withDirect, writeIn } from '../direct.ts';
import { callIn } from './Call.tsx';
import { GroupChannels, Passing, PersonChannels, useHint, useWriteTo } from './CanalesFicha.tsx';
import { LeftNote, leftItem, type One } from '../left-ui.tsx';
import { RowAvatar } from './InboxList.tsx';
import { PhotoCropDialog, pickImage } from './PhotoCrop.tsx';
import { openProfile } from './Profile.tsx';
import '../info.css';

/**
 * Fichas de un grupo y de una persona (CH125). Se abren al tocar el nombre del chat, una foto o a alguien de la lista, y
 * están enlazadas: del grupo a su gente, y de cada persona a las reuniones, tareas y grupos que tienen en común.
 */

/** Lo que solo se puede hacer con el chat a la vista. Sin él (desde la lista) la ficha no lo ofrece. */
export interface InfoHost { search: () => void; pins: () => void; links: () => void; pinned: number; /** Cuándo se abrió el chat. */ since: number }
const fail = (e: unknown) => toast(errorText(e));
export const first = (name: string) => name.split(' ')[0]!;
export const under = (el: HTMLElement, items: MenuItem[]) => { const r = el.getBoundingClientRect(); openMenuAt(r.left, r.bottom + 4, items); };
export const openIssue = (id: string) => openCard((close) => <IssueDrawer id={id} onClose={close} />);
export const newTask = (conversationId: string, assigneeIds?: string[]) => openDialog((close) => <NewIssueDialog conversationId={conversationId} assigneeIds={assigneeIds} onClose={close} />);

/** Pide los datos al abrir, y distingue «no hay» de «todavía no llegan» y de «no se pudo». */
export function useAsk(ask: () => Promise<unknown>, key: string): { state: 'wait' | 'ok' | 'failed'; again: () => void } {
  const [n, setN] = useState(0);
  const [state, setState] = useState<'wait' | 'ok' | 'failed'>('wait');
  useEffect(() => {
    let live = true;
    setState('wait');
    ask().then(() => { if (live) setState('ok'); }, () => { if (live) setState('failed'); });
    return () => { live = false; };
  }, [key, n]);
  return { state, again: () => setN(n + 1) };
}

// ---------- Piezas ----------
export function Section({ title, n, action, children }: { title: string; n?: number; action?: ReactNode; children: ReactNode }) {
  return <section className="info-sec"><div className="info-sec-head"><h4>{title}{n ? <span>{n}</span> : null}</h4>{action}</div><div className="info-box">{children}</div></section>;
}
export function Line({ icon, label, value, onClick, tone, end }: { icon: Parameters<typeof Icon>[0]['name']; label: ReactNode; value?: ReactNode; onClick?: (el: HTMLElement) => void; tone?: 'danger' | 'accent'; end?: ReactNode }) {
  const body = <><span className="info-ico" aria-hidden><Icon name={icon} size={18} /></span><span className="grow"><span className="info-label">{label}</span>{value && <span className="info-value">{value}</span>}</span></>;
  const cls = `info-line ${tone ? `is-${tone}` : ''}`;
  if (!onClick || end) return <div className={cls}>{onClick ? <button type="button" className="info-line-main" onClick={(e) => onClick(e.currentTarget)}>{body}</button> : body}{end}</div>;
  return <button type="button" className={cls} onClick={(e) => onClick(e.currentTarget)}>{body}<Icon name="down" size={16} /></button>;
}
export interface ActionItem { icon: Parameters<typeof Icon>[0]['name'] | ReactElement; label: string; onClick: (el: HTMLElement) => void; main?: boolean }
export function Actions({ items }: { items: (ActionItem | false | undefined)[] }) {
  const list = items.filter((x) => !!x);
  // Más de cinco en una fila quedan sin aire: van en dos, y cada una llena el ancho aunque una traiga menos.
  const two = list.length > 5, top = Math.ceil(list.length / 2), low = list.length - top;
  return <div className="info-actions" style={two ? { gridAutoFlow: 'row', gridTemplateColumns: `repeat(${top * low}, minmax(0, 1fr))` } : undefined}>{list.map((a, n) => <button key={a.label} type="button" style={two ? { gridColumn: `span ${n < top ? low : top}` } : undefined} className={`info-action ${a.main ? 'is-main' : ''}`} onClick={(e) => a.onClick(e.currentTarget)}>{typeof a.icon === 'string' ? <Icon name={a.icon} size={20} /> : a.icon}<span>{a.label}</span></button>)}</div>;
}
export const Plus = ({ label, onClick }: { label: string; onClick: () => void }) => <button type="button" className="icon-btn info-plus" aria-label={label} title={label} onClick={onClick}><Icon name="plus" size={18} /></button>;
/** Lo que se dice mientras no hay filas que mostrar. */
export function Nothing({ ask, children }: { ask: ReturnType<typeof useAsk>; children: ReactNode }) {
  if (ask.state === 'wait') return <div className="info-wait" role="status" aria-label={t('common.loading')}><i /><i /></div>;
  if (ask.state === 'failed') return <div className="info-none">{t('info.failed')} <button type="button" className="link-btn" onClick={ask.again}>{t('chat.retry')}</button></div>;
  return <div className="info-none">{children}</div>;
}

// ---------- Hablar, llamar, reunirse o dejarle una tarea ----------
export const goDirect = (userId: string, onClose: () => void, call?: 'audio' | 'video') => withDirect(userId, (id) => { onClose(); navigate(`/c/${id}`); return call && startCall(id, call); });

/** Todo lo que se puede hacer con alguien de un grupo (clic derecho, mantener pulsado o «···»). */
export function memberMenu(conv: ConversationDTO, p: PersonDTO): MenuItem[] {
  const d = client.getState().data!;
  const me = p.id === d.me.id, bot = p.kind === 'agent', group = conv.kind !== 'direct', admin = !!conv.adminIds?.includes(p.id), creator = conv.createdBy === p.id;
  const calls = d.features?.calls === true;
  const setAdmin = (on: boolean) => onYes(t(on ? 'chat.makeAdminConfirm' : 'chat.unmakeAdminConfirm', { name: p.name }), t(on ? 'chat.makeAdmin' : 'chat.unmakeAdmin'), () => client.setMemberAdmin(conv.id, p.id, on).catch(fail), on);
  return [
    { label: t('person.view'), icon: '👤', onSelect: () => openPerson(p, conv.id) },
    ...(me || bot ? [] : [
      { label: t('person.message'), icon: '✉', onSelect: () => goDirect(p.id, () => {}) },
      ...(calls ? [{ label: t('person.call'), icon: '☎', onSelect: () => goDirect(p.id, () => {}, 'audio') }] : []),
      { label: t('info.meetWith', { name: first(p.name) }), icon: '📅', onSelect: () => withDirect(p.id, (id) => newEvent({ conversationId: id })) },
      ...(conv.canPost ? [{ label: t('info.giveTask'), icon: '◆', onSelect: () => newTask(conv.id, [p.id]) }] : []),
    ]),
    { divider: true },
    ...(canTag(conv, p.id, d.me.id) ? [{ label: t(memberTag(conv, p.id) ? 'mtag.change' : me ? 'mtag.addMine' : 'mtag.add'), icon: '🏷', onSelect: () => openRole(conv.id, p.id) }] : []),
    ...(group && conv.canManage && conv.adminIds && !bot && !p.guest && !(admin && creator) && (!me || admin)
      ? [{ label: t(admin ? (me ? 'chat.leaveAdmin' : 'chat.unmakeAdmin') : 'chat.makeAdmin'), icon: '👑', onSelect: () => setAdmin(!admin) }] : []),
    ...(group && conv.canManage && !me && !creator && !bot
      ? [{ divider: true }, { label: t('chat.remove'), icon: '⎋', danger: true, onSelect: () => onYes(t('chat.removeConfirm', { name: p.name }), t('chat.remove'), () => client.removeMember(conv.id, p.id).catch(fail)) }] : []),
  ];
}

// ---------- El rol de cada quien en el grupo ----------
export const openRole = (conversationId: string, userId: string) => openDialog((close) => <RoleDialog conversationId={conversationId} userId={userId} onClose={close} />);

/** Como la etiqueta de miembro de WhatsApp: se escribe con palabras propias y se ve cómo queda junto al nombre. */
function RoleDialog({ conversationId, userId, onClose }: { conversationId: string; userId: string; onClose: () => void }) {
  const d = useClient((s) => s.data)!;
  const conv = d.conversations.find((c) => c.id === conversationId);
  const p = personById(d, userId);
  const now = memberTag(conv, userId) ?? '';
  const [text, setText] = useState(now);
  const [busy, setBusy] = useState(false);
  const said = useClient((s) => s.conversations[conversationId]?.messages.findLast((m) => m.authorId === userId && m.kind === 'text' && !m.deletedAt && m.body.length > 3)?.body);
  if (!conv || !p) return null;
  const mine = userId === d.me.id, clean = cleanTag(text), left = TAG_MAX - text.length;
  const ideas = [...new Set([p.title, p.area, ...t('mtag.ideas').split('|')].filter((x): x is string => !!x && x.length <= TAG_MAX && x !== clean))].slice(0, 5);
  const save = (value: string) => {
    if (busy) return;
    setBusy(true);
    saveMemberTag(conversationId, userId, value || null).then(() => { toast(t(value ? 'mtag.saved' : 'mtag.removed')); onClose(); }).catch((e) => { fail(e); setBusy(false); });
  };
  return (
    <Modal title={mine ? t('mtag.mine') : t('mtag.of', { name: first(p.name) })} onClose={onClose} className="role-modal">
      <p className="role-in">{t('mtag.in', { name: conversationTitle(d, conv) })}</p>
      <form className="role-form" onSubmit={(e: FormEvent) => { e.preventDefault(); if (clean !== now) save(clean); }}>
        <span className="role-field">
          <input className="input" autoFocus value={text} maxLength={TAG_MAX} placeholder={t('mtag.ph')} aria-label={mine ? t('mtag.mine') : t('mtag.of', { name: p.name })} onChange={(e) => setText(e.target.value)} />
          {left <= 12 && <span className="role-left" aria-hidden>{left}</span>}
        </span>
        <div className="role-ideas">{ideas.map((x) => <button key={x} type="button" className="chip" onClick={() => setText(x)}>{x}</button>)}</div>
        <p className="hint">{t(mine ? 'mtag.help' : 'mtag.helpFor', { name: first(p.name) })}</p>
        <div className="role-preview" aria-label={t('mtag.preview')}>
          <span className="role-preview-title">{t('mtag.preview')}</span>
          <Avatar person={p} org={null} size={34} />
          <div className="role-bubble">
            <div className="msg-meta"><span className="msg-author" style={{ color: personInk(p.id) }}>{p.name}</span><AuthorFrom org={orgById(d, p.orgId)} guest={p.guest} role={clean} still /></div>
            {said ? <span className="role-said">{said.replace(/\s+/g, ' ')}</span> : <><i /><i /></>}
          </div>
        </div>
        <div className="modal-actions">
          {now && <button type="button" className="btn ghost danger-text" disabled={busy} onClick={() => save('')}>{t('mtag.remove')}</button>}
          <span className="grow" />
          <button type="button" className="btn ghost" onClick={onClose}>{t('common.cancel')}</button>
          <button className="btn primary" disabled={busy || clean === now}>{busy ? t('common.wait') : t('common.save')}</button>
        </div>
      </form>
    </Modal>
  );
}

// ---------- Participantes ----------
const SHOWN = 8;
function MemberRow({ d, conv, p }: { d: BootstrapDTO; conv: ConversationDTO; p: PersonDTO }) {
  const tag = memberTag(conv, p.id), me = p.id === d.me.id;
  const guest = p.guest ? (p.guestUntil ? t('chat.guestUntil', { date: new Date(p.guestUntil).toLocaleDateString(locale(), { day: 'numeric', month: 'short' }) }) : t('common.guest')) : null;
  const about = p.left ? t('left.short') : [tag ? null : p.title, tag ? null : p.area, p.kind === 'agent' ? t('chat.bot') : null, guest].filter(Boolean).join(' · ');
  const menu = () => memberMenu(conv, p);
  return (
    <div className="member-row" {...menuProps(menu)}>
      <button type="button" className="info-line-main" onClick={() => openPerson(p, conv.id)}>
        <Avatar person={p} org={null} size={38} />
        <span className="grow">
          <span className="info-label ellipsis">{p.name}{me ? <span className="muted"> {t('common.you')}</span> : null}</span>
          {tag ? <span className="member-role"><Icon name="tag" size={12} /><span className="ellipsis">{tag}{about && <span className="muted"> · {about}</span>}</span></span> : about ? <span className="info-value ellipsis">{about}</span> : null}
        </span>
        {conv.adminIds?.includes(p.id) && <span className="member-admin" title={conv.createdBy === p.id ? t('chat.creator') : undefined}>{t('chat.admin')}</span>}
      </button>
      <button type="button" className="icon-btn member-more" aria-label={t('chat.memberMenu', { name: p.name })} onClick={(e) => under(e.currentTarget, menu())}><Icon name="more" size={18} /></button>
    </div>
  );
}

function Members({ d, conv }: { d: BootstrapDTO; conv: ConversationDTO }) {
  const [q, setQ] = useState(''), [looking, setLooking] = useState(false), [all, setAll] = useState(false);
  const total = conv.memberIds.length, many = total > SHOWN;
  const groups = useMemo(() => groupMembers(d, conv, looking ? q : ''), [d.people, d.former, d.organizations, conv, q, looking]);
  const found = groups.reduce((n, g) => n + g.people.length, 0);
  let room = all || looking ? Infinity : SHOWN;
  return (
    <Section title={t('ws.participants')} n={total} action={many && <button type="button" className={`icon-btn info-plus ${looking ? 'is-on' : ''}`} aria-pressed={looking} aria-label={t('info.findPeople')} title={t('info.findPeople')} onClick={() => { setLooking(!looking); setQ(''); }}><Icon name="search" size={17} /></button>}>
      {looking && <input className="input info-find" type="search" autoFocus value={q} placeholder={t('info.findPeople')} aria-label={t('info.findPeople')} onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setLooking(false); setQ(''); } }} />}
      {!looking && conv.canManage && <Line icon="plus" tone="accent" label={t('info.addPeople')} onClick={() => openDialog((close) => <AddMembersDialog conversationId={conv.id} onClose={close} />)} />}
      {groups.map((g) => {
        const people = g.people.slice(0, room);
        room -= people.length;
        if (!people.length) return null;
        return (
          <div key={g.org?.id ?? ''} role="group" aria-label={g.org?.name ?? t('info.noCompany')}>
            {groups.length > 1 && <div className="member-org">{g.org ? <CompanyButton org={g.org} size={16} /> : <span className="ellipsis">{t('info.noCompany')}</span>}<span>{g.people.length}</span></div>}
            {people.map((p) => <MemberRow key={p.id} d={d} conv={conv} p={p} />)}
          </div>
        );
      })}
      {looking && !found && <div className="info-none">{t('info.nobody', { q })}</div>}
      {many && !looking && <button type="button" className="info-more" onClick={() => setAll(!all)}>{all ? t('info.less') : t('info.seeAll', { n: total })}</button>}
    </Section>
  );
}

// ---------- Lo que se comparte y los ajustes: igual en un grupo y en un directo ----------
function Meetings({ conv }: { conv: ConversationDTO }) {
  const all = useClient((s) => s.events);
  const ask = useAsk(() => client.loadEvents(new Date(Date.now() - 3600_000), new Date(Date.now() + 60 * 86400_000), conv.id), conv.id);
  const next = Object.values(all).filter((e) => e.conversationId === conv.id && !e.cancelledAt && Date.parse(e.endsAt) > Date.now()).sort(byStart);
  return (
    <Section title={t('info.meetings')} n={next.length} action={conv.canPost && <Plus label={t('cal.newTitle')} onClick={() => newEvent({ conversationId: conv.id })} />}>
      {next.length ? next.slice(0, 3).map((e) => <EventRow key={e.id} ev={e} showConv={false} />) : <Nothing ask={ask}>{t('info.noMeetings')}</Nothing>}
      {(next.length > 3 || conv.kind !== 'direct') && <button type="button" className="info-more" onClick={() => navigate(`/agenda?grupo=${conv.id}`)}>{t('info.calendar')}</button>}
    </Section>
  );
}

function Tasks({ d, conv }: { d: BootstrapDTO; conv: ConversationDTO }) {
  const all = useClient((s) => s.issues);
  const [full, setFull] = useState(false);
  const ask = useAsk(() => client.loadIssues({ conversationId: conv.id }), conv.id);
  const canCreate = !!conv.canPost && d.workspaces.find((w) => w.id === conv.workspaceId)?.myRole !== 'guest';
  const here = Object.values(all).filter((i) => i.conversationId === conv.id);
  const open = here.filter((i) => !isClosed(i) && !i.parentIssueId).sort((a, b) => (a.dueDate ?? '9').localeCompare(b.dueDate ?? '9'));
  return (
    <Section title={t('nav.issues')} n={open.length} action={canCreate && <Plus label={t('issue.newTitle')} onClick={() => newTask(conv.id)} />}>
      {full ? <ConversationIssues conversationId={conv.id} canCreate={canCreate} onOpen={openIssue} />
        : open.length ? open.slice(0, 3).map((i) => <IssueRow key={i.id} i={i} showWhere={false} onOpen={openIssue} />) : <Nothing ask={ask}>{t('info.noTasks')}</Nothing>}
      {(open.length > 3 || here.length > open.length) && <button type="button" className="info-more" onClick={() => setFull(!full)}>{full ? t('info.less') : t('info.allTasks')}</button>}
    </Section>
  );
}

function Shared({ conv, host, onClose }: { conv: ConversationDTO; host?: InfoHost; onClose: () => void }) {
  return (
    <Section title={t('info.shared')}>
      {host && <Line icon="pin" label={t('bar.pins')} value={host.pinned || null} onClick={() => { onClose(); host.pins(); }} />}
      {host && <Line icon="link" label={t('bar.links')} value={conv.linkCount || null} onClick={() => { onClose(); host.links(); }} />}
      <Line icon="folder" label={t('nav.files')} onClick={() => { onClose(); navigate(`/archivos?conversationId=${conv.id}`); }} />
    </Section>
  );
}

/**
 * En un grupo que no es de una comunidad: si cada quien puede escoger escribir en anónimo. Lo decide quien lo administra y lo ven
 * todos. En una comunidad va junto a quién entra (<Access>).
 */
function LetAnon({ conv }: { conv: ConversationDTO }) {
  const on = !!conv.anonAllowed, can = conv.canManage && ['group', 'internal', 'multi'].includes(conv.kind) && !conv.parentId, [busy, setBusy] = useState(false);
  const d = useClient((s) => s.data)!, short = ANON_MIN_MEMBERS - conv.memberIds.filter((id) => personById(d, id)?.kind !== 'agent').length;
  if (conv.communityAccess || (!on && !can)) return null;
  const set = () => { setBusy(true); void client.letAnon(conv.id, !on).catch(fail).finally(() => setBusy(false)); };
  return (
    <Line icon="shield" label={t('am.let')} value={on && short > 0 ? (short === 1 ? t('am.missingOne') : t('am.missing', { n: short })) : t(can ? 'am.letHint' : 'cm.canAnon', { n: ANON_MIN_MEMBERS })}
      end={can ? <button type="button" className="switch" role="switch" aria-checked={on} aria-label={t('am.let')} disabled={busy} onClick={set} /> : undefined} />
  );
}

const always = { receipt: 'ask.alwaysReceipt', answer: 'ask.alwaysAnswer' } as const;
function Settings({ conv }: { conv: ConversationDTO }) {
  const d = useClient((s) => s.data)!;
  // Solo si el servidor ya sabe pedirlo (los anteriores no traen comunidades ni guardados).
  const ready = useClient((s) => !!s.saved), asks = ready ? askKinds(conv, d.me.id, (id) => personById(d, id)?.kind === 'human') : [];
  const pick = (alwaysAsk: AskKind | null) => void client.setConversationPrefs(conv.id, { alwaysAsk }).catch(fail);
  const muted = !!conv.mutedUntil && Date.parse(conv.mutedUntil) > Date.now();
  const toggle = (el: HTMLElement) => { if (muted) void unmute(conv); else under(el, [{ label: t('mute.how'), disabled: true }, ...muteOptions(conv)]); };
  return (
    <Section title={t('info.settings')}>
      <Line icon={muted ? 'bellOff' : 'bell'} label={t('mute.switch')} value={mutedText(conv) ?? t('mute.switchHint')} onClick={toggle}
        end={<button type="button" className="switch" role="switch" aria-checked={muted} aria-label={t('mute.switch')} onClick={(e) => toggle(e.currentTarget)} />} />
      {asks.length > 0 && <Line icon="checks" label={t('ask.alwaysTitle')} value={t(conv.alwaysAsk ? always[conv.alwaysAsk] : 'ask.alwaysNone')} onClick={(el) => under(el, [
        { label: t('ask.alwaysHint'), disabled: true },
        { label: t('ask.alwaysNone'), icon: '○', hint: conv.alwaysAsk ? undefined : '✓', onSelect: () => pick(null) },
        ...asks.map((k) => ({ label: t(always[k]), icon: k === 'receipt' ? '✔✔' : '↩', hint: conv.alwaysAsk === k ? '✓' : undefined, onSelect: () => pick(k) })),
      ])} />}
      <LetAnon conv={conv} />
      <Line icon="music" label={t('sound.chat')} value={soundName(conv.sound)} onClick={(el) => under(el, soundMenu(conv).items!)} />
      <Line icon="palette" label={t('info.customize')} onClick={() => openDialog((close) => <PersonalChatDialog conv={conv} onClose={close} />)} />
    </Section>
  );
}

// ---------- Ficha del grupo ----------
function GroupHero({ d, conv }: { d: BootstrapDTO; conv: ConversationDTO }) {
  const title = conversationTitle(d, conv);
  const canEdit = conv.canPost && (conv.kind === 'multi' || conv.canManage);
  const [name, setName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const card = useMemo(() => groupCards(d).get(conv.id), [d, conv.id]);
  const choose = () => void pickImage().then((f) => {
    if (!f) return;
    if (!f.type.startsWith('image/')) toast(t('photo.invalid'));
    else openDialog((close) => <PhotoCropDialog group file={f} title={t('photo.cropGroupTitle')} onClose={close} onSave={async (blob) => { await client.setConversationAvatar(conv.id, blob); }} />);
  });
  const photo = (el: HTMLElement) => (conv.avatarUrl ? under(el, [
    { label: t('group.changePhoto'), icon: '📷', onSelect: choose },
    { label: t('group.removePhoto'), icon: '🗑', danger: true, onSelect: () => onYes(t('group.removeConfirm'), t('group.removePhoto'), () => client.removeConversationAvatar(conv.id).then(() => toast(t('group.photoRemoved'))).catch(fail)) },
  ]) : choose());
  const save = (e: FormEvent) => {
    e.preventDefault();
    const n = (name ?? '').trim();
    if (n.length < 2 || n === conv.name) { setName(null); return; }
    setBusy(true);
    client.renameConversation(conv.id, n).then(() => { setName(null); toast(t('group.renamed')); }).catch(fail).finally(() => setBusy(false));
  };
  const face = <RowAvatar c={conv} dir={d} group={card} size={92} />;
  return (
    <div className="info-hero">
      {canEdit ? <button type="button" className="info-photo" aria-label={t(conv.avatarUrl ? 'group.changePhoto' : 'group.addPhoto')} title={t(conv.avatarUrl ? 'group.changePhoto' : 'group.addPhoto')} onClick={(e) => photo(e.currentTarget)}>{face}<span className="info-photo-edit" aria-hidden><Icon name="photo" size={15} /></span></button>
        : <span className="info-photo">{face}</span>}
      {canEdit && !conv.avatarUrl && <button type="button" className="link-btn info-add-photo" onClick={choose}>{t('group.addPhoto')}</button>}
      {name !== null ? (
        <form className="info-rename" onSubmit={save}>
          <input className="input" autoFocus value={name} minLength={2} maxLength={120} aria-label={t('group.nameLabel')} onChange={(e) => setName(e.target.value)} onFocus={(e) => e.target.select()}
            onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setName(null); } }} />
          <button className="btn primary small" disabled={busy || name.trim().length < 2}>{t('common.save')}</button>
        </form>
      ) : canEdit ? <button type="button" className="info-name is-editable" title={t('group.rename')} onClick={() => setName(conv.name ?? title)}>{title}<Icon name="edit" size={16} /></button>
        : <div className="info-name">{title}</div>}
      <div className="info-sub">{card ? <ChatWith d={d} c={conv} card={card} /> : conversationSubtitle(d, conv)}{(card?.others.length ?? 0) > 1 ? <span className="is-line">{tn(conv.memberIds.length, 'n.participant', 'n.participants')}</span> : ` · ${tn(conv.memberIds.length, 'n.participant', 'n.participants')}`}</div>
    </div>
  );
}

/** En un grupo de una comunidad: si es público o privado, cómo se entra y si se puede escribir en anónimo. */
function Access({ conv }: { conv: ConversationDTO }) {
  const a = conv.communityAccess, ws = conv.workspaceId;
  if (!a || !ws) return null;
  const how = a === 'announcements' ? t('cm.announceHint') : t(`cm.access.${a}Hint`);
  return (
    <section className="info-sec"><div className="info-box">
      <Line icon={a === 'open' ? 'globe' : a === 'announcements' ? 'megaphone' : a === 'everyone' ? 'people' : 'lock'} label={t(a === 'everyone' ? 'cm.forAll' : `cm.access.${a}`)}
        value={conv.anonAllowed ? <>{how}<br />{t('cm.canAnon')}.</> : how} onClick={conv.canManage && a !== 'announcements' ? () => openGroupAccess(ws, conv.id) : undefined} />
    </div></section>
  );
}

function GroupInfo({ d, conv, host, onClose }: { d: BootstrapDTO; conv: ConversationDTO; host?: InfoHost; onClose: () => void }) {
  const calls = d.features?.calls === true && conv.canPost;
  const mine = memberTag(conv, d.me.id), side = conv.deriveKind === 'side';
  // En una comunidad, quién lo lee depende de cómo se entra. Uno oculto es como cualquier otro grupo: nadie puede pedir entrar.
  const access = conv.communityAccess, open = !!access && openAccess(access);
  const scope = conv.kind === 'internal' ? t('chat.scopeInternal', { org: orgById(d, conv.internalOrgId)?.name ?? '' }) : conv.kind === 'multi' ? t('chat.scopeMulti')
    : t(!access || access === 'hidden' ? 'chat.scopeGroup' : access === 'open' || access === 'private' ? `cm.scope.${access}` : 'cm.scope.all');
  return (
    <>
      <GroupHero d={d} conv={conv} />
      <Actions items={[
        calls && !side && { icon: 'phone', label: t('person.call'), onClick: () => { onClose(); callIn(conv.id, 'audio'); } },
        calls && !side && { icon: 'video', label: t('info.video'), onClick: () => { onClose(); callIn(conv.id, 'video'); } },
        conv.canPost && { icon: 'calendar', label: t('info.meeting'), onClick: () => newEvent({ conversationId: conv.id }) },
        conv.canPost && { icon: 'task', label: t('issue.drawerTitle'), onClick: () => newTask(conv.id) },
        !side && !conv.anonAllowed && !conv.communityAccess && conv.memberIds.length > 2 && { icon: 'people', label: t('pp.their'), onClick: () => { onClose(); navigate(peoplePath(`chat:${conv.id}`)); } },
        host ? { icon: 'search', label: t('info.search'), onClick: () => { onClose(); host.search(); } } : { icon: 'thread', label: t('cal.toChat'), main: true, onClick: () => { onClose(); navigate(`/c/${conv.id}`); } },
      ]} />
      <Access conv={conv} />
      <GroupChannels conv={conv} onClose={onClose} />
      {canTag(conv, d.me.id, d.me.id) && <section className="info-sec"><div className="info-box"><Line icon="tag" label={t('mtag.mine')} value={mine ?? t('mtag.empty')} onClick={() => openRole(conv.id, d.me.id)} /></div></section>}
      <Members d={d} conv={conv} />
      {conv.canPost && <Meetings conv={conv} />}
      {conv.canPost && <Tasks d={d} conv={conv} />}
      <Shared conv={conv} host={host} onClose={onClose} />
      <Settings conv={conv} />
      {(conv.kind === 'group' || conv.kind === 'internal') && conv.workspaceId && <div className="info-integrations"><IntegrationsPanel conv={conv} /></div>}
      <section className="info-sec"><div className="info-box">
        <Line icon="leave" tone="danger" label={t('chat.leave')} onClick={() => onYes(t('chat.leaveConfirm'), t('chat.leave'), () => client.removeMember(conv.id, d.me.id).then(() => { onClose(); navigate('/'); }).catch(fail))} />
      </div><p className="info-scope"><Icon name={open ? 'globe' : 'lock'} size={13} /> {scope}</p></section>
    </>
  );
}

// ---------- Ficha de una persona ----------
/** CH102: quien administra la empresa de esta persona puede cerrarle la sesión (el servidor valida el rango). */
function Security({ d, p }: { d: BootstrapDTO; p: PersonDTO }) {
  const org = orgById(d, p.orgId);
  const [reason, setReason] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (p.id === d.me.id || p.kind === 'agent' || p.guest || !org || (org.myRole !== 'owner' && org.myRole !== 'admin')) return null;
  const signOut = () => {
    setBusy(true);
    client.signOutMember(org.id, p.id, reason ?? '').then((r) => { setReason(null); toast(t('person.signedOut').replace('{n}', String(r.sessions))); }).catch(fail).finally(() => setBusy(false));
  };
  return (
    <Section title={t('person.security')}>
      {reason === null ? <Line icon="leave" tone="danger" label={t('person.signOut')} onClick={() => setReason('')} />
        : <div className="person-signout">
            <p className="hint">{t('person.signOutHint')}</p>
            <label className="small muted">{t('person.signOutReason')}<textarea className="input" rows={2} maxLength={300} value={reason} placeholder={t('person.signOutReasonPh')} onChange={(e) => setReason(e.target.value)} /></label>
            <div className="row"><button className="btn danger" disabled={busy} onClick={signOut}>{t('person.signOutConfirm')}</button><button className="btn" disabled={busy} onClick={() => setReason(null)}>{t('common.cancel')}</button></div>
          </div>}
    </Section>
  );
}

/** Unas pocas, y las demás al pedirlas. */
export function Some<T>({ list, n = 4, children }: { list: readonly T[]; n?: number; children: (x: T) => ReactNode }) {
  const [all, setAll] = useState(false), more = list.length - n;
  return <>{(all || more < 2 ? list : list.slice(0, n)).map(children)}{more > 1 && <button type="button" className="info-more" aria-expanded={all} onClick={() => setAll(!all)}>{all ? t('info.less') : t('info.more', { n: more })}</button>}</>;
}
/** Reuniones con alguien o con una empresa: las que vienen y, si se piden, las que ya pasaron. */
export function CommonMeetings({ title, none, pick, action }: { title: string; none: string; pick: (all: CalendarEventDTO[]) => { next: CalendarEventDTO[]; past: CalendarEventDTO[] }; action?: ReactNode }) {
  const events = useClient((s) => s.events), [past, setPast] = useState(false);
  const ask = useAsk(() => client.loadEvents(new Date(Date.now() - 45 * 86400_000), new Date(Date.now() + 60 * 86400_000)), 'events');
  const meets = useMemo(() => pick(Object.values(events)), [events, pick]);
  return (
    <Section title={title} n={meets.next.length} action={action}>
      {meets.next.length ? <Some list={meets.next}>{(e) => <EventRow key={e.id} ev={e} />}</Some> : <Nothing ask={ask}>{none}</Nothing>}
      {past && meets.past.slice(0, 6).map((e) => <EventRow key={e.id} ev={e} />)}
      {meets.past.length > 0 && <button type="button" className="info-more" aria-expanded={past} onClick={() => setPast(!past)}>{past ? t('info.less') : t('info.pastMeetings')}</button>}
    </Section>
  );
}
/** Tareas abiertas con alguien o con una empresa, según a quién le tocan. */
export function CommonTasks({ title, none, pick, action, owner = false }: { title: string; none: string; pick: (all: IssueDTO[]) => { label: string; list: IssueDTO[] }[]; action?: ReactNode; owner?: boolean }) {
  const issues = useClient((s) => s.issues), ask = useAsk(() => client.loadIssues({ open: true }), 'issues');
  const parts = useMemo(() => pick(Object.values(issues)).filter((x) => x.list.length), [issues, pick]);
  return (
    <Section title={title} n={parts.reduce((n, x) => n + x.list.length, 0)} action={action}>
      {parts.map((x) => <Fragment key={x.label}><div className="info-sub-head">{x.label}</div><Some list={x.list}>{(i) => <IssueRow key={i.id} i={i} showOwner={owner} onOpen={openIssue} />}</Some></Fragment>)}
      {!parts.length && <Nothing ask={ask}>{none}</Nothing>}
    </Section>
  );
}

/** Lo que tenemos en común: reuniones, tareas de lado y lado, y los grupos donde estamos los dos. */
function InCommon({ d, p, onClose }: { d: BootstrapDTO; p: PersonDTO; onClose: () => void }) {
  const [more, setMore] = useState(false), me = d.me.id, name = first(p.name);
  const meets = useCallback((all: CalendarEventDTO[]) => meetingsWith(all, me, p.id, Date.now()), [me, p.id]);
  const tasks = useCallback((all: IssueDTO[]) => { const x = tasksWith(all, me, p.id); return [{ label: t('info.yourTurn'), list: x.mine }, { label: t('info.theirTurn', { name }), list: x.theirs }]; }, [me, p.id, name]);
  const groups = useMemo(() => groupsWith(d, p.id), [d, p.id]);
  const cards = useMemo(() => groupCards(d), [d]);
  const direct = d.conversations.find((c) => c.kind === 'direct' && c.memberIds.length === 2 && c.memberIds.includes(p.id));
  const shownGroups = more ? groups : groups.slice(0, 4), open = p.left?.by !== 'company';
  return (
    <>
      <CommonMeetings title={t('info.commonMeetings')} none={t('info.noCommonMeetings')} pick={meets} action={open && <Plus label={t('info.meetWith', { name })} onClick={() => withDirect(p.id, (id) => newEvent({ conversationId: id }))} />} />
      <CommonTasks title={t('info.commonTasks')} none={t('info.noCommonTasks')} pick={tasks} action={open && direct && <Plus label={t('info.giveTask')} onClick={() => newTask(direct.id, [p.id])} />} />
      {groups.length > 0 && <Section title={t('person.inGroups')} n={groups.length}>
        {shownGroups.map((c) => {
          const role = memberTag(c, p.id);
          return (
            <button key={c.id} type="button" className="info-line" onClick={() => { onClose(); navigate(`/c/${c.id}`); }}>
              <RowAvatar c={c} dir={d} group={cards.get(c.id)} size={32} />
              <span className="grow"><span className="info-label ellipsis">{conversationTitle(d, c)}</span>{role ? <span className="member-role"><Icon name="tag" size={12} /><span className="ellipsis">{role}</span></span> : <span className="info-value ellipsis">{conversationSubtitle(d, c)}</span>}</span>
              <Icon name="down" size={16} />
            </button>
          );
        })}
        {groups.length > 4 && <button type="button" className="info-more" onClick={() => setMore(!more)}>{more ? t('info.less') : t('info.seeAll', { n: groups.length })}</button>}
      </Section>}
    </>
  );
}

/** `conv`: el grupo desde donde se abrió, o el directo con esa persona. */
function PersonInfo({ d, p, conv, host, onClose }: { d: BootstrapDTO; p: PersonDTO; conv?: ConversationDTO; host?: InfoHost; onClose: () => void }) {
  const org = orgById(d, p.orgId), me = p.id === d.me.id, bot = p.kind === 'agent';
  const group = conv && conv.kind !== 'direct' && conv.memberIds.includes(p.id) ? conv : undefined;
  const here = conv?.kind === 'direct', calls = d.features?.calls === true;
  const role = memberTag(group, p.id), canRole = canTag(group, p.id, d.me.id);
  const time = p.sleep?.tz ? new Date().toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit', timeZone: p.sleep.tz }) : null;
  const admin = !!group?.adminIds?.includes(p.id);
  const rest = group ? memberMenu(group, p).filter((i) => i.icon === '👑' || i.icon === '⎋') : [];
  const their = !!org && !org.personId && { icon: 'people' as const, label: t('pp.their'), onClick: () => { onClose(); navigate(peoplePath(`org:${org.id}`)); } };
  const write = useWriteTo(p, onClose, me || bot), one: One = { who: { personId: p.id }, name: p.name, firm: org && !org.personId ? org.name : p.company ?? null, left: p.left ?? null }, closed = p.left?.by === 'company', hint = useHint(p);
  return (
    <>
      <div className="info-hero">
        <span className="info-photo"><Avatar person={p} org={org} size={92} /></span>
        <div className="info-name">{p.name}{me ? <span className="muted"> {t('common.you')}</span> : null}</div>
        {role && <button type="button" className="role-chip is-big" disabled={!canRole} onClick={() => openRole(group!.id, p.id)}>{role}</button>}
        <div className="info-sub">{[p.title, org || !p.company ? null : t('person.saysFrom', { company: p.company }), p.guest ? t('person.guest') : null, bot ? t('chat.bot') : null].filter(Boolean).join(' · ')}</div>
        {org && <button type="button" className="co-chip" title={t('co.view', { name: org.name })} onClick={() => openCompany(`org:${org.id}`)}><OrgMark org={org} size={20} /><span className="ellipsis">{org.name}</span><Icon name="down" size={14} /></button>}
        {time && !me && <div className="info-sub"><Icon name="clock" size={13} /> {t('person.local')}: {time}</div>}
      </div>
      {!me && !bot && <LeftNote x={one} hint={hint} />}
      {me ? <Actions items={[{ icon: 'edit', label: t('profile.edit'), onClick: openProfile, main: true }, canRole && { icon: 'tag', label: t('mtag.mine'), onClick: () => openRole(group!.id, p.id) }]} />
        : !bot && <Actions items={[
          // Escribirle es escribirle por chaggu; los otros canales van después. Con quien ya no está, lo que sigue es hablar con quien sí.
          closed ? their && { ...their, main: true } : { icon: <ChagguIcon size={22} />, label: 'chaggu', main: true, onClick: () => { if (here) { onClose(); writeIn(conv.id); } else goChaggu(p.id, undefined, onClose); } },
          !here && closed && { icon: 'thread', label: t('left.chat'), onClick: () => withDirect(p.id, (id) => { onClose(); navigate(`/c/${id}`); }) },
          ...write,
          !closed && !!p.left && their,
          calls && !closed && { icon: 'phone', label: t('person.call'), onClick: () => goDirect(p.id, onClose, 'audio') },
          calls && !closed && { icon: 'video', label: t('info.video'), onClick: () => goDirect(p.id, onClose, 'video') },
          !closed && { icon: 'calendar', label: t('info.meeting'), onClick: () => withDirect(p.id, (id) => newEvent({ conversationId: id })) },
          !closed && { icon: 'task', label: t('issue.drawerTitle'), onClick: () => (conv?.canPost ? newTask(conv.id, [p.id]) : withDirect(p.id, (id) => newTask(id, [p.id]))) },
          here && host && { icon: 'search', label: t('info.search'), onClick: () => { onClose(); host.search(); } },
        ]} />}
      {!me && !bot && <PersonChannels p={p} onClose={onClose} />}
      {group && (canRole || admin || rest.length > 0) && <Section title={t('info.inGroup', { name: conversationTitle(d, group) })}>
        {canRole && <Line icon="tag" label={me ? t('mtag.mine') : t('mtag.his')} value={role ?? t(me ? 'mtag.empty' : 'mtag.emptyFor')} onClick={() => openRole(group.id, p.id)} />}
        {admin && !rest.some((i) => i.icon === '👑') && <Line icon="crown" label={t('person.admin')} value={group.createdBy === p.id ? t('chat.creator') : null} />}
        {rest.map((i) => <Line key={i.label} icon={i.icon === '👑' ? 'crown' : 'leave'} label={i.label} tone={i.danger ? 'danger' : undefined} onClick={() => i.onSelect?.()} />)}
      </Section>}
      {!me && !bot && <InCommon d={d} p={p} onClose={onClose} />}
      {(p.phone || p.area || p.bio) && <Section title={t('info.contact')}>
        {p.phone && <a className="info-line" href={`tel:${p.phone.replace(/[^+\d]/g, '')}`}><span className="info-ico" aria-hidden><Icon name="phone" size={18} /></span><span className="grow"><span className="info-label">{p.phone}</span></span></a>}
        {p.area && <Line icon="people" label={t('profile.area')} value={p.area} />}
        {p.bio && <Line icon="info" label={t('info.about')} value={p.bio} />}
      </Section>}
      {!me && !bot && !p.left && !hint && leftItem(one).map((i) => <Section key={i.label} title=""><Line icon="leave" label={i.label!} onClick={() => i.onSelect?.()} /></Section>)}
      <Security d={d} p={p} />
    </>
  );
}

/** Lo que se abre al tocar el nombre de un chat: el grupo, o la persona si es un directo. */
export function ChatInfo({ id, host, onClose }: { id: string; host?: InfoHost; onClose: () => void }) {
  const d = useClient((s) => s.data)!;
  const conv = d.conversations.find((c) => c.id === id);
  if (!conv) return null;
  const other = conv.kind === 'direct' ? faceById(d, directOtherId(d, conv)) : null;
  if (conv.kind !== 'direct') return <div className="info"><GroupInfo d={d} conv={conv} host={host} onClose={onClose} /></div>;
  return (
    <div className="info">
      {other && other.id !== d.me.id && <PersonInfo d={d} p={other} conv={conv} host={host} onClose={onClose} />}
      <Shared conv={conv} host={host} onClose={onClose} />
      <Settings conv={conv} />
    </div>
  );
}
const infoTitle = (id: string) => t(client.getState().data?.conversations.find((c) => c.id === id)?.kind === 'direct' ? 'info.person' : 'info.group');

const STAY = 1000;
/** En el computador, al lado del chat. */
export function ChatInfoPanel({ id, host, onClose }: { id: string; host: InfoHost; onClose: () => void }) {
  const box = useRef<HTMLElement>(null);
  // Si el panel viene abierto con cada chat, primero el chat: lo de WhatsApp y el correo se pide cuando uno se queda en él.
  const [passing, setPassing] = useState(() => Date.now() - host.since < STAY);
  useEffect(() => { if (!passing) return; const h = setTimeout(() => setPassing(false), STAY - (Date.now() - host.since)); return () => clearTimeout(h); }, []);
  // Esc cierra el panel si el cursor está en él; en el chat, Esc es de la caja de escribir.
  return (
    <aside className="panel info-panel" ref={box} aria-label={infoTitle(id)} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }}>
      <div className="info-panel-head"><h3 className="grow">{infoTitle(id)}</h3><button type="button" className="icon-btn" onClick={onClose} aria-label={t('common.close')}><Icon name="close" size={18} /></button></div>
      <Passing.Provider value={passing}><ChatInfo id={id} host={host} onClose={() => {}} /></Passing.Provider>
    </aside>
  );
}
/** En el celular, en la cuadrícula y desde la lista de chats, como ficha. */
export const openChatInfo = (id: string, host?: InfoHost) => openCard((close) => <Modal title={infoTitle(id)} onClose={close} className="card-modal"><ChatInfo id={id} host={host} onClose={close} /></Modal>);

function PersonCard({ id, fallback, conversationId, onClose }: { id: string; fallback: PersonDTO; conversationId?: string; onClose: () => void }) {
  const d = useClient((s) => s.data)!;
  return <Modal title={t('info.person')} onClose={onClose} className="card-modal"><div className="info">
    <PersonInfo d={d} p={faceById(d, id) ?? fallback} conv={d.conversations.find((c) => c.id === conversationId)} onClose={onClose} />
  </div></Modal>;
}
export const openPerson = (person: PersonDTO, conversationId?: string) => openCard((close) => <PersonCard id={person.id} fallback={person} conversationId={conversationId} onClose={close} />);
