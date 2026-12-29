import { memo, useDeferredValue, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react';
import type { BootstrapDTO, ConversationDTO, IssueDTO } from '@tiecoms/contracts';
import { openDialog } from '../actions.tsx';
import { client } from '../app-client.ts';
import { briefCompany, shortCompany, type Company } from '../companies.ts';
import { CommunityFace, CompanyLogo, CompanyStack, communityHead, communityTint, tintOf } from '../companies-ui.tsx';
import { boxesToShow, communityLines, groupsIn, headcount, homeOf, newsIn, newsOf, orderRows, splitColumns, type CommunityLine, type GroupBox } from '../groups-home.ts';
import { setFolds, setGroupsView, toggleFold, useFolds, useGroupsView, useIssuesOpen } from '../groups-state.ts';
import { t, tn } from '../i18n.ts';
import { Icon } from '../icons.tsx';
import { arrange, isPending, type InboxRow } from '../inbox.ts';
import { InviteDialog, openCompany } from '../later.tsx';
import { menuProps, type MenuItem } from '../menu.tsx';
import { groupCards, type GroupCard } from '../places.ts';
import { markRowsRead } from '../read-actions.ts';
import { navigate, peoplePath, usePath } from '../router.ts';
import { inboxNow, setInboxFilter, useInbox, useInboxFilter, type HomeTab } from '../use-inbox.ts';
import { communityPath, communityTreeMenu } from './CommunityBits.tsx';
import { openCreateGroup } from './Groups.tsx';
import { AllCaughtUp, ChatRow, Count, InboxList, OwedStrip, WaChatRow, useGlide, useListSurface, useRowData, useSteadyPhotos } from './InboxList.tsx';
import '../groups.css';

/**
 * Grupos por empresa (CH125 · docs/GRUPOS.md): lo reciente, o una tarjeta por cada empresa y comunidad. Lo cuadrado es una
 * empresa y lo redondo una comunidad, y siempre se ve a la otra parte: yo veo a Los Andes, y quien está allá ve a la mía.
 * Tocar el nombre de una empresa abre su perfil (Company.tsx).
 */
/** Los grupos que hice sin tener empresa. */
const atMyName = (b: GroupBox) => b.kind === 'own' && !!b.co!.org!.personId;
export const nameOf = (b: GroupBox) => (atMyName(b) ? t('gh.myGroups') : b.co?.name ?? b.ws?.name ?? t('co.shared'));
const tintFor = (b: GroupBox): CSSProperties | undefined => (b.co ? tintOf(b.co) : b.ws ? communityHead(b.ws.id, b.ws.community?.color) : undefined);
/** Las empresas que hay en unos grupos, sin repetir. */
export function companiesAt(rows: readonly InboxRow[], groups: ReadonlyMap<string, GroupCard>, except?: string): Company[] {
  const by = new Map<string, Company>();
  for (const r of rows) for (const x of groups.get(r.id)?.others ?? []) if (x.key !== except) by.set(x.key, x);
  return [...by.values()];
}
/** ¿En todos hay más de una empresa además de la mía? */
export const allShared = (rows: readonly InboxRow[], groups: ReadonlyMap<string, GroupCard>) => rows.every((r) => (groups.get(r.id)?.others.length ?? 0) > 1);

// ---------- Lo que se puede hacer con una empresa ----------
export const canCreate = (b: GroupBox) => b.kind === 'own' || (b.kind === 'company' && !b.guest);
export const canInvite = (b: GroupBox) => b.kind === 'company' && !!b.ws && !b.guest;
/** Con una empresa a la que solo encuentro en grupos de varias todavía no hay relación: el primer grupo la abre. */
export const newGroup = (b: GroupBox) => openCreateGroup(b.kind === 'own' ? { kind: 'org', orgId: b.co!.org!.id } : b.ws ? { kind: 'workspace', workspaceId: b.ws.id } : { kind: 'company', name: b.co!.name });
export const invite = (b: GroupBox) => openDialog((close) => <InviteDialog workspaceId={b.ws!.id} onClose={close} />);

/** Ponerse al día solo con ella. Los chats donde me mencionan son los que más cuesta perder: se pueden dejar. */
export function readItems(b: GroupBox): MenuItem[] {
  const rows = [...b.rows, ...b.also].filter(isPending), rest = rows.filter((r) => !(r.sum.unreadMentions ?? 0));
  const item = (label: string, list: InboxRow[]): MenuItem => ({ label, icon: '✓', hint: String(list.length), onSelect: () => markRowsRead(list) });
  return rows.length ? [...(rest.length && rest.length < rows.length ? [item(t('read.allButMentions'), rest)] : []), item(t('read.all'), rows)] : [];
}
function boxMenu(b: GroupBox): MenuItem[] {
  const read = readItems(b);
  if (b.kind === 'community') return communityTreeMenu(b.ws!, read);
  // Con quién hablo ahí, por dónde y a quién le falta respuesta (Gente.tsx).
  const people: MenuItem = { label: t('pp.open'), icon: '👥', onSelect: () => navigate(peoplePath(b.key)) };
  if (b.kind === 'shared') return [people, { divider: true }, ...read];
  const name = shortCompany(nameOf(b)), solo = atMyName(b), admin = b.kind === 'own' && !solo && ['owner', 'admin'].includes(b.co!.org!.myRole ?? '');
  return [
    ...(solo ? [] : [{ label: t('co.view', { name }), icon: '→', onSelect: () => openCompany(b.key) }]),
    ...(b.kind === 'company' ? [people] : []),
    ...(canCreate(b) ? [{ label: b.kind === 'own' ? t('groups.new') : t('groups.newWith', { name }), icon: '#', onSelect: () => newGroup(b) }] : []),
    ...(canInvite(b) ? [{ label: t('groups.inviteCompany', { name }), icon: '＋', onSelect: () => invite(b) }] : []),
    ...(admin ? [{ label: t('gh.manage'), icon: '⚙', onSelect: () => navigate(`/empresa/${b.co!.org!.id}`) }] : []),
    { divider: true }, ...read,
  ];
}
// ---------- Recientes | Por empresa, y solo lo que falta ----------
const CardsGlyph = () => <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" aria-hidden><rect x="3.5" y="4" width="17" height="6.8" rx="2.2" /><rect x="3.5" y="13.4" width="17" height="6.8" rx="2.2" /><path d="M6.6 7.4h3M6.6 16.8h3" /></svg>;
export function GroupsTools({ compact = false }: { compact?: boolean }) {
  const view = useGroupsView(), filter = useInboxFilter(), { unread } = useInbox(), at = unread.mentions;
  const toggle = (k: HomeTab) => setInboxFilter(filter === k ? 'all' : k);
  return (
    <div className={`gh-tools ${compact ? 'is-compact' : ''}`}>
      <div className="gh-seg" role="group" aria-label={t('gh.view')}>
        {(['list', 'tree'] as const).map((v) => {
          const name = t(v === 'list' ? 'gh.recent' : 'gh.byCompany');
          return <button key={v} type="button" aria-pressed={view === v && filter !== 'mentions'} title={name} aria-label={name} onClick={() => { setGroupsView(v); if (filter === 'mentions') setInboxFilter('all'); }}>{v === 'list' ? <Icon name="clock" size={16} /> : <CardsGlyph />}<span>{name}</span></button>;
        })}
      </div>
      <div className="gh-flags" role="group" aria-label={t('inbox.filters')}>
        <button type="button" className="gh-flag" aria-pressed={filter === 'unread'} onClick={() => toggle('unread')}>{t('inbox.fUnread')}{unread.groups > 0 && <span className="home-tab-n">{unread.groups}</span>}</button>
        <button type="button" className="gh-flag is-mentions" aria-pressed={filter === 'mentions'} title={t('inbox.fMentions')} aria-label={at ? `${t('inbox.fMentions')}, ${at}` : t('inbox.fMentions')} onClick={() => toggle('mentions')}>@{at > 0 && <span className="home-tab-n is-at">{at}</span>}</button>
      </div>
    </div>
  );
}

// ---------- Una tarjeta por empresa ----------
export interface RowKit { dir: BootstrapDTO; groups: ReadonlyMap<string, GroupCard>; day: string; issues: ReadonlyMap<string, IssueDTO[]>; issuesOpen: ReadonlySet<string>; onIssues: (id: string) => void; activeConv: string | null; roomy: boolean }
export const line = (r: InboxRow, kit: RowKit, look: { within?: string; brief?: boolean }) => (
  <ChatRow key={r.id} row={r} dir={kit.dir} group={kit.groups.get(r.id)} day={kit.day} roomy={kit.roomy} {...look} active={!!kit.activeConv && (r.id === kit.activeConv || r.kids.some((k) => k.id === kit.activeConv))}
    issues={kit.issues.get(r.id)} issuesOpen={kit.issuesOpen.has(r.id)} onIssues={kit.onIssues} />
);

/** Lo que una comunidad tiene además de sus chats: solicitudes, grupos anónimos, tableros, tienda y más por explorar. */
function CommunityRow({ x, community }: { x: CommunityLine; community: { id: string; color: string | null } }) {
  const path = usePath(), { kind, n, to } = x, acts = kind === 'requests' || kind === 'more', on = !acts && (path === to || path.startsWith(`${to}/`));
  const name = kind === 'requests' ? tn(n, 'gh.requestOne', 'gh.requestMany') : kind === 'more' ? t(n === 1 ? 'gh.exploreOne' : 'gh.explore', { n }) : x.name ?? t(kind === 'store' ? 'gh.store' : 'anon.title');
  const news = acts ? null : n ? (kind === 'store' ? tn(n, 'gh.dueOne', 'gh.dueMany') : tn(n, 'gh.newOne', 'gh.newMany')) : x.waiting ? tn(x.waiting, 'gh.confirmOne', 'gh.confirmMany') : null;
  const sign = x.icon ?? { requests: <Icon name="person" size={16} />, anon: '🎭', board: <Icon name="grid" size={16} />, store: <Icon name="tag" size={16} />, more: <Icon name="search" size={15} /> }[kind];
  return (
    <div className={`inbox-row is-brief is-${kind} ${on ? 'is-active' : ''}`}>
      <button type="button" className="inbox-open" aria-current={on ? 'page' : undefined} title={kind === 'anon' ? x.hint ?? t('gh.anonHint') : x.hint} onClick={() => navigate(to)}>
        <span className={`row-sign ${typeof sign === 'string' ? 'is-emoji' : ''}`} style={kind === 'requests' ? communityTint(community.id, community.color) : undefined} aria-hidden>{sign}</span>
        <span className="row-text"><span className="row-line"><span className="row-who"><span className="row-name">{name}</span></span>{news && <span className={`gh-news ${kind === 'store' ? 'is-due' : ''}`}>{news}</span>}{acts && <Icon name="next" size={15} />}</span></span>
      </button>
    </div>
  );
}

/** «5 grupos · James, Valentina, Tomás»: cuántos y con quién se habla allá. */
function subOf(b: GroupBox, dir: BootstrapDTO, groups: ReadonlyMap<string, GroupCard>): string {
  const n = b.kind === 'community' || b.kind === 'shared' ? b.rows.length : groupsIn(b), count = n ? tn(n, 'cm.group', 'cm.groups') : '';
  const say = (what: string) => [count, what].filter(Boolean).join(' · ');
  if (b.kind === 'shared') return say(companiesAt(b.rows, groups).map((x) => briefCompany(x.name)).join(', '));
  if (b.kind === 'community') {
    const inside = new Set(b.ws!.memberIds), companies = new Set(dir.people.flatMap((p) => (inside.has(p.id) && p.orgId ? [p.orgId] : []))).size, people = tn(inside.size, 'cm.person', 'cm.persons');
    return say(companies > 1 ? t('gh.peopleOf', { people, companies: tn(companies, 'co.count', 'co.counts') }) : people);
  }
  return say(b.co!.pending ? t('gh.waiting') : b.people.slice(0, 4).map((p) => p.name.split(' ')[0]).join(', '));
}

interface CardData { box: GroupBox; rows: InboxRow[]; also: InboxRow[] }
const BoxCard = memo(function BoxCard({ card, kit, folded, alsoOpen, unreadOnly }: { card: CardData; kit: RowKit; folded: boolean; alsoOpen: boolean; unreadOnly: boolean }) {
  const { box, rows, also } = card, { dir, groups, roomy } = kit, { kind, co, ws } = box, info = ws?.community, id = useId(), name = nameOf(box);
  const host = useRef<HTMLElement>(null), shut = folded && !unreadOnly, news = unreadOnly ? newsIn(rows) : newsOf(box);
  useGlide(host, shut ? '' : rows.map((r) => r.id).join(), `${unreadOnly}|${shut}`);
  const lines = info && !unreadOnly ? communityLines(ws!) : [], sub = useMemo(() => subOf(box, dir, groups), [box, dir, groups]);
  const size = roomy ? 42 : 32, small = roomy ? 26 : 22, face = { id: ws?.id ?? '', color: info?.color ?? null };
  const solo = atMyName(box), tag = solo ? null : kind === 'own' ? t('gh.mine') : kind === 'community' ? t('cm.kind') : box.guest ? t('gh.guest') : co?.pending ? t('gh.pending') : null;
  const flip = () => toggleFold(box.key), foldText = t(shut ? 'gh.unfold' : 'gh.fold', { name }), foldable = !unreadOnly;
  const head = <>
    {info ? <CommunityFace id={ws!.id} name={name} info={info} size={size} /> : co ? <CompanyLogo co={co} size={size} /> : <CompanyStack list={companiesAt(box.rows, groups)} size={size} />}
    <span className="gbox-id"><span className="gbox-name"><b id={`${id}n`}>{co && !solo ? shortCompany(name) : name}</b>{tag && <span className="tag">{tag}</span>}</span><span className="gbox-sub">{sub}</span></span>
  </>;
  return (
    <section ref={host} className={`gbox is-${kind} ${shut ? 'is-shut' : ''}`} style={tintFor(box)} aria-labelledby={`${id}n`}>
      <header className="gbox-head" {...menuProps(() => boxMenu(box))}>
        {/* «Entre varias empresas» y lo que está a mi nombre no tienen perfil: su nombre pliega. */}
        <h2>{kind === 'shared' || solo ? <button type="button" className="gbox-go" aria-expanded={foldable ? !shut : undefined} aria-controls={shut ? undefined : `${id}r`} onClick={foldable ? flip : undefined}>{head}</button>
          : <button type="button" className="gbox-go" title={kind === 'community' ? t('cm.open') : t('co.view', { name })} onClick={() => (kind === 'community' ? navigate(communityPath(ws!.id)) : openCompany(box.key))}>{head}</button>}</h2>
        {co?.pending && canInvite(box) && <button type="button" className="btn small gbox-invite" onClick={() => invite(box)}>{t('gh.invite')}</button>}
        <Count chats n={news.n} at={news.at} />
        {(kind === 'shared' || (kind === 'company' && !solo)) && <button type="button" className="gbox-fold gbox-people" aria-label={`${t('pp.open')}: ${name}`} title={t('pp.open')} onClick={() => navigate(peoplePath(box.key))}><Icon name="people" size={17} /></button>}
        {foldable && <button type="button" className="gbox-fold" {...(kind === 'shared' || solo ? { tabIndex: -1, 'aria-hidden': true } : { 'aria-expanded': !shut, 'aria-controls': shut ? undefined : `${id}r`, 'aria-label': foldText })} title={foldText} onClick={flip}><Icon name="down" size={17} /></button>}
      </header>
      {!shut && (
        <div className="gbox-rows" id={`${id}r`}>
          {lines.filter((x) => x.kind === 'requests').map((x) => <CommunityRow key={x.key} x={x} community={face} />)}
          {rows.map((r) => line(r, kit, kind === 'shared' ? {} : { within: box.key, brief: true }))}
          {lines.filter((x) => x.kind !== 'requests').map((x) => <CommunityRow key={x.key} x={x} community={face} />)}
          {!rows.length && !also.length && !lines.length && canCreate(box) && <button type="button" className="gbox-first" onClick={() => newGroup(box)}><Icon name="plus" size={16} />{kind === 'own' ? t('gh.firstOwn') : t('groups.newWith', { name: shortCompany(name) })}</button>}
          {also.length > 0 && !unreadOnly && <AlsoRows box={box} also={also} kit={kit} open={alsoOpen} size={small} />}
        </div>
      )}
    </section>
  );
});

/** Los que comparte con otras empresas tienen su propia tarjeta, pero desde aquí también se llega a ellos. */
function AlsoRows({ box, also, kit, open, size }: { box: GroupBox; also: InboxRow[]; kit: RowKit; open: boolean; size: number }) {
  const { groups } = kit, others = companiesAt(also, groups, box.key);
  return (
    <div className={`gbox-also ${open ? 'is-open' : ''}`}>
      <button type="button" className="gbox-more" aria-expanded={open} onClick={() => toggleFold(`also:${box.key}`)}>
        {others.length > 1 ? <CompanyStack list={others} size={size} /> : others.length ? <CompanyLogo co={others[0]!} size={size} /> : <span className="row-sign" style={{ width: size, height: size }} aria-hidden>#</span>}
        <span className="grow">{allShared(also, groups) ? tn(also.length, 'gh.sharedOne', 'gh.sharedMany') : tn(also.length, 'gh.extraOne', 'gh.extraMany')}</span>
        {!open && <Count chats {...newsIn(also)} />}<Icon name="down" size={15} />
      </button>
      {open && also.map((r) => line(r, kit, { within: box.key, brief: true }))}
    </div>
  );
}

/** Más o menos lo alta que será una tarjeta, para repartirlas en columnas. */
const weigh = ({ box }: CardData) => 74 + box.rows.length * (box.kind === 'shared' ? 62 : 44) + (box.also.length ? 40 : 0) + (box.ws?.community ? communityLines(box.ws).length * 40 : 0);
/** Cuántas columnas de tarjetas caben. */
function useColumns(host: RefObject<HTMLElement | null>) {
  const [n, setN] = useState(1);
  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    const measure = () => setN(Math.max(1, Math.min(3, Math.floor((el.clientWidth + 14) / 354))));
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(el);
    return () => seen.disconnect();
  }, [host]);
  return n;
}
const sameRows = (a: InboxRow[], b: InboxRow[]) => a.length === b.length && a.every((x, i) => x === b[i]);
/** Con cientos de empresas, las primeras salen de una vez y las demás entran enseguida, sin trabar. */
const FIRST = 16;

export function GroupsCards({ tab = 'all', activeConv = null, roomy = false }: { tab?: HomeTab; activeConv?: string | null; roomy?: boolean }) {
  const { rows } = useInbox(), { dir, groups, day, issues } = useRowData(), home = homeOf(dir, rows, groups);
  const { open, toggle } = useIssuesOpen(), folded = useFolds(), unreadOnly = tab === 'unread';
  const { still, surface } = useListSurface(), photos = useSteadyPhotos(rows, activeConv, still);
  const kept = useRef(new Map<string, CardData>()), host = useRef<HTMLDivElement>(null), columns = useColumns(host);
  // La tarjeta donde nada cambió conserva su objeto y no se vuelve a pintar: un mensaje mueve una sola.
  const cards = useMemo(() => {
    const photo = (r: InboxRow): ConversationDTO => photos.get(r.id) ?? r.sum, next = new Map<string, CardData>();
    for (const box of boxesToShow(home, photo, unreadOnly)) {
      const now: CardData = { box, rows: orderRows(box.rows, photo, unreadOnly, box.ws?.community?.announcementsId), also: orderRows(box.also, photo) }, old = kept.current.get(box.key);
      next.set(box.key, old && old.box === box && sameRows(old.rows, now.rows) && sameRows(old.also, now.also) ? old : now);
    }
    kept.current = next;
    return [...next.values()];
  }, [home, photos, unreadOnly]);
  // Los chats de WhatsApp movidos a Grupos no son de ninguna empresa: van en su propia tarjeta.
  const wa = useMemo(() => arrange(rows.filter((r) => r.wa), photos, { place: 'groups', unreadOnly }).flatMap((b) => b.rows), [rows, photos, unreadOnly]);
  const kit = useMemo((): RowKit => ({ dir, groups, day, issues, issuesOpen: open, onIssues: toggle, activeConv, roomy }), [dir, groups, day, issues, open, toggle, activeConv, roomy]);
  const keys = cards.map((c) => c.box.key), shutAll = keys.every((k) => folded.has(k));
  const { firms, folk } = headcount(home);
  const ready = cards.slice(0, Math.max(FIRST, useDeferredValue(cards.length, FIRST)));
  const show = (c: CardData) => <BoxCard key={c.box.key} card={c} kit={kit} folded={folded.has(c.box.key)} alsoOpen={folded.has(`also:${c.box.key}`)} unreadOnly={unreadOnly} />;
  return (
    <div className={`inbox gh-cards ${roomy ? 'is-roomy' : ''}`} ref={host} {...surface}>
      <OwedStrip />
      {!unreadOnly && cards.length > 1 && (
        <div className="gh-line"><span className="grow">{[firms && tn(firms, 'co.count', 'co.counts'), folk && tn(folk, 'cm.person', 'cm.persons'), home.communities.length && tn(home.communities.length, 'gh.community', 'gh.communities')].filter(Boolean).join(' · ')}</span>
          <button type="button" onClick={() => setFolds(shutAll ? [...folded].filter((k) => !keys.includes(k)) : [...folded, ...keys])}>{t(shutAll ? 'groups.unfoldAll' : 'groups.foldAll')}</button></div>
      )}
      {wa.length > 0 && (
        <section className="gbox is-wa" aria-label="WhatsApp">
          <header className="gbox-head"><h2><span className="gbox-go"><span className="gbox-wa" aria-hidden><Icon name="whatsapp" size={roomy ? 24 : 19} /></span><span className="gbox-id"><span className="gbox-name"><b>WhatsApp</b></span><span className="gbox-sub">{tn(wa.length, 'gh.chat', 'gh.chats')}</span></span></span></h2></header>
          <div className="gbox-rows">{wa.map((r) => <WaChatRow key={r.id} brief roomy={roomy} row={r} day={day} active={activeConv === r.id} />)}</div>
        </section>
      )}
      {columns > 1 ? <div className="gh-cols">{splitColumns(ready, columns, weigh).map((col, i) => <div key={i}>{col.map(show)}</div>)}</div> : ready.map(show)}
      {unreadOnly && !cards.length && !wa.length && <AllCaughtUp />}
      {!unreadOnly && !home.companies.length && (
        <div className="gh-meet"><span className="gh-meet-pic" aria-hidden><i /><i /></span><b>{t('gh.meet')}</b><p>{t('gh.meetHow')}</p>
          <button type="button" className="btn primary small" onClick={() => openCreateGroup({ kind: 'company' })}>＋ {t('gh.withCompany')}</button></div>
      )}
    </div>
  );
}

/** Los grupos en la vista elegida. */
export const GroupsBody = memo(function GroupsBody({ tab = 'all', activeConv = null, roomy = false }: { tab?: HomeTab; activeConv?: string | null; roomy?: boolean }) {
  return useGroupsView() === 'tree' ? <GroupsCards tab={tab} activeConv={activeConv} roomy={roomy} /> : <InboxList place="groups" tab={tab} activeConv={activeConv} roomy={roomy} />;
});
