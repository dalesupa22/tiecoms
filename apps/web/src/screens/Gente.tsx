/**
 * La gente de una relación (CH140, docs/GRUPOS.md › Su gente): todos con los que se habla de una empresa o de un grupo, estén o no en
 * chaggu. Arriba, quién me está esperando; abajo, cada quien con su cara, su empresa, por dónde se habla y lo último que dijo.
 * - De una empresa que no está en chaggu también: es la gente que escribe desde sus dominios. Se llega desde un correo (Quienes.tsx).
 * - Tocar a alguien lleva a escribirle por chaggu, con lo que pidió a la vista aunque haya llegado por otro lado. A quien no está, por
 *   donde se habla, y se le invita desde ahí mismo. Tocar lo que dijo, a donde lo dijo. Tocar su cara, a su ficha.
 * - La ven solo mis ojos: junta mis cuentas de correo, de WhatsApp y de Teams con lo que hay en chaggu. Las reglas están en gente.ts.
 */
import { Fragment, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { brandOf, markOf, phoneText, waSame, type AroundQuery, type BootstrapDTO, type ConversationDTO, type MailAddressDTO, type MailThreadDTO, type OrganizationDTO, type PersonDTO, type WaContactDTO, type WaMaybeDTO, type WaTalkDTO } from '@tiecoms/contracts';
import { openCard, openDialog } from '../actions.tsx';
import type { Kind, Owner } from '../add-contact.ts';
import { groupsWith, inviteGroups } from '../add-invite.ts';
import { client, useClient } from '../app-client.ts';
import { canales, changed, loadBook, loadInvited, loadMailAround, loadMarks, loadSaid, loadTeamsAround, loadTeamsBook, loadThread, loadWaAround, loadWaBook, moreAround, openTab, partOf, personOf, setWaOrg, sidesOf, signsRead, talkKey, threadKey, useCanales, useReal, type TalkRef, type ThreadRef } from '../canales.ts';
import { companiesIn, shortCompany, type Company } from '../companies.ts';
import { CompanyLogo, CompanyStack } from '../companies-ui.tsx';
import { goChaggu, withDirect } from '../direct.ts';
import { crews, dues, finds, firmOfMail, gather, hintOf, mailsOfSeeds, sameFirm, waitingList, type Crew, type Folk, type Said, type Seed, type Via } from '../gente.ts';
import { SHARED, chatsOf, companyBox, homeOf, type GroupBox } from '../groups-home.ts';
import { errorText, t, tn } from '../i18n.ts';
import { Icon } from '../icons.tsx';
import { Answer, LeftNote, hintText, leftItem, type One } from '../left-ui.tsx';
import { openCompany, openPersonProfile } from '../later.tsx';
import { ChagguIcon, ProviderIcon, TeamsIcon, WaIcon } from '../mail-bits.tsx';
import { copyText, menuProps, toast, type MenuItem } from '../menu.tsx';
import { navigate, peoplePath } from '../router.ts';
import { Avatar, Modal, conversationTitle, faceById, goneFrom, orgById, personById } from '../ui.tsx';
import { useInbox } from '../use-inbox.ts';
import { Crowd, Failed, Oops, TalkPane, TeamsAgain, TeamsOops, ThreadPane, ToChaggu, ThreadRow, Tick, ago, factsOf, firstName, flat, movedText, openInTeams, openTheirPeople, openWaApp, resolve, stranger, subjectOf, talkLast } from './Canales.tsx';
import { AddRow, Connect, DueRow, FromSign, Reach, askFor, openNewMail, saidText } from './CanalesFicha.tsx';
import { Actions, Line, Section, Some } from './Info.tsx';
import { useRowData } from './InboxList.tsx';
import { copyForAll, openInvite } from './InviteOne.tsx';
import { waChatPath } from './WaInbox.tsx';
import '../gente.css';

const oops = (e: unknown) => toast(errorText(e));

// ---------- De quiénes se trata ----------
interface Place {
  key: string; name: string; co: Company | null; many: Company[]; box: GroupBox | null; chat: ConversationDTO | null; people: string[]; chats: string[]; orgs: string[];
  /** De una empresa que no está en chaggu: los dominios desde donde escribe su gente. */ domains: string[];
  /** De una sola persona que no está en chaggu: por dónde se le conoce, y todos sus correos. */ seeds: Seed[]; emails: string[];
}
const ONLY: Pick<Place, 'domains' | 'seeds' | 'emails'> = { domains: [], seeds: [], emails: [] };
/** Una empresa, los grupos entre varias, un grupo, o los dominios de una empresa que no está en chaggu (`at:andina.pe,andina.cl`). null: ya no existe, o es una comunidad (tiene su propio directorio). */
function usePlace(asked: string): Place | null {
  const { rows } = useInbox(), { dir: d, groups } = useRowData(), home = homeOf(d, rows, groups);
  return useMemo(() => {
    const domains = asked.startsWith('at:') ? [...new Set(asked.slice(3).toLowerCase().split(','))].filter((x) => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(x) && firmOfMail(d, `x@${x}`)).slice(0, 10) : [], firms = domains.map((x) => firmOfMail(d, `x@${x}`)!);
    // Si alguno de esos dominios es de una empresa que ya está en chaggu, es ella.
    const key = firms.find((f) => f.org)?.key ?? asked;
    if (key.startsWith('at:')) {
      if (!domains.length) return null;
      const co: Company = { key, name: firms[0]!.name, org: null, pending: true, people: 0 };
      return { ...ONLY, key, name: co.name, co, many: [co], box: null, chat: null, people: [], chats: [], orgs: [], domains };
    }
    const people = (chats: ConversationDTO[], more: PersonDTO[] = []) => [...new Set([...more.map((p) => p.id), ...chats.flatMap((c) => c.memberIds)])].filter((id) => { const p = faceById(d, id); return !!p && p.kind !== 'agent' && id !== d.me.id; });
    const former = (orgs: readonly (string | null | undefined)[]) => (d.former ?? []).filter((p) => !!p.orgId && orgs.includes(p.orgId));
    const theirs = (list: Company[]) => list.flatMap((x) => (x.org && !x.org.myRole && !x.org.personId ? [x.org.id] : []));
    if (key.startsWith('chat:')) {
      const chat = d.conversations.find((c) => c.id === key.slice(5));
      // Donde se puede escribir en anónimo no se busca por sus miembros.
      if (!chat || chat.anonAllowed || chat.communityAccess) return null;
      const many = companiesIn(d, chat).filter((x) => !x.org?.myRole);
      return { ...ONLY, key, name: conversationTitle(d, chat), co: many.length === 1 ? many[0]! : null, many, box: null, chat, people: people([chat]), chats: [chat.id], orgs: theirs(many) };
    }
    const box = key === SHARED ? home.shared : companyBox(d, home, key);
    if (!box || box.kind === 'community') return null;
    const chats = chatsOf(d, box).filter((c) => !c.anonAllowed && !c.communityAccess), many = box.co ? [box.co] : [...new Map(chats.flatMap((c) => companiesIn(d, c)).filter((x) => !x.org?.myRole).map((x) => [x.key, x])).values()];
    return { ...ONLY, key, name: box.co?.name ?? t('co.shared'), co: box.co, many, box, chat: null, people: people(box.kind === 'own' ? [] : chats, [...box.people, ...former(box.kind === 'own' ? [box.co?.org?.id] : theirs(many))]), chats: chats.map((c) => c.id), orgs: box.kind === 'own' ? [] : theirs(many) };
  }, [d, home, asked]);
}

const WORDS = (d: BootstrapDTO) => ({ title: (c: ConversationDTO) => conversationTitle(d, c), text: saidText });
function useAround(place: Place | null) {
  const d = useClient((s) => s.data)!, revision = useClient((s) => s.waRevision), key = place?.key ?? '', book = useCanales((s) => s.book), waBook = useCanales((s) => s.waBook), teamsBook = useCanales((s) => s.teamsBook);
  const marks = useCanales((s) => s.marks), chaggu = useCanales((s) => s.said[key]), wa = useCanales((s) => s.waAround[key]), teams = useCanales((s) => s.teamsAround[key]), mail = useCanales((s) => s.mailAround[key]);
  const phones = (place?.seeds ?? []).flatMap((s) => (s.via === 'whatsapp' ? s.addresses : [])), ids = place ? [place.people, place.chats, place.orgs, place.emails, place.domains, phones].map((x) => x.join()).join('|') : '';
  const q = useMemo((): Required<Pick<AroundQuery, 'people' | 'chats' | 'orgs'>> & AroundQuery | null => place && { people: place.people.slice(0, 400), chats: place.chats.slice(0, 200), orgs: place.orgs.slice(0, 30), ...(place.emails.length ? { emails: place.emails.slice(0, 20) } : {}), ...(place.domains.length ? { domains: place.domains } : {}), ...(phones.length ? { phones: phones.slice(0, 20) } : {}) }, [key, ids]);
  // Quien escribe en esos correos y también está en chaggu, aunque no comparta grupo: se le busca igual en los otros canales.
  const found = (mail?.data?.people ?? []).flatMap((p) => (p.personId && !p.ours && p.said && !place?.people.includes(p.personId) ? [p.personId] : [])).sort().join();
  const more = useMemo(() => q && found ? { ...q, people: [...q.people, ...found.split(',')].slice(0, 400) } : q, [q, found]);
  const load = (again = false) => {
    if (!q || !more) return;
    // De quien no está en chaggu no hay qué preguntar allá, y a Teams se le busca por quien es en chaggu.
    if (more.people.length || more.chats.length || more.orgs.length) { loadSaid(key, more, again); loadTeamsAround(key, more, again); }
    if (more.people.length || more.chats.length || more.orgs.length || more.phones || !place!.domains.length) loadWaAround(key, more, again);
    if (!place!.seeds.length || q.emails) loadMailAround(key, q, again);
  };
  useEffect(() => { void loadBook(); void loadWaBook(); void loadTeamsBook(); void loadMarks(); }, []);
  // Cada uno se vuelve a pedir solo si ya se vio hace rato, si cambió de quiénes se trata o si se conectó una cuenta.
  useEffect(() => load(), [key, q, more, book?.accounts, waBook?.accounts, teamsBook?.status, chaggu?.at === 0, wa?.at === 0, teams?.at === 0, mail?.at === 0]);
  useEffect(() => { if (!more || !wa?.data) return; const wait = setTimeout(() => loadWaAround(key, more, true), 1500); return () => clearTimeout(wait); }, [revision]);
  useEffect(() => { const back = () => { if (document.visibilityState === 'visible') load(); }; addEventListener('focus', back); return () => removeEventListener('focus', back); }, [key, q, more]);
  // El cargo con que firma quien no está en chaggu sale de los correos que ya se abrieron. Abrir otro no vuelve a armar la lista.
  const threads = useCanales((s) => s.threads), read = useMemo(() => JSON.stringify(signsRead(threads)), [threads]), signs = useMemo(() => JSON.parse(read) as ReturnType<typeof signsRead>, [read]);
  const folks = useMemo(() => {
    if (!place) return [];
    const has = new Set(place.chats);
    return gather(d, { people: place.people, chats: d.conversations.filter((c) => has.has(c.id)), own: place.box?.kind === 'own', seeds: place.seeds }, { said: chaggu?.data, wa: wa?.data, teams: teams?.data, mail: mail?.data, marks, book: book?.contacts, signs }, WORDS(d));
  }, [place, d.people, d.former, d.organizations, d.conversations, chaggu?.data, wa?.data, teams?.data, mail?.data, marks, book?.contacts, signs]);
  return { d, folks, q, book, waBook, teamsBook, chaggu, wa, teams, mail, again: () => load(true) };
}

// ---------- A dónde lleva cada toque ----------
const viaIcon = (via: Via, size: number, provider?: ThreadRef['provider']): ReactNode => (via === 'whatsapp' ? <WaIcon size={size} /> : via === 'teams' ? <TeamsIcon size={size} /> : via === 'chaggu' ? <ChagguIcon size={size} /> : provider ? <ProviderIcon provider={provider} size={size} /> : <Icon name="mail" size={size} />);
const viaName = (via: Via) => (via === 'whatsapp' ? 'WhatsApp' : via === 'teams' ? 'Teams' : via === 'chaggu' ? 'chaggu' : t('ch.mail'));
/** Lo que me dijo a mí, en su chat: ahí sigue lo demás y queda listo para contestar. Lo que dijo en un grupo, en ese grupo. */
function goTo(f: Folk, s: Said, done: () => void = () => {}) {
  if (s.via === 'chaggu') { done(); openTab(s.conv!, 'chaggu'); return navigate(`/c/${s.conv}`); }
  const { waBook, teamsBook, book: mails } = canales();
  if (s.via === 'whatsapp') {
    if (!s.where && f.personId && waBook?.people.includes(f.personId)) return withDirect(f.personId, (id) => { done(); openTab(id, 'whatsapp', s.talk!); navigate(`/c/${id}`); });
    done(); return navigate(waChatPath(s.talk!));
  }
  if (s.via === 'teams') {
    if (!s.where && f.personId && teamsBook?.people.includes(f.personId)) return withDirect(f.personId, (id) => { done(); openTab(id, 'teams', s.talk!); navigate(`/c/${id}`); });
    return openTalk({ ...s.talk!, name: s.where ?? f.name, isGroup: !!s.where }, s.where ? undefined : sideFor(f));
  }
  if (f.personId && f.mails.some((m) => personOf(mails, m) === f.personId)) return withDirect(f.personId, (id) => { done(); openTab(id, 'mail', s.thread!); navigate(`/c/${id}`); });
  openThread(s.thread!);
}
const onChaggu = (f: Folk) => !!f.personId && f.left?.by !== 'company';
/** Se ve en el chat de esa persona: ese número o ese correo está guardado como suyo. Si solo se parece el nombre, todavía no. */
const inTheirChat = (f: Folk, s: Said) => (s.via === 'whatsapp' || s.via === 'teams' ? !s.where && (s.via === 'teams' ? canales().teamsBook : canales().waBook)?.people.includes(f.personId!) : s.via === 'mail' && f.mails.some((m) => personOf(canales().book, m) === f.personId));
/** Contestar es contestar por chaggu, con lo que pidió encima de la caja. A quien no está, por donde escribió. */
const answer = (f: Folk, s: Said, done: () => void = () => {}) => (onChaggu(f) && inTheirChat(f, s) ? goChaggu(f.personId!, s.talk ?? s.thread, done) : goTo(f, s, done));
/** Escribirle: por chaggu, con lo que me esté esperando. A quien no está, por donde se habló la última vez. */
function writeTo(f: Folk, place: Place | null, done: () => void = () => {}) {
  const due = f.owed.find((s) => s.via !== 'chaggu' || !s.where), last = due ?? (f.said && !f.said.where ? f.said : null);
  if (onChaggu(f)) return due && inTheirChat(f, due) ? answer(f, due, done) : goChaggu(f.personId!, undefined, done);
  if (last && (last.via !== 'mail' || f.personId)) return goTo(f, last, done);
  if (f.talks[0]) { done(); return navigate(waChatPath(f.talks[0])); }
  if (f.teams[0]) return through(f, 'teams', done);
  openOutsider(f, place);
}
/** Por ese canal, esté donde esté. */
function through(f: Folk, via: Via, done: () => void = () => {}) {
  if (via === 'chaggu') return f.personId && goChaggu(f.personId, undefined, done);
  if (via === 'whatsapp') {
    const x = f.talks[0];
    if (x) return goTo(f, { via, at: '', text: '', where: null, talk: { accountId: x.accountId, jid: x.jid } }, done);
    return f.phones[0] && openWaApp(f.phones[0]);
  }
  if (via === 'teams') {
    // Si no hay chat con esa persona, el grupo donde habló.
    const x = f.teams[0], s = x ? { talk: { accountId: x.accountId, jid: x.jid }, where: null } : f.said?.via === via ? f.said : null;
    return s && goTo(f, { via, at: '', text: '', where: s.where, talk: s.talk }, done);
  }
  if (f.mails[0]) openNewMail({ to: [{ email: f.mails[0], name: f.name, ...(f.personId ? { personId: f.personId } : {}) }], done });
}
const openFolk = (f: Folk, place: Place | null) => {
  const p = f.personId && faceById(client.getState().data!, f.personId);
  if (p) openPersonProfile(p, place?.chat?.id);
  // Desde la ficha de alguien, un colega se abre con lo suyo: esa solo trae los correos de quien se estaba viendo.
  else if (place?.seeds.length && f.mails.length) openSeed({ via: 'mail', addresses: f.mails, name: f.name });
  else openOutsider(f, place);
};
/** Todavía no está en chaggu: se le puede invitar. El buzón de una empresa no es de alguien en particular. */
const guest = (f: Folk) => !f.personId && !f.left && !f.desk;
/** Cuándo se le invitó, por correo o por WhatsApp. undefined: falta, o el enlace que se le mandó ya venció. */
const invitedAt = (f: Folk, mails: ReadonlyMap<string, string>) => [f.invited, ...[...f.mails, ...f.phones].map((x) => mails.get(x))].filter((x) => !!x).sort().at(-1);
/** A cuáles grupos: los de esta pantalla. A quien es de otra empresa no se le mete en esta relación, sino en la suya conmigo. */
const roomsFor = (f: Folk, place: Place | null): string[] => (place?.chats.length && (place.chat || f.ours || !f.firm || !place.co?.org || f.firm.key === place.key) ? place.chats : groupsWith(client.getState().data!, f.firm?.org?.id));
const inviteThem = (f: Folk, place: Place | null) => openInvite({ name: f.name, mails: f.mails, phones: f.phones, orgId: f.firm?.org?.id, by: f.said?.via === 'mail' || !f.talks.length ? 'mail' : 'whatsapp' }, roomsFor(f, place));
const face = (d: BootstrapDTO, f: Folk): PersonDTO => faceById(d, f.personId) ?? { ...stranger(f.name, f.mails[0] ?? f.phones[0] ?? f.key), left: f.left };
/** Qué hace o, si no se sabe, qué es: el buzón de una empresa, o alguien que no está en chaggu. */
const roleText = (f: Folk) => f.role ?? (f.personId ? '' : t(f.desk ? 'ch.desk' : 'pp.outside'));
/** Con qué recordar algo de esa persona: quién es en chaggu, su correo o su número. De Teams a veces solo llega el nombre. */
const marked = (f: Folk) => !!f.personId || f.mails.length + f.phones.length > 0;
const oneOf = (f: Folk): One => ({ who: { personId: f.personId, emails: f.mails, phones: f.phones }, name: f.name, firm: f.firm?.name ?? null, left: f.left });

// ---------- La pantalla ----------
type Filter = 'all' | 'owed' | 'out' | Via;
export function PeopleAround({ id }: { id: string }) {
  const place = usePlace(id), x = useAround(place), { d, folks } = x, [q, setQ] = useState(''), [filter, setFilter] = useState<Filter>('all'), find = useDeferredValue(q), invited = useCanales((s) => s.invited);
  const waiting = useMemo(() => waitingList(folks), [folks]), own = place?.box?.kind === 'own';
  // Los filtros son de la gente de afuera. Al buscar sí salen también los míos.
  const theirs = useMemo(() => (own ? folks : folks.filter((f) => !f.ours)), [folks, own]);
  const out = useMemo(() => theirs.filter((f) => guest(f) && !f.quiet && !invitedAt(f, invited)), [theirs, invited]);
  const shown = useMemo(() => (filter === 'all' ? folks : filter === 'owed' ? waiting.map((w) => w.f) : filter === 'out' ? out : theirs.filter((f) => f.via.has(filter))).filter((f) => finds(f, find)), [folks, theirs, waiting, out, filter, find]);
  const missing = out.length, spaces = place && missing ? [...new Set(inviteGroups(d, place.chats).map((c) => c.workspaceId!))].join() : '';
  useEffect(() => { if (spaces) void loadInvited(spaces.split(',')); }, [spaces]);
  if (!place) return <div className="page"><p className="muted">{t('pp.gone')}</p></div>;
  // En la de una empresa, la cuenta es de su gente; aparte, cuántos más hay de otras en los mismos chats.
  const isHers = (f: Folk) => own || (place.co?.org ? f.firm?.key === `org:${place.co.org.id}` : !place.domains.length || place.domains.includes(f.firm?.key.slice(3) ?? '')), still = theirs.filter((f) => !f.left), hers = theirs.filter(isHers), at = hers.filter((f) => !f.left).length, more = still.length - at, gone = hers.length - at, looking = !!find.trim() || filter !== 'all', main = place.co?.org ? `org:${place.co.org.id}` : place.domains.length ? place.key : null, all = crews(shown, main), count = (v: Via) => still.filter((f) => f.via.has(v)).length, n = waiting.length;
  const chips: [Filter, string, number, ReactNode?][] = [['all', t('pp.all'), 0], ['owed', t('ch.owed'), n], ...(['chaggu', 'whatsapp', 'teams', 'mail'] as const).map((v): [Filter, string, number, ReactNode] => [v, viaName(v), count(v), viaIcon(v, v === 'chaggu' ? 16 : 14)]), ['out', t('pp.toInvite'), missing]];
  // Un enlace para todos es para la gente de esa empresa: entra al grupo de esta relación.
  const many = place.co?.org ? out.filter((f) => f.firm?.key === place.key).length : missing;
  const robots = (x.mail?.data?.threads ?? []).filter((th) => th.auto), reading = !!x.mail?.busy && !x.mail.data, rest = all.reduce((s, c) => s + (c.ours || c.key === main ? 0 : c.list.length), 0);
  return (
    <div className="page pp">
      <header className="pp-head">
        <button type="button" className="icon-btn" aria-label={t('common.back')} title={t('common.back')} onClick={() => (history.length > 1 ? history.back() : navigate('/grupos'))}><Icon name="back" size={20} /></button>
        {place.many.length > 1 ? <CompanyStack list={place.many} size={52} /> : place.co ? <CompanyLogo co={place.co} size={52} radius={15} /> : <span className="pp-mark"><Icon name="people" size={24} /></span>}
        <div className="pp-title">
          <h1>{place.co && !place.chat && !place.domains.length ? <button type="button" title={t('co.view', { name: place.name })} onClick={() => openCompany(place.key)}>{place.name}</button> : place.chat ? <button type="button" onClick={() => navigate(`/c/${place.chat!.id}`)}>{place.name}</button> : place.name}</h1>
          <p><span>{[tn(at, 'cm.person', 'cm.persons'), more > 0 && (more === 1 ? t('pp.moreOne') : t('pp.more', { n: more })), gone > 0 && (gone === 1 ? t('left.countOne') : t('left.count', { n: gone }))].filter(Boolean).map((x, i) => <Fragment key={i}>{i > 0 && ' · '}<span className="pp-nb">{x}</span></Fragment>)}</span>{n > 0 && <b>{waits(n)}</b>}{place.domains.length > 0 && <span className="pp-domains">{place.domains.join(' · ')}</span>}</p>
        </div>
        <label className="pp-find"><Icon name="search" size={17} /><input type="search" value={q} placeholder={t('pp.search')} aria-label={t('pp.search')} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape' && q) { e.stopPropagation(); setQ(''); } }} /></label>
      </header>
      <div className="pp-chips" role="group" aria-label={t('pp.filter')}>
        {chips.filter(([k, , c]) => k === 'all' || k === filter || c > 0).map(([k, label, c, icon]) => <button key={k} type="button" className={`pp-chip ${filter === k ? 'is-on' : ''}`} aria-pressed={filter === k} aria-label={c > 0 ? `${label}: ${c}` : label} title={icon ? label : undefined} onClick={() => setFilter(filter === k ? 'all' : k)}>{icon}<b className={icon ? 'pp-via' : undefined}>{label}</b>{c > 0 && <span>{c}</span>}</button>)}
        {theirOrg(place) && !!x.waBook?.accounts && <button type="button" className="pp-chip pp-add" onClick={() => openAddTheirs(theirOrg(place)!, new Set(folks.filter((f) => f.firm?.org?.id === place.co!.org!.id).flatMap((f) => f.phones.flatMap(waSame))))}><Icon name="plus" size={14} />{t('pp.add')}</button>}
      </div>
      {!looking && n > 0 && <Queue d={d} list={waiting} />}
      {!looking && <StillThere d={d} folks={folks} place={place} />}
      {!looking && theirOrg(place) && !!x.wa?.data?.maybe?.length && <AlsoTheirs org={theirOrg(place)!} list={x.wa.data.maybe} />}
      {filter === 'out' && many > 1 && !!spaces && <div className="pp-all"><ChagguIcon size={30} /><span className="grow"><b>{t('pp.allHow', { n: many })}</b><span>{t('pp.allWhy')}</span></span><button type="button" className="btn small primary" onClick={() => void copyForAll(place.chats)}>{t('add.copyLink')}</button></div>}
      {!!x.chaggu?.error && !x.chaggu.data && <Oops error={x.chaggu.error} retry={x.again} />}
      {!!x.wa?.error && <Oops error={x.wa.error} retry={x.again} />}
      {x.teamsBook?.status === 'reconnect' ? <TeamsAgain /> : !!x.teams?.error && <TeamsOops error={x.teams.error} retry={x.again} />}
      {!!x.mail?.error && <Oops error={x.mail.error} retry={x.again} />}
      {x.mail?.data && <Failed list={x.mail.data} retry={x.again} />}
      {filter === 'owed' ? shown.length > 0 && <Queue d={d} list={waiting.filter((w) => shown.includes(w.f))} all /> : all.map((c) => <CrewRow key={c.key || 'none'} d={d} c={c} place={place} first={c.key === main || (!c.ours && rest <= FEW)} open={looking || all.length === 1} />)}
      {!looking && <Robots list={robots} />}
      {looking && !shown.length && <p className="pp-none">{find.trim() ? t('pp.none', { q: find.trim() }) : t(filter === 'out' ? 'pp.allInvited' : 'pp.noneHere')}</p>}
      <footer className="pp-foot">
        {reading && <p className="ch-sys" role="status">{t('ch.load')}</p>}
        {x.mail?.data?.next && <button type="button" className="btn small" disabled={x.mail.busy} onClick={() => void moreAround(place.key, x.q!)}>{x.mail.busy ? t('common.loading') : t('pp.older')}</button>}
        {x.waBook && !x.waBook.accounts && <Connect kind="whatsapp" text={t('pp.connectWa')} />}
        {d.features?.mail === true && x.book && !x.book.accounts && <Connect kind="mail" text={t('pp.connectMail')} />}
      </footer>
    </div>
  );
}
/** Lo que mandan sus sistemas y su publicidad: no es gente con quien se hable, pero a veces ahí viene la factura. */
function Robots({ list }: { list: readonly MailThreadDTO[] }) {
  const [open, setOpen] = useState(false);
  if (!list.length) return null;
  return (
    <section className="pp-crew"><h2><button type="button" aria-expanded={open} onClick={() => setOpen(!open)}><span className="ch-group-ico"><Icon name="mail" size={15} /></span>{t('pp.robots')}<span>{list.length}</span><Icon name="down" size={16} /></button></h2>
      {open && <div className="ch-threads">{list.map((th) => <ThreadRow key={threadKey(th)} th={th} onOpen={() => openThread(th)} />)}</div>}</section>
  );
}
const waits = (n: number) => (n === 1 ? t('pp.oneWaiting') : t('pp.nWaiting', { n }));
/** Quién está esperando y qué pidió: es lo que uno viene a resolver. Un toque lleva a contestar; el círculo lo da por resuelto. */
const FIRST = 6;
function Queue({ d, list, all: every }: { d: BootstrapDTO; list: ReturnType<typeof waitingList>; all?: boolean }) {
  const [all, setAll] = useState(!!every), some = all || list.length <= FIRST + 1 ? list : list.slice(0, FIRST), row = useRef<HTMLDivElement>(null), moved = useRef(false);
  // En el celular es una fila que se corre de lado. Lo del correo llega después y entra de primero: sin esto, el navegador lo deja escondido a la izquierda.
  useLayoutEffect(() => { if (!moved.current && row.current) row.current.scrollLeft = 0; }, [list]);
  return (
    <section className="pp-wait" aria-labelledby="pp-wait"><h2 id="pp-wait">{t('pp.waiting')}<span>{list.length}</span></h2>
      <div className="pp-queue" ref={row} onTouchMove={() => { moved.current = true; }} onWheel={(e) => { if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) moved.current = true; }}>{some.map(({ f, s, more }) => (
        <article key={f.key} className="pp-due">
          <button type="button" className="pp-due-main" onClick={() => answer(f, s)}>
            <span className="pp-due-top"><Avatar person={face(d, f)} org={null} size={38} /><span className="grow"><b className="ellipsis">{f.name}</b><span className="ellipsis">{f.role ?? f.firm?.name ?? t('pp.outside')}</span></span><span className="pp-when">{viaIcon(s.via, 15, s.thread?.provider)}{ago(s.at)}</span></span>
            {(s.where || more > 0) && <span className="pp-due-where">{s.where && <span className="ellipsis">{s.where}</span>}{more > 0 && <small>{t('pp.moreDue', { n: more })}</small>}</span>}
            <span className="pp-due-text">{flat(s.text) || '…'}</span>
          </button>
          {s.due && <Tick list={dues(f)} name={firstName(f.name)} />}
        </article>))}</div>
      {some.length < list.length && <button type="button" className="link-btn" onClick={() => setAll(true)}>{t('info.seeAll', { n: list.length })}</button>}
    </section>
  );
}
/** Un correo que rebotó o un «ya no trabajo aquí»: se pregunta una vez, con lo que lo hace pensar a la vista. */
function StillThere({ d, folks, place }: { d: BootstrapDTO; folks: readonly Folk[]; place: Place }) {
  const list = folks.flatMap((f) => (f.maybe ? [{ f, hint: f.maybe }] : [])).sort((a, b) => b.hint.at.localeCompare(a.hint.at));
  if (!list.length) return null;
  return (
    <section className="pp-still" aria-labelledby="pp-still"><h2 id="pp-still">{t(list.length === 1 ? 'left.stillOne' : 'left.still')}</h2>
      <div className="pp-asks"><Some list={list} n={3}>{({ f, hint }) => (
        <div key={f.key} className="pp-ask"><button type="button" className="pp-ask-who" onClick={() => openFolk(f, place)}><Avatar person={face(d, f)} org={null} size={38} /><span className="grow"><b className="ellipsis">{f.name}</b><span className="pp-ask-why">{flat(hintText(hint))}</span></span></button><Answer x={oneOf(f)} hint={hint} /></div>)}</Some></div>
    </section>
  );
}
/** La otra empresa de esta pantalla, si es una sola y ya está en chaggu. */
const theirOrg = (place: Place | null): OrganizationDTO | null => (place?.box?.kind === 'company' && place.co?.org && !place.co.org.personId ? place.co.org : null);
/** Digo de qué empresa es alguien (o un grupo) de mi WhatsApp. Queda solo para mí y se puede deshacer. */
function setFirm(org: OrganizationDTO, ref: string, who: string, state: 'in' | 'out', asked = false) {
  const run = setWaOrg(org.id, ref, state), name = shortCompany(org.name);
  toast(t(state === 'out' ? (asked ? 'pp.notPut' : 'pp.takenOut') : ref.includes('@') ? 'pp.putGroup' : 'pp.put', { who, name }), { label: t('ch.undo'), run: () => void run.catch(() => {}).then(() => setWaOrg(org.id, ref, null)).catch(oops) }, 6000);
  run.catch(oops);
}
/** En mi WhatsApp hay alguien guardado con el nombre de esta empresa, o un grupo que se llama como ella: se pregunta una sola vez. */
function AlsoTheirs({ org, list }: { org: OrganizationDTO; list: readonly WaMaybeDTO[] }) {
  return (
    <section className="pp-still" aria-labelledby="pp-also"><h2 id="pp-also">{t(list.length === 1 ? 'pp.alsoOne' : 'pp.also', { name: shortCompany(org.name) })}</h2>
      <div className="pp-asks"><Some list={list} n={3}>{(x) => (
        <div key={x.ref} className="pp-ask"><button type="button" className="pp-ask-who" title={t('pp.seeWa')} onClick={() => navigate(waChatPath(x))}>{x.isGroup ? <span className="ch-group-ico is-wa"><WaIcon size={20} /></span> : <Avatar person={{ id: `w:${x.ref}`, name: x.name, kind: 'human' } as PersonDTO} org={null} size={38} />}
          <span className="grow"><b className="ellipsis">{x.name}</b><span className="pp-ask-why">{[x.isGroup ? (x.participants ? t('pp.waGroupOf', { n: x.participants }) : t('pp.waGroup')) : t('pp.inWa'), ago(x.at)].join(' · ')}</span></span></button>
          <span className="left-ask"><button type="button" className="btn small" onClick={() => setFirm(org, x.ref, x.name, 'in')}>{t('pp.yes')}</button><button type="button" className="btn small ghost" onClick={() => setFirm(org, x.ref, x.name, 'out', true)}>{t('pp.no')}</button></span></div>)}</Some></div>
    </section>
  );
}
/** Alguien de esa empresa que solo me escribe por WhatsApp y no tengo guardado con su nombre. */
const openAddTheirs = (org: OrganizationDTO, have: ReadonlySet<string>) => openDialog((close) => <AddTheirs org={org} have={have} onClose={close} />);
function AddTheirs({ org, have, onClose }: { org: OrganizationDTO; have: ReadonlySet<string>; onClose: () => void }) {
  const name = shortCompany(org.name), [q, setQ] = useState(''), [found, setFound] = useState<WaContactDTO[] | null>(null), text = q.trim(), ask = text || brandOf(org.name).join(' ');
  useEffect(() => {
    if (ask.length < 2) { setFound(null); return; }
    let live = true;
    const wait = setTimeout(() => client.waContacts(ask).then((r) => { if (live) setFound(r); }, () => { if (live) setFound([]); }), text ? 250 : 0);
    return () => { live = false; clearTimeout(wait); };
  }, [ask]);
  const list = (found ?? []).filter((c) => !waSame(c.phone).some((x) => have.has(x)));
  return (
    <Modal title={t('pp.addTitle', { name })} onClose={onClose}>
      <div className="ch-share">
        <p className="hint">{t('pp.addHow')}</p>
        <input className="input" type="search" autoFocus value={q} maxLength={80} placeholder={t('pp.addFind')} aria-label={t('pp.addFind')} onChange={(e) => setQ(e.target.value)} />
        <div className="ch-threads ch-pickable">{list.map((c) => <Reach key={c.phone} icon={<WaIcon size={22} />} title={c.name} text={phoneText(c.phone)} at={c.lastAt} onOpen={() => { setFirm(org, c.phone, c.name, 'in'); onClose(); }} />)}
          {!!text && !!found && !list.length && <p className="info-none">{t('pp.none', { q: text })}</p>}</div>
        <p className="hint"><Icon name="lock" size={14} /> {t('ch.onlyYouSee')}</p>
      </div>
    </Modal>
  );
}
/** De qué empresa es quien solo está en mi WhatsApp: lo digo yo. Si ya se sabe por su correo o por chaggu, no hay nada que decir. */
function firmItem(f: Folk, place: Place | null): MenuItem[] {
  const org = theirOrg(place), is = !!org && f.firm?.org?.id === org.id;
  if (!org || f.personId || f.ours || !f.phones.length || (is ? f.mails.length > 0 : !!f.firm)) return [];
  return [{ label: t(is ? 'pp.notFrom' : 'pp.isFrom', { name: shortCompany(org.name) }), icon: is ? '−' : '+', onSelect: () => { for (const p of f.phones) setFirm(org, p, firstName(f.name), is ? 'out' : 'in'); } }];
}
const asCompany = (c: Crew): Company => ({ key: c.key, name: c.firm!.name, org: c.firm!.org, pending: !c.firm!.org, people: 0 });
/** Hasta cuántas personas de otras empresas salen abiertas de una vez. */
const FEW = 12;
/** Una empresa y su gente. Los míos, y las otras empresas cuando son muchas, empiezan plegados: se ven sus caras y se abren al tocarlos. */
function CrewRow({ d, c, place, first, open: all }: { d: BootstrapDTO; c: Crew; place: Place; /** Empieza abierta. */ first: boolean; open: boolean }) {
  const [picked, setPicked] = useState<boolean | null>(null), [quiet, setQuiet] = useState(false), shown = all || (picked ?? first), more = quiet || all || !c.list.length, mine: OrganizationDTO | undefined = c.ours ? orgById(d, d.me.primaryOrgId) ?? undefined : undefined;
  const logo = c.ours ? mine && <CompanyLogo co={{ key: '', name: mine.name, org: mine, pending: false, people: 0 }} size={26} /> : c.firm && <CompanyLogo co={asCompany(c)} size={26} />, title = c.ours ? t('pp.ours') : c.firm?.name ?? t('pp.noFirm'), n = c.list.length + c.quiet.length || c.gone.length;
  return (
    <section className="pp-crew">
      <h2>{all ? <>{logo}{title}<span>{n}</span></> : <button type="button" aria-expanded={shown} onClick={() => setPicked(!shown)}>{logo}{title}<span>{n}</span>{!shown && <span className="pp-faces" aria-hidden="true">{[...c.list, ...c.quiet, ...c.gone].slice(0, 6).map((f) => <Avatar key={f.key} person={face(d, f)} org={null} size={26} />)}</span>}<Icon name="down" size={16} /></button>}</h2>
      {shown && c.list.length > 0 && <div className="pp-tiles">{c.list.map((f) => <Tile key={f.key} d={d} f={f} place={place} />)}</div>}
      {shown && c.quiet.length > 0 && (more ? <div className="pp-quiet">{c.quiet.map((f) => <button key={f.key} type="button" onClick={() => openFolk(f, place)}><Avatar person={face(d, f)} org={null} size={22} />{f.name}</button>)}</div>
        : <button type="button" className="link-btn pp-more" onClick={() => setQuiet(true)}>{c.quiet.length === 1 ? t('pp.copiedOne') : t('pp.copied', { n: c.quiet.length })}</button>)}
      {shown && c.gone.length > 0 && <div className="pp-gone"><h3>{t('left.gone')}</h3><div>{c.gone.map((f) => <GoneOne key={f.key} d={d} f={f} place={place} />)}</div></div>}
    </section>
  );
}
/** Ya no trabaja ahí: en gris, sin botones para escribirle. Al tocarlo sale todo lo que se habló. */
function GoneOne({ d, f, place }: { d: BootstrapDTO; f: Folk; place: Place }) {
  const s = f.said, menu = (): MenuItem[] => [{ label: t('pp.profile', { name: firstName(f.name) }), icon: '👤', onSelect: () => openFolk(f, place) }, ...(s ? [{ label: t('pp.seeSaid'), icon: '↗', onSelect: () => goTo(f, s) }] : []), ...leftItem(oneOf(f))];
  return <button type="button" className="pp-gone-one" {...menuProps(menu)} onClick={() => openFolk(f, place)}><Avatar person={face(d, f)} org={null} size={34} /><span className="grow"><b className="ellipsis">{f.name}</b><span className="ellipsis">{[f.role, s && ago(s.at)].filter(Boolean).join(' · ') || t('left.short')}</span></span></button>;
}
const VIAS: Via[] = ['chaggu', 'whatsapp', 'teams', 'mail'];
/** Alguien: su cara, qué hace, lo último que dijo y por dónde se le escribe. */
function Tile({ d, f, place }: { d: BootstrapDTO; f: Folk; place: Place }) {
  const s = f.said, name = firstName(f.name), role = roleText(f), owed = f.owed.length > 0, done = dues(f), out = guest(f), sent = useCanales((st) => (out ? invitedAt(f, st.invited) : undefined)), menu = (): MenuItem[] => [
    { label: t('co.write', { name }), icon: '✎', onSelect: () => writeTo(f, place) }, ...(out ? [{ label: t('iv.title', { name }), icon: '＋', onSelect: () => inviteThem(f, place) }] : []), { label: t('pp.profile', { name }), icon: '👤', onSelect: () => openFolk(f, place) },
    ...(s ? [{ label: t('pp.seeSaid'), icon: '↗', onSelect: () => goTo(f, s) }] : []), ...(done.length ? [{ label: t('ch.done'), icon: '✓', onSelect: () => resolve(done, name) }] : []),
    ...(f.personId ? [] : [{ label: t('pp.known'), icon: '=', onSelect: () => openWho(f, place) }]), ...firmItem(f, place), ...(marked(f) ? [{ divider: true }, ...leftItem(oneOf(f))] : [])];
  return (
    <article className={`pp-tile ${out ? 'is-out' : ''}`} {...menuProps(menu)}>
      <button type="button" className="pp-face" aria-label={t('pp.profile', { name: f.name })} title={t('pp.profile', { name })} onClick={() => openFolk(f, place)}><Avatar person={face(d, f)} org={null} size={46} /></button>
      <button type="button" className="pp-name" title={t('co.write', { name })} onClick={() => writeTo(f, place)}><b>{f.name}</b><span>{role && <span className="ellipsis">{role}</span>}{s && <time className={owed ? 'is-owed' : ''} dateTime={s.at} title={owed ? t('ch.owed') : undefined}>{ago(s.at)}</time>}</span></button>
      {s ? <button type="button" className="pp-said" title={t('pp.seeSaid')} onClick={() => goTo(f, s)}>{flat(s.text) || '…'}</button> : <span className="pp-said is-none">{t('pp.quiet')}</span>}
      <span className="pp-vias"><small className="ellipsis">{s && (s.where ? t('pp.in', { where: s.where }) : t('pp.toYou'))}</small>
        {out && <button type="button" className={`pp-invite ${sent ? 'is-sent' : ''}`} title={sent ? t('pp.sentAt', { when: ago(sent) }) : t('iv.title', { name })} onClick={() => inviteThem(f, place)}>{sent ? t('pp.sent') : t('pp.invite')}</button>}
        {VIAS.filter((v) => f.via.has(v)).map((v) => { const label = `${viaName(v)}: ${t('co.write', { name: f.name })}`; return <button key={v} type="button" className={`icon-btn ${s?.via === v ? 'is-last' : ''}`} aria-label={label} title={viaName(v)} onClick={() => through(f, v)}>{viaIcon(v, 16)}</button>; })}</span>
    </article>
  );
}

// ---------- Alguien que no está en chaggu ----------
export const openOutsider = (f: Folk, place: Place | null) => openCard((close) => <Modal title={t('info.person')} onClose={close} className="card-modal"><Outsider start={f} place={place} onClose={close} /></Modal>);
/**
 * La ficha de quien escribió un correo o venía en copia. Si ya se sabe quién es en chaggu, la suya de siempre; si no, una con lo que se
 * sabe de esa persona. `about`: el hilo desde donde se abre; ahí se ve si ya había aparecido con otra dirección, y qué ha hecho en él.
 */
export function openMailPerson(p: MailAddressDTO, about?: ThreadRef) {
  const d = client.getState().data!, { book, threads } = canales(), th = about && threads[threadKey(about)]?.data, same = th ? sidesOf(d, book, th).flatMap((s) => s.list).find((x) => x.emails.includes(p.email)) : undefined;
  const known = faceById(d, personOf(book, p.email) ?? same?.personId);
  if (known) return known.id === d.me.id ? undefined : openPersonProfile(known);
  openSeed({ via: 'mail', addresses: same ? [...same.emails].reverse() : [p.email], name: same?.name ?? p.name }, about);
}
/** Lo mismo desde un grupo de WhatsApp, por su número. */
export function openWaPerson(phone: string, name: string) {
  const d = client.getState().data!, near = waSame(phone), known = faceById(d, canales().book?.contacts.find((c) => c.channel === 'whatsapp' && !!c.personId && near.includes(c.address))?.personId);
  if (known) return known.id === d.me.id ? undefined : openPersonProfile(known);
  openSeed({ via: 'whatsapp', addresses: [phone], name });
}
const openSeed = (seed: Seed, about?: ThreadRef) => openCard((close) => <Modal title={t('info.person')} onClose={close} className="card-modal"><Newcomer seed={seed} about={about} onClose={close} /></Modal>);
function Newcomer({ seed, about, onClose }: { seed: Seed; about?: ThreadRef; onClose: () => void }) {
  const d = useClient((s) => s.data)!, contacts = useCanales((s) => s.book?.contacts), emails = mailsOfSeeds([seed], contacts), name = seed.name || seed.addresses[0]!;
  const place = useMemo((): Place => ({ ...ONLY, key: `${seed.via}:${seed.addresses[0]}`, name, co: null, many: [], box: null, chat: null, people: [], chats: [], orgs: [], seeds: [seed], emails }), [seed, emails.join()]);
  const start = useMemo(() => gather(d, { people: [], chats: [], seeds: [seed] }, { book: contacts }, WORDS(d))[0]!, [seed]);
  return <Outsider start={start} place={place} about={about} onClose={onClose} />;
}
function Outsider({ start, place, about, onClose }: { start: Folk; place: Place | null; about?: ThreadRef; onClose: () => void }) {
  // Se lee de nuevo mientras está abierta: puede llegar algo suyo, agregársele un número o bloquearse su chat.
  const { d, folks, wa, mail } = useAround(place), marks = useCanales((s) => s.marks), both = (a: string[], b: string[]) => a.some((x) => b.includes(x));
  const f = folks.find((y) => y.key === start.key) ?? folks.find((y) => !y.personId && (both(y.mails, start.mails) || both(y.phones, start.phones))) ?? start;
  const name = firstName(f.name), who = { emails: f.mails, phones: f.phones }, mark = marks ? markOf(marks, who) : null, [firstMail] = f.mails, [phone] = f.phones, mailOn = d.features?.mail === true;
  const owner: Owner = { id: null, name: f.name, orgId: f.firm?.org?.id ?? null, outside: f.key, mails: f.mails, phones: f.phones };
  const x: One = { who, name: f.name, firm: f.firm?.name ?? null, left: mark?.state === 'gone' ? { at: mark.at, by: 'me' } : null };
  const hint = f.maybe && (!mark || f.maybe.at > mark.at) ? f.maybe : hintOf([], (mail?.data?.bounced ?? []).filter((b) => f.mails.includes(b.email)), mark);
  const threads = (mail?.data?.threads ?? []).filter((th) => th.people.some((p) => f.mails.includes(p.email)) || (th.last.from && f.mails.includes(th.last.from.email)));
  // Su cargo y su teléfono vienen en su firma: si no se sabe, se lee el último correo suyo, una sola vez.
  const wrote = !f.sign && f.said?.via === 'mail' ? f.said.thread : undefined;
  useEffect(() => { if (wrote) void loadThread(wrote); }, [wrote && threadKey(wrote)]);
  const mates = colleagues(folks, f), firmKey = f.firm && (f.firm.org ? f.firm.key : `at:${[...new Set([f, ...mates].flatMap((y) => (y.firm && !y.firm.org ? [y.firm.key.slice(3)] : [])))].join()}`);
  // Desde la página de esa empresa ya se está viendo a toda su gente.
  const onTheirs = !!firmKey && (place?.key === firmKey || !!place?.domains.includes(f.firm!.key.slice(3)));
  const sent = useCanales((s) => invitedAt(f, s.invited)), savable = !f.key.startsWith('t:'); // Sin un correo o un número no hay a nombre de quién guardar otro.
  const talkOf = (n: string) => f.talks.find((y) => y.phone && waSame(n).includes(y.phone)), openChat = (n: string) => { const talk = talkOf(n); if (talk) { onClose(); navigate(waChatPath(talk)); } else openWaApp(n); };
  // Lo que yo le agregué se puede quitar; la dirección por la que se le conoce, no: es quien es.
  const more = (channel: Kind, address: string) => (): MenuItem[] => {
    const c = f.saved.find((y) => y.channel === channel && y.address === address);
    return [{ label: t(channel === 'mail' ? 'common.copy' : 'ch.copyPhone'), icon: '⧉', onSelect: () => void copyText(channel === 'mail' ? address : phoneText(address)).then(() => toast(t('ch.copied'), undefined, 1500)) },
      ...(c ? [{ divider: true }, { label: t('ch.notTheirs', { name }), icon: '×', danger: true, onSelect: () => void changed(client.removeMailContact(c.id)).catch(oops) }] : [])];
  };
  return (
    <div className="info">
      <div className="info-hero"><span className="info-photo"><Avatar person={{ ...face(d, f), left: x.left }} org={null} size={92} /></span><div className="info-name">{f.name}</div><div className="info-sub">{[f.role, f.firm?.name, t(f.desk ? 'ch.desk' : 'pp.outside')].filter(Boolean).join(' · ')}</div></div>
      {about && <InThread r={about} emails={f.mails} />}
      <LeftNote x={x} hint={hint} />
      <Actions items={[
        // Lo primero es que entre a chaggu; mientras tanto, se le escribe por donde está. Si falta el dato, el botón lleva a donde se pone.
        !x.left && !f.desk && { icon: <ChagguIcon size={22} />, label: t('pp.invite'), main: true, onClick: () => inviteThem(f, place) },
        savable && { icon: <WaIcon size={20} />, label: 'WhatsApp', main: (!!x.left || f.desk) && !!phone, onClick: (el) => (phone ? openChat(f.talks[0]?.phone ?? phone) : askFor(owner, 'whatsapp', el)) },
        f.via.has('teams') && { icon: <TeamsIcon size={20} />, label: 'Teams', onClick: () => through(f, 'teams') },
        savable && mailOn && { icon: 'mail', label: t('ch.mail'), main: (!!x.left || f.desk) && !phone, onClick: (el) => (firstMail ? openNewMail({ to: [{ email: firstMail, name: f.name }] }) : askFor(owner, 'mail', el)) },
      ]} />
      {!!sent && !x.left && <p className="info-none pp-sent">{t('pp.sentAt', { when: ago(sent) })}</p>}
      {f.teams.length > 0 && <Section title="Teams">{f.teams.map((x) => <Reach key={talkKey(x)} icon={<TeamsIcon size={24} />} title={x.owner?.email ?? x.name} text={talkLast(x)} at={x.last?.at} owed={x.owed} unread={x.unread > 0} onOpen={() => openTalk({ accountId: x.accountId, jid: x.jid, name: f.name, isGroup: false }, sideFor(f))} menu={() => openInTeams(x)} />)}</Section>}
      {savable && <Section title="WhatsApp">
        {f.phones.map((n) => { const talk = talkOf(n); return <Reach key={n} icon={<WaIcon size={24} />} title={phoneText(n)} text={talk ? talkLast(talk) : t('ch.openBy', { by: 'WhatsApp' })} at={talk?.last?.at} owed={talk?.owed} unread={talk?.unread} onOpen={() => openChat(n)} menu={more('whatsapp', n)} />; })}
        <FromSign p={owner} emails={f.mails} have={f.phones} mine={wa?.data?.accounts.map((a) => a.phone)} />
        <AddRow p={owner} kind="whatsapp" first={!phone} mine={wa?.data?.accounts.map((a) => a.phone)} />
      </Section>}
      {savable && mailOn && <Section title={t('ch.mail')}>
        {f.mails.map((n) => <Reach key={n} icon={<span className="ch-group-ico"><Icon name="mail" size={17} /></span>} title={n} hint={t('ch.writeMail')} onOpen={() => openNewMail({ to: [{ email: n, name: f.name }] })} menu={more('mail', n)} />)}
        <Some list={threads} n={5}>{(th) => <ThreadRow key={threadKey(th)} th={th} slim onOpen={() => openThread(th)} />}</Some>
        <AddRow p={owner} kind="mail" first={!firstMail} />
      </Section>}
      {f.firm && (mates.length > 0 || !onTheirs) && <Section title={mates.length ? t('pp.moreOf', { name: f.firm.name }) : f.firm.name} n={mates.length > 1 ? mates.length : undefined}>
        {mates.length > 0 && <div className="pp-quiet pp-mates">{mates.slice(0, 8).map((y) => <button key={y.key} type="button" title={t('pp.profile', { name: y.name })} onClick={() => openFolk(y, place)}><Avatar person={face(d, y)} org={null} size={22} />{y.name}</button>)}</div>}
        {!onTheirs && <Line icon="people" label={t('ch.allTheirs')} value={mates.length ? undefined : t('pp.moreHow')} onClick={() => openTheirPeople(firmKey!)} />}
      </Section>}
      <Section title={t('pp.about', { name })}>
        <Line icon="link" label={t('pp.isKnown', { name })} onClick={() => openWho(f, place, onClose)} />
        {firmItem(f, place).map((i) => <Line key={i.label} icon="company" label={i.label!} onClick={() => { i.onSelect?.(); onClose(); }} />)}
        {!x.left && !hint && marked(f) && leftItem(x).map((i) => <Line key={i.label} icon="leave" label={i.label!} onClick={() => i.onSelect?.()} />)}
      </Section>
    </div>
  );
}
/** Con quién más trabaja, de quienes salen en sus correos. Quien ya se fue no cuenta. */
function colleagues(folks: readonly Folk[], f: Folk): Folk[] {
  if (!f.firm || f.ours) return [];
  const of = sameFirm(folks), key = of(f.firm);
  return folks.filter((y) => y !== f && !y.ours && !y.left && !!y.firm && of(y.firm) === key).sort((a, b) => Number(a.desk) - Number(b.desk));
}
/** Qué ha hecho en el correo desde donde se abrió su ficha y, si ahora escribe desde otro dominio, que hay que confirmarlo. */
function InThread({ r, emails }: { r: ThreadRef; emails: readonly string[] }) {
  const real = useReal(r), th = useCanales((s) => s.threads[threadKey(real)]?.data);
  if (!th || !th.people.some((p) => emails.includes(p.email))) return null;
  const part = partOf(th, emails), moved = movedText(part);
  return <div className="pp-inthis"><p><Icon name="mail" size={14} /> {t('ch.inThis')}: {lowFirst(factsOf(th, part).join(' · '))}</p>{moved && <p className="ch-moved">{moved} {t('ch.movedCare')}</p>}</div>;
}
const lowFirst = (s: string) => s.slice(0, 1).toLowerCase() + s.slice(1);
/** Un hilo suelto, para leerlo y contestarlo sin salir de donde uno está. */
export const openThread = (r: ThreadRef) => openCard((close) => <ThreadCard r={r} onClose={close} />);
function ThreadCard({ r: given, onClose }: { r: ThreadRef; onClose: () => void }) {
  const r = useReal(given), one = useCanales((s) => s.threads[threadKey(r)]?.data);
  useEffect(() => { void loadThread(r); }, [threadKey(r)]);
  return <Modal title={one ? subjectOf(one.subject) : t('ch.mail')} onClose={onClose} className="card-modal pp-thread" actions={<Crowd r={r} />}><ThreadPane r={r} /></Modal>;
}
/** Lo mismo con un chat de Teams: el de quien no está en chaggu, o un grupo en común. */
export const openTalk = (r: TalkRef & { name: string; isGroup: boolean }, side?: (close: () => void) => ReactNode) => openCard((close) => <Modal title={r.name} onClose={close} className="card-modal pp-thread"><TalkPane r={r} side={side?.(close)} /></Modal>);
/** Junto a la caja de Teams: pasar la conversación a chaggu o, si esa persona no está, invitarla. */
const sideFor = (f: Folk) => (close: () => void) => (onChaggu(f) ? <ToChaggu onClick={() => goChaggu(f.personId!, undefined, close)} /> : guest(f) ? <button type="button" className="ch-go is-chaggu" onClick={() => inviteThem(f, null)}><ChagguIcon size={16} /><span>{t('ch.invite')}</span></button> : null);
/** «Ya está en chaggu»: la misma persona escribe desde otro correo, otro número u otra cuenta de Teams. Queda en su ficha, solo para mí. */
const openWho = (f: Folk, place: Place | null, then: () => void = () => {}) => openDialog((close) => <Who f={f} place={place} onClose={close} then={then} />);
function Who({ f, place, onClose, then }: { f: Folk; place: Place | null; onClose: () => void; then: () => void }) {
  const d = useClient((s) => s.data)!, [q, setQ] = useState(''), [busy, setBusy] = useState(false), fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase(), near = new Set(place?.people ?? []);
  const list = d.people.filter((p) => p.kind !== 'agent' && p.id !== d.me.id && fold(p.name).includes(fold(q.trim()))).sort((a, b) => Number(near.has(b.id)) - Number(near.has(a.id)) || a.name.localeCompare(b.name)).slice(0, 30);
  const pick = (p: PersonDTO) => {
    if (busy) return;
    setBusy(true);
    changed(Promise.all([...f.mails.map((address) => client.saveMailContact({ personId: p.id, address })), ...f.phones.map((x) => client.saveMailContact({ personId: p.id, channel: 'whatsapp', address: `+${x}` })), ...f.accounts.map((id) => client.setTeamsOwner(p.id, { id, yes: true }))]))
      .then(() => { toast(t('pp.joined')); onClose(); then(); }).catch((e) => { oops(e); setBusy(false); });
  };
  return (
    <Modal title={t('pp.whoIs', { name: firstName(f.name) })} onClose={onClose}>
      <div className="ch-share">
        <p className="hint">{t('pp.whoHow')}</p>
        <input className="input" type="search" autoFocus value={q} placeholder={t('pp.find')} aria-label={t('pp.find')} onChange={(e) => setQ(e.target.value)} />
        <div className="ch-threads ch-pickable">{list.map((p) => <button key={p.id} type="button" className="info-line" disabled={busy} onClick={() => pick(p)}><Avatar person={p} org={null} size={34} /><span className="grow"><span className="info-label ellipsis">{p.name}</span><span className="info-value ellipsis">{orgById(d, p.orgId)?.name ?? ''}</span></span></button>)}
          {!list.length && <p className="info-none">{t('pp.none', { q: q.trim() })}</p>}</div>
      </div>
    </Modal>
  );
}

// ---------- En la ficha de una empresa ----------
/** Lo automático no se mezcla con lo que escribe su gente: un renglón que dice cuánto hay y, al tocarlo, sale. */
function RobotRows({ list }: { list: readonly MailThreadDTO[] }) {
  const [open, setOpen] = useState(false);
  if (!list.length) return null;
  return <><button type="button" className="info-more" aria-expanded={open} onClick={() => setOpen(!open)}>{t('pp.robots')} · {list.length}</button>{open && list.map((th) => <ThreadRow key={threadKey(th)} th={th} slim onOpen={() => openThread(th)} />)}</>;
}
/** Lo que se habla con toda su gente, sin ir uno por uno: primero lo que falta por responder. */
export function FirmChannels({ id, onClose }: { id: string; onClose: () => void }) {
  const place = usePlace(id), x = useAround(place), waiting = useMemo(() => waitingList(x.folks), [x.folks]);
  if (!place || place.box?.kind === 'own') return null;
  const name = shortCompany(place.name), read = x.mail?.data?.threads ?? [], threads = read.filter((th) => !th.auto), robots = read.filter((th) => th.auto), ours = new Set(x.folks.filter((f) => f.ours).map((f) => f.personId)), chats = (all: { chats: WaTalkDTO[]; groups: WaTalkDTO[] } | null | undefined) => [...(all?.chats ?? []), ...(all?.groups ?? [])].filter((y) => y.last && !(y.personId && ours.has(y.personId))).sort((a, b) => b.last!.at.localeCompare(a.last!.at)), talks = chats(x.wa?.data), there = chats(x.teams?.data), see = () => { onClose(); navigate(peoplePath(id)); };
  // Las caras y la cuenta son de esa empresa; quienes comparten sus grupos desde otra se ven adentro.
  const here = x.folks.filter((f) => !f.ours && !f.left && (!place.co?.org || f.firm?.key === place.key)), n = here.length;
  return <>
    <section className="info-sec"><div className="info-box"><button type="button" className="pp-gate" onClick={see}>
      <span className="pp-faces">{here.slice(0, 5).map((f) => <Avatar key={f.key} person={face(x.d, f)} org={null} size={34} />)}</span>
      <span className="grow"><b>{t('pp.title', { name })}</b><span>{n ? `${tn(n, 'cm.person', 'cm.persons')} · ${waiting.length ? waits(waiting.length) : t('pp.openHow')}` : t('pp.openHow')}</span></span><Icon name="next" size={18} /></button></div></section>
    {waiting.length > 0 && <Section title={t('pp.waiting')} n={waiting.length}><Some list={waiting} n={3}>{({ f, s }) => <DueRow key={f.key} icon={<>{viaIcon(s.via, 18, s.thread?.provider)}</>} name={firstName(f.name)} showName where={s.where ?? viaName(s.via)} at={s.at} text={s.text} due={s.due} go={() => answer(f, s, onClose)} />}</Some></Section>}
    {x.d.features?.mail === true && <Section title={t('ch.mail')} n={threads.length > 1 && !x.mail?.data?.next ? threads.length : undefined}>
      {x.book && !x.book.accounts ? <Connect kind="mail" /> : <>
        {!!x.mail?.error && <Oops error={x.mail.error} retry={x.again} />}
        {x.mail?.data && <Failed list={x.mail.data} retry={x.again} />}
        {!x.mail?.data && !x.mail?.error && <div className="info-wait" role="status" aria-label={t('ch.load')}><i /><i /></div>}
        <Some list={[...threads].sort((a, b) => Number(b.owed) - Number(a.owed))} n={4}>{(th) => <ThreadRow key={threadKey(th)} th={th} slim onOpen={() => openThread(th)} />}</Some>
        <RobotRows list={robots} />
        {x.mail?.data && !threads.length && !robots.length && !x.mail.data.failed.length && <div className="info-none">{t('pp.noMails', { name })}</div>}
      </>}</Section>}
    <Section title="WhatsApp" n={talks.length > 1 ? talks.length : undefined}>
      {x.waBook && !x.waBook.accounts ? <Connect kind="whatsapp" /> : <>
        {!!x.wa?.error && <Oops error={x.wa.error} retry={x.again} />}
        {!x.wa?.data && !x.wa?.error && <div className="info-wait" role="status" aria-label={t('common.loading')}><i /><i /></div>}
        <Some list={talks} n={4}>{(y) => <Reach key={talkKey(y)} icon={y.isGroup ? <span className="ch-group-ico"><Icon name="people" size={17} /></span> : <WaIcon size={24} />} title={personById(x.d, y.personId)?.name ?? y.name} text={talkLast(y)} at={y.last?.at} owed={y.owed} unread={y.unread} onOpen={() => { onClose(); navigate(waChatPath(y)); }} />}</Some>
        {x.wa?.data && !talks.length && <Line icon="people" label={t('pp.nothing', { name })} />}
      </>}</Section>
    {there.length > 0 && <Section title="Teams" n={there.length > 1 ? there.length : undefined}><Some list={there} n={4}>{(y) => <Reach key={talkKey(y)} icon={y.isGroup ? <span className="ch-group-ico"><Icon name="people" size={17} /></span> : <TeamsIcon size={24} />} title={personById(x.d, y.personId)?.name ?? y.name} text={talkLast(y)} at={y.last?.at} owed={y.owed} unread={y.unread > 0} onOpen={() => openTalk(y)} menu={() => openInTeams(y)} />}</Some></Section>}
  </>;
}
