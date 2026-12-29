import { scrollWithin } from '../scroll-within.ts';
import { ChatSleigh } from '../seasonal.tsx';
import { PaneSizeControl, type PaneSizing } from './PaneSizeControl.tsx';
import { showDialogUntilClosed } from '../actions.tsx';
import { usePersonalPreferences, chatAppearanceStyle } from '../personal-prefs.ts';
import { isTaskActivity } from '../chat-activity.ts';
import { TOPIC_ALL, filterForEntry, filterForMessage, countsAsUnread, nextTopicWithPending, orderTopicsForDock, pendingInView, pendingSeqs, topicUnreadCounts, withoutLeft } from '../topic-order.ts';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ConversationDTO, IssueDTO, MessageDTO, TopicDTO } from '@tiecoms/contracts';
import { QUICK_REACTIONS } from '@tiecoms/contracts';
import { client, useClient } from '../app-client.ts';
import { askYes, onYes } from '../asking.tsx';
import { ForwardToChatsDialog, StackedAvatars } from './Chats.tsx';
import { openEmojiPicker, toggleReaction } from './Reactions.tsx';
import { LinksPane } from './Links.tsx';
import { ReminderDialog, conversationMenu, forwardMenu, muteMenu, muteOptions, mutedText, openDialog, remindMenu, useExpiry } from '../actions.tsx';
import { GgButton, GgSidePanel, SelectionBar, SuggestDialog, convSource, type GgHost, type Quote } from './GgSide.tsx';
import { errorText, locale, t, tn } from '../i18n.ts';
import { CompanySetupBanner } from './Welcome.tsx';
import { messageLink, messageNumber } from '../app-links.ts';
import { contextHandler, copyLink, copyText, menuProps, openMenuAt, toast, type MenuItem } from '../menu.tsx';
import { BASE, navigate, onRoute, queryParam } from '../router.ts';
import { flashPane } from '../split.ts';
import { installHideActionsWhileSelecting } from '../msg-select.ts';
import { conversationSelection, conversationText, fullMessageText } from '../conversation-copy.ts';
import { MAX_PANES, ZOOM_MAX, ZOOM_MIN, convZoomNow, setConvZoom, splitAvailable, useConvZoom, useWide } from '../split.ts';
import { SplitPicker } from './SplitPicker.tsx';
import { directOtherId, Avatar, ConvAvatar, Modal, authorOf, conversationSubtitle, conversationTitle, dayLabel, faceById, isGgChat, isSelfChat, orgById, personById, personColor, sameAuthor } from '../ui.tsx';
import { leakIn } from '../anon.ts';
import { tellsItIsMe, writesAnon } from '../anon-mode.ts';
import { aliasMenu, asMyself, type AnonNote } from './AnonMode.tsx';
import { mayContactAuthor } from '../historical-author.ts';
import { useDrafts } from './Attachments.tsx';
import { mentionsFor, mentionsMe, type MentionToken } from './Mentions.tsx';
import { QuickReplies, SideConnector, SideDialog, replyPrivately, takePrivateDraft } from './Side.tsx';
import { createChatRecovery } from '../chat-recovery.ts';
import { DerivedPendingStrip, JoinRequestsStrip } from './Pending.tsx';
import { GgThinking, saveToSelf } from './Assistant.tsx';
import type { CardActions } from '../mail-bits.tsx';
import { ChannelComposer, ChannelTabs, dropsInto, useChannel } from './ChannelBar.tsx';
import { AddMembersDialog, ChannelEmpty, ChannelView, channelsHere, ChatInfoPanel, IssueDrawer, MeetingStrip, NewIssueDialog, PersonalChatDialog, newEvent, openChatInfo, openForwardCard, openPersonProfile } from '../later.tsx';
import type { InfoHost } from './Info.tsx';
import { tagsShown } from '../member-tags.ts';
import { answerFor, owedIn } from '../asks.ts';
import { toggleSaved } from '../saved-ui.tsx';
import { CallBanner, CallButtons, callIn } from './Call.tsx';
import { isClosed } from '../issue-bits.tsx';
import { DeriveDialog, LineageBar } from './Lineage.tsx';
import { ChatBar } from './ChatBar.tsx';
import { firstUnread, readThroughVisible, isReadTransparentMessage, visibleMessageSeqs, unreadWhileAway, unreadStep } from '../chat-nav.ts';
import { AddTopic, TopicDock, TopicEmpty, activeTopicIdsNow, newTopicDialog, openTopicMenu, topicMenu, useTopics } from './Topics.tsx';
import { toChaggu } from '../canales-base.ts';
import { ChatSearchBar } from './Chat17.tsx';
import { refsFor, type RefToken } from '../chat17.ts';
import { markAgain } from '../perf.ts';
import { claimFileDrag, installFileDropGuard, isFileDrag } from '../file-drop.ts';

import { ChatHeaderPopover } from './ChatHeaderPopover.tsx';
import { useDirectory, useKidsByMessage, useSteadyApi } from '../steady.ts';
import { ChatWith, CompanyButton, GroupFace } from '../companies-ui.tsx';
import { groupCards } from '../places.ts';
import { saveDraft } from '../drafts.ts';
import { onUnread, openedToRead } from '../read-actions.ts';
import { trackSwipe } from '../swipe.ts';
import { Icon } from '../icons.tsx';
import { Composer, type ComposerHandle } from './Composer.tsx';
import { NextTopic, NextUnread } from './NextUnread.tsx';
import { MessageList, groupLinkRuns, pendingMessage, type MessageApi, type MessageSetup, type Row } from './Messages.tsx';
// La barra de acciones no tapa el texto mientras lo seleccionas (msg-select.ts).
installHideActionsWhileSelecting();

/** ¿Sigue al anterior? Misma persona y menos de 5 minutos: no repite foto, nombre ni hora. */
const follows = (prev: MessageDTO | null, m: MessageDTO) => !!prev && prev.kind === 'text' && m.kind === 'text' && sameAuthor(prev, m) && !m.replyTo && !m.forwarded
  && Date.parse(m.createdAt) - Date.parse(prev.createdAt) < 5 * 60_000;
const NO_MESSAGES: MessageDTO[] = [];
/** Dentro de un tema, repetir su nombre en cada mensaje no dice nada: la etiqueta es para «Todo». */
const NO_TOPICS: ReadonlyMap<string, TopicDTO> = new Map();
/** Cuántas veces se busca más atrás, de a 100 mensajes, para llenar un tema antes de preguntar. */
const LOOK_BACK = 3;
const DETAILS_KEY = 'chaggu:chat-details';
const excerpt = (s: string, n = 90) => s.replace(/\s+/g, ' ').trim().slice(0, n);

/** Panel dentro de la vista en paralelo (Split.tsx): activo = el del URL; count = cuántos hay abiertos. */
export interface PaneProps { size?: PaneSizing; active: boolean; count: number; onClose: () => void; onOnly: () => void; pinned?: boolean; onPin?: () => void; onTint?: (anchor: HTMLElement) => void; onCollapse?: () => void }

/** Mientras llegan los primeros mensajes: la forma de un chat, no la palabra «Cargando». */
const ChatWait = () => <div className="chat-wait" role="status" aria-label={t('common.loading')}>{[58, 34, 72, 45].map((w) => <span key={w}><i /><i style={{ width: `${w}%` }} /></span>)}</div>;

export function ConversationScreen({ id, embedded, pane, search }: { id: string; embedded?: { onClose: () => void; anchor?: MessageDTO | null; onSeeAnchor?: () => void }; pane?: PaneProps; search?: string }) {
  const d = useClient((s) => s.data)!;
  const conv = d.conversations.find((c) => c.id === id);
  const local = useClient((s) => s.conversations[id]);
  const pendingAll = useClient((s) => s.pending);
  const typing = useClient((s) => s.typing[id]);
  const pinIds = useClient((s) => s.pins[id]);
  const allIssues = useClient((s) => s.issues);
  // Los detalles se abren cuando los pides y se quedan como los dejaste (antes salían solos en cada chat).
  const [panelPref, setPanelPref] = useState(() => { try { return window.innerWidth > 1180 && localStorage.getItem(DETAILS_KEY) === '1'; } catch { return false; } });
  const [since] = useState(Date.now);
  const setPanel = (on: boolean) => { setPanelPref(on); if (window.innerWidth > 1180) try { localStorage.setItem(DETAILS_KEY, on ? '1' : '0'); } catch { /* sin almacenamiento */ } };
  // Con varias conversaciones en paralelo no cabe el panel de detalles.
  /** La info va al lado del chat si hay ancho; en el celular, la cuadrícula y los hilos se abre como ficha. */
  const panelFits = useWide() && !embedded && !pane;
  const panel = panelPref && panelFits;
  // Conversación lateral abierta como panel a la derecha (o hoja en el teléfono).
  const [sideId, setSideId] = useState<string | null>(null);
  const [sideFor, setSideForState] = useState<{ message: MessageDTO; userIds: string[] } | null>(null);
  const setSideFor = (v: MessageDTO | { message: MessageDTO; userIds: string[] } | null) => setSideForState(v && 'message' in v ? v : v ? { message: v, userIds: [] } : null);
  const [privateReply, setPrivateReply] = useState<MessageDTO | null>(() => takePrivateDraft(id));
  const drafts = useDrafts(id);
  const [dropping, setDropping] = useState(false);
  // La capa se apaga sola si dejan de llegar dragover (salió de la ventana o Safari no da relatedTarget).
  const dropTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const endDrop = () => { if (dropTimer.current) clearTimeout(dropTimer.current); dropTimer.current = null; setDropping(false); };
  useEffect(() => { installFileDropGuard(); return () => { if (dropTimer.current) clearTimeout(dropTimer.current); }; }, []);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deriving, setDeriving] = useState<MessageDTO | null>(null);
  const [newIssue, setNewIssue] = useState<{ origin?: MessageDTO; title?: string; assigneeName?: string | null; due?: string | null } | null>(null);
  // «gg de este chat» (docs/WA-BANDEJA-GG-CHAT.md): panel privado, citas, selección múltiple y borrador en la caja.
  const [ggOpen, setGgOpen] = useState(false);
  const [ggUsed, setGgUsed] = useState(false);
  const [ggQuotes, setGgQuotes] = useState<Quote[]>([]);
  const [ggRequest, setGgRequest] = useState<{ key: number; kind: 'reply' | 'ask'; text?: string; ids?: string[] } | null>(null);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [suggestFor, setSuggestFor] = useState<string[] | null>(null);
  const [longSending, setLongSending] = useState(false);
  // ?issue=<id>: se abre directo el asunto (desde el árbol de Grupos).
  const chatPath = `/c/${id}`;
  const isDestination = () => !embedded && location.pathname === BASE + chatPath;
  const [openIssue, setOpenIssue] = useState<string | null>(() => isDestination() ? queryParam('issue') : null);
  const [highlight, setHighlight] = useState<number | null>(null);
  // Mensajes con tema a los que se saltó desde «Todo» (quedan a la vista aunque «Todo» esconda los temas).
  const [revealed, setRevealed] = useState<Set<number>>(() => new Set());
  const [replyTo, setReplyTo] = useState<MessageDTO | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [messageFeed, setMessageFeed] = useState<'messages' | 'activity'>('messages');
  const personal = usePersonalPreferences();
  const personalChat = personal.conversations[id] ?? {};
  const [showPins, setShowPins] = useState(false);
  const [showLinks, setShowLinks] = useState(false);
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(() => new Set());
  // Temas (docs/TEMAS.md): la banderita elegida filtra el chat y es el tema de lo que escribo.
  const { list: topics, ready: topicsReady } = useTopics(id);
  // null = «General» (lo que no tiene tema; así abre el chat), TOPIC_ALL = «Todo», o el id de un tema (docs/TEMAS.md).
  const [topicFilter, setTopicFilter] = useState<string | null>(null);
  const topicFilterNow = useRef(topicFilter);
  topicFilterNow.current = topicFilter;
  const topicById = useMemo(() => new Map(topics.map((x) => [x.id, x])), [topics]);
  const activeFilter = topicFilter && topicById.get(topicFilter) && !topicById.get(topicFilter)!.archivedAt ? topicFilter : null;
  const activeTopicIds = useMemo(() => new Set(topics.filter((x) => !x.archivedAt).map((x) => x.id)), [topics]);
  const showAll = topicFilter === TOPIC_ALL;
  const generalOnly = !activeFilter && !showAll && activeTopicIds.size > 0;
  /** ¿La caja está vacía? Solo cambia al empezar o al borrar todo: cada letra se queda en Composer.tsx. */
  const [composerEmpty, setComposerEmpty] = useState(true);
  const composer = useRef<ComposerHandle>(null);
  const channel = useChannel(conv, !!embedded || !!search), other = channel.tab !== 'chaggu';
  const scroller = useRef<HTMLDivElement>(null);
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  hostRef.current = host;
  // Zoom de este chat (A− / A+ o ⌘/Ctrl + rueda), para leer mejor cuando hay varios en paralelo.
  const zoom = useConvZoom(id);
  useEffect(() => {
    if (!host || embedded) return;
    const wheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      setConvZoom(id, convZoomNow(id) + (e.deltaY < 0 ? 0.1 : -0.1));
    };
    host.addEventListener('wheel', wheel, { passive: false });
    return () => host.removeEventListener('wheel', wheel);
  }, [host, id, embedded]);
  // Chat largo (docs/GRUPOS.md › «Navegar un chat largo»): con no leídos se abre en el primero, con la línea
  // «N mensajes nuevos». Lo leído se toma al montar, antes de marcar nada.
  const [entry] = useState(() => {
    const c = client.getState().data?.conversations.find((x) => x.id === id);
    if (!c || c.unread <= 0 || (isDestination() && messageNumber(queryParam('m')))) return null;
    return { readFrom: Math.max(c.lastReadSeq, c.historyFromSeq), unread: c.unread };
  });
  const [baseRead] = useState(() => { const c = client.getState().data?.conversations.find((x) => x.id === id); return c ? Math.max(c.lastReadSeq, c.historyFromSeq) : 0; });
  // Entraste a ponerte al día: al final sale «Siguiente sin leer». Si respondes ya estás conversando, y se quita.
  const [catchingUp, setCatchingUp] = useState(() => !embedded && (!!entry || openedToRead(id)));
  const [newLine, setNewLine] = useState<number | null>(null);
  /** Cuántos dice la línea: los que de verdad quedan debajo al entrar. El contador de la lista puede venir de lo guardado y estar viejo. */
  const [newCount, setNewCount] = useState(0);
  const placing = useRef(!!entry);
  const loadingUnread = useRef(false);
  const [placementFailed, setPlacementFailed] = useState(false);
  const [placementStep, setPlacementStep] = useState(0);
  // El cliente comparte los vistos entre paneles y reemplaza el conjunto al marcar «no leído» a mano.
  const visibleRead = client.seenAhead(id);
  const [seenTick, setSeenTick] = useState(0);
  const justPlaced = useRef(false);
  // Posición respecto al final: lejos (más de una pantalla), abajo, y si la línea de nuevos quedó arriba.
  const [nav, setNav] = useState({ far: false, bottom: !entry, lineAbove: false });
  // Mensajes que llegaron mientras la persona estaba arriba: se cuentan desde el último seq que vio abajo.
  const awaySeq = useRef<number | null>(entry ? client.getState().data?.conversations.find((x) => x.id === id)?.lastMessageSeq ?? null : null);
  const atBottom = useRef(!entry);
  const prevHeight = useRef(0);
  const prevFirst = useRef<number | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  // Un hilo o sidechat abierto al lado recibe el cursor: se escribe ahí sin tocar el chat principal.
  useEffect(() => { if (embedded) requestAnimationFrame(() => input.current?.focus()); }, [embedded ? id : null]);
  const sideAnchorFor = () => replyTo ?? [...(local?.messages ?? [])].reverse().find((m) => m.kind === 'text' && !m.deletedAt && !!m.body) ?? null;
  // Tanda 1.7: la búsqueda dentro del chat.
  const [searching, setSearching] = useState(false);
  // ⌘F / Ctrl+F (lo despacha Shell): abre la búsqueda dentro del chat o vuelve a enfocarla.
  useEffect(() => {
    // En paralelo solo busca el panel activo, y dentro de su propio chat.
    if (pane && !pane.active) return;
    const on = () => {
      setSearching(true);
      requestAnimationFrame(() => { const el = (hostRef.current ?? document).querySelector<HTMLInputElement>('.chat-search input'); el?.focus(); el?.select(); });
    };
    addEventListener('chaggu:chat-search', on);
    return () => removeEventListener('chaggu:chat-search', on);
  }, [pane?.active]);
  // Lo que llega con seq mayor que esto después de abrir el chat es «en vivo» (confeti y carita triste).
  const liveFrom = useRef<number | null>(null);
  // Mensaje al que se saltó: se centra cuando ya está pintado con el filtro nuevo (ver el efecto sobre `rows`).
  const scrollToSeq = useRef<number | null>(null);
  // Lo primero sin leer de un tema va arriba, con su línea «Nuevos», como al entrar al chat; lo demás, al centro.
  const scrollAlign = useRef<'center' | 'start'>('center');
  const [, setJumpTick] = useState(0);
  const lastJump = useRef(0);
  const jumpTo = (seq: number, source: 'link' | 'local' = 'local') => {
    const request = ++lastJump.current;
    setHighlight(null);
    atBottom.current = false;
    // Un mensaje de chaggu se ve en lo de chaggu, aunque el chat se haya dejado en Correo.
    if (!embedded) toChaggu(id);
    // Los temas se esperan antes de decidir: si aún no habían llegado, el chat quedaba siempre en «General».
    void client.ensureMessage(id, seq).then(async (found) => {
      if (request !== lastJump.current) return;
      if (!found) {
        const en = locale().startsWith('en');
        const history = client.getState().conversations[id];
        const older = history?.hasMore && seq < (history.messages[0]?.seq ?? 0);
        toast(en ? 'Message unavailable.' : 'Mensaje no disponible.', older ? {
          label: en ? 'Load more history' : 'Cargar más historial',
          run: () => { if (request === lastJump.current) jumpTo(seq, source); },
        } : undefined);
        return;
      }
      // Un enlace selecciona el tema actual del mensaje incluso desde «Todo». Una búsqueda
      // o respuesta dentro del chat conserva la vista «Todo» si ya estaba elegida.
      const target = client.getState().conversations[id]?.messages.find((m) => m.seq === seq);
      if (!target) return;
      const activeIds = await activeTopicIdsNow(id, source === 'link' ? target.topicId : null);
      if (request !== lastJump.current) return;
      const want = filterForMessage(target, activeIds, topicFilterNow.current, source);
      if (want !== topicFilterNow.current) setTopicFilter(want);
      placing.current = false;
      atBottom.current = false;
      setHighlight(seq);
      setRevealed((x) => (x.has(seq) ? x : new Set(x).add(seq)));
      scrollToSeq.current = seq; scrollAlign.current = 'center';
      setJumpTick((n) => n + 1);
      setTimeout(() => { if (lastJump.current === request) setHighlight(null); }, 2800);
    }).catch((e) => { if (request === lastJump.current) toast(errorText(e)); });
  };

  /**
   * Abrir con reintento: un 502/503/504 o un corte de red (p. ej. mientras se despliega el API) no deja el
   * chat roto con «Bad Gateway». Reintenta con espera creciente (≈30 s en total) y otra vez cuando vuelve la
   * conexión; el borrador sigue en el compositor. Un error permanente (403, 404…) se muestra tal cual.
   */
  const [retrying, setRetrying] = useState(false);
  const recovery = useRef<ReturnType<typeof createChatRecovery> | null>(null);
  const openWithRetry = () => recovery.current?.start();
  const sessionIdentity = useClient(() => client.getSessionIdentity());
  const connection = useClient((s) => s.connection);

  useEffect(() => {
    // Abrir el chat de nuevo suelta el «no leído» marcado a mano: desde aquí se lee normal.
    client.releaseUnreadHold(id);
    const owner = createChatRecovery({
      identity: client.getSessionIdentity,
      loaded: () => !!client.getState().conversations[id]?.loaded,
      subscribe: client.subscribe,
      open: (signal) => client.openConversation(id, false, signal),
      change: (state) => {
        setRetrying(state.status === 'retrying');
        setError(state.status === 'failed' ? state.error ? errorText(state.error) : t('err.updating') : null);
      },
    });
    recovery.current = owner;
    void owner.start();
    return () => { owner.dispose(); if (recovery.current === owner) recovery.current = null; };
  }, [id, sessionIdentity]);
  useEffect(() => { if (connection === 'online' && (retrying || error) && !client.getState().conversations[id]?.loaded) void openWithRetry(); }, [connection]);

  useEffect(() => {
    // La pantalla se monta de nuevo por conversación (key={id}), así el borrador no se cruza.
    client.loadIssues({ conversationId: id }).catch(() => {});
    client.loadPins(id).catch(() => {});
    // ?m=seq: salta a un mensaje (origen de un asunto, derivada, resultado devuelto, recordatorio o enlace copiado).
    const target = isDestination() && messageNumber(queryParam('m'));
    if (target) jumpTo(target, 'link');
    return () => { lastJump.current++; };
  }, [id]);
  // Los otros paneles de la cuadrícula y los chats laterales no heredan el salto del panel activo.
  const jumpRef = useRef(jumpTo);
  jumpRef.current = jumpTo;
  useEffect(() => {
    if (embedded) return;
    return onRoute(chatPath, () => {
      const target = messageNumber(queryParam('m'));
      setOpenIssue(queryParam('issue'));
      if (target) {
        setShowLinks(false);
        setShowPins(false);
        setSideId(null);
        jumpRef.current(target, 'link');
        flashPane(id);
      }
    });
  }, [id, !!embedded]);

  // Esc quita la selección (sin gg abierto; con gg abierto ya lo hace su propio Esc).
  useEffect(() => {
    if (!selected.size || ggOpen) return;
    const esc = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('.modal, .ctx-menu')) setSelected(new Set()); };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [selected.size > 0, ggOpen]);
  useEffect(() => { setSelected(new Set()); setGgQuotes([]); setGgRequest(null); setSuggestFor(null); setGgOpen(false); }, [id]);
  useEffect(() => { if (!ggOpen) return; const escape = (event: globalThis.KeyboardEvent) => { if (event.key !== 'Escape' || document.querySelector('.modal, .ctx-menu')) return; if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); setGgOpen(false); setSelected(new Set()); setGgQuotes([]); setGgRequest(null); setSuggestFor(null); }; window.addEventListener('keydown', escape); return () => window.removeEventListener('keydown', escape); }, [ggOpen]);

  useEffect(() => { if (local?.loaded && liveFrom.current == null) liveFrom.current = conv?.lastMessageSeq ?? 0; }, [local?.loaded]);
  // Medición: desde que se monta el chat hasta que sus mensajes están a la vista (perf.ts).
  useEffect(() => { markAgain(`chaggu:chat-open:${id}`); }, [id]);
  useEffect(() => { if (local?.loaded) markAgain(`chaggu:chat-shown:${id}`); }, [id, local?.loaded]);
  useEffect(() => { if (local?.cached) markAgain(`chaggu:chat-painted:${id}`); }, [id, local?.cached]);
  const pending = useMemo(() => pendingAll.filter((p) => p.conversationId === id), [pendingAll, id]);
  const byId = useMemo(() => new Map((local?.messages ?? []).map((m) => [m.id, m])), [local?.messages]);
  const bySeq = useMemo(() => new Map((local?.messages ?? []).map((m) => [m.seq, m])), [local?.messages]);
  const issueTopicOf = (m: MessageDTO) => {
    try { const p = JSON.parse(m.body); return p?.k === 'issue.created' ? allIssues[p.issueId]?.topicId ?? null : null; } catch { return null; }
  };
  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [];
    let lastDay = '';
    // Un día puede salir dos veces si la historia no viene en orden: con la misma clave quedaba un rótulo suelto al cambiar de tema.
    const days = new Set<string>(), dayKey = (day: string, m: MessageDTO) => (days.has(day) ? `d${day}-${m.id}` : (days.add(day), `d${day}`));
    let prev: MessageDTO | null = null;
    for (const m of local?.messages ?? []) {
      if (messageFeed === 'messages' && isTaskActivity(m) && !revealed.has(m.seq)) continue;
      // Con un tema elegido se ven sus mensajes y las tarjetas de sus tareas.
      if (activeFilter && m.topicId !== activeFilter && !(m.kind === 'system' && issueTopicOf(m) === activeFilter)) continue;
      // «General»: solo lo que no tiene tema (ni tareas de un tema). «Todo» lo muestra todo (docs/TEMAS.md).
      if (generalOnly && !revealed.has(m.seq) && ((m.topicId && activeTopicIds.has(m.topicId)) || (m.kind === 'system' && activeTopicIds.has(issueTopicOf(m) ?? '')))) continue;
      const day = new Date(m.createdAt).toDateString();
      if (day !== lastDay) { out.push({ kind: 'day', key: dayKey(day, m), label: dayLabel(m.createdAt) }); lastDay = day; prev = null; }
      // Bajo la línea «N mensajes nuevos» el primer mensaje vuelve a llevar autor y hora.
      out.push({ kind: 'msg', key: m.clientMessageId ?? m.id, m, cont: follows(prev, m) && !(newLine != null && m.seq >= newLine && prev!.seq < newLine) });
      prev = m;
    }
    // Lo que se está enviando es ya una fila normal (misma clave antes y después): al confirmarse no cambia de forma.
    const sentIds = new Set((local?.messages ?? []).map((m) => m.clientMessageId));
    for (const p of pending) {
      if (sentIds.has(p.clientMessageId)) continue;
      const m = pendingMessage(p, d.me.id);
      const day = new Date(m.createdAt).toDateString();
      if (day !== lastDay) { out.push({ kind: 'day', key: dayKey(day, m), label: dayLabel(m.createdAt) }); lastDay = day; prev = null; }
      out.push({ kind: 'msg', key: p.clientMessageId, m, cont: follows(prev, m), pending: p });
      prev = m;
    }
    if (newLine != null) {
      let at = out.findIndex((r) => r.kind === 'msg' && r.m.seq >= newLine);
      if (at > 0 && out[at - 1]!.kind === 'day') at -= 1;
      if (at >= 0) out.splice(at, 0, { kind: 'new', key: 'new-line' });
    }
    return groupLinkRuns(out, expandedGroups, highlight, baseRead);
  }, [messageFeed, local?.messages, pending, expandedGroups, highlight, newLine, activeFilter, activeFilter || generalOnly ? allIssues : null, generalOnly, activeTopicIds, revealed]);
  const topicCounts = useMemo(() => {
    const n: Record<string, number> = {};
    for (const m of local?.messages ?? []) if (m.topicId && !m.deletedAt) n[m.topicId] = (n[m.topicId] ?? 0) + 1;
    return n;
  }, [local?.messages]);
  // Sin leer por tema (y sin tema, clave ''), con lo leído en vivo: el número junto a cada banderita.
  const readNow = Math.max(conv?.lastReadSeq ?? 0, conv?.historyFromSeq ?? 0);
  const pendingMentions = useMemo(() => (local?.messages ?? [])
    .filter((m) => m.seq > readNow && !visibleRead.has(m.seq) && !m.deletedAt && mentionsMe(d, m)).map((m) => m.seq),
    [local?.messages, readNow, d.me.id, visibleRead, seenTick]);
  // Los marcadores sin fila no impiden avanzar. No parsear eventos de todo el chat en cada scroll.
  const transparent = useMemo(() => (local?.messages ?? []).filter((m) =>
    m.kind === 'system' && (isReadTransparentMessage(m) || (messageFeed === 'messages' && isTaskActivity(m) && !revealed.has(m.seq)))
  ).map((m) => m.seq), [local?.messages, messageFeed, revealed]);
  const topicUnread = useMemo(() => {
    // Lo ya visto y lo que no se muestra (los avisos de tareas) no son «mensajes nuevos».
    const msgs = local?.messages ?? [], hidden = new Set(transparent);
    return topicUnreadCounts(visibleRead.size || hidden.size ? msgs.filter((m) => !visibleRead.has(m.seq) && !hidden.has(m.seq)) : msgs, readNow, d?.me.id, activeTopicIds);
  }, [local?.messages, readNow, d.me.id, activeTopicIds, visibleRead, seenTick, transparent]);
  // CH028: lo pendiente en lo que veo (la píldora «↑ N nuevos» ya no cuenta los otros temas) y el siguiente tema con pendientes.
  const topicView = !activeTopicIds.size || showAll ? TOPIC_ALL : activeFilter ?? '';
  const pendingHere = pendingInView(topicUnread, topicView);
  const pendingIn = (view: string) => pendingSeqs(local?.messages ?? [], readNow, d.me.id, activeTopicIds, view, visibleRead);
  /** Los temas que dejé con algo sin leer al pedir «el siguiente», y lo más nuevo que tenían: no se vuelven a proponer por eso. */
  const [left, setLeft] = useState<Readonly<Record<string, number>>>({});
  const nextTopic = useMemo(() => {
    if (embedded || !activeTopicIds.size) return null;
    const rest = withoutLeft(topicUnread, left, (view) => pendingIn(view).at(-1));
    return nextTopicWithPending(orderTopicsForDock(topics, rest), rest, topicView);
  }, [embedded, activeTopicIds, topics, topicUnread, topicView, left]);
  // Tocar este chat en la lista, o «Siguiente» (NextUnread.tsx, ⌥⇧↓), lleva al tema donde está lo que falta.
  const goUnread = useRef<(past: boolean) => boolean>(() => false);
  useEffect(() => (embedded ? undefined : onUnread(id, (past) => goUnread.current(past))), [id, !!embedded]);

  // Un solo cálculo por cuadro, siempre sobre el DOM que React terminó de pintar.
  const navRef = useRef(updateNav);
  useLayoutEffect(() => { navRef.current = updateNav; });
  const navFrame = useRef<number | null>(null);
  const blockedByDialog = useRef<MutationObserver | null>(null);
  const scheduleNav = () => {
    if (navFrame.current != null) return;
    navFrame.current = requestAnimationFrame(() => { navFrame.current = null; navRef.current(); });
  };
  useLayoutEffect(() => () => {
    blockedByDialog.current?.disconnect();
    blockedByDialog.current = null;
    if (navFrame.current != null) cancelAnimationFrame(navFrame.current);
    navFrame.current = null;
  }, [id]);

  // El encabezado y la caja flotan sobre los mensajes (glass.css): lo que ocupan se reserva arriba y abajo de la lista.
  // Van fuera de la columna para que escribir o abrir una franja no vuelva a acomodar todo el historial.
  const topBar = useRef<HTMLDivElement>(null), bottomBar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const top = topBar.current, bottom = bottomBar.current, main = top?.parentElement;
    if (!top || !bottom || !main) return;
    const fit = () => { main.style.setProperty('--top-h', `${top.offsetTop + top.offsetHeight}px`); main.style.setProperty('--bottom-h', `${bottom.offsetHeight}px`); };
    fit();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(fit);
    ro.observe(top); ro.observe(bottom);
    return () => ro.disconnect();
  }, [id, !!conv]);
  // Mantiene la vista abajo al llegar mensajes, y la posición al cargar historial antiguo.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const first = local?.messages[0]?.seq ?? null;
    // Solo al cargar historial antiguo (el primer seq bajó) se conserva la posición; la primera carga no mueve la vista.
    const olderLoaded = prevFirst.current != null && first != null && first < prevFirst.current;
    if (atBottom.current) el.scrollTop = el.scrollHeight;
    else if (olderLoaded && prevHeight.current && el.scrollHeight > prevHeight.current && el.scrollTop < 40) el.scrollTop += el.scrollHeight - prevHeight.current;
    prevHeight.current = el.scrollHeight;
    prevFirst.current = first;
  }, [rows.length]);
  // Pegado abajo: si el alto cambia sin que cambie el número de filas (el mensaje enviado se confirma, carga una
  // imagen o una vista previa, la caja de escribir crece o encoge), el último mensaje quedaba tapado o la vista «se
  // devolvía». Mientras esté abajo se vuelve a bajar; solo un gesto de la persona (rueda, toque, arrastre, teclas) lo suelta.
  const userScrollAt = useRef(0);
  useEffect(() => {
    const el = scroller.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const mark = () => { userScrollAt.current = Date.now(); };
    const key = (e: globalThis.KeyboardEvent) => {
      if (['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown', ' '].includes(e.key) && !(e.target as HTMLElement | null)?.closest?.('textarea, input, [contenteditable]')) mark();
    };
    const pin = () => {
      if (atBottom.current && !placing.current && el.scrollHeight - el.scrollTop - el.clientHeight > 1) el.scrollTop = el.scrollHeight;
      scheduleNav();
    };
    const ro = new ResizeObserver(pin);
    ro.observe(el);
    for (const row of el.children) ro.observe(row);
    const mo = new MutationObserver((changes) => {
      for (const change of changes) {
        for (const row of change.removedNodes) if (row instanceof Element) ro.unobserve(row);
        for (const row of change.addedNodes) if (row instanceof Element) ro.observe(row);
      }
      pin();
    });
    mo.observe(el, { childList: true });
    el.addEventListener('wheel', mark, { passive: true });
    el.addEventListener('touchmove', mark, { passive: true });
    el.addEventListener('pointerdown', mark);
    addEventListener('keydown', key);
    return () => {
      ro.disconnect(); mo.disconnect();
      el.removeEventListener('wheel', mark); el.removeEventListener('touchmove', mark); el.removeEventListener('pointerdown', mark);
      removeEventListener('keydown', key);
    };
  }, [id, !!conv, !!local?.loaded]);
  // Salto pendiente a un mensaje: se centra en cuanto está pintado (tras cambiar de tema el mensaje aparece en otro render).
  useLayoutEffect(() => {
    const seq = scrollToSeq.current;
    if (seq == null) return;
    const el = scroller.current?.querySelector<HTMLElement>(`#msg-${CSS.escape(id)}-${seq}`);
    // Si se venía de otro canal, la lista todavía está escondida: se espera al siguiente cuadro.
    if (!el || !el.getClientRects().length) return;
    const align = scrollAlign.current, line = align === 'start' ? document.getElementById(`new-${id}`) : null, above = [el.previousElementSibling, el.previousElementSibling?.previousElementSibling];
    scrollToSeq.current = null; scrollAlign.current = 'center';
    scrollWithin(scroller.current, line && above.includes(line) ? line : el, 'vertical', align);
  });

  /**
   * Un tema (o «General») puede no tener nada en lo último que se trajo del chat, y sin nada que correr no se piden mensajes
   * más viejos: salía en blanco, o decía que no había mensajes. Se busca un poco más atrás; de ahí en adelante, si se pide.
   */
  const lookedBack = useRef<Record<string, number>>({});
  const [lookBack, setLookBack] = useState(0);
  useEffect(() => {
    const el = scroller.current;
    if (!el || !local?.loaded || local.loading || !local.hasMore || !topicsReady || placing.current || !el.getClientRects().length || el.scrollHeight > el.clientHeight + 1) return;
    if ((lookedBack.current[topicView] ?? 0) >= LOOK_BACK) return;
    lookedBack.current[topicView] = (lookedBack.current[topicView] ?? 0) + 1;
    void client.loadOlder(id, 100);
  }, [rows, topicView, local?.loaded, local?.loading, local?.hasMore, topicsReady, other, lookBack]);

  // El cuerpo puede llegar después del contador. Cambiar de tema o mostrar un panel también
  // cambia lo visible sin que necesariamente ocurra un evento de scroll.
  useEffect(() => {
    if (local?.loaded && !placing.current) scheduleNav();
  }, [id, rows, readNow, conv?.lastMessageSeq, conv?.unread, local?.loaded, topicsReady, sideId, ggOpen, search]);
  useEffect(() => {
    const back = () => { if (document.visibilityState === 'visible') scheduleNav(); };
    document.addEventListener('visibilitychange', back);
    window.addEventListener('focus', back);
    window.addEventListener('pageshow', back);
    window.visualViewport?.addEventListener('resize', back);
    window.visualViewport?.addEventListener('scroll', back);
    return () => {
      document.removeEventListener('visibilitychange', back);
      window.removeEventListener('focus', back);
      window.removeEventListener('pageshow', back);
      window.visualViewport?.removeEventListener('resize', back);
      window.visualViewport?.removeEventListener('scroll', back);
    };
  }, [id]);

  // Locate every pending page; a failed page never turns into a successful jump to the end.
  useEffect(() => {
    // También se esperan los temas: el chat abre en el tema del primer no leído.
    if (!placing.current || !entry || !local?.loaded || local.loading || loadingUnread.current || placementFailed || !topicsReady) return;
    const r = firstUnread(local.messages, entry.readFrom, entry.unread, local.hasMore);
    if (r === 'older') {
      loadingUnread.current = true;
      void client.loadOlder(id).then((loaded) => { loadingUnread.current = false; if (!loaded) setPlacementFailed(true); else setPlacementStep((n) => n + 1); });
      return;
    }
    if (!r && entry.unread > 0) { setPlacementFailed(true); return; }
    placing.current = false;
    if (r) {
      // El chat abre en el tema del primer no leído (sin tema: «General») (topic-order.ts › filterForEntry).
      const first = filterForEntry(local.messages, entry.readFrom, d?.me.id, activeTopicIds);
      if (first) setTopicFilter(first);
      const hidden = new Set(transparent), fresh = local.messages.filter((m) => m.seq >= r.seq && !hidden.has(m.seq)).length;
      if (fresh) { setNewCount(fresh); justPlaced.current = true; setNewLine(r.seq); return; }
    }
    atBottom.current = true;
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
    scheduleNav();
  }, [local?.loaded, local?.loading, local?.messages, placementFailed, placementStep, topicsReady]);
  async function retryUnreadHistory() {
    if (loadingUnread.current || local?.loading) return;
    placing.current = true;
    atBottom.current = false;
    loadingUnread.current = true;
    setPlacementFailed(false);
    // Refresh even when the previous page claimed hasMore=false. Otherwise a terminal
    // history gap would show the same error forever without making another request.
    try { await client.openConversation(id, true); }
    catch { setPlacementFailed(true); }
    finally { loadingUnread.current = false; setPlacementStep((n) => n + 1); }
  }
  useLayoutEffect(() => {
    if (!justPlaced.current || newLine == null) return;
    justPlaced.current = false;
    scrollWithin(scroller.current, document.getElementById(`new-${id}`), 'vertical', 'start');
    scheduleNav();
  }, [newLine]);

  /** Recalcula la posición (tras cada scroll): abajo o lejos, línea de nuevos arriba, menciones ya vistas y marcar leído. */
  function updateNav(explicitEnd = false) {
    const el = scroller.current;
    if (!el || !el.getClientRects().length || el.closest('[hidden]')) return;
    if (new URLSearchParams(location.search).has('provider')) return;
    let dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    // Un scroll que no hizo la persona (anclaje del navegador, contenido que creció) no suelta el «pegado abajo».
    if (dist >= 60 && atBottom.current && !placing.current && Date.now() - userScrollAt.current > 800) { el.scrollTop = el.scrollHeight; dist = 0; }
    const bottom = dist < 60;
    if (!placing.current) {
      if (bottom) awaySeq.current = null;
      else if (atBottom.current || awaySeq.current == null) awaySeq.current = client.getState().data?.conversations.find((x) => x.id === id)?.lastMessageSeq ?? 0;
      atBottom.current = bottom;
    }
    const box = el.getBoundingClientRect();
    // Lo que pasa por debajo del encabezado o de la caja no cuenta como visto.
    const boxTop = Math.max(box.top, topBar.current?.getBoundingClientRect().bottom ?? box.top);
    const boxBottom = Math.min(box.bottom, bottomBar.current?.getBoundingClientRect().top ?? box.bottom);
    // Con el primer mensaje nuevo entero a la vista no hay nada más arriba que avisar, aunque el encabezado tape la línea.
    const line = document.getElementById(`new-${id}`), firstNew = line?.nextElementSibling ?? line;
    const lineAbove = !!firstNew && firstNew.getBoundingClientRect().top < boxTop - 2;
    const far = dist > el.clientHeight;
    setNav((n) => (n.far === far && n.bottom === bottom && n.lineAbove === lineAbove ? n : { far, bottom, lineAbove }));
    if (placing.current || justPlaced.current || !local?.loaded || !topicsReady || scrollToSeq.current != null ||
        document.visibilityState !== 'visible' || !document.hasFocus() || client.isUnreadHeld(id)) return;
    if (!embedded && (sideId || ggOpen) && matchMedia('(max-width: 860px)').matches) return;
    const viewport = window.visualViewport;
    const top = Math.max(boxTop, viewport?.offsetTop ?? 0);
    const bottomEdge = Math.min(boxBottom, (viewport?.offsetTop ?? 0) + (viewport?.height ?? window.innerHeight));
    if (top >= bottomEdge || box.width <= 0 || box.right <= 0 || box.left >= window.innerWidth) return;
    const meta = client.getState().data?.conversations.find((x) => x.id === id);
    if (!meta) return;
    const from = Math.max(meta.lastReadSeq, meta.historyFromSeq);
    if (from >= meta.lastMessageSeq) return;
    // El comunicado a pantalla completa y los diálogos no cambian el foco de la ventana.
    // Observar su cierre solo si realmente están tapando mensajes pendientes.
    if (blockedByDialog.current) return;
    const dialog = document.getElementsByClassName('xmas-intro')[0] ?? document.getElementsByClassName('ann-html')[0]
      ?? document.getElementsByClassName('modal')[0];
    if (dialog && !dialog.contains(el)) {
      const observer = new MutationObserver(() => {
        if (dialog.isConnected) return;
        observer.disconnect();
        blockedByDialog.current = null;
        scheduleNav();
      });
      blockedByDialog.current = observer;
      observer.observe(document.body, { childList: true, subtree: true });
      return;
    }
    const seen = client.seenAhead(id);
    const before = seen.size;
    // Solo el botón «Ir al final»/Fin en la vista completa acepta el historial cargado.
    // El anclaje al fondo, un salto a una mención o estar a 60 px del final no equivalen a verlo.
    const visible = explicitEnd && bottom && !activeFilter && !generalOnly
      ? local.messages.map((m) => m.seq)
      : visibleMessageSeqs(el.children, id, top, bottomEdge).concat(transparent);
    const through = readThroughVisible(from, seen, visible);
    if (through > from) client.markRead(id, through);
    else if (seen.size !== before) client.refreshSeenAhead(id);
    if (seen.size !== before) setSeenTick((n) => n + 1);
  }
  const scrollToBottom = () => {
    const el = scroller.current;
    if (!el) return;
    placing.current = false;
    atBottom.current = true;
    awaySeq.current = null;
    el.scrollTo({ top: el.scrollHeight, behavior: 'instant' });
    navRef.current(true);
    setNav((n) => ({ ...n, far: false, bottom: true }));
  };
  // Web: Fin o ⌥↓ / Alt+↓ con el foco fuera del compositor baja al final.
  useEffect(() => {
    if (embedded || (pane && !pane.active)) return;
    const k = (e: globalThis.KeyboardEvent) => {
      if (!(e.key === 'End' || (e.altKey && !e.shiftKey && e.key === 'ArrowDown'))) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return;
      if (document.querySelector('.modal, .ctx-menu')) return;
      e.preventDefault(); scrollToBottom();
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [embedded, id, pane?.active]);

  // El 🔕 y «Silenciado hasta…» se quitan solos cuando vence el silencio.
  useExpiry(conv?.mutedUntil);

  const openHere = useMemo(() => (Object.values(allIssues) as IssueDTO[]).filter((i) => i.conversationId === id && !isClosed(i)), [allIssues, id]);
  const issueByOrigin = useMemo(() => {
    const m = new Map<string, IssueDTO>();
    for (const i of openHere) if (i.originMessageId && !m.has(i.originMessageId)) m.set(i.originMessageId, i);
    return m;
  }, [openHere]);
  // CH102: renombrar el grupo desde Detalles (antes del retorno temprano: orden fijo de hooks).
  const title = conv ? conversationTitle(d, conv) : '';
  const copyTitle = conv?.deriveKind === 'side' ? t('side.title') : title;
  useEffect(() => {
    // El destino de «copy» puede ser document.body aunque el texto esté dentro del chat.
    const onCopy = (event: ClipboardEvent) => {
      if (event.defaultPrevented || !event.clipboardData || !scroller.current) return;
      if (event.target instanceof Element && event.target.closest('input, textarea, [contenteditable]')) return;
      const text = conversationSelection(scroller.current, byId, d, copyTitle);
      if (!text) return;
      event.clipboardData.setData('text/plain', text);
      event.preventDefault();
    };
    document.addEventListener('copy', onCopy);
    return () => document.removeEventListener('copy', onCopy);
  }, [byId, d, copyTitle]);
  // ---------- Lo que reciben los mensajes: quieto mientras no cambie de verdad (steady.ts, Messages.tsx) ----------
  const directory = useDirectory(d);
  const card = useMemo(() => groupCards(directory).get(id), [directory, id]);
  const kids = useKidsByMessage(d.conversations, id);
  const pinned = useMemo(() => new Set(pinIds ?? []), [pinIds]);
  const saved = useClient((s) => s.saved?.messages);
  const ggDm = !!conv && isGgChat(conv);
  // Asuntos, reuniones e hilos en todas (también directos y chats grupales). Fuera de un espacio el hilo es con
  // las mismas personas, y un hilo no se deriva otra vez.
  const canWork = !!conv?.canPost;
  const canDerive = canWork && (!!conv.workspaceId ? conv.kind !== 'direct' : !conv.parentId);
  const myWsRole = d.workspaces.find((w) => w.id === conv?.workspaceId)?.myRole;
  const canThread = canDerive && myWsRole !== 'guest';
  // Los terceros invitados participan en los asuntos pero no los abren (el API responde 403).
  const canOpenIssues = canWork && myWsRole !== 'guest';
  const reactionActions = orgById(d, d.me.primaryOrgId)?.reactionActions !== false;
  // Mis alias aquí (cada día es otro): para reconocer lo que escribí en anónimo, también si el grupo ya no lo permite. Solo viven en memoria.
  const aliases = useClient((s) => s.anonMe[id]?.mine), anonHere = !!conv?.anonAllowed || !!local?.messages.some((m) => m.anon);
  useEffect(() => { if (canWork && anonHere && !aliases) void client.loadAnonMe(id).catch(() => {}); }, [id, canWork, anonHere, aliases]);
  const editingNow = useRef(editing); editingNow.current = editing;
  /** Cierra el editor de ese mensaje, no el de otro que haya abierto mientras se guardaba. Con teclado se vuelve a la caja del chat; con el dedo no, que lo haría subir otra vez. */
  const closeEdit = (of = editingNow.current) => {
    if (editingNow.current !== of) return;
    const at = document.activeElement, here = !at || at === document.body || !!(hostRef.current ?? document).querySelector('.msg-edit')?.contains(at);
    setEditing(null);
    if (here && matchMedia('(pointer: fine)').matches) input.current?.focus();
  };
  const isMine = (m: MessageDTO) => m.authorId === d.me.id || (!!m.anon && !!aliases?.includes(m.anon.key));
  /** Borrar lo mío, lo haya escrito con mi nombre o en anónimo. */
  const drop = (m: MessageDTO) => (m.anon ? client.removeAnon(m.id) : client.deleteMessage(m.id));
  const direct = conv?.kind === 'direct', linkPreviews = conv?.linkPreviews ?? 'large', canSave = !!saved, canManage = !!conv?.canManage;
  // Un objeto nuevo volvería a pintar todos los mensajes: solo cuando cambian las personas o el grupo.
  const tags = useMemo(() => tagsShown(d, conv), [d.people, conv?.kind, conv?.memberIds, conv?.memberTags]);
  const setup = useMemo<MessageSetup>(() => ({ conversationId: id, direct, embedded: !!embedded, canPost: canWork, canThread, canOpenIssues, canSelect: !embedded && !ggDm, canSave, canManage, linkPreviews, reactionActions, tags, aliases }),
    [id, direct, !!embedded, canWork, canThread, canOpenIssues, ggDm, canSave, canManage, linkPreviews, reactionActions, tags, aliases]);
  // Con un tema o «General» elegido, el número del chat entero no corresponde a lo que se ve (CH028): solo «Nuevos».
  const newLabel = topicView !== TOPIC_ALL ? t('chat.newHere') : newCount === 1 ? t('chat.newMessagesOne') : t('chat.newMessages', { n: newCount });
  const api = useSteadyApi<MessageApi>({
    menu: (m) => messageMenu(m),
    jump: (seq) => jumpTo(seq),
    select: (m) => toggleSel(m),
    react: (m, emoji) => react(m, emoji),
    pickReaction: (m, x, y) => pickReaction(m, x, y),
    person: (who) => { const p = faceById(d, who); if (p) openPersonProfile(p, id); },
    reply: (m) => reply(m),
    thread: (m) => setDeriving(m),
    copy: (m) => void copyWithToast(fullMessageText(m)),
    openChat: (chat) => setSideId(chat),
    openIssue: (issue) => setOpenIssue(issue),
    newIssue: (m, title) => setNewIssue({ origin: m, title }),
    tag: (el, m) => openTopicMenu(el, m, topics),
    cancelEdit: () => closeEdit(),
    saveEdit: (m, text, sure) => saveEdit(m, text, sure),
    expandLinks: (key) => setExpandedGroups((g) => new Set(g).add(key)),
    cards: (m, emailId) => cardActionsFor(m, emailId),
    save: (m) => toggleSaved(m.id),
    vote: (m, optionIds) => { const go = () => void client.votePoll(m, optionIds).catch((e) => toast(errorText(e))); if (m.poll?.secret || m.poll?.mine?.length) go(); else asMyself(id, 'vote', go); },
    closePoll: (m) => void client.closePoll(m).catch((e) => toast(errorText(e))),
  });
  if (!conv) return <div className="page"><div className="empty">{t('chat.notFound')}</div></div>;

  const onScroll = () => {
    const el = scroller.current!;
    scheduleNav();
    if (el.scrollTop < 120 && local?.hasMore && !local.loading && !placing.current) void client.loadOlder(id);
  };
  const newWhileAway = awaySeq.current != null && !nav.bottom
    ? unreadWhileAway(awaySeq.current, readNow, conv.lastMessageSeq, conv.unread, transparent.length ? new Set([...visibleRead, ...transparent]) : visibleRead) : 0;
  const showJump = nav.far || newWhileAway > 0;
  // Mientras quede algo de lo que había al abrir, esté arriba o abajo: antes solo salía con la línea por encima.
  const showUnreadBar = !!entry && newLine != null && pendingHere > 0;
  const jumpToMention = () => {
    const seq = pendingMentions[0];
    if (seq == null) return;
    jumpTo(seq);
  };
  /** Abre un tema donde sirve: en lo primero que tiene sin leer, con la línea «Nuevos» encima; si no le falta nada, en lo último. */
  const openTopic = (filter: string | null) => {
    const first = pendingIn(activeTopicIds.size ? filter ?? '' : TOPIC_ALL)[0];
    lastJump.current++;
    setHighlight(null);
    setTopicFilter(filter);
    if (first == null) {
      atBottom.current = true;
      requestAnimationFrame(() => { const el = scroller.current; if (el && atBottom.current) el.scrollTop = el.scrollHeight; });
      return;
    }
    atBottom.current = false; userScrollAt.current = Date.now();
    setNewLine(pendingIn(TOPIC_ALL)[0]!);
    scrollToSeq.current = first; scrollAlign.current = 'start';
    setJumpTick((n) => n + 1);
  };
  /** Al siguiente tema de este chat con algo sin leer. Dice si lo había. */
  const goNextTopic = () => {
    if (!nextTopic) return false;
    const rest = pendingIn(topicView).at(-1);
    if (rest != null) setLeft((x) => ({ ...x, [topicView]: rest }));
    openTopic(nextTopic.id || null);
    return true;
  };
  goUnread.current = (past) => {
    // Todavía se está ubicando en lo primero sin leer: ya va para allá.
    if (placing.current) return true;
    if (past || !pendingHere) return goNextTopic();
    openTopic(topicFilter);
    return true;
  };
  /** Barra de sin leer. ±1: uno por uno. 0 (tocar el número): al pendiente más nuevo; si ya estás ahí, al anterior. */
  const stepUnread = (dir: 1 | -1 | 0) => {
    const el = scroller.current;
    if (!el || !entry) return;
    input.current?.blur();
    // Se recorre lo de este tema; cuando ↓ ya no tiene más aquí, sigue con el próximo tema que tenga algo.
    const unread = new Set((local?.messages ?? []).filter((m) => countsAsUnread(m, entry.readFrom, d.me.id)).map((m) => m.seq));
    const prefix = `msg-${id}-`;
    const nodes = new Map<number, HTMLElement>();
    for (const row of el.children) {
      const seq = row.id.startsWith(prefix) ? Number(row.id.slice(prefix.length)) : 0;
      if (unread.has(seq)) nodes.set(seq, row as HTMLElement);
    }
    const line = el.getBoundingClientRect().top + (parseFloat(getComputedStyle(el).scrollPaddingTop) || 0);
    let seq: number | null = null;
    if (dir === 0) {
      const newest = [...nodes].filter(([n]) => n > readNow && !visibleRead.has(n)).at(-1);
      const there = !newest || el.scrollHeight - el.scrollTop - el.clientHeight < 2 || Math.abs(newest[1].getBoundingClientRect().top - line) <= 40;
      // Sin `scrollToBottom`: ese da por leído todo lo cargado, y lo de en medio todavía no se ha visto.
      if (newest && !there) seq = newest[0];
      else dir = -1;
    }
    const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 2;
    if (!nodes.size) { if (!goNextTopic()) toast(t('chat.unreadNoneHere')); return; }
    if (seq == null && dir !== 0) seq = unreadStep([...nodes].map(([n, node]) => ({ seq: n, top: node.getBoundingClientRect().top })), line, dir, atEnd);
    if (dir === 1 && (atEnd || seq == null) && goNextTopic()) return;
    placing.current = false;
    atBottom.current = false;
    userScrollAt.current = Date.now();
    // ↓ sin otro pendiente por debajo: al final.
    if (seq == null) { scrollToBottom(); return; }
    scrollWithin(el, nodes.get(seq)!, 'vertical', 'start');
    setHighlight(seq);
    const request = ++lastJump.current;
    setTimeout(() => { if (lastJump.current === request) setHighlight(null); }, 1600);
    scheduleNav();
  };
  /** Todo el chat queda leído sin recorrerlo; se puede deshacer, como en la lista. */
  const readEverything = () => {
    const from = readNow;
    client.releaseUnreadHold(id);
    client.markRead(id, conv.lastMessageSeq);
    setSeenTick((n) => n + 1);
    scrollToBottom();
    toast(t('toast.markedRead'), { label: t('common.undo'), run: () => void client.markUnread(id, from + 1).catch((e) => toast(errorText(e))) }, 6500);
  };

  const saveEdit = async (orig: MessageDTO, text: string, sure = false): Promise<AnonNote | null> => {
    const body = text.trim(), close = () => { closeEdit(orig.id); return null; };
    if (!body || body === orig.body) return close();
    // En anónimo se revisa lo mismo que al enviar (Composer): un teléfono o un correo no salen, y si escribí mi nombre se avisa antes.
    const leak = orig.anon ? leakIn(body, d.me.name) : null;
    if (leak === 'contact') return { text: t('anon.leakContact') };
    if (leak && !sure) return { text: t(leak === 'link' ? 'anon.leakLink' : 'anon.leakName'), sure: true };
    // Conserva las menciones que siguen en el texto editado.
    const kept: MentionToken[] = (orig.mentions ?? []).map((m) => ({ userId: m.userId, label: orig.body.slice(m.start + 1, m.start + m.length) }));
    // Y los #grupos que siguen en el texto.
    const keptRefs: RefToken[] = (orig.refs ?? []).map((r) => ({ conversationId: r.conversationId, label: orig.body.slice(r.start + 1, r.start + r.length) }));
    try { await (orig.anon ? client.editAnon(orig.id, body) : client.editMessage(orig.id, body, mentionsFor(body, kept), refsFor(body, keptRefs))); } catch (e) { return { text: errorText(e) }; }
    return close();
  };

  // gg: su chat (responde a todo) o cualquier chat (responde a @gg).
  const ggHere = ggDm || conv.kind !== 'direct';
  const ws = d.workspaces.find((w) => w.id === conv.workspaceId);
  const typers = (typing ?? []).filter((x) => x.until > Date.now()).map((x) => personById(d, x.userId)?.name.split(' ')[0]).filter(Boolean);
  const orgsHere = [...new Set(conv.memberIds.map((m) => personById(d, m)?.orgId).filter(Boolean))].map((o) => orgById(d, o as string));
  const muted = !!conv.mutedUntil && Date.parse(conv.mutedUntil) > Date.now();
  const muteLine = mutedText(conv);
  const infoHost: InfoHost = { search: () => setSearching(true), pins: () => setShowPins(true), links: () => setShowLinks(true), pinned: pinned.size, since };
  const openInfo = () => {
    if (!panelFits) { openChatInfo(id, infoHost); return; }
    // Con un hilo o gg al lado, tocar el nombre trae la info a ese lugar.
    if (sideConv || ggShown) { setSideId(null); if (ggShown) closeGg(); setPanel(true); } else setPanel(!panelPref);
  };
  const openMuteMenu = (el: HTMLElement) => { const r = el.getBoundingClientRect(); openMenuAt(r.left, r.bottom + 4, muted ? [muteMenu(conv)] : [{ label: t('mute.how'), disabled: true }, ...muteOptions(conv)]); };
  const sideConv = sideId ? d.conversations.find((c) => c.id === sideId) : null;
  const sideAnchor = sideConv?.parentMessageId ? byId.get(sideConv.parentMessageId) ?? null : null;
  const isSide = conv.deriveKind === 'side';
  const lastText = [...(local?.messages ?? [])].reverse().find((m) => m.kind === 'text' && !m.deletedAt) ?? null;
  // Sin acceso al origen, la tarjeta del ancla usa el extracto del mensaje side.started.
  const anchorExcerpt = (() => {
    const first = (local?.messages ?? []).find((m) => m.kind === 'system');
    try { const p = first ? JSON.parse(first.body) : null; return p?.k === 'side.started' ? `${p.authorName}: ${p.excerpt}` : null; } catch { return null; }
  })();

  const reply = (m: MessageDTO) => {
    // Con una respuesta pendiente, lo que escriba es esa respuesta: citar otra cosa la mandaría al lugar equivocado.
    const owed = owedIn(conv), first = owed.find((a) => a.kind === 'answer');
    if (first && !owed.some((a) => a.messageId === m.id)) toast(t('ask.firstAnswer', { name: personById(d, first.authorId)?.name.split(' ')[0] ?? '' }));
    else setReplyTo(m);
    input.current?.focus();
  };
  const swipeReply = conv.canPost && !(pane && pane.count > 1);
  /** Flecha arriba con la caja vacía: corregir lo último que escribí. */
  const editLast = () => {
    // Con el nombre con que estoy escribiendo: corregir lo otro sin querer mostraría que son la misma persona.
    const mine = [...(local?.messages ?? [])].reverse().find((m) => isMine(m) && !!m.anon === writesAnon(id) && m.kind === 'text' && !m.deletedAt && !m.viewOnce);
    if (mine) setEditing(mine.id);
  };
  const react = (m: MessageDTO, emoji: string) => {
    const mine = (m.reactions ?? []).some((r) => r.emoji === emoji && r.userIds.includes(d.me.id));
    void toggleReaction(m, emoji, !mine, { actions: reactionActions });
  };
  const pickReaction = (m: MessageDTO, x: number, y: number) => openEmojiPicker(x, y, (emoji) => react(m, emoji), { quick: true, actions: reactionActions });
  /** Tarjetas de correo o WhatsApp: responder aquí, en privado y reenviar, como un mensaje normal. */
  const cardActionsFor = (m: MessageDTO, emailId: string | undefined): CardActions => {
    const mine = m.authorId === d.me.id;
    const priv = !mine && conv.kind !== 'direct' && mayContactAuthor((m as MessageDTO & { historicalAuthor?: unknown }).historicalAuthor, m.authorId) ? () => void replyPrivately(m) : undefined;
    const forward = () => { if (emailId) openForwardCard(emailId); };
    const items: MenuItem[] = [
      ...(conv.canPost ? [{ label: t('menu.reply'), icon: '↩', onSelect: () => reply(m) }] : []),
      ...(priv ? [{ label: t('preply.action'), icon: '✉', hint: t('menu.hintDm', { name: personById(d, m.authorId)?.name.split(' ')[0] ?? '' }), onSelect: priv }] : []),
      ...(emailId ? [{ label: t('card.forward'), icon: '↪', onSelect: forward }] : []),
      { divider: true },
      { label: t('menu.copyLink'), icon: '⛓', onSelect: () => copyLink(messageLink(m)) },
      // Lo que trajiste arrastrando (correo o WhatsApp) se puede quitar para todos, por si te equivocaste de chat.
      ...(mine ? [{ divider: true }, { label: t('card.deleteAll'), icon: '🗑', danger: true, onSelect: () => onYes(t('card.deleteConfirm'), t('card.deleteAll'), () => client.deleteMessage(m.id).catch((e) => toast(errorText(e)))) }] : []),
    ];
    return { reply: conv.canPost ? () => reply(m) : () => {}, replyPrivately: priv, forward, menu: menuProps(() => items) as Record<string, unknown> };
  };
  /** Las reacciones de siempre en una fila, arriba del menú: un toque y ya. */
  const reactionStrip = (m: MessageDTO): MenuItem => ({ strip: [
    ...QUICK_REACTIONS.map((e) => ({
      label: e, on: (m.reactions ?? []).some((r) => r.emoji === e && r.userIds.includes(d.me.id)),
      hint: reactionActions && e === '👀' ? t('react.lookHint') : reactionActions && e === '✅' ? t('react.doneHint') : undefined,
      onSelect: () => react(m, e),
    })),
    { label: '＋', hint: t('react.more'), onSelect: () => { const el = document.querySelector(`[data-mid="${m.id}"]`)?.getBoundingClientRect(); pickReaction(m, (el?.left ?? 80) + 48, (el?.bottom ?? 200) - 4); } },
  ] });
  /**
   * Lo que se hace con un mensaje todos los días, a la vista; lo ocasional, en «Más». Antes eran hasta 18 opciones
   * seguidas y «Reenviar» salía dos veces. No se quitó ninguna.
   */
  const messageMenu = (m: MessageDTO): MenuItem[] => {
    if (m.deletedAt) return aliasMenu(m);
    const mine = isMine(m);
    const isPinned = pinned.has(m.id);
    const markUnread: MenuItem = { label: t('menu.markUnread'), icon: '●', onSelect: () => client.markUnread(id, m.seq).then(() => toast(t('toast.markedUnread'))).catch((e) => toast(errorText(e))) };
    const remove: MenuItem[] = mine ? [{ divider: true }, { label: t('menu.delete'), icon: '🗑', danger: true, onSelect: () => onYes(t('menu.deleteConfirm'), t('menu.delete'), () => drop(m).catch((e) => toast(errorText(e)))) }] : m.anon && canManage ? aliasMenu(m) : [];
    // Una sola vista: sin copiar, reenviar, fijar, editar ni convertir en tarea (el servidor responde 409).
    if (m.viewOnce) return [
      ...(conv.canPost ? [{ label: t('menu.reply'), icon: '↩', onSelect: () => reply(m) }] : []),
      remindMenu(conv, m), markUnread, ...remove,
    ];
    // Captura el texto antes de que el menú tome el foco y se pierda la selección.
    const marked = scroller.current && conversationSelection(scroller.current, byId, d, copyTitle, m);
    // Clic derecho sobre uno de varios elegidos: primero lo que se hace con todos.
    const many = selected.size > 1 && selected.has(m.id) ? [
      ...(forwardableCount ? [{ label: t('sel.menuForward', { n: forwardableCount }), icon: '↪', onSelect: forwardSelected },
        { label: t('sel.menuCopy', { n: forwardableCount }), icon: '⧉', onSelect: () => void copySelected() }] : []),
      ...(deletableCount ? [{ label: t('sel.menuDelete', { n: deletableCount }), icon: '🗑', danger: true, onSelect: () => void deleteSelected() }] : []),
      { label: t('ggs.clearSel'), icon: '◯', onSelect: () => setSelected(new Set()) },
      { divider: true },
    ] as MenuItem[] : [];
    const text = m.kind === 'text' && !!m.body;
    const toAuthor = !mine && conv.kind !== 'direct' && mayContactAuthor((m as MessageDTO & { historicalAuthor?: unknown }).historicalAuthor, m.authorId);
    const topic = conv.canPost && m.kind === 'text' && !embedded
      ? topicMenu(m, topics) ?? { label: t('topic.tagFirst'), icon: '🏷', onSelect: () => { const el = document.querySelector<HTMLElement>(`[data-mid="${m.id}"]`); if (el) openTopicMenu(el, m, topics); } } : null;
    return [
      ...(conv.canPost ? [reactionStrip(m)] : []),
      ...(marked ? [{ label: t('sel.copyText'), icon: '⧉', onSelect: () => void copyWithToast(marked) }, { divider: true }] : []),
      ...many,
      ...(conv.canPost ? [{ label: t('menu.reply'), icon: '↩', onSelect: () => reply(m) }] : []),
      ...(!embedded && canThread ? [{ label: t('menu.derive'), icon: '💬', hint: t('menu.hintThread'), onSelect: () => setDeriving(m) }] : []),
      // Responder en privado: por DM al autor. Es distinto del sidechat (un hilo privado con quien elijas).
      ...(toAuthor ? [{ label: t('preply.action'), icon: '✉', hint: t('menu.hintDm', { name: personById(d, m.authorId)?.name.split(' ')[0] ?? '' }), onSelect: () => void replyPrivately(m) }] : []),
      ...(mine ? [{ label: t('menu.edit'), icon: '✎', onSelect: () => setEditing(m.id) }] : []),
      { divider: true },
      { label: t('common.copy'), icon: '⧉', onSelect: () => void copyWithToast(fullMessageText(m)) },
      ...(saved ? [{ label: t(m.id in saved ? 'sv.unsave' : 'sv.save'), icon: '🔖', onSelect: () => toggleSaved(m.id) }] : []),
      forwardMenu(d, conv, m, () => openDialog((close) => <ForwardToChatsDialog source={m} onClose={close} />)),
      { divider: true },
      ...(canOpenIssues ? [{ label: t('menu.issue'), icon: '◆', onSelect: () => setNewIssue({ origin: m }) }] : []),
      remindMenu(conv, m),
      ...(!embedded && !ggDm && text ? [{ label: t('ggs.ask').replace(/^✨\s*/, ''), icon: '✨', onSelect: () => askGg(m) }] : []),
      {
        label: t('menu.moreOptions'), icon: '⋯', items: [
          ...(!embedded && !ggDm && text ? [{ label: selected.has(m.id) ? t('ggs.clearSel') : t('ggs.select'), icon: '◯', hint: t('ggs.selectHint'), onSelect: () => toggleSel(m) }] : []),
          markUnread,
          ...(conv.canPost ? [{ label: isPinned ? t('menu.unpin') : t('menu.pin'), icon: '📌', onSelect: () => asMyself(id, 'do', () => void client.setMessagePinned(m, !isPinned).then(() => toast(isPinned ? t('toast.unpinned') : t('toast.pinned'))).catch((e) => toast(errorText(e)))) }] : []),
          ...(topic ? [topic] : []),
          { divider: true },
          ...(!embedded ? [{ label: t('side.ask'), icon: '🔒', hint: t('menu.hintSide'), onSelect: () => setSideFor(m) }] : []),
          ...(canWork ? [{ label: t('menu.meeting'), icon: '📅', onSelect: () => newEvent({ conversationId: id, originMessageId: m.id, defaultTitle: excerpt(m.body, 80) }) }] : []),
          { label: t('menu.copyLink'), icon: '⛓', onSelect: () => copyLink(messageLink(m)) },
          ...(!isSelfChat(d, conv) && text ? [{ label: t('self.saveHere'), icon: '📝', onSelect: () => void saveToSelf(m, authorOf(d, m)?.name ?? null) }] : []),
        ],
      },
      ...remove,
    ];
  };

  // ---------- gg de este chat ----------
  const ggSource = convSource(id);
  const quoteOf = (m: MessageDTO): Quote => ({ id: m.id, author: m.authorId === d.me.id ? t('common.youShort') : authorOf(d, m)?.name ?? '', text: (m.displayBody ?? m.body).slice(0, 1000) });
  const closeGg = () => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); setGgOpen(false); setSelected(new Set()); setGgQuotes([]); setGgRequest(null); setSuggestFor(null); };
  const openGg = () => { setGgOpen(true); setGgUsed(true); };
  const askGg = (m: MessageDTO) => { setGgQuotes((q) => (q.some((x) => x.id === m.id) ? q : [...q, quoteOf(m)])); openGg(); };
  const toggleSel = (m: MessageDTO) => setSelected((x) => { const n = new Set(x); if (n.has(m.id)) n.delete(m.id); else n.add(m.id); return n; });
  // ---------- Varios mensajes elegidos (6-oct-2026): reenviar, copiar y eliminar los míos de una vez ----------
  const selectedMsgs = () => (local?.messages ?? []).filter((m) => selected.has(m.id) && !m.deletedAt).sort((a, b) => a.seq - b.seq);
  const forwardSelected = () => { const list = selectedMsgs().filter((m) => !m.viewOnce); if (list.length) openDialog((close) => <ForwardToChatsDialog sources={list} onClose={() => { close(); setSelected(new Set()); }} />); };
  const copyWithToast = async (text: string, success = t('toast.copied')) => {
    if (text) toast(await copyText(text) ? success : t('sel.copyFailed'));
  };
  const copySelected = () => {
    const list = selectedMsgs().filter((m) => !m.viewOnce);
    return copyWithToast(conversationText(d, copyTitle, list.map(message => ({ message }))), t('sel.copied', { n: list.length }));
  };
  const deleteSelected = async () => {
    const list = selectedMsgs();
    const mine = list.filter(isMine);
    if (!mine.length) return;
    const others = list.length - mine.length;
    if (tellsItIsMe(mine)) { toast(t('am.deleteMixed'), undefined, 9000); return; }
    if (!(await askYes((mine.length === 1 ? t('menu.deleteConfirm') : t('sel.deleteConfirm', { n: mine.length })) + (others ? `\n\n${t('sel.deleteSkip', { n: mine.length, k: others })}` : ''), t('files.delete')))) return;
    let done = 0;
    for (const m of mine) {
      try { await drop(m); done++; }
      catch (e) { toast(t('sel.deleteFailed', { n: done, total: mine.length, error: errorText(e) })); setSelected(new Set()); return; }
    }
    setSelected(new Set());
    toast(t('sel.deleted', { n: done }));
  };
  const deletableCount = (local?.messages ?? []).filter((m) => selected.has(m.id) && !m.deletedAt && isMine(m)).length;
  const forwardableCount = (local?.messages ?? []).filter((m) => selected.has(m.id) && !m.deletedAt && !m.viewOnce).length;
  const ggHost: GgHost = {
    // Elegir no es enviar: el texto cae en la caja como «Borrador de gg».
    useDraft: (x) => composer.current?.useDraft(x),
    task: (p) => showDialogUntilClosed((close) => <NewIssueDialog conversationId={id} originMessageId={p.messageId ?? undefined} defaultTitle={p.title} defaultAssigneeName={p.assigneeName} defaultDue={p.due} onClose={close} />),
    reminder: (p) => showDialogUntilClosed((close) => <ReminderDialog conv={conv} message={p.messageId ? byId.get(p.messageId) : undefined} defaultNote={p.title} defaultDate={p.due} onClose={close} />),
    messagePerson: (name, draft) => {
      const fold = (x: string) => x.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().trim();
      const who = d.people.find((p) => p.id !== d.me.id && p.kind === 'human' && (fold(p.name) === fold(name) || fold(p.name).split(' ')[0] === fold(name).split(' ')[0]));
      if (!who) { toast(t('ggs.personMissing', { name })); return; }
      void client.openDirect(who.id).then((r) => { if (draft) saveDraft(r.id, draft); navigate(`/c/${r.id}`); }).catch((e) => toast(errorText(e)));
    },
  };
  const ggShown = ggOpen && !embedded && !sideConv;

  /** Nadie ha escrito todavía por chaggu, y por otro canal sí. */
  const untouched = channel.on && !other && !activeFilter && !!local?.loaded && !local.hasMore && !(local.messages ?? []).some((m) => m.kind !== 'system' && !m.deletedAt);
  const dock = topics.length > 0 && <TopicDock conv={conv} list={topics} filter={showAll && activeTopicIds.size ? TOPIC_ALL : activeFilter} onFilter={openTopic} counts={topicCounts} unread={topicUnread} />;
  /** Al final de lo que se está leyendo va lo que sigue: otro tema de este chat o, si ya no falta nada aquí, el otro chat. */
  const showsNext = catchingUp && !!local?.loaded && !(pane && pane.count > 1);
  const topicFace = (key: string) => (key ? topicById.get(key) : null) ?? { name: t('topic.general'), icon: '💬', color: 'plain' as const };
  return (
    <div ref={setHost} style={zoom !== 1 && !embedded ? { zoom } : undefined} className={`conv ${panel || sideConv || ggShown ? '' : 'no-panel'} ${sideConv ? 'has-side' : ''} ${ggShown ? 'has-gg' : ''} ${embedded ? 'is-embedded' : ''}`}>
      {sideConv && <SideConnector host={host} anchorId={sideConv.parentMessageId} color={personColor(sideAnchor?.authorId ?? sideConv.memberIds[0])} />}
      <section className={`conv-main ${dropping ? 'is-dropping' : ''}`}
        // Archivos del sistema soltados en cualquier parte del chat: mismo flujo que «+» (drafts.add).
        // Solo con «Files» en dataTransfer.types: los arrastres internos (chats a paneles, temas) no activan la capa.
        onDragOver={(e) => {
          if (!conv.canPost || longSending || !claimFileDrag(e)) return;
          if (!dropping) setDropping(true);
          if (dropTimer.current) clearTimeout(dropTimer.current);
          dropTimer.current = setTimeout(endDrop, 700);
        }}
        onDragLeave={(e) => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node)) endDrop(); }}
        onDrop={(e) => {
          if (!conv.canPost || longSending || !isFileDrag(e.dataTransfer)) return;
          e.preventDefault(); e.stopPropagation(); endDrop();
          const files = [...e.dataTransfer.files], elsewhere = dropsInto(e.currentTarget, channel);
          if (elsewhere) return void (files.length && elsewhere(files));
          if (files.length) { if (writesAnon(id)) toast(t('am.onlyText')); else drafts.add(files); input.current?.focus(); }
        }}>
        {dropping && <div className="drop-hint" aria-hidden><span>⤓ {t('att.drop', { name: isSide ? t('side.title') : title })}</span></div>}
        <div className="conv-top" ref={topBar}>
        <header className="conv-head chat-header-compact" onContextMenu={contextHandler(() => conversationMenu(conv, { onNewMeeting: () => newEvent({ conversationId: id }) }))}>
          {!embedded && <button className="icon-btn only-mobile" aria-label={t('common.back')} onClick={() => (history.length > 1 ? history.back() : navigate('/conversaciones'))}><Icon name="back" size={22} /></button>}
          <div className="grow conv-head-title">
            {conv.kind === 'direct' ? <Avatar person={faceById(d, directOtherId(d, conv))} size={30} /> : card ? <GroupFace c={conv} card={card} size={32} /> : conv.avatarUrl ? <ConvAvatar c={conv} size={30} /> : null}
            <div className="conv-head-text">
            <h2 className="ellipsis"><button type="button" className="head-open" title={t('info.open', { name: title })} aria-haspopup={panelFits ? undefined : 'dialog'} aria-expanded={panelFits ? panel && !ggShown && !sideConv : undefined} onClick={openInfo}>{conv.kind === 'internal' ? '◌ ' : conv.level === 'directivo' ? '◆ ' : ''}{isSide ? `💬 ${t('side.title')}` : title}</button>{muted && <> <button className="head-mute" title={`${muteLine ?? t('side.muted')} · ${t('menu.unmute')}`} aria-label={t('menu.unmute')} onClick={(e) => openMuteMenu(e.currentTarget)}>🔕</button></>}</h2>
            {isSide
              ? <div className="small muted ellipsis side-head-people"><StackedAvatars c={conv} size={18} /> 🔒 {t('side.privateN', { n: conv.memberIds.length })}</div>
              : <div className="small muted ellipsis">{card ? <ChatWith d={directory} c={conv} card={card} /> : conversationSubtitle(d, conv)}{conv.kind !== 'direct' ? ` · ${tn(conv.memberIds.length, 'n.participant', 'n.participants')}` : ''}{!channel.on && <span className="chat-header-context"> · {activeFilter ? topicById.get(activeFilter)?.name : t(generalOnly ? 'topic.general' : 'topic.all')}{messageFeed === 'activity' ? ` · ${locale().startsWith('en') ? 'Task activity' : 'Actividad de tareas'}` : ''}</span>}</div>}
            </div>
          </div>
          <div className="chat-header-primary">
            {!embedded && !ggDm && <GgButton source={ggSource} on={ggShown} onClick={() => (ggShown ? closeGg() : openGg())} />}
            {!isSide && <span className="chat-header-primary-call"><CallButtons conv={conv} /></span>}
            {embedded ? <>
              <button className="icon-btn chat-header-primary-control" aria-label={t('side.openFull')} title={t('side.openFull')} onClick={() => navigate(`/c/${id}`)}><Icon name="expand" size={17} /></button>
              <button className="icon-btn chat-header-primary-control" aria-label={t('side.close')} title={t('side.close')} onClick={embedded.onClose}><Icon name="close" size={17} /></button>
            </> : pane ? <>
              <PaneSizeControl size={pane.size} />
              {pane.onPin && <button className={`icon-btn chat-header-primary-control pane-pin-control ${pane.pinned ? 'is-on' : ''}`} aria-label={t(pane.pinned ? 'grid.unpin' : 'grid.pin')} title={t(pane.pinned ? 'grid.unpin' : 'grid.pin')} aria-pressed={!!pane.pinned} onClick={pane.onPin}><Icon name="pin" size={17} />{pane.pinned && <span className="pane-pin-label">{locale().startsWith('en') ? 'Pinned' : 'Fijado'}</span>}</button>}
              {pane.onCollapse && <button className="icon-btn chat-header-primary-control pane-collapse-control" aria-label={t('split.collapse')} title={t('split.collapse')} onClick={pane.onCollapse}><Icon name="minimize" size={17} /></button>}
              {pane.count > 1 && <button className="icon-btn chat-header-primary-control" aria-label={t('split.only')} title={t('split.only')} onClick={pane.onOnly}><Icon name="expand" size={17} /></button>}
              <button className="icon-btn chat-header-primary-control" aria-label={t('split.close')} title={t('split.close')} onClick={pane.onClose}><Icon name="close" size={17} /></button>
            </> : null}
            <ChatHeaderPopover>
            <div className="chat-header-identity">{orgsHere.map((o) => o && <CompanyButton key={o.id} org={o} data-close-header />)}</div>
            <div className="chat-header-actions">
              {embedded && pinned.size > 0 && <button className="btn ghost small" data-close-header onClick={() => setShowPins(true)}><Icon name="pin" size={17} />{t('pins.title')} · {pinned.size}</button>}
              {embedded && conv.canManage && conv.kind !== 'direct' && <button className="btn ghost small" data-close-header onClick={() => openDialog((close) => <AddMembersDialog conversationId={id} onClose={close} />)}><Icon name="plus" size={17} />{t('bar.people')}</button>}
              {!embedded && <button className="btn ghost small" data-close-header onClick={() => openDialog((close) => <PersonalChatDialog conv={conv} onClose={close} />)}><Icon name="palette" size={17} />{locale().startsWith('en') ? 'Customize chat' : 'Personalizar chat'}</button>}
              {ws && !embedded && <button className="btn ghost small" data-close-header onClick={() => navigate(`/w/${ws.id}`)}><Icon name="folder" size={17} />{t('chat.space')}</button>}
              {!isSide && d.features?.calls === true && conv.canPost && <button className="btn ghost small head-call-video" data-close-header aria-label={t('call.video')} onClick={() => callIn(id, 'video')}><Icon name="video" size={17} />{t('call.video')}</button>}
              {!embedded && splitAvailable() && (!pane || pane.count < MAX_PANES) && <button className="btn ghost small" data-close-header onClick={() => openDialog((close) => <SplitPicker activeId={id} onClose={close} />)}><Icon name="grid" size={17} />{t('split.add')}</button>}
              {!embedded && conv.canPost && !topics.length && <button className="btn ghost small" data-close-header onClick={() => newTopicDialog(id, topics, (tp) => setTopicFilter(tp.id))}><Icon name="tag" size={17} />{t('topic.newTitle')}</button>}
              <button className={`btn ghost small ${searching ? 'is-on' : ''}`} data-close-header aria-label={t('csearch.open')} aria-pressed={searching} onClick={() => setSearching((value) => !value)}><Icon name="search" size={17} />{t('csearch.open')}</button>
              <button className="btn ghost small" data-close-header onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); openMenuAt(r.left, r.bottom + 4, conversationMenu(conv, { onNewMeeting: () => newEvent({ conversationId: id }) })); }}><Icon name="more" size={17} />{t('common.more')}</button>
              {!embedded && pane ? <>
                {pane.onTint && <button className="btn ghost small" data-close-header aria-label={t('tint.title')} onClick={(e) => pane.onTint!(e.currentTarget)}><Icon name="contrast" size={17} />{t('tint.title')}</button>}
              </> : null}
              {!embedded && <button className="btn ghost small" data-close-header onClick={openInfo}><Icon name="info" size={17} />{t('chat.details')}</button>}
            </div>
            {!embedded && <>
              <div className="chat-zoom" role="group" aria-label={t('zoom.label')}>
                <span className="grow">{t('text.title')}</span>
                <button aria-label={t('zoom.out')} title={t('zoom.out')} disabled={zoom <= ZOOM_MIN} onClick={() => setConvZoom(id, zoom - .1)}><small>A</small></button>
                <button className="chat-zoom-now" aria-label={t('zoom.reset')} title={t('zoom.reset')} onClick={() => setConvZoom(id, 1)}>{Math.round(zoom * 100)} %</button>
                <button aria-label={t('zoom.in')} title={t('zoom.in')} disabled={zoom >= ZOOM_MAX} onClick={() => setConvZoom(id, zoom + .1)}><big>A</big></button>
              </div>
              <div className="chat-feed-tools"><label><input type="checkbox" checked={messageFeed === 'activity'} onChange={(e) => setMessageFeed(e.target.checked ? 'activity' : 'messages')} /> {locale().startsWith('en') ? 'Show task activity' : 'Mostrar actividad de tareas'}</label><button className="link-btn" onClick={() => navigate(`/archivos?conversationId=${id}`)}><Icon name="folder" size={16} />{t('nav.files')}</button></div>
              <ChatBar conv={conv} pinnedCount={pinned.size} canOpenIssues={canOpenIssues} onPins={() => setShowPins(true)} onLinks={() => setShowLinks(true)} onOpenIssue={setOpenIssue} onNewIssue={() => setNewIssue({})} onOpenThread={setSideId} />
            </>}
            </ChatHeaderPopover>
          </div>
        </header>
        {!embedded && !isSide && <MeetingStrip conversationId={id} />}
        {!embedded && (isSide ? dock && <div className="chat-header-topics">{dock}</div> : <ChannelTabs conv={conv} ch={channel} dock={dock} add={conv.canPost && <AddTopic conv={conv} list={topics} onAdd={openTopic} />} />)}
        {searching && <ChatSearchBar conv={conv} scroller={scroller} onJump={jumpTo} onClose={() => { setSearching(false); input.current?.focus(); }} />}
        {!isSide && <CallBanner conversationId={id} />}
        {isSide && (embedded?.anchor || anchorExcerpt) && (
          <div className="side-anchor" style={{ borderLeftColor: personColor(embedded?.anchor?.authorId ?? null) }}>
            <div className="row" style={{ gap: 6 }}>
              <span className="eyebrow grow">{t('side.anchor')}</span>
              {embedded?.anchor && <span className="small muted">{new Date(embedded.anchor.createdAt).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' })}</span>}
              {embedded?.onSeeAnchor && <button className="link-btn small" onClick={embedded.onSeeAnchor}>{t('side.seeInChat')}</button>}
              {!embedded && conv.parentId && d.conversations.some((c) => c.id === conv.parentId) && (
                <button className="link-btn small" onClick={() => navigate(`/c/${conv.parentId}${conv.parentMessageSeq ? `?m=${conv.parentMessageSeq}` : ''}`)}>{t('side.seeInChat')}</button>
              )}
            </div>
            <div className="small side-anchor-clamp">
              {embedded?.anchor ? <><b>{authorOf(d, embedded.anchor)?.name}</b> · {embedded.anchor.body}</> : anchorExcerpt}
            </div>
          </div>
        )}
        <LineageBar conv={conv} />
        {!embedded && <DerivedPendingStrip conv={conv} />}
        {!embedded && !isSide && <JoinRequestsStrip conv={conv} />}

        {placementFailed && <div className="error" role="alert">{t('chat.unreadLoadFailed')} <button className="link-btn" disabled={local?.loading} onClick={() => void retryUnreadHistory()}>{t('chat.retryUnread')}</button></div>}
        </div>
        {other && <ChannelView conv={conv} ch={channel} />}
        <div className="msgs-wrap" hidden={other} style={other ? { display: 'none' } : undefined}>
        <ChatSleigh />
        {/* El número es el de ahora (no el de al abrir): baja al leer y la barra se va cuando no queda nada. */}
        {showUnreadBar && (
          <div className="jump-new unread-bar" role="toolbar" aria-label={t('chat.unreadBar')} data-testid="unread-bar">
            <button onClick={() => stepUnread(-1)} aria-label={t('chat.unreadPrev')} title={t('chat.unreadPrev')}><i className="up"><Icon name="down" size={16} /></i></button>
            <button className="count" onClick={() => stepUnread(0)} title={t('chat.unreadFirstHint')}>{pendingHere === 1 ? t('chat.unreadOne') : t('chat.unreadCount', { n: pendingHere })}</button>
            <button onClick={() => stepUnread(1)} aria-label={t('chat.unreadNext')} title={t('chat.unreadNext')}><Icon name="down" size={16} /></button>
            <button className="all" onClick={readEverything} title={t('chat.readAllHint')}><Icon name="checks" size={16} />{t('chat.readAll')}</button>
          </div>
        )}
        {/* Abajo del todo ya lo dice «Siguiente tema»: nunca se ven los dos. */}
        {nextTopic && !pendingHere && !(showsNext && nav.bottom) && (
          <button className="jump-new jump-next-topic" onClick={goNextTopic} data-testid="next-topic">
            {t('topic.nextPending', { name: topicFace(nextTopic.id).name, n: nextTopic.n })}
          </button>
        )}
        <div className="msgs" style={chatAppearanceStyle(personalChat)} data-background={personalChat.background ?? 'default'} data-conv-id={id} ref={scroller} onScroll={onScroll} role="log" aria-live="polite"
          // Deslizar un mensaje a la derecha: responder. En la cuadrícula ese gesto es para pasar de un panel a otro.
          data-swipe={swipeReply || undefined} onPointerDown={swipeReply ? (e) => trackSwipe(e.nativeEvent, (at) => {
            const node = at.closest<HTMLElement>('.msg[data-mid]'), m = node && byId.get(node.dataset.mid!);
            return m && m.kind === 'text' && !m.deletedAt && editing !== m.id ? { node, right: { tone: 'reply', run: () => reply(m) } } : null;
          }) : undefined}>
          {/* Con algo guardado en el equipo se ve eso y se pone al día callado; el hueco solo sale si no hay nada que mostrar. */}
          {local?.loading && !local.loaded && !rows.length && <ChatWait />}
          {local?.loaded && !local.hasMore && conv.historyFromSeq > 0 && <div className="msg-sys">{t('chat.lateJoin')}</div>}
          {local?.loaded && local.hasMore && <div className="msg-sys">{local.loading ? t('chat.loadingOlder') : '·'}</div>}
          {retrying && <div className="hint" role="status" style={{ textAlign: 'center' }}>⟳ {t('chat.reconnecting')}</div>}
          {error && <div className="error" style={{ textAlign: 'center' }}>{error} <button className="link-btn" onClick={() => void openWithRetry()}>{t('chat.retry')}</button></div>}
          {topicView !== TOPIC_ALL && local?.loaded && !untouched && !rows.some((r) => r.kind === 'msg' || r.kind === 'links') && <TopicEmpty name={topicFace(topicView).name} general={!topicView}
            looking={local.loading || (local.hasMore && (lookedBack.current[topicView] ?? 0) < LOOK_BACK)} onLookBack={local.hasMore ? () => { lookedBack.current[topicView] = 0; setLookBack((n) => n + 1); } : undefined} onSeeAll={() => openTopic(TOPIC_ALL)} />}
          <MessageList rows={rows} d={directory} setup={setup} api={api} selected={selected} highlight={highlight} pinned={pinned} saved={saved} anchorId={sideConv?.parentMessageId ?? null} editingId={editing}
            byId={byId} bySeq={bySeq} topics={activeFilter ? NO_TOPICS : topicById} issues={issueByOrigin} kids={kids} newLabel={newLabel} liveFrom={liveFrom.current} />
          {untouched && <ChannelEmpty conv={conv} ch={channel} />}
          {ggHere && <GgThinking conversationId={id} inDm={ggDm} />}
          {/* CH102: «Configura tu empresa» al final, como siguientes pasos después de la bienvenida. */}
          {conv.kind === 'group' && local?.loaded && <CompanySetupBanner workspaceId={conv.workspaceId} />}
          {showsNext && (nextTopic ? <NextTopic {...topicFace(nextTopic.id)} n={nextTopic.n} onGo={goNextTopic} /> : <NextUnread id={id} />)}
        </div>
        {(showJump || (pendingMentions.length > 0 && !nav.bottom)) && (
          <div className="jump-stack">
            {pendingMentions.length > 0 && !nav.bottom && (
              <button className="jump-btn is-mention" onClick={jumpToMention} aria-label={t('chat.jumpMention')} title={t('chat.jumpMention')}>
                @{pendingMentions.length > 1 && <span className="pill">{pendingMentions.length}</span>}
              </button>
            )}
            {showJump && (
              <button className="jump-btn" onClick={() => scrollToBottom()} aria-label={t('chat.jumpLatest')} title={`${t('chat.jumpLatest')} (End)`}>
                <Icon name="down" size={20} />{newWhileAway > 0 && <span className="pill">{newWhileAway}</span>}
              </button>
            )}
          </div>
        )}
        <SelectionBar n={selected.size} onClear={() => setSelected(new Set())} deletable={deletableCount} onDelete={() => void deleteSelected()}
          onForward={forwardableCount ? forwardSelected : undefined} onCopy={forwardableCount ? () => void copySelected() : undefined}
          onAsk={!embedded && !ggDm ? () => setSuggestFor([...selected]) : undefined} />
        </div>
        <div className="conv-bottom" ref={bottomBar}>
        {isSide && local?.loaded && !(local.messages ?? []).some((m) => m.kind === 'text') && <div className="side-empty">💬 {t('side.emptyChat')}</div>}
        {isSide && conv.canPost && composerEmpty && lastText && lastText.authorId !== d.me.id && (
          <QuickReplies onSend={(q) => { atBottom.current = true; setCatchingUp(false); const { to, blocked } = answerFor(owedIn(conv), null); if (blocked) toast(t('ask.firstConfirm')); else asMyself(id, 'do', () => void client.send(id, q, to?.messageId ?? null)); }} onAsk={() => setAdding(true)} />
        )}
        <div className="typing">{typers.length ? t(typers.length > 1 ? 'chat.typingMany' : 'chat.typingOne', { names: typers.join(', ') }) : ''}</div>
        <ChannelComposer conv={conv} ch={channel}><Composer conv={conv} title={title} input={input} handle={composer} embedded={!!embedded} isSide={isSide} ggDm={ggDm} canOpenIssues={canOpenIssues}
          topic={activeFilter ? topicById.get(activeFilter)! : null} inGeneral={activeTopicIds.size > 0 && !activeFilter} messages={local?.messages ?? NO_MESSAGES} lastText={lastText} drafts={drafts} longSending={longSending} setLongSending={setLongSending}
          replyTo={replyTo} setReplyTo={setReplyTo} privateReply={privateReply} setPrivateReply={setPrivateReply}
          gg={{ source: ggSource, host: ggHost, used: ggUsed, shown: ggShown, open: openGg }}
          onSending={() => { atBottom.current = true; setCatchingUp(false); channelsHere()?.answeredByChaggu(conv); }} onJump={(seq) => jumpTo(seq)} onEmpty={setComposerEmpty} onEditLast={editLast} onNewIssue={() => setNewIssue({})} onOpenIssue={setOpenIssue}
          // Ancla: el mensaje al que se responde o el último visible con texto; sin ancla no se ofrece.
          onAskSide={embedded || !sideAnchorFor() ? undefined : (p) => { const anchor = sideAnchorFor(); if (anchor) setSideFor({ message: anchor, userIds: [p.id] }); }} /></ChannelComposer>
        </div>
      </section>

      {sideConv && (
        <aside className="side-panel" aria-label={t('side.title')}>
          <ConversationScreen key={sideConv.id} id={sideConv.id} embedded={{ onClose: () => setSideId(null), anchor: sideAnchor, onSeeAnchor: sideAnchor ? () => jumpTo(sideAnchor.seq) : undefined }} />
        </aside>
      )}
      {ggShown && (
        <GgSidePanel source={ggSource} chatName={title} quoted={ggQuotes} onClearQuote={(qid) => setGgQuotes((q) => (qid ? q.filter((x) => x.id !== qid) : []))}
          host={ggHost} onClose={closeGg} request={ggRequest} onJump={(mid) => { const x = byId.get(mid); if (x) jumpTo(x.seq); }} />
      )}
      {panel && !sideConv && !ggShown && <ChatInfoPanel id={id} host={infoHost} onClose={() => setPanel(false)} />}
      {sideFor && <SideDialog conv={conv} message={sideFor.message} initialUserIds={sideFor.userIds} onClose={() => setSideFor(null)} onOpened={setSideId} />}
      {adding && <AddMembersDialog conversationId={id} onClose={() => setAdding(false)} />}
      {deriving && <DeriveDialog conv={conv} message={deriving} onClose={() => setDeriving(null)} onOpened={setSideId} />}
      {newIssue && (
        <NewIssueDialog conversationId={id} originMessageId={newIssue.origin?.id} topicId={activeFilter}
          defaultTitle={newIssue.title ?? (newIssue.origin ? excerpt(newIssue.origin.body) : '')} defaultAssigneeName={newIssue.assigneeName} defaultDue={newIssue.due}
          onClose={() => setNewIssue(null)} onCreated={(i) => setOpenIssue(i.id)} />
      )}
      {openIssue && <IssueDrawer id={openIssue} onClose={() => setOpenIssue(null)} />}
      {showLinks && <LinksPane conv={conv} onJump={jumpTo} onClose={() => setShowLinks(false)} />}
      {suggestFor && <SuggestDialog source={ggSource} messageIds={suggestFor} host={ggHost}
        onAsk={(q, ids) => { openGg(); setGgRequest({ key: Date.now(), kind: 'ask', text: q, ids }); }}
        onClose={() => { setSuggestFor(null); setSelected(new Set()); }} />}
      {showPins && <PinsDialog conv={conv} onJump={(seq) => { setShowPins(false); jumpTo(seq); }} onClose={() => setShowPins(false)} />}
    </div>
  );
}

function PinsDialog({ conv, onJump, onClose }: { conv: ConversationDTO; onJump: (seq: number) => void; onClose: () => void }) {
  const d = useClient((s) => s.data)!;
  const [list, setList] = useState<MessageDTO[] | null>(null);
  useEffect(() => { client.loadPins(conv.id).then(setList).catch(() => setList([])); }, [conv.id]);
  return (
    <Modal title={t('pins.title')} onClose={onClose}>
      {list === null && <div className="muted">{t('common.loading')}</div>}
      {list?.length === 0 && <div className="empty">{t('pins.empty')}</div>}
      <div className="list">
        {list?.map((m) => (
          <button key={m.id} className="card conv-card" onClick={() => onJump(m.seq)}>
            <Avatar person={authorOf(d, m)} org={orgById(d, authorOf(d, m)?.orgId)} size={28} />
            <span className="grow" style={{ minWidth: 0 }}><b className="small">{authorOf(d, m)?.name}</b><span className="small ellipsis" style={{ display: 'block' }}>{excerpt(m.body, 140)}</span></span>
          </button>
        ))}
      </div>
    </Modal>
  );
}
