import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as RPointerEvent, type ReactNode, type RefObject } from 'react';
import type { BootstrapDTO, ConversationDTO, IssueDTO } from '@tiecoms/contracts';
import { conversationMenu, mutedText } from '../actions.tsx';
import { apiUrl, useClient } from '../app-client.ts';
import { convLink } from '../app-links.ts';
import { owedOf } from '../asks.ts';
import { useDraftOf } from '../drafts.ts';
import { setDrag } from '../grid-actions.ts';
import { activityOf, isMuted, pendingOf, waKey } from '../home-order.ts';
import { getLang, t, useLang } from '../i18n.ts';
import { Icon } from '../icons.tsx';
import { arrange, holdPhotos, isPending, levelOf, type InboxRow } from '../inbox.ts';
import { isClosed, localIso } from '../issue-bits.tsx';
import { newEvent } from '../later.tsx';
import { menuProps, openMenuAt, type MenuItem } from '../menu.tsx';
import { companiesIn, shortCompany } from '../companies.ts';
import { GroupFace, InsideFace, RowGlyph, WhoText, openWho, whoItems } from '../companies-ui.tsx';
import { nameUnder } from '../name-tap.ts';
import { groupCards, withWho, type GroupCard, type WithWho } from '../places.ts';
import { warmRows } from '../prefetch.ts';
import { markAllRead, markRowsRead, openRow, rowSwipe } from '../read-actions.ts';
import { DRAG_TYPE } from '../split.ts';
import { navigate } from '../router.ts';
import { sameDirectory } from '../steady.ts';
import { trackSwipe } from '../swipe.ts';
import { Avatar, SideIcon, conversationPreview, conversationTitle, directOtherId, faceById, isGgChat, isSelfChat, oneLinePoll, orgById, personById, timeLabel } from '../ui.tsx';
import { setInboxFilter, useInbox, useInboxFilter, type HomeTab } from '../use-inbox.ts';
import { openWaMenuAt, useWaPrivacy, waMenuProps } from '../wa-privacy-ui.tsx';
import { CallDot } from './Call.tsx';
import { useIssuesOpen } from '../groups-state.ts';
import { AssistantRows, IssueLines, groupMenuExtra } from './Groups.tsx';
import { MailPinRows } from './MailPins.tsx';
import { openNewMessage } from './Quick.tsx';
import { WaAvatar, waInboxMenu } from './WaInbox.tsx';

/**
 * La lista de chats (CH125): Todo, Grupos y DMs con la misma fila de dos líneas. Arriba quién y cuándo; abajo qué
 * dijeron y cuánto falta. Cada fila se vuelve a pintar solo si cambió ella: un mensaje en un chat no toca las demás.
 */

// ---------- Datos que casi no cambian ----------
/** Personas, empresas y nombres. El mismo objeto mientras solo se muevan contadores (compartido por todas las listas). */
let card: { d: BootstrapDTO; groups: Map<string, GroupCard>; lang: string } | null = null;
function directoryOf(d: BootstrapDTO) {
  if (!card || card.lang !== getLang() || !sameDirectory(card.d, d)) card = { d, groups: groupCards(d), lang: getLang() };
  return card;
}

const NO_ISSUES: IssueDTO[] = [];
let issueLists: { from: Record<string, IssueDTO>; by: Map<string, IssueDTO[]> } | null = null;
/** Tareas abiertas de cada chat, en una sola pasada. Una lista que no cambió conserva su objeto. */
export function openIssuesBy(issues: Record<string, IssueDTO>) {
  if (issueLists?.from === issues) return issueLists.by;
  const by = new Map<string, IssueDTO[]>();
  for (const i of Object.values(issues)) {
    if (!i.conversationId || i.parentIssueId || isClosed(i)) continue;
    const list = by.get(i.conversationId);
    if (list) list.push(i); else by.set(i.conversationId, [i]);
  }
  for (const [id, list] of by) {
    list.sort((a, b) => (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999') || b.updatedAt.localeCompare(a.updatedAt));
    const old = issueLists?.by.get(id);
    if (old && old.length === list.length && old.every((x, k) => x === list[k])) by.set(id, old);
  }
  issueLists = { from: issues, by };
  return by;
}

/** La fecha de hoy. Cambia a medianoche, para que «10:42» pase a decir «Ayer» aunque nadie toque la lista. */
function useDay() {
  const [day, setDay] = useState(() => new Date().toDateString());
  useEffect(() => {
    const check = () => setDay(new Date().toDateString());
    const midnight = new Date(); midnight.setHours(24, 0, 1, 0);
    const timer = setTimeout(check, midnight.getTime() - Date.now());
    document.addEventListener('visibilitychange', check);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', check); };
  }, [day]);
  return day;
}

// ---------- Que no salte, y que si se mueve se vea a dónde ----------
/** Verdadero mientras el mouse se mueve (o el dedo toca) sobre la lista: el clic cae en el chat al que apuntabas. */
function useStill() {
  const [still, setStill] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [hold] = useState(() => (ms: number) => { setStill(true); clearTimeout(timer.current); timer.current = setTimeout(() => setStill(false), ms); });
  useEffect(() => () => clearTimeout(timer.current), []);
  return { still, hold };
}

/** Cuando el orden cambia, las filas se deslizan a su lugar nuevo en vez de aparecer allí de golpe. */
export function useGlide(host: RefObject<HTMLElement | null>, order: string, scope: string) {
  const last = useRef({ order: '', scope: '', tops: new Map<string, number>() });
  useLayoutEffect(() => {
    const el = host.current, was = last.current;
    if (!el || was.order === order) return;
    const rows = [...el.querySelectorAll<HTMLElement>('[data-row]')];
    const tops = new Map(rows.map((r) => [r.dataset.row!, r.offsetTop]));
    last.current = { order, scope, tops };
    if (was.scope !== scope || !was.tops.size || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    // Solo las que se ven, o se veían: el resto ya queda en su lugar.
    const view = (el.closest<HTMLElement>('.side-scroll, .page') ?? el).getBoundingClientRect(), far = view.height;
    const near = (y: number) => y > view.top - 80 && y < view.bottom + 80;
    for (const r of rows) {
      const now = tops.get(r.dataset.row!)!, before = was.tops.get(r.dataset.row!);
      if (now === before) continue;
      const y = r.getBoundingClientRect().top;
      if (!near(y) && !(before !== undefined && near(y + before - now))) continue;
      const frames = before === undefined ? [{ opacity: 0 }, { opacity: 1 }]
        : [{ transform: `translateY(${Math.max(-far, Math.min(far, before - now))}px)` }, { transform: 'none' }];
      r.animate(frames, { duration: 260, easing: 'cubic-bezier(.2, .8, .2, 1)' });
    }
  }, [order, scope]);
}

// ---------- Partes de una fila ----------
export function RowAvatar({ c, dir, group, size, within, brief = false }: { c: ConversationDTO; dir: BootstrapDTO; group?: GroupCard; size: number; within?: string; brief?: boolean }) {
  if (group && within !== undefined) return brief ? <RowGlyph c={c} card={group} size={size} within={within} /> : group.others.length > 1 ? <GroupFace c={c} card={group} size={size} /> : <InsideFace c={c} card={group} size={size} />;
  if (group) return <GroupFace c={c} card={group} size={size} />;
  if (c.avatarUrl) return <img className="row-logo" src={apiUrl(c.avatarUrl)} alt="" loading="lazy" draggable={false} style={{ width: size, height: size, borderRadius: c.kind === 'multi' ? 99 : undefined }} />;
  if (c.deriveKind === 'side') return <SideIcon size={size} />;
  const others = c.memberIds.filter((m) => m !== dir.me.id).map((m) => faceById(dir, m)).filter((p) => !!p);
  if (c.kind === 'multi' && others.length > 1) {
    const each = Math.round(size * .66);
    return <span className="row-duo" style={{ width: size, height: size }}>{others.slice(0, 2).map((p) => <span key={p.id}><Avatar person={p} org={null} size={each} /></span>)}</span>;
  }
  return <Avatar person={faceById(dir, directOtherId(dir, c)) ?? others[0] ?? (c.kind === 'direct' ? personById(dir, dir.me.id) : null)} org={null} size={size} />;
}

/** Tres niveles: naranja con @ si te mencionaron, oscuro si hay algo nuevo, y solo la cifra en gris si está silenciado. */
export function Count({ n, at = 0, muted = false, chats = false }: { n: number; at?: number; muted?: boolean; chats?: boolean }) {
  if (!n && !at) return null;
  const shown = n > 99 ? '99+' : String(n);
  const what = chats ? t(n === 1 ? 'row.chatsOne' : 'row.chats', { n }) : t(n === 1 ? 'row.unreadOne' : 'row.unread', { n });
  return (
    <span className={`count ${at ? 'is-at' : muted ? 'is-muted' : ''}`} role="img" aria-label={at ? `${what} · ${t('mention.youMentioned')}` : what} title={at ? t('mention.youMentioned') : undefined}>
      {at ? <><b>@</b>{n > 1 && shown}</> : shown}
    </span>
  );
}

/** Quién está escribiendo ahora mismo en ese chat. Un aviso anterior a su último mensaje ya no vale. */
function useTyping(c: ConversationDTO): string[] {
  const signals = useClient((s) => s.typing[c.id]);
  const [, again] = useState(0);
  const until = (signals ?? []).reduce((m, x) => Math.max(m, x.until), 0);
  useEffect(() => {
    const left = until - Date.now();
    if (left <= 0) return;
    const timer = setTimeout(() => again((n) => n + 1), left + 30);
    return () => clearTimeout(timer);
  }, [until]);
  // La llegada de su mensaje apaga el aviso: se recuerda cuál era el vigente cuando cambió el último mensaje.
  const seq = useRef({ seq: c.lastMessageSeq, until });
  if (seq.current.seq !== c.lastMessageSeq) seq.current = { seq: c.lastMessageSeq, until };
  const spent = seq.current.until, now = Date.now();
  return until && (signals ?? []).length ? signals!.filter((x) => x.until > now && !(x.until <= spent && x.userId === c.lastHumanPreview?.authorId)).map((x) => x.userId) : [];
}

/** La segunda línea: quién escribe, lo que dejaste a medias o lo último que se dijo (si lo nuevo está en un hilo, ese). */
function Said({ row, dir, active }: { row: InboxRow; dir: BootstrapDTO; active: boolean }) {
  const { lead } = row;
  const typing = useTyping(lead), draft = useDraftOf(row.id);
  if (typing.length) {
    const names = typing.map((id) => personById(dir, id)?.name.split(' ')[0]).filter(Boolean).join(', ');
    return <span className="row-said is-typing">{row.c.kind === 'direct' || !names ? t('row.typing') : t(typing.length > 1 ? 'chat.typingMany' : 'chat.typingOne', { names })}</span>;
  }
  const owed = owedOf(row);
  if (owed && !active) return <span className="row-said">{owed.c !== row.c && <span className="row-thread" title={t('row.inThread', { name: conversationTitle(dir, owed.c) })}><Icon name="thread" size={13} /></span>}<b className="row-owed">{t(owed.ask.poll ? 'ask.row.vote' : `ask.row.${owed.ask.kind}`)}</b> · {oneLinePoll(owed.ask.excerpt).replace(/^📊 /, '')}</span>;
  if (draft && !active) return <span className="row-said"><b className="row-draft">{t('row.draft')}</b> {draft}</span>;
  return <span className="row-said">{lead !== row.c && <span className="row-thread" title={t('row.inThread', { name: conversationTitle(dir, lead) })}><Icon name="thread" size={13} /></span>}{conversationPreview(dir, lead) ?? t('conv.noMessages')}</span>;
}

/** En una fila de una sola línea no cabe el borrador: se dice que está. */
function DraftMark({ id, active }: { id: string; active: boolean }) {
  return useDraftOf(id) && !active ? <b className="row-draft">{t('gh.draft')}</b> : null;
}

/** Con el mouse encima: leído y más opciones, sin abrir el chat. Se montan solo en la fila que estás mirando. */
function RowTools({ row, menu }: { row: InboxRow; menu: (x: number, y: number) => void }) {
  return (
    <span className="row-tools">
      {isPending(row) && <button title={t('menu.markRead')} aria-label={t('menu.markRead')} onClick={() => markRowsRead([row])}><Icon name="check" size={16} /></button>}
      <button title={t('row.more')} aria-label={t('row.more')} aria-haspopup="menu" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); menu(r.left, r.bottom + 4); }}><Icon name="more" size={16} /></button>
    </span>
  );
}
function useHover() {
  const [over, setOver] = useState(false);
  return [over, { onPointerEnter: (e: RPointerEvent) => { if (e.pointerType === 'mouse') setOver(true); }, onPointerLeave: () => setOver(false) }] as const;
}

/** Con quién es, antes de lo último que dijeron: las empresas de fuera con su color, o de qué chat salió un sidechat. */
function whoOf(dir: BootstrapDTO, c: ConversationDTO, title: string, group?: GroupCard, within?: string): WithWho | null {
  if (c.deriveKind === 'side') {
    const from = dir.conversations.find((x) => x.id === c.parentId), text = from ? t('row.sideOf', { name: conversationTitle(dir, from) }) : t('groups.sidechat');
    return { text, title: text, parts: [], more: 0, inside: false };
  }
  // En su propia tarjeta ya se sabe de quién habla: lo que importa es que allá no lo ven.
  if (within !== undefined && group?.inside) return { text: shortCompany(orgById(dir, c.internalOrgId)?.name ?? orgById(dir, dir.me.primaryOrgId)?.name ?? t('co.myTeam')), title: group.company, parts: [], more: 0, inside: true, only: true };
  return withWho(group ? group.others : companiesIn(dir, c), title, group, within);
}
/** El título de un sidechat no repite «Sidechat»: ya lo dicen el ícono y el texto de al lado. */
const bareTitle = (title: string) => title.replace(/^(Sidechat|Consulta)\s*·\s*/i, '');

export interface ChatRowProps {
  row: InboxRow; dir: BootstrapDTO; group?: GroupCard; active?: boolean;
  /** Para que la hora se rehaga al cambiar de día o de idioma. */
  day: string;
  issues?: IssueDTO[]; issuesOpen?: boolean; onIssues?: (id: string) => void;
  /** Va debajo del nombre de esa empresa o comunidad (su tarjeta o su perfil): no se repite, solo se dice quién más está. */
  within?: string;
  /** En una tarjeta de «Por empresa»: con algo nuevo, dos líneas; si no, una. */
  brief?: boolean;
  /** Más aire y letra más grande: las pantallas del celular. */
  roomy?: boolean;
}
export const ChatRow = memo(function ChatRow({ row, dir, group, active = false, issues = NO_ISSUES, issuesOpen = false, onIssues, within, brief = false, roomy = false }: ChatRowProps) {
  const { c, lead } = row, level = levelOf(row), muted = isMuted(c);
  const [over, hover] = useHover();
  const title = group?.label ?? bareTitle(conversationTitle(dir, c));
  const who = useMemo(() => whoOf(dir, c, title, group, within), [dir, c.memberIds, c.parentId, c.kind, title, group, within, getLang()]);
  const two = !brief || isPending(row) || !!owedOf(row);
  const withThem = who && <span className={`row-with ${who.parts.length > 1 ? 'is-many' : who.inside ? 'is-inside' : ''}`} title={who.inside ? t('co.insideHint', { name: who.title }) : who.title}><WhoText who={who} tap /></span>;
  const menu = (): MenuItem[] => [...conversationMenu(row.c, { who: whoItems(dir, c, group), onNewMeeting: () => newEvent({ conversationId: c.id }) }), ...(group ? groupMenuExtra(c, group.ws) : [])];
  const late = issues.length ? issues.filter((i) => i.dueDate && i.dueDate < localIso()).length : 0;
  const marks = <>
    {onIssues && issues.length > 0 && (
      // Va dentro del botón de la fila: un span con rol de botón (no se anidan botones).
      <span role="button" tabIndex={0} aria-expanded={issuesOpen} className={`row-issues ${issuesOpen ? 'on' : ''} ${late ? 'is-late' : ''}`}
        title={`${issuesOpen ? t('groups.hideIssues') : t('groups.showIssues')} · ${issues.length === 1 ? t('groups.issuesCountOne') : t('groups.issuesCount', { n: issues.length })}${late ? ` · ${t('groups.issuesOverdue', { n: late })}` : ''}`}
        onClick={(e) => { e.stopPropagation(); onIssues(c.id); }}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); onIssues(c.id); } }}>☑ {issues.length}</span>
    )}
    {muted && <span className="row-ico" title={mutedText(c) ?? t('side.muted')} aria-label={t('side.muted')} role="img"><Icon name="bellOff" size={14} /></span>}
    <Count n={level === 'muted' ? c.unread : pendingOf(row.sum)} at={row.sum.unreadMentions ?? 0} muted={level === 'muted'} />
  </>;
  const pin = <><CallDot conversationId={c.id} />{c.pinnedAt && <span className="row-ico" title={t('side.pinned')} aria-label={t('side.pinned')} role="img"><Icon name="pin" size={13} /></span>}</>;
  const name = <span className="row-who"><span className="row-name">{title}</span></span>, time = <span className="row-time">{timeLabel(activityOf(lead) || null)}</span>;
  return (
    <div className={`inbox-row is-${level} ${active ? 'is-active' : ''} ${roomy ? 'is-roomy' : ''} ${brief ? (two ? 'is-brief is-two' : 'is-brief') : ''}`} data-row={c.id} data-chat={lead.id} {...hover}>
      <button className="inbox-open" aria-current={active ? 'page' : undefined}
        // Toda la fila abre el chat. Solo el nombre de la empresa o de la comunidad abre lo suyo (name-tap.ts).
        onClick={(e) => { const name = nameUnder(e, two ? 2 : 1); if (name) openWho(name, c.id); else openRow(row); }}
        // Se arrastra al área del chat para abrirla en paralelo (hasta 4, split.ts).
        draggable onDragStart={(e) => { e.dataTransfer.setData(DRAG_TYPE, c.id); e.dataTransfer.setData('text/uri-list', convLink(c.id)); e.dataTransfer.effectAllowed = 'copyMove'; }}
        {...menuProps(menu)}>
        <RowAvatar c={c} dir={dir} group={group} size={brief ? (roomy ? 26 : 22) : roomy ? 46 : 38} within={within} brief={brief} />
        <span className="row-text">
          {two ? <><span className="row-line">{name}{pin}{time}</span><span className="row-line">{withThem}<Said row={row} dir={dir} active={active} />{marks}</span></>
            : <span className="row-line">{name}{withThem}{pin}<DraftMark id={row.id} active={active} />{marks}{time}</span>}
        </span>
      </button>
      {over && <RowTools row={row} menu={(x, y) => openMenuAt(x, y, menu())} />}
      {onIssues && issuesOpen && issues.length > 0 && <IssueLines conv={c} issues={issues} />}
    </div>
  );
});

/** Un chat de WhatsApp movido a la bandeja: la misma fila, con su logo pequeño en la foto. */
export const WaChatRow = memo(function WaChatRow({ row, active = false, brief = false, roomy = false }: { row: InboxRow; active?: boolean; day: string; brief?: boolean; roomy?: boolean }) {
  const w = row.wa!;
  const [over, hover] = useHover();
  if (!useWaPrivacy(() => {}, w)) return null;
  const off = !!w.accountStatus && w.accountStatus !== 'connected';
  const companies = (w as { companies?: { name: string }[] }).companies;
  const pin = w.inboxPinnedAt && <span className="row-ico" title={t('side.pinned')} aria-label={t('side.pinned')} role="img"><Icon name="pin" size={13} /></span>;
  const name = <span className="row-who"><span className="row-name">{w.name}</span><span className="row-co">{companies?.length ? companies.map((x) => x.name).join(' · ') : w.accountLabel}</span></span>;
  const two = !brief || isPending(row) || off, time = <span className="row-time">{timeLabel(w.lastMessageAt)}</span>;
  return (
    <div className={`inbox-row is-${levelOf(row)} ${active ? 'is-active' : ''} ${roomy ? 'is-roomy' : ''} ${brief ? (two ? 'is-brief is-two' : 'is-brief') : ''} ${off ? 'is-off' : ''}`} data-row={row.id} {...hover}>
      <button className="inbox-open" data-wa={waKey(w)} aria-current={active ? 'page' : undefined}
        onClick={() => openRow(row)}
        draggable onDragStart={(e) => setDrag(e, 'wa', { accountId: w.accountId, jid: w.jid, name: w.name, isGroup: w.isGroup }, w.name)}
        {...waMenuProps(w, () => waInboxMenu(w))}>
        <WaAvatar w={w} size={brief ? 26 : roomy ? 46 : 38} />
        <span className="row-text">
          <span className="row-line">{name}{pin}{time}</span>
          {two && <span className="row-line"><span className="row-said">{off ? <b className="row-draft">{t('wa.disconnected')}</b> : w.lastPreview ?? ''}</span><Count n={w.unread} /></span>}
        </span>
      </button>
      {over && <RowTools row={row} menu={(x, y) => openWaMenuAt(w, x, y, waInboxMenu(w))} />}
    </div>
  );
});

// ---------- La lista ----------
/** Con ↑ y ↓ se pasa de un chat a otro sin soltar el teclado. */
function onArrows(e: KeyboardEvent<HTMLElement>) {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  const at = (e.target as HTMLElement).closest('.inbox-open');
  if (!at) return;
  const all = [...e.currentTarget.querySelectorAll<HTMLElement>('.inbox-open')];
  const next = all[all.indexOf(at as HTMLElement) + (e.key === 'ArrowDown' ? 1 : -1)];
  if (next) { e.preventDefault(); next.focus(); next.scrollIntoView({ block: 'nearest' }); }
}

/** El orden de la bandeja con el chat abierto quieto en su sitio. Lo comparten la lista y el árbol. */
export function useSteadyPhotos(rows: readonly InboxRow[], active: string | null, still: boolean) {
  const kept = useRef<ReadonlyMap<string, ConversationDTO>>(new Map());
  return useMemo(() => (kept.current = holdPhotos(rows, kept.current, active, still)), [rows, active, still]);
}

/** Lo común a toda lista de filas: precargar al pasar el mouse, quietud mientras apuntas y flechas del teclado. */
export function useListSurface() {
  const { still, hold } = useStill();
  const [surface] = useState(() => ({
    onPointerOver: warmRows.onPointerOver,
    onPointerDown: (e: RPointerEvent) => {
      warmRows.onPointerDown(e);
      if (e.pointerType === 'mouse') return;
      hold(1500);
      trackSwipe(e.nativeEvent, (at) => {
        const node = at.closest<HTMLElement>('.inbox-row'), acts = node && rowSwipe(node.dataset.row!);
        return acts ? { node, ...acts } : null;
      });
    },
    onPointerMove: (e: RPointerEvent) => { if (e.pointerType === 'mouse') hold(900); },
    onPointerLeave: () => { warmRows.onPointerLeave(); hold(120); },
    onKeyDown: onArrows,
  }));
  return { still, surface };
}

export function useRowData() {
  useLang();
  const data = useClient((s) => s.data)!;
  const { d: dir, groups } = directoryOf(data);
  const day = `${useDay()}|${getLang()}`;
  const issues = openIssuesBy(useClient((s) => s.issues));
  return { dir, groups, day, issues };
}

export function InboxList({ place, tab = 'all', activeConv = null, roomy = false }: { place: 'all' | 'groups' | 'dms'; tab?: HomeTab; activeConv?: string | null; roomy?: boolean }) {
  const { rows } = useInbox();
  const { dir, groups, day, issues } = useRowData();
  const issuesOpen = useIssuesOpen();
  const { still, surface } = useListSurface();
  const photos = useSteadyPhotos(rows, activeConv, still);
  const unreadOnly = tab === 'unread';
  // En DMs, gg y «Tú» van fijos arriba (docs/GG-CHAT.md) y no se repiten abajo; con el filtro sí, para no esconder nada.
  const listed = useMemo(() => (place === 'dms' && !unreadOnly ? rows.filter((r) => r.wa || (!isGgChat(r.c) && !isSelfChat(dir, r.c))) : rows), [rows, place, unreadOnly, dir]);
  const blocks = useMemo(() => arrange(listed, photos, { place, unreadOnly }), [listed, photos, place, unreadOnly]);
  const host = useRef<HTMLDivElement>(null);
  useGlide(host, blocks.map((b) => b.rows.map((r) => r.id).join()).join('/'), `${place}|${tab}`);

  const line = (r: InboxRow): ReactNode => (r.wa
    ? <WaChatRow key={r.id} row={r} active={activeConv === r.id} day={day} roomy={roomy} />
    : <ChatRow key={r.id} row={r} dir={dir} group={groups.get(r.id)} day={day} roomy={roomy} active={activeConv === r.id || (!!activeConv && r.kids.some((k) => k.id === activeConv))}
        issues={issues.get(r.id)} issuesOpen={issuesOpen.open.has(r.id)} onIssues={issuesOpen.toggle} />);
  return (
    <div className="inbox" ref={host} {...surface}>
      <OwedStrip />
      {place === 'dms' && !unreadOnly && <AssistantRows activeConv={activeConv} />}
      {place !== 'groups' && !unreadOnly && <MailPinRows where="main" />}
      {blocks.map((b) => (
        <section key={b.bucket} className="inbox-block" aria-label={t(`inbox.${b.bucket}`)}>
          <div className="inbox-sep" aria-hidden>{t(`inbox.${b.bucket}`)}</div>
          {b.rows.map(line)}
        </section>
      ))}
      {!blocks.length && (unreadOnly ? <AllCaughtUp />
        : place === 'dms' ? <button className="inbox-new" onClick={openNewMessage}><Icon name="plus" /> {t('dms.new')}</button>
        : <div className="hint inbox-empty">{t(place === 'groups' ? 'groups.emptyOrg' : 'inbox.nothing')}</div>)}
    </div>
  );
}

/** Los chats donde me piden algo, antes que nada: sin contestar no se puede seguir escribiendo en ellos. */
export function OwedStrip() {
  const { rows } = useInbox();
  const { dir } = useRowData();
  const owed = useMemo(() => rows.flatMap((r) => owedOf(r) ?? []), [rows]);
  if (!owed.length) return null;
  const go = (o: (typeof owed)[number]) => navigate(`/c/${o.c.id}?m=${o.ask.seq}`);
  const open = (el: HTMLElement) => {
    if (owed.length === 1) return go(owed[0]!);
    const r = el.getBoundingClientRect();
    openMenuAt(r.left, r.bottom + 4, owed.map((o): MenuItem => ({ label: conversationTitle(dir, o.c), icon: o.ask.kind === 'answer' ? '↩' : '✔✔', hint: personById(dir, o.ask.authorId)?.name.split(' ')[0], onSelect: () => go(o) })));
  };
  return (
    <button type="button" className="owed-strip" aria-haspopup={owed.length > 1 ? 'menu' : undefined} onClick={(e) => open(e.currentTarget)}>
      <span className="owed-ico" aria-hidden><Icon name="reply" size={15} /></span>
      <span className="grow">{owed.length === 1 ? t('ask.stripOne') : t('ask.strip', { n: owed.length })}</span>
      <Icon name="next" size={16} />
    </button>
  );
}

/** Nada pendiente: que se note, y que dé gusto. */
export function AllCaughtUp() {
  return (
    <div className="inbox-done">
      <span className="inbox-done-ico"><Icon name="checks" size={26} /></span>
      <b>{t('read.caughtUp')}</b>
      <button className="btn ghost small" onClick={() => setInboxFilter('all')}>{t('read.seeAll')}</button>
    </div>
  );
}

// ---------- Arriba de la lista: qué ver y ponerse al día de un toque ----------
export function InboxFilters({ place, slim = false }: { place: 'all' | 'groups' | 'dms'; slim?: boolean }) {
  const { unread } = useInbox(), filter = useInboxFilter();
  const n = { all: 0, unread: unread[place], mentions: unread.mentions };
  // En la barra, el primero lleva el nombre de la lista (así no gasta otro renglón en un título) y las menciones, su @.
  const name = { all: slim ? t(place === 'groups' ? 'nav.groups' : place === 'dms' ? 'nav.dms' : 'side.allTitle') : t('inbox.fAll'), unread: t('inbox.fUnread'), mentions: slim ? '@' : t('inbox.fMentions') };
  return (
    <div className="side-filters" role="group" aria-label={t('inbox.filters')}>
      {(['all', 'unread', 'mentions'] as const).map((k) => (
        <button key={k} aria-pressed={filter === k} className={`side-filter ${filter === k ? 'on' : ''}`} onClick={() => setInboxFilter(k)}
          {...(k === 'mentions' ? { title: t('inbox.fMentions'), 'aria-label': `${t('inbox.fMentions')}${n.mentions ? `, ${n.mentions}` : ''}` } : {})}>
          {name[k]}{n[k] > 0 && <span className={`home-tab-n ${k === 'mentions' ? 'is-at' : ''}`}>{n[k]}</span>}
        </button>
      ))}
    </div>
  );
}

/** «Marcar todo como leído» de la lista que estás viendo. Sale solo cuando hay algo pendiente, y se puede deshacer. */
export function MarkAllButton({ place }: { place: 'all' | 'groups' | 'dms' }) {
  const { rows, unread } = useInbox();
  if (!unread[place]) return null;
  return (
    <button className="icon-btn view-btn" title={t('read.all')} aria-label={t('read.all')}
      onClick={(e) => markAllRead(rows.filter((r) => isPending(r) && (place === 'all' || r.place === place)), e.currentTarget)}><Icon name="checks" size={18} /></button>
  );
}
