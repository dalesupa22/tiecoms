import { useCallback, useEffect, useMemo, useRef, type ReactNode } from 'react';
import type { BootstrapDTO, CalendarEventDTO, ConversationDTO, IssueDTO, OrgContactDTO, OrgDocumentDTO, OrgOfferDTO, OrgProfileDTO, OrganizationDTO, PersonDTO } from '@tiecoms/contracts';
import { openCard } from '../actions.tsx';
import { meetingsAt, tasksAt } from '../agenda.ts';
import { client, useClient } from '../app-client.ts';
import { briefCompany, companiesIn, shortCompany } from '../companies.ts';
import { CommunityFace, CompanyLogo } from '../companies-ui.tsx';
import { prefill } from '../drafts.ts';
import { chatsOf, companyBox, groupsIn, groupsWithCompany, homeOf, type CompanyBox } from '../groups-home.ts';
import { useIssuesOpen } from '../groups-state.ts';
import { errorText, locale, t, tn } from '../i18n.ts';
import { Icon } from '../icons.tsx';
import type { InboxRow } from '../inbox.ts';
import { FirmChannels, newEvent } from '../later.tsx';
import { sinceLeft } from '../left-ui.tsx';
import { toast } from '../menu.tsx';
import { isGuestIn } from '../quick-search.ts';
import { navigate, peoplePath } from '../router.ts';
import { GAPS, gapsOf, paperDays, paperOld, PAPER_FRESH_DAYS, sellerOf, sizeText } from '../showcase.ts';
import { Banner, Gallery, LongText, Offers, Sites, openOffer } from '../showcase-ui.tsx';
import { splitAvailable } from '../split.ts';
import { Avatar, Modal, conversationTitle, orgById } from '../ui.tsx';
import { useInbox } from '../use-inbox.ts';
import { communityPath } from './CommunityBits.tsx';
import { allShared, canCreate, canInvite, invite, line, newGroup, readItems, type RowKit } from './GroupsHome.tsx';
import { Actions, CommonMeetings, CommonTasks, Line, Section, Some, first, goDirect, newTask, openPerson, under } from './Info.tsx';
import { withDirect } from '../direct.ts';
import { useRowData } from './InboxList.tsx';
import '../company.css';

/**
 * El perfil de una empresa (CH125 · docs/GRUPOS.md): con qué se presenta y todo lo que tengo con ella. Se abre al tocar su nombre o
 * su logo en cualquier parte, igual que la ficha de una persona. Arriba, su portada, su página y lo que ofrece; después, sus grupos,
 * su gente, las reuniones y las tareas; al final, a quién escribirle y sus papeles. La mía es la misma pantalla. Lo que no hay, no sale.
 */
function CompanyInfo({ id, from, onClose }: { id: string; from?: string; onClose: () => void }) {
  const { rows } = useInbox(), { dir: d, groups, day, issues } = useRowData(), { open, toggle } = useIssuesOpen();
  const home = homeOf(d, rows, groups), box = useMemo(() => companyBox(d, home, id), [d, home, id]);
  const parts = useMemo(() => box && groupsWithCompany(box, groups, (r) => r.sum), [box, groups]);
  const org = box?.co.org, orgId = org?.id, p = useClient((s) => (orgId ? s.companies[orgId] : undefined)), body = useRef<HTMLDivElement>(null);
  // Sin red, o con un servidor que todavía no lo tiene, queda lo que ya se sabe de ella.
  useEffect(() => { if (orgId) client.loadCompany(orgId).catch(() => {}); }, [orgId]);
  if (!box || !parts) return <p className="info-none">{t('co.gone')}</p>;

  // Los chats de varias personas que no son un grupo salen en DMs, pero también son con ella: si no, diría que no hay nada.
  const theirs = box.kind === 'own' ? null : new Set(chatsOf(d, box).map((c) => c.id)), listed = new Set([...box.rows, ...box.also].map((r) => r.id)), apart = theirs ? rows.filter((r) => r.place === 'dms' && !r.wa && theirs.has(r.id) && !listed.has(r.id)) : [];
  const name = shortCompany(box.co.name), own = box.kind === 'own', n = groupsIn(box), chat = from && d.conversations.find((c) => c.id === from);
  const admin = own && (org?.myRole === 'owner' || org?.myRole === 'admin'), read = readItems(box);
  const mine = orgById(d, parts.inside[0]?.c.internalOrgId ?? d.me.primaryOrgId)?.name ?? t('co.myTeam');
  // De la mía también hago parte: si no, diría una persona menos de las que ven los demás.
  const me = own ? d.people.find((x) => x.id === d.me.id) : undefined, staff = [...box.people].sort((a, b) => Number(!!a.left) - Number(!!b.left)), folks = me ? [me, ...staff] : staff;
  const kit: RowKit = { dir: d, groups, day, issues, issuesOpen: open, onIssues: toggle, activeConv: null, roomy: !splitAvailable() };
  const list = (title: string, some: InboxRow[], extra: { hint?: string; lock?: boolean } = {}) => some.length > 0 && (
    <Section title={title} n={some.length} action={extra.lock ? <span className="cp-hint"><Icon name="lock" size={12} />{extra.hint}</span> : undefined}>
      <div className="cp-rows"><Some list={some} n={6}>{(r) => line(r, kit, { within: box.key })}</Some></div>
    </Section>
  );
  // Agendar o dejar una tarea se hace en un grupo con ella; si son varios, se escoge, y si no hay, en el chat con alguien de allá.
  const places = [...parts.groups, ...parts.also, ...apart].map((r) => r.c).filter((c) => c.canPost && !isGuestIn(d, c)), someone = own || staff[0]?.left ? undefined : staff[0];
  // Quién más está en ese grupo: lo que se agende o se deje ahí también lo ve.
  const besides = (c: ConversationDTO) => { const all = companiesIn(d, c).filter((x) => x.key !== box.key); return all.length ? `+ ${all.length > 1 ? tn(all.length, 'cm.company', 'cm.companies') : briefCompany(all[0]!.name)}` : undefined; };
  const inside = (el: HTMLElement, then: (conversationId: string) => void, where: 'co.where' | 'sw.askWhere' = 'co.where') => {
    if (places.length > 1) under(el, [{ label: t(where), disabled: true }, ...places.slice(0, 12).map((c) => ({ label: conversationTitle(d, c), icon: '#', hint: besides(c), onSelect: () => then(c.id) }))]);
    else if (places.length) then(places[0]!.id);
    else if (someone) withDirect(someone.id, then);
  };
  const color = p?.color ?? org?.colorBg ?? '#5b6b8c', edit = (field = '') => { onClose(); navigate(`/empresa/${orgId}?tab=profile${field ? `&campo=${field}` : ''}`); };
  // «Me interesa»: primero la persona que la empresa puso para eso; si no hay, un grupo que ya compartimos o alguien de allá.
  const ask = (o: OrgOfferDTO) => (el: HTMLElement) => {
    const go = (id: string, text: string) => { prefill(id, text); onClose(); navigate(`/c/${id}`); }, who = sellerOf(p?.contacts);
    if (who) return withDirect(who.userId, (id) => go(id, t('sw.askText', { who: first(who.name), offer: o.name })));
    if (places.length || someone) return inside(el, (id) => go(id, places.length ? t('sw.askGroup', { offer: o.name }) : t('sw.askText', { who: first(someone!.name), offer: o.name })), 'sw.askWhere');
    toast(t('sw.askNobody'));
  };
  const seeOffer = (o: OrgOfferDTO) => openOffer(o, { name: box.co.name, color, ...(own ? {} : { ask: ask(o), ...(places.length || someone ? { schedule: (el: HTMLElement) => inside(el, (conversationId) => newEvent({ conversationId })) } : {}) }) });
  const facts = [p?.industry, p?.city, p?.size && sizeText(p.size, locale()), p?.founded && t('co.since', { year: p.founded })].filter((x): x is string => !!x), papers = p?.documents ?? [], photos = p?.gallery ?? [], contacts = p?.contacts ?? [];
  const parts2: { key: string; label: string; show: boolean }[] = [
    { key: 'channels', label: t('pp.channels'), show: !own },
    { key: 'offers', label: t('sw.offers'), show: !!p?.offers.length }, { key: 'groups', label: t('nav.groups'), show: n + apart.length > 0 }, { key: 'photos', label: t('sw.photos'), show: photos.length > 0 },
    { key: 'people', label: t('cm.people'), show: folks.length > 0 || contacts.length > 0 }, { key: 'agenda', label: t('info.meetings'), show: true }, { key: 'papers', label: t('sw.papers'), show: papers.length > 0 },
  ];
  const jump = (key: string) => body.current?.querySelector(`[data-part="${key}"]`)?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  return (
    <div className="info cp" ref={body}>
      <div className="sw-head">
        <Banner photo={p?.cover} logo={org?.logoUrl} mark={org?.mark ?? name.slice(0, 1).toUpperCase()} color={color}>{admin && <button type="button" onClick={() => edit()}><Icon name="edit" size={15} />{t('sw.edit')}</button>}</Banner>
        <div className="sw-face"><CompanyLogo co={box.co} size={80} radius={20} /></div>
        <div className="sw-name">{box.co.name}<Handle org={org} own={own} /></div>
        {p?.tagline && <p className="sw-tagline">{p.tagline}</p>}
        {facts.length > 0 && <div className="sw-facts">{facts.map((x) => <span key={x}>{x}</span>)}</div>}
        <div className="info-sub cp-sub">{(own || box.guest || box.co.pending) && <span className="tag">{t(own ? 'gh.mine' : box.guest ? 'gh.guest' : 'gh.pending')}</span>}
          {[n ? tn(n, 'cm.group', 'cm.groups') : '', folks.length ? tn(folks.length, 'cm.person', 'cm.persons') : ''].filter(Boolean).join(' · ')}</div>
        <Sites website={p?.website} links={p?.links} name={name} />
      </div>
      {chat && <section className="info-sec"><div className="info-box"><Line icon="thread" tone="accent" label={t('co.openChat', { name: conversationTitle(d, chat) })} onClick={() => { onClose(); navigate(`/c/${chat.id}`); }} /></div></section>}
      {box.co.pending && <p className="cp-wait">{t('co.waitingHow', { name })}</p>}
      <Actions items={[
        !own && { icon: 'people', label: t('pp.their'), main: !box.co.pending, onClick: () => { onClose(); navigate(peoplePath(box.key)); } },
        canInvite(box) && { icon: 'person', label: t('gh.invite'), main: box.co.pending, onClick: () => invite(box) },
        canCreate(box) && { icon: 'plus', label: t('gh.group'), main: own, onClick: () => newGroup(box) },
        (places.length > 0 || !!someone) && { icon: 'calendar', label: t('info.meeting'), onClick: (el) => inside(el, (conversationId) => newEvent({ conversationId })) },
        (places.length > 0 || !!someone) && { icon: 'task', label: t('issue.drawerTitle'), onClick: (el) => inside(el, (conversationId) => newTask(conversationId)) },
        admin && { icon: 'sliders', label: t('co.manage'), onClick: () => { onClose(); navigate(`/empresa/${orgId}`); } },
      ]} />
      {admin && p && <Progress p={p} onPick={edit} />}
      {parts2.filter((x) => x.show).length > 3 && <nav className="cp-jump" aria-label={t('sw.jump')}>{parts2.filter((x) => x.show).map((x) => <button key={x.key} type="button" onClick={() => jump(x.key)}>{x.label}</button>)}</nav>}
      {!own && <Part id="channels"><FirmChannels id={box.key} onClose={onClose} /></Part>}
      {p?.description && <Section title={t('co.aboutIt', { name })}><div className="cp-about"><LongText text={p.description} /></div></Section>}
      {!!p?.offers.length && <Part id="offers"><Section title={t(own ? 'sw.gap.offers' : 'sw.offers')} n={p.offers.length > 4 ? p.offers.length : undefined}><Offers list={p.offers} color={color} onOpen={seeOffer} /></Section></Part>}
      <Part id="groups">
      {n > 0 && read.length > 0 && <button type="button" className="btn ghost small cp-read" onClick={(e) => (read.length > 1 ? under(e.currentTarget, read) : read[0]!.onSelect?.())}><Icon name="checks" size={16} />{read.at(-1)!.label}</button>}
      {list(t('nav.groups'), parts.groups)}
      {!n && !apart.length && <p className="cp-none">{t(own ? 'gh.noneOwn' : 'gh.none', { name })}</p>}
      {list(t(allShared(parts.also, groups) ? 'gh.alsoWith' : 'gh.alsoIn'), parts.also)}
      {list(t('co.apart'), apart)}
      {list(t('co.onlyMine', { org: shortCompany(mine) }), parts.inside, { lock: true, hint: t('gh.unseen', { name }) })}
      </Part>
      {photos.length > 0 && <Part id="photos"><Section title={t('sw.photos')}><div className="cp-photos"><Gallery photos={photos} /></div></Section></Part>}
      <Part id="people">
      {contacts.length > 0 && <Section title={t('sw.contacts')}>{contacts.map((c) => <Contact key={c.userId} d={d} c={c} own={own} onClose={onClose} />)}</Section>}
      {folks.length > 0 && <Section title={t('cm.people')} n={folks.length}><Some list={folks} n={5}>{(x) => <Someone key={x.id} p={x} me={x === me} onClose={onClose} />}</Some></Section>}
      </Part>
      <Part id="agenda"><Together d={d} box={box} name={name} groups={[...parts.groups, ...(own ? parts.also : apart)]} inside={parts.inside} /></Part>
      <Communities d={d} box={box} onClose={onClose} />
      {papers.length > 0 && <Part id="papers"><Papers orgId={orgId!} list={papers} own={own} admin={admin} /></Part>}
    </div>
  );
}
/** Un tramo al que llegan los botones de «Ir a». */
const Part = ({ id, children }: { id: string; children: ReactNode }) => <div className="cp-part" data-part={id}>{children}</div>;

/** Con qué correo se sabe que es ella: el nombre lo escribe cada empresa, el dominio no se puede inventar. */
function Handle({ org, own }: { org?: OrganizationDTO | null; own: boolean }) {
  if (!org) return null;
  const domain = org.verifiedDomain ?? org.mailDomain, ok = !!org.verification && org.verification !== 'none';
  if (domain) return <span className={`sw-handle ${ok ? 'is-ok' : ''}`} title={ok ? t('co.verified') : t('sw.provenHow', { domain })}>{ok && <Icon name="check" size={13} />}@{domain}{ok && <span className="sw-sr">{t('co.verified')}</span>}</span>;
  return own ? null : <span className="sw-handle" title={t('sw.unprovenHow')}>{t('sw.unproven')}</span>;
}

/** Para quien la administra: qué le falta al perfil, y cada cosa lleva derecho a ponerla. */
function Progress({ p, onPick }: { p: OrgProfileDTO; onPick: (field: string) => void }) {
  const gaps = gapsOf(p), done = GAPS.length - gaps.length;
  if (!gaps.length) return null;
  return (
    <section className="cp-progress">
      <div className="cp-progress-top"><b>{t('sw.progress', { n: done, all: GAPS.length })}</b><span>{t('sw.progressHow')}</span></div>
      <div className="cp-bar" role="progressbar" aria-valuemin={0} aria-valuemax={GAPS.length} aria-valuenow={done} aria-label={t('sw.progress', { n: done, all: GAPS.length })}><i style={{ width: `${(done / GAPS.length) * 100}%` }} /></div>
      <div className="cp-gaps">{gaps.map((g) => <button key={g} type="button" onClick={() => onPick(g)}><Icon name="plus" size={14} />{t(`sw.gap.${g}`)}</button>)}</div>
    </section>
  );
}

/** Quién atiende cada tema. Tocarlo abre el chat, aunque todavía no compartan un grupo. */
function Contact({ d, c, own, onClose }: { d: BootstrapDTO; c: OrgContactDTO; own: boolean; onClose: () => void }) {
  const known = d.people.find((x) => x.id === c.userId), me = c.userId === d.me.id, write = t('co.write', { name: first(c.name) });
  const body = <><Avatar person={known ?? { id: c.userId, name: c.name, avatarUrl: c.avatarUrl } as PersonDTO} org={null} size={40} /><span className="grow"><span className="info-label">{c.topic}</span><span className="info-value ellipsis">{[c.name, c.title].filter(Boolean).join(' · ')}</span></span></>;
  return (
    <div className="member-row">
      {known && (own || me) ? <button type="button" className="info-line-main" onClick={() => openPerson(known)}>{body}</button> : <button type="button" className="info-line-main" title={write} onClick={() => goDirect(c.userId, onClose)}>{body}</button>}
      {!me && <button type="button" className="icon-btn info-plus" aria-label={write} title={write} onClick={() => goDirect(c.userId, onClose)}><Icon name="mail" size={18} /></button>}
    </div>
  );
}

/** RUT, cámara de comercio, certificación bancaria, portafolio. Se abren en otra pestaña, con un enlace que dura cinco minutos. */
function Papers({ orgId, list, own, admin }: { orgId: string; list: OrgDocumentDTO[]; own: boolean; admin: boolean }) {
  const open = (x: OrgDocumentDTO) => {
    const tab = window.open('', '_blank');
    client.openCompanyDocument(orgId, x.id).then(({ url }) => { if (tab) tab.location.href = url; else window.open(url, '_blank', 'noopener'); }).catch((e) => { tab?.close(); toast(errorText(e)); });
  };
  return (
    <Section title={t('sw.papers')} action={!own && list.some((x) => x.kind !== 'brochure') ? <span className="cp-hint"><Icon name="lock" size={12} />{t('sw.papersSeen')}</span> : undefined}>
      {list.map((x) => {
        const days = paperDays(x), old = admin && paperOld(x), age = paperAge(days), kind = t(`sw.paper.${x.kind}`);
        return <Line key={x.id} icon="clip" label={<>{x.name}{old && <span className="tag is-warn" title={t('sw.paperOldHow', { n: PAPER_FRESH_DAYS })}>{t('sw.paperOld')}</span>}</>} value={[x.name.toLowerCase().includes(kind.toLowerCase()) ? '' : kind, age].filter(Boolean).join(' · ') || undefined} onClick={() => open(x)} />;
      })}
    </Section>
  );
}
export const paperAge = (days: number | null) => (days === null ? '' : days === 0 ? t('sw.paperToday') : days === 1 ? t('sw.paperDay') : days < 60 ? t('sw.paperDays', { n: days }) : days < 366 ? t('sw.paperMonths', { n: Math.round(days / 30.4) }) : t('sw.paperYears'));

function Someone({ p, me, onClose }: { p: PersonDTO; me: boolean; onClose: () => void }) {
  const about = p.left ? sinceLeft({ who: { personId: p.id }, name: p.name, firm: null, left: p.left }) : [p.title, p.area].filter(Boolean).join(' · ') || (p.guest ? t('common.guest') : ''), write = t('co.write', { name: first(p.name) });
  return (
    <div className="member-row">
      <button type="button" className="info-line-main" onClick={() => openPerson(p)}>
        <Avatar person={p} org={null} size={38} /><span className="grow"><span className="info-label ellipsis">{p.name}{me && ` ${t('common.you')}`}</span>{about && <span className="info-value ellipsis">{about}</span>}</span>
      </button>
      {!me && <button type="button" className="icon-btn info-plus" aria-label={write} title={write} onClick={() => goDirect(p.id, onClose)}><Icon name="mail" size={18} /></button>}
    </div>
  );
}

/** Las reuniones y las tareas con ella. De la mía, solo las de sus grupos: las de mi gente en otros son de otras empresas. */
function Together({ d, box, name, groups, inside }: { d: BootstrapDTO; box: CompanyBox; name: string; groups: InboxRow[]; inside: InboxRow[] }) {
  const own = box.kind === 'own', me = d.me.id;
  const [meet, work] = useMemo(() => {
    const ids = (rows: InboxRow[]) => rows.flatMap((r) => [r.id, ...r.kids.map((k) => k.id)]), people = new Set(own ? [] : box.people.map((x) => x.id));
    return [{ people, groups: new Set(ids(groups)) }, { people, groups: new Set(ids([...groups, ...inside])) }];
  }, [box, own, groups.map((r) => r.id).join(), inside.map((r) => r.id).join()]); // eslint-disable-line react-hooks/exhaustive-deps
  const meets = useCallback((all: CalendarEventDTO[]) => meetingsAt(all, meet, Date.now()), [meet]);
  const tasks = useCallback((all: IssueDTO[]) => {
    const x = tasksAt(all, me, work);
    return [{ label: t('info.yourTurn'), list: x.mine }, { label: t('info.theirTurn', { name }), list: x.theirs }, { label: t(x.mine.length || x.theirs.length ? 'co.others' : 'co.open'), list: x.rest }];
  }, [work, me, name]);
  return <>
    <CommonMeetings title={t('info.meetings')} none={t('info.noMeetings')} pick={meets} />
    <CommonTasks title={t('nav.issues')} none={t('co.noTasks')} pick={tasks} owner />
  </>;
}

/** Las comunidades donde también está su gente. De la mía, las que organiza. */
function Communities({ d, box, onClose }: { d: BootstrapDTO; box: CompanyBox; onClose: () => void }) {
  const orgId = box.co.org?.id, theirs = useMemo(() => new Set(box.people.map((x) => x.id)), [box]);
  const list = d.workspaces.filter((w) => w.community && (w.owningOrgId === orgId || (box.kind !== 'own' && w.memberIds.some((m) => theirs.has(m)))));
  if (!list.length) return null;
  return (
    <Section title={t(box.kind === 'own' ? 'co.hosts' : 'co.communities')} n={list.length}>
      <Some list={list}>{(w) => {
        const n = w.memberIds.filter((m) => theirs.has(m)).length;
        return (
          <button key={w.id} type="button" className="info-line" onClick={() => { onClose(); navigate(communityPath(w.id)); }}>
            <CommunityFace id={w.id} name={w.name} info={w.community!} size={32} />
            <span className="grow"><span className="info-label ellipsis">{w.name}</span><span className="info-value">{w.owningOrgId === orgId && box.kind !== 'own' ? t('co.runs') : box.kind === 'own' ? tn(w.memberIds.length, 'cm.person', 'cm.persons') : t('co.fromIt', { people: tn(n, 'cm.person', 'cm.persons') })}</span></span>
            <Icon name="down" size={16} />
          </button>
        );
      }}</Some>
    </Section>
  );
}

/** `key`: el de companies.ts (`org:…`, o `pending:…` si aún no entra). `from`: el chat en cuya fila se tocó el nombre. */
export const openCompany = (key: string, from?: string) => openCard((close) => <Modal title={t('co.profile')} onClose={close} className="card-modal cp-modal"><CompanyInfo id={key} from={from} onClose={close} /></Modal>);
