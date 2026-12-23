import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { openAccess, type BootstrapDTO, type CommunityCardDTO, type CommunityDTO, type CommunityGroupDTO, type PersonDTO, type WorkspaceDTO } from '@tiecoms/contracts';
import { ApiRequestError } from '@tiecoms/client-core';
import { filterPeople, runsCommunity } from '../add-invite.ts';
import { client, useClient } from '../app-client.ts';
import { askYes, onYes } from '../asking.tsx';
import { arrows, keepFocus } from '../arrows.ts';
import { CommunityFace, CompanyLogo, communityColor, inkOf } from '../companies-ui.tsx';
import { shortCompany, type Company } from '../companies.ts';
import { t, tn } from '../i18n.ts';
import { Icon } from '../icons.tsx';
import { isPending } from '../inbox.ts';
import { BoardPage, BoardsTab, StoreItemPage, StoreTab, openCompany, openNewBoard, openNewItem } from '../later.tsx';
import { menuProps, toast, type MenuItem } from '../menu.tsx';
import { navigate, onRoute, queryParam, type CommunityTab } from '../router.ts';
import { Avatar, orgById, personById } from '../ui.tsx';
import { itemIcon, money } from '../store.ts';
import { Banner, Gallery, Sites } from '../showcase-ui.tsx';
import { useInbox } from '../use-inbox.ts';
import { AnonSpace, openRoomForm, roomIcon } from './Anon.tsx';
import { communitiesOf, communityPath } from './CommunityBits.tsx';
import { openAddPeople, openInvite, openNewCommunity, openSettings } from './CommunityForms.tsx';
import { GroupLine, Requests, canCreate, openGroupForm, useAccepted } from './CommunityGroups.tsx';
import { Benefits, Firms, openShowForm } from './CommunityShow.tsx';
import { Waiting, fail, under } from './CommunityUi.tsx';
import { Count } from './InboxList.tsx';
import { openPerson } from './Info.tsx';
import { FeeStrip, useStore } from './StoreBits.tsx';
import '../saved.css';
import '../community.css';
export { openInvite, openNewCommunity } from './CommunityForms.tsx';
export { openGroupAccess, openRequests } from './CommunityGroups.tsx';
export { openHow } from './Anon.tsx';

/** Comunidades (CH125): avisos para todos, grupos públicos y privados, grupos anónimos, tableros y tienda. */
export function CommunityScreen({ id, tab, item, post }: { id: string | null; tab: CommunityTab; item: string | null; post: string | null }) {
  return id ? <CommunityPage key={id} id={id} tab={tab} item={item} post={post} /> : <Directory />;
}

// ---------- Todas ----------
function Directory() {
  const d = useClient((s) => s.data)!, mine = communitiesOf(d), { rows } = useInbox();
  const [others, setOthers] = useState<CommunityCardDTO[]>([]);
  useEffect(() => { client.discoverCommunities().then(setOthers).catch(() => {}); }, [mine.length]);
  const join = (c: CommunityCardDTO) => client.joinCommunity(c.id).then(() => { toast(t('cm.joined', { name: c.name })); navigate(communityPath(c.id)); }).catch(fail);
  return (
    <div className="page"><div className="page-narrow cm">
      <header className="cm-dir-head">
        <h1 className="grow">{t('cm.section')}</h1>
        <button type="button" className="btn accent" onClick={openNewCommunity}><Icon name="plus" size={17} />{t('cm.new')}</button>
        <p className="muted">{t('cm.intro')}</p>
      </header>
      {!mine.length && !others.length && <div className="cm-empty"><span aria-hidden>👋</span><b>{t('cm.empty')}</b><p>{t('cm.emptyHow')}</p></div>}
      {mine.length > 0 && <ul className="cm-cards">{mine.map((w) => {
        const unread = rows.filter((r) => !r.wa && r.c.workspaceId === w.id && isPending(r)), orgs = companiesHere(d, w.memberIds);
        return (
          <li key={w.id}><button type="button" className="cm-card" onClick={() => navigate(communityPath(w.id))} {...menuProps(() => pageMenu(w))}>
            <CommunityFace id={w.id} name={w.name} info={w.community!} size={52} />
            <span className="grow"><b className="cm-card-name">{w.name}</b>{w.community!.description && <span className="cm-card-about">{w.community!.description}</span>}
              <span className="cm-meta">{[tn(w.memberIds.length, 'cm.person', 'cm.persons'), orgs.length > 1 ? tn(orgs.length, 'cm.company', 'cm.companies') : ''].filter(Boolean).join(' · ')}</span></span>
            <Count chats n={unread.length + (w.community!.anon?.unread ? 1 : 0)} at={unread.reduce((n, r) => n + (r.sum.unreadMentions ?? 0), 0)} />
          </button></li>
        );
      })}</ul>}
      {others.length > 0 && <section className="cm-sec">
        <h2>{t('cm.discover')}<span>{t('cm.discoverHint')}</span></h2>
        <ul className="cm-cards">{others.map((c) => (
          <li key={c.id}><div className="cm-card">
            <CommunityFace id={c.id} name={c.name} info={c} size={52} />
            <span className="grow"><b className="cm-card-name">{c.name}</b>{c.description && <span className="cm-card-about">{c.description}</span>}
              <span className="cm-meta">{tn(c.memberCount, 'cm.person', 'cm.persons')} · {tn(c.groupCount, 'cm.group', 'cm.groups')}</span></span>
            <button type="button" className="btn small" onClick={() => join(c)}>{t('cm.join')}</button>
          </div></li>
        ))}</ul>
      </section>}
    </div></div>
  );
}

/** Las empresas de quienes están, la mía primero y luego de más a menos gente. */
function companiesHere(d: BootstrapDTO, memberIds: readonly string[]): Company[] {
  const n = new Map<string, number>();
  for (const id of memberIds) { const org = personById(d, id)?.orgId; if (org) n.set(org, (n.get(org) ?? 0) + 1); }
  const mine = d.me.primaryOrgId;
  return [...n].map(([id, people]) => { const org = orgById(d, id); return { key: id, name: org?.name ?? '', org: org ?? null, pending: false, people }; }).filter((x) => x.org)
    .sort((a, b) => Number(b.key === mine) - Number(a.key === mine) || b.people - a.people || a.name.localeCompare(b.name));
}

// ---------- Una comunidad ----------
function CommunityPage({ id, tab, item, post }: { id: string; tab: CommunityTab; item: string | null; post: string | null }) {
  const d = useClient((s) => s.data)!, ws = d.workspaces.find((w) => w.id === id && w.community);
  const com = useClient((s) => s.communities[id]), bar = useRef<HTMLDivElement>(null);
  const [gone, setGone] = useState(false), had = useRef(false);
  // La tenía a la vista y dejó de ser mía: la cerraron o me sacaron. No hay nada que esperar.
  if (ws) had.current = true;
  useEffect(() => { client.loadCommunity(id).then(() => setGone(false), (e) => { if (e instanceof ApiRequestError && (e.status === 404 || e.status === 400 || e.status === 403)) setGone(true); else fail(e); }); }, [id]);
  useAccepted(com);
  // «Nuevo grupo en la comunidad» desde el Árbol llega con ?nuevo=grupo.
  const ready = !!ws;
  useEffect(() => {
    if (!ready) return;
    const visit = () => { if (queryParam('nuevo') === 'grupo') { navigate(communityPath(id), true); openGroupForm(id); } };
    visit();
    return onRoute(communityPath(id), visit);
  }, [id, ready]);
  // En el celular las pestañas se corren: la que está abierta siempre queda a la vista.
  const moved = useRef(false);
  useEffect(() => { const el = bar.current, on = el?.querySelector<HTMLElement>('[aria-selected="true"]'); if (el && on) { el.scrollTo({ left: on.offsetLeft - (el.clientWidth - on.offsetWidth) / 2, behavior: moved.current ? 'smooth' : 'instant' }); moved.current = true; } }, [tab, ready]);
  if (!ws) return (
    <div className="page"><div className="page-narrow cm">
      {gone || had.current ? <div className="cm-empty" role="alert"><span aria-hidden>🔎</span><b>{t('cm.notFound')}</b><button type="button" className="btn" onClick={() => navigate('/comunidad')}>{t('cm.all')}</button></div> : <Waiting />}
    </div></div>
  );
  if (tab === 'anon' && post) return <div className="page cm-page"><div className="page-narrow cm"><AnonSpace key={post} ws={ws} room={item} post={post} /></div></div>;
  if (tab === 'board' && item) return <BoardPage key={item} ws={ws} id={item} />;
  if (tab === 'store' && item) return <div className="page cm-page"><div className="page-narrow cm"><StoreItemPage key={item} ws={ws} id={item} /></div></div>;
  const info = ws.community!, manage = runsCommunity(ws), orgs = companiesHere(d, ws.memberIds), add = addMenu(ws);
  const news = (n: number | undefined, one: Parameters<typeof tn>[1], many: Parameters<typeof tn>[2]) => !!n && <span className="count" role="img" aria-label={tn(n, one, many)}>{n > 99 ? '99+' : n}</span>;
  // Empresas y personas son las dos caras del directorio.
  const on: CommunityTab = tab === 'firms' ? 'people' : tab, show = com?.show, cover = show?.cover;
  const tabs = ([
    { key: 'groups', label: t('cm.tabHome'), to: communityPath(id), show: true },
    { key: 'anon', label: t('cm.tabAnon'), to: communityPath(id, 'anonimo'), show: !!info.anon, mark: tab !== 'anon' && news(info.anon?.unread, 'anon.newOne', 'anon.newMany') },
    { key: 'board', label: t('cm.tabBoards'), to: communityPath(id, 'tablero'), show: !!info.boards?.length, mark: tab !== 'board' && news(info.boards?.reduce((n, b) => n + b.fresh, 0), 'bd.newOne', 'bd.newMany') },
    { key: 'store', label: t('cm.tabStore'), to: communityPath(id, 'tienda'), show: !!(info.store && (info.store.items || info.store.mine || info.store.all)), mark: news((info.store?.due ?? 0) + (info.store?.waiting ?? 0), 'st.pendingOne', 'st.pendingMany') },
    { key: 'people', label: t(orgs.length > 1 ? 'sw.directory' : 'cm.people'), to: communityPath(id, orgs.length > 1 ? 'empresas' : 'personas'), show: true, mark: <i>{ws.memberIds.length}</i> },
  ] as { key: CommunityTab; label: string; to: string; show: boolean; mark?: ReactNode }[]).filter((x) => x.show || x.key === on);
  return (
    <div className="page cm-page"><div className="page-narrow cm">
      <button type="button" className="cm-back" onClick={() => navigate('/comunidad')}><Icon name="back" size={17} />{t('cm.all')}</button>
      {cover && <Banner photo={cover} mark="" color={communityColor(id, info.color)}>{manage && <button type="button" onClick={() => openShowForm(id)}><Icon name="edit" size={15} />{t('sw.changeCover')}</button>}</Banner>}
      <header className={`cm-hero ${cover ? 'has-cover' : ''}`}>
        <CommunityFace id={id} name={ws.name} info={info} size={64} />
        <div className="grow">
          <h1>{ws.name}</h1>
          {info.description && <p>{info.description}</p>}
          <Sites website={show?.website} links={show?.links} name={ws.name} />
          <div className="cm-meta">
            <span>{tn(ws.memberIds.length, 'cm.person', 'cm.persons')}</span>
            {orgs.length > 1 && <button type="button" className="cm-orgs co-go" aria-haspopup="menu" title={orgs.map((x) => x.name).join(', ')} onClick={(e) => under(e.currentTarget, orgs.map((x) => ({ label: x.name, icon: '🏢', onSelect: () => openCompany(x.key) })), 300)}>{orgs.slice(0, 5).map((x) => <CompanyLogo key={x.key} co={x} size={18} />)}{tn(orgs.length, 'cm.company', 'cm.companies')}</button>}
          </div>
        </div>
        <div className="cm-hero-go">
          {manage && <button type="button" className="btn accent" onClick={() => openInvite(ws)}><Icon name="person" size={16} />{t('cm.invite')}</button>}
          {add.length > 0 && <button type="button" className="btn" aria-haspopup={add.length > 1 ? 'menu' : undefined} onClick={(e) => { if (add.length > 1) under(e.currentTarget, add, 300); else add[0]!.onSelect!(); }}><Icon name="plus" size={16} />{t(add.length > 1 ? 'cm.add' : 'cm.createGroup')}</button>}
          <button type="button" className="icon-btn cm-hero-more" aria-label={t('cm.options')} title={t('cm.options')} aria-haspopup="menu" onClick={(e) => under(e.currentTarget, pageMenu(ws))}><Icon name="more" size={20} /></button>
        </div>
      </header>
      {/* Las flechas no abren: con un solo tablero, pasar por «Tableros» sacaría de esta página. */}
      <div className="cm-tabs" role="tablist" aria-label={ws.name} onKeyDown={(e) => arrows(e, false)} ref={bar}>
        {tabs.map((x) => <button key={x.key} type="button" role="tab" aria-selected={x.key === on} tabIndex={x.key === on ? 0 : -1} className={x.key === on ? 'on' : ''} onClick={(e) => keepFocus(e.currentTarget, () => navigate(x.to, true))}>{x.label}{x.mark}</button>)}
      </div>
      <div role="tabpanel" aria-label={tabs.find((x) => x.key === on)?.label}>
        {tab === 'anon' ? <AnonSpace ws={ws} room={item} post={null} onInvite={manage ? () => openInvite(ws) : undefined} /> : tab === 'board' ? <BoardsTab ws={ws} /> : tab === 'store' ? <StoreTab ws={ws} />
          : !com ? <Waiting /> : on === 'people' ? <WhoIsIn d={d} ws={ws} com={com} firms={orgs.length > 1 ? orgs.length : 0} side={tab === 'firms' ? 'firms' : 'people'} /> : <Home d={d} ws={ws} com={com} />}
      </div>
    </div></div>
  );
}

/** Lo que cada quien puede sumarle a la comunidad. */
function addMenu(ws: WorkspaceDTO): MenuItem[] {
  return [
    ...(canCreate(ws) ? [{ label: t('cm.add.group'), icon: '#', hint: t('cm.add.groupHint'), onSelect: () => openGroupForm(ws.id) }] : []),
    ...(runsCommunity(ws) ? [
      { label: t('cm.add.room'), icon: '🎭', hint: t('cm.add.roomHint'), onSelect: () => openRoomForm(ws.id) },
      { label: t('cm.add.board'), icon: '📌', hint: t('cm.add.boardHint'), onSelect: () => openNewBoard(ws.id) },
      { label: t('cm.add.item'), icon: '🛍', hint: t('cm.add.itemHint'), onSelect: () => openNewItem(ws.id) },
    ] : []),
  ];
}
/** Hay compras de por medio (el servidor responde `canForce`): se dice qué se pierde y se pregunta otra vez. false: mejor no. */
const orAsk = async (run: (force: boolean) => Promise<void>, ask: string, yes: string): Promise<boolean> => {
  try { await run(false); } catch (e) {
    if (!(e instanceof ApiRequestError) || !(e.details as { canForce?: boolean } | undefined)?.canForce) throw e;
    if (!(await askYes(ask, yes))) return false;
    await run(true);
  }
  return true;
};
function pageMenu(ws: WorkspaceDTO): MenuItem[] {
  const manage = runsCommunity(ws), me = client.getState().data!.me.id;
  const leave = () => {
    onYes(t('cm.leaveConfirm', { name: ws.name }), t('cm.leave'), () => orAsk((force) => client.removeCommunityMember(ws.id, me, force), t('cm.leaveBuys', { name: ws.name }), t('cm.leave'))
      .then((ok) => { if (ok) { toast(t('cm.left', { name: ws.name })); navigate('/comunidad', true); } }).catch(fail));
  };
  const archive = () => onYes(t('cm.archiveConfirm', { name: ws.name }), t('cm.archive'), () => orAsk((force) => client.archiveCommunity(ws.id, force), t('cm.archiveBuys', { name: ws.name }), t('cm.archive')).then((ok) => { if (ok) navigate('/comunidad', true); }).catch(fail));
  return [
    ...(manage ? [{ label: t('cm.settings'), icon: '⚙', onSelect: () => openSettings(ws) }, { label: t('sw.community'), icon: '🖼', onSelect: () => openShowForm(ws.id) }, { label: t('cm.invite'), icon: '🔗', onSelect: () => openInvite(ws) }] : []),
    { divider: true }, ...addMenu(ws).map(({ hint: _, ...x }) => x),
    { divider: true },
    { label: t('cm.leave'), icon: '⎋', danger: true, onSelect: leave },
    ...(ws.myRole === 'lead' ? [{ label: t('cm.archive'), icon: '🗄', danger: true, onSelect: archive }] : []),
  ];
}

// ---------- Inicio ----------
/** Todo lo de la comunidad de una mirada: lo que me toca, mis grupos, los que puedo abrir y lo demás que tiene. */
function Home({ d, ws, com }: { d: BootstrapDTO; ws: WorkspaceDTO; com: CommunityDTO }) {
  const { rows } = useInbox(), by = useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows]), info = ws.community!, manage = com.canManage, id = ws.id;
  const line = (g: CommunityGroupDTO) => <GroupLine key={g.conversationId} d={d} ws={ws} com={com} g={g} row={by.get(g.conversationId)} />;
  const news = com.groups.filter((g) => g.access === 'announcements'), rest = com.groups.filter((g) => g.access !== 'announcements');
  const mine = rest.filter((g) => g.joined), open = rest.filter((g) => !g.joined && openAccess(g.access)), closed = rest.filter((g) => !g.joined && !openAccess(g.access));
  const rooms = info.anon?.rooms ?? [], boards = info.boards ?? [], sells = !!info.store?.items;
  const show = com.show, more: { icon: string; label: string; hint: string; go: () => void }[] = manage ? [
    ...(show?.cover || show?.offers.length || show?.website ? [] : [{ icon: '🖼', label: t('sw.community'), hint: t('sw.communityHow'), go: () => openShowForm(id) }]),
    ...(rooms.length ? [] : [{ icon: '🎭', label: t('cm.add.room'), hint: t('cm.add.roomHint'), go: () => openRoomForm(id) }]),
    ...(boards.length ? [] : [{ icon: '📌', label: t('cm.add.board'), hint: t('cm.add.boardHint'), go: () => openNewBoard(id) }]),
    ...(sells ? [] : [{ icon: '🛍', label: t('cm.add.item'), hint: t('cm.add.itemHint'), go: () => openNewItem(id) }]),
  ] : [];
  return (
    <div className="cm-groups">
      {!!info.store?.due && <Fee ws={ws} />}
      <Requests com={com} />
      <Benefits ws={ws} com={com} />
      {news.length > 0 && <ul className="cm-box">{news.map(line)}</ul>}
      {mine.length > 0 && <Block title={t('cm.yours')}><ul className="cm-box">{mine.map(line)}</ul></Block>}
      {open.length > 0 && <Block title={t('cm.openOnes')} hint={t('cm.openOnesHint')}><ul className="cm-box">{open.map(line)}</ul></Block>}
      {closed.length > 0 && <Block title={t('cm.closedOnes')} hint={t('cm.closedOnesHint')}><ul className="cm-box">{closed.map(line)}</ul></Block>}
      {!rest.length && <div className="cm-empty is-small"><span aria-hidden>#</span><b>{t('cm.noGroups')}</b>{canCreate(ws) && <><p>{t('cm.noGroupsHow')}</p><button type="button" className="btn" onClick={() => openGroupForm(id)}><Icon name="plus" size={15} />{t('cm.createGroup')}</button></>}</div>}
      {rooms.length > 0 && <Block title={t('cm.tabAnon')} hint={t('cm.anonHint')}><div className="cm-tiles">{rooms.map((r) => <Tile key={r.id} icon={roomIcon(r)} name={r.name} about={r.description || t('cm.anonAbout')} n={r.unread} said={tn(r.unread, 'anon.newOne', 'anon.newMany')} round onClick={() => navigate(communityPath(id, 'anonimo', r.id))} />)}</div></Block>}
      {boards.length > 0 && <Block title={t('cm.tabBoards')}><div className="cm-tiles">{boards.map((b) => <Tile key={b.id} icon={b.icon || '📌'} name={b.name} about={tn(b.open, 'bd.openOne', 'bd.openMany')} n={b.fresh} said={tn(b.fresh, 'bd.newOne', 'bd.newMany')} onClick={() => navigate(communityPath(id, 'tablero', b.id))} />)}</div></Block>}
      {sells && <Shelf ws={ws} />}
      {!!show?.gallery.length && <Block title={t('sw.photos')}><Gallery photos={show.gallery} /></Block>}
      {more.length > 0 && <Block title={t('cm.addMore')}><div className="cm-tiles">{more.map((x) => <button key={x.label} type="button" className="cm-tile is-new" onClick={x.go}><span className="cm-tile-ico" aria-hidden>{x.icon}</span><span className="grow"><b>{x.label}</b><span>{x.hint}</span></span><Icon name="plus" size={18} /></button>)}</div></Block>}
    </div>
  );
}
const Block = ({ title, hint, go, children }: { title: string; hint?: string; go?: { label: string; run: () => void }; children: ReactNode }) => (
  <section className="cm-sec"><h2>{title}{hint && <span>{hint}</span>}{go && <><span className="grow" /><button type="button" className="link-btn" onClick={go.run}>{go.label}</button></>}</h2>{children}</section>
);
function Tile({ icon, name, about, n = 0, said, round = false, onClick }: { icon: string; name: string; about: string; n?: number; said?: string; round?: boolean; onClick: () => void }) {
  return (
    <button type="button" className="cm-tile" onClick={onClick}>
      <span className={`cm-tile-ico ${round ? 'is-round' : ''}`} aria-hidden>{icon}</span>
      <span className="grow"><b className="ellipsis">{name}</b><span className="ellipsis">{about}</span></span>
      {n > 0 && <span className="count" role="img" aria-label={said}>{n > 99 ? '99+' : n}</span>}
    </button>
  );
}
function Fee({ ws }: { ws: WorkspaceDTO }) {
  const store = useStore(ws.id), go = () => navigate(communityPath(ws.id, 'tienda', store?.standing?.itemId ?? undefined));
  return <FeeStrip store={store} onPay={go} onSee={go} />;
}
/** Lo primero que hay a la venta. */
function Shelf({ ws }: { ws: WorkspaceDTO }) {
  const store = useStore(ws.id), all = store?.items.filter((x) => x.state !== 'closed' && x.state !== 'paused' && !(x.kind === 'fee' && x.mine)) ?? [], go = () => navigate(communityPath(ws.id, 'tienda'));
  return (
    <Block title={t('cm.tabStore')} go={{ label: t('cm.seeAll'), run: go }}>
      {all.length ? <div className="cm-tiles">{all.slice(0, 4).map((x) => <Tile key={x.id} icon={itemIcon(x)} name={x.name} about={x.myPrice ? money(x.myPrice, x.currency) : t('st.free')} onClick={() => navigate(communityPath(ws.id, 'tienda', x.id))} />)}</div>
        : <div className="cm-tiles"><Tile icon="🛍" name={t('cm.tabStore')} about={store ? t('st.allDone') : t('common.loading')} onClick={go} /></div>}
    </Block>
  );
}

// ---------- El directorio ----------
/** Las empresas con lo que ofrecen, y las personas. Con una sola empresa van directo las personas. */
function WhoIsIn({ firms, side, ...rest }: { d: BootstrapDTO; ws: WorkspaceDTO; com: CommunityDTO; firms: number; side: 'firms' | 'people' }) {
  const { ws } = rest, tab = (key: 'firms' | 'people', label: string, n: number) => <button type="button" aria-pressed={side === key} className={side === key ? 'on' : ''} onClick={() => navigate(communityPath(ws.id, key === 'firms' ? 'empresas' : 'personas'), true)}>{label} <i>{n}</i></button>;
  return (
    <div className="cm-directory">
      {firms > 0 && <div className="seg" role="group" aria-label={t('sw.directory')}>{tab('firms', t('sw.firms'), firms)}{tab('people', t('sw.people'), ws.memberIds.length)}</div>}
      {firms > 0 && side === 'firms' ? <Firms ws={ws} /> : <People {...rest} />}
    </div>
  );
}
function People({ d, ws, com }: { d: BootstrapDTO; ws: WorkspaceDTO; com: CommunityDTO }) {
  const [q, setQ] = useState(''), [shown, setShown] = useState(60);
  const admins = useMemo(() => new Set(com.adminIds), [com.adminIds]);
  const all = useMemo(() => com.memberIds.map((id) => personById(d, id)).filter((p): p is PersonDTO => !!p)
    .sort((a, b) => Number(b.id === d.me.id) - Number(a.id === d.me.id) || Number(admins.has(b.id)) - Number(admins.has(a.id)) || a.name.localeCompare(b.name)), [d, com.memberIds, admins]);
  const list = filterPeople(all, q, (id) => orgById(d, id)?.name);
  const menu = (p: PersonDTO): MenuItem[] => {
    const isAdmin = admins.has(p.id), org = orgById(d, p.orgId);
    return [
      { label: t('person.view'), icon: '👤', onSelect: () => openPerson(p) },
      ...(org ? [{ label: t('co.view', { name: shortCompany(org.name) }), icon: '🏢', onSelect: () => openCompany(`org:${org.id}`) }] : []),
      ...(com.canManage && p.id !== d.me.id ? [
        { divider: true },
        ...(p.kind === 'human' ? [{ label: t(isAdmin ? 'cm.dropAdmin' : 'cm.makeAdmin'), icon: '👑', onSelect: () => void client.setCommunityAdmin(ws.id, p.id, !isAdmin).catch(fail) }] : []),
        { label: t('cm.remove'), icon: '⎋', danger: true, onSelect: () => onYes(t('cm.removeConfirm', { name: p.name }), t('cm.remove'), () => orAsk((force) => client.removeCommunityMember(ws.id, p.id, force), t('cm.removeBuys', { name: p.name }), t('cm.remove')).catch(fail)) },
      ] : []),
    ];
  };
  return (
    <div className="cm-people">
      <div className="cm-people-top">
        <div className="saved-find grow"><Icon name="search" size={17} /><input className="input" type="search" value={q} placeholder={t('cm.find')} aria-label={t('cm.find')} onChange={(e) => { setQ(e.target.value); setShown(60); }} /></div>
        {com.canManage && <button type="button" className="btn" onClick={() => openAddPeople(ws.id)}><Icon name="plus" size={16} />{t('cm.addN')}</button>}
      </div>
      <ul className="cm-box">
        {list.slice(0, shown).map((p) => {
          const org = orgById(d, p.orgId), items = menu(p);
          return (
            <li key={p.id} className="cm-group" {...menuProps(() => menu(p))}>
              <button type="button" className="cm-group-open" onClick={() => openPerson(p)}>
                <Avatar person={p} org={null} size={40} />
                <span className="grow">
                  <span className="cm-group-name"><b className="ellipsis">{p.name}</b>{p.id === d.me.id && <span className="muted">{t('common.you')}</span>}{admins.has(p.id) && <span className="member-admin">{t('cm.admin')}</span>}</span>
                  <span className="cm-group-about ellipsis">{org && <CompanyLogo co={{ key: org.id, name: org.name, org, pending: false, people: 0 }} size={15} />}{org && <b className="co-ink" style={inkOf({ key: org.id, name: org.name, org, pending: false, people: 0 })}>{shortCompany(org.name)}</b>}{p.title && <span className="ellipsis">{org ? '· ' : ''}{p.title}</span>}</span>
                </span>
              </button>
              {items.length > 1 && <button type="button" className="icon-btn cm-more" aria-label={`${t('common.more')}: ${p.name}`} title={t('common.more')} aria-haspopup="menu" onClick={(e) => under(e.currentTarget, menu(p))}><Icon name="more" size={18} /></button>}
            </li>
          );
        })}
      </ul>
      {!list.length && <div className="empty">{t('cm.nobody')}</div>}
      {list.length > shown && <button type="button" className="btn ghost cm-next" onClick={() => setShown(shown + 120)}>{t('anon.loadMore')}</button>}
    </div>
  );
}
