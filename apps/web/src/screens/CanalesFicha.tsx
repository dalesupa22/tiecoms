/**
 * WhatsApp, Teams y correo en las fichas (CH140, docs/WHATSAPP.md › Con quién hablo, docs/TEAMS.md y docs/CORREO.md › Hilos como chat): por
 * dónde se habla con alguien o con un grupo, lo último que se dijo y lo que espera respuesta. Un toque lleva a escribir ahí mismo.
 * Agregar un número o un correo se hace en la misma ficha, sin ventanas: la casilla está donde falta el dato (add-contact.ts).
 * Nunca se esconde en silencio: si falta conectar una cuenta, si está cargando o si no se pudo, se dice y se ofrece qué hacer. Teams es la
 * excepción: lo usan pocos, así que solo sale a quien lo tiene conectado.
 */
import { createContext, useContext, useEffect, useMemo, useRef, useState, type FormEvent, type ReactElement, type ReactNode } from 'react';
import { emailDomain, isPersonalDomain, markOf, phoneCountry, phoneText, waSame, type BootstrapDTO, type ConversationDTO, type MailProvider, type PersonDTO, type WaChatDTO, type WaContactDTO, type WaTalkDTO } from '@tiecoms/contracts';
import { openDialog } from '../actions.tsx';
import { isTheirs, likely, offersOf, signPhones, type Kind, type Offer, type Owner } from '../add-contact.ts';
import { client, useClient } from '../app-client.ts';
import { onYes } from '../asking.tsx';
import { canales, changed, enough, hasMail, justSent, lastWith, listKey, loadBook, loadList, loadMarks, loadMaybe, loadSaid, loadTeams, loadTeamsBook, loadWa, loadWaBook, mailOf, openTab, phoneLines, settleMaybe, signsRead, talkKey, threadKey, useCanales, withoutMail, type Due, type PhoneLine, type Staged, type TalkRef, type ThreadRef } from '../canales.ts';
import { namesIn, type Addr } from '../correo-nuevo.ts';
import { goChaggu, goTab } from '../direct.ts';
import { hintOf, signOf, type Hint } from '../gente.ts';
import { attachmentSummaryText, errorText, locale, t } from '../i18n.ts';
import { Icon } from '../icons.tsx';
import { goneSays, useGoneAmong } from '../left-ui.tsx';
import { holding } from '../leaving.ts';
import { ChagguIcon, ProviderIcon, TeamsIcon, WaIcon } from '../mail-bits.tsx';
import { copyText, menuProps, toast, type MenuItem } from '../menu.tsx';
import { navigate, onScreen } from '../router.ts';
import { Modal, conversationTitle, personById, previewText } from '../ui.tsx';
import { captureWaPrivacy, guardWaMenu } from '../wa-privacy-ui.tsx';
import { Failed, Oops, Owed, TeamsAgain, TeamsOops, ThreadRow, Tick, ago, firstName, flat, linkTalk, openInTeams, openWaApp, short, subjectOf, talkLast, talkSub, talkTitle, useList, useTeamsOf, useWaOf } from './Canales.tsx';
import { AddressRow, FileTray, openPreview, takesFiles, useFiles, useKnownMails } from './Escribir.tsx';
import { Line, Section, Some, under, type ActionItem } from './Info.tsx';
import { openMailLink, openTalk, openThread } from '../later.tsx';
import { waChatPath } from './WaInbox.tsx';

const oops = (e: unknown) => toast(errorText(e));
/** Se está de paso por este chat: todavía no se le pide nada a WhatsApp ni al correo. Lo que ya se trajo se ve igual. */
export const Passing = createContext(false);
export const Wait = () => <div className="info-wait" role="status" aria-label={t('common.loading')}><i /><i /></div>;
export function Connect({ kind, text }: { kind: 'mail' | 'whatsapp'; text?: string }) {
  const mail = kind === 'mail';
  return <div className="ch-note is-connect">{mail ? <Icon name="mail" size={18} /> : <WaIcon size={18} />}<span className="grow">{text ?? t(mail ? 'ch.connect' : 'ch.waConnect')}</span><button type="button" className="btn small primary" onClick={() => navigate(mail ? '/correo' : '/whatsapp')}>{t(mail ? 'ch.connectGo' : 'ch.waConnectGo')}</button></div>;
}

/** Un número, un correo o un chat: por dónde es, lo último que se dijo y cuándo. */
export function Reach({ icon, title, tag, text, at, owed, unread, hint, onOpen, menu }: { icon: ReactNode; title: string; tag?: string; text?: string; at?: string | null; owed?: unknown; /** Cuántos sin leer, o solo que hay (Teams no dice cuántos). */ unread?: number | boolean; hint?: string; onOpen: () => void; menu?: () => MenuItem[] }) {
  return (
    <div className="ch-reach" {...(menu ? menuProps(menu) : {})}>
      <button type="button" className="ch-reach-main" title={hint} onClick={onOpen}>
        {icon}
        <span className="grow">
          <span className="ch-l1"><b className="ellipsis">{title}</b>{at && <small className="ch-at">{short(at)}</small>}</span>
          {(!!tag || !!text || !!owed || !!unread) && <span className="ch-l2"><span className="ellipsis muted">{tag && <span className="ch-tag">{tag}</span>}{tag && text && ' · '}{text}</span>{owed ? <Owed /> : unread === true ? <i className="ch-dot" role="img" aria-label={t('ch.unread')} title={t('ch.unread')} /> : !!unread && <span className="ch-count">{unread > 99 ? '99+' : unread}</span>}</span>}
        </span>
      </button>
      {menu && <button type="button" className="icon-btn member-more" aria-label={`${t('ch.moreMenu')}: ${title}`} onClick={(e) => under(e.currentTarget, menu())}><Icon name="more" size={18} /></button>}
    </div>
  );
}
const labelOf = (x: 'work' | 'personal') => t(`ch.${x}`);
/** Lo que alguien escribió en chaggu, en un renglón: también si solo mandó archivos. */
export const saidText = (x: { body: string | null; attachments?: Parameters<typeof attachmentSummaryText>[0] | null }) => [x.attachments?.count ? attachmentSummaryText(x.attachments) : '', previewText(x.body) ?? ''].filter(Boolean).join(' · ');

// ---------- Escribirle, desde los botones de arriba ----------
const openLine = (p: PersonDTO, x: PhoneLine, onClose: () => void) => (x.talk ? goTab(p.id, 'whatsapp', x.talk, onClose) : x.number && openWaApp(x.number.address));
const lineName = (x: PhoneLine) => (x.number ? phoneText(x.number.address) : x.talk!.name);
/** De qué es ese número, si tiene varios. Con cuál de mis cuentas se hablan solo hace falta si el mismo número está en dos. */
const lineTag = (x: PhoneLine, all: readonly PhoneLine[]) => [x.number && all.some((y) => y.number !== x.number) && labelOf(x.number.label), x.talk && x.number && all.filter((y) => y.number === x.number).length > 1 && t('ch.inMine', { account: x.talk.accountLabel })].filter(Boolean).join(' · ');
/** WhatsApp y Correo, después de chaggu: hacen lo que se pueda con lo que ya se sabe, y si falta el dato llevan a la casilla donde se pone. Teams, solo si ya hablamos por ahí. */
export function useWriteTo(p: PersonDTO, onClose: () => void, off: boolean): ActionItem[] {
  const w = useWaOf(listKey('person', p.id))?.data, book = useCanales((s) => s.book), mailOn = useClient((s) => s.data?.features?.mail === true), teams = useCanales((s) => s.teamsBook?.status === 'active' && s.teamsBook.people.includes(p.id));
  if (off) return [];
  const lines = w ? phoneLines(w) : [], mails = (book?.contacts ?? []).filter((c) => c.channel === 'mail' && c.personId === p.id);
  const whatsapp = (el: HTMLElement) => {
    if (lines.length === 1) return openLine(p, lines[0]!, onClose);
    if (lines.length) return under(el, lines.map((x) => ({ label: [lineName(x), lineTag(x, lines)].filter(Boolean).join(' · '), icon: '✆', hint: x.talk?.last ? short(x.talk.last.at) : undefined, onSelect: () => openLine(p, x, onClose) })));
    return askFor(p, 'whatsapp', el);
  };
  return [{ icon: <WaIcon size={20} />, label: 'WhatsApp', onClick: whatsapp },
    ...(teams ? [{ icon: <TeamsIcon size={20} />, label: 'Teams', onClick: () => goTab(p.id, 'teams', undefined, onClose) }] : []),
    ...(mailOn ? [{ icon: 'mail' as const, label: t('ch.mail'), onClick: (el: HTMLElement) => (mails.length ? openNewMail({ to: [mailOf({ people: [p] }, book, p.id)!], done: onClose }) : askFor(p, 'mail', el)) }] : [])];
}

// ---------- La ficha de una persona ----------
export function PersonChannels({ p, onClose }: { p: PersonDTO; onClose: () => void }) {
  return <><Waiting p={p} onClose={onClose} /><WhatsAppBox p={p} onClose={onClose} /><TeamsBox p={p} onClose={onClose} /><MailBox p={p} onClose={onClose} /></>;
}
/** Lo que hace pensar que ya no trabaja en su empresa, con lo que su ficha ya trajo de cada canal. */
export function useHint(p: PersonDTO): Hint | null {
  const key = listKey('person', p.id), said = useCanales((s) => s.said[key])?.data?.[0]?.said, w = useWaOf(key)?.data, tm = useTeamsOf(key)?.data, list = useList(key)?.data, book = useCanales((s) => s.book), marks = useCanales((s) => s.marks);
  useEffect(() => { void loadMarks(); }, []);
  return useMemo(() => {
    if (p.left) return null;
    const mine = new Set((book?.contacts ?? []).filter((c) => c.channel === 'mail' && c.personId === p.id).map((c) => c.address));
    return hintOf([...(said ? [{ at: said.createdAt, text: saidText(said) }] : []), ...[...(w?.chats ?? []), ...(tm?.chats ?? [])].flatMap((x) => (x.heard ? [x.heard] : [])), ...(list?.threads ?? []).flatMap((th) => (th.last.from && mine.has(th.last.from.email) ? [{ at: th.last.at, text: th.last.snippet }] : []))],
      (list?.bounced ?? []).filter((b) => mine.has(b.email)), marks && markOf(marks, { personId: p.id }));
  }, [p, said, w, tm, list, book, marks]);
}
interface Row { key: string; icon: ReactElement; at: string; text: string; where: string; due?: Due; go: () => void }
/** Lo que espera respuesta mía, sin importar por dónde llegó. Si no hay nada, no sale. */
function Waiting({ p, onClose }: { p: PersonDTO; onClose: () => void }) {
  const d = useClient((s) => s.data)!, key = listKey('person', p.id), w = useWaOf(key)?.data, tm = useTeamsOf(key)?.data, list = useList(key)?.data, said = useCanales((s) => s.said[key])?.data?.[0];
  const passing = useContext(Passing);
  useEffect(() => { if (!passing) loadSaid(key, { people: [p.id] }); }, [key, passing]);
  const all = useMemo(() => {
    const out: Row[] = [], reply = (via: 'whatsapp' | 'teams' | 'mail', x: TalkRef | ThreadRef) => () => (p.left?.by === 'company' ? goTab(p.id, via, x, onClose) : goChaggu(p.id, x, onClose)), chat = (id: string) => () => { onClose(); openTab(id, 'chaggu'); navigate(`/c/${id}`); }, asked = new Set<string>(), gone = p.left?.at ?? '';
    for (const c of d.conversations) for (const a of c.asks ?? []) if (a.authorId === p.id && a.createdAt > gone) { asked.add(c.id); out.push({ key: a.messageId, icon: <ChagguIcon size={20} />, at: a.createdAt, text: a.excerpt, where: c.kind === 'direct' ? 'chaggu' : conversationTitle(d, c), go: chat(c.id) }); }
    const due = said?.owed;
    if (due && due.createdAt > gone && !asked.has(due.conversationId)) out.push({ key: due.messageId, icon: <ChagguIcon size={20} />, at: due.createdAt, text: saidText(due), where: 'chaggu', due: { via: 'chaggu', at: due.createdAt, personId: p.id, owed: due }, go: chat(due.conversationId) });
    for (const x of w?.chats ?? []) if (x.owed) out.push({ key: talkKey(x), icon: <WaIcon size={18} />, ...x.owed, where: 'WhatsApp', due: { via: 'whatsapp', at: x.owed.at, talk: x, owed: x.owed }, go: reply('whatsapp', x) });
    for (const x of tm?.chats ?? []) if (x.owed) out.push({ key: talkKey(x), icon: <TeamsIcon size={18} />, ...x.owed, where: 'Teams', due: { via: 'teams', at: x.owed.at, talk: x, owed: x.owed }, go: reply('teams', x) });
    for (const th of list?.threads ?? []) if (th.owed) out.push({ key: threadKey(th), icon: <ProviderIcon provider={th.provider} size={18} />, at: th.last.at, text: th.last.snippet, where: subjectOf(th.subject), due: { via: 'mail', at: th.last.at, thread: th }, go: reply('mail', th) });
    return out.sort((a, b) => b.at.localeCompare(a.at));
  }, [d.conversations, w, tm, list, said, p.id, p.left]);
  if (!all.length) return null;
  return <Section title={t('ch.pending')} n={all.length > 1 ? all.length : undefined}><Some list={all} n={3}>{({ key: k, ...x }) => <DueRow key={k} name={firstName(p.name)} {...x} />}</Some></Section>;
}
/** Un toque lleva a contestar; el círculo lo da por resuelto. `showName`: cuando la lista es de varias personas. */
export function DueRow({ icon, at, text, where, name, showName, due, go }: Omit<Row, 'key'> & { name: string; showName?: boolean }) {
  return <div className="ch-due"><button type="button" className="ch-due-main" onClick={go}>{icon}<span className="grow"><span className="ch-due-top">{showName && <b>{name}</b>}<span className="ellipsis">{where}</span><small>{ago(at)}</small></span><span className="ch-due-text">{flat(text)}</span></span></button>{due && <Tick list={[due]} name={name} />}</div>;
}

/** Llegó algo a WhatsApp con la ficha a la vista: se vuelve a pedir una sola vez, cuando deje de llegar. */
function useFreshWa(where: 'person' | 'chat', id: string, on: boolean) {
  const revision = useClient((s) => s.waRevision), heard = useRef(revision);
  useEffect(() => {
    if (!on || heard.current === revision) return;
    const wait = setTimeout(() => { heard.current = revision; loadWa(where, id, true); }, 1500);
    return () => clearTimeout(wait);
  }, [revision, on, where, id]);
}
/** Sus números: el del trabajo, el personal y los que falten, cada uno con lo último que se dijo. */
function WhatsAppBox({ p, onClose }: { p: PersonDTO; onClose: () => void }) {
  const key = listKey('person', p.id), wa = useWaOf(key), w = wa?.data, name = firstName(p.name), on = !!w?.accounts.length, ready = !!w?.accounts.some((a) => a.ready);
  const passing = useContext(Passing);
  useEffect(() => { void loadWaBook(); }, []);
  useEffect(() => { if (!passing) loadWa('person', p.id); }, [p.id, passing, wa?.at === 0]);
  useFreshWa('person', p.id, !!w && !passing);
  const maybe = useMaybe('whatsapp', p.id, ready && !passing);
  const say = (phone: string, rejected: boolean) => { settleMaybe('whatsapp', p.id, phone); void changed(client.saveMailContact({ personId: p.id, channel: 'whatsapp', address: `+${phone}`, rejected })).catch(oops); };
  const lines = w ? phoneLines(w) : [];
  return (
    <Section title="WhatsApp" n={lines.length > 1 ? lines.length : undefined}>
      {!w && (wa?.error ? <Oops error={wa.error} retry={() => loadWa('person', p.id, true)} /> : <Wait />)}
      {w && lines.map((x) => {
        const n = x.number, talk = x.talk;
        return <Reach key={`${n?.address ?? ''}${talk ? talkKey(talk) : ''}`} icon={<WaIcon size={24} />} title={lineName(x)} tag={lineTag(x, lines)}
          text={talk ? talkLast(talk) : on ? t('ch.notYet') : t('ch.openBy', { by: 'WhatsApp' })} at={talk?.last?.at} owed={talk?.owed} unread={talk?.unread} onOpen={() => openLine(p, x, onClose)} menu={() => numberMenu(p, x, onClose)} />;
      })}
      {maybe.map((x) => <Maybe key={x.address} icon={<WaIcon size={22} />} title={phoneText(x.address)} ask={t('ch.isItBy', { by: 'WhatsApp', saved: x.name ?? '', name })} onYes={() => say(x.address, false)} onNo={() => say(x.address, true)} />)}
      {w && <FromSign p={p} have={lines.flatMap((x) => x.number?.address ?? x.talk?.phone ?? [])} mine={w.accounts.map((a) => a.phone)} />}
      {w && <AddRow p={p} kind="whatsapp" first={!lines.length} mine={w.accounts.map((a) => a.phone)} />}
      {w && !on && <Connect kind="whatsapp" />}
      {on && !ready && <div className="ch-note" role="status"><WaIcon size={16} /><span className="grow">{t('ch.waSync')}</span></div>}
      {!!w?.groups.length && <><div className="info-sub-head">{t('ch.groupsBy', { by: 'WhatsApp' })}</div><Some list={w.groups} n={2}>{(g) => <Reach key={talkKey(g)} icon={<span className="ch-group-ico"><Icon name="people" size={17} /></span>} title={g.name} text={talkLast(g)} at={g.last?.at} unread={g.unread} onOpen={() => { onClose(); navigate(waChatPath(g)); }} />}</Some></>}
    </Section>
  );
}
function numberMenu(p: PersonDTO, { number: n, talk }: PhoneLine, onClose: () => void): MenuItem[] {
  const phone = talk?.phone ?? n?.address, other = n?.label === 'work' ? 'personal' : 'work', save = (rejected: boolean, label?: 'work' | 'personal') => void changed(client.saveMailContact({ personId: p.id, channel: 'whatsapp', address: `+${n!.address}`, label, rejected })).catch(oops);
  const items: MenuItem[] = [
    ...(talk ? [{ label: t('ch.sendBy', { by: 'WhatsApp' }), icon: '✎', onSelect: () => goTab(p.id, 'whatsapp', talk, onClose) }, { label: t('ch.openFull'), icon: '↗', onSelect: () => { onClose(); navigate(waChatPath(talk)); } }] : []),
    ...(phone ? [{ label: t('ch.openBy', { by: 'WhatsApp' }), icon: '✆', onSelect: () => { openWaApp(phone); } }, { label: t('ch.copyPhone'), icon: '⧉', onSelect: () => void copyText(phoneText(phone)).then(() => toast(t('ch.copied'), undefined, 1500)) }] : []),
    // El del perfil todavía no está en mi libreta: al decir algo de él, queda guardado.
    ...(n ? [{ divider: true }, { label: t(other === 'personal' ? 'ch.toPersonal' : 'ch.toWork'), icon: '✓', onSelect: () => (n.id ? void changed(client.labelMailContact(n.id, other)).catch(oops) : save(false, other)) },
      { label: t('ch.notTheirs', { name: firstName(p.name) }), icon: '×', danger: true, onSelect: () => (n.id ? void changed(client.removeMailContact(n.id)).catch(oops) : save(true)) }] : []),
  ];
  return talk ? guardWaMenu(talk, items) : items;
}
const NOBODY: readonly never[] = [];
function useMaybe(kind: 'mail' | 'whatsapp' | 'teams', personId: string, on: boolean) {
  useEffect(() => { if (on) loadMaybe(kind, personId); }, [kind, personId, on]);
  return useCanales((s) => s.maybe[`${kind}/${personId}`]?.list) ?? NOBODY;
}
/** Parece ser esa persona, pero no es seguro: se pregunta una vez. */
function Maybe({ icon, title, ask, note, onYes: yes, onNo }: { icon: ReactNode; title: string; ask: string; /** Por qué hay que mirarlo dos veces. */ note?: string; onYes: () => void; onNo: () => void }) {
  return <div className="ch-maybe">{icon}<span className="grow"><b className="ellipsis">{title}</b><span className="small muted">{ask}</span>{note && <span className="small ch-loose">{note}</span>}</span><button type="button" className="btn small" onClick={yes}>{t('ch.yes')}</button><button type="button" className="btn small ghost" onClick={onNo}>{t('ch.no')}</button></div>;
}

/** Sus chats de Teams conmigo. De quién es cada cuenta casi siempre se sabe solo; si no, se pregunta, o se busca una vez. */
function TeamsBox({ p, onClose }: { p: PersonDTO; onClose: () => void }) {
  const book = useCanales((s) => s.teamsBook), key = listKey('person', p.id), tm = useTeamsOf(key), w = tm?.data, on = book?.status === 'active', passing = useContext(Passing), maybe = useMaybe('teams', p.id, on && !passing), name = firstName(p.name);
  useEffect(() => { void loadTeamsBook(); }, []);
  useEffect(() => { if (on && !passing) loadTeams('person', p.id); }, [p.id, on, passing, tm?.at === 0]);
  if (!book || book.status === 'none') return null;
  const say = (id: string, yes: boolean) => { settleMaybe('teams', p.id, id); void changed(client.setTeamsOwner(p.id, { id, yes })).catch(oops); };
  return (
    <Section title="Teams">
      {!on ? <TeamsAgain /> : !w ? (tm?.error ? <TeamsOops error={tm.error} retry={() => loadTeams('person', p.id, true)} /> : <Wait />) : <>
        {w.chats.map((x) => <Reach key={talkKey(x)} icon={<TeamsIcon size={24} />} title={x.owner?.email ?? x.name} text={talkLast(x)} at={x.last?.at} owed={x.owed} unread={x.unread > 0} onOpen={() => goTab(p.id, 'teams', x, onClose)}
          menu={() => [...openInTeams(x), ...(x.owner ? [{ label: t('ch.notTheirs', { name }), icon: '×', danger: true, onSelect: () => say(x.owner!.id, false) }] : [])]} />)}
        {maybe.map((x) => <Maybe key={x.address} icon={<TeamsIcon size={22} />} title={x.email ?? x.name ?? ''} ask={t('ch.isItBy', { by: 'Teams', saved: x.name ?? '', name })} note={x.loose ? t('ch.looseAsk') : undefined} onYes={() => say(x.address, true)} onNo={() => say(x.address, false)} />)}
        {!w.chats.length && !maybe.length && <Line icon="search" tone="accent" label={t('ch.herTeams')} onClick={() => openTeamsPick({ title: t('ch.herTeams'), how: t('ch.herTeamsHow'), fits: (c) => !c.isGroup && !!c.owner, pick: (c) => client.setTeamsOwner(p.id, { id: c.owner!.id, yes: true }) })} />}
        {!!w.groups.length && <><div className="info-sub-head">{t('ch.groupsBy', { by: 'Teams' })}</div><Some list={w.groups} n={2}>{(g) => <Reach key={talkKey(g)} icon={<span className="ch-group-ico"><Icon name="people" size={17} /></span>} title={g.name} text={talkLast(g)} at={g.last?.at} unread={g.unread > 0} onOpen={() => openTalk(g)} menu={() => openInTeams(g)} />}</Some></>}
      </>}
    </Section>
  );
}
function MailBox({ p, onClose }: { p: PersonDTO; onClose: () => void }) {
  const mailOn = useClient((s) => s.data?.features?.mail === true), book = useCanales((s) => s.book), bad = useCanales((s) => s.bookError), key = listKey('person', p.id), list = useList(key), name = firstName(p.name);
  const mine = (book?.contacts ?? []).filter((c) => c.channel === 'mail' && c.personId === p.id), n = mine.length, on = !!book?.accounts;
  const passing = useContext(Passing);
  useEffect(() => { void loadBook(); }, []);
  useEffect(() => { if (on && n && !passing) loadList('person', p.id); }, [p.id, on, n, passing, list?.at === 0]);
  const maybe = useMaybe('mail', p.id, on && !passing);
  if (!mailOn) return null;
  const writeTo = (email: string) => openNewMail({ to: [{ personId: p.id, email, name: p.name }], done: onClose });
  const say = (address: string, rejected: boolean) => { settleMaybe('mail', p.id, address); void changed(client.saveMailContact({ personId: p.id, address, rejected })).catch(oops); };
  const threads = n ? list?.data?.threads ?? [] : [], none = on && n > 0 && !!list?.data && !threads.length && !list.data.failed.length;
  return (
    <Section title={t('ch.mail')}>
      {!book && (bad ? <Oops error={bad} retry={() => void loadBook(true)} /> : <Wait />)}
      {mine.map((c) => <Reach key={c.id} icon={<span className="ch-group-ico"><Icon name="mail" size={17} /></span>} title={c.address} tag={n > 1 ? labelOf(c.label) : undefined} hint={t('ch.writeMail')} onOpen={() => writeTo(c.address)}
        menu={() => [{ label: t('ch.writeMail'), icon: '✎', onSelect: () => writeTo(c.address) }, { label: t('common.copy'), icon: '⧉', onSelect: () => void copyText(c.address).then(() => toast(t('ch.copied'), undefined, 1500)) }, { divider: true },
          { label: t(c.label === 'work' ? 'ch.toPersonal' : 'ch.toWork'), icon: '✓', onSelect: () => void changed(client.labelMailContact(c.id, c.label === 'work' ? 'personal' : 'work')).catch(oops) },
          { label: t('ch.notTheirs', { name }), icon: '×', danger: true, onSelect: () => void changed(client.removeMailContact(c.id)).catch(oops) }]} />)}
      {maybe.map((x) => <Maybe key={x.address} icon={<Icon name="mail" size={20} />} title={x.address} ask={t('ch.isIt', { name })} onYes={() => say(x.address, false)} onNo={() => say(x.address, true)} />)}
      {on && n > 0 && <>
        {list?.data && <Failed list={list.data} retry={() => loadList('person', p.id, true)} />}
        {!!list?.error && <Oops error={list.error} retry={() => loadList('person', p.id, true)} />}
        {!list?.data && !list?.error && <Wait />}
        {threads.slice(0, 3).map((th) => <ThreadRow key={threadKey(th)} th={th} slim onOpen={() => goTab(p.id, 'mail', th, onClose)} />)}
        {none && <div className="info-none">{t(n > 1 ? 'ch.emptyMany' : 'ch.empty')}</div>}
        {(threads.length > 3 || list?.data?.next) && <button type="button" className="info-more" onClick={() => goTab(p.id, 'mail', undefined, onClose)}>{t('ch.seeAll')}</button>}
      </>}
      {book && <AddRow p={p} kind="mail" first={!n || none} />}
      {book && !on && <Connect kind="mail" />}
    </Section>
  );
}

// ---------- La ficha de un grupo ----------
export function GroupChannels({ conv, onClose }: { conv: ConversationDTO; onClose: () => void }) {
  const d = useClient((s) => s.data)!;
  return <><GroupWa conv={conv} onClose={onClose} /><GroupTeams conv={conv} onClose={onClose} /><GroupMail d={d} conv={conv} onClose={onClose} /></>;
}
function GroupWa({ conv, onClose }: { conv: ConversationDTO; onClose: () => void }) {
  const book = useCanales((s) => s.waBook), bad = useCanales((s) => s.waError), wa = useWaOf(listKey('chat', conv.id)), w = wa?.data, on = !!book?.accounts, passing = useContext(Passing);
  useEffect(() => { void loadWaBook(); }, []);
  useEffect(() => { if (on && !passing) loadWa('chat', conv.id); }, [conv.id, on, passing, wa?.at === 0]);
  useFreshWa('chat', conv.id, !!w && !passing);
  const open = (x: WaTalkDTO) => { onClose(); openTab(conv.id, 'whatsapp', x); navigate(`/c/${conv.id}`); }, pick = () => openWaLink(conv.id);
  return (
    <Section title="WhatsApp" n={w && w.chats.length > 1 ? w.chats.length : undefined}>
      {!book ? (bad ? <Oops error={bad} retry={() => void loadWaBook(true)} /> : <Wait />) : !on ? <Connect kind="whatsapp" /> : !w ? (wa?.error ? <Oops error={wa.error} retry={() => loadWa('chat', conv.id, true)} /> : <Wait />) : <>
        <Some list={w.chats} n={3}>{(x) => <Reach key={talkKey(x)} icon={<WaIcon size={24} />} title={talkTitle(x)} tag={talkSub(x, w)} text={talkLast(x)} at={x.last?.at} owed={x.owed} unread={x.unread} onOpen={() => open(x)}
          menu={() => guardWaMenu(x, [{ label: t('ch.openFull'), icon: '↗', onSelect: () => { onClose(); navigate(waChatPath(x)); } }, { label: t('ch.unlink'), icon: '×', onSelect: () => putTalk(conv.id, x, 'hidden') }])} />}</Some>
        {w.groups.map((g) => <Maybe key={talkKey(g)} icon={<WaIcon size={22} />} title={g.name} ask={t('ch.sameGroup', { n: g.common ?? 0 })} onYes={() => putTalk(conv.id, g, 'linked')} onNo={() => putTalk(conv.id, g, 'hidden')} />)}
        <Line icon="plus" tone="accent" label={t(w.chats.length ? 'ch.addOtherChat' : 'ch.addChat', { by: 'WhatsApp' })} value={w.chats.length ? undefined : t('ch.noChatBy', { by: 'WhatsApp' })} onClick={pick} />
      </>}
    </Section>
  );
}
/** Poner o quitar en este grupo un chat de mi WhatsApp o de mi Teams. */
const putTalk = (conversationId: string, x: TalkRef, state: 'linked' | 'hidden') => void linkTalk(conversationId, x, state).then(() => { if (state === 'linked') toast(t('ch.chatAdded')); }).catch(oops);
function GroupTeams({ conv, onClose }: { conv: ConversationDTO; onClose: () => void }) {
  const book = useCanales((s) => s.teamsBook), tm = useTeamsOf(listKey('chat', conv.id)), w = tm?.data, on = book?.status === 'active', passing = useContext(Passing), by = 'Teams';
  useEffect(() => { void loadTeamsBook(); }, []);
  useEffect(() => { if (on && !passing) loadTeams('chat', conv.id); }, [conv.id, on, passing, tm?.at === 0]);
  if (!book || book.status === 'none') return null;
  return (
    <Section title={by} n={w && w.chats.length > 1 ? w.chats.length : undefined}>
      {!on ? <TeamsAgain /> : !w ? (tm?.error ? <TeamsOops error={tm.error} retry={() => loadTeams('chat', conv.id, true)} /> : <Wait />) : <>
        <Some list={w.chats} n={3}>{(x) => <Reach key={talkKey(x)} icon={<TeamsIcon size={24} />} title={x.name} tag={talkSub(x, w)} text={talkLast(x)} at={x.last?.at} owed={x.owed} unread={x.unread > 0} onOpen={() => { onClose(); openTab(conv.id, 'teams', x); navigate(`/c/${conv.id}`); }}
          menu={() => [...openInTeams(x), { label: t('ch.unlink'), icon: '×', onSelect: () => putTalk(conv.id, x, 'hidden') }]} />}</Some>
        {w.groups.map((g) => <Maybe key={talkKey(g)} icon={<TeamsIcon size={22} />} title={g.name} ask={t('ch.sameGroup', { n: g.common ?? 0 })} onYes={() => putTalk(conv.id, g, 'linked')} onNo={() => putTalk(conv.id, g, 'hidden')} />)}
        <Line icon="plus" tone="accent" label={t(w.chats.length ? 'ch.addOtherChat' : 'ch.addChat', { by })} value={w.chats.length ? undefined : t('ch.noChatBy', { by })} onClick={() => openTeamsPick({ title: t('ch.addChat', { by }), how: t('ch.addChatHow'), fits: (c, q) => (c.isGroup || !!q) && !w.chats.some((x) => x.jid === c.jid), pick: (c) => client.linkTeamsChat(conv.id, { chatId: c.jid, state: 'linked' }) })} />
      </>}
    </Section>
  );
}
function GroupMail({ d, conv, onClose }: { d: BootstrapDTO; conv: ConversationDTO; onClose: () => void }) {
  const mailOn = d.features?.mail === true, book = useCanales((s) => s.book), bad = useCanales((s) => s.bookError), list = useList(listKey('chat', conv.id)), on = hasMail(d, book, conv), again = () => loadList('chat', conv.id, true), passing = useContext(Passing);
  useEffect(() => { void loadBook(); }, []);
  useEffect(() => { if (on && !passing) loadList('chat', conv.id); }, [on, conv.id, passing, list?.at === 0]);
  if (!mailOn) return null;
  const open = (th?: ThreadRef) => { onClose(); openTab(conv.id, 'mail', th); navigate(`/c/${conv.id}`); }, link = () => openMailLink(conv.id);
  const lacking = book && !conv.anonAllowed ? withoutMail(d, book, conv).flatMap((id) => personById(d, id) ?? []) : [], threads = on ? list?.data?.threads ?? [] : [], known = !!book && enough(d, book, conv);
  return (
    <Section title={t('ch.mail')}>
      {!book ? (bad ? <Oops error={bad} retry={() => void loadBook(true)} /> : <Wait />) : !book.accounts ? <Connect kind="mail" /> : <>
        {on && list?.data && <Failed list={list.data} retry={again} />}
        {on && !!list?.error && <Oops error={list.error} retry={again} />}
        {on && !list?.data && !list?.error && <Wait />}
        {threads.slice(0, 3).map((th) => <ThreadRow key={threadKey(th)} th={th} slim onOpen={() => open(th)} />)}
        {(threads.length > 3 || (on && list?.data?.next)) && <button type="button" className="info-more" onClick={() => open()}>{t('ch.seeAll')}</button>}
        {on && list?.data && !threads.length && !list.data.failed.length && <div className="info-none">{t('ch.emptyChat')}</div>}
        <Line icon="plus" tone="accent" label={t(threads.length ? 'ch.linkOther' : 'ch.link')} value={threads.length ? undefined : conv.anonAllowed ? t('ch.noAuto') : known ? undefined : t(conv.memberIds.length > 2 ? 'ch.needMore' : 'ch.needOne')} onClick={link} />
        {lacking.length > 0 && <div className="ch-missing"><span className="small muted">{t('ch.missing')}</span>{lacking.slice(0, 8).map((p) => <button key={p.id} type="button" className="chip" onClick={() => openAdd(p, 'mail')}>{firstName(p.name)}</button>)}{lacking.length > 8 && <span className="small muted">+{lacking.length - 8}</span>}</div>}
      </>}
    </Section>
  );
}

// ---------- Agregar un número o un correo ----------
/** El aviso de que quedó guardado. Si enseguida se abre una ventana, se quita: abajo taparía sus botones. */
export const SAVED = 'ch-saved';
const REGION = (iso: string) => { try { return new Intl.DisplayNames([locale()], { type: 'region' }).of(iso) ?? ''; } catch { return ''; } };
/** El botón de arriba lleva a la casilla que está en la misma ficha. Si no se ve (todavía carga), se abre aparte. */
export function askFor(p: Owner, kind: Kind, from: HTMLElement) {
  const box = from.closest('.info')?.querySelector<HTMLInputElement>(`[data-add="${kind}"] input`);
  if (!box) return openAdd(p, kind);
  box.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  box.focus({ preventScroll: true });
}
/** Queda en su ficha, solo para mí, y se puede deshacer. */
async function keep(p: Owner, o: Offer) {
  const has = (canales().book?.contacts ?? []).some((c) => isTheirs(c, p) && c.channel === o.channel && c.label === 'work') || (o.channel === 'whatsapp' && !!p.phones?.length), label = (o.channel === 'mail' ? isPersonalDomain(emailDomain(o.address)) : has) ? 'personal' : 'work';
  const run = client.saveMailContact({ ...(p.outside ? { outside: p.outside } : { personId: p.id! }), channel: o.channel, address: o.channel === 'mail' ? o.address : `+${o.address}`, label });
  await changed(run);
  const { id } = await run;
  toast(t('ch.savedAs', { what: o.channel === 'mail' ? o.address : phoneText(o.address), name: firstName(p.name) }), { label: t('ch.undo'), run: () => void changed(client.removeMailContact(id)).catch(oops) }, 6000, SAVED);
}
/**
 * El número con que firma sus correos: está ahí y casi nadie lo guarda. Un celular se agrega de un toque; uno fijo se copia. Sale de los
 * correos que ya se leyeron, y solo si todavía no lo tiene.
 */
export function FromSign({ p, emails, have, mine }: { p: Owner; /** Sus correos. Sin decirlos, los de mi libreta. */ emails?: readonly string[]; /** Los números que ya tiene. */ have: readonly string[]; mine?: readonly (string | null)[] }) {
  const d = useClient((s) => s.data)!, book = useCanales((s) => s.book), threads = useCanales((s) => s.threads), [busy, setBusy] = useState(false);
  const from = emails ?? (book?.contacts ?? []).filter((c) => c.channel === 'mail' && isTheirs(c, p)).map((c) => c.address), raw = useMemo(() => signOf(signsRead(threads), from)?.phones ?? [], [threads, from.join()]);
  const add = (o: Offer) => { if (busy) return; setBusy(true); void keep(p, o).catch(oops).finally(() => setBusy(false)); };
  return <>{signPhones(raw, likely(d, book, p, [...(mine ?? []), d.me.phone]).codes, have).map(({ text, offer }) => <Line key={text} icon="phone" label={offer ? phoneText(offer.address) : text} value={t('ch.fromSign')} onClick={() => void copyText(offer ? phoneText(offer.address) : text).then(() => toast(t('ch.copied'), undefined, 1500))}
    end={offer ? <button type="button" className="btn small primary" disabled={busy} aria-label={`${t('ch.save')}: ${phoneText(offer.address)}`} onClick={() => add(offer)}>{t('ch.save')}</button> : <Icon name="copy" size={16} />} />)}</>;
}
/** Si no hay ninguno, la casilla ya está ahí. Si hay, un renglón que lo dice con palabras y la abre en el mismo sitio. */
export function AddRow({ p, kind, first, mine }: { p: Owner; kind: Kind; first: boolean; mine?: readonly (string | null)[] }) {
  const [open, setOpen] = useState(false), shut = () => setOpen(false);
  useEffect(shut, [p.id ?? p.outside, first]);
  if (!first && !open) return <Line icon="plus" tone="accent" label={t(kind === 'mail' ? 'ch.addOtherMail' : 'ch.addOtherPhone')} onClick={() => setOpen(true)} />;
  return <AddField key={p.id ?? p.outside} p={p} kind={kind} mine={mine} ready={open} onDone={shut} />;
}
/**
 * Se escribe como salga y abajo aparece ya completo, con un botón que dice «Agregar». No pregunta nada más: el país se reconoce, si es
 * del trabajo o personal se cambia después, y se puede deshacer.
 */
export function AddField({ p, kind, mine, ready, onDone }: { p: Owner; kind: Kind; /** Mis números: dicen mi indicativo. */ mine?: readonly (string | null)[]; /** Con el cursor puesto: se acaba de pedir. */ ready?: boolean; onDone?: () => void }) {
  const d = useClient((s) => s.data)!, book = useCanales((s) => s.book), waOn = useCanales((s) => !!s.waBook?.accounts), wa = kind === 'whatsapp', name = firstName(p.name);
  const [text, setText] = useState(''), [open, setOpen] = useState(!!ready), [found, setFound] = useState<{ q: string; list: WaContactDTO[] } | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState(''), box = useRef<HTMLInputElement>(null);
  const near = useMemo(() => likely(d, book, p, [...(mine ?? []), d.me.phone]), [d.people, d.organizations, book, p.id, p.mails?.join(), p.phones?.join(), mine?.join()]), got = offersOf(text, kind, near);
  // Lo que ya está guardado: en esta ficha no se vuelve a ofrecer, y de mis contactos tampoco sale el de alguien más.
  const saved = useMemo(() => { const here = new Set([...(p.mails ?? []), ...(p.phones ?? []).flatMap(waSame)]), all = new Set(here); for (const c of book?.contacts ?? []) for (const x of c.channel === 'mail' ? [c.address] : waSame(c.address)) { all.add(x); if (isTheirs(c, p)) here.add(x); } return { here, all }; }, [book, p.id, p.outside, p.mails?.join(), p.phones?.join()]), have = got.offers.length > 0 && got.offers.every((o) => saved.here.has(o.address));
  // Casi nadie se sabe un número: al tocar la casilla salen mis contactos de WhatsApp que se llaman así, y se puede buscar por otro nombre.
  const q = wa && waOn && open && !text.includes('@') ? text.trim() || name : '';
  useEffect(() => {
    if (q.length < 2) return setFound(null);
    let live = true;
    const wait = setTimeout(() => client.waContacts(q).then((list) => { if (live) setFound({ q, list }); }, () => { if (live) setFound({ q, list: [] }); }), text ? 250 : 0);
    return () => { live = false; clearTimeout(wait); };
  }, [q]);
  const folks = q ? (found?.list ?? []).filter((c) => !saved.all.has(c.phone)).slice(0, text ? 5 : 3) : [], rows = [...folks.map((c) => ({ o: { channel: 'whatsapp', address: c.phone } as Offer, title: c.name, sub: phoneText(c.phone) })),
    ...got.offers.filter((o) => !saved.here.has(o.address) && !folks.some((c) => c.phone === o.address)).map((o) => ({ o, title: o.channel === 'mail' ? o.address : phoneText(o.address), sub: o.channel === 'mail' ? (wa ? t('ch.mail') : '') : [wa ? '' : 'WhatsApp', REGION(phoneCountry(o.address)?.iso ?? '')].filter(Boolean).join(' · ') }))];
  const save = async (o: Offer) => {
    if (busy) return;
    setBusy(true); setError('');
    try { await keep(p, o); setText(''); setOpen(false); onDone?.(); } catch (e) { setError(errorText(e)); }
    setBusy(false);
  };
  // Si hay varias, ni el botón ni la tecla escogen por uno: guardar la que no es se nota tarde.
  const only = rows.length === 1 ? rows[0]!.o : null, guess = rows.length > 1 && !folks.length && rows.every((r) => r.o.channel === 'whatsapp');
  const say = error ? '' : have ? t('ch.haveIt') : guess ? t('ch.whichCountry') : got.lacks ? t(got.lacks === 'digits' ? 'ch.lacksDigits' : 'ch.lacksMail') : got.name && found?.q === q && !folks.length ? t('ch.noneFound') : got.name && !waOn ? t('ch.justNumber') : '';
  return (
    <form className="ch-add" data-add={kind} onSubmit={(e: FormEvent<HTMLFormElement>) => { e.preventDefault(); if (only) void save(only); else e.currentTarget.querySelector<HTMLElement>('.ch-opt')?.focus(); }}>
      <label className="ch-add-box">{wa ? <WaIcon size={22} /> : <Icon name="mail" size={20} />}
        <input ref={box} type="text" inputMode={wa ? 'text' : 'email'} autoFocus={ready} value={text} maxLength={254} autoComplete="off" autoCapitalize="none" spellCheck={false} readOnly={busy} aria-label={t(wa ? 'ch.phoneOf' : 'ch.addTo', { name })} placeholder={t(wa ? (waOn ? 'ch.phonePh' : 'ch.phoneOnlyPh') : 'ch.mailPh', { name })}
          onFocus={() => setOpen(true)} onChange={(e) => { setText(e.target.value); setError(''); setOpen(true); }}
          onKeyDown={(e) => { if (e.key === 'Escape' && (text || open)) { e.stopPropagation(); setText(''); setError(''); if (!text) { setOpen(false); e.currentTarget.blur(); onDone?.(); } } }} /></label>
      {rows.map(({ o, title, sub }) => (
        <button key={`${o.channel}${o.address}`} type={only ? 'submit' : 'button'} className="ch-opt" disabled={busy} onClick={only ? undefined : () => void save(o)}>
          <span className="grow"><b className="ellipsis">{title}</b>{sub && <small className="ellipsis">{sub}</small>}</span><span className={`btn small ${only ? 'primary' : ''}`} aria-hidden>{t('ch.save')}</span>
        </button>
      ))}
      {error ? <p className="ch-add-say is-bad" role="alert">{error}</p> : <p className="ch-add-say" role="status">{say || <><Icon name="lock" size={12} /> {t('ch.onlyYouSee')}</>}</p>}
    </form>
  );
}
/** Desde donde no se ve su ficha: la misma casilla, en una ventana. */
export const openAdd = (p: Owner, kind: Kind) => openDialog((close) => <Modal title={t(kind === 'mail' ? 'ch.addTo' : 'ch.phoneOf', { name: firstName(p.name) })} onClose={close}><AddField p={p} kind={kind} ready onDone={close} /></Modal>);

// ---------- Ventanas ----------
/** Poner en un grupo un chat de mi WhatsApp: solo lo veo yo y no se copia nada. */
export const openWaLink = (conversationId: string) => openDialog((close) => <WaLinkDialog conversationId={conversationId} onClose={close} />);
function WaLinkDialog({ conversationId, onClose }: { conversationId: string; onClose: () => void }) {
  const [q, setQ] = useState(''), [list, setList] = useState<WaChatDTO[] | null>(null), [error, setError] = useState<unknown>(null), [busy, setBusy] = useState(false);
  useClient((s) => s.waPrivacy);
  useEffect(() => {
    let live = true;
    const valid = captureWaPrivacy(), p = new URLSearchParams({ limit: '40', ...(q.trim() ? { q: q.trim() } : { groups: '1' }) });
    const wait = setTimeout(() => client.request<{ chats: WaChatDTO[] }>(`/whatsapp/chats?${p}`).then((r) => { if (live && valid()) { setList(r.chats); setError(null); } }, (e) => { if (live && valid()) setError(e); }), q ? 250 : 0);
    return () => { live = false; clearTimeout(wait); };
  }, [q]);
  const pick = (c: WaChatDTO) => {
    if (busy) return;
    setBusy(true);
    changed(client.linkWaChat(conversationId, { accountId: c.accountId, jid: c.jid, state: 'linked' })).then(() => { toast(t('ch.chatAdded')); onClose(); }).catch((e) => { oops(e); setBusy(false); });
  };
  const shown = list?.filter((c) => client.isWaChatVisible(c.accountId, c.jid));
  return (
    <Modal title={t('ch.addChat', { by: 'WhatsApp' })} onClose={onClose}>
      <div className="ch-share">
        <p className="hint">{t('ch.addChatHow')}</p>
        <input className="input" type="search" autoFocus value={q} placeholder={t('ch.findChat')} aria-label={t('ch.findChat')} onChange={(e) => setQ(e.target.value)} />
        {!!error && <p className="error" role="alert">{errorText(error)}</p>}
        {!shown && !error && <Wait />}
        {!!shown?.length && <div className="ch-threads ch-pickable">{shown.map((c) => <Reach key={talkKey(c)} icon={<WaIcon size={22} />} title={c.name} tag={c.accountLabel} text={flat(c.lastPreview ?? '')} at={c.lastMessageAt} onOpen={() => pick(c)} />)}</div>}
        {shown?.length === 0 && <p className="hint">{t('wa.noChats')}</p>}
      </div>
    </Modal>
  );
}

/** Escoger un chat de mi Teams: el de una persona, o el grupo que va con uno de chaggu. */
interface Pick { title: string; how: string; /** Cuáles sirven; `q`, lo que se buscó. */ fits: (c: WaTalkDTO, q: string) => boolean; pick: (c: WaTalkDTO) => Promise<unknown> }
const openTeamsPick = (x: Pick) => openDialog((close) => <TeamsPick x={x} onClose={close} />);
function TeamsPick({ x, onClose }: { x: Pick; onClose: () => void }) {
  const [q, setQ] = useState(''), [got, setGot] = useState<{ q: string; list: WaTalkDTO[] } | null>(null), [error, setError] = useState<unknown>(null), [busy, setBusy] = useState(false), text = q.trim();
  useEffect(() => {
    let live = true;
    const wait = setTimeout(() => client.teamsChats(text).then((list) => { if (live) { setGot({ q: text, list }); setError(null); } }, (e) => { if (live) setError(e); }), text ? 250 : 0);
    return () => { live = false; clearTimeout(wait); };
  }, [text]);
  const pick = (c: WaTalkDTO) => {
    if (busy) return;
    setBusy(true);
    changed(x.pick(c)).then(() => { toast(t('ch.chatAdded')); onClose(); }).catch((e) => { oops(e); setBusy(false); });
  };
  const shown = got?.list.filter((c) => x.fits(c, got.q));
  return (
    <Modal title={x.title} onClose={onClose}>
      <div className="ch-share">
        <p className="hint">{x.how}</p>
        <input className="input" type="search" autoFocus value={q} maxLength={80} placeholder={t('ch.findChat')} aria-label={t('ch.findChat')} onChange={(e) => setQ(e.target.value)} />
        {!!error && <TeamsOops error={error} retry={() => setQ('')} />}
        {!shown && !error && <Wait />}
        {!!shown?.length && <div className="ch-threads ch-pickable">{shown.map((c) => <Reach key={talkKey(c)} icon={<TeamsIcon size={22} />} title={c.name} tag={talkSub(c, { numbers: [], chats: [] })} text={talkLast(c)} at={c.last?.at} onOpen={() => pick(c)} />)}</div>}
        {shown?.length === 0 && <p className="hint">{got!.q ? t('pp.none', { q: got!.q }) : t('wa.noChats')}</p>}
      </div>
    </Modal>
  );
}

// ---------- Un correo nuevo ----------
interface Letter { to: readonly Addr[]; cc: readonly Addr[]; bcc: readonly Addr[]; subject: string; body: string; files: readonly Staged[] }
/** Lo que se alcanzó a escribir, por si se cierra la ventana. */
const letters = new Map<string, Letter>();
holding.add(() => letters.size > 0);
export interface MailTo { to: readonly Addr[]; /** Con esto ya escrito. */ letter?: { subject: string; body: string }; /** El chat donde queda, si no es el directo con esa persona. */ chat?: string; /** Al salir, cerrar lo que haya detrás para que se vea. */ done?: () => void }
interface Box { provider: MailProvider; account?: string; email: string | null }
const FIELDS = [['to', 'ch.mailTo'], ['cc', 'ch.cc'], ['bcc', 'ch.bcc']] as const, emails = (l: readonly Addr[]) => l.map((p) => p.email);
/** Un correo nuevo, como en cualquier correo: a quién, con copia y con copia oculta, asunto, texto y archivos. */
export const openNewMail = (to: MailTo) => openDialog((close) => <NewMail to={to} onClose={close} />);
function NewMail({ to, onClose }: { to: MailTo; onClose: () => void }) {
  const d = useClient((s) => s.data)!, known = useKnownMails(), id = `${d.me.id}|${to.chat ?? ''}|${emails(to.to).sort().join()}`, blank: Letter = { to: to.to, cc: [], bcc: [], subject: '', body: '', ...to.letter, files: [] };
  const [x, setX] = useState<Letter>(() => letters.get(id) ?? blank), now = useRef(x), [more, setMore] = useState({ cc: x.cc.length > 0, bcc: x.bcc.length > 0 }), [last, setLast] = useState<'cc' | 'bcc' | null>(null);
  const [busy, setBusy] = useState<number | null>(null), [error, setError] = useState<string | null>(null), [over, setOver] = useState(false), half = useRef<Record<string, string>>({}), live = useRef(true);
  const [boxes, setBoxes] = useState<Box[] | null>(null), [from, setFrom] = useState(0), box = boxes?.[from];
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  useEffect(() => {
    client.mailConnections().then((l) => {
      const all = l.flatMap((c): Box[] => (c.accounts?.length ? c.accounts.filter((a) => a.status === 'active').map((a) => ({ provider: c.provider, account: a.id, email: a.email })) : c.status === 'active' ? [{ provider: c.provider, email: c.accountEmail }] : []));
      // Con varias cuentas, sale por la que ya se viene usando con esa persona.
      const used = lastWith(emails(to.to))?.accountEmail;
      setBoxes(all); setFrom(Math.max(0, all.findIndex((b) => !!used && b.email === used)));
    }, (e) => setError(errorText(e)));
  }, []);
  const dirty = JSON.stringify({ ...x, files: x.files.length }) !== JSON.stringify({ ...blank, files: 0 });
  const write = (patch: Partial<Letter>) => {
    const next = now.current = { ...now.current, ...patch };
    setX(next); setError(null);
    if (JSON.stringify({ ...next, files: next.files.length }) !== JSON.stringify({ ...blank, files: 0 })) letters.set(id, next); else letters.delete(id);
  };
  const files = useFiles(x.files, (l) => write({ files: l })), everyone = [...x.to, ...x.cc, ...x.bcc], taken = new Set(emails(everyone)), gone = useGoneAmong(everyone);
  const dead = useCanales((s) => [...new Set([...Object.values(s.lists), ...Object.values(s.mailAround)].flatMap((y) => y?.data?.bounced?.map((b) => b.email) ?? []))].filter((e) => taken.has(e)).join(', '));
  const send = async () => {
    const y = now.current, subject = y.subject.trim(), body = y.body.trim();
    setBusy(0); setError(null);
    try {
      const { threadId } = await client.sendNewMail({ provider: box!.provider, account: box!.account, to: emails(y.to), cc: emails(y.cc), bcc: emails(y.bcc), names: namesIn([...y.to, ...y.cc, ...y.bcc]), subject, body }, y.files, (p) => { if (live.current) setBusy(p); });
      letters.delete(id);
      const one = y.to.length === 1 ? y.to[0]!.personId : undefined, chat = to.chat ?? (one && d.conversations.find((c) => c.kind === 'direct' && c.memberIds.length === 2 && c.memberIds.includes(one))?.id);
      const ref = justSent({ provider: box!.provider, from: box!.email, threadId, to: [...y.to], cc: [...y.cc], bcc: [...y.bcc], subject, body, files: y.files, chat });
      if (live.current) onClose();
      // Se abre donde quedó: así se ve cómo salió. Si ese chat no está a la vista, el aviso lleva hasta allá.
      if (chat && ref && onScreen(chat)) { to.done?.(); openTab(chat, 'mail', ref); toast(t('ch.sent')); }
      else toast(t('ch.sent'), ref && { label: t('ch.see'), run: () => { if (!chat) return openThread(ref); to.done?.(); openTab(chat, 'mail', ref); navigate(`/c/${chat}`); } }, 6000);
      // El buzón tarda unos segundos en mostrar lo que acaba de salir.
      setTimeout(() => void changed(Promise.resolve()).catch(() => {}), 3000);
    } catch (e) {
      if (live.current) { setError(t('ch.notSentWhy', { why: errorText(e) })); setBusy(null); } else toast(t('ch.notSentWhy', { why: errorText(e) }), { label: t('ch.open'), run: () => openNewMail(to) }, 8000);
    }
  };
  /** Lo que falta para que salga, dicho antes de intentarlo. */
  const lacks = () => { const odd = Object.values(half.current).find(Boolean), y = now.current; return odd ? t('ch.badCc', { email: odd }) : !y.to.length ? t('ch.noTo') : !y.body.trim() && !y.files.length ? t('ch.noText') : null; };
  const submit = () => {
    if (busy != null || !box) return;
    const no = lacks();
    if (no) setError(no); else if (now.current.subject.trim()) void send(); else onYes(t('ch.noSubjectAsk'), t('ch.send'), send, true);
  };
  const look = () => { const no = lacks(), y = now.current; if (no) setError(no); else openPreview({ via: 'mail', provider: box?.provider, from: { name: d.me.name, sub: box?.email }, to: y.to, cc: y.cc, bcc: y.bcc, subject: y.subject.trim(), text: y.body.trim(), files: y.files }, box ? { label: t('ch.send'), run: submit } : undefined); };
  if (boxes && !boxes.length) return <Modal title={t('ch.newMail')} onClose={onClose}><Connect kind="mail" text={t('ch.noBox')} /></Modal>;
  return (
    <Modal title={t('ch.newMail')} onClose={onClose} className="ch-compose">
      <form className={`ch-letter ${over ? 'is-over' : ''}`} onSubmit={(e) => { e.preventDefault(); submit(); }} onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submit(); } }} {...takesFiles(files.add, setOver)}>
        <fieldset disabled={busy != null}>
          {FIELDS.map(([f, label]) => (f === 'to' || more[f]) && (
            <AddressRow key={f} label={t(label)} list={x[f]} known={known} taken={taken} auto={f === 'to' ? !x.to.length : last === f} hint={f === 'bcc' ? t('ch.bccHow') : undefined} onText={(v) => { half.current[f] = v; setError(null); }} onChange={(l) => write({ [f]: l })}>
              {f === 'to' && !(more.cc && more.bcc) && <span className="ch-addr-more">{(['cc', 'bcc'] as const).map((k) => !more[k] && <button key={k} type="button" className="link-btn" onClick={() => { setMore({ ...more, [k]: true }); setLast(k); }}>{t(k === 'cc' ? 'ch.cc' : 'ch.bcc')}</button>)}</span>}
            </AddressRow>))}
          {dead && <p className="ch-dead" role="status">{t(dead.includes(',') ? 'ch.bouncedMany' : 'ch.bounced', { emails: dead })}</p>}
          {gone.length > 0 && <p className="ch-dead is-gone" role="status">{goneSays(gone, 'left.inNew', 'left.inNewMany')}</p>}
          <input className="ch-line" autoFocus={x.to.length > 0 && !x.subject} value={x.subject} maxLength={300} placeholder={t('ch.subject')} aria-label={t('ch.subject')} onChange={(e) => write({ subject: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey) { e.preventDefault(); (e.currentTarget.nextElementSibling as HTMLElement | null)?.focus(); } }} />
          <textarea className="ch-line" rows={8} autoFocus={!!x.subject && x.to.length > 0} value={x.body} maxLength={20000} placeholder={t('ch.body')} aria-label={t('ch.body')} onChange={(e) => write({ body: e.target.value })} />
          <FileTray files={x.files} onRemove={files.remove} />
        </fieldset>
        {(error || files.bad) && <p className="error" role="alert">{error ?? files.bad}</p>}
        <div className="ch-letter-bar">
          <button className="btn primary" disabled={busy != null || !boxes}><Icon name="send" size={16} /><span role={busy != null ? 'status' : undefined}>{busy == null ? t('ch.sendShort') : busy > 0 && x.files.length ? t('ch.sendingPart', { p: Math.round(busy * 100) }) : t('ch.sending')}</span></button>
          <button type="button" className="icon-btn" disabled={busy != null} title={t('ch.attach')} aria-label={t('ch.attach')} onClick={files.pick}><Icon name="clip" size={20} /></button>
          <button type="button" className="icon-btn" disabled={busy != null} title={t('ch.seeHow')} aria-label={t('ch.seeHow')} onClick={look}><Icon name="eye" size={20} /></button>
          <span className="grow" />
          {(boxes?.length ?? 0) > 1 && <select className="ch-from" aria-label={t('ch.from')} title={t('ch.from')} disabled={busy != null} value={from} onChange={(e) => setFrom(Number(e.target.value))}>{boxes!.map((b, i) => <option key={`${b.provider}${b.account}`} value={i}>{b.email}</option>)}</select>}
          {dirty && busy == null && <button type="button" className="icon-btn" title={t('ch.discardMail')} aria-label={t('ch.discardMail')} onClick={() => { const was = now.current; letters.delete(id); onClose(); toast(t('ch.discarded'), { label: t('ch.undo'), run: () => { letters.set(id, was); openNewMail(to); } }, 6000); }}><Icon name="trash" size={19} /></button>}
        </div>
      </form>
    </Modal>
  );
}
