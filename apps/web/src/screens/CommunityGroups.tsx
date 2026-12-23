import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ANON_MIN_MEMBERS, openAccess, type BootstrapDTO, type CommunityAccess, type CommunityDTO, type CommunityGroupDTO, type PersonDTO, type WorkspaceDTO } from '@tiecoms/contracts';
import { openCard, openDialog } from '../actions.tsx';
import { filterPeople, runsCommunity } from '../add-invite.ts';
import { apiUrl, client, useClient } from '../app-client.ts';
import { OwnFace, communityTint } from '../companies-ui.tsx';
import { t, tn } from '../i18n.ts';
import { Icon } from '../icons.tsx';
import { isPending, type InboxRow } from '../inbox.ts';
import { menuProps, toast, type MenuItem } from '../menu.tsx';
import { navigate } from '../router.ts';
import { Avatar, Modal, orgById, personById } from '../ui.tsx';
import { Radios, Waiting, fail, onlyChanged, under, useGone } from './CommunityUi.tsx';
import { Count } from './InboxList.tsx';
import { openChatInfo, openPerson } from './Info.tsx';
import { Toggle } from './SocialDialogs.tsx';
import '../community.css';

/** Los grupos de una comunidad (CH125): los públicos se abren de una, a los privados se les pide entrar. */
export const canCreate = (ws: WorkspaceDTO) => runsCommunity(ws) || !!ws.community?.membersCreate;
const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? name;
/** «Ana», «Ana y Luis», «Ana, Luis y Sara». */
const listed = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')}${t('co.and')}${names.at(-1)}`);

export function GroupLine({ d, ws, com, g, row }: { d: BootstrapDTO; ws: WorkspaceDTO; com: CommunityDTO; g: CommunityGroupDTO; row?: InboxRow }) {
  const [busy, setBusy] = useState(false), id = g.conversationId;
  const conv = d.conversations.find((c) => c.id === id), news = g.access === 'announcements', closed = !openAccess(g.access), manage = g.joined ? !!conv?.canManage || (com.canManage && !closed) : com.canManage && !closed;
  const name = news && /^(Avisos|Announcements)$/.test(g.name) ? t('cm.announcements') : conv?.name ?? g.name, open = () => navigate(`/c/${id}`), ico = { width: 42, height: 42, borderRadius: 13 };
  const work = (p: Promise<unknown>) => { setBusy(true); p.catch(fail).finally(() => setBusy(false)); };
  const join = () => work(client.joinCommunityGroup(ws.id, id).then(open));
  // Mientras miraba la lista pudieron volverlo público: entonces entra de una.
  const ask = () => work(client.requestCommunityGroup(ws.id, id).then((r) => { if (r.joined) open(); else toast(t('cm.asked', { name })); }));
  const hosts = closed && !g.joined ? listed((g.hosts ?? []).map((x) => personById(d, x)?.name).filter((x): x is string => !!x).map(firstName)) : '';
  const about = [news ? g.description || t('cm.announceHint') : g.description, hosts ? t('cm.askWho', { name: hosts }) : news ? '' : tn(g.memberCount, 'cm.person', 'cm.persons')].filter(Boolean).join(' · ');
  const menu = (): MenuItem[] => [
    ...(g.joined ? [{ label: t('cm.openGroup'), icon: '→', onSelect: open }, { label: t('cm.groupInfo'), icon: '⚙', onSelect: () => openChatInfo(id) }] : []),
    ...(manage && !news ? [{ label: t('cm.groupAccess'), icon: '👥', onSelect: () => openGroupForm(ws.id, g) }] : []),
    ...(g.requested ? [{ label: t('cm.askCancel'), icon: '⤺', onSelect: () => work(client.cancelCommunityRequest(ws.id, id)) }] : []),
  ];
  const face = g.avatarUrl ? <img className="co-logo" src={g.avatarUrl.startsWith('/api/') ? apiUrl(g.avatarUrl) : g.avatarUrl} alt="" loading="lazy" style={ico} />
    : news ? <span className="co-logo" style={{ ...ico, ...communityTint(ws.id, com.color) }}><Icon name="megaphone" size={21} /></span>
      : closed ? <span className="co-logo cm-locked" style={ico}><Icon name="lock" size={20} /></span> : <OwnFace id={id} size={42} />;
  const body = <>
    {face}
    <span className="grow">
      <span className="cm-group-name"><b className="ellipsis">{name}</b>
        {g.joined && closed && <span className="cm-tag" title={t(`cm.access.${g.access}Hint` as 'cm.access.privateHint')}>{t(`cm.access.${g.access}` as 'cm.access.private')}</span>}
        {!g.joined && g.access === 'hidden' && <span className="cm-tag" title={t('cm.access.hiddenHint')}>{t('cm.access.hidden')}</span>}
        {g.anon && <span className="cm-mask" role="img" aria-label={t('cm.canAnon')} title={t('cm.canAnon')}>🎭</span>}</span>
      <span className="cm-group-about ellipsis">{about}</span>
    </span>
    {row && <Count n={row.sum.unread} at={row.sum.unreadMentions ?? 0} muted={!isPending(row)} />}
  </>;
  const items = menu();
  return (
    <li className="cm-group" {...(items.length ? menuProps(menu) : {})}>
      {g.joined ? <button type="button" className="cm-group-open" onClick={open}>{body}</button> : <div className="cm-group-open">{body}</div>}
      {!g.joined && (g.requested ? <button type="button" className="btn small ghost cm-asked" disabled={busy} aria-haspopup="menu" aria-label={`${t('cm.askSent')}: ${name}`} onClick={(e) => under(e.currentTarget, menu())}><Icon name="check" size={15} />{t('cm.askSent')}</button>
        : closed || g.mustAsk ? <button type="button" className="btn small" disabled={busy} onClick={ask} aria-label={`${t('cm.ask')}: ${name}`}>{t('cm.ask')}</button>
          : <button type="button" className="btn small accent" disabled={busy} onClick={join} aria-label={`${t('cm.joinGroup')}: ${name}`}>{t('cm.joinGroup')}</button>)}
      {items.length > 0 && !g.requested && <button type="button" className="icon-btn cm-more" aria-label={`${t('common.more')}: ${name}`} title={t('common.more')} aria-haspopup="menu" onClick={(e) => under(e.currentTarget, menu())}><Icon name="more" size={18} /></button>}
    </li>
  );
}

/** Con la página abierta, avisa cuando me aceptan en un grupo que pedí. */
export function useAccepted(com: CommunityDTO | undefined) {
  const waiting = useRef(new Set<string>());
  useEffect(() => {
    if (!com) return;
    for (const g of com.groups) if (g.joined && waiting.current.has(g.conversationId)) toast(t('cm.accepted', { name: g.name }), { label: t('cm.openGroup'), run: () => navigate(`/c/${g.conversationId}`) }, 8000);
    waiting.current = new Set(com.groups.filter((g) => g.requested && !g.joined).map((g) => g.conversationId));
  }, [com]);
}

// ---------- Quién pide entrar ----------
const SHOWN = 3;
/** Las solicitudes a los grupos privados que administro. Con `only`, las de un solo grupo. */
export function Requests({ com, only, all = false }: { com: CommunityDTO; only?: string; all?: boolean }) {
  const d = useClient((s) => s.data)!, [busy, setBusy] = useState<string | null>(null), [open, setOpen] = useState(all);
  const list = com.groups.filter((g) => !only || g.conversationId === only).flatMap((g) => (g.requests ?? []).map((r) => ({ g, ...r }))).sort((a, b) => a.at.localeCompare(b.at));
  if (!list.length) return null;
  const answer = (g: CommunityGroupDTO, p: PersonDTO, yes: boolean) => {
    setBusy(g.conversationId + p.id);
    client.answerCommunityRequest(com.id, g.conversationId, p.id, yes)
      .then(() => (yes ? toast(t('cm.letIn', { name: firstName(p.name), group: g.name }))
        : toast(t('cm.notIn', { name: firstName(p.name), group: g.name }), { label: t('common.undo'), run: () => void client.answerCommunityRequest(com.id, g.conversationId, p.id, null).catch(fail) }, 6000)))
      .catch(fail).finally(() => setBusy(null));
  };
  return (
    <section className="cm-asks" aria-label={t('cm.asks')}>
      {!only && <h2>{tn(list.length, 'cm.wantOne', 'cm.wantMany')}</h2>}
      <ul>{list.slice(0, open ? undefined : SHOWN).map(({ g, userId }) => {
        const p = personById(d, userId);
        if (!p) return null;
        const wait = busy === g.conversationId + userId;
        return (
          <li key={g.conversationId + userId}>
            <button type="button" className="cm-asks-who" onClick={() => openPerson(p)}><Avatar person={p} org={orgById(d, p.orgId)} size={38} />
              <span className="grow"><b className="ellipsis">{p.name}</b><span className="ellipsis">{only ? [p.title, orgById(d, p.orgId)?.name].filter(Boolean).join(' · ') : <><Icon name="lock" size={12} /> {g.name}{orgById(d, p.orgId) ? ` · ${orgById(d, p.orgId)!.name}` : ''}</>}</span></span></button>
            <span className="cm-asks-go"><button type="button" className="btn small ghost" disabled={wait} onClick={() => answer(g, p, false)}>{t('cm.notNow')}</button><button type="button" className="btn small accent" disabled={wait} onClick={() => answer(g, p, true)}>{t('cm.accept')}</button></span>
          </li>
        );
      })}</ul>
      {!open && list.length > SHOWN && <button type="button" className="link-btn" onClick={() => setOpen(true)}>{t('cm.seeMore', { n: list.length - SHOWN })}</button>}
    </section>
  );
}
function RequestsDialog({ id, conversationId, onClose }: { id: string; conversationId: string; onClose: () => void }) {
  const com = useClient((s) => s.communities[id]), left = com?.groups.find((g) => g.conversationId === conversationId)?.requests?.length ?? 0;
  useEffect(() => { client.loadCommunity(id).catch(fail); }, [id]);
  useGone(!useClient((s) => s.data)?.workspaces.some((w) => w.id === id), onClose);
  return (
    <Modal title={t('cm.asks')} onClose={onClose} className="cm-modal">
      {!com ? <Waiting /> : left ? <Requests com={com} only={conversationId} all /> : <div className="cm-empty is-small"><span aria-hidden>✅</span><b>{t('cm.asksNone')}</b></div>}
    </Modal>
  );
}
export const openRequests = (id: string, conversationId: string) => openCard((close) => <RequestsDialog id={id} conversationId={conversationId} onClose={close} />);

// ---------- Crear un grupo o cambiar quién entra ----------
type Who = 'everyone' | 'open' | 'private';
export function GroupForm({ id, g, onClose }: { id: string; g?: CommunityGroupDTO; onClose: () => void }) {
  const d = useClient((s) => s.data)!, ws = d.workspaces.find((w) => w.id === id), was = g?.access;
  const [name, setName] = useState(''), [about, setAbout] = useState(g?.description ?? '');
  const [who, setWho] = useState<Who>(was === 'hidden' ? 'private' : was && was !== 'announcements' ? was : 'open'), [hidden, setHidden] = useState(was === 'hidden');
  const [anon, setAnon] = useState(!!g?.anon), [picked, setPicked] = useState<string[]>([]), [busy, setBusy] = useState(false);
  useGone(!ws, onClose);
  if (!ws) return null;
  const manage = runsCommunity(ws), people = ws.memberIds.filter((x) => x !== d.me.id).map((x) => personById(d, x)).filter((p): p is PersonDTO => !!p && p.kind === 'human');
  const access: Exclude<CommunityAccess, 'announcements'> = who === 'private' && hidden ? 'hidden' : who;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const patch = g && onlyChanged({ description: about.trim(), access, anon }, { description: g.description, access: was, anon: !!g.anon });
    if (patch && !Object.keys(patch).length) return onClose();
    setBusy(true);
    const work = patch ? client.updateCommunityGroup(id, g!.conversationId, patch).then(() => { toast(t('cm.saved')); onClose(); })
      : client.createCommunityGroup(id, { name: name.trim(), description: about.trim(), access, anon, memberIds: who === 'everyone' ? [] : picked }).then((r) => { onClose(); navigate(`/c/${r.conversationId}`); });
    work.catch((err) => { fail(err); setBusy(false); });
  };
  const options: { key: Who; icon: 'people' | 'globe' | 'lock'; label: string; hint: string }[] = [
    ...(manage || who === 'everyone' ? [{ key: 'everyone' as const, icon: 'people' as const, label: t('cm.access.everyone'), hint: t('cm.access.everyoneHint') }] : []),
    { key: 'open', icon: 'globe', label: t('cm.access.open'), hint: t('cm.access.openHint') },
    { key: 'private', icon: 'lock', label: t('cm.access.private'), hint: t('cm.access.privateHint') },
  ];
  return (
    <Modal title={g ? g.name : t('cm.newGroup')} onClose={onClose} className="cm-modal">
      <form className="cm-form" onSubmit={submit}>
        {!g && <label className="field"><span>{t('cm.groupName')}</span><input className="input" autoFocus required minLength={2} maxLength={120} value={name} placeholder={t('cm.groupNameHint')} onChange={(e) => setName(e.target.value)} /></label>}
        <label className="field"><span>{t('cm.groupAbout')}</span><input className="input" maxLength={200} value={about} onChange={(e) => setAbout(e.target.value)} /></label>
        <div className="field"><span>{t('cm.groupWho')}</span><Radios label={t('cm.groupWho')} value={who} options={options} onChange={setWho} /></div>
        {was && !openAccess(was) && openAccess(access) && <div className="cm-note" role="status"><Icon name="info" size={15} /><span>{t('cm.opening')}</span></div>}
        <div className="info-box">
          {who === 'private' && <Toggle label={t('cm.listed')} hint={t(hidden ? 'cm.access.hiddenHint' : 'cm.listedHint')} on={!hidden} set={(on) => setHidden(!on)} />}
          <Toggle label={t('cm.letAnon')} hint={t('cm.letAnonHint', { n: ANON_MIN_MEMBERS })} on={anon} set={setAnon} />
        </div>
        {!g && who !== 'everyone' && people.length > 0 && <div className="field"><span>{t('cm.groupPeople')}</span><PeoplePick d={d} people={people} picked={picked} onChange={setPicked} /></div>}
        <button className="btn accent cm-go" disabled={busy || (!g && name.trim().length < 2)}>{busy ? t('common.wait') : t(g ? 'cm.save' : 'cm.createGroup')}</button>
      </form>
    </Modal>
  );
}
export const openGroupForm = (id: string, g?: CommunityGroupDTO) => openDialog((close) => <GroupForm id={id} g={g} onClose={close} />);
/** Lo mismo desde el chat del grupo, donde la comunidad puede no estar cargada. */
export async function openGroupAccess(id: string, conversationId: string) {
  await client.loadCommunity(id).catch(fail);
  const g = client.getState().communities[id]?.groups.find((x) => x.conversationId === conversationId);
  if (g) openGroupForm(id, g);
}

/** Escoger varias personas de una lista que puede ser larga. */
export function PeoplePick({ d, people, picked, onChange }: { d: BootstrapDTO; people: PersonDTO[]; picked: string[]; onChange: (ids: string[]) => void }) {
  const [q, setQ] = useState('');
  const list = filterPeople(people, q, (id) => orgById(d, id)?.name), chosen = new Set(picked);
  return (
    <div className="info-box cm-pick">
      {people.length > 6 && <input className="input info-find" type="search" value={q} placeholder={t('cm.find')} aria-label={t('cm.find')} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }} />}
      <div className="cm-pick-list">
        {list.slice(0, 80).map((p) => {
          const on = chosen.has(p.id);
          return (
            <button key={p.id} type="button" role="checkbox" aria-checked={on} className="info-line" onClick={() => onChange(on ? picked.filter((x) => x !== p.id) : [...picked, p.id])}>
              <Avatar person={p} org={orgById(d, p.orgId)} size={32} />
              <span className="grow"><span className="info-label ellipsis">{p.name}</span><span className="info-value ellipsis">{[p.title, orgById(d, p.orgId)?.name].filter(Boolean).join(' · ')}</span></span>
              <span className={`poll-mark is-many ${on ? 'is-on' : ''}`} aria-hidden>{on && <Icon name="check" size={13} />}</span>
            </button>
          );
        })}
        {!list.length && <div className="info-none">{t('cm.nobody')}</div>}
      </div>
    </div>
  );
}
