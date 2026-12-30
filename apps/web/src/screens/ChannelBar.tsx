/**
 * Los canales de un chat (CH140, docs/CORREO.md › Hilos como chat): lo que va con el arranque. Abrir un chat solo carga chaggu; lo que se
 * habló por WhatsApp, por Teams o por correo se busca al tocar su pestaña, y las pantallas de cada canal (Canales.tsx) llegan en los ratos libres.
 * <ChannelTabs> es una sola fila bajo el nombre del chat. Si adentro del canal no hay nada que escoger, salen todos con su nombre (chaggu
 * va primero y es donde se llega; de los otros, solo aquellos donde hay algo). Si lo hay (los temas de chaggu, los números de WhatsApp, el
 * correo abierto), los canales se recogen en uno solo, el que se ve, y la fila queda para eso: cinco íconos al lado de seis temas no dejan
 * ver ninguno. Los demás están a un toque, y a chaggu se vuelve siempre desde el comienzo de la fila.
 */
import { useEffect, useMemo, type ReactNode } from 'react';
import type { ConversationDTO, WaWithDTO } from '@tiecoms/contracts';
import { useClient } from '../app-client.ts';
import { hasMail, hasTeams, hasWa, listKey, loadBooks, openTab, opened, openedTalk, useCanales, useReal, type Channel, type Loaded, type Tab } from '../canales-base.ts';
import { t } from '../i18n.ts';
import { Icon } from '../icons.tsx';
import { ChannelBox, ChannelSpot, channelsHere } from '../later.tsx';
import { ChagguIcon, TeamsIcon, WaIcon } from '../mail-bits.tsx';
import { openMenuAt } from '../menu.tsx';
import { directOtherId, faceById } from '../ui.tsx';
import '../canales-bar.css';

const OFF: Channel = { on: false, mail: false, wa: false, teams: false, tab: 'chaggu' }, NONE = { mail: false, wa: false, teams: false };
export function useChannel(conv: ConversationDTO | undefined, off = false): Channel {
  const d = useClient((s) => s.data), book = useCanales((s) => s.book), waBook = useCanales((s) => s.waBook), teamsBook = useCanales((s) => s.teamsBook), cur = useCanales((s) => (conv ? s.tab[conv.id] : undefined)), thread = useReal(cur?.thread), ready = useClient((s) => !!conv && !!s.conversations[conv.id]?.loaded);
  // En qué chats hay algo se pregunta una sola vez, y después de que se vea lo de chaggu.
  useEffect(() => { if (!off && ready) loadBooks(); }, [off, ready]);
  const has = useMemo(() => (off || !d || !conv ? NONE : { mail: hasMail(d, book, conv), wa: hasWa(d, waBook, conv), teams: hasTeams(d, teamsBook, conv) }), [off, d?.people, d?.me.id, book, waBook, teamsBook, conv?.id, conv?.memberIds]);
  const on = has.mail || has.wa || has.teams, tab = cur && (cur.tab === 'mail' ? has.mail : cur.tab === 'whatsapp' ? has.wa : cur.tab === 'teams' ? has.teams : on) ? cur.tab : 'chaggu';
  return on ? { on, ...has, tab, thread, talk: cur?.talk } : OFF;
}

const tabName = (x: Tab) => (x === 'chaggu' ? 'chaggu' : x === 'whatsapp' ? 'WhatsApp' : x === 'teams' ? 'Teams' : t(x === 'all' ? 'ch.all' : 'ch.mail'));
const TabIcon = ({ x }: { x: Tab }) => (x === 'chaggu' ? <ChagguIcon size={16} /> : x === 'whatsapp' ? <WaIcon size={16} /> : x === 'teams' ? <TeamsIcon size={16} /> : <Icon name={x === 'all' ? 'layers' : 'mail'} size={16} />);
export function ChannelTabs({ conv, ch, dock, add }: { conv: ConversationDTO; ch: Channel; /** Los temas del chat. */ dock?: ReactNode; /** «＋ Tema», si todavía no tiene ninguno. */ add?: ReactNode }) {
  const key = listKey('chat', conv.id), list = useCanales((s) => s.lists[key]), wa = useCanales((s) => s.wa[key]), teams = useCanales((s) => s.teams[key]), gone = useClient((s) => (s.data && conv.kind === 'direct' ? faceById(s.data, directOtherId(s.data, conv))?.left?.at : null)) ?? '';
  // La ficha de esa persona, abierta al lado, ya trajo lo mismo: sirve lo más nuevo de los dos.
  const her = useClient((s) => (s.data && conv.kind === 'direct' ? listKey('person', directOtherId(s.data, conv)) : '')), near = <T,>(by: Record<string, Loaded<T> | undefined>) => { const a = by[key], b = by[her]; return b?.data && (!a?.data || b.at > a.at) ? b : a; };
  const seen = useCanales((s) => near(s.lists)), seenWa = useCanales((s) => near(s.wa)), seenTeams = useCanales((s) => near(s.teams));
  if (!ch.on) return dock ? <div className="chat-header-topics">{dock}</div> : null;
  // Un punto donde falta contestar, de lo que ya se trajo: por un punto no se va a buscar nada.
  const waits = (x?: Loaded<WaWithDTO>) => !!x?.data?.chats.some((y) => y.unread > 0 || (y.owed && y.owed.at > gone));
  const news = { all: false, chaggu: ch.tab !== 'all' && conv.unread > 0, whatsapp: waits(seenWa), teams: waits(seenTeams), mail: !!seen?.data?.threads.some((x) => x.owed && (x.ask ?? x.last).at > gone) };
  const mail = !!opened(ch, list), spot = ch.tab === 'chaggu' ? dock : (mail || openedTalk(ch, wa, teams)) && <ChannelSpot conv={conv} ch={ch} />;
  const all: Tab[] = ['chaggu', 'all', ...(ch.wa ? ['whatsapp' as const] : []), ...(ch.teams ? ['teams' as const] : []), ...(ch.mail ? ['mail' as const] : [])], dot = <i className="ch-dot" role="img" aria-label={t('ch.owed')} title={t('ch.owed')} />;
  if (!spot) return (
    <div className="ch-bar"><div className="ch-tabs" role="tablist" aria-label={t('ch.tabs')}>{all.map((x) => (
      <button key={x} type="button" role="tab" aria-selected={ch.tab === x} aria-label={tabName(x)} title={tabName(x)} className={`ch-tab ${ch.tab === x ? 'is-on' : ''}`} onClick={() => openTab(conv.id, x)}>
        <TabIcon x={x} /><span>{tabName(x)}</span>{news[x] && ch.tab !== x && dot}
      </button>))}</div>{ch.tab === 'chaggu' && add && <div className="ch-spot">{add}</div>}</div>
  );
  const home = ch.tab !== 'chaggu', pick = (el: HTMLElement) => { const r = el.getBoundingClientRect(); openMenuAt(r.left, r.bottom + 6, all.map((x) => ({ label: x === 'all' ? t('ch.allOfThem') : tabName(x), face: <TabIcon x={x} />, hint: x === ch.tab ? '✓' : !news[x] ? undefined : x === 'chaggu' ? t('topic.unreadN', { n: conv.unread }) : t('ch.owed'), onSelect: () => openTab(conv.id, x) }))); };
  return (
    <div className="ch-bar is-in">
      <div className="ch-switch">
        {home && <button type="button" className="ch-tab" aria-label="chaggu" title={t('ch.backHere')} onClick={() => openTab(conv.id, 'chaggu')}><ChagguIcon size={16} />{news.chaggu && dot}</button>}
        <button type="button" className="ch-tab ch-now" aria-haspopup="menu" aria-label={t('ch.switch', { name: tabName(ch.tab) })} title={t('ch.switchHow')} onClick={(e) => pick(e.currentTarget)}>
          <TabIcon x={ch.tab} /><span>{tabName(ch.tab)}</span><Icon name="down" size={13} />{all.some((x) => x !== ch.tab && x !== 'chaggu' && news[x]) && dot}
        </button>
      </div>
      <div className="ch-spot">{spot}</div>
    </div>
  );
}

/** La caja: la de siempre, tal cual, mientras se esté en chaggu y no se haya llegado a contestar algo de otro canal. */
export function ChannelComposer({ conv, ch, children }: { conv: ConversationDTO; ch: Channel; /** La caja de siempre. */ children: ReactNode }) {
  return ch.tab === 'chaggu' && !ch.thread && !ch.talk ? <>{children}</> : <ChannelBox conv={conv} ch={ch}>{children}</ChannelBox>;
}
/** Por dónde sale lo que se suelte en este chat: por chaggu (`null`), por la caja de otro canal, o por ninguno si ahí solo se escribe. */
export const dropsInto = (chat: Element, ch: Channel): ((l: File[]) => void) | null => (ch.tab === 'chaggu' ? null : channelsHere()?.dropsInto(chat, ch) ?? null);
