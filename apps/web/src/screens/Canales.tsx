/**
 * Lo hablado por correo, por WhatsApp y por Teams, dentro del chat (CH140, docs/CORREO.md › Hilos como chat, docs/WHATSAPP.md › Con quién
 * hablo y docs/TEAMS.md).
 * Llega después de que la app abre, en los ratos libres; la fila de canales, que sí va con el arranque, está en ChannelBar.tsx.
 * - <ChannelSpot>: en esa fila, lo que hay dentro del canal que se ve: los números de WhatsApp, el chat de Teams o el correo abierto.
 * - <ChannelView>: los mensajes de cada canal como burbujas; «Todo» los junta por fecha, con un renglón por hilo de correo. Aquí se
 *   empieza a buscar: antes de tocar la pestaña no se le pide nada a WhatsApp, a Teams ni al correo.
 * - <ChannelEmpty>: en un chat donde todavía no hay nada por chaggu, los correos que sí hay.
 * - <ChannelComposer>: una sola caja, que sale por chaggu. Contestar por otro canal es escogerlo. Lo enviado se ve de una vez, con por
 *   dónde salió. Un correo se muestra antes como le va a llegar: no se puede borrar después.
 * - La foto y el nombre de quien escribió llevan a su ficha, esté o no en chaggu; <Crowd> dice cuántos son y abre quiénes están (Quienes.tsx).
 * - <ThreadInCard>: un hilo llevado al chat, dentro de su tarjeta. Ahí los nombres no se tocan: la ve todo el chat. <ThreadPane> y <TalkPane>: un hilo o un chat de Teams, fuera de un chat.
 * Teams se pinta como WhatsApp (`isTeams`), con una diferencia: Microsoft no deja preguntar cada tantos segundos si llegó algo. Se lee al
 * abrirlo, al volver a la ventana, después de escribir y al tocar «Actualizar»; por eso dice desde cuándo está al día.
 * Todo es privado de quien mira hasta que lo lleva al chat. La ficha está en CanalesFicha.tsx y la gente de una relación en Gente.tsx.
 */
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react';
import { TEAMS, asksFor, bouncedIn, cleanSubject, forwardedFrom, isDesk, isMailer, isRecent, isRobot, mayAsk, personKey, phoneText, waSame, type BootstrapDTO, type ConversationDTO, type MailAddressDTO, type MailThreadDTO, type MailThreadFullDTO, type MailThreadListDTO, type MessageDTO, type PersonDTO, type QuotedMail, type SharedMailDTO, type WaTalkDTO, type WaWithDTO } from '@tiecoms/contracts';
import { client, useClient } from '../app-client.ts';
import { liftBubble } from '../bubble-lift.ts';
import { opened, openedTalk, type Channel } from '../canales-base.ts';
import { answered, canales, chagguItems, changed, foldRows, forget, goOut, goingItems, holding, isTeams, listKey, loadBook, loadList, loadMarks, loadMore, loadTalk, loadTeams, loadThread, loadWa, mailItems, mailsOf, olderTalk, openTab, partOf, personOf, routeOf, rowItems, rowOf, settle, sidesOf, talkAt, talkKey, threadAt, threadKey, together, useCanales, useReal, viaOf, waItems, withGoing, type Due, type Going, type Item, type Loaded, type Part, type Staged, type Tab, type TalkRef, type ThreadLine, type ThreadRef, unsaved } from '../canales.ts';
import { isTaskActivity } from '../chat-activity.ts';
import { isReadTransparentMessage, readThroughVisible, visibleMessageSeqs } from '../chat-nav.ts';
import { groupsWith } from '../add-invite.ts';
import { onYes } from '../asking.tsx';
import { NO_EDITS, editList, listsOf, namesIn, sameEdits, type Field } from '../correo-nuevo.ts';
import { aimOf, aimed, answersBack, apartIn, asksIn, branches, circlesOf, everyoneIn, hereOf, justTo, reaches, toName, type Aim, type Aimed, type Branch } from '../correo-ramas.ts';
import { firmOfMail } from '../gente.ts';
import { errorText, getLang, locale, systemText, t } from '../i18n.ts';
import { Icon } from '../icons.tsx';
import { openAttendees, openCompany, openInvite, openMailOriginal, openMailPerson, openMailShare, openNewMail, openPersonProfile, openRecipients, openWaPerson, openWaShare, turnOnWaSend } from '../later.tsx';
import { ChagguIcon, ProviderIcon, TeamsIcon, WaIcon, openRemoteFile } from '../mail-bits.tsx';
import { copyText, menuProps, openMenuAbove, openMenuAt, toast, type MenuItem } from '../menu.tsx';
import { cursorIn, goChaggu, writeIn } from '../direct.ts';
import { BASE, navigate, peoplePath } from '../router.ts';
import { holding as keeps } from '../leaving.ts';
import { goneSays, useGoneAmong } from '../left-ui.tsx';
import { Avatar, authorOf, conversationTitle, directOtherId, faceById, orgById, personById, personInk } from '../ui.tsx';
import { captureWaPrivacy } from '../wa-privacy-ui.tsx';
import { asMyself } from './AnonMode.tsx';
import { AttachmentsView } from './Attachments.tsx';
import { AddressRow, FileThere, FileTray, FilesIn, openPreview, takesFiles, useFiles, useKnownMails, type Look } from './Escribir.tsx';
import { RichText } from './RichText.tsx';
import { TopicTag } from './Topics.tsx';
import { waChatPath } from './WaInbox.tsx';
import '../canales.css';

// ---------- Cómo se escribe ----------
export const firstName = (s: string) => s.split(/[\s@]/)[0]!;
export const nameOf = (p: MailAddressDTO) => p.name || p.email;
/** De qué es el hilo, sin los «Re:» y «Fwd:» que se le van pegando. */
export const subjectOf = (s: string | null | undefined) => cleanSubject(s ?? '') || t('mail.noSubject');
/** Por su primer nombre; completo si es el buzón de una empresa o si en ese hilo hay otra persona que se llama igual: «Francisco sumó a Francisco» no dice nada. */
export const callOf = (p: MailAddressDTO, among: readonly MailAddressDTO[]) => { const f = firstName(nameOf(p)); return isDesk(p) || among.some((x) => firstName(nameOf(x)).toLowerCase() === f.toLowerCase() && personKey(x) !== personKey(p)) ? nameOf(p) : f; };
const hour = (iso: string) => new Date(iso).toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' });
const daysAgo = (iso: string) => Math.round((new Date().setHours(0, 0, 0, 0) - new Date(iso).setHours(0, 0, 0, 0)) / 86400_000);
const dayOf = (iso: string) => {
  const d = new Date(iso), diff = daysAgo(iso);
  return diff === 0 ? t('day.today') : diff === 1 ? t('day.yesterday') : d.toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long', ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' as const } : {}) });
};
export const short = (iso: string) => { const n = daysAgo(iso), d = new Date(iso); return n <= 0 ? hour(iso) : n === 1 ? t('day.yesterday').toLowerCase() : d.toLocaleDateString(locale(), { day: 'numeric', month: 'short', ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' as const } : {}) }); };
/** Dentro de una frase: «hoy», «ayer», «el 28 dic». */
export const onDay = (iso: string) => { const n = daysAgo(iso); return n <= 0 ? t('day.today').toLowerCase() : n === 1 ? t('day.yesterday').toLowerCase() : t('ch.onDay', { d: short(iso) }); };
/** Cuánto lleva: «10:15», «ayer», «hace 3 días». */
export const ago = (iso: string) => { const n = daysAgo(iso); return n <= 0 ? hour(iso) : n === 1 ? t('day.yesterday').toLowerCase() : n < 60 ? t('ch.daysAgo', { n }) : n < 730 ? t('ch.monthsAgo', { n: Math.round(n / 30.4) }) : t('ch.yearsAgo', { n: Math.floor(n / 365) }); };
/** Lo mismo dentro de una frase: «escribió a la 1:33», «desde las 9:15», «desde ayer». */
const inPhrase = (iso: string, key: 'ch.wroteAt' | 'ch.sinceAt') => (daysAgo(iso) > 0 ? ago(iso) : t(new Date(iso).getHours() % 12 === 1 ? `${key}One` : key, { h: hour(iso) }));
export const nMails = (n: number) => (n === 1 ? t('ch.oneMail') : t('ch.nMails', { n }));
export const flat = (s: string) => s.replace(/\s+/g, ' ').trim();
/** El resumen de un correo en una lista. De uno reenviado sin comentario solo llega el encabezado: se dice qué es. */
export const snip = (s: string) => { const by = forwardedFrom(s); return by ? t('ch.fwdOf', { name: by }) : s; };
export const names = (list: readonly MailAddressDTO[], among = list) => { const n = [...new Map(list.map((p) => [personKey(p), callOf(p, among)])).values()]; return n.length > 3 ? `${n.slice(0, 2).join(', ')} +${n.length - 2}` : listed(n); };
/** «Ana, Luz e Inés». */
const listed = (n: string[]) => (Intl.ListFormat ? new Intl.ListFormat(locale(), { type: 'conjunction' }).format(n) : n.join(', '));
const at = (el: HTMLElement, items: MenuItem[], wide = 200) => { const r = el.getBoundingClientRect(); openMenuAt(r.right - wide, r.bottom + 4, items); };
const oops = (e: unknown) => toast(errorText(e));
/** Cuántos chats de WhatsApp, y cuántos de Teams, entran en «Todo»; y cuántos hilos se ofrecen al escoger por dónde sale. */
const WA_IN_ALL = 3, MAILS_TO_PICK = 3;
/** De dónde es un chat: su nombre y su ícono. */
export const byName = (r: Pick<TalkRef, 'accountId'>) => (isTeams(r) ? 'Teams' : 'WhatsApp');
export const TalkIcon = ({ r, size }: { r: Pick<TalkRef, 'accountId'>; size: number }) => (isTeams(r) ? <TeamsIcon size={size} /> : <WaIcon size={size} />);
export const talkTitle = (x: Pick<WaTalkDTO, 'phone' | 'name' | 'isGroup'>) => (!x.isGroup && x.phone ? phoneText(x.phone) : x.name);
/** De un número: si es del trabajo o personal, y en cuál de mis cuentas está si lo tengo en dos. De Teams, con qué cuenta escribe. */
export function talkSub(x: WaTalkDTO, w: Pick<WaWithDTO, 'numbers' | 'chats'>): string {
  if (isTeams(x) && !x.isGroup) return x.owner?.email ?? '';
  const n = x.phone ? w.numbers.find((y) => waSame(y.address).includes(x.phone!)) : null;
  return [n && t(`ch.${n.label}`), !!x.phone && w.chats.some((y) => y !== x && y.phone === x.phone) && x.accountLabel, x.isGroup && x.participants ? t('ch.nPeople', { n: x.participants }) : null].filter(Boolean).join(' · ');
}
/** Abrir ese chat en la app de WhatsApp. */
export const waLink = (phone: string) => `https://wa.me/${phone}`;
export const openWaApp = (phone: string) => window.open(waLink(phone), '_blank', 'noopener');

/** Si esa lista es de una sola persona y ya no trabaja ahí, desde cuándo: lo que pidió antes de irse ya no espera respuesta. */
function useGoneSince(key: string): string | null {
  return useClient((s) => {
    const d = s.data, [where, id] = key.split('/') as [string, string], conv = where === 'chat' ? d?.conversations.find((c) => c.id === id && c.kind === 'direct') : null;
    return (d && faceById(d, where === 'person' ? id : conv && directOtherId(d, conv))?.left?.at) || null;
  });
}
export type Threads = Omit<MailThreadListDTO, 'threads'> & { threads: ThreadLine[] };
export function useList(key: string): Loaded<Threads> | undefined {
  const x = useCanales((s) => s.lists[key]), going = useCanales((s) => s.going), gone = useGoneSince(key);
  return useMemo(() => {
    if (!x?.data) return x as Loaded<Threads> | undefined;
    const threads = withGoing(x.data.threads, going);
    const past = (th: ThreadLine) => !!gone && th.owed && (th.ask ?? th.last).at <= gone;
    return threads.some(past) ? { ...x, data: { ...x.data, threads: threads.map((th) => (past(th) ? { ...th, owed: false } : th)) } } : threads === x.data.threads ? x : { ...x, data: { ...x.data, threads } };
  }, [x, going, gone]);
}
function useTalks(kind: 'wa' | 'teams', key: string): Loaded<WaWithDTO> | undefined {
  const x = useCanales((s) => s[kind][key]), gone = useGoneSince(key);
  return useMemo(() => (gone && x?.data?.chats.some((c) => c.owed && c.owed.at <= gone) ? { ...x, data: { ...x.data, chats: x.data.chats.map((c) => (c.owed && c.owed.at <= gone ? { ...c, owed: null } : c)) } } : x), [x, gone]);
}
export const useWaOf = (key: string) => useTalks('wa', key);
export const useTeamsOf = (key: string) => useTalks('teams', key);
/** Lo que se ve aquí es de mis cuentas: nadie más lo está viendo. */
const OnlyMe = () => <span className="ch-lock" title={t('ch.onlyYou')}><Icon name="lock" size={12} /><span>{t('ch.onlyYou')}</span></span>;
/** Qué ha hecho alguien en ese hilo, en palabras. */
export const factsOf = (th: MailThreadFullDTO, p: Part): string[] => [
  // De un hilo muy largo solo se leen los últimos: no se puede decir cuántas veces.
  p.last ? (p.wrote > 1 && !th.cut ? t('ch.wroteN', { n: p.wrote, when: onDay(p.last) }) : t(th.cut ? 'ch.wroteLast' : 'ch.wroteOnce', { when: onDay(p.last) })) : t(p.copied ? 'ch.onlyCopy' : 'ch.wroteNone'),
  ...(p.added ? [p.added.by ? t('ch.cameBy', { when: onDay(p.added.at), who: callOf(p.added.by, th.people) }) : t('ch.cameByMe', { when: onDay(p.added.at) })] : []),
  ...(p.out ? [t('ch.notInLast')] : p.apart ? [t('ch.onlyApart')] : []),
];
/** Lo mismo, de lo mío. */
export function iWrote(th: MailThreadFullDTO): string {
  const mine = th.items.filter((i) => i.mine), last = mine.at(-1);
  return !last ? t('ch.iWroteNone') : mine.length > 1 && !th.cut ? t('ch.iWroteN', { n: mine.length, when: onDay(last.at) }) : t(th.cut ? 'ch.iWroteLast' : 'ch.iWroteOnce', { when: onDay(last.at) });
}
/** Escribe desde otro dominio: hay que mirarlo dos veces, sobre todo si pide plata. */
export const movedText = (p: Part) => (p.moved ? t('ch.moved', { when: onDay(p.moved.at), email: p.moved.email }) : null);
/** Todos con los que se habla de una empresa, esté o no en chaggu. Si ya es lo que se ve, solo sobra la ficha que está encima. */
export const openTheirPeople = (key: string) => { const to = peoplePath(key); if (location.pathname === BASE + to) window.dispatchEvent(new Event('chaggu:navigate')); else navigate(to); };
/** El nombre de una empresa lleva a su ficha; de una que no está en chaggu, lo que hay es su gente. */
export const openFirm = (key: string) => (key.startsWith('org:') ? openCompany(key) : openTheirPeople(key));
const useSides = (r: ThreadRef | null, th: MailThreadFullDTO | null | undefined) => { const d = useClient((s) => s.data)!, book = useCanales((s) => s.book); return useMemo(() => (r && th ? sidesOf(d, book, th) : []), [d.people, d.organizations, th, book]); };
/** Cuántos son en un hilo, con sus caras: un toque dice quién es quién. Si es con una sola persona no hace falta. Quien solo está en un aparte no cuenta: los demás no saben que está. */
export function Crowd({ r }: { r: ThreadRef }) {
  const d = useClient((s) => s.data)!, th = useCanales((s) => s.threads[threadKey(r)]?.data), apart = useMemo(() => (th ? apartIn(th) : new Set<string>()), [th]);
  const every = useSides(r, th).flatMap((s) => s.list).filter((p) => !p.emails.every(isRobot)), all = every.filter((p) => !p.emails.every((e) => apart.has(e))), n = all.length + 1;
  if (every.length < 2) return null;
  return <button type="button" className="ch-crowd" aria-label={t('ch.whoHereN', { n })} title={t('ch.whoHere')} onClick={() => openAttendees(r)}><span className="ch-faces" aria-hidden="true">{all.slice(0, 3).map((p) => <Avatar key={p.key} person={faceById(d, p.personId) ?? stranger(p.name, p.emails.at(-1)!)} org={null} size={22} />)}</span><Icon name="people" size={16} /><span>{n}</span></button>;
}
/** La cara de quien no está en chaggu: sus iniciales, siempre del mismo color aunque escriba desde dos correos. */
export const stranger = (name: string, address: string) => ({ id: personKey({ name, email: address }), name, kind: 'human' }) as PersonDTO;
const rowFor = (list: Loaded<Threads> | undefined, r: ThreadRef) => list?.data?.threads.find((x) => threadKey(x) === threadKey(r));
/** En la fila de canales, después de la raya: el correo abierto, o el chat de WhatsApp o de Teams que se ve. */
export function ChannelSpot({ conv, ch }: { conv: ConversationDTO; ch: Channel }) {
  const key = listKey('chat', conv.id), list = useList(key), wa = useWaOf(key), teams = useTeamsOf(key), ref = opened(ch, list), talk = openedTalk(ch, wa, teams), w = (ch.tab === 'teams' ? teams : wa)?.data, full = useCanales((s) => (ref ? s.threads[threadKey(ref)]?.data : null));
  if (!ref) return talk && w ? <TalkSpot conv={conv} talk={talk} w={w} /> : null;
  const head = rowFor(list, ref), only = list?.data?.threads.length === 1 && !list.data.next, subject = subjectOf(full?.subject || head?.subject);
  return (
    <>
      {!!ch.thread && !only && <button type="button" className="icon-btn" aria-label={t('ch.back')} title={t('ch.back')} onClick={() => openTab(conv.id, 'mail')}><Icon name="back" size={18} /></button>}
      <b className="ellipsis" title={subject}>{subject}</b><OnlyMe /><span className="grow" /><Crowd r={ref} />
      {full?.lastId && <button type="button" className="btn small" aria-label={t('ch.bring')} title={t('ch.bring')} onClick={() => shareThread(conv.id, full, conv.kind === 'direct' ? hereOf(head, full) : undefined)}><Icon name="share" size={15} /><span>{t('ch.bring')}</span></button>}
      {!unsaved(ref) && <button type="button" className="icon-btn" aria-label={t('ch.moreMenu')} onClick={(e) => at(e.currentTarget, [unlinkItem(conv, ref, !!head?.linked)])}><Icon name="more" size={18} /></button>}
    </>
  );
}
/** Con cuál de sus números se está hablando. Si hay varios, se cambia ahí mismo. */
function TalkSpot({ conv, talk, w }: { conv: ConversationDTO; talk: WaTalkDTO; w: WaWithDTO }) {
  const many = w.chats.length > 1, chip = (x: WaTalkDTO) => (x.isGroup ? x.name : talkSub(x, w) || talkTitle(x));
  // En su chat ya se lee cómo se llama: de Teams basta la cuenta con la que escribe.
  const name = conv.kind === 'direct' && isTeams(talk) && !talk.isGroup && talkSub(talk, w) || talkTitle(talk);
  const facts = [many ? chip(talk) !== name && name : talkSub(talk, w) !== name && talkSub(talk, w), w.accounts.length > 1 && t('ch.inMine', { account: talk.accountLabel })].filter(Boolean).join(' · ');
  return (
    <>
      {many ? <div className="ch-picks" role="group" aria-label={t('ch.whichChat', { by: byName(talk) })}>{w.chats.map((x) => (
        <button key={talkKey(x)} type="button" className={`ch-pick ${x === talk ? 'is-on' : ''}`} aria-pressed={x === talk} title={[talkTitle(x), w.accounts.length > 1 && t('ch.inMine', { account: x.accountLabel })].filter(Boolean).join(' · ')} onClick={() => openTab(conv.id, viaOf(x), x)}>
          <span className="ellipsis">{chip(x)}</span>{x !== talk && (x.owed || x.unread > 0) && <i className="ch-dot" />}
        </button>))}</div> : <b className="ellipsis">{name}</b>}
      {facts && <span className="ch-facts ellipsis">{facts}</span>}<OnlyMe /><span className="grow" />
      <button type="button" className="icon-btn" aria-label={t('ch.moreMenu')} onClick={(e) => at(e.currentTarget, talkMenu(conv, talk), 230)}><Icon name="more" size={18} /></button>
    </>
  );
}
/** Quitar un hilo de este chat: deja de salir aquí, solo para mí. */
const unlinkItem = (conv: ConversationDTO, th: ThreadRef, linked: boolean): MenuItem => ({
  label: t('ch.unlink'), icon: '×', onSelect: () => {
    const to = (state: 'linked' | 'hidden' | null) => changed(client.linkMailThread(conv.id, { provider: th.provider, threadId: th.id, state })).then(() => loadList('chat', conv.id, true));
    void to('hidden').then(() => { openTab(conv.id, 'mail'); toast(t('ch.unlinked'), { label: t('ch.undo'), run: () => void to(linked ? 'linked' : null).catch(oops) }); }).catch(oops);
  },
});
/** Lo mismo con un chat de WhatsApp o de Teams. */
export const linkTalk = (conversationId: string, x: TalkRef, state: 'linked' | 'hidden' | null) => changed(isTeams(x) ? client.linkTeamsChat(conversationId, { chatId: x.jid, state }) : client.linkWaChat(conversationId, { accountId: x.accountId, jid: x.jid, state }));
const unlinkTalk = (conv: ConversationDTO, x: WaTalkDTO): MenuItem => ({
  label: t('ch.unlink'), icon: '×', onSelect: () => {
    const to = (state: 'linked' | 'hidden' | null) => linkTalk(conv.id, x, state).then(() => (isTeams(x) ? loadTeams : loadWa)('chat', conv.id, true));
    void to('hidden').then(() => { openTab(conv.id, viaOf(x)); toast(t('ch.unlinkedBy', { by: byName(x) }), { label: t('ch.undo'), run: () => void to(x.linked ? 'linked' : null).catch(oops) }); }).catch(oops);
  },
});
/** El mismo chat, allá. */
export const openInTeams = (x: Pick<WaTalkDTO, 'webUrl'>): MenuItem[] => (x.webUrl ? [{ label: t('ch.openBy', { by: 'Teams' }), icon: '↗', onSelect: () => { window.open(x.webUrl, '_blank', 'noopener'); } }] : []);
const talkMenu = (conv: ConversationDTO, x: WaTalkDTO): MenuItem[] => (isTeams(x) ? [...openInTeams(x), unlinkTalk(conv, x)] : [
  { label: t('ch.openFull'), icon: '↗', onSelect: () => navigate(waChatPath(x)) },
  ...(x.phone && !x.isGroup ? [{ label: t('ch.openBy', { by: 'WhatsApp' }), icon: '✆', onSelect: () => { openWaApp(x.phone!); } }, { label: t('ch.copyPhone'), icon: '⧉', onSelect: () => void copyText(phoneText(x.phone!)).then(() => toast(t('ch.copied'), undefined, 1500)) }] : []),
  { divider: true }, unlinkTalk(conv, x),
]);
/** A un grupo se lleva solo lo que vieron todos los del hilo. En el chat entre dos (`here`), también lo que se habló aparte con esa persona. */
export const shareThread = (conversationId: string | undefined, th: MailThreadFullDTO, here?: MailThreadDTO['here']) => {
  const on = here ? aimOf(th, here).on : null, { lastId } = circlesOf(th).find((c) => c.id === on)!, last = th.items.find((i) => i.id === lastId) ?? th.items.at(-1)!;
  openMailShare({ provider: th.provider, conversationId, whole: true, item: { provider: th.provider, id: lastId, threadId: th.id, from: last.from, to: last.to, subject: th.subject, snippet: '', date: last.at, unread: false, hasAttachments: th.items.some((i) => i.files.length > 0), box: last.mine ? 'sent' : 'inbox' } });
};

// ---------- Una burbuja ----------
function Face({ d, i }: { d: BootstrapDTO; i: Item }) {
  const p = faceById(d, i.author.personId);
  return <Avatar person={p ?? stranger(i.author.name, i.author.key)} org={p ? orgById(d, p.orgId) : null} size={30} />;
}
/** A la ficha de quien lo escribió. Nada si es anónimo, un robot, o alguien de Teams de quien solo se sabe el nombre. */
export function cardOf(d: BootstrapDTO, i: Pick<Item, 'author' | 'thread' | 'conv'>): (() => void) | undefined {
  const p = faceById(d, i.author.personId);
  if (p) return p.id === d.me.id || p.kind === 'agent' ? undefined : () => openPersonProfile(p, i.conv);
  if (i.thread) return isRobot(i.author.key) ? undefined : () => openMailPerson({ email: i.author.key, name: i.author.name }, i.thread);
  return i.author.phone ? () => openWaPerson(i.author.phone!, i.author.name) : undefined;
}
const LONG = 460;
const LINK = /(https?:\/\/[^\s<>()"']{3,500})/;
const linkify = (s: string): ReactNode => s.split(LINK).map((x, i) => (i % 2 ? <a key={i} href={x} target="_blank" rel="noopener noreferrer nofollow">{x.length > 60 ? `${x.slice(0, 57)}…` : x}</a> : x));

/** De qué canal es. */
const Via = ({ i, size }: { i: Pick<Item, 'thread' | 'talk'>; size: number }) => (i.thread ? <ProviderIcon provider={i.thread.provider} size={size} /> : i.talk ? <TalkIcon r={i.talk} size={size} /> : <ChagguIcon size={size} />);
/**
 * Debajo de lo mío: cómo va y por dónde salió. Se dice de lo que va saliendo y de lo último que mandé, que es cuando uno se pregunta si
 * llegó y cómo quedó.
 */
function Sent({ i, look }: { i: Item; look: () => void }) {
  const g = i.going;
  if (g?.state === 'failed') return <div className="ch-under is-bad" role="alert"><span>{t('ch.notSentWhy', { why: errorText(g.error) })}</span> <button type="button" className="link-btn" onClick={g.again}>{t('ch.retry')}</button> <button type="button" className="link-btn" onClick={g.edit}>{t('ch.edit')}</button></div>;
  if (g && g.state !== 'sent') return <div className="ch-under" role="status">{g.state === 'queued' ? t('grid.waQueued') : g.part && g.files.length ? t('ch.sendingPart', { p: Math.round(g.part * 100) }) : t('ch.sending')}</div>;
  return <div className="ch-under" role="status"><Icon name="check" size={13} /><span>{i.talk ? t('ch.sentBy', { by: byName(i.talk) }) : t('ch.sentByMail')}</span> <button type="button" className="link-btn" onClick={look}>{t('ch.seeLook')}</button></div>;
}
/** A quiénes les llegó un correo que no vieron los demás. */
const aloneText = (i: Item) => { const who = i.only ?? []; return !who.length ? t('ch.alone') : t(i.mine ? 'ch.aloneTo' : 'ch.aloneWith', { names: names(who) }); };
/** Lleva a otro correo del mismo hilo y lo señala. Si no está a la vista, se abre como llegó. */
function jumpTo(from: Element, id: string, thread: Item['thread']) {
  const el = from.closest('.ch-msgs')?.querySelector<HTMLElement>(`[data-mail="${CSS.escape(id)}"]`);
  if (!el) return thread && openMailOriginal(thread.provider, id, thread.subject);
  el.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  el.classList.remove('is-flash'); void el.offsetWidth; el.classList.add('is-flash'); setTimeout(() => el.classList.remove('is-flash'), 1800);
}
/** Lo que un correo trae adentro: el que reenvía o, si me sumaron después, lo que venían hablando. Lo que ya se lee en el hilo no se repite: se va hasta allá. */
function Inside({ i, known }: { i: Item; known?: ReadonlyMap<string, Item> }) {
  const [all, setAll] = useState(false), list = i.quoted!, shown = all ? list : i.fwd ? list.slice(-1) : [], more = list.length - shown.length;
  return (
    <div className="ch-inside">
      {i.fwd ? <span className="ch-inside-top"><Icon name="forward" size={13} />{t('ch.forwarded')}</span> : <button type="button" className="ch-inside-top" aria-expanded={all} onClick={() => setAll(!all)}><Icon name="thread" size={13} />{t('ch.before')}<small>{nMails(list.length)}</small><Icon name="down" size={13} /></button>}
      {i.fwd && more > 0 && <button type="button" className="link-btn" onClick={() => setAll(true)}>{t('ch.earlier', { n: more })}</button>}
      {shown.map((q, n) => <Quoted key={n} q={q} there={q.id ? known?.get(q.id) : undefined} thread={i.thread} />)}
    </div>
  );
}
function Quoted({ q, there, thread }: { q: QuotedMail; there?: Item; thread: Item['thread'] }) {
  const [full, setFull] = useState(false), long = q.text.length > LONG + 120, day = there?.at ?? q.at, who = q.from ? nameOf(q.from) : there?.author.name;
  const top = <span className="ch-q-top">{who && <b>{who}</b>}{day && <small>{daysAgo(day) > 0 ? `${short(day)}, ${hour(day)}` : hour(day)}</small>}</span>;
  if (q.id) return <button type="button" className="ch-q is-there" title={t('ch.seeThat')} onClick={(e) => jumpTo(e.currentTarget, q.id!, thread)}>{top}{there && <span className="ellipsis">{flat(there.text)}</span>}</button>;
  return <div className="ch-q">{top}{(long && !full ? `${q.text.slice(0, LONG).replace(/\s+\S*$/, '')}…` : q.text).split(/\n{2,}/).map((x, n) => <p key={n}>{linkify(x)}</p>)}{long && <button type="button" className="link-btn" aria-expanded={full} onClick={() => setFull(!full)}>{t(full ? 'ch.less' : 'ch.more')}</button>}</div>;
}
export function Bubble({ d, i, cont, showChannel, id, menu, look, chips, alone, back, known }: { d: BootstrapDTO; i: Item; cont: boolean; showChannel?: boolean; id?: string; menu?: () => MenuItem[]; /** Decir debajo por dónde salió, y esto al querer ver cómo llegó. */ look?: () => void; /** No lo vieron todos, y aquí hay que decirlo. */ alone?: boolean; /** Contesta a uno de más atrás. */ back?: Item; /** Los demás de ese hilo. */ known?: ReadonlyMap<string, Item>; /** En la tarjeta que ve todo el chat: los archivos sin bajarlos hasta que los abran, y los nombres sin su ficha. */ chips?: boolean }) {
  const [full, setFull] = useState(false), long = i.text.length > LONG + 120, right = i.mine || i.ours, topic = useClient((s) => (i.topicId && i.conv ? s.topics[i.conv]?.find((x) => x.id === i.topicId) : undefined));
  const text = long && !full ? `${i.text.slice(0, LONG).replace(/\s+\S*$/, '')}…` : i.text;
  const words = i.text || (i.fwd && i.quoted?.at(-1)?.text) || '', items = (): MenuItem[] => [...(menu?.() ?? []), ...(words ? [{ label: t('common.copy'), icon: '⧉', onSelect: () => void copyText(words) }] : [])];
  const card = cont || i.mine || chips ? undefined : cardOf(d, i), see = t('pp.profile', { name: i.author.name });
  return (
    <div id={id} data-mail={i.thread && !i.going ? i.id : undefined} className={`ch-msg ${right ? 'is-right' : ''} ${i.mine ? 'is-mine' : ''} ${cont ? 'is-cont' : ''} ${i.going ? `is-${i.going.state}` : ''}`} {...menuProps(items)}>
      <span className="ch-face">{!cont && !i.mine && (card ? <button type="button" tabIndex={-1} aria-hidden="true" title={see} onClick={card}><Face d={d} i={i} /></button> : <Face d={d} i={i} />)}</span>
      <div className="ch-main">
        {(alone || (!cont && !i.mine)) && <div className="ch-who" style={i.mine ? undefined : { color: personInk(i.author.personId ?? stranger(i.author.name, i.author.key).id) }}>{!i.mine && <>{card ? <button type="button" className="ch-name" title={see} onClick={card}>{i.author.name}</button> : i.author.name}{i.author.from && <span> · {i.author.from}</span>}</>}{alone && <span className="ch-alone" title={t('ch.aloneHow')}><Icon name="lock" size={10} />{aloneText(i)}</span>}</div>}
        <div className="ch-row">
          <div className="ch-bubble">
            {back && <button type="button" className="ch-re" title={t('ch.answering', { name: back.author.name })} onClick={(e) => jumpTo(e.currentTarget, back.id, i.thread)}><b>{back.mine ? t('ch.youSaid') : firstName(back.author.name)}</b> {flat(back.text) || t('ch.forwarded')}</button>}
            {i.attachments && <AttachmentsView list={i.attachments} plain />}
            {i.text && <div className="ch-text">{i.channel === 'mail' ? text.split(/\n{2,}/).map((x, n) => <p key={n}>{linkify(x)}</p>) : <RichText text={text} plain={(a, b) => linkify(text.slice(a, b))} />}{long && <button type="button" className="link-btn" aria-expanded={full} onClick={() => setFull(!full)}>{t(full ? 'ch.less' : 'ch.more')}</button>}</div>}
            {i.media && <div className="ch-text muted" role="status">{t(i.media === 'pending' ? 'ch.mediaWait' : 'ch.mediaNone')}</div>}
            {!!i.quoted?.length && <Inside i={i} known={known} />}
            {!i.text && !i.files.length && !i.attachments && !i.media && !i.quoted?.length && <div className="ch-text muted">{t(i.card ? 'ch.teamsCard' : 'mail.noBody')}</div>}
            {i.files.length > 0 && (chips ? i.files.map((f, n) => <FileChip key={n} f={f} />) : <FilesIn id={i.id} files={i.files} />)}
            {!!i.bcc?.length && <div className="ch-bcc" title={t('ch.bccHow')}><Icon name="lock" size={11} /> {t('ch.bccLine', { who: names(i.bcc) })}</div>}
            <span className="ch-time">{topic && <TopicTag topic={topic} />}{showChannel && (i.thread || i.talk) && <Via i={i} size={12} />}{hour(i.at)}</span>
          </div>
          <button type="button" className="icon-btn ch-more" aria-label={t('ch.moreMenu')} onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); openMenuAt(r.left, r.bottom + 4, items()); }}><Icon name="more" size={17} /></button>
        </div>
        {look && <Sent i={i} look={look} />}
        {i.reactions.length > 0 && <div className="ch-reacts">{i.reactions.map((r) => <span key={r.emoji + r.by} title={r.by}>{r.emoji} <small>{firstName(r.by)}</small></span>)}</div>}
      </div>
    </div>
  );
}
function FileChip({ f }: { f: Pick<Item['files'][number], 'name' | 'type' | 'path' | 'url'> }) {
  if (f.url) return <FileThere f={f} />;
  const inside = <><Icon name="clip" size={15} /><span className="ellipsis">{f.name}</span></>;
  return f.path ? <button type="button" className="ch-file" title={t('mail.openAttachment')} onClick={() => void openRemoteFile(f.path!, f.name, f.type)}>{inside}</button> : <span className="ch-file">{inside}</span>;
}
const joined = (prev: Item | undefined, i: Item) => !!prev && prev.author.key === i.author.key && prev.mine === i.mine && !i.added?.length && !i.again?.length && !i.left?.length && prev.aside === i.aside && Date.parse(i.at) - Date.parse(prev.at) < 10 * 60_000;
const placeOf = (i: Item) => (i.thread ? threadKey(i.thread) : i.talk ? talkKey(i.talk) : 'chaggu');

/** Un correo que no llegó, y a quién. */
const lost = (emails: readonly string[]) => (emails.length ? t(emails.length > 1 ? 'ch.bouncedMany' : 'ch.bounced', { emails: emails.join(', ') }) : t('ch.bouncedSome'));
/** Varios hilos de correo seguidos, en una sola tarjeta: un renglón cada uno, y los que no piden nada quedan guardados. */
function MailRun({ rows, onOpen }: { rows: readonly ThreadLine[]; onOpen: (th: ThreadLine) => void }) {
  const [all, setAll] = useState(false), { shown, more } = all ? { shown: rows, more: 0 } : foldRows(rows);
  return (
    <div className="ch-threads ch-run">
      {more > 0 && <button type="button" className="ch-run-more" onClick={() => setAll(true)}>{t('ch.moreRows', { n: more })}</button>}
      {shown.map((th) => <ThreadRow key={threadKey(th)} th={th} slim onOpen={() => onOpen(th)} />)}
    </div>
  );
}
interface Flow {
  d: BootstrapDTO; items: Item[]; menu: (i: Item) => MenuItem[]; look: (i: Item) => void; /** Al cambiar de canal, un botón que lleva a ese sitio. */ onHop?: (i: Item) => void; /** Abrir un hilo de correo. */ onRow?: (th: ThreadLine) => void; /** Cómo se llama la fila de un mensaje de chaggu. */ rowId?: (seq: number) => string;
  /** El hilo que se ve: por él se sabe qué va aparte. */ th?: MailThreadFullDTO | null; /** Ya se está dentro de un aparte, y estos son los demás correos del hilo. */ among?: ReadonlyMap<string, Item>;
}
/** Quiénes están en un aparte, sin contarme. */
const whoIn = (b: Branch) => { const end = b.items.at(-1)!; return [...(end.mine ? [] : [writer(end)]), ...(end.only ?? [])]; };
/** Lo que se habló aparte mientras los demás seguían con lo suyo: junto, donde quedó, y cerrado si después el hilo siguió. */
function Apart({ b, last, flow }: { b: Branch; last: boolean; flow: Flow }) {
  const [open, setOpen] = useState(last), end = b.items.at(-1)!, who = whoIn(b), called = who.length ? names(who) : t('ch.you'), th = flow.th, waits = !!th && asksIn(th, [b.branch]).length > 0, from = short(b.items[0]!.at), to = short(end.at);
  return (
    <section className={`ch-apart ${open ? 'is-open' : ''}`}>
      <button type="button" className="ch-apart-top" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="lock" size={15} />
        <span className="grow"><span className="ch-l1"><b className="ellipsis">{t('ch.apart', { names: called })}</b>{waits && <Owed />}<small className="ch-at">{from === to ? to : `${from} – ${to}`}</small></span>
          <span className="ellipsis muted">{open ? nMails(b.items.length) : `${end.mine ? t('ch.youSaid') : firstName(end.author.name)}: ${flat(end.text) || t('ch.forwarded')}`}</span></span>
        {!open && <span className="ch-n">{b.items.length}</span>}<Icon name="down" size={16} />
      </button>
      {open && <div className="ch-apart-in"><Stream {...flow} items={b.items} />{th && circlesOf(th).some((c) => c.id === b.branch && c.reply) && <button type="button" className="ch-go" onClick={() => aimAt(th, { on: b.branch, edits: NO_EDITS })}><Icon name="reply" size={14} />{t('ch.replyOnly', { names: called })}</button>}</div>}
    </section>
  );
}
/** Las burbujas en orden, con su día. */
function Stream(flow: Flow) {
  const { d, items, menu, look, onHop, onRow, rowId, th, among } = flow, known = among ?? (th ? new Map(items.map((i) => [i.id, i])) : undefined);
  // Lo que se habló aparte se separa; si el hilo siguió solo así, se lee de corrido y se dice una vez, al empezar.
  const tail = new Map<Item, Branch>(), said = new Set<Item>(), steps = among ? items : branches(items, th?.front ?? null).flatMap((x) => { if (!('branch' in x) || !x.tail) return [x]; tail.set(x.items[0]!, x); x.items.forEach((i) => said.add(i)); return x.items; });
  // Lo último que se dijo, si es mío y salió por otro canal: ahí se dice por dónde.
  const end = items.findLast((i) => !i.note && !i.failed && !i.row && i.going?.state !== 'failed'), tells = end?.mine && end.channel !== 'chaggu' ? end : null, out: ReactNode[] = [], before = new Map<string | undefined, Item>(), dayAt = (i: Item) => new Date(i.at).toDateString();
  // Un aparte de un solo día ya lo dice arriba.
  let told: Item | undefined, prev: Item | undefined, day = among && items.every((i) => dayAt(i) === dayAt(items[0]!)) ? dayAt(items[0]!) : '';
  for (let n = 0; n < steps.length; n++) {
    const i = steps[n]!;
    if ('branch' in i) { out.push(<Apart key={i.branch} b={i} last={n === steps.length - 1} flow={{ ...flow, among: known }} />); prev = undefined; continue; }
    if (i.row) {
      // Cada renglón ya dice su fecha: no abre día ni cambia de quién se venía hablando.
      const run = [i.row]; for (let x = steps[n + 1]; x && 'row' in x && x.row; x = steps[++n + 1]) run.push(x.row);
      out.push(<MailRun key={`run${threadKey(run.at(-1)!)}`} rows={run} onOpen={(th) => onRow?.(th)} />); prev = undefined; continue;
    }
    // Un aviso no es de ningún canal: ni abre tramo ni corta el de quien venía hablando.
    const id = i.seq && rowId ? rowId(i.seq) : undefined, on = dayAt(i), newDay = on !== day, hop = !!onHop && !i.note && (told ? placeOf(told) !== placeOf(i) : !!(i.thread || i.talk));
    if (!i.note) told = i;
    // Con cuál se compara: el anterior de esa misma conversación y no el de un aparte que quedó en medio.
    const past = before.get(i.aside) ?? (i.aside ? prev : undefined), back = known && answersBack(i, past), aside = tail.get(i);
    before.set(i.aside, i);
    out.push(
      <Fragment key={`${i.channel}${i.id}`}>
        {newDay && <div className="day"><span>{dayOf(i.at)}</span></div>}
        {hop && <button type="button" className="ch-hop" onClick={() => onHop!(i)}><Via i={i} size={13} /><span className="ellipsis">{i.thread ? subjectOf(i.thread.subject) : i.talk ? (i.talk.isGroup ? i.talk.name : byName(i.talk)) : 'chaggu'}</span></button>}
        {aside && <div className="ch-sys ch-split"><span><Icon name="lock" size={12} />{t('ch.onlyNow', { names: names(whoIn(aside)) || t('ch.you') })}</span></div>}
        {!!i.added?.length && <button type="button" className="ch-sys is-note" title={i.added.length > 1 ? t('ch.whoHere') : t('pp.profile', { name: nameOf(i.added[0]!) })} onClick={() => whoCame(i, i.added!)}>{i.mine ? t('ch.youAdded', { names: names(i.added) }) : t('ch.added', { who: callOf(writer(i), i.added), names: names(i.added, [...i.added, writer(i)]) })}</button>}
        {i.again?.map((p) => <button key={p.email} type="button" className="ch-sys is-note" title={t('pp.profile', { name: nameOf(p) })} onClick={() => whoCame(i, [p])}>{t('ch.again', { name: nameOf(p), email: p.email })}</button>)}
        {!!i.left?.length && <button type="button" className="ch-sys is-note" title={i.left.length > 1 ? t('ch.whoHere') : t('pp.profile', { name: nameOf(i.left[0]!) })} onClick={() => whoCame(i, i.left!)}>{t('ch.leftOut', { names: names(i.left) })}</button>}
        {i.note ? <button type="button" id={id} className="ch-sys is-note" title={t('ch.openIn')} onClick={() => onHop?.(i)}>{i.text}</button>
        : i.failed ? <button type="button" className="ch-sys is-failed" title={t('ch.original')} onClick={() => openMailOriginal(i.thread!.provider, i.id, i.thread!.subject)}>{lost(i.failed)}</button>
        : <Bubble d={d} i={i} showChannel={!!onHop} cont={!newDay && !hop && !prev?.note && !back && joined(prev, i)} alone={!!i.aside && !among && !said.has(i)} back={back ? known.get(back) : undefined} known={known} id={id} menu={() => (i.going ? goingMenu(i.going) : menu(i))} look={i === tells || (i.going && i.going.state !== 'sent') ? () => look(i) : undefined} />}
      </Fragment>);
    prev = i; day = on;
  }
  return <>{out}</>;
}
const writer = (i: Item): MailAddressDTO => ({ name: i.author.name, email: i.author.key });
/** Quien acaba de aparecer en el hilo: su ficha o, si son varios, la lista de quiénes están. */
const whoCame = (i: Item, list: readonly MailAddressDTO[]) => {
  const [p] = list, th = canales().threads[threadKey(i.thread!)]?.data;
  // Si a quien sumaron es a mí, no hay ficha que abrir.
  return list.length === 1 && !isRobot(p!.email) && th?.people.some((x) => x.email === p!.email) ? openMailPerson(p!, i.thread) : openAttendees(i.thread!);
};
const goingMenu = (g: Going): MenuItem[] => [
  ...(g.state === 'failed' ? [{ label: t('ch.retry'), icon: '↻', onSelect: g.again }, { label: t('ch.edit'), icon: '✎', onSelect: g.edit }, { label: t('ch.discard'), icon: '×', danger: true, onSelect: () => forget(g.key) }] : []),
  { label: t('ch.seeHow'), icon: '👁', onSelect: g.look },
];
/** Cómo le llegó a la otra persona: el correo como quedó en el buzón, o lo que acabo de mandar si todavía no está allá. */
function lookAt(d: BootstrapDTO, i: Item, full?: MailThreadFullDTO | null) {
  if (i.going) return i.going.look();
  if (i.talk) return openPreview({ via: viaOf(i.talk), from: { name: d.me.name }, to: [{ name: i.talk.name, email: '' }], group: i.talk.isGroup, text: i.text }, 'sent');
  const m = full?.items.find((x) => x.id === i.id);
  if (!m || full!.lastId) return openMailOriginal(i.thread!.provider, i.id, i.thread!.subject);
  openPreview({ via: 'mail', provider: full!.provider, from: { name: m.from.name ?? '', sub: m.from.email }, to: m.to, cc: m.cc, bcc: m.bcc, subject: full!.subject, text: m.text, files: i.files.flatMap((f, n): Staged[] => (f.blob ? [{ key: `${n}`, name: f.name, type: f.type, size: f.size ?? f.blob.size, blob: f.blob }] : [])) }, 'sent');
}
/** Con quiénes seguir desde ese correo: con los que lo recibieron, o solo con quien lo escribió. Entre dos no hay nada que escoger. */
function answers(th: MailThreadFullDTO, i: Item): MenuItem[] {
  const all = circlesOf(th), c = all.find((x) => x.id === (i.aside ?? null)), who = toName(th, everyoneIn(c)), from = !i.mine && !isRobot(i.author.key) && !isMailer(i.author.key) ? th.items.find((x) => x.id === i.id)?.from : undefined;
  return [
    ...(all.length > 1 && c?.reply ? [{ label: c.id ? t('ch.replyOnly', { names: names(who) || t('ch.you') }) : t('ch.replyAll'), icon: '↩', onSelect: () => aimAt(th, { on: c.id, edits: NO_EDITS }) }] : []),
    ...(from && who.length > 1 ? [{ label: t('ch.replyOnly', { names: callOf(from, th.people) }), icon: '↩', onSelect: () => aimAt(th, justTo(th, [from])) }] : []),
  ];
}
const mailMenu = (i: Item, conversationId: string | undefined, th?: MailThreadFullDTO | null): MenuItem[] => {
  const m = th?.items.find((x) => x.id === i.id), of = i.thread!;
  // Lo que acabo de mandar y todavía no se ha leído del buzón.
  return !of.lastId ? [] : [
    ...(th && m ? answers(th, i) : []),
    { label: t('ch.bring'), icon: '↪', onSelect: () => openMailShare({ provider: of.provider, conversationId, item: { provider: of.provider, id: i.id, threadId: of.id, from: m?.from ?? null, to: m?.to ?? [], subject: of.subject, snippet: '', date: i.at, unread: false, hasAttachments: i.files.length > 0, box: i.mine ? 'sent' : 'inbox' } }) },
    ...(m ? [{ label: t('ch.whoGot'), icon: '👥', onSelect: () => openRecipients(of, i.id) }] : []),
    { label: t('ch.original'), icon: '✉', onSelect: () => openMailOriginal(of.provider, i.id, of.subject) },
  ];
};
/** De Teams se lleva el mensaje, con quién lo dijo y cuándo. Los archivos no: viven allá, y se abren con la cuenta de cada quien. */
const teamsMenu = (d: BootstrapDTO, i: Item, conv: ConversationDTO): MenuItem[] => (!i.text ? [] : [{ label: t('ch.bring'), icon: '↪', onSelect: () => asMyself(conv.id, 'do', () => onYes(t(conv.kind === 'direct' ? 'ch.bringOne' : 'ch.bringMany', { name: conversationTitle(d, conv) }), t('ch.bring'), () => {
  void client.send(conv.id, i.text, null, { source: 'teams', author: i.author.name, sentAt: i.at }).then(() => { if (canales().tab[conv.id]?.tab !== 'all') toast(t('ch.brought'), { label: t('ch.see'), run: () => openTab(conv.id, 'chaggu') }, 5000); }, oops);
}, true)) }]);
const waMenu = (i: Item, conversationId: string): MenuItem[] => (client.getState().data?.features?.mail === true
  ? [{ label: t('ch.bring'), icon: '↪', onSelect: () => openWaShare({ ...i.talk!, conversationId, message: { id: i.id, fromMe: i.mine, author: i.mine ? null : i.author.name, body: i.text || '📎' } }) }] : []);

// ---------- Un hilo, para que se lea de una ----------
/** Quiénes están, por empresa, y los archivos de todo el hilo: es lo que uno busca en un hilo largo. Cada nombre lleva a su ficha. */
function ThreadBrief({ th }: { th: MailThreadFullDTO }) {
  const sides = useSides(th, th), apart = useMemo(() => apartIn(th), [th]);
  // En un hilo corto los archivos ya se ven en su mensaje.
  const files = th.items.length < 4 ? [] : th.items.flatMap((i) => i.files.map((f, k) => ({ key: `${i.id}${k}`, name: f.name, type: f.contentType, size: f.size, path: client.mailFilePath(th.provider, i.id, f.n ?? k) }))).reverse();
  const [all, setAll] = useState(false);
  if (th.people.length < 2 && !files.length) return null;
  return (
    <div className="ch-brief">
      {th.people.length > 1 && sides.map((s, n) => (
        <div key={n} className="ch-side"><span className="ch-firm">{s.key ? <button type="button" className="ch-name ellipsis" title={t(s.key.startsWith('org:') ? 'co.view' : 'pp.title', { name: s.name })} onClick={() => openFirm(s.key!)}><b>{s.name}</b></button> : <b className="ellipsis">{s.name || t('pp.noFirm')}</b>}{s.ends.length > 1 && <small>{s.ends.join(' ')}</small>}</span><span>{s.mine && t('ch.you')}{s.list.map((p, k) => <Fragment key={p.key}>{(k > 0 || s.mine) && ', '}{p.emails.every(isRobot) ? <span title={p.emails.join(', ')}>{p.name}</span> : <button type="button" className="ch-name" title={p.emails.join(', ')} onClick={() => openMailPerson({ email: p.emails.at(-1)!, name: p.name }, th)}>{p.name}</button>}{p.emails.every((e) => apart.has(e)) ? <small title={t('ch.onlyApart')}> · {t('ch.apartTag')}</small> : p.emails.length > 1 && <small title={p.emails.join(', ')}> · {t('ch.nAddresses', { n: p.emails.length })}</small>}</Fragment>)}</span></div>
      ))}
      {files.length > 0 && <div className="ch-brief-files" aria-label={t('ch.files')}>{(all ? files : files.slice(0, 3)).map((f) => <FileChip key={f.key} f={f} />)}
        {files.length > 3 && <button type="button" className="link-btn" aria-expanded={all} onClick={() => setAll(!all)}>{all ? t('ch.less') : `+${files.length - 3}`}</button>}</div>}
    </div>
  );
}
/** «Ya está»: se resolvió por una llamada o en persona. Deja de faltar en todas partes y se puede deshacer. */
export function resolve(list: readonly Due[], name: string) {
  const first = settle(list);
  toast(t('ch.doneToast', { name }), { label: t('ch.undo'), run: () => void first.catch(() => {}).then(() => settle(list, true)).catch(oops) }, 6000);
  first.catch(oops);
}
export const Tick = ({ list, name }: { list: readonly Due[]; name: string }) => <button type="button" className="ch-tick" aria-label={`${t('ch.doneHow')} (${name})`} title={t('ch.doneHow')} onClick={() => resolve(list, name)}><Icon name="check" size={15} /></button>;
const YourTurn = ({ name, at, also, due, onReply }: { name: string; at: string; /** Hay otra persona esperando. */ also?: boolean; /** Lo que se da por resuelto. */ due?: Due; /** Ponerse a contestarle: ahora se le está escribiendo a otros. */ onReply?: () => void }) => (
  <p className="ch-turn is-you" role="status">{t(also ? 'ch.alsoTurn' : 'ch.yourTurn', { name, when: inPhrase(at, 'ch.wroteAt') })}{onReply && <> <button type="button" className="link-btn" onClick={onReply}>{t('ch.replyShort')}</button></>}{due && <> <button type="button" className="link-btn" title={t('ch.doneHow')} onClick={() => resolve([due], name)}>{t('ch.done')}</button></>}</p>
);
/** A quién le toca: lo que más se pierde en un hilo de veinte correos. Si se abrió en varios puede haber más de una persona esperando. */
function ThreadTurn({ th, here }: { th: MailThreadFullDTO; here?: MailThreadDTO['here'] }) {
  const d = useClient((s) => s.data)!, aim = useAim(boxId(threadKey(th)), th, here), last = th.items.at(-1), left = (email: string) => faceById(d, personOf(canales().book, email))?.left?.at ?? '';
  const asks = asksIn(th).filter(({ item: i }) => isRecent(i.at) && i.at > left(i.from.email)).slice(0, 2), first = asks[0]?.item;
  // «Ya está» es de todo el hilo: va una vez, en el último renglón, y cubre a los dos.
  if (first) return <>{asks.map(({ on, item: i }, n) => <YourTurn key={i.id} name={callOf(i.from, th.people)} at={i.at} also={n > 0} onReply={on === aim?.on ? undefined : () => aimAt(th, { on, edits: NO_EDITS })} due={n === asks.length - 1 ? { via: 'mail', at: first.at, thread: { provider: th.provider, id: th.id } } : undefined} />)}</>;
  if (!last || !isRecent(last.at) || last.at <= left(last.from.email)) return null;
  // Lo de hoy apenas lo están leyendo: decir que se espera respuesta es para lo que ya lleva un día.
  return (last.mine || last.ours) && daysAgo(last.at) > 0 && asksFor(last.text) ? <p className="ch-turn">{t(last.mine ? 'ch.theirTurn' : 'ch.theirTurnUs', { name: callOf(last.from, th.people), when: inPhrase(last.at, last.mine ? 'ch.sinceAt' : 'ch.wroteAt') })}</p> : null;
}

// ---------- Avisos y renglones ----------
/** Los buzones que no contestaron: lo que se ve puede estar incompleto, y hay que decirlo. */
export function Failed({ list, retry }: { list: Pick<MailThreadListDTO, 'failed'>; retry: () => void }) {
  return <>{list.failed.map((f) => { const again = /reconnect|not_connected|revoked/.test(f.code); return (
    <div key={`${f.provider}${f.email}`} className="ch-note" role="status"><ProviderIcon provider={f.provider} size={15} /><span className="grow">{f.code === 'mail_api_off' ? t('err.mail_api_off') : t(again ? 'ch.reconnect' : 'ch.failed', { email: f.email ?? '' })}</span>
      <button type="button" className="link-btn" onClick={again ? () => navigate('/correo') : retry}>{t(again ? 'mail.reconnect' : 'ch.retry')}</button></div>); })}</>;
}
export function Oops({ error, retry }: { error: unknown; retry: () => void }) {
  return <div className="ch-note" role="alert"><span className="grow">{errorText(error)}</span><button type="button" className="link-btn" onClick={retry}>{t('ch.retry')}</button></div>;
}
export const Owed = () => <span className="ch-owed">{t('ch.owed')}</span>;
const lineOf = (th: MailThreadDTO) => (th.last.from && isMailer(th.last.from.email) ? t('ch.bouncedSome') : `${th.last.mine ? t('ch.youSaid') : th.last.from ? callOf(th.last.from, th.people) : ''}: ${flat(snip(th.last.snippet))}`);
const STATE = { sending: 'ch.sending', queued: 'ch.sending', sent: 'ch.sentShort', failed: 'ch.notSent' } as const;
export function ThreadRow({ th, onOpen, menu, slim }: { th: ThreadLine; onOpen: () => void; menu?: () => MenuItem[]; slim?: boolean }) {
  return (
    <button type="button" className={`ch-thread ${th.unread ? 'is-new' : ''}`} onClick={onOpen} {...(menu ? menuProps(menu) : {})}>
      <ProviderIcon provider={th.provider} size={slim ? 20 : 22} />
      <span className="grow">
        <span className="ch-l1"><b className="ellipsis">{subjectOf(th.subject)}</b><small className="ch-at">{short(th.last.at)}</small></span>
        <span className="ch-l2"><span className="ellipsis muted">{lineOf(th)}</span>{th.going ? <span className={`ch-state is-${th.going}`} role="status">{t(STATE[th.going])}</span> : th.owed ? <Owed /> : !slim && th.mails != null && <small className="ch-at">{nMails(th.mails)}</small>}</span>
      </span>
    </button>
  );
}
/** Lo último que se dijo en ese chat de WhatsApp. */
export const talkLast = (x: WaTalkDTO) => (x.last ? `${x.last.mine ? `${t('ch.youSaid')}: ` : x.isGroup && x.last.author ? `${firstName(x.last.author)}: ` : ''}${flat(x.last.text)}` : t('ch.waNothing'));
/** Los hilos según a quién le toca. Con un solo grupo no hace falta decirlo. */
export function byTurn<T extends MailThreadDTO>(list: readonly T[]): { key: 'you' | 'them' | 'rest'; list: T[] }[] {
  const of = (th: T) => (th.owed ? 'you' : (th.last.mine || th.last.ours) && isRecent(th.last.at) && mayAsk(th.last.snippet) ? 'them' : 'rest');
  return (['you', 'them', 'rest'] as const).map((key) => ({ key, list: list.filter((x) => of(x) === key) })).filter((x) => x.list.length);
}
export function ThreadList({ list, onOpen, menu }: { list: readonly ThreadLine[]; onOpen: (th: MailThreadDTO) => void; menu?: (th: MailThreadDTO) => MenuItem[] }) {
  const parts = byTurn(list);
  return <>{parts.map((p) => <Fragment key={p.key}>{(parts.length > 1 || p.key === 'you') && <h4 className="ch-turn-head">{t(`ch.turn.${p.key}`)}<span>{p.list.length}</span></h4>}
    <div className="ch-threads">{p.list.map((th) => <ThreadRow key={threadKey(th)} th={th} onOpen={() => onOpen(th)} menu={menu && !unsaved(th) ? () => menu(th) : undefined} />)}</div></Fragment>)}</>;
}

// ---------- La conversación ----------
/** Al final al abrir y cuando llega algo nuevo; al traer lo anterior, donde se estaba. `list`: una lista empieza arriba. */
function useBottom(key: string, shown: { first?: string; last?: Item; n: number; waiting: boolean }, list = false) {
  const box = useRef<HTMLDivElement>(null), from = useRef<{ id?: string; high: number }>({ high: 0 }), stuck = useRef(true), top = useRef(0), sent = useRef<string>(undefined), out = shown.last?.going?.key;
  useEffect(() => { stuck.current = true; }, [key]);
  useLayoutEffect(() => {
    const el = box.current; if (!el) return;
    // Lo que acabo de mandar se ve, aunque estuviera leyendo más arriba.
    if (out && out !== sent.current) stuck.current = true;
    sent.current = out;
    if (list) el.scrollTop = 0;
    else if (stuck.current) el.scrollTop = el.scrollHeight;
    else if (from.current.id !== shown.first) el.scrollTop += el.scrollHeight - from.current.high;
    from.current = { id: shown.first, high: el.scrollHeight };
  }, [key, shown.last?.id, shown.n, shown.waiting]);
  // Lo que crece después (una imagen, «Te toca responder», la caja de escribir) no debe tapar lo último.
  useEffect(() => {
    const el = box.current; if (!el || list || typeof ResizeObserver === 'undefined') return;
    const pin = () => { if (stuck.current && el.scrollHeight - el.scrollTop - el.clientHeight > 1) el.scrollTop = el.scrollHeight; }, ro = new ResizeObserver(pin);
    const mo = new MutationObserver((all) => { for (const c of all) { for (const x of c.removedNodes) if (x instanceof Element) ro.unobserve(x); for (const x of c.addedNodes) if (x instanceof Element) ro.observe(x); } pin(); });
    ro.observe(el); for (const x of el.children) ro.observe(x); mo.observe(el, { childList: true });
    return () => { ro.disconnect(); mo.disconnect(); };
  }, [key, list]);
  return { ref: box, onScroll: () => {
    const el = box.current; if (!el) return;
    // Se suelta solo si alguien subió: si lo que creció fue una foto, sigue abajo.
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 60) stuck.current = true; else if (el.scrollTop < top.current) stuck.current = false;
    top.current = el.scrollTop;
  } };
}

/** Lo que «Todo» dice de un mensaje de chaggu que no es texto. Los avisos de tareas no salen: en el chat tampoco, van aparte. */
const sayOf = (m: MessageDTO) => (m.viewOnce ? t(m.attachments?.some((x) => x.kind === 'voice') ? 'once.voice' : m.attachments?.length ? 'once.photo' : 'once.message') : isReadTransparentMessage(m) || isTaskActivity(m) ? null : systemText(m.body));
/** En «Todo» también se lee chaggu: cuenta como visto lo que pasó por la pantalla, con la misma regla de su chat (chat-nav.ts). */
function useSeen(conv: ConversationDTO, on: boolean, box: RefObject<HTMLDivElement | null>, items: readonly Item[]) {
  const look = useRef(() => {}), frame = useRef(0), soon = useCallback(() => { cancelAnimationFrame(frame.current); frame.current = requestAnimationFrame(() => look.current()); }, []);
  look.current = () => {
    const el = box.current, s = client.getState(), c = s.data?.conversations.find((x) => x.id === conv.id);
    if (!on || !el || !c || document.visibilityState !== 'visible' || !document.hasFocus() || client.isUnreadHeld(conv.id) || document.querySelector('.modal, .ann-html, .xmas-intro')) return;
    const from = Math.max(c.lastReadSeq, c.historyFromSeq);
    if (from >= c.lastMessageSeq) return;
    // Lo que queda debajo del encabezado o de la caja no se vio. Lo que «Todo» no muestra (borrados, avisos de tareas) no frena.
    const main = el.closest('.conv-main'), r = el.getBoundingClientRect(), top = Math.max(r.top, main?.querySelector('.conv-top')?.getBoundingClientRect().bottom ?? r.top), bottom = Math.min(r.bottom, main?.querySelector('.conv-bottom')?.getBoundingClientRect().top ?? r.bottom);
    const shown = new Set(items.map((i) => i.seq)), hidden = (s.conversations[conv.id]?.messages ?? []).filter((m) => m.seq > from && !shown.has(m.seq)).map((m) => m.seq), seen = client.seenAhead(conv.id), had = seen.size;
    const through = readThroughVisible(from, seen, visibleMessageSeqs(el.children, `todo-${conv.id}`, top, bottom).concat(hidden));
    if (through > from) client.markRead(conv.id, through); else if (seen.size !== had) client.refreshSeenAhead(conv.id);
  };
  useEffect(() => { if (!on) return; addEventListener('focus', soon); document.addEventListener('visibilitychange', soon); return () => { cancelAnimationFrame(frame.current); removeEventListener('focus', soon); document.removeEventListener('visibilitychange', soon); }; }, [on, conv.id]);
  useEffect(() => { if (on) soon(); }, [on, items, conv.lastMessageSeq]);
  return soon;
}

/** Soltar archivos sobre un hilo abierto es adjuntarlos a lo que se está contestando (la caja se anota aquí). */
const sinks = new Map<string, (l: File[]) => void>(), inSight = new Set<string>();
/** Por dónde sale lo que se suelte en este chat: por chaggu (`null`), por la caja de otro canal, o por ninguno si ahí solo se escribe. */
export function dropsInto(chat: Element, ch: Channel): ((l: File[]) => void) | null {
  const box = chat.querySelector<HTMLElement>('.conv-bottom .ch-composer[data-box]')?.dataset.box, sink = box && sinks.get(box);
  return sink || (!box && (ch.tab === 'chaggu' || ch.tab === 'all') ? null : () => toast(ch.tab === 'mail' ? t('ch.openToDrop') : t('ch.onlyText', { by: ch.tab === 'teams' || box?.includes(`|${TEAMS}|`) ? 'Teams' : 'WhatsApp' }), undefined, 4000));
}
export function ChannelView({ conv, ch }: { conv: ConversationDTO; ch: Channel }) {
  const d = useClient((s) => s.data)!, local = useClient((s) => s.conversations[conv.id]), revision = useClient((s) => s.waRevision), book = useCanales((s) => s.book), threads = useCanales((s) => s.threads), talks = useCanales((s) => s.talks), going = useCanales((s) => s.going);
  const key = listKey('chat', conv.id), list = useList(key), wa = useWaOf(key), teams = useTeamsOf(key), ref = opened(ch, list), talk = openedTalk(ch, wa, teams), all = ch.tab === 'all', refKey = ref && threadKey(ref);
  // En «Todo» cada hilo es un renglón: no hay que abrirlos, y uno de veinte correos ocupa lo mismo que uno de dos.
  const rows = all && ch.mail ? list?.data?.threads ?? [] : [], next = list?.data?.next;
  // Los que ya se copian a este chat están en chaggu: en «Todo» saldrían dos veces.
  const some = all ? [...(ch.wa ? (wa?.data?.chats ?? []).filter((x) => !x.copied).slice(0, WA_IN_ALL) : []), ...(ch.teams ? (teams?.data?.chats ?? []).slice(0, WA_IN_ALL) : [])] : talk ? [talk] : [], someKey = some.map(talkKey).join(' ');
  const wantMail = ch.mail && (all || ch.tab === 'mail'), wantWa = ch.wa && (all || ch.tab === 'whatsapp'), wantTeams = ch.teams && (all || ch.tab === 'teams');
  useEffect(() => { if (wantMail) loadList('chat', conv.id); if (wantWa) loadWa('chat', conv.id); if (wantTeams) loadTeams('chat', conv.id); }, [conv.id, wantMail, wantWa, wantTeams, list?.at === 0, wa?.at === 0, teams?.at === 0]);
  useEffect(() => { if (ref) void loadThread(ref); }, [refKey]);
  useEffect(() => { some.forEach((x) => void loadTalk(x)); }, [someKey]);
  // Llegó algo a WhatsApp: se vuelve a leer lo que está a la vista.
  const heard = useRef(revision);
  useEffect(() => {
    if (!wantWa || heard.current === revision) return;
    const wait = setTimeout(() => { heard.current = revision; loadWa('chat', conv.id, true); some.forEach((x) => { if (!isTeams(x)) void loadTalk(x, true); }); }, 250);
    return () => clearTimeout(wait);
  }, [revision, wantWa, conv.id, someKey]);
  // Volver a la ventana trae lo que haya llegado mientras tanto. A Teams no se le puede preguntar de otra manera.
  useEffect(() => { const back = () => { if (document.visibilityState !== 'visible') return; if (wantMail) loadList('chat', conv.id); if (ref) void loadThread(ref); if (wantTeams) { loadTeams('chat', conv.id); some.forEach((x) => { if (isTeams(x)) void loadTalk(x); }); } }; addEventListener('focus', back); return () => removeEventListener('focus', back); }, [conv.id, refKey, wantMail, wantTeams, someKey]);
  const one = refKey ? threads[refKey] : undefined, row = ref ? rowFor(list, ref) : undefined, here = useMemo(() => hereOf(row, one?.data), [row, one?.data]), other = conv.kind === 'direct' ? faceById(d, directOtherId(d, conv)) : null;
  const ours = useMemo(() => (all ? chagguItems(conv.id, (m) => authorOf(d, m)?.name ?? t('common.participant'), sayOf) : []), [all, conv.id, local?.messages, d.people]);
  const parts = useMemo(() => {
    const numbers = [...(wa?.data?.numbers ?? []), ...(book?.contacts ?? []).flatMap((c) => (c.channel === 'whatsapp' && c.personId ? [{ address: c.address, personId: c.personId }] : []))];
    const said = some.map((x) => { const got = talks[talkKey(x)]?.data; return { talk: x, items: got ? waItems(x, got, d, t('wa.someone'), x.isGroup ? undefined : other?.name, numbers) : [], since: got?.hasMore ? got.messages[0]?.sentAt ?? null : null }; });
    if (!all) return said;
    return [{ talk: null, items: ours, since: local?.hasMore ? local.messages[0]?.createdAt ?? null : null }, ...said, { talk: null, mail: true, items: rowItems(rows), since: next ? rows.at(-1)?.last.at ?? null : null }];
  }, [all, ours, someKey, talks, rows, next, book, local?.hasMore, d.people, wa?.data]);
  const me = d.me, shown = useMemo(() => {
    if (ref) return one?.data ? [...mailItems(one.data, book, d), ...goingItems(going, refKey!, me, { channel: 'mail', thread: { ...ref, subject: one.data.subject, lastId: '' } })] : [];
    return [...together(parts), ...some.flatMap((x) => goingItems(going, talkKey(x), me, { channel: viaOf(x), talk: { accountId: x.accountId, jid: x.jid, name: x.name, isGroup: x.isGroup } }))].sort((a, b) => a.at.localeCompare(b.at));
  }, [refKey, one?.data, parts, book, going, me]);
  const missing = (x: { data: unknown; error: unknown } | undefined) => !x?.data && !x?.error;
  const waiting = ref ? missing(one) : (wantMail && missing(list)) || (wantWa && missing(wa)) || (wantTeams && missing(teams)) || some.some((x) => missing(talks[talkKey(x)]));
  const listing = ch.tab === 'mail' && !ref, box = useBottom(`${ch.tab}${refKey ?? ''}${talk ? talkKey(talk) : ''}`, { first: shown[0]?.id, last: shown.at(-1), n: shown.length, waiting }, listing), seen = useSeen(conv, all, box.ref, ours);
  const retry = () => loadList('chat', conv.id, true), hold: { talk: WaTalkDTO | null; mail?: boolean; since: string | null } | null = holding(parts), older = hold?.mail ? list?.busy : hold?.talk ? talks[talkKey(hold.talk)]?.busy : local?.loading;
  const seeOlder = () => void (hold!.mail ? loadMore('chat', conv.id) : hold!.talk ? olderTalk(hold!.talk) : client.loadOlder(conv.id));
  // Con algo saliendo ya no «te toca»: solo si no salió.
  const answering = (place: string) => going.some((g) => g.place === place && g.state !== 'failed'), drop = ref && takesFiles((l) => sinks.get(boxId(refKey!))?.(l));

  if (listing) return (
    <div className="msgs-wrap"><div className="msgs ch-msgs" ref={box.ref}>
      {list?.data && <Failed list={list.data} retry={retry} />}
      {!!list?.error && <Oops error={list.error} retry={retry} />}
      {waiting && <p className="ch-sys" role="status">{t('ch.load')}</p>}
      {list?.data && !list.data.threads.length && !list.data.failed.length && <section className="ch-empty"><p role="status">{other ? t('ch.noMailsWith', { name: firstName(other.name) }) : t('ch.emptyChat')}</p><div className="ch-empty-more"><ToChaggu onClick={() => openTab(conv.id, 'chaggu')} /></div></section>}
      {!!list?.data?.threads.length && <ThreadList list={list.data.threads} onOpen={(th) => openTab(conv.id, 'mail', th)} menu={(th) => [unlinkItem(conv, th, !!th.linked)]} />}
      {list?.data?.next && <button type="button" className="btn small ch-older" disabled={list.busy} onClick={() => void loadMore('chat', conv.id)}>{list.busy ? t('common.loading') : t('ch.moreMails')}</button>}
    </div></div>
  );
  return (
    <div className="msgs-wrap" {...drop}><div className="msgs ch-msgs" ref={box.ref} role="log" onScroll={() => { box.onScroll(); if (all) seen(); }}>
      {!ref && hold && <button type="button" className="btn small ch-older" disabled={!!older} onClick={seeOlder}>{older ? t('common.loading') : t('ch.older')}</button>}
      {all && list?.data && <Failed list={list.data} retry={retry} />}
      {wantMail && !!list?.error && <Oops error={list.error} retry={retry} />}
      {wantWa && !!wa?.error && <Oops error={wa.error} retry={() => loadWa('chat', conv.id, true)} />}
      {wantTeams && !!teams?.error && <TeamsOops error={teams.error} retry={() => loadTeams('chat', conv.id, true)} />}
      {some.map((x) => { const e = talks[talkKey(x)]?.error, retryIt = () => void loadTalk(x, true); return !e ? null : isTeams(x) ? !teams?.error && <TeamsOops key={talkKey(x)} error={e} retry={retryIt} /> : <Oops key={talkKey(x)} error={e} retry={retryIt} />; })}
      {ref && !!one?.error && <Oops error={one.error} retry={() => void loadThread(ref, true)} />}
      {ref && one?.data && <ThreadBrief th={one.data} />}
      {ref && one?.data?.cut && <p className="ch-sys">{t('ch.cut', { n: one.data.mails })}</p>}
      <Stream d={d} items={shown} th={ref ? one?.data : null} rowId={(seq) => `msg-todo-${conv.id}-${seq}`} onHop={all ? (i) => openTab(conv.id, i.channel, i.thread ?? i.talk) : undefined} onRow={(th) => openTab(conv.id, 'mail', th)} look={(i) => lookAt(d, i, i.thread && threads[threadKey(i.thread)]?.data)}
        menu={(i) => (i.thread ? mailMenu(i, conv.id, threads[threadKey(i.thread)]?.data) : i.talk ? (isTeams(i.talk) ? teamsMenu(d, i, conv) : waMenu(i, conv.id)) : [{ label: t('ch.openIn'), icon: '↗', onSelect: () => openTab(conv.id, 'chaggu') }])} />
      {talk && !waiting && !shown.length && <p className="ch-sys">{t('wa.noMessages')}</p>}
      {(ch.tab === 'whatsapp' || ch.tab === 'teams') && !waiting && !talk && !(ch.tab === 'teams' ? teams : wa)?.error && <p className="ch-sys">{t('ch.goneBy', { by: ch.tab === 'teams' ? 'Teams' : 'WhatsApp' })}</p>}
      {ref && one?.data && !answering(refKey!) && <ThreadTurn th={one.data} here={here} />}
      {talk?.owed && !waiting && !answering(talkKey(talk)) && <YourTurn name={firstName(other?.name ?? talk.name)} at={talk.owed.at} due={{ via: viaOf(talk), at: talk.owed.at, talk: { accountId: talk.accountId, jid: talk.jid }, owed: talk.owed }} />}
      {ch.tab === 'teams' && talk && !waiting && <UpTo r={talk} onMore={() => loadTeams('chat', conv.id, true)} />}
      {waiting && <p className="ch-sys" role="status">{t((wantMail && missing(list)) || ref ? 'ch.load' : 'common.loading')}</p>}
    </div></div>
  );
}
/** Teams se desconectó: la clave cambió, o se venció el permiso. */
export const TeamsAgain = () => <div className="ch-note" role="status"><TeamsIcon size={16} /><span className="grow">{t('ch.teamsAgain')}</span><button type="button" className="link-btn" onClick={() => navigate('/teams')}>{t('mail.reconnect')}</button></div>;
export const TeamsOops = ({ error, retry }: { error: unknown; retry: () => void }) => (/reconnect|not_connected|teams_forbidden/.test((error as { code?: string })?.code ?? '') ? <TeamsAgain /> : <Oops error={error} retry={retry} />);
/** Hasta cuándo está al día un chat de Teams, y traer lo que haya llegado. */
function UpTo({ r, onMore }: { r: TalkRef; onMore?: () => void }) {
  const x = useCanales((s) => s.talks[talkKey(r)]);
  return x?.data ? <p className="ch-sys ch-upto">{t('ch.upTo', { when: inPhrase(new Date(x.at).toISOString(), 'ch.wroteAt') })} · <button type="button" className="link-btn" disabled={x.busy} onClick={() => { void loadTalk(r, true); onMore?.(); }}>{t(x.busy ? 'common.loading' : 'ch.refresh')}</button></p> : null;
}

/**
 * Un chat donde todavía no hay nada por chaggu: se ven los correos que sí hay. Lo que se escriba sigue saliendo por chaggu. De WhatsApp y de
 * Teams solo se dice que hay: se buscan al tocarlos.
 */
const HERE = 4;
export function ChannelEmpty({ conv, ch }: { conv: ConversationDTO; ch: Channel }) {
  const list = useList(listKey('chat', conv.id)), rows = list?.data?.threads ?? [], waiting = ch.mail && !list?.data && !list?.error, there = [...(ch.wa ? [{ tab: 'whatsapp' as const, by: 'WhatsApp', icon: <WaIcon size={15} /> }] : []), ...(ch.teams ? [{ tab: 'teams' as const, by: 'Teams', icon: <TeamsIcon size={15} /> }] : [])];
  useEffect(() => { if (ch.mail) loadList('chat', conv.id); }, [ch.mail, conv.id, list?.at === 0]);
  return (
    <section className="ch-empty">
      <p role="status">{rows.length ? t('ch.nothingButMail') : waiting ? t('ch.nothingYetMail') : there.length ? t('ch.nothingBut', { by: there.map((x) => x.by).join(t('ch.and')) }) : t('ch.nothingYet')}</p>
      {!!list?.error && <Oops error={list.error} retry={() => loadList('chat', conv.id, true)} />}
      {list?.data && <Failed list={list.data} retry={() => loadList('chat', conv.id, true)} />}
      {rows.length > 0 && <div className="ch-threads">{rows.slice(0, HERE).map((th) => <ThreadRow key={threadKey(th)} th={th} slim onOpen={() => openTab(conv.id, 'mail', th)} />)}</div>}
      <div className="ch-empty-more">{(rows.length > HERE || (rows.length > 0 && !!list?.data?.next)) && <button type="button" className="ch-go" onClick={() => openTab(conv.id, 'mail')}><Icon name="mail" size={15} />{t('ch.seeAllMails')}</button>}{there.map((x) => <button key={x.tab} type="button" className="ch-go" onClick={() => openTab(conv.id, x.tab)}>{x.icon}{t('ch.seeBy', { by: x.by })}</button>)}</div>
    </section>
  );
}

/** Con quiénes se sigue cuando se llegó por un correo: con los que lo recibieron. */
const useHere = (mail: string | undefined, full: MailThreadFullDTO | null | undefined) => useMemo(() => { const i = mail && full?.items.find((x) => x.id === mail); return i ? [i.aside ?? null] : undefined; }, [mail, full]);
/** La caja de un hilo suelto: dice a quiénes les llega y, al lado, cómo seguir por chaggu con quien espera. */
function ThreadBox({ r, mail, calm, onSent }: { r: ThreadRef; mail?: string; calm?: boolean; onSent?: () => void }) {
  const d = useClient((s) => s.data)!, book = useCanales((s) => s.book), key = threadKey(r), full = useCanales((s) => s.threads[key]?.data), here = useHere(mail, full), aim = useAim(boxId(key), full, here);
  useEffect(() => { void loadBook(); }, []);
  // Quien escribió de último al otro lado, entre los que van a recibir lo que se conteste: si está en chaggu se le puede contestar por ahí y,
  // si no, se le invita (cuando es alguien con quien de verdad me escribo, no un boletín).
  const asker = full?.items.findLast((i) => (i.aside ?? null) === (aim?.on ?? null) && !i.mine && !i.ours && !isMailer(i.from.email))?.from, who = asker && personById(d, personOf(book, asker.email)), firm = asker && !who ? firmOfMail(d, asker.email)?.org : null;
  const side = !asker || unsaved(r) ? null : who ? who.left?.by !== 'company' && <ToChaggu onClick={() => goChaggu(who.id, r, () => {})} />
    : full!.items.some((i) => i.mine || i.ours) && <button type="button" className="ch-go is-chaggu" onClick={() => openInvite({ name: nameOf(asker), mails: [asker.email], phones: [], orgId: firm?.id, by: 'mail' }, groupsWith(d, firm?.id))}><ChagguIcon size={16} /><span>{t('ch.invite')}</span></button>;
  return <MailComposer key={key} th={r} full={full ?? null} here={here} calm={calm} side={side} onSent={onSent} />;
}
/** Un hilo suelto, como conversación y con su caja: en Correo y en la gente de una relación. */
export function ThreadPane({ r, mail, bare, calm, onSent }: { r: ThreadRef; /** El correo por el que se llegó: se contesta a los que lo recibieron. */ mail?: string; /** Sin caja de escribir. */ bare?: boolean; /** No se lleva el cursor: hay más cosas abiertas al lado. */ calm?: boolean; onSent?: () => void }) {
  const d = useClient((s) => s.data)!, book = useCanales((s) => s.book), one = useCanales((s) => s.threads[threadKey(r)]), going = useCanales((s) => s.going), key = threadKey(r);
  useEffect(() => { void loadBook(); void loadThread(r); }, [key]);
  const shown = useMemo(() => (one?.data ? [...mailItems(one.data, book, d), ...goingItems(going, key, d.me, { channel: 'mail', thread: { ...r, subject: one.data.subject, lastId: '' } })] : []), [one?.data, book, going, key]), waiting = !one?.data && !one?.error;
  const here = useHere(mail, one?.data), box = useBottom(key, { first: shown[0]?.id, last: shown.at(-1), n: shown.length, waiting });
  return (
    <div className="ch-pane" {...takesFiles((l) => sinks.get(boxId(key))?.(l))}>
      <div className="ch-msgs" ref={box.ref} role="log" onScroll={box.onScroll}>
        {!!one?.error && <Oops error={one.error} retry={() => void loadThread(r, true)} />}
        {one?.data && <ThreadBrief th={one.data} />}
        {one?.data?.cut && <p className="ch-sys">{t('ch.cut', { n: one.data.mails })}</p>}
        <Stream d={d} items={shown} th={one?.data} menu={(i) => mailMenu(i, undefined, one?.data)} look={(i) => lookAt(d, i, one?.data)} />
        {one?.data && !going.some((g) => g.place === key && g.state !== 'failed') && <ThreadTurn th={one.data} here={here} />}
        {waiting && <p className="ch-sys" role="status">{t('ch.load')}</p>}
      </div>
      {!bare && <ThreadBox r={r} mail={mail} calm={calm} onSent={onSent} />}
    </div>
  );
}

/** Un chat de Teams fuera de un chat de chaggu (un grupo en común, alguien que no está aquí): se lee y se contesta sin salir de donde uno está. */
export function TalkPane({ r, side }: { r: TalkRef & { name: string; isGroup: boolean }; /** Junto a la caja: escribirle por chaggu o invitar a esa persona. */ side?: ReactNode }) {
  const d = useClient((s) => s.data)!, key = talkKey(r), got = useCanales((s) => s.talks[key]), full = useCanales((s) => talkAt(s, r)), going = useCanales((s) => s.going);
  const talk: WaTalkDTO = full ?? { accountId: r.accountId, accountLabel: byName(r), accountKind: 'business', accountStatus: 'connected', sendEnabled: true, jid: r.jid, name: r.name, isGroup: r.isGroup, participants: null, phone: null, personId: null, unread: 0, last: null, heard: null, owed: null };
  useEffect(() => { const load = () => { if (document.visibilityState === 'visible') void loadTalk(r); }; load(); addEventListener('focus', load); return () => removeEventListener('focus', load); }, [key]);
  const at = { accountId: r.accountId, jid: r.jid, name: talk.name, isGroup: talk.isGroup }, shown = useMemo(() => [...(got?.data ? waItems(talk, got.data, d, t('wa.someone')) : []), ...goingItems(going, key, d.me, { channel: viaOf(r), talk: at })], [got?.data, going, key, full, d.people]);
  const waiting = !got?.data && !got?.error, box = useBottom(key, { first: shown[0]?.id, last: shown.at(-1), n: shown.length, waiting }), busy = going.some((g) => g.place === key && g.state !== 'failed');
  return (
    <div className="ch-pane">
      <div className="ch-msgs" ref={box.ref} role="log" onScroll={box.onScroll}>
        <p className="ch-brief ch-brief-talk"><TeamsIcon size={15} /><span className="ellipsis">{talkSub(talk, { numbers: [], chats: [] }) || 'Teams'}</span><OnlyMe /></p>
        {got?.data?.hasMore && <button type="button" className="btn small ch-older" disabled={got.busy} onClick={() => void olderTalk(r)}>{got.busy ? t('common.loading') : t('ch.older')}</button>}
        {!!got?.error && <TeamsOops error={got.error} retry={() => void loadTalk(r, true)} />}
        <Stream d={d} items={shown} menu={() => openInTeams(talk)} look={(i) => lookAt(d, i)} />
        {talk.owed && !waiting && !busy && <YourTurn name={firstName(talk.name)} at={talk.owed.at} due={{ via: viaOf(r), at: talk.owed.at, talk: { accountId: r.accountId, jid: r.jid }, owed: talk.owed }} />}
        {waiting ? <p className="ch-sys" role="status">{t('common.loading')}</p> : <UpTo r={r} />}
      </div>
      <TalkComposer key={key} talk={talk} side={side} />
    </div>
  );
}

const VIEW = 'chaggu:mail-view', savedView = (): 'chat' | 'mail' => { try { return localStorage.getItem(VIEW) === 'mail' ? 'mail' : 'chat'; } catch { return 'chat'; } };
/**
 * Al abrir un correo se ve la conversación completa de la que hace parte; el correo como llegó queda a un toque, y se recuerda cómo le
 * gusta a cada quien. Si es uno solo (un boletín, un aviso) o la conversación no se pudo leer, se ve como llegó. De las dos maneras se
 * contesta con la misma caja: dice a quiénes les llega y, al enviar, lo que se contestó queda a la vista en la conversación.
 */
export function MailOrThread({ r, mail, calm, onSent, children }: { r: ThreadRef | null; /** El correo que se abrió. */ mail?: string; calm?: boolean; onSent?: () => void; children: ReactNode }) {
  const key = r && threadKey(r), one = useCanales((s) => (key ? s.threads[key] : undefined)), out = useCanales((s) => s.going.some((g) => g.place === key)), [view, setView] = useState(savedView);
  useEffect(() => { if (r) void loadThread(r); }, [key]);
  if (!r) return <>{children}</>;
  if (view === 'chat' && !one?.data && !one?.error) return <p className="hint" role="status">{t('ch.load')}</p>;
  const pick = (v: typeof view) => { setView(v); try { localStorage.setItem(VIEW, v); } catch { /* sin almacenamiento */ } }, sent = () => { setView('chat'); onSent?.(); };
  const asCame = <>{children}<div className="ch-answer">{one?.error && !one.data ? <Oops error={one.error} retry={() => void loadThread(r, true)} /> : <ThreadBox r={r} mail={mail} calm onSent={sent} />}</div></>;
  if ((one?.data?.mails ?? 0) < 2 && !out) return asCame;
  return (
    <>
      <div className="ch-view-row"><div className="seg ch-view" role="radiogroup" aria-label={t('ch.viewAs')}>{(['chat', 'mail'] as const).map((v) => <button key={v} type="button" role="radio" aria-checked={view === v} className={view === v ? 'on' : ''} onClick={() => pick(v)}>{t(v === 'chat' ? 'ch.asChat' : 'ch.asMail')}</button>)}</div><Crowd r={r} /></div>
      {view === 'chat' ? <ThreadPane r={r} mail={mail} calm={calm} onSent={sent} /> : asCame}
    </>
  );
}

// ---------- Escribir: una sola caja, y por dónde sale ----------
/** Lo que se va escribiendo por otro canal. Se guarda mientras la app esté abierta, y vuelve a su caja si no salió. */
interface Draft { text: string; files: readonly Staged[]; /** En un correo, a quiénes. */ aim?: Aimed; /** Cuántas veces ha vuelto: la caja toma el cursor. */ back?: number }
const BLANK: Draft = { text: '', files: [] }, drafts = new Map<string, Draft>(), watching = new Set<() => void>();
const draftOf = (id: string) => drafts.get(id) ?? BLANK;
const setDraft = (id: string, patch: Partial<Draft> | null) => {
  const x = { ...draftOf(id), ...patch };
  if (patch && (x.text || x.files.length || x.aim)) drafts.set(id, x); else drafts.delete(id);
  watching.forEach((f) => f());
};
const useDraft = (id: string) => useSyncExternalStore((f) => { watching.add(f); return () => watching.delete(f); }, () => draftOf(id), () => draftOf(id));
/** Lo que no salió vuelve a la caja. Si ya se estaba escribiendo otra cosa, queda debajo; y si una de las dos era aparte, no quedan para todos. */
const putBack = (id: string, x: Draft) => { const y = draftOf(id), own = !!y.aim && (!!y.text || y.files.length > 0) && (y.aim.on !== null || !sameEdits(y.aim.edits)); setDraft(id, { text: [x.text, y.text].filter(Boolean).join('\n\n'), files: [...x.files, ...y.files], aim: own ? y.aim : x.aim, back: (y.back ?? 0) + 1 }); };
keeps.add(() => [...drafts.values()].some((x) => x.text.trim() || x.files.length > 0));
const me = () => client.getState().data?.me.id ?? '', boxId = (key: string) => `${me()}|${key}`;
/** En cada hilo, a quiénes se les escribió de último mientras la app está abierta: lo que sigue va para los mismos. */
const went = new Map<string, Aimed>();
const aimNow = (id: string, full: MailThreadFullDTO, here?: MailThreadDTO['here']): Aim => { const x = draftOf(id); return aimOf(full, here, x.aim && { ...x.aim, writing: !!x.text || x.files.length > 0 }, went.get(id)); };
function useAim(id: string, full: MailThreadFullDTO | null | undefined, here?: MailThreadDTO['here']): Aim | null {
  const x = useDraft(id);
  return useMemo(() => (full ? aimNow(id, full, here) : null), [id, full, here, x]);
}
/** Seguir con esas personas en ese hilo: la caja queda lista, con lo que ya se hubiera escrito. */
function aimAt(th: MailThreadFullDTO, a: Aim) {
  const id = boxId(threadKey(th)), x = draftOf(id);
  setDraft(id, { aim: aimed(th, { on: a.on, edits: { ...a.edits, bcc: x.aim?.edits.bcc ?? [] } }), back: (x.back ?? 0) + 1 });
}
/** El renglón encima de la caja: a la izquierda por dónde sale y a la derecha el otro camino, a un toque. */
const Way = ({ children, side }: { children?: ReactNode; side?: ReactNode }) => (children || side ? <div className="ch-way">{children}{side && <span className="ch-way-side">{side}</span>}</div> : null);
export const ToChaggu = ({ onClick }: { onClick: () => void }) => <button type="button" className="ch-go is-chaggu" aria-label={t('ch.inChaggu')} onClick={onClick}><ChagguIcon size={16} /><span className="ch-long">{t('ch.inChaggu')}</span><span className="ch-short">chaggu</span></button>;
/** Lo que alguien espera de mí por otro canal. `here`: esa persona lee este chat, así que contestarle aquí es contestarle. */
interface Ask { key: string; who: string; text: string; here: boolean; due: Exclude<Due, { via: 'chaggu' }> }
/** Lo que se tiene encima de la caja en cada chat, para darlo por contestado al escribir por chaggu. */
const facing = new Map<string, Ask>();
/**
 * Le escribo por chaggu a quien esperaba respuesta por otro canal: ya le contesté y deja de faltar. Lo de WhatsApp y Teams el servidor lo sabe por
 * su cuenta (owed.ts › answeredIn) y aquí solo se deja de ver; de un correo, el que se tenía a la vista.
 */
export function answeredByChaggu(conv: ConversationDTO) {
  const s = canales(), d = client.getState().data, ask = facing.get(conv.id);
  if (d && conv.kind === 'direct') {
    const id = directOtherId(d, conv), mine = [...[s.wa, s.teams].flatMap((all) => [listKey('chat', conv.id), listKey('person', id)].flatMap((k) => all[k]?.data?.chats ?? [])), ...[...Object.values(s.waAround), ...Object.values(s.teamsAround)].flatMap((x) => x.data?.chats.filter((y) => y.personId === id) ?? [])];
    for (const key of new Set(mine.filter((x) => x.owed).map(talkKey))) answered(mine.find((x) => talkKey(x) === key)!);
  }
  if (ask?.here && ask.due.via === 'mail') void settle([ask.due]).catch(() => {});
}
/**
 * La caja. En «chaggu» es la de siempre; si se llegó a contestar algo de otro canal, eso queda encima. En «Todo» también sale por chaggu,
 * haya llegado por donde haya llegado: lo que espera respuesta se ve encima y contestar por ese canal es escogerlo. En WhatsApp, en Teams y
 * en Correo sale por ahí, con chaggu a la vista.
 */
export function ChannelComposer({ conv, ch, children }: { conv: ConversationDTO; ch: Channel; /** La caja de siempre. */ children?: ReactNode }) {
  const key = listKey('chat', conv.id), list = useList(key), wa = useWaOf(key), teams = useTeamsOf(key), ref = opened(ch, list), talk = openedTalk(ch, wa, teams), threads = useCanales((s) => s.threads), book = useCanales((s) => s.book), d = useClient((s) => s.data)!;
  const other = conv.kind === 'direct' ? faceById(d, directOtherId(d, conv)) : null, gone = other?.left?.at ?? '', reads = (id: string | null | undefined) => !!id && conv.memberIds.includes(id) && faceById(d, id)?.left?.by !== 'company';
  // Con lo que se llegó, si viene de otra parte: ya está cargado, no se busca nada.
  const here = ch.tab === 'chaggu', heldTalk = useCanales((s) => (here && ch.talk ? talkAt(s, ch.talk) : undefined)), heldRow = useCanales((s) => (here && ch.thread ? threadAt(s, ch.thread) : undefined)), full = here && ch.thread && !heldRow ? threads[threadKey(ch.thread)]?.data : null;
  const heldMail = heldRow ?? (full?.items.length ? rowOf({ ...full, ask: undefined, here: full.circles?.map((c) => c.id), unread: false, last: { from: null, mine: false, ours: false, snippet: '', at: '' } }, full) : undefined);
  const mails: ThreadLine[] = here ? (heldMail ? [heldMail] : []) : ch.mail ? list?.data?.threads ?? [] : [], chats = here ? (heldTalk ? [heldTalk] : []) : [...(ch.wa ? wa?.data?.chats ?? [] : []), ...(ch.teams ? teams?.data?.chats ?? [] : [])];
  // Los de un grupo no los espera nadie en particular (el servidor nunca los trae con `owed`).
  const asks: Ask[] = ch.tab !== 'all' && !here ? [] : [
    ...chats.flatMap((x) => (x.owed && x.owed.at > gone ? [{ key: talkKey(x), who: firstName(other?.name ?? x.name), text: x.owed.text, here: reads(other?.id), due: { via: viaOf(x), at: x.owed.at, talk: x, owed: x.owed } }] : [])),
    ...mails.flatMap((x) => { const ask = x.ask ?? x.last; return x.owed && ask.at > gone ? [{ key: threadKey(x), who: ask.from ? firstName(nameOf(ask.from)) : '', text: snip(ask.snippet), here: reads(ask.from && personOf(book, ask.from.email)), due: { via: 'mail' as const, at: ask.at, thread: x } }] : []; }),
  ].sort((a, b) => b.due.at.localeCompare(a.due.at));
  const carried = ch.thread ? threadKey(ch.thread) : ch.talk ? talkKey(ch.talk) : '', at = Math.max(0, asks.findIndex((x) => x.key === carried)), ask = asks[at];
  const [picked, setPicked] = useState<string | null>(null);
  useEffect(() => setPicked(null), [ch.tab, conv.id, carried]);
  useEffect(() => { if (!ask) return; facing.set(conv.id, ask); return () => { if (facing.get(conv.id) === ask) facing.delete(conv.id); }; });

  const route = routeOf(picked, [...chats.map(talkKey), ...mails.map(threadKey)]), th = mails.find((x) => threadKey(x) === route), w = chats.find((x) => talkKey(x) === route);
  // Para contestar un hilo hay que saber quiénes están en él.
  useEffect(() => { if (th) void loadThread(th); }, [th && route]);
  const seeAsk = () => openTab(conv.id, ask!.due.via, ask!.due.via === 'mail' ? ask!.due.thread : ask!.due.talk);
  const answerIt = (go: () => void) => <button type="button" className="ch-go" onClick={go}>{ask!.due.via === 'mail' ? <Icon name="mail" size={15} /> : <TalkIcon r={ask!.due.talk} size={15} />}<span className="ch-long">{ask!.due.via === 'mail' ? t('ch.replyMail') : t('ch.replyBy', { by: byName(ask!.due.talk) })}</span><span className="ch-short" aria-hidden="true">{t('ch.replyShort')}</span></button>;
  // La caja no cambia de lugar cuando deja de faltar: si no, al enviar se perdería el cursor.
  if (here) return <>{ask && <AskBar x={ask} onOpen={seeAsk}>{answerIt(seeAsk)}</AskBar>}<div className={ask ? 'ch-own' : undefined}>{children}</div></>;
  // A quien le cerraron la cuenta no lee chaggu: con esa persona no se ofrece.
  const open = !other || reads(other.id), toChaggu = (to: ThreadRef | TalkRef) => open && <ToChaggu onClick={() => writeIn(conv.id, to)} />;
  if (ch.tab === 'mail') return ref ? <MailComposer key={threadKey(ref)} th={ref} full={threads[threadKey(ref)]?.data ?? null} row={rowFor(list, ref)} side={toChaggu(ref)} /> : <NewBar conv={conv} />;
  if (ch.tab === 'whatsapp' || ch.tab === 'teams') return talk ? <TalkComposer key={talkKey(talk)} talk={talk} conv={conv.id} side={toChaggu(talk)} /> : null;

  const alike = (x: WaTalkDTO) => chats.filter((y) => isTeams(y) === isTeams(x)), nameTalk = (x: WaTalkDTO) => (x.isGroup ? x.name : alike(x).length > 1 ? talkSub(x, (isTeams(x) ? teams : wa)!.data!) || talkTitle(x) : '');
  const choose = (el: HTMLElement) => openMenuAbove(el, [{ label: t('ch.via'), disabled: true }, { label: 'chaggu', face: <ChagguIcon size={16} />, hint: th || w ? undefined : '✓', onSelect: () => setPicked(null) }, { divider: true },
    ...chats.filter((x) => alike(x).indexOf(x) < WA_IN_ALL || x === w).map((x) => ({ label: [byName(x), nameTalk(x)].filter(Boolean).join(' · '), face: <TalkIcon r={x} size={16} />, hint: w === x ? '✓' : undefined, onSelect: () => setPicked(talkKey(x)) })),
    ...mails.filter((x, n) => n < MAILS_TO_PICK || x === th).map((x) => ({ label: `${t('ch.mail')} · ${subjectOf(x.subject)}`, face: <ProviderIcon provider={x.provider} size={16} />, hint: th === x ? '✓' : undefined, onSelect: () => setPicked(threadKey(x)) })),
    ...(ch.mail && mailsOf(d, book, conv).length ? [{ label: t('ch.newMail'), face: <Icon name="edit" size={16} />, onSelect: () => openNewMail({ to: mailsOf(d, book, conv), chat: conv.id }) }] : [])]);
  const chip = (to?: ReactNode) => (mails.length > 0 || chats.length > 0) && (
    <button type="button" className="ch-route" aria-haspopup="menu" onClick={(e) => choose(e.currentTarget)}>
      {th ? <ProviderIcon provider={th.provider} size={15} /> : w ? <TalkIcon r={w} size={15} /> : <ChagguIcon size={16} />}<span className="ch-by">{t('ch.goesBy')}</span><b className="ellipsis">{th ? subjectOf(th.subject) : w ? byName(w) : 'chaggu'}</b>{to}<Icon name="down" size={14} />
    </button>
  );
  // Lo escogido vale para ese envío: después se vuelve a chaggu.
  const back = () => { if (open) { setPicked(null); cursorIn(conv.id); } };
  const side = th || w ? open && <ToChaggu onClick={back} />
    : ask && answerIt(() => setPicked(ask.key));
  const over = ask && <AskBar x={ask} more={asks.length - 1} onOpen={seeAsk} onNext={() => { const y = asks[(at + 1) % asks.length]!.due; openTab(conv.id, 'all', y.via === 'mail' ? y.thread : y.talk); }} />;
  if (th) return <>{over}<MailComposer key={route} th={th} full={threads[route]?.data ?? null} row={th} chip={chip} side={side} onSent={back} /></>;
  if (w) return <>{over}<TalkComposer key={route} talk={w} conv={conv.id} chip={() => chip(nameTalk(w) && <span className="ellipsis">{nameTalk(w)}</span>)} side={side} onSent={back} /></>;
  const way = chip();
  return <>{over}<Way side={side}>{way}</Way>{over || way ? <div className="ch-own">{children}</div> : children}</>;
}
/** Lo que falta contestar, encima de la caja, como cuando se responde un mensaje. */
function AskBar({ x, more = 0, onOpen, onNext, children }: { x: Ask; more?: number; onOpen: () => void; onNext?: () => void; children?: ReactNode }) {
  return (
    <div className="ch-ask" role="status">
      <button type="button" className="ch-ask-main" title={t('ch.seeThere')} onClick={onOpen}>
        {x.due.via === 'mail' ? <ProviderIcon provider={x.due.thread.provider} size={18} /> : <TalkIcon r={x.due.talk} size={18} />}
        <span className="grow"><span className="ch-ask-top"><b className="ellipsis">{x.who}</b><small>{ago(x.due.at)}</small><Owed />{!x.here && <small className="ellipsis">{t('ch.notHere')}</small>}</span><span className="ch-ask-text ellipsis">{flat(x.text)}</span></span>
      </button>
      {more > 0 && <button type="button" className="link-btn ch-ask-more" onClick={onNext}>{t('ch.askMore', { n: more })}</button>}
      {children}
      <Tick list={[x.due]} name={x.who} />
    </div>
  );
}
/** Con varios hilos a la vista, empezar otro: a la misma altura de la caja de siempre. */
function NewBar({ conv }: { conv: ConversationDTO }) {
  const d = useClient((s) => s.data)!, book = useCanales((s) => s.book), to = useMemo(() => mailsOf(d, book, conv), [d.people, d.former, book, conv]);
  if (!to.length) return null;
  return <div className="composer ch-composer"><button type="button" className="composer-box ch-new" onClick={() => openNewMail({ to, chat: conv.id })}><Icon name="edit" size={18} /><span className="ellipsis">{to.length === 1 ? t('ch.writeTo', { name: firstName(nameOf(to[0]!)) }) : t('ch.writeToAll', { n: to.length })}</span></button></div>;
}
/** Con teclado, Enter envía y Shift+Enter baja de renglón. En el celular Enter baja de renglón: no hay otra forma. */
const typing = () => matchMedia('(hover: hover) and (pointer: fine)').matches;
/** La caja en sí: crece con el texto, guarda lo escrito y muestra cómo le va a llegar. `files`: por aquí también salen archivos. */
function Box({ id, ph, max = 20000, can = true, calm, label, files: withFiles, look, onSend, top, children }: { id: string; ph: string; /** Cuánto cabe: lo que no, no entra a la caja, en vez de perderse al enviar. */ max?: number; can?: boolean; calm?: boolean; label: string; files?: boolean; /** Ver antes cómo le llega; sin esto, enviar ya lo muestra. */ look?: () => void; onSend: () => void; /** Dentro de la caja, encima de lo que se escribe. */ top?: ReactNode; children?: ReactNode }) {
  const x = useDraft(id), input = useRef<HTMLTextAreaElement>(null), [over, setOver] = useState(false), files = useFiles(x.files, (l) => setDraft(id, { files: l }));
  const ready = can && (!!x.text.trim() || x.files.length > 0), send = () => { if (ready) onSend(); }, add = useRef(files.add);
  add.current = files.add;
  useEffect(() => { inSight.add(id); return () => { inSight.delete(id); }; }, [id]);
  useEffect(() => { if (!withFiles) return; const mine = (l: File[]) => add.current(l); sinks.set(id, mine); return () => { if (sinks.get(id) === mine) sinks.delete(id); }; }, [id, withFiles]);
  useLayoutEffect(() => { const el = input.current; if (el) { el.style.height = 'auto'; el.style.height = `${Math.min(180, el.scrollHeight)}px`; } }, [x.text]);
  // La burbuja de gg sube lo que crezca la caja (renglones, archivos, Cc y Cco), igual que en la de chaggu: nunca la tapa.
  const form = useRef<HTMLFormElement>(null);
  useLayoutEffect(() => {
    const el = form.current, box = el?.querySelector('.composer-box');
    if (!el || !box || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (!el.contains(document.activeElement) && document.querySelectorAll('.composer').length > 1) return;
      const b = box.getBoundingClientRect(), way = el.querySelector('.ch-way')?.getBoundingClientRect();
      liftBubble(Math.max(0, Math.round(b.bottom - (way ? way.bottom + 6 : b.top)) - 48));
    });
    ro.observe(el);
    return () => { ro.disconnect(); liftBubble(0); };
  }, []);
  // Con teclado se llega listo para escribir. En el celular no: taparía media conversación.
  useEffect(() => { if (!calm && typing()) input.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => { if (x.back) input.current?.focus({ preventScroll: true }); }, [x.back]);
  return (
    <form ref={form} data-box={id} className={`composer ch-composer ${over ? 'is-over' : ''}`} onSubmit={(e) => { e.preventDefault(); send(); }} {...(withFiles ? takesFiles(files.add, setOver) : {})}>
      {children}
      {files.bad && <p className="ch-gone-too is-bad" role="alert">{files.bad}</p>}
      <div className="composer-box">
        {top}
        <FileTray files={x.files} onRemove={files.remove} />
        <div className="ch-in">
          {withFiles && <button type="button" className="bring-btn" title={t('att.add')} aria-label={t('att.add')} onClick={files.pick}><Icon name="clip" size={20} /></button>}
          <textarea ref={input} rows={1} value={x.text} maxLength={max} aria-label={t('ch.message')} placeholder={ph} onChange={(e) => setDraft(id, { text: e.target.value })}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && typing()) { e.preventDefault(); if (!e.repeat) send(); } }} />
          {ready && look && <button type="button" className="bring-btn" title={t('ch.seeHow')} aria-label={t('ch.seeHow')} onClick={look}><Icon name="eye" size={20} /></button>}
          <button className="send" disabled={!ready} aria-label={label}><Icon name="send" size={19} /></button>
        </div>
      </div>
    </form>
  );
}
/** No salió. En su sitio queda para reintentarlo o corregirlo; si uno ya está en otra pantalla, se avisa. */
const lostIt = (id: string) => (e: unknown) => { if (!inSight.has(id)) toast(t('ch.notSentWhy', { why: errorText(e) }), undefined, 6000); return false; };
const FIELDS = [['to', 'ch.mailTo'], ['cc', 'ch.cc'], ['bcc', 'ch.bcc']] as const, emails = (l: readonly MailAddressDTO[]) => l.map((p) => p.email);
export function MailComposer({ th, full, here: on, row, chip, side, calm, onSent }: { th: ThreadRef; full: MailThreadFullDTO | null; /** En cuál parte del hilo se escribe. */ here?: MailThreadDTO['here']; /** El renglón del hilo en este chat: dice en cuál parte está su gente. */ row?: MailThreadDTO; chip?: (to?: ReactNode) => ReactNode; side?: ReactNode; calm?: boolean; onSent?: () => void }) {
  const here = useMemo(() => on ?? hereOf(row, full), [on, row, full]), id = boxId(threadKey(th)), x = useDraft(id), aim = useAim(id, full, here), circles = full ? circlesOf(full).filter((c) => c.reply) : [], replyOf = (a: Aim | null) => circles.find((c) => c.id === a?.on)?.reply ?? null;
  const my = useClient((s) => s.data!.me.name), known = useKnownMails(), r = replyOf(aim), lists = listsOf(r, aim?.edits ?? NO_EDITS), all = [...lists.to, ...lists.cc, ...lists.bcc], gone = useGoneAmong(all);
  // Un hilo se abre en varios: siempre se dice si va para todos o solo para alguien.
  const sees = full && aim ? reaches(full, aim) : null, only = !!sees?.only, whom = full && sees ? names(toName(full, sees.list), full.people) || t('ch.you') : '', many = circles.length > 1, writing = !!x.text || x.files.length > 0;
  // Con algo escrito ya no cambia solo, aunque alguien más escriba en el hilo.
  useEffect(() => { if (writing && !x.aim && full && aim) setDraft(id, { aim: aimed(full, aim) }); }, [writing, !x.aim, full, aim]);
  const [open, setOpen] = useState<Field | null>(null), [bad, setBad] = useState<string | null>(null), half = useRef<Partial<Record<Field, string>>>({});
  // Rebotó y esa dirección no volvió a escribir: ahí ya no llega nada.
  const dead = full ? emails(all).filter((e) => full.items.some((i) => bouncedIn(i.from.email, i.text).includes(e) && !full.items.some((y) => y.from.email === e && y.at > i.at))) : [];
  useEffect(() => { void loadMarks(); }, []);
  const cc = many || only ? 0 : lists.cc.length, extra = [cc && t('ch.nCc', { n: cc }), lists.bcc.length && t('ch.nBcc', { n: lists.bcc.length })].filter(Boolean).join(', ');
  const brief = r ? <>{only && <Icon name="lock" size={12} />}<span className={`ellipsis ${only ? 'ch-only' : ''}`}>{t(only ? 'ch.toOnly' : many ? 'ch.toAll' : 'ch.to', { names: many || only ? whom : names(lists.to, full!.people) })}</span>{extra && <span className="ch-rest"><span className="ch-by">+ {extra}</span><span className="ch-few">+ {cc + lists.bcc.length}</span></span>}</> : undefined;
  if (full && !r) return <div className="composer ch-composer"><Way side={side}>{chip?.()}</Way><p className="ch-sys">{t(unsaved(th) ? 'ch.justSent' : 'ch.noReply')}</p></div>;
  const warn = [dead.length > 0 && !full!.items.slice(-2).some((i) => isMailer(i.from.email)) && lost(dead), gone.length > 0 && goneSays(gone, 'left.inReply', 'left.inReplyMany')].filter((y): y is string => !!y);
  const look = (y: Draft, a: Aim): Look => {
    const got = reaches(full!, a), few = toName(full!, got.list), plural = (l: readonly unknown[], key: 'ch.onlyNote' | 'ch.newIn') => (l.length > 1 ? `${key}Many` as const : key), c = replyOf(a)!;
    return { via: 'mail', provider: th.provider, from: { name: my, sub: full!.accountEmail }, ...listsOf(c, a.edits), subject: c.subject.trim(), text: y.text.trim(), files: y.files, reply: true,
      warn: [...(got.only && few.length ? [t(plural(few, 'ch.onlyNote'), { names: names(few, full!.people) })] : []), ...(got.fresh.length ? [t(plural(got.fresh, 'ch.newIn'), { names: listed(got.fresh.map((p) => (p.name ? callOf(p, full!.people) : p.email))) })] : []), ...warn] };
  };
  const go = (y: Draft, a: Aim) => {
    const c = replyOf(a)!, to = listsOf(c, a.edits), shown = emails(everyoneIn({ reply: c })), text = y.text.trim(), got = reaches(full!, a);
    went.set(id, aimed(full!, { on: a.on, edits: { ...a.edits, bcc: [] } })); setDraft(id, null); setOpen(null);
    goOut({ place: threadKey(th), text, files: y.files, bcc: to.bcc, ...(got.only ? { aside: a.on ?? '', only: toName(full!, got.list) } : {}), look: () => openPreview(look(y, a), 'sent'), edit: () => putBack(id, { ...y, aim: aimed(full!, a) }) },
      (part) => client.replyMailThread(th.provider, th.id, { body: text, on: a.on, recipients: shown, ...(sameEdits(a.edits) ? {} : { to: emails(to.to), cc: emails(to.cc) }), ...(to.bcc.length ? { bcc: emails(to.bcc) } : {}), names: namesIn([...to.to, ...to.cc, ...to.bcc]), ...(got.fresh.length ? { lang: getLang(), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone } : {}) }, y.files, part),
      { done: () => void loadThread(th, true).then(() => { setTimeout(() => void loadThread(th, true), 4000); }),
        // Alguien entró o salió del hilo: no salió nada. Se vuelve a leer y se muestra a quién le llegaría ahora.
        lost: (e) => { if ((e as { code?: string })?.code !== 'recipients_changed') return lostIt(id)(e); toast(t('ch.changed'), undefined, 6000); void loadThread(th, true); return true; } });
    onSent?.();
  };
  // Un correo no se puede borrar después: antes de salir se ve como le va a llegar, y a quiénes.
  const ready = (then: (y: Draft, a: Aim) => void) => () => {
    const odd = Object.values(half.current).find(Boolean), a = aimNow(id, full!, here), none = !listsOf(replyOf(a), a.edits).to.length;
    if (odd || none) { setBad(odd ? t('ch.badCc', { email: odd }) : t('ch.noTo')); setOpen(open ?? 'to'); } else then(draftOf(id), a);
  };
  const toggle = (f: Field) => () => { half.current = {}; setBad(null); setOpen(open ? null : f); };
  return (
    <Box id={id} ph={only ? t('ch.replyOnlyPh', { names: whom }) : t(many ? 'ch.replyAllPh' : 'ch.replyPh')} can={!!r} calm={calm} label={t('ch.send')} files onSend={ready((y, a) => openPreview(look(y, a), { label: t('ch.send'), run: () => go(y, a) }))}
      top={open && r && <div className="ch-rows">
        {(many || only) && <div className="ch-picks ch-aims" role="radiogroup" aria-label={t('ch.whoGets')}>{circles.map((c) => { const on = c.id === aim!.on && sameEdits(aim!.edits), who = names(toName(full!, everyoneIn(c)), full!.people) || t('ch.you'); return (
          <button key={c.id ?? 'all'} type="button" role="radio" aria-checked={on} className={`ch-pick ${on ? 'is-on' : ''}`} title={who} onClick={() => { aimAt(full!, { on: c.id, edits: NO_EDITS }); half.current = {}; setBad(null); setOpen(null); }}>{c.id && <Icon name="lock" size={11} />}<span className="ellipsis">{c.id ? t('ch.onlyOf', { names: who }) : t('ch.allOf')}</span></button>); })}</div>}
        {FIELDS.map(([f, label]) => (
        <AddressRow key={f} label={t(label)} list={lists[f]} known={known} taken={new Set(emails(all))} auto={open === f} hint={f === 'bcc' ? t('ch.bccHow') : undefined} onText={(v) => { half.current[f] = v; setBad(null); }} onChange={(l) => { const a = aimNow(id, full!, here); setBad(null); setDraft(id, { aim: aimed(full!, { on: a.on, edits: editList(replyOf(a), a.edits, f, l) }) }); }} />))}</div>}>
      <Way side={side}>
        {chip ? chip(open ? undefined : brief) : brief && !open && <button type="button" className="ch-route" title={t('ch.whoGets')} onClick={toggle('to')}><ProviderIcon provider={th.provider} size={14} />{brief}</button>}
        {r && <button type="button" className="ch-ccs" aria-expanded={!!open} title={t('ch.whoGets')} onClick={toggle('cc')}>{open ? t('common.done') : t('ch.ccs')}</button>}
      </Way>
      {bad && <p className="ch-gone-too is-bad" role="alert">{bad}</p>}
      {warn.map((w) => <p key={w} className="ch-gone-too" role="status">{w}</p>)}
    </Box>
  );
}
const TALK_MAX = 4000;
/** Contestar por WhatsApp o por Teams desde mi cuenta. Si está en solo lectura o desconectada, lo dice y ofrece cómo seguir. */
export function TalkComposer({ talk, conv, chip, side, calm, onSent }: { talk: WaTalkDTO; conv?: string; chip?: () => ReactNode; side?: ReactNode; calm?: boolean; onSent?: () => void }) {
  const id = boxId(talkKey(talk)), by = byName(talk), teams = isTeams(talk), my = useClient((s) => s.data!.me.name), many = useCanales((s) => !teams && (s.waBook?.accounts ?? 0) > 1), refresh = () => { if (conv) (teams ? loadTeams : loadWa)('chat', conv, true); }, way = <Way side={side}>{chip?.()}</Way>;
  const app = talk.phone && !talk.isGroup && <button type="button" className="btn small" onClick={() => openWaApp(talk.phone!)}>{t('ch.openBy', { by })}</button>;
  if (talk.accountStatus !== 'connected') return <div className="composer ch-composer">{way}<div className="ch-stop"><span className="grow">{t('ch.waOffline', { account: talk.accountLabel })}</span>{app}<button type="button" className="btn small primary" onClick={() => navigate('/whatsapp')}>{t('mail.reconnect')}</button></div></div>;
  if (!talk.sendEnabled) return <div className="composer ch-composer">{way}<div className="ch-stop"><span className="grow">{t('ch.waReadOnly', { account: talk.accountLabel })}</span>{app}<button type="button" className="btn small primary" onClick={() => turnOnWaSend({ id: talk.accountId, label: talk.accountLabel }, refresh)}>{t('ch.waTurnOn')}</button></div></div>;
  const look = (text: string, then?: 'sent') => openPreview({ via: viaOf(talk), from: { name: my }, to: [{ name: talk.name, email: '' }], group: talk.isGroup, text }, then);
  const send = () => {
    const y = draftOf(id), text = y.text.trim();
    if (!teams && !captureWaPrivacy(talk.accountId, talk.jid)()) return;
    setDraft(id, null);
    goOut({ place: talkKey(talk), text, files: [], look: () => look(text, 'sent'), edit: () => putBack(id, y) }, async () => {
      if (teams) return { id: (await client.sendTeams(talk.jid, text)).id };
      const r = await client.sendWhatsApp(talk.accountId, talk.jid, text);
      if (r.status === 'failed') throw new Error(r.error || t('grid.waFailed'));
      return { queued: r.status === 'queued' };
    }, { done: () => { answered(talk, text); void loadTalk(talk, true).then(() => { refresh(); }); }, lost: lostIt(id) });
    onSent?.();
  };
  return <Box id={id} max={TALK_MAX} calm={calm} ph={many ? t('ch.waPhOf', { account: talk.accountLabel }) : t('ch.phBy', { by })} label={t('ch.sendBy', { by })} look={() => look(draftOf(id).text.trim())} onSend={send}>{way}</Box>;
}

// ---------- Un hilo llevado al chat ----------
/** Dentro de la tarjeta del correo: lo último que se dijo y, al abrirlo, la conversación completa ahí mismo. */
export function ThreadInCard({ email }: { email: SharedMailDTO }) {
  const d = useClient((s) => s.data)!, [open, setOpen] = useState(false), th = email.thread!, souls = new Set(th.people.map(personKey)).size;
  useEffect(() => { if (open && !th.items) client.loadSharedMailFull(email.id).catch((e) => { setOpen(false); oops(e); }); }, [open, !!th.items]);
  // Recién llegada (en vivo) viene sin texto: se pide.
  useEffect(() => { if (!th.last && !th.items) client.loadSharedMail(email.id).catch(() => {}); }, [email.id, !th.last && !th.items]);
  const list = (open ? th.items : null) ?? th.last ?? th.items?.slice(-2) ?? [], more = th.count - (th.last?.length ?? 2);
  // En la tarjeta nadie es «yo»: a la derecha va quien escribió del lado de quien lo llevó.
  const items = list.map((i): Item => ({ id: i.id, channel: 'mail', at: i.at, mine: false, ours: i.out, text: i.bare ? '' : i.text, ...(i.quoted ? { quoted: i.quoted, fwd: !!i.fwd } : {}), reactions: i.reactions, added: i.added, author: { key: i.from.email || nameOf(i.from), name: nameOf(i.from) }, ...(isMailer(i.from.email ?? '') ? { failed: bouncedIn(i.from.email!, i.text) } : {}),
    files: i.files.map((f) => ({ name: f.name, type: f.contentType, path: client.mailAttachmentPath(email.id, f.id) })) }));
  return (
    <div className="ch-card">
      <div className="small muted">{nMails(th.mails)} · {souls === 1 ? t('ch.onePerson') : t('ch.nPeople', { n: souls })}</div>
      {more > 0 && <button type="button" className="link-btn ch-card-more" aria-expanded={open} aria-busy={open && !th.items} onClick={() => setOpen(!open)}>{open ? t('ch.onlyLast') : t('ch.earlier', { n: more })}</button>}
      <div className="ch-card-list">{items.map((i, n) => { const newDay = open && (n === 0 || new Date(items[n - 1]!.at).toDateString() !== new Date(i.at).toDateString()); return <Fragment key={i.id}>{newDay && <div className="ch-sys">{dayOf(i.at)}</div>}{i.failed ? <div className="ch-sys">{lost(i.failed)}</div> : <Bubble d={d} i={i} chips cont={!newDay && joined(items[n - 1], i)} />}</Fragment>; })}</div>
    </div>
  );
}
