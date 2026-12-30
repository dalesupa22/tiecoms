import { io, type Socket } from 'socket.io-client';
import {
  CONTRACT_VERSION, SYNC_MIC_PREFIX, SOCKET_EVENTS, MAX_ATTACHMENT_BYTES, MAX_LARGE_FILE_BYTES,
  type AccountEvent, type AgentDTO, type AuthResult, type BootstrapDTO, type ConversationDTO, type ConversationEvent, type DeviceInfo,
  type AttachmentDTO, type MentionDTO, type MentionItemDTO, type CalendarEventDTO, type EventsPage, type ForwardedInfo, type InvitationPreviewDTO, type IssueDTO, type IssueVisibility, type IssueFieldValue, type TaskColumnDTO, type TicketIntakeDTO, type MeetingConnectionDTO, type MeetingDTO, type MeetingProvider, type IssueEventDTO, type MessageDTO, type OrgInvitationCreatedDTO, type OrgInvitationPreviewDTO, type PendingInvitationDTO, type Platform, type ReminderDTO, type Rsvp, type ScheduledMessageDTO, type SleepDTO,
  type CreateGroupRequest, type CreateGroupResultDTO, type InvitationCreatedDTO, type OversightDTO,
  type LinkItemDTO, type LinkPreviewMode, type LinkSummaryDTO, type LinksPageDTO, type ReactionDTO, type TopicColor, type TopicDTO, type UserDTO, normalizeEmoji,
  type SoundChoice, type Ringtone, type CallDTO, type CallHistoryItemDTO, type CallJoinDTO, type CallLinkDTO, type SignupConfirmPreviewDTO, type SignupOptionsDTO, type PasswordResetPreviewDTO, type CompanyMatchDTO, type CompanyMatchResultDTO, type CallKind, type CallTranscriptDTO, type CallTranscriptSegmentDTO, type CallTranscriptSegmentInput,
  type ActiveCallDTO, type MessageRefDTO, type ChatSearchPageDTO, type ViewOnceOpenDTO, type EventCommentDTO, type ViewOnceState,
  type SignatureDTO, type SignInfoDTO, type SignPdfInput, type SignPdfResult, type SigningHistoryPageDTO, type IntegrationDTO, type IntegrationSecretDTO,
  type AnnouncementDTO, type AnnouncementAdminDTO, type AnnouncementInput, type AnnouncementPlatform,
  type StorageUsageDTO, type OrgProfileDTO, type OrgProfilePatch, type OrgDocumentDTO, type OrgDocumentInput, type ShowPhotoDTO, type ShowSuggestDTO, type CommunityShowPatch, type CommunityCompanyDTO, type TaskInboxItemDTO, type IssueReview, type VideoPlayDTO, type RoomDTO, type BookingPageDTO, type BookingHostBookingDTO,
  type SavedFolderDTO, type SavedIndexDTO, type SavedKind, type SavedPageDTO, type PollInput, type PollDTO, type AskDTO, type AskInput, type AskKind, type AskProofDTO, type PendingAskDTO,
  type CommunityDTO, type CommunityInfoDTO, type CommunityCardDTO, type CommunityAccess, type CreateCommunityInput, type AnonFeedDTO, type AnonThreadDTO, type AnonPostDTO, type AnonPostInput, type AnonCommentDTO, type AnonReportDTO, type AnonSort, type AnonTag,
  type AnonMeDTO, type BoardDTO, type BoardCardDTO, type BoardCardDetailDTO, type BoardCardInput, type BoardCommentDTO, type CreateBoardInput, type UpdateBoardInput, type UpdateBoardCardInput,
  type StoreDTO, type StorePeopleDTO, type OrderDTO, type CheckInDTO, type CheckInInput, type CreateOrderInput, type CreateStoreItemInput, type StoreSettingsInput, type UpdateStoreItemInput,
} from '@tiecoms/contracts';
import { ApiRequestError, parseError } from './api.ts';
import type { KeyValueStorage, SecretStore } from './storage.ts';
import { isQuietNotice, isQuietPreview } from './quiet.ts';
import { PollTurns, cardMoved, pollAfterVote, withOwn } from './social.ts';
import { matchesWaPrivacy, waPathScope, waRequestScopes, type WaPrivacyEvent, type WaPrivacyState } from './wa-privacy.ts';
import {
  CACHE_VERSION, LAST_USER_KEY, PREFETCH_CONCURRENCY, bootKey, convIndexKey, convKey, conversationsToCache, prefetchCandidates, runLimited,
  snapshotConversation, usableBoot, usableConversation, type CachedBoot, type CachedConversation,
} from './local-cache.ts';

/** Lo que cambia del chat con members.changed. adminIds y memberTags faltan si el evento es de un servidor anterior. */
const membersPatch = (e: Extract<ConversationEvent, { type: 'members.changed' }>): Partial<ConversationDTO> =>
  ({ memberIds: e.memberIds, ...(e.adminIds ? { adminIds: e.adminIds } : {}), ...(e.memberTags ? { memberTags: e.memberTags } : {}) });

/** Después de la primera pintura, cuando el navegador está libre (o a los 1,2 s). */
const whenIdle = (fn: () => void) => {
  const ric = (globalThis as any).requestIdleCallback as ((cb: () => void, o?: { timeout: number }) => void) | undefined;
  if (ric) ric(fn, { timeout: 2000 }); else setTimeout(fn, 1200);
};
/** GET repetidos (misma ruta) dentro de esta ventana devuelven la misma respuesta. */
const SHARED_TTL_MS = 10_000;

interface PendingRead {
  generation: number;
  confirmed: number; // Cursor real antes de pintar avances locales.
  seq: number;
  retries: number;
  timer?: ReturnType<typeof setTimeout>;
  sending?: boolean;
  /** No corre prisa: sale en el próximo minuto, o al irse de la app. */
  slow?: boolean;
}

/** De quién es una vitrina. */
export interface ShowOwner { kind: 'company' | 'community'; id: string }

export interface PendingMessage {
  clientMessageId: string;
  conversationId: string;
  body: string;
  replyTo: string | null;
  forwarded?: ForwardedInfo | null;
  /** Adjuntos ya subidos (para pintarlos mientras se envía) y adjuntos reenviados de otro mensaje. */
  attachments?: AttachmentDTO[];
  forwardAttachmentIds?: string[];
  mentions?: MentionDTO[];
  /** Tema con el que sale (docs/TEMAS.md). */
  topicId?: string | null;
  /** #grupos (tanda 1.7): conversationId + tramo del body. */
  refs?: Omit<MessageRefDTO, 'name'>[];
  /** Una sola vista (tanda 1.7). */
  viewOnce?: boolean;
  /** Encuesta que sale con el mensaje, y si pide confirmar o contestar (CH125). */
  poll?: PollInput;
  ask?: AskInput;
  /** No salió porque en este chat me piden contestar antes: sale si va como respuesta (retryAsAnswer). */
  needsAnswer?: boolean;
  createdAt: string;
  attempts: number;
  status: 'pending' | 'sending' | 'failed';
  error?: string;
  nextAttemptAt: number;
}

export interface ConversationState {
  messages: MessageDTO[];
  /** Pintado desde la caché local mientras se pone al día (loaded aún false). */
  cached?: boolean;
  /** Cursor continuo: nunca avanza sobre un hueco. */
  lastEventSeq: number;
  hasMore: boolean;
  loaded: boolean;
  loading: boolean;
}

export type ConnectionStatus = 'offline' | 'connecting' | 'online';

export interface ClientState {
  status: 'anonymous' | 'loading' | 'ready';
  connection: ConnectionStatus;
  data: BootstrapDTO | null;
  conversations: Record<string, ConversationState>;
  pending: PendingMessage[];
  typing: Record<string, { userId: string; until: number }[]>;
  /** Asuntos conocidos por id (se cargan por espacio, conversación o «míos» y se actualizan en vivo). */
  issues: Record<string, IssueDTO>;
  /** Bandeja «Nuevas» de tareas: lo que me asignaron o me piden revisar y no he visto (más nuevo primero). */
  taskInbox: TaskInboxItemDTO[];
  /** Mensajes fijados por conversación. */
  pins: Record<string, string[]>;
  /** Temas por conversación (activos y archivados), en el orden de la fila. */
  topics: Record<string, TopicDTO[]>;
  reminders: ReminderDTO[];
  /** Mis mensajes programados por salir (y los fallidos), ordenados por hora de envío. */
  scheduled: ScheduledMessageDTO[];
  events: Record<string, CalendarEventDTO>;
  /** Correos llevados a un chat (docs/CORREO.md), por id. */
  mails: Record<string, import('@tiecoms/contracts').SharedMailDTO>;
  /** Sube cuando el puente de WhatsApp trae chats o mensajes nuevos: la pantalla vuelve a pedir la lista. */
  waRevision: number;
  /** Revocations are scoped to the linked account; private WA data is never trusted from boot cache. */
  waPrivacy?: Record<string, WaPrivacyState>;
  /** Sube cuando cambia algún árbol de archivos visible para la persona. */
  driveRevision: number;
  /** «No molestar» guardado solo en este dispositivo porque el servidor no conoce /me/dnd (servidor viejo). */
  dndLocalOnly?: boolean;
  /** Llamada activa por conversación (null = ninguna; ausente = no se ha preguntado). */
  calls: Record<string, CallDTO | null>;
  /** Mis guardados: carpetas y qué mensajes tengo (para marcarlos en el chat). null = aún no se piden. */
  saved: SavedIndexDTO | null;
  /** El perfil público de las empresas que se han abierto, por id. */
  companies: Record<string, OrgProfileDTO>;
  /** Comunidades que se han abierto en este dispositivo, por su espacio. */
  communities: Record<string, CommunityDTO>;
  /** Sube cuando algo cambia en lo anónimo: por comunidad y por grupo (las listas) y por publicación (su conversación). */
  anonRevision: Record<string, number>;
  /** Con qué alias participo en los grupos que lo permiten. Solo en memoria: no se guarda en el dispositivo. */
  anonMe: Record<string, AnonMeDTO>;
  /** Tableros abiertos en este dispositivo, por id; y tiendas, por comunidad. */
  boards: Record<string, BoardDTO>;
  stores: Record<string, StoreDTO>;
}

/** Silencio «hasta que lo reactive»: más de un año (igual que el servidor, que ahí no deja pasar menciones). */
export const isMutedForever = (until: string | null | undefined) => !!until && Date.parse(until) > Date.now() + 366 * 86_400_000;
export const isActiveUntil = (until: string | null | undefined) => !!until && Date.parse(until) > Date.now();
/** «No molestar» activo en este momento. */
export const dndActive = (s: Pick<ClientState, 'data'>) => {
  const me=s.data?.me, a=me?.availability;
  if (isActiveUntil(me?.dndUntil) || (a?.silent && (!a.until || isActiveUntil(a.until)))) return true;
  const sleep=me?.sleep;
  if (!sleep?.on) return false;
  try { const p=new Intl.DateTimeFormat('en-GB',{timeZone:sleep.tz,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date()); return sleep.start<sleep.end ? p>=sleep.start && p<sleep.end : sleep.start!==sleep.end && (p>=sleep.start || p<sleep.end); } catch { return false; }
};
/**
 * Estado de un mensaje de una sola vista para mí: los eventos en vivo llegan iguales para todos, así que se
 * calcula con el autor y openedBy (docs/TANDA-1.7.md §7). null si no es de una sola vista.
 */
export const viewOnceStateFor = (m: Pick<MessageDTO, 'viewOnce' | 'viewOnceState' | 'authorId' | 'openedBy'>, meId: string | undefined): ViewOnceState | null => {
  if (!m.viewOnce) return null;
  if (m.authorId === meId) return 'sent';
  if (m.viewOnceState === 'opened' || (m.openedBy ?? []).some((o) => o.userId === meId)) return 'opened';
  return 'unopened';
};
/** ¿El mensaje me menciona (a mí o a @todos)? */
export const mentionsUser = (m: Pick<MessageDTO, 'mentions'>, userId: string | undefined) =>
  !!userId && !!m.mentions?.some((x) => x.userId === userId || x.userId === 'all');

/** Aviso para la interfaz (notificación del sistema, sonido, toast). */
export type ClientNotice =
  /**
   * Mensaje nuevo de otra persona. No llega con «No molestar» activo ni en un chat silenciado,
   * salvo que me mencionen (`mentioned`) y el silencio no sea «hasta que lo reactive» (igual que el push).
   */
  | { kind: 'message'; conversationId: string; message: MessageDTO; mentioned: boolean; muted: boolean }
  | { kind: 'reminder'; reminder: ReminderDTO }
  /** Llegó una tarea a mi bandeja (me asignaron, me piden revisarla o revisaron la que pedí). */
  | { kind: 'taskInbox'; item: TaskInboxItemDTO; issue: IssueDTO | null }
  /** Una reunión a la que voy empieza en `minutes` minutos. */
  | { kind: 'eventSoon'; event: CalendarEventDTO; minutes: number }
  /** El servidor descartó menciones de un mensaje propio (ids o 'all'). */
  | { kind: 'mentionsDropped'; conversationId: string; userIds: string[] }
  /** Pedí confirmar o contestar y el mensaje salió sin eso: el servidor es uno anterior (durante un despliegue). */
  | { kind: 'askDropped'; conversationId: string }
  /** En otra pestaña de este navegador entró otra cuenta y esta se cierra. `unsent`: cuántos mensajes míos quedan guardados por enviar. */
  | { kind: 'otherAccount'; name: string; unsent: number }
  /** Alguien reaccionó a un mensaje mío (conversación abierta en este dispositivo). */
  | { kind: 'reaction'; conversationId: string; message: MessageDTO; userId: string; emoji: string }
  /** Me están llamando en una conversación. */
  | { kind: 'callRinging'; call: CallDTO; callerName: string; conversationTitle: string | null }
  /** 1.7.1: contesté o rechacé la llamada en OTRO de mis dispositivos: aquí deja de sonar. */
  | { kind: 'callHandled'; callId: string; how: 'answered' | 'declined'; label?: string }
  /** Transcripción por pedazos: uno se está procesando o ya trae sus frases. */
  | { kind: 'callTranscript'; event: Extract<AccountEvent, { type: 'call.processing' | 'call.transcript' }> }
  /** CH092: mis otros clientes conectados. `desktop`: la app de escritorio está abierta (ella avisa);
   * `webFocused`: tengo una pestaña de chaggu a la vista. */
  | { kind: 'devices'; desktop: boolean; webFocused: boolean };

export interface ClientOptions {
  /** Origen del API, p. ej. https://app.chaggu.com. Vacío = mismo origen (web). */
  baseUrl: string;
  platform: Platform;
  deviceName: string;
  storage: KeyValueStorage;
  /** Nativo: dónde guardar el refresh token. Web: omitir (cookie httpOnly). */
  secrets?: SecretStore;
  /** Se llama con mensajes nuevos de otras personas (en conversaciones no silenciadas) y recordatorios vencidos. */
  onNotice?: (n: ClientNotice) => void;
}

/** Tiempo oculto a partir del cual volver a la pestaña pide el snapshot completo aunque el socket siga conectado. */
const RESYNC_AFTER_HIDDEN_MS = 60_000;
/**
 * Reintentos de /auth/refresh ante un fallo transitorio. Caben de sobra en la ventana de gracia del API (120 s), así
 * que si el servidor rotó y la respuesta se perdió, el reintento recibe el mismo par en vez de parecer un robo.
 */
const REFRESH_RETRY_MS = [1000, 3000];
/** Respuestas de /auth/refresh que sí significan «sesión terminada»; todo lo demás es transitorio. */
export const isRefreshRejected = (status: number) => status === 400 || status === 401 || status === 403;
/** El servidor ya limita «escribiendo» a uno cada 2 s; no tiene sentido emitirlo en cada tecla. */
const TYPING_EMIT_MS = 1500;

/**
 * La cola del dispositivo es una sola para todas las pestañas: lo de esta, más lo que otra dejó por enviar (sin señal, y se
 * cerró). `settled`: lo que aquí ya se entregó o se descartó no vuelve.
 */
const outboxKey = (userId: string) => `u:${userId}:outbox`;
const joinOutbox = (disk: PendingMessage[] | undefined | null, mine: PendingMessage[], settled: ReadonlySet<string>) => {
  const here = new Set(mine.map((p) => p.clientMessageId));
  return [...(disk ?? []).filter((p) => !here.has(p.clientMessageId) && !settled.has(p.clientMessageId)), ...mine].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
};

const uid = () => (globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2) + Date.now().toString(36));
const base64url = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/**
 * Cliente chaggu independiente de la interfaz. Toda la lógica de envío,
 * reintentos, orden, recuperación y no leídos vive aquí para que web,
 * escritorio y móvil se comporten igual.
 */
/** Vista previa «último mensaje de una persona» (ConversationDTO.lastHumanPreview) a partir de un mensaje de texto. */
export function humanPreviewOf(m: MessageDTO): NonNullable<ConversationDTO['lastHumanPreview']> {
  const list = m.attachments ?? [];
  const voice = list.filter((a) => a.kind === 'voice');
  const rest = list.filter((a) => a.kind !== 'voice');
  const images = rest.filter((a) => a.contentType.startsWith('image/')).length;
  const videos = rest.filter((a) => a.contentType.startsWith('video/')).length;
  return {
    messageId: m.id, seq: m.seq, authorId: m.authorId, body: m.viewOnce ? '' : m.body, createdAt: m.createdAt,
    attachments: list.length ? { count: list.length, images, videos, files: rest.length - images - videos, firstName: list[0]?.name ?? null, voices: voice.length, voiceDurationMs: voice[0]?.durationMs ?? null } : null,
    ...(m.viewOnce ? { viewOnce: true } : {}), ...(m.anon ? { anon: m.anon } : {}),
  };
}

export class TieComsClient {
  private state: ClientState = { status: 'loading', connection: 'offline', data: null, conversations: {}, pending: [], typing: {}, issues: {}, taskInbox: [], pins: {}, topics: {}, reminders: [], scheduled: [], events: {}, mails: {}, waRevision: 0, driveRevision: 0, calls: {}, saved: null, companies: {}, communities: {}, anonRevision: {}, anonMe: {}, boards: {}, stores: {} };
  private listeners = new Set<() => void>();
  private accessToken: string | null = null;
  private accessExp = 0;
  private sessionGeneration = 0;
  private issueHiddenRevision = 0;
  private issueHiddenAt = new Map<string, number>();
  private refreshing: Promise<boolean> | null = null;
  private socket: Socket | null = null;
  /** CH092: ¿esta ventana está a la vista? (se le cuenta al servidor para no repetir avisos en otro lado). */
  private focused = false;
  /** CH093: ¿el sistema deja a este cliente mostrar notificaciones? Solo así le quita el aviso a la web. */
  private alerts = false;
  private deviceId = '';
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private bootstrapTimer: ReturnType<typeof setTimeout> | null = null;
  private catchingUp = new Set<string>();
  private opening = new Map<string, { generation: number; signal?: AbortSignal; promise: Promise<void> }>();
  // ---------- Velocidad: caché local, precarga y GET compartidos ----------
  /**
   * El último refresh fallo fue transitorio (sin red, timeout, 5xx/502 de un despliegue, 429): la sesión NO terminó.
   * Solo un 400/401/403 del propio /auth/refresh la da por cerrada.
   */
  private refreshNetworkError = false;
  /**
   * Nativo (escritorio): copia en memoria del último refresh recibido. Si el Llavero falla al guardarlo, esta ventana
   * sigue usando el bueno en vez de reenviar el anterior (que pasada la ventana de gracia el servidor trata como robo).
   */
  private refreshMemo: string | null = null;
  /** Arrancó desde la caché sin red: al volver la conexión se completa el inicio de sesión. */
  private needsLogin = false;
  /** El servidor ya dijo de quién es la sesión de esta pestaña (al abrir solo se pinta lo último que se vio en el dispositivo). */
  private confirmed = false;
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private bootDirty = false;
  private dirtyConvs = new Set<string>();
  private lastBootstrapAt = 0;
  /** Cuándo se ocultó la pestaña/app (0 = visible). Volver tras un rato corto no pide el snapshot completo. */
  private hiddenAt = 0;
  private lastTypingAt = new Map<string, number>();
  private sharedGets = new Map<string, { generation: number; at: number; promise: Promise<unknown> }>();
  private waPrivacyEpoch = 0;
  private waResetEpoch = new Map<string, number>();
  private waJidEpoch = new Map<string, number>();
  private waPrivacyListeners = new Set<(event: WaPrivacyEvent) => void>();

  constructor(private opts: ClientOptions) {}

  // ---------- Estado observable (useSyncExternalStore) ----------
  getState = () => this.state;
  getSessionIdentity = () => `${this.sessionGeneration}:${this.state.data?.me.id ?? ''}`;
  getWaPrivacyIdentity = (accountId: string, jid?: string) => `${this.getSessionIdentity()}:${this.waResetEpoch.get(accountId) ?? 0}:${jid ? this.waJidEpoch.get(`${accountId}:${jid}`) ?? 0 : this.state.waPrivacy?.[accountId]?.epoch ?? 0}`;
  getWaPathPrivacyIdentity = (path: string) => { const scope = waPathScope(path); return scope ? this.getWaPrivacyIdentity(scope.accountId, scope.jid) : this.getSessionIdentity(); };
  isWaChatVisible = (accountId: string, jid?: string) => {
    const state = this.state.waPrivacy?.[accountId];
    return state?.ready !== false && (!jid || !state?.blockedJids.includes(jid));
  };
  subscribeWaPrivacy = (fn: (event: WaPrivacyEvent) => void) => { this.waPrivacyListeners.add(fn); return () => { this.waPrivacyListeners.delete(fn); }; };
  /** Also used for a denied open chat, so cached names/content cannot outlive its 404. */
  invalidateWaPrivacy(event: WaPrivacyEvent) {
    const previous = this.state.waPrivacy?.[event.accountId] ?? { epoch: 0, blockedJids: [] };
    ++this.waPrivacyEpoch;
    if (event.reset) this.waResetEpoch.set(event.accountId, (this.waResetEpoch.get(event.accountId) ?? 0) + 1);
    for (const jid of event.jids ?? []) this.waJidEpoch.set(`${event.accountId}:${jid}`, (this.waJidEpoch.get(`${event.accountId}:${jid}`) ?? 0) + 1);
    const next: WaPrivacyState = { ...previous, epoch: previous.epoch + 1, blockedJids: [...new Set([...previous.blockedJids, ...(event.jids ?? [])])], ...(event.reset ? { ready: false } : {}) };
    const data = this.state.data;
    for (const path of this.sharedGets.keys()) {
      const scope = waRequestScopes(path);
      if (scope && (scope.global || scope.scopes.some((s) => matchesWaPrivacy(event, s)))) this.sharedGets.delete(path);
    }
    this.set({ waPrivacy: { ...this.state.waPrivacy, [event.accountId]: next }, waRevision: this.state.waRevision + 1,
      ...(data ? { data: { ...data, waInbox: (data.waInbox ?? []).filter((chat) => chat.accountId !== event.accountId || (!event.reset && !event.jids?.includes(chat.jid))) } } : {}) });
    this.waPrivacyListeners.forEach((fn) => fn(event));
    this.bootDirty = true; this.schedulePersist();
  }
  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => this.listeners.delete(fn); };
  private set(patch: Partial<ClientState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((l) => l());
  }
  private setConv(id: string, patch: Partial<ConversationState>) {
    const prev = this.state.conversations[id] ?? { messages: [], lastEventSeq: 0, hasMore: true, loaded: false, loading: false };
    const next = { ...prev, ...patch };
    this.set({ conversations: { ...this.state.conversations, [id]: next } });
    if (next.loaded && (patch.messages || patch.lastEventSeq !== undefined)) { this.dirtyConvs.add(id); this.schedulePersist(); }
  }
  /**
   * Mensajes que ya vi por delante del cursor de lectura (CH028). El servidor guarda un solo «leído hasta N» por
   * chat: si leo un tema y en medio quedan mensajes de otros temas sin ver, el cursor no puede avanzar y la lista
   * seguía mostrando todos como no leídos. Aquí se descuentan los ya vistos; se podan al avanzar el cursor.
   * Solo en memoria y por sesión: al recargar vuelve a contar lo que diga el servidor.
   */
  private seenAheadByConv = new Map<string, Set<number>>();
  seenAhead(id: string): Set<number> {
    const key = `${this.state.data?.me.id ?? ''}:${id}`;
    let s = this.seenAheadByConv.get(key);
    if (!s) this.seenAheadByConv.set(key, (s = new Set()));
    return s;
  }
  /** No leídos de un chat con su cursor, sin contar lo ya visto por delante de él. */
  private unreadAfter(id: string, lastMessageSeq: number, lastReadSeq: number, historyFromSeq: number) {
    const from = Math.max(lastReadSeq, historyFromSeq), ahead = this.seenAheadByConv.get(`${this.state.data?.me.id ?? ''}:${id}`);
    let skip = 0;
    for (const s of ahead ?? []) if (s > from && s <= lastMessageSeq) skip++;
    for (const s of this.quiet.get(id) ?? []) if (s > from && s <= lastMessageSeq && !ahead?.has(s)) skip++;
    return Math.max(0, lastMessageSeq - from - skip);
  }
  /** Por chat, los avisos sin leer que no se ven en él (quiet.ts): llegan con la lista y en vivo. */
  private quiet = new Map<string, Set<number>>();
  private learnQuiet(list: readonly ConversationDTO[]) {
    for (const c of list) {
      const all = new Set(c.quietSeqs ?? []);
      // Lo que llegó en vivo mientras se descargaba la lista, que aún no lo trae.
      for (const s of this.quiet.get(c.id) ?? []) if (s > c.lastMessageSeq) all.add(s);
      if (all.size) this.quiet.set(c.id, all); else this.quiet.delete(c.id);
    }
  }
  /** Tras ver mensajes por delante del cursor: la lista, las pestañas y el título bajan ya. */
  refreshSeenAhead(id: string) {
    if (this.isUnreadHeld(id)) return;
    const c = this.state.data?.conversations.find((x) => x.id === id);
    if (!c) return;
    const unread = this.unreadAfter(id, c.lastMessageSeq, c.lastReadSeq, c.historyFromSeq);
    if (unread !== c.unread) this.patchConversationMeta(id, { unread });
  }

  private patchConversationMeta(id: string, patch: Partial<ConversationDTO>) {
    const d = this.state.data;
    if (!d) return;
    this.set({ data: { ...d, conversations: d.conversations.map((c) => (c.id === id ? { ...c, ...patch } : c)) } });
    this.bootDirty = true; this.schedulePersist();
  }

  // ---------- Caché local (stale-while-revalidate) ----------
  private schedulePersist() {
    if (this.persistTimer || !this.state.data) return;
    // Guardar el bootstrap clona todas las conversaciones y personas en el hilo principal: con chats activos se
    // agrupa cada pocos segundos, y al ocultar la pestaña/app se guarda enseguida (flushPersist).
    this.persistTimer = setTimeout(() => { this.persistTimer = null; void this.persist().catch(() => {}); }, 5000);
  }
  private flushPersist() {
    if (!this.persistTimer) return;
    clearTimeout(this.persistTimer); this.persistTimer = null;
    void this.persist().catch(() => {});
  }
  /** Guarda el bootstrap y las conversaciones abiertas que cambiaron (solo las ~30 más recientes). */
  private async persist() {
    const generation = this.sessionGeneration;
    const data = this.state.data;
    const userId = data?.me.id;
    if (!data || !userId || this.state.status !== 'ready') return;
    const store = this.opts.storage;
    if (this.bootDirty) {
      this.bootDirty = false;
      const boot: CachedBoot = { v: CACHE_VERSION, userId, savedAt: new Date().toISOString(), data: { ...data, waInbox: [] } };
      await store.set(bootKey(userId), boot);
      await store.set(LAST_USER_KEY, userId);
    }
    if (generation !== this.sessionGeneration) return;
    const keep = conversationsToCache(data);
    const keepSet = new Set(keep);
    const dirty = [...this.dirtyConvs];
    this.dirtyConvs.clear();
    for (const id of dirty) {
      const c = this.state.conversations[id];
      if (!keepSet.has(id) || !c?.loaded) continue;
      await store.set(convKey(userId, id), snapshotConversation(c));
      if (generation !== this.sessionGeneration) return;
    }
    const prev = (await store.get<string[]>(convIndexKey(userId))) ?? [];
    const cached = new Set([...prev.filter((id) => keepSet.has(id)), ...dirty.filter((id) => keepSet.has(id) && this.state.conversations[id]?.loaded)]);
    for (const id of prev) if (!keepSet.has(id)) await store.del(convKey(userId, id));
    if (generation !== this.sessionGeneration) return;
    await store.set(convIndexKey(userId), [...cached]);
  }
  private async readBootCache(): Promise<CachedBoot | null> {
    try {
      const userId = await this.opts.storage.get<string>(LAST_USER_KEY);
      return usableBoot(userId ? await this.opts.storage.get<CachedBoot>(bootKey(userId)) : null, userId);
    } catch { return null; }
  }
  private async readConvCache(id: string): Promise<CachedConversation | null> {
    const userId = this.state.data?.me.id;
    if (!userId) return null;
    try { return usableConversation(await this.opts.storage.get<CachedConversation>(convKey(userId, id)), this.state.data?.conversations.find((c) => c.id === id)); } catch { return null; }
  }

  /** GET compartido: la misma ruta en vuelo (o respondida hace menos de 10 s) no sale otra vez. */
  private sharedGet<T>(path: string, ttl = SHARED_TTL_MS): Promise<T> {
    const generation = this.sessionGeneration;
    const hit = this.sharedGets.get(path);
    if (hit && hit.generation === generation && Date.now() - hit.at < ttl) return hit.promise as Promise<T>;
    const promise = this.request<T>(path);
    this.sharedGets.set(path, { generation, at: Date.now(), promise });
    promise.catch(() => { if (this.sharedGets.get(path)?.promise === promise) this.sharedGets.delete(path); });
    return promise;
  }

  /** Precarga en segundo plano: mensajes de las conversaciones con no leídos y las fijadas (máx. 8, de 2 en 2). */
  private prefetch() {
    const generation = this.sessionGeneration;
    whenIdle(() => {
      const data = this.state.data;
      if (!data || generation !== this.sessionGeneration) return;
      const ids = prefetchCandidates(data, (id) => !!this.state.conversations[id]?.loaded || !!this.state.conversations[id]?.loading);
      void runLimited(ids, PREFETCH_CONCURRENCY, async (id) => {
        if (generation !== this.sessionGeneration) return;
        await this.openConversation(id);
      });
    });
  }

  // ---------- HTTP ----------
  private url(path: string) { return `${this.opts.baseUrl}/api/v1${path}`; }

  /** Envíos y subidas en camino: cerrar la app ahora los cortaría (la de computador lo mira antes de actualizarse). */
  sending = 0;
  private async raw(path: string, init: RequestInit & { json?: unknown } = {}, auth = true): Promise<Response> {
    const headers: Record<string, string> = { 'x-tiecoms-client': this.opts.platform, 'x-tiecoms-contract': CONTRACT_VERSION };
    if (init.json !== undefined) headers['content-type'] = 'application/json';
    if (auth && this.accessToken) headers.authorization = `Bearer ${this.accessToken}`;
    const writes = (init.method ?? 'GET') !== 'GET' ? 1 : 0;
    this.sending += writes;
    try {
      return await fetch(this.url(path), {
        ...init,
        body: init.json !== undefined ? JSON.stringify(init.json) : init.body,
        headers: { ...headers, ...(init.headers as Record<string, string> | undefined) },
        credentials: 'include',
      });
    } finally { this.sending -= writes; }
  }

  private assertSession(generation: number) {
    if (generation !== this.sessionGeneration) throw new ApiRequestError(409, 'session_changed', 'La sesión cambió. Vuelve a intentarlo en la cuenta actual.');
  }

  async request<T>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
    const generation = this.sessionGeneration;
    const privacy = waRequestScopes(path, init.json);
    const privacyIdentity = privacy?.global ? String(this.waPrivacyEpoch) : privacy?.scopes.map((s) => this.getWaPrivacyIdentity(s.accountId, s.jid)).join('|');
    const assertPrivacy = () => {
      const current = privacy?.global ? String(this.waPrivacyEpoch) : privacy?.scopes.map((s) => this.getWaPrivacyIdentity(s.accountId, s.jid)).join('|');
      if (privacyIdentity !== current) throw new ApiRequestError(409, 'wa_privacy_changed', 'Cambió la privacidad de WhatsApp. Vuelve a abrir el chat.');
      if (privacy?.scopes.some((s) => s.jid && !this.isWaChatVisible(s.accountId, s.jid))) throw new ApiRequestError(404, 'wa_private', 'Chat de WhatsApp no disponible.');
    };
    assertPrivacy();
    // La vista en caché ya puede pedir temas, eventos y mensajes. Reutilizar
    // el refresh de arranque evita una ronda de 401 y reenvíos por cada recurso.
    if (!this.accessToken && this.state.data && this.refreshing) {
      const ready = await this.refreshing;
      this.assertSession(generation);
      if (!ready) throw new ApiRequestError(this.refreshNetworkError ? 503 : 401, 'session_unavailable', 'No se pudo reanudar la sesión.');
    }
    if (this.accessToken && Date.now() > this.accessExp - 30_000) await this.refresh();
    this.assertSession(generation);
    assertPrivacy();
    let res = await this.raw(path, init);
    this.assertSession(generation);
    assertPrivacy();
    let refreshed: boolean | null = null;
    if (res.status === 401 && (refreshed = await this.refresh())) {
      this.assertSession(generation);
      assertPrivacy();
      res = await this.raw(path, init);
    }
    this.assertSession(generation);
    assertPrivacy();
    // Solo se cierra la sesión si el servidor rechazó el propio refresh. Con el refresh aceptado, un 401 de una sola
    // ruta (p. ej. una credencial de Apple inválida) no es la sesión; y un refresh que falló por red, timeout o
    // 5xx (502 mientras se reinicia el API en un despliegue) tampoco: se conserva todo y se reintenta después.
    if (res.status === 401) {
      if (refreshed === false && !this.refreshNetworkError) await this.handleSignedOut();
      throw refreshed === false && this.refreshNetworkError ? new ApiRequestError(503, 'session_retry', 'No hay conexión con el servidor. Reintentando…') : await parseError(res);
    }
    if (!res.ok) {
      if (res.status === 404) for (const scope of privacy?.scopes ?? []) if (scope.jid) this.invalidateWaPrivacy({ type: 'wa.privacy', accountId: scope.accountId, jids: [scope.jid] });
      throw await parseError(res);
    }
    const result = await res.json() as T;
    this.assertSession(generation);
    assertPrivacy();
    this.acceptWaResponse(path, result);
    return result;
  }

  private acceptWaResponse(path: string, result: unknown) {
    const pathname = new URL(path, 'http://client.invalid').pathname;
    const response = result as { accounts?: import('@tiecoms/contracts').WaAccountDTO[]; chats?: import('@tiecoms/contracts').WaChatDTO[] };
    if (pathname === '/whatsapp/accounts' && Array.isArray(response.accounts)) {
      const present = new Set(response.accounts.map((account) => account.id));
      const known = new Set([...Object.keys(this.state.waPrivacy ?? {}), ...(this.state.data?.waInbox ?? []).map((chat) => chat.accountId)]);
      for (const accountId of known) if (!present.has(accountId) && this.state.waPrivacy?.[accountId]?.ready !== false) this.invalidateWaPrivacy({ type: 'wa.privacy', accountId, reset: true });
      for (const account of response.accounts) {
        if (account.privacyReady === false && this.state.waPrivacy?.[account.id]?.ready !== false) this.invalidateWaPrivacy({ type: 'wa.privacy', accountId: account.id, reset: true });
        else if (account.privacyReady === true && this.state.waPrivacy?.[account.id]?.ready !== true) {
          const previous = this.state.waPrivacy?.[account.id] ?? { epoch: 0, blockedJids: [] };
          this.set({ waPrivacy: { ...this.state.waPrivacy, [account.id]: { ...previous, ready: true } } });
        }
      }
    }
    // Only a fresh authoritative list may restore an explicitly unblocked chat.
    if (pathname === '/whatsapp/chats' && Array.isArray(response.chats)) {
      this.authorizeWaChats(response.chats);
      response.chats = response.chats.filter((chat) => this.isWaChatVisible(chat.accountId, chat.jid));
    }
    // Lo de una persona, un grupo o una relación: la misma regla. El servidor solo manda lo visible en este momento.
    if (/^\/whatsapp\/with\/(?:person|chat)\/[^/]+$|^\/whatsapp\/with\/many$/.test(pathname)) this.acceptWaAround(result as import('@tiecoms/contracts').WaWithDTO & Partial<Pick<import('@tiecoms/contracts').WaAroundDTO, 'people' | 'maybe' | 'outside'>>);
  }
  private acceptWaAround(r: import('@tiecoms/contracts').WaWithDTO & Partial<Pick<import('@tiecoms/contracts').WaAroundDTO, 'people' | 'maybe' | 'outside'>>) {
    if (!Array.isArray(r?.accounts)) return;
    for (const a of r.accounts) {
      const known = this.state.waPrivacy?.[a.id];
      if (!a.ready && known?.ready !== false) this.invalidateWaPrivacy({ type: 'wa.privacy', accountId: a.id, reset: true });
      else if (a.ready && known?.ready === false) this.set({ waPrivacy: { ...this.state.waPrivacy, [a.id]: { ...known, ready: true } } });
    }
    const see = (x: { accountId: string; jid: string } | null) => !!x && this.isWaChatVisible(x.accountId, x.jid);
    this.authorizeWaChats([...(r.chats ?? []), ...(r.groups ?? []), ...(r.outside ?? []), ...(r.maybe ?? [])]);
    r.chats = (r.chats ?? []).filter(see); r.groups = (r.groups ?? []).filter(see);
    if (r.outside) r.outside = r.outside.filter(see);
    if (r.maybe) r.maybe = r.maybe.filter(see);
    if (r.people) r.people = r.people.map((p) => ({ ...p, chat: see(p.chat) ? p.chat : null, said: see(p.said) ? p.said : null }));
  }
  private authorizeWaChats(chats: readonly { accountId: string; jid: string }[]) {
    const privacy = { ...this.state.waPrivacy }; let changed = false;
    for (const chat of chats) {
      const previous = privacy[chat.accountId];
      if (!previous || previous.ready === false || !previous.blockedJids.includes(chat.jid)) continue;
      privacy[chat.accountId] = { ...previous, blockedJids: previous.blockedJids.filter((jid) => jid !== chat.jid) }; changed = true;
    }
    if (changed) this.set({ waPrivacy: privacy });
  }

  // ---------- Sesión ----------
  private async device(): Promise<DeviceInfo> {
    if (!this.deviceId) {
      this.deviceId = (await this.opts.storage.get<string>('device:id')) ?? uid();
      await this.opts.storage.set('device:id', this.deviceId);
    }
    return { deviceId: this.deviceId, name: this.opts.deviceName, platform: this.opts.platform, contract: CONTRACT_VERSION };
  }

  private async applyAuth(r: AuthResult) {
    this.accessToken = r.accessToken;
    this.accessExp = Date.parse(r.accessExpiresAt);
    if (r.refreshToken && this.opts.secrets) {
      this.refreshMemo = r.refreshToken;
      await this.opts.secrets.set(r.refreshToken);
    }
  }

  /** Arranque: intenta reanudar la sesión guardada. */
  async start(): Promise<void> {
    this.set({ status: 'loading' });
    this.watchWindow();
    const generation = this.sessionGeneration;
    // Pinta de inmediato con lo último que se vio en este dispositivo; el bootstrap real lo reemplaza enseguida.
    const cached = await this.readBootCache();
    if (generation !== this.sessionGeneration) return;
    const restoring = this.refresh();
    if (cached) { this.learnQuiet(cached.data.conversations); this.set({ status: 'ready', data: { ...cached.data, waInbox: [] } }); }
    const refreshed = await restoring;
    if (generation !== this.sessionGeneration) return;
    if (refreshed) {
      try { await this.afterLogin(); } catch (e) {
        // Sin red a mitad del arranque: se sigue con la caché y se completa al volver la conexión.
        if (!(cached && generation === this.sessionGeneration && e instanceof TypeError)) throw e;
        this.needsLogin = true;
      }
    } else if (cached && this.refreshNetworkError && generation === this.sessionGeneration) {
      this.needsLogin = true;
      this.set({ connection: 'offline' });
    } else if (this.refreshNetworkError) {
      // Sin caché y con un fallo transitorio (sin red, 502 de un despliegue): antes caía en «anonymous» y se veía la
      // pantalla de entrar. La sesión sigue guardada: se reintenta con espera creciente hasta que el servidor responda.
      this.set({ connection: 'offline' });
      void this.retryStart(generation);
    } else {
      if (cached) await this.handleSignedOut();
      this.set({ status: 'anonymous' });
    }
  }
  /** Volver a la red o a la pestaña. Mientras no haya sesión no hace nada. */
  private watchWindow() {
    if (typeof window === 'undefined') return;
    window.addEventListener('online', () => this.resync());
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') { this.hiddenAt = Date.now(); this.flushReads(); this.flushPersist(); return; }
      const away = this.hiddenAt ? Date.now() - this.hiddenAt : Infinity;
      this.hiddenAt = 0;
      // Con el socket conectado los eventos siguieron llegando: un cambio de pestaña corto no necesita el
      // snapshot completo (era la causa de repintar toda la app y recargar WhatsApp en cada vuelta).
      if (this.state.connection === 'online' && away < RESYNC_AFTER_HIDDEN_MS) { this.scheduleFlush(0); return; }
      void this.resync();
    });
  }

  async login(email: string, password: string) {
    const generation = ++this.sessionGeneration;
    this.refreshing = null;
    const res = await this.raw('/auth/login', { method: 'POST', json: { email, password, device: await this.device() } }, false);
    if (!res.ok) throw await parseError(res);
    await this.enter(await res.json(), generation);
  }

  /**
   * Entra con lo que contestó el servidor. El enlace de un correo también se abre donde ya hay una sesión: si era de otra persona se
   * cierra entera; si era la misma, el servidor acaba de cortar esa conexión y no vuelve sola.
   */
  private async enter(auth: AuthResult, generation: number) {
    this.assertSession(generation);
    const before = this.state.data?.me.id;
    if (before && before !== auth.user.id) {
      const closing = this.handleSignedOut();
      generation = this.sessionGeneration;
      await closing;
      this.assertSession(generation);
    } else if (this.socket) {
      this.socket.removeAllListeners();
      this.socket.disconnect();
      this.socket = null;
    }
    await this.applyAuth(auth);
    this.assertSession(generation);
    await this.afterLogin();
  }

  /** `confirmKey`: algo al azar que guarda esta app; con eso, al confirmar el correo aquí mismo no hay que volver a escribir la contraseña. */
  async signup(input: { name: string; email: string; password: string; orgName?: string; orgInviteToken?: string; title?: string; next?: string; confirmKey?: string }) {
    const generation = ++this.sessionGeneration;
    this.refreshing = null;
    const res = await this.raw('/auth/signup', { method: 'POST', json: { ...input, device: await this.device() } }, false);
    if (!res.ok) throw await parseError(res);
    await this.enter(await res.json(), generation);
  }

  /** Qué hace falta para abrir una cuenta (sin sesión). null: el servidor aún no lo dice. */
  async signupOptions(): Promise<SignupOptionsDTO | null> {
    const res = await this.raw('/auth/signup/options', {}, false);
    if (res.status === 404) return null;
    if (!res.ok) throw await parseError(res);
    return (await res.json()) as SignupOptionsDTO;
  }

  /** Registro con correo corporativo: a qué empresa entra quien abre el enlace del correo (docs/REGISTRO.md). */
  async previewSignupConfirmation(token: string) {
    const res = await this.raw(`/auth/signup/confirm/${encodeURIComponent(token)}`, {}, false);
    if (!res.ok) throw await parseError(res);
    return (await res.json()) as SignupConfirmPreviewDTO;
  }

  /**
   * Confirma el correo: crea la cuenta y deja la sesión iniciada. `join`: entrar con la empresa por la que pregunta la vista previa; sin él, a su nombre
   * o abre la suya. `key`: lo que guardó esta app al crear la cuenta; sin eso, `password`: con la que va a entrar.
   */
  async confirmSignup(token: string, { join, key, password }: { join?: boolean; key?: string; password?: string } = {}) {
    const generation = ++this.sessionGeneration;
    this.refreshing = null;
    const res = await this.raw('/auth/signup/confirm', { method: 'POST', json: { token, device: await this.device(), ...(join ? { join } : {}), ...(password ? { password } : key ? { key } : {}) } }, false);
    if (!res.ok) throw await parseError(res);
    const auth: AuthResult = await res.json();
    await this.enter(auth, generation);
    /** Si venía del enlace de un grupo, la ruta de ese grupo. */
    return { next: auth.next ?? null };
  }

  /** Olvidé mi contraseña: pide el correo con el enlace. El servidor contesta igual haya o no una cuenta. */
  async passwordForgot(email: string, lang: 'es' | 'en') {
    const res = await this.raw('/auth/password/forgot', { method: 'POST', json: { email, lang } }, false);
    if (!res.ok) throw await parseError(res);
  }

  /** De quién es ese enlace, a medio tapar. */
  async previewPasswordReset(token: string) {
    const res = await this.raw(`/auth/password/reset/${encodeURIComponent(token)}`, {}, false);
    if (!res.ok) throw await parseError(res);
    return (await res.json()) as PasswordResetPreviewDTO;
  }

  /** Cambia la contraseña con ese enlace y entra: las demás sesiones de la persona quedan cerradas. */
  async resetPassword(token: string, password: string) {
    const generation = ++this.sessionGeneration;
    this.refreshing = null;
    const res = await this.raw('/auth/password/reset', { method: 'POST', json: { token, password, device: await this.device() } }, false);
    if (!res.ok) throw await parseError(res);
    await this.enter(await res.json(), generation);
  }

  /**
   * URL para entrar con Google o Microsoft. Se abre en el navegador (en apps, el del
   * sistema); el verifier PKCE queda guardado hasta que vuelva el código.
   */
  async ssoStartUrl(provider: 'google' | 'microsoft', opts: { orgInviteToken?: string; orgName?: string; next?: string; redirectScheme?: 'chaggu' } = {}) {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    const verifier = base64url(bytes);
    const challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
    await this.opts.storage.set('sso:verifier', verifier);
    const q = new URLSearchParams({ platform: this.opts.platform, code_challenge: challenge, code_challenge_method: 'S256' });
    if (opts.orgInviteToken) q.set('org', opts.orgInviteToken);
    if (opts.orgName) q.set('org_name', opts.orgName);
    if (opts.next) q.set('next', opts.next);
    if (opts.redirectScheme) q.set('redirect_scheme', opts.redirectScheme);
    return `${this.url(`/auth/${provider}/start`)}?${q}`;
  }

  /** Canjea el código que devolvió el servidor tras Google/Microsoft. */
  async ssoComplete(code: string) {
    const generation = ++this.sessionGeneration;
    this.refreshing = null;
    const codeVerifier = await this.opts.storage.get<string>('sso:verifier');
    await this.opts.storage.del('sso:verifier');
    if (!codeVerifier) throw Object.assign(new Error('Vuelve a iniciar sesión desde esta app.'), { code: 'sso_state' });
    const res = await this.raw('/auth/sso/exchange', { method: 'POST', json: { code, codeVerifier, device: await this.device() } }, false);
    if (!res.ok) throw await parseError(res);
    const auth: AuthResult = await res.json();
    await this.enter(auth, generation);
    /** Algo que hay que decirle una vez a quien entró. */
    return { notice: auth.notice ?? null };
  }

  /**
   * Refresco con vuelo único; en navegador se serializa entre pestañas con Web Locks.
   * true = sesión renovada. false + `refreshNetworkError` = fallo transitorio (la sesión sigue: no cerrar).
   * false sin `refreshNetworkError` = el servidor rechazó el refresh (400/401/403): la sesión terminó.
   */
  private refresh(): Promise<boolean> {
    if (this.refreshing) return this.refreshing;
    const generation = this.sessionGeneration;
    const run = async () => {
      for (let attempt = 0; ; attempt++) {
        let stored: string | null | undefined;
        try { stored = this.opts.secrets ? (this.refreshMemo ?? await this.opts.secrets.get()) : undefined; }
        catch { this.refreshNetworkError = true; return false; } // Llavero sin responder: no es una sesión cerrada
        if (this.opts.secrets && !stored) { this.refreshNetworkError = false; return false; }
        const res = await this.raw('/auth/refresh', { method: 'POST', json: stored ? { refreshToken: stored } : {} }, false).catch(() => null);
        if (generation !== this.sessionGeneration) return false;
        if (res?.ok) {
          const auth = await res.json().catch(() => null);
          if (generation !== this.sessionGeneration) return false;
          if (auth?.accessToken) {
            this.refreshNetworkError = false;
            const mine = this.state.data?.me.id;
            if (mine && auth.user?.id && auth.user.id !== mine) { await this.otherAccount(auth); return false; }
            await this.applyAuth(auth);
            return generation === this.sessionGeneration;
          }
        } else if (res && isRefreshRejected(res.status)) {
          this.refreshNetworkError = false;
          this.accessToken = null;
          return false;
        }
        // Transitorio (sin red, timeout, 5xx, 429, cuerpo ilegible). Si el servidor alcanzó a rotar y la respuesta se
        // perdió, reintentar pronto con el MISMO refresh devuelve el mismo par (ventana de gracia del API).
        this.refreshNetworkError = true;
        if (attempt >= REFRESH_RETRY_MS.length) return false;
        await new Promise((r) => setTimeout(r, REFRESH_RETRY_MS[attempt]));
        if (generation !== this.sessionGeneration) return false;
      }
    };
    const locks = (globalThis.navigator as any)?.locks;
    const pending = (locks ? locks.request('tiecoms-refresh', run) : run()).finally(() => { if (this.refreshing === pending) this.refreshing = null; });
    this.refreshing = pending;
    return pending;
  }

  /** Arranque sin caché con el servidor inalcanzable: reintenta el refresh (2 s, 4 s … 30 s) sin perder la sesión. */
  private async retryStart(generation: number) {
    for (let wait = 2000; generation === this.sessionGeneration; wait = Math.min(wait * 2, 30_000)) {
      await new Promise((r) => setTimeout(r, wait));
      if (generation !== this.sessionGeneration || this.state.status !== 'loading') return;
      if (await this.refresh()) {
        if (generation !== this.sessionGeneration) return;
        try { await this.afterLogin(); } catch { this.needsLogin = true; }
        return;
      }
      if (generation !== this.sessionGeneration) return;
      if (!this.refreshNetworkError) { this.set({ status: 'anonymous' }); return; }
    }
  }

  async logout() {
    // Capture this session's token before clearing it; late responses cannot restore its state.
    const logout = this.raw('/auth/logout', { method: 'POST', json: {} }).catch(() => null);
    await this.handleSignedOut();
    await logout;
  }

  private async handleSignedOut() {
    const userId = this.state.data?.me.id;
    this.forget('anonymous');
    await this.opts.secrets?.set(null);
    if (userId) await this.wipe(userId);
  }

  /**
   * La cookie de la sesión es de todo el navegador. Si en otra pestaña salió esta persona y entró otra, lo que se escribiera aquí
   * saldría firmado por la otra: esta pestaña se cierra y lo dice. Lo que no alcanzó a salir queda guardado para su dueño.
   */
  private async otherAccount(auth: AuthResult) {
    const me = this.state.data!.me.id, mine = this.state.pending, settled = this.settled;
    // Recién abierta solo mostraba lo último de este dispositivo: nadie la estaba usando, y sigue con la cuenta de ahora.
    const opening = !this.confirmed && !this.needsLogin;
    if (!opening) this.opts.onNotice?.({ kind: 'otherAccount', name: auth.user.name, unsent: mine.filter((p) => p.status !== 'failed').length });
    this.forget(opening ? 'loading' : 'anonymous');
    const generation = this.sessionGeneration;
    const left = joinOutbox(await this.opts.storage.get<PendingMessage[]>(outboxKey(me)).catch(() => undefined), mine, settled);
    await this.wipe(me);
    if (left.length) await this.opts.storage.set(outboxKey(me), left);
    if (!opening || generation !== this.sessionGeneration) return;
    await this.applyAuth(auth);
    void this.afterLogin().catch(() => { if (generation === this.sessionGeneration) void this.retryStart(generation); });
  }

  /** Lo de la cuenta sale de la memoria. */
  private forget(status: 'anonymous' | 'loading') {
    ++this.sessionGeneration;
    this.refreshing = null;
    this.refreshMemo = null;
    this.issueHiddenAt.clear(); this.issueHiddenRevision = 0;
    this.waPrivacyEpoch = 0; this.waResetEpoch.clear(); this.waJidEpoch.clear();
    this.socket?.removeAllListeners();
    this.socket?.disconnect();
    this.socket = null;
    this.accessToken = null;
    if (this.bootstrapTimer) clearTimeout(this.bootstrapTimer);
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.bootstrapTimer = null; this.flushTimer = null;
    for (const id of this.pendingReads.keys()) this.cancelRead(id);
    this.unreadHolds.clear();
    this.seenAheadByConv.clear(); this.quiet.clear();
    if (this.persistTimer) clearTimeout(this.persistTimer);
    this.persistTimer = null; this.bootDirty = false; this.dirtyConvs.clear(); this.sharedGets.clear(); this.needsLogin = false; this.confirmed = false; this.lastBootstrapAt = 0;
    this.settled = new Set(); this.aliasDay.clear();
    this.state = { status, connection: 'offline', data: null, conversations: {}, pending: [], typing: {}, issues: {}, taskInbox: [], pins: {}, topics: {}, reminders: [], scheduled: [], events: {}, mails: {}, waRevision: 0, driveRevision: 0, calls: {}, saved: null, companies: {}, communities: {}, anonRevision: {}, anonMe: {}, boards: {}, stores: {} };
    this.listeners.forEach((l) => l());
  }
  /** Y del dispositivo. */
  private async wipe(userId: string) {
    await this.opts.storage.clearPrefix(`u:${userId}:`);
    if ((await this.opts.storage.get<string>(LAST_USER_KEY).catch(() => undefined)) === userId) await this.opts.storage.del(LAST_USER_KEY);
  }

  private async afterLogin() {
    const generation = this.sessionGeneration;
    await this.loadBootstrap();
    this.assertSession(generation);
    await this.takeOutbox(true);
    this.assertSession(generation);
    this.set({ status: 'ready' });
    this.needsLogin = false; this.confirmed = true;
    await this.device(); // deviceKey de las llamadas (1.7.1) disponible de forma síncrona
    this.connect();
    this.scheduleFlush(0);
    // Lo no crítico, después de la primera pintura. Grupos muestra los asuntos abiertos bajo cada grupo.
    whenIdle(() => {
      if (generation !== this.sessionGeneration) return;
      void this.loadReminders().catch(() => {});
      void this.loadScheduled().catch(() => {});
      void this.loadIssues({ open: true }).catch(() => {});
      void this.loadTaskInbox().catch(() => {});
      void this.loadSaved().catch(() => {});
      // Punto verde 📞 en la lista: qué conversaciones tienen una llamada en curso.
      if (this.state.data?.features?.calls) void this.loadActiveCalls().catch(() => {});
    });
    this.prefetch();
  }

  // ---------- Snapshot ----------
  async loadBootstrap() {
    const generation = this.sessionGeneration;
    const waEpoch = this.waPrivacyEpoch;
    const data = await this.request<BootstrapDTO>('/bootstrap');
    const dndLocalOnly = data.me.dndUntil === undefined;
    if (dndLocalOnly) {
      // Servidor anterior a «No molestar»: se usa lo guardado en este dispositivo.
      const local = await this.opts.storage.get<string | null>(`u:${data.me.id}:dnd`).catch(() => null);
      data.me.dndUntil = isActiveUntil(local) ? local : null;
    }
    this.assertSession(generation);
    this.learnQuiet(data.conversations);
    for (const c of data.conversations) if (c.quietSeqs?.length) c.unread = Math.max(0, c.unread - c.quietSeqs.length);
    // A socket update can arrive while the snapshot is in flight. Preserve its
    // newer cursor, including intentional unread, without retaining lost access.
    if (this.state.data?.me.id === data.me.id) {
      const current = new Map(this.state.data.conversations.map((c) => [c.id, c]));
      data.conversations = data.conversations.map((c) => {
        const local = current.get(c.id);
        if (!local) return c;
        // Un mensaje recibido por socket mientras se descargaba la lista sigue
        // pendiente aunque el snapshot aún no lo incluya. Nunca recuperar un chat revocado.
        if (local.lastMessageSeq > c.lastMessageSeq && c.historyFromSeq === local.historyFromSeq) {
          c = { ...c, lastMessageSeq: local.lastMessageSeq, lastMessageAt: local.lastMessageAt,
            lastMessagePreview: local.lastMessagePreview, lastHumanPreview: local.lastHumanPreview,
            lastEventSeq: Math.max(c.lastEventSeq, local.lastEventSeq),
            unread: this.unreadAfter(c.id, local.lastMessageSeq, c.lastReadSeq, c.historyFromSeq) };
        }
        if ((local.readRevision ?? 0) > (c.readRevision ?? 0)) {
          c = { ...c, lastReadSeq: local.lastReadSeq, readRevision: local.readRevision,
            unreadMentions: local.unreadMentions,
            unread: this.unreadAfter(c.id, c.lastMessageSeq, local.lastReadSeq, c.historyFromSeq) };
        } else {
          const pending = this.pendingReads.get(c.id);
          const confirmed = pending?.confirmed ?? local.lastReadSeq;
          if (c.lastReadSeq < confirmed && (c.readRevision ?? 0) > (local.readRevision ?? 0)) {
            this.holdUnread(c.id);
          } else if (pending && c.lastReadSeq >= pending.seq) {
            this.cancelRead(c.id);
          } else if (pending) {
            pending.confirmed = Math.max(confirmed, c.lastReadSeq);
            c = { ...c, lastReadSeq: pending.seq, unreadMentions: pending.seq >= c.lastMessageSeq ? 0 : c.unreadMentions };
          }
        }
        // Lo ya visto por delante del cursor sigue sin contar tras un bootstrap de la misma sesión.
        const unread = Math.min(c.unread, this.unreadAfter(c.id, c.lastMessageSeq, c.lastReadSeq, c.historyFromSeq));
        return unread === c.unread ? c : { ...c, unread };
      });
    }
    const allowed = new Set(data.conversations.map((c) => c.id));
    for (const id of this.pendingReads.keys()) {
      if (!allowed.has(id) || this.state.data?.me.id !== data.me.id) this.cancelRead(id);
    }
    this.lastBootstrapAt = Date.now();
    if (waEpoch === this.waPrivacyEpoch) this.authorizeWaChats(data.waInbox ?? []);
    data.waInbox = (data.waInbox ?? []).filter((chat) => this.isWaChatVisible(chat.accountId, chat.jid));
    // No exponer ni repintar un estado intermedio con conversaciones revocadas.
    const kept: Record<string, ConversationState> = {};
    for (const [id, s] of Object.entries(this.state.conversations)) if (allowed.has(id)) kept[id] = s;
    this.set({ data, dndLocalOnly, conversations: kept });
    if (data.myActiveCall) this.putCall(data.myActiveCall);
    this.bootDirty = true; this.schedulePersist();
    return data;
  }

  private scheduleBootstrap() {
    if (this.bootstrapTimer) return;
    this.bootstrapTimer = setTimeout(() => { this.bootstrapTimer = null; void this.loadBootstrap().catch(() => {}); }, 250);
  }

  // ---------- Tiempo real ----------
  private connect() {
    if (this.socket) return;
    const s = io(this.opts.baseUrl || undefined, {
      path: '/api/socket.io',
      transports: ['websocket', 'polling'],
      auth: (cb) => {
        void (async () => {
          if (!this.accessToken || Date.now() > this.accessExp - 30_000) await this.refresh();
          cb({ token: this.accessToken, focused: this.focused, alerts: this.alerts });
        })();
      },
      reconnectionDelay: 500,
      reconnectionDelayMax: 8000,
      randomizationFactor: 0.5,
    });
    this.socket = s;
    this.set({ connection: 'connecting' });
    // Sin red, o si el servidor se reinicia, socket.io reintenta solo; si el servidor me sacó o no me dejó entrar, no. Se vuelve con espera creciente.
    let cuts = 0;
    const again = () => { setTimeout(() => { if (this.socket === s) s.connect(); }, Math.min(30_000, 1000 * 2 ** cuts++) * (0.5 + Math.random())); };
    s.on('ready', () => {
      cuts = 0;
      this.set({ connection: 'online' });
      void this.resync();
    });
    s.on('disconnect', (why) => {
      this.set({ connection: 'offline' });
      // Corta cuando esta sesión se cerró: en otra pestaña salí, o entró otra cuenta. Al volver se sabe cuál de las dos fue.
      if (why === 'io server disconnect') again();
    });
    s.on('connect_error', async (err) => {
      this.set({ connection: 'offline' });
      if (err.message !== 'unauthorized') return;
      const renewed = await this.refresh();
      if (this.socket !== s) return;
      // Igual que en request(): un refresh que falló por red o 5xx no cierra la sesión.
      if (renewed || this.refreshNetworkError) again(); else await this.handleSignedOut();
    });
    s.on('devices', (e: { desktop?: boolean; webFocused?: boolean }) => this.opts.onNotice?.({ kind: 'devices', desktop: !!e?.desktop, webFocused: !!e?.webFocused }));
    s.on(SOCKET_EVENTS.conversationEvent, (e: ConversationEvent) => this.onConversationEvent(e));
    s.on(SOCKET_EVENTS.accountEvent, (e: AccountEvent) => this.onAccountEvent(e));
    s.on(SOCKET_EVENTS.typing, (e: { conversationId: string; userId: string }) => {
      if (e.userId === this.state.data?.me.id) return;
      const now = Date.now();
      const list = (this.state.typing[e.conversationId] ?? []).filter((t) => t.until > now && t.userId !== e.userId);
      this.set({ typing: { ...this.state.typing, [e.conversationId]: [...list, { userId: e.userId, until: now + 4000 }] } });
    });
  }

  /** CH092: la ventana quedó a la vista (o dejó de estarlo). */
  setFocused(focused: boolean) {
    if (this.focused === focused) return;
    this.focused = focused;
    if (this.socket?.connected) this.socket.emit('presence.focus', { focused });
  }

  /** CH093: el sistema permite (o dejó de permitir) que este cliente muestre notificaciones. */
  setAlerts(alerts: boolean) {
    if (this.alerts === alerts) return;
    this.alerts = alerts;
    if (this.socket?.connected) this.socket.emit('presence.alerts', { alerts });
  }

  /** Tras reconectar o volver del segundo plano: snapshot + recuperación de huecos + cola. */
  async resync() {
    if (this.state.status !== 'ready') return;
    if (this.needsLogin) {
      // Se abrió sin red desde la caché: ahora sí se inicia la sesión.
      const generation = this.sessionGeneration;
      if (await this.refresh()) await this.afterLogin().catch(() => {});
      else if (!this.refreshNetworkError && generation === this.sessionGeneration) await this.handleSignedOut();
      return;
    }
    // Lo que se pidió hace nada (p. ej. el bootstrap de afterLogin y el «ready» del socket) no se repite.
    this.sharedGets.clear();
    this.set({ waRevision:this.state.waRevision+1 });
    try {
      if (Date.now() - this.lastBootstrapAt > 5000) await this.loadBootstrap();
      for (const c of this.state.data?.conversations ?? []) {
        const local = this.state.conversations[c.id];
        if (local?.loaded && c.lastEventSeq > local.lastEventSeq) void this.catchUp(c.id);
      }
    } catch {}
    await this.takeOutbox().catch(() => {});
    // Volvió la conexión: lo que esperaba su reintento sale ya.
    if (this.state.pending.some((p) => p.status === 'pending' && p.nextAttemptAt)) this.set({ pending: this.state.pending.map((p) => (p.status === 'pending' ? { ...p, nextAttemptAt: 0 } : p)) });
    this.scheduleFlush(0);
  }

  private onAccountEvent(e: AccountEvent) {
    if (e.type === 'scope.changed') { this.scheduleBootstrap(); void this.loadIssues({ open: true }).catch(() => {}); }
    if (e.type === 'prefs.updated') this.scheduleBootstrap();
    if (e.type === 'me.dnd') this.patchMe({ dndUntil: e.dndUntil });
    if (e.type === 'person.availability') {
      const d=this.state.data;
      if (d) {
        const current=e.userId===d.me.id ? d.me.availability : d.people.find((p)=>p.id===e.userId)?.availability;
        if (!current || e.availability.revision>=current.revision) this.set({data:{...d,me:e.userId===d.me.id ? {...d.me,availability:e.availability} : d.me,people:d.people.map((p)=>p.id===e.userId ? {...p,availability:e.availability} : p)}});
      }
    }
    // Asuntos restringidos ('org' o 'private') llegan por la cuenta, no por la conversación.
    if (e.type === 'issue.updated') { this.putIssues([e.issue]); this.recountIssues(e.issue.conversationId); }
    if (e.type === 'issue.personal') this.putIssues([e.issue]);
    if (e.type === 'issue.inbox') {
      if (e.issue) this.putIssues([e.issue]);
      this.set({ taskInbox: [e.item, ...this.state.taskInbox.filter((x) => x.issueId !== e.item.issueId)] });
      if (!dndActive(this.state)) this.opts.onNotice?.({ kind: 'taskInbox', item: e.item, issue: e.issue });
    }
    if (e.type === 'issue.inbox_seen') {
      const ids = e.issueIds ? new Set(e.issueIds) : null;
      this.set({ taskInbox: ids ? this.state.taskInbox.filter((x) => !ids.has(x.issueId)) : [] });
    }
    if (e.type === 'issue.hidden') {
      this.issueHiddenAt.set(e.issueId, ++this.issueHiddenRevision);
      const next = { ...this.state.issues }; delete next[e.issueId];
      this.set({ issues: next, taskInbox: this.state.taskInbox.filter((x) => x.issueId !== e.issueId) }); this.recountIssues(e.conversationId || null);
    }
    if (e.type === 'me.sleep') this.patchMe({ sleep: e.sleep });
    if (e.type === 'call.updated') this.putCall(e.call);
    // Número rojo de Llamadas (perdidas sin ver); 0 cuando las vi en otro dispositivo.
    if (e.type === 'calls.missed' && this.state.data) this.set({ data: { ...this.state.data, missedCalls: e.missedCalls } });
    if (e.type === 'call.processing' || e.type === 'call.transcript') this.opts.onNotice?.({ kind: 'callTranscript', event: e });
    if (e.type === 'call.answered' && e.deviceKey !== this.deviceKey) this.opts.onNotice?.({ kind: 'callHandled', callId: e.callId, how: 'answered', label: e.label });
    if (e.type === 'call.declined') this.opts.onNotice?.({ kind: 'callHandled', callId: e.callId, how: 'declined' });
    if (e.type === 'call.ringing') {
      this.putCall(e.call);
      if (!dndActive(this.state)) this.opts.onNotice?.({ kind: 'callRinging', call: e.call, callerName: e.callerName, conversationTitle: e.conversationTitle });
    }
    if (e.type === 'reminders.changed') void this.loadReminders().catch(() => {});
    if (e.type === 'scheduled.updated') this.putScheduled(e.scheduled);
    if (e.type === 'whatsapp.updated' || e.type === 'wa.drafts') this.set({ waRevision: this.state.waRevision + 1 });
    if (e.type === 'wa.privacy') this.invalidateWaPrivacy(e);
    // WhatsApp en la bandeja: la fila se reemplaza al vuelo (se movió, fijó, sacó o le entró un mensaje).
    if (e.type === 'wa.inbox') this.putWaInbox(e.chat);
    if (e.type === 'drive.updated') this.set({ driveRevision: this.state.driveRevision + 1 });
    if (e.type === 'reminder.due') {
      this.set({ reminders: [...this.state.reminders.filter((r) => r.id !== e.reminder.id), e.reminder].sort((a, b) => a.remindAt.localeCompare(b.remindAt)) });
      this.opts.onNotice?.({ kind: 'reminder', reminder: e.reminder });
    }
    if (e.type === 'event.soon') {
      this.putEvents([e.event]);
      this.opts.onNotice?.({ kind: 'eventSoon', event: e.event, minutes: e.minutes });
    }
    if (e.type === 'saved.updated') void this.loadSaved().catch(() => {});
    if (e.type === 'ask.updated') this.applyAsks(e.conversationId, e.asks);
    if (e.type === 'poll.voted') void this.votedElsewhere(e.conversationId, e.messageId, e.optionIds);
    if (e.type === 'community.updated') this.communityChanged(e.communityId);
    if (e.type === 'anon.updated') this.anonChanged(e);
    if (e.type === 'board.updated') this.boardChanged(e);
    if (e.type === 'store.updated') this.storeChanged(e.communityId, !!e.seats);
    if (e.type === 'read.updated') {
      if (e.readRevision === undefined) this.scheduleBootstrap();
      else {
        this.applyConfirmedRead(e.conversationId, e.seq, e.readRevision, e.unreadMentions);
      }
    }
  }

  private onConversationEvent(e: ConversationEvent) {
    const local = this.state.conversations[e.conversationId];
    const meta = this.state.data?.conversations.find((c) => c.id === e.conversationId);
    if (!meta) { this.scheduleBootstrap(); return; }
    // Los asuntos se actualizan aunque la conversación no esté abierta.
    if (e.type === 'issue.updated') { this.putIssues([e.issue]); this.recountIssues(e.conversationId); }
    if (e.type === 'pins.changed') this.set({ pins: { ...this.state.pins, [e.conversationId]: e.messageIds } });
    if (e.type === 'topics.changed') this.set({ topics: { ...this.state.topics, [e.conversationId]: e.topics } });
    if (e.type === 'calendar.updated') this.set({ events: { ...this.state.events, [e.event.id]: e.event } });
    // En vivo llega igual para todos: conservo mi respuesta programada (solo la ve quien la programó).
    if (e.type === 'mail.updated') this.putMail({ ...e.email, scheduledReply: e.email.status === 'scheduled' ? this.state.mails[e.email.id]?.scheduledReply ?? null : null, webLink: this.state.mails[e.email.id]?.webLink ?? null });
    if (e.type === 'call.updated') this.putCall(e.call);
    if (e.type === 'message.created' && e.message.seq > Math.max(meta.lastReadSeq, meta.lastMessageSeq) && e.message.authorId !== this.state.data?.me.id && !this.fromMyAlias(e.message) && e.message.kind === 'text' && !dndActive(this.state)) {
      const muted = isActiveUntil(meta.mutedUntil);
      const mentioned = mentionsUser(e.message, this.state.data?.me.id);
      const tell = () => this.opts.onNotice?.({ kind: 'message', conversationId: e.conversationId, message: e.message, mentioned, muted });
      if (!muted || (mentioned && !isMutedForever(meta.mutedUntil))) { if (e.message.anon) void this.unlessMine(e.message, tell); else tell(); }
    }
    if (e.type === 'message.created' && e.message.seq > meta.lastMessageSeq) {
      this.bumpMeta(e.message, local?.loaded ? undefined : e.eventSeq);
      if (this.fromMyAlias(e.message)) this.ownAnon(e.message);
      if (!local?.loaded) return;
    }
    if (!local?.loaded) {
      // Sin abrir el chat también cambian quiénes están, quién lo administra, sus roles y lo que dice la lista.
      if (e.eventSeq > meta.lastEventSeq) this.patchConversationMeta(e.conversationId, { lastEventSeq: e.eventSeq, ...(e.type === 'members.changed' ? membersPatch(e) : {}) });
      if (e.type === 'message.updated') this.patchPreviewIfLast(e.message);
      return;
    }
    if (e.eventSeq <= local.lastEventSeq) return; // duplicado de transporte
    if (e.eventSeq > local.lastEventSeq + 1) { void this.catchUp(e.conversationId); return; } // hueco
    this.applyEvent(e);
  }

  private bumpMeta(m: MessageDTO, eventSeq?: number) {
    const c = this.state.data?.conversations.find((x) => x.id === m.conversationId);
    if (!c || m.seq <= c.lastMessageSeq) return;
    const mine = m.authorId === this.state.data?.me.id;
    // Lo que envío yo desde aquí deja leído el chat, menos si lo marqué «no leído» a mano (igual que en el servidor); lo que
    // sale solo —programado, gg—, no.
    const typed = mine && !this.isUnreadHeld(c.id) && this.state.pending.some((p) => p.clientMessageId === m.clientMessageId);
    if (typed) this.cancelRead(c.id);
    if (isQuietNotice(m)) this.quiet.set(c.id, (this.quiet.get(c.id) ?? new Set()).add(m.seq));
    const lastReadSeq = typed || (mine && m.seq === c.lastMessageSeq + 1 && Math.max(c.lastReadSeq, c.historyFromSeq) >= c.lastMessageSeq) ? m.seq : c.lastReadSeq;
    const patch: Partial<ConversationDTO> = {
      ...(eventSeq !== undefined ? { lastEventSeq: Math.max(c.lastEventSeq, eventSeq) } : {}),
      lastMessageSeq: m.seq, lastMessageAt: m.createdAt, lastMessagePreview: m.viewOnce ? '①' : m.body.slice(0, 140), lastReadSeq,
      // La lista ordena y previsualiza por el último mensaje de una persona (activityOf): se actualiza aquí, no solo en
      // el bootstrap. Sin esto, escribirle a alguien no lo subía en «Recientes» hasta recargar (igual que Android).
      ...(m.kind === 'text' ? { lastHumanPreview: humanPreviewOf(m) } : {}),
      // La pestaña «Enlaces» suma los enlaces nuevos sin esperar otro bootstrap.
      ...(m.kind === 'text' && c.linkCount !== undefined ? { linkCount: c.linkCount + new Set(m.body.match(/\bhttps?:\/\/[^\s<>"'`]+/gi) ?? []).size } : {}),
      unread: this.unreadAfter(c.id, m.seq, lastReadSeq, c.historyFromSeq),
      ...(typed ? { unreadMentions: 0 } : {}),
    };
    // Un solo cambio de estado: actualiza la fila y reordena para que la conversación con actividad suba.
    const d = this.state.data!;
    const conversations = d.conversations.map((x) => (x.id === c.id ? { ...x, ...patch } : x))
      .sort((a, b) => (b.lastMessageAt ?? '').localeCompare(a.lastMessageAt ?? ''));
    this.set({ data: { ...d, conversations } });
    this.bootDirty = true; this.schedulePersist();
  }

  private applyEvent(e: ConversationEvent) {
    const local = this.state.conversations[e.conversationId]!;
    let messages = local.messages;
    if (e.type === 'message.updated') this.noticeReaction(local.messages.find((m) => m.id === e.message.id), e.message);
    if (e.type === 'message.created' || e.type === 'message.updated') messages = this.withMessage(messages, e.message);
    if (e.type === 'members.changed') {
      this.patchConversationMeta(e.conversationId, membersPatch(e));
      // El snapshot solo hace falta si entró alguien que no está en mi directorio. Antes lo pedían todos los
      // miembros del grupo a la vez en cada cambio, y en grupos grandes eso saturaba /bootstrap.
      const known = new Set(this.state.data?.people.map((p) => p.id));
      const me = this.state.data?.me.id;
      if (e.memberIds.some((id) => id !== me && !known.has(id))) this.scheduleBootstrap();
    }
    if (e.type === 'issue.updated') this.putIssues([e.issue]);
    if (e.type === 'message.updated') this.patchPreviewIfLast(e.message);
    this.setConv(e.conversationId, { messages, lastEventSeq: e.eventSeq });
    if (e.type === 'message.created') this.dropPending(e.message);
  }

  /** Pone al día una conversación pintada desde la caché. false = hay que pedir la página (cursor viejo o error). */
  private async catchUpFromCache(conversationId: string, generation: number, signal?: AbortSignal): Promise<boolean> {
    try {
      for (let guard = 0; guard < 25; guard++) {
        const local = this.state.conversations[conversationId];
        if (!local || generation !== this.sessionGeneration) return false;
        const page = await this.request<EventsPage>(`/conversations/${conversationId}/events?after=${local.lastEventSeq}&limit=200`, { signal });
        if (generation !== this.sessionGeneration || page.resetRequired) return false;
        for (const e of page.events) this.applyEvent(e);
        if (page.events.length < 200) return true;
      }
      return false;
    } catch (e: any) { if (e?.name === 'AbortError') throw e; return false; }
  }

  private async catchUp(conversationId: string) {
    if (this.catchingUp.has(conversationId)) return;
    this.catchingUp.add(conversationId);
    try {
      for (;;) {
        const local = this.state.conversations[conversationId];
        if (!local) return;
        const page = await this.request<EventsPage>(`/conversations/${conversationId}/events?after=${local.lastEventSeq}&limit=200`);
        if (page.resetRequired) { await this.openConversation(conversationId, true); return; }
        for (const e of page.events) this.applyEvent(e);
        if (!page.events.length || page.events.length < 200) return;
      }
    } catch {} finally { this.catchingUp.delete(conversationId); }
  }

  // ---------- Llamadas (Chime SDK) ----------
  private putCall(call: CallDTO) {
    const cur = this.state.calls[call.conversationId];
    // Una llamada terminada no pisa a otra más nueva que ya esté en curso.
    if (call.endedAt && cur && cur.id !== call.id) return;
    // El call.updated de la conversación no trae myDevices (solo el de mi cuenta): se conserva el último.
    const next = !call.myDevices && cur && cur.id === call.id && cur.myDevices ? { ...call, myDevices: cur.myDevices } : call;
    const value = call.endedAt ? null : next;
    // Sin cambios, no se avisa (evita repintar y volver a pedir lo que depende de las llamadas).
    if (cur !== undefined && JSON.stringify(cur) === JSON.stringify(value)) return;
    this.set({ calls: { ...this.state.calls, [call.conversationId]: value } });
  }
  /** El prefijo distingue los clientes que comparten la pista silenciable de la llamada. */
  async callDeviceKey() { await this.device(); return this.deviceKey || 'web'; }
  get deviceKey() {
    const suffix = this.deviceId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 8);
    return suffix && typeof MediaRecorder !== 'undefined' && typeof AudioContext !== 'undefined' ? SYNC_MIC_PREFIX + suffix : suffix;
  }
  /** Llamadas sin terminar de mis conversaciones (y a las que me agregaron), con título. */
  async loadActiveCalls(): Promise<ActiveCallDTO[]> {
    const r = await this.sharedGet<{ calls: ActiveCallDTO[] }>('/calls/active', 3000);
    for (const x of r.calls) this.putCall(x.call);
    return r.calls;
  }
  /** Rechazar en este dispositivo: todos los míos dejan de sonar (call.declined). */
  declineCall(callId: string) { return this.request<{ ok: true }>(`/calls/${callId}/decline`, { method: 'POST', json: {} }); }
  /** CH029: mi aviso de llamada entrante está sonando; quien llama pasa de «Llamando…» a «Sonando…». */
  ringingCall(callId: string) { return this.request<{ ok: true }>(`/calls/${callId}/ringing`, { method: 'POST', json: {} }); }
  async loadCall(conversationId: string) {
    const r = await this.request<{ call: CallDTO | null }>(`/conversations/${conversationId}/call`);
    this.set({ calls: { ...this.state.calls, [conversationId]: r.call } });
    return r.call;
  }
  /** Empieza o entra a la llamada de la conversación: devuelve lo que necesita el SDK. */
  async startCall(conversationId: string, kind: CallKind) {
    const r = await this.request<CallJoinDTO>(`/conversations/${conversationId}/call`, { method: 'POST', json: { kind, deviceKey: await this.callDeviceKey() } });
    this.putCall(r.call);
    return r;
  }
  async joinCall(callId: string) {
    const r = await this.request<CallJoinDTO>(`/calls/${callId}/join`, { method: 'POST', json: { deviceKey: await this.callDeviceKey() } });
    this.putCall(r.call);
    return r;
  }
  /** Suma personas a la llamada en curso (les suena aunque no estén en el chat). */
  async inviteToCall(callId: string, userIds: string[]) {
    const r = await this.request<{ call: CallDTO }>(`/calls/${callId}/invite`, { method: 'POST', json: { userIds } });
    this.putCall(r.call);
    return r.call;
  }
  // ---------- Salas abiertas y citas por enlace (docs/LLAMADAS.md › Salas, docs/CITAS.md) ----------
  async myRooms() { return (await this.request<{ rooms: RoomDTO[] }>('/rooms')).rooms; }
  createRoom(title = '') { return this.request<RoomDTO>('/rooms', { method: 'POST', json: { title } }); }
  deleteRoom(id: string) { return this.request<{ ok: true }>(`/rooms/${id}`, { method: 'DELETE' }); }
  /** Entra a mi sala desde la app (la abre si estaba vacía). */
  async enterRoom(id: string) {
    const r = await this.request<CallJoinDTO>(`/rooms/${id}/enter`, { method: 'POST', json: { deviceKey: await this.callDeviceKey() } });
    this.putCall(r.call);
    return r;
  }
  async bookingPages() { return (await this.request<{ pages: BookingPageDTO[] }>('/booking/pages')).pages; }
  createBookingPage(input: unknown) { return this.request<BookingPageDTO>('/booking/pages', { method: 'POST', json: input }); }
  updateBookingPage(id: string, patch: unknown) { return this.request<BookingPageDTO>(`/booking/pages/${id}`, { method: 'PATCH', json: patch }); }
  async bookings() { return (await this.request<{ bookings: BookingHostBookingDTO[] }>('/booking/bookings')).bookings; }
  cancelBooking(id: string) { return this.request<{ ok: true }>(`/booking/bookings/${id}/cancel`, { method: 'POST', json: {} }); }
  /** Enlace para que terceros entren sin cuenta (vale mientras la llamada siga abierta). */
  async createCallLink(callId: string) { return this.request<CallLinkDTO>(`/calls/${callId}/link`, { method: 'POST', json: {} }); }
  async revokeCallLinks(callId: string) { return this.request<{ ok: true }>(`/calls/${callId}/link`, { method: 'DELETE' }); }
  async callHeartbeat(callId: string) { return this.request<{ ok: true }>(`/calls/${callId}/heartbeat`, { method: 'POST', json: { deviceKey: await this.callDeviceKey() } }); }
  /** Salir (este dispositivo, u otro mío con deviceKey: «Pasar aquí»). forAll = colgar para todos. */
  async leaveCall(callId: string, forAll = false, deviceKey?: string) {
    const r = await this.request<{ call: CallDTO }>(`/calls/${callId}/${forAll ? 'end' : 'leave'}`, { method: 'POST', json: forAll ? {} : { deviceKey: deviceKey ?? await this.callDeviceKey() } });
    this.putCall(r.call);
    return r.call;
  }
  async setCallTranscription(callId: string, on: boolean, aiSummary = false) {
    const r = await this.request<{ call: CallDTO }>(`/calls/${callId}/transcription`, { method: 'POST', json: { on, aiSummary } });
    this.putCall(r.call);
    return r.call;
  }
  sendCallTranscript(callId: string, segments: CallTranscriptSegmentInput[]) {
    return this.request<{ saved: number }>(`/calls/${callId}/transcript`, { method: 'POST', json: { segments } });
  }
  /** Un pedazo del micrófono propio para transcribir (Groq). segId lo genera el cliente: reintentar no duplica. */
  sendCallAudio(callId: string, chunk: Blob, meta: { segId: string; offsetMs: number; durationMs: number }) {
    return this.request<{ saved: number; segments: CallTranscriptSegmentDTO[] }>(`/calls/${callId}/audio`, {
      method: 'POST', body: chunk,
      headers: { 'content-type': 'application/octet-stream', 'x-file-type': chunk.type || 'audio/webm', 'x-seg-id': meta.segId, 'x-offset-ms': String(Math.round(meta.offsetMs)), 'x-duration-ms': String(Math.round(meta.durationMs)) },
    });
  }
  callTranscript(callId: string) { return this.request<CallTranscriptDTO>(`/calls/${callId}/transcript`); }
  /** Sonido predeterminado y tono de llamada (optimista). */
  async setSounds(p: { messageSound?: SoundChoice | null; ringtone?: Ringtone | null }) {
    this.patchMe(p);
    await this.request('/me/sounds', { method: 'PUT', json: p });
  }
  /** Abrí Llamadas: el número rojo se quita aquí y en mis otros dispositivos. */
  async markCallsSeen() {
    if (this.state.data) this.set({ data: { ...this.state.data, missedCalls: 0 } });
    await this.request('/calls/seen', { method: 'POST', json: {} }).catch(() => {});
  }
  callHistory(before?: string) { return this.request<{ calls: CallHistoryItemDTO[]; hasMore: boolean }>(`/calls?limit=30${before ? `&before=${encodeURIComponent(before)}` : ''}`); }
  shareCall(callId: string, conversationId: string, what: 'summary' | 'transcript' | 'both') {
    return this.request<{ message: MessageDTO }>(`/calls/${callId}/share`, { method: 'POST', json: { conversationId, what } });
  }

  // ---------- Conversaciones ----------
  async openConversation(id: string, force = false, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const generation = this.sessionGeneration;
    // A second caller must await the real load, not interpret `loading` as success.
    const active = this.opening.get(id);
    if (active && active.generation === generation && !active.signal?.aborted) {
      if (!signal) return active.promise;
      // Cancelling a follower stops its wait, without cancelling the owner's fetch.
      return new Promise<void>((resolve, reject) => {
        const abort = () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
        signal.addEventListener('abort', abort, { once: true });
        active.promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
      });
    }
    const local = this.state.conversations[id];
    if (local?.loaded && !force) { void this.catchUp(id); return; }
    const operation = { generation, signal, promise: Promise.resolve() };
    this.opening.set(id, operation);
    operation.promise = Promise.resolve().then(async () => {
      try {
        this.assertSession(generation);
        signal?.throwIfAborted();
        // Caché local: se pinta enseguida (loaded sigue en false) y se pone al día con los eventos. Solo si el
        // servidor no pide empezar de cero, queda cargada sin pedir la página de mensajes.
        const cached = !force && !local?.messages.length ? await this.readConvCache(id) : null;
        this.assertSession(generation);
        if (cached) {
          this.setConv(id, { messages: cached.messages, hasMore: cached.hasMore, lastEventSeq: cached.lastEventSeq, loaded: false, loading: true, cached: true });
          if (await this.catchUpFromCache(id, generation, signal)) {
            this.setConv(id, { loaded: true, loading: false, cached: false });
            void this.catchUp(id);
            return;
          }
          this.assertSession(generation);
          signal?.throwIfAborted();
        }
        this.setConv(id, { loading: true });
        const page = await this.request<{ messages: MessageDTO[]; hasMore: boolean; lastEventSeq: number }>(`/conversations/${id}/messages?limit=50`, { signal });
        this.assertSession(generation);
        signal?.throwIfAborted();
        this.setConv(id, { messages: page.messages, hasMore: page.hasMore, lastEventSeq: page.lastEventSeq, loaded: true, loading: false, cached: false });
        void this.catchUp(id);
      } catch (e) {
        // An old/aborted request must not clear a newer load or another account's state.
        if (generation === this.sessionGeneration && this.opening.get(id) === operation) this.setConv(id, { loading: false });
        throw e;
      } finally {
        if (this.opening.get(id) === operation) this.opening.delete(id);
      }
    });
    return operation.promise;
  }

  // Un enlace puede llegar mientras el scroll u otro enlace ya pide la misma página.
  // Esperar esa carga antes de decidir si el mensaje existe, sin mezclar sesiones.
  private olderPages = new Map<string, { generation: number; promise: Promise<boolean> }>();
  async loadOlder(id: string, limit = 50) {
    const generation = this.sessionGeneration;
    const active = this.olderPages.get(id);
    if (active?.generation === generation) return active.promise;
    const promise = this.fetchOlder(id, limit);
    this.olderPages.set(id, { generation, promise });
    try { return await promise; }
    finally { if (this.olderPages.get(id)?.promise === promise) this.olderPages.delete(id); }
  }
  private async fetchOlder(id: string, limit: number) {
    const local = this.state.conversations[id];
    if (!local?.loaded || !local.hasMore || local.loading) return false;
    const before = local.messages[0]?.seq;
    if (!before) return false;
    const generation = this.sessionGeneration;
    this.setConv(id, { loading: true });
    try {
      const page = await this.request<{ messages: MessageDTO[]; hasMore: boolean }>(`/conversations/${id}/messages?before=${before}&limit=${Math.min(100, Math.max(1, limit))}`);
      this.assertSession(generation);
      const cur = this.state.conversations[id];
      if (!cur?.loaded) return false;
      const older = page.messages.filter((m) => m.seq < before);
      this.setConv(id, { messages: [...older, ...cur.messages], hasMore: page.hasMore, loading: false });
      return older.length > 0 || !page.hasMore;
    } catch { if (generation === this.sessionGeneration) this.setConv(id, { loading: false }); return false; }
  }

  private pendingReads = new Map<string, PendingRead>();
  // Marcar no leído a mano inhibe la lectura automática hasta reabrir el chat.
  private unreadHolds = new Set<string>();
  isUnreadHeld(id: string) { return this.unreadHolds.has(id); }
  releaseUnreadHold(id: string) { this.unreadHolds.delete(id); }
  private holdUnread(id: string) {
    this.unreadHolds.add(id);
    this.cancelRead(id);
    this.seenAheadByConv.delete(`${this.state.data?.me.id ?? ''}:${id}`);
  }
  private cancelRead(id: string) {
    clearTimeout(this.pendingReads.get(id)?.timer);
    this.pendingReads.delete(id);
  }
  markRead(id: string, visibleThrough: number, wait = 400) {
    if (this.isUnreadHeld(id)) return;
    const c = this.state.data?.conversations.find((x) => x.id === id);
    const seq = Math.min(visibleThrough, c?.lastMessageSeq ?? 0);
    if (!c || seq <= c.lastReadSeq) return;
    // Agrupar sin reiniciar el plazo en cada fila. Solo un envío en vuelo por chat.
    const pending = this.pendingReads.get(id), slow = wait > 400;
    if (pending && (slow || !pending.slow || pending.sending)) pending.seq = seq;
    else {
      const next: PendingRead = pending ?? { generation: this.sessionGeneration, confirmed: c.lastReadSeq, seq, retries: 0 };
      clearTimeout(next.timer);
      Object.assign(next, { seq, slow });
      this.pendingReads.set(id, next);
      next.timer = setTimeout(() => void this.sendRead(id, next), wait);
    }
    this.patchConversationMeta(id, { lastReadSeq: seq, unread: this.unreadAfter(id, c.lastMessageSeq, seq, c.historyFromSeq), ...(seq >= c.lastMessageSeq ? { unreadMentions: 0 } : {}) });
  }
  private flushReads() {
    for (const [id, pending] of this.pendingReads) {
      if (!pending.sending && !pending.retries) void this.sendRead(id, pending, true);
    }
  }
  private async sendRead(id: string, pending: PendingRead, keepalive = false) {
    const active = () => this.pendingReads.get(id) === pending && pending.generation === this.sessionGeneration;
    if (!active() || pending.sending) return;
    clearTimeout(pending.timer);
    pending.sending = true;
    const seq = pending.seq;
    try {
      const r = await this.request<{ lastReadSeq: number; readRevision?: number; unreadMentions?: number }>(
        `/conversations/${id}/read`, { method: 'POST', json: { seq }, keepalive, signal: AbortSignal.timeout?.(15_000) });
      if (!active()) return;
      this.applyConfirmedRead(id, r.lastReadSeq, r.readRevision, r.unreadMentions);
      if (!active()) return;
      if (pending.seq <= seq) {
        // El servidor limitó el cursor o la respuesta ya fue superada.
        this.cancelRead(id);
        this.scheduleBootstrap();
        return;
      }
      pending.retries = 0;
    } catch (error) {
      if (!active()) return;
      if ((error instanceof ApiRequestError && error.permanent) || ++pending.retries > 3) {
        this.cancelRead(id);
        this.scheduleBootstrap();
        return;
      }
    }
    pending.sending = false;
    const delay = pending.retries ? 1000 * 2 ** (pending.retries - 1) : 400;
    pending.timer = setTimeout(() => void this.sendRead(id, pending), delay);
  }

  typing(conversationId: string) {
    const now = Date.now();
    if (now - (this.lastTypingAt.get(conversationId) ?? 0) < TYPING_EMIT_MS) return;
    this.lastTypingAt.set(conversationId, now);
    this.socket?.emit(SOCKET_EVENTS.typing, { conversationId });
  }

  // ---------- Envío con cola persistente ----------
  /** Devuelve con qué id quedó en la cola (undefined: no había qué enviar). Para saber si llegó, `sent`. */
  async send(conversationId: string, body: string, replyTo: string | null = null, forwarded: ForwardedInfo | null = null,
    extra: { attachments?: AttachmentDTO[]; forwardAttachmentIds?: string[]; mentions?: MentionDTO[]; topicId?: string | null; refs?: Omit<MessageRefDTO, 'name'>[]; viewOnce?: boolean; poll?: PollInput; /** Lo que pide este mensaje. `null`: nada, aunque en este chat pida siempre. */ ask?: AskInput | null } = {}) {
    const text = body.trim();
    // Las menciones (y los #grupos) se miden sobre el texto recortado (como lo guarda el servidor).
    const lead = body.length - body.trimStart().length;
    const mentions = (extra.mentions ?? []).map((m) => ({ ...m, start: m.start - lead })).filter((m) => m.start >= 0 && m.start + m.length <= text.length);
    const refs = (extra.refs ?? []).map((r) => ({ ...r, start: r.start - lead })).filter((r) => r.start >= 0 && r.start + r.length <= text.length);
    if (!text && !extra.attachments?.length && !extra.forwardAttachmentIds?.length && !extra.poll) return;
    // «Pedir siempre» en este chat. Contestar lo que me piden no pide otra respuesta: no terminaría nunca.
    const chat = this.state.data?.conversations.find((c) => c.id === conversationId);
    const answers = !!replyTo && !!chat?.asks?.some((a) => a.messageId === replyTo);
    const always = chat?.alwaysAsk && !answers ? { kind: chat.alwaysAsk, auto: true } : null;
    // Lo de una sola vista se borra al verlo: no puede pedir ni servir de respuesta.
    const ask = extra.viewOnce ? null : extra.ask !== undefined ? extra.ask : always;
    const p: PendingMessage = {
      clientMessageId: uid(), conversationId, body: text, replyTo, forwarded, createdAt: new Date().toISOString(),
      ...(extra.attachments?.length ? { attachments: extra.attachments } : {}),
      ...(extra.forwardAttachmentIds?.length ? { forwardAttachmentIds: extra.forwardAttachmentIds } : {}),
      ...(mentions.length ? { mentions } : {}),
      ...(extra.topicId ? { topicId: extra.topicId } : {}),
      ...(refs.length ? { refs } : {}),
      ...(extra.viewOnce ? { viewOnce: true } : {}),
      ...(extra.poll ? { poll: extra.poll } : {}),
      ...(ask ? { ask } : {}),
      attempts: 0, status: 'pending', nextAttemptAt: 0,
    };
    // Primero se guarda localmente: si la app se cierra, el mensaje sigue en la cola.
    await this.savePending([...this.state.pending, p]);
    this.scheduleFlush(0);
    return p.clientMessageId;
  }

  /** Espera a que un envío salga de la cola: null si el servidor lo aceptó, o como quedó si no lo quiso. Sin conexión sigue esperando. */
  async sent(clientMessageId: string): Promise<PendingMessage | null> {
    const generation = this.sessionGeneration, at = () => this.state.pending.find((p) => p.clientMessageId === clientMessageId) ?? null;
    await new Promise<void>((done) => {
      const look = () => { if (generation === this.sessionGeneration && at() && at()!.status !== 'failed') return; stop(); done(); };
      const stop = this.subscribe(look);
      look();
    });
    this.assertSession(generation);
    return at();
  }

  retry(clientMessageId: string) {
    void this.savePending(this.state.pending.map((p) => (p.clientMessageId === clientMessageId ? { ...p, status: 'pending', nextAttemptAt: 0, error: undefined, needsAnswer: undefined } : p)));
    this.scheduleFlush(0);
  }

  /** No salió porque me piden una respuesta: lo que escribí sale como esa respuesta (a lo más viejo que me piden). */
  retryAsAnswer(clientMessageId: string) {
    void this.savePending(this.state.pending.map((p) => {
      if (p.clientMessageId !== clientMessageId) return p;
      const first = this.state.data?.conversations.find((c) => c.id === p.conversationId)?.asks?.find((a) => a.kind === 'answer') ?? null;
      const { ask, needsAnswer, error, ...rest } = p;
      return { ...rest, replyTo: first?.messageId ?? p.replyTo, status: 'pending', nextAttemptAt: 0 };
    }));
    this.scheduleFlush(0);
  }

  discard(clientMessageId: string) {
    void this.savePending(this.state.pending.filter((p) => p.clientMessageId !== clientMessageId));
  }

  /** Lo que esta pestaña ya entregó o descartó. */
  private settled = new Set<string>();
  private async savePending(list: PendingMessage[]) {
    const left = new Set(list.map((p) => p.clientMessageId));
    for (const p of this.state.pending) if (!left.has(p.clientMessageId)) this.settled.add(p.clientMessageId);
    this.set({ pending: list });
    const me = this.state.data?.me.id, store = this.opts.storage, key = me && outboxKey(me);
    if (!key) return;
    // Lo de ahora, no lo de cuando se pidió guardar: dos guardados seguidos terminan igual en cualquier orden.
    const join = (disk: PendingMessage[] | undefined) => (this.state.data?.me.id === me ? joinOutbox(disk, this.state.pending, this.settled) : disk ?? []);
    if (store.update) await store.update<PendingMessage[]>(key, join); else await store.set(key, join(await store.get<PendingMessage[]>(key)));
  }
  /** Trae a esta pestaña lo que quedó por enviar en el dispositivo: de la vez pasada o de otra pestaña que se cerró. Si las dos lo mandan, el servidor lo reconoce por su id. */
  private async takeOutbox(opening = false) {
    const me = this.state.data?.me.id;
    const disk = me ? await this.opts.storage.get<PendingMessage[]>(outboxKey(me)) : null;
    if (this.state.data?.me.id !== me || !disk?.length) return;
    const list = joinOutbox(opening ? disk : disk.filter((p) => p.status !== 'failed'), this.state.pending, this.settled);
    if (opening || list.length > this.state.pending.length) this.set({ pending: list.map((p) => (p.status === 'sending' ? { ...p, status: 'pending' } : p)) });
  }

  private dropPending(m: MessageDTO) {
    if (m.authorId !== this.state.data?.me.id || !m.clientMessageId) return;
    if (this.state.pending.some((p) => p.clientMessageId === m.clientMessageId)) {
      void this.savePending(this.state.pending.filter((p) => p.clientMessageId !== m.clientMessageId));
    }
  }

  private scheduleFlush(ms: number) {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = setTimeout(() => { this.flushTimer = null; void this.flush(); }, ms);
  }

  /** El que sigue. En orden dentro de cada chat: el que espera su reintento hace esperar a los que van detrás de él, no a los otros chats. */
  private nextPending(): PendingMessage | null {
    const chats = new Set<string>();
    let next: PendingMessage | null = null;
    for (const p of this.state.pending) {
      if (p.status === 'failed' || chats.has(p.conversationId)) continue;
      chats.add(p.conversationId);
      if (!next || p.nextAttemptAt < next.nextAttemptAt) next = p;
    }
    return next;
  }

  private flushing = false;
  private async flush() {
    if (this.flushing || this.state.status !== 'ready') return;
    this.flushing = true;
    // Si a mitad de camino se cierra la sesión o entra otra cuenta, lo que falta no sale: iría firmado por ella.
    const generation = this.sessionGeneration, same = () => generation === this.sessionGeneration;
    try {
      // La cola se mira en cada vuelta: lo que se escribió mientras salía el anterior también va.
      for (let p = this.nextPending(); p && p.nextAttemptAt <= Date.now(); p = this.nextPending()) {
        this.updatePending(p.clientMessageId, { status: 'sending' });
        try {
          const message = await this.deliver(p);
          if (!same()) break;
          if (p.ask && !p.ask.auto && !message.ask && !message.deletedAt) this.opts.onNotice?.({ kind: 'askDropped', conversationId: p.conversationId });
          const local = this.state.conversations[p.conversationId];
          if (local?.loaded) this.setConv(p.conversationId, { messages: this.withMessage(local.messages, message) });
          this.bumpMeta(message);
          const done = p.clientMessageId;
          await this.savePending(this.state.pending.filter((x) => x.clientMessageId !== done));
        } catch (e: any) {
          if (!same()) break;
          const permanent = e instanceof ApiRequestError && e.permanent;
          const attempts = p.attempts + 1;
          const backoff = Math.min(30_000, 500 * 2 ** attempts) * (0.5 + Math.random());
          const need = permanent && (e.details as { reason?: string; asks?: PendingAskDTO[] } | undefined)?.reason === 'answer_required' ? (e.details as { asks?: PendingAskDTO[] }).asks : undefined;
          if (need) this.applyAsks(p.conversationId, need);
          this.updatePending(p.clientMessageId, permanent
            ? { status: 'failed', attempts, error: e.message, ...(need ? { needsAnswer: true } : {}) }
            : { status: 'pending', attempts, nextAttemptAt: Date.now() + backoff });
          await this.savePending(this.state.pending).catch(() => {});
          if (!same()) break;
        }
      }
    } finally {
      this.flushing = false;
      const next = this.nextPending();
      if (next) this.scheduleFlush(Math.min(60_000, Math.max(0, next.nextAttemptAt - Date.now())));
    }
  }

  private updatePending(id: string, patch: Partial<PendingMessage>) {
    this.set({ pending: this.state.pending.map((p) => (p.clientMessageId === id ? { ...p, ...patch } : p)) });
  }

  /** Socket con ACK si está conectado; HTTP como respaldo. Mismo clientMessageId = idempotente. */
  private async deliver(p: PendingMessage): Promise<MessageDTO> {
    const generation = this.sessionGeneration;
    const files = {
      ...(p.attachments?.length ? { attachmentIds: p.attachments.map((a) => a.id) } : {}),
      ...(p.forwardAttachmentIds?.length ? { forwardAttachmentIds: p.forwardAttachmentIds } : {}),
      ...(p.mentions?.length ? { mentions: p.mentions } : {}),
      ...(p.topicId ? { topicId: p.topicId } : {}),
      ...(p.refs?.length ? { refs: p.refs } : {}),
      ...(p.viewOnce ? { viewOnce: true } : {}),
      ...(p.poll ? { poll: p.poll } : {}),
      ...(p.ask ? { ask: p.ask } : {}),
      showsAsks: true,
    };
    const payload = { conversationId: p.conversationId, clientMessageId: p.clientMessageId, body: p.body, replyTo: p.replyTo, forwarded: p.forwarded ?? null, ...files };
    if (this.socket?.connected) {
      try {
        const r: any = await this.socket.timeout(8000).emitWithAck(SOCKET_EVENTS.send, payload);
        if (r?.ok) { this.noteDropped(p.conversationId, r.droppedMentions); return r.message; }
        const status = typeof r?.error?.status === 'number' ? r.error.status : r?.error?.code === 'forbidden' ? 403 : r?.error?.code === 'not_found' ? 404 : r?.error?.code === 'conflict' || r?.error?.code === 'view_once' ? 409 : r?.error?.code === 'bad_request' ? 400 : 503;
        throw new ApiRequestError(status, r?.error?.code ?? 'error', r?.error?.message ?? 'No se pudo enviar', r?.error?.details);
      } catch (e) {
        if (e instanceof ApiRequestError) throw e;
        // Timeout del socket: se reintenta por HTTP con el mismo identificador, si la sesión sigue siendo la misma.
        this.assertSession(generation);
      }
    }
    // Con tope de espera: una conexión que se quedó muda no puede tener esperando a los que van detrás.
    const r = await this.request<{ message: MessageDTO; droppedMentions?: string[] }>(`/conversations/${p.conversationId}/messages`, {
      method: 'POST', json: { clientMessageId: p.clientMessageId, body: p.body, replyTo: p.replyTo, forwarded: p.forwarded ?? null, ...files }, signal: AbortSignal.timeout?.(30_000),
    });
    this.noteDropped(p.conversationId, r.droppedMentions);
    return r.message;
  }

  private noteDropped(conversationId: string, ids: unknown) {
    if (Array.isArray(ids) && ids.length) this.opts.onNotice?.({ kind: 'mentionsDropped', conversationId, userIds: ids.map(String) });
  }

  // ---------- Asuntos ----------
  private putIssues(list: IssueDTO[]) {
    if (!list.length) return;
    const next = { ...this.state.issues };
    for (const i of list) {
      if (i.conversationId === null && i.ownerId !== this.state.data?.me.id) continue;
      next[i.id] = i;
    }
    this.set({ issues: next });
  }
  private recountIssues(conversationId: string | null) {
    if (!conversationId) return; // personal: no cuenta en ningún chat
    const n = Object.values(this.state.issues).filter((i) => i.conversationId === conversationId && i.status !== 'done' && i.status !== 'cancelled').length;
    this.patchConversationMeta(conversationId, { openIssues: n });
  }
  async loadIssues(filter: { workspaceId?: string; conversationId?: string; mine?: boolean; open?: boolean } = {}) {
    const q = new URLSearchParams();
    if (filter.workspaceId) q.set('workspaceId', filter.workspaceId);
    if (filter.conversationId) q.set('conversationId', filter.conversationId);
    if (filter.mine) q.set('mine', '1');
    if (filter.open) q.set('open', '1');
    const r = await this.sharedGet<{ issues: IssueDTO[] }>(`/issues?${q}`);
    this.putIssues(r.issues);
    return r.issues;
  }
  /** Elimina una tarea (y sus subtareas); la quita de la lista al instante. */
  async deleteIssue(id: string) {
    const r = await this.request<{ deleted: string[] }>(`/issues/${id}`, { method: 'DELETE' });
    const gone = new Set(r.deleted ?? [id]);
    const conv = this.state.issues[id]?.conversationId ?? null;
    const next = { ...this.state.issues }; for (const x of gone) delete next[x];
    this.set({ issues: next, taskInbox: this.state.taskInbox.filter((x) => !gone.has(x.issueId)) });
    if (conv) this.recountIssues(conv);
  }
  /** Bandeja «Nuevas» de tareas (servidor ≥ 2026-10-07; uno anterior responde 404 y queda vacía). */
  async loadTaskInbox() {
    try {
      const r = await this.request<{ items: TaskInboxItemDTO[] }>('/issues/inbox');
      this.set({ taskInbox: r.items });
      return r.items;
    } catch { this.set({ taskInbox: [] }); return []; }
  }
  /** Marca vistas unas tareas de la bandeja (o todas sin ids). Optimista: el contador baja ya. */
  async markTaskInboxSeen(issueIds?: string[]) {
    const ids = issueIds?.filter((id) => this.state.taskInbox.some((x) => x.issueId === id));
    if (issueIds && !ids?.length) return;
    if (!issueIds && !this.state.taskInbox.length) return;
    const set = ids ? new Set(ids) : null;
    this.set({ taskInbox: set ? this.state.taskInbox.filter((x) => !set.has(x.issueId)) : [] });
    await this.request('/issues/inbox/seen', { method: 'POST', json: ids ? { issueIds: ids } : {} }).catch(() => {});
  }
  /** Revisión humana de una tarea (aprobar, pedir corrección, intervención humana o dejarla por revisar). */
  async reviewIssue(id: string, review: IssueReview | null, note?: string, attachmentIds?: string[]) {
    const i = await this.request<IssueDTO>(`/issues/${id}`, { method: 'PATCH', json: { review, ...(note ? { reviewNote: note } : {}), ...(note && attachmentIds?.length ? { reviewAttachmentIds: attachmentIds } : {}) } });
    this.putIssues([i]);
    return i;
  }
  /** Asunto personal: sin conversación, solo lo veo yo. */
  async createPersonalIssue(input: { title: string; dueDate?: string | null; wa?: { accountId: string; jid: string } }) {
    const i = await this.request<IssueDTO>('/issues', { method: 'POST', json: input });
    this.putIssues([i]);
    return i;
  }
  // ---------- Reuniones (Meet, Teams, Zoom) ----------
  async meetingConnections() { return (await this.request<{ connections: MeetingConnectionDTO[] }>('/meetings/connections')).connections; }
  async connectMeetingProvider(provider: MeetingProvider, proofChallenge: string, platform: 'web' | 'ios' | 'android' | 'desktop' = 'web') {
    return this.request<{ url: string }>(`/meetings/connect/${provider}`, { method: 'POST', json: { platform, proofChallenge } });
  }
  async confirmMeetingProvider(receipt: string, proofVerifier: string) {
    return this.request<{ ok: true; provider: MeetingProvider }>('/meetings/connect/confirm', { method: 'POST', json: { receipt, proofVerifier } });
  }
  async disconnectMeetingProvider(provider: MeetingProvider) { await this.request(`/meetings/connections/${provider}`, { method: 'DELETE' }); }
  async createMeeting(input: { provider: MeetingProvider; conversationId?: string | null; idempotencyKey: string; title: string; startsAt?: string | null; durationMin: number; timezone: string; share: boolean }) {
    return this.request<MeetingDTO>('/meetings', { method: 'POST', json: input });
  }
  /** Tarea hija de un asunto (en su chat o, con conversationId, en un sidechat que salió de él). */
  async createChildIssue(parentId: string, input: { title: string; assigneeIds?: string[]; attachmentIds?: string[]; ownerId?: string | null; dueDate?: string | null; visibility?: IssueVisibility; viewerIds?: string[]; conversationId?: string }) {
    const i = await this.request<IssueDTO>(`/issues/${parentId}/children`, { method: 'POST', json: input });
    this.putIssues([i]); this.recountIssues(i.conversationId);
    return i;
  }
  async createIssue(conversationId: string, input: { title: string; assigneeIds?: string[]; attachmentIds?: string[]; ownerId?: string | null; dueDate?: string | null; originMessageId?: string | null; visibility?: IssueVisibility; viewerIds?: string[]; parentIssueId?: string | null; topicId?: string | null; fields?: Record<string, IssueFieldValue>; wa?: { accountId: string; jid: string } }) {
    const i = await this.request<IssueDTO>(`/conversations/${conversationId}/issues`, { method: 'POST', json: input });
    this.putIssues([i]); this.recountIssues(conversationId);
    return i;
  }
  async updateIssue(id: string, patch: { assigneeIds?: string[]; attachmentIds?: string[]; conversationId?: string | null; fields?: Record<string, IssueFieldValue | null> } & Partial<Pick<IssueDTO, 'title' | 'status' | 'ownerId' | 'dueDate' | 'waitingOnOrgId' | 'visibility' | 'viewerIds' | 'topicId'>>) {
    const previousConversationId = this.state.issues[id]?.conversationId;
    const i = await this.request<IssueDTO>(`/issues/${id}`, { method: 'PATCH', json: patch });
    this.putIssues([i]); this.recountIssues(i.conversationId);
    if (previousConversationId && previousConversationId !== i.conversationId) this.recountIssues(previousConversationId);
    return i;
  }
  /** Columnas de las tareas del grupo (texto, lista desplegable, número, casilla). */
  async taskColumns(conversationId: string) {
    return this.request<{ columns: TaskColumnDTO[]; canEdit: boolean }>(`/conversations/${conversationId}/task-columns`);
  }
  async setTaskColumns(conversationId: string, columns: TaskColumnDTO[]) {
    return this.request<{ columns: TaskColumnDTO[]; canEdit: boolean }>(`/conversations/${conversationId}/task-columns`, { method: 'PUT', json: { columns } });
  }
  async ticketIntake(conversationId: string) {
    return this.request<{ intake: TicketIntakeDTO | null; canEdit: boolean }>(`/conversations/${conversationId}/ticket-intake`);
  }
  async setTicketIntake(conversationId: string, intake: TicketIntakeDTO | null) {
    return this.request<{ intake: TicketIntakeDTO | null; canEdit: boolean }>(`/conversations/${conversationId}/ticket-intake`, { method: 'PUT', json: { intake } });
  }
  async issueDetail(id: string) {
    const r = await this.request<{ issue: IssueDTO; events: IssueEventDTO[]; children?: IssueDTO[] }>(`/issues/${id}`);
    this.putIssues([r.issue, ...(r.children ?? [])]);
    return r;
  }
  async commentIssue(id: string, body: string, attachmentIds?: string[], toClient = false) {
    const i = await this.request<IssueDTO>(`/issues/${id}/comments`, { method: 'POST', json: { body, ...(attachmentIds?.length ? { attachmentIds } : {}), ...(toClient ? { toClient: true } : {}) } });
    this.putIssues([i]);
    return i;
  }

  // ---------- Preferencias, fijados, no leído, edición ----------
  async setConversationPrefs(id: string, prefs: { pinned?: boolean; mutedUntil?: string | null; sound?: SoundChoice | null; alwaysAsk?: AskKind | null }) {
    const patch: Partial<ConversationDTO> = {};
    if (prefs.pinned !== undefined) patch.pinnedAt = prefs.pinned ? new Date().toISOString() : null;
    if (prefs.mutedUntil !== undefined) patch.mutedUntil = prefs.mutedUntil;
    if (prefs.sound !== undefined) patch.sound = prefs.sound;
    if (prefs.alwaysAsk !== undefined) patch.alwaysAsk = prefs.alwaysAsk ?? undefined;
    this.patchConversationMeta(id, patch); // optimista; el servidor confirma
    await this.request(`/conversations/${id}/prefs`, { method: 'PUT', json: prefs });
  }
  async setWorkspacePinned(id: string, pinned: boolean) {
    const d = this.state.data;
    if (d) this.set({ data: { ...d, workspaces: d.workspaces.map((w) => (w.id === id ? { ...w, pinnedAt: pinned ? new Date().toISOString() : null } : w)) } });
    await this.request(`/workspaces/${id}/prefs`, { method: 'PUT', json: { pinned } });
  }
  async markUnread(conversationId: string, seq: number) {
    const generation=this.sessionGeneration;
    // Optimista: sube ya a «Sin leer» (la lista no espera la red). Lo visto por delante del cursor deja de contar
    // y una lectura pendiente del chat abierto no lo deshace.
    const c0 = this.state.data?.conversations.find((x) => x.id === conversationId);
    // Desde la lista se marca lo último. Si eso es un aviso que no se ve en el chat, no contaría: se marca el último mensaje de alguien.
    if (c0?.lastHumanPreview && seq >= c0.lastMessageSeq && isQuietPreview(c0.lastMessagePreview)) { seq = c0.lastHumanPreview.seq; this.scheduleBootstrap(); }
    if (c0) {
      const target = Math.max(c0.historyFromSeq, Math.min(seq, c0.lastMessageSeq) - 1);
      this.holdUnread(conversationId);
      this.patchConversationMeta(conversationId, { lastReadSeq: target, unread: this.unreadAfter(conversationId, c0.lastMessageSeq, target, c0.historyFromSeq) });
    }
    let r: { lastReadSeq: number; readRevision?: number };
    try { r = await this.request<{ lastReadSeq: number; readRevision?: number }>(`/conversations/${conversationId}/unread`, { method: 'POST', json: { seq } }); }
    catch (e) { this.unreadHolds.delete(conversationId); this.scheduleBootstrap(); throw e; }
    this.assertSession(generation);
    const c = this.state.data?.conversations.find((x) => x.id === conversationId);
    if (c) { if (r.readRevision===undefined) this.scheduleBootstrap(); else this.applyConfirmedRead(conversationId,r.lastReadSeq,r.readRevision); }
  }
  /** Derivadas de un grupo que cuentan como sus pendientes (hilos, ramas, internas; no sidechats), a cualquier profundidad. */
  derivedOf(conversationId: string) {
    const all = this.state.data?.conversations ?? [], seen = new Set([conversationId]), out: typeof all = [];
    for (let level = new Set([conversationId]); level.size;) {
      const next = all.filter((x) => x.parentId && level.has(x.parentId) && x.deriveKind !== 'side' && !seen.has(x.id));
      level = new Set(next.map((x) => x.id));
      for (const x of next) seen.add(x.id);
      out.push(...next);
    }
    return out;
  }
  /**
   * «Marcar como leído» desde la lista: el grupo y sus derivadas, cada una hasta el lastMessageSeq que
   * este cliente conoce (lo que llegue después sigue sin leer). El servidor avisa a mis otros dispositivos.
   */
  async markTreeRead(conversationId: string) {
    const generation=this.sessionGeneration;
    const all = [this.state.data?.conversations.find((x) => x.id === conversationId), ...this.derivedOf(conversationId)]
      .filter((c): c is NonNullable<typeof c> => !!c && (c.unread > 0 || (c.unreadMentions ?? 0) > 0 || c.lastReadSeq < c.lastMessageSeq));
    // El servidor solo acepta el chat de la ruta y lo que cuelga directo de él: un hilo sacado de otro hilo va por ese hilo.
    const byRoute = new Map<string, { conversationId: string; seq: number }[]>();
    for (const c of all) {
      const route = c.id === conversationId ? c.id : c.parentId!, item = { conversationId: c.id, seq: c.lastMessageSeq };
      const list = byRoute.get(route);
      if (list) list.push(item); else byRoute.set(route, [item]);
    }
    for (const [route, items] of byRoute) {
      const result = await this.request<{ marked: { conversationId: string; lastReadSeq: number; readRevision?:number }[] }>(`/conversations/${route}/read-tree`, { method: 'POST', json: { items } });
      this.assertSession(generation);
      for (const m of result.marked) this.applyConfirmedRead(m.conversationId, m.lastReadSeq,m.readRevision);
    }
  }
  async markConversationRead(conversationId: string) {
    const generation=this.sessionGeneration;
    const c = this.state.data?.conversations.find((x) => x.id === conversationId);
    if (!c) return;
    const result = await this.request<{ lastReadSeq: number; readRevision?: number; unreadMentions?: number }>(`/conversations/${conversationId}/read`, { method: 'POST', json: { seq: c.lastMessageSeq } });
    this.assertSession(generation);
    this.applyConfirmedRead(conversationId,result.lastReadSeq,result.readRevision,result.unreadMentions);
  }
  private applyConfirmedRead(id: string, seq: number, readRevision?: number, unreadMentions?: number) {
    const c = this.state.data?.conversations.find((x) => x.id === id);
    if (!c) return;
    if (readRevision !== undefined && readRevision < (c.readRevision ?? 0)) return;
    const pending = this.pendingReads.get(id);
    const confirmed = pending?.confirmed ?? c.lastReadSeq;
    // Un eco del socket puede ir detrás del cursor optimista. Solo una revisión
    // NUEVA por debajo de lo ya confirmado es un «no leído» de otro dispositivo.
    const rewind = readRevision !== undefined && readRevision > (c.readRevision ?? 0) && seq < confirmed;
    if (rewind) this.holdUnread(id);
    else if (pending) {
      if (seq >= pending.seq) this.cancelRead(id);
      else pending.confirmed = Math.max(confirmed, seq);
    }
    const lastReadSeq = rewind ? seq : Math.max(c.lastReadSeq, seq);
    const mentions = lastReadSeq >= c.lastMessageSeq ? 0 : (seq === lastReadSeq ? unreadMentions : undefined) ?? c.unreadMentions;
    const unread = this.unreadAfter(id, c.lastMessageSeq, lastReadSeq, c.historyFromSeq);
    const revision = readRevision ?? c.readRevision;
    if (revision === c.readRevision && lastReadSeq === c.lastReadSeq && mentions === c.unreadMentions && unread === c.unread) return;
    this.patchConversationMeta(id, { readRevision: revision, lastReadSeq, unread, unreadMentions: mentions });
  }
  private patchPreviewIfLast(m: MessageDTO) {
    const c = this.state.data?.conversations.find((x) => x.id === m.conversationId);
    if (!c) return;
    const last = c.lastMessageSeq === m.seq ? { lastMessagePreview: m.body.slice(0, 140) } : null;
    // Lo que muestra la lista es el último mensaje de una persona: si lo editan o lo borran, cambia ya y no al recargar.
    // Borrado, pasa al anterior que haya aquí (igual que el servidor, que no cuenta los borrados).
    const shown = c.lastHumanPreview?.messageId === m.id;
    const before = shown && m.deletedAt ? this.state.conversations[c.id]?.messages.findLast((x) => x.kind === 'text' && !x.deletedAt && x.seq < m.seq) : undefined;
    const human = shown ? { lastHumanPreview: !m.deletedAt ? humanPreviewOf(m) : before ? humanPreviewOf(before) : null } : null;
    if (last || human) this.patchConversationMeta(c.id, { ...last, ...human });
  }
  /** La lista con un mensaje que llega. Si es una encuesta y mi voto aún va en camino, manda lo que acabo de tocar. */
  private withMessage(list: MessageDTO[], m: MessageDTO) {
    const me = this.state.data?.me.id, out = upsertMessage(list, m, me);
    return this.pollTurns.want(m.id) ? out.map((x) => (x.id === m.id && x.poll ? { ...x, poll: this.pollTurns.over(m.id, x.poll, me) } : x)) : out;
  }
  private upsertLocal(m: MessageDTO) {
    const local = this.state.conversations[m.conversationId];
    if (local?.loaded) this.setConv(m.conversationId, { messages: this.withMessage(local.messages, m) });
    this.patchPreviewIfLast(m);
  }
  async editMessage(id: string, body: string, mentions?: MentionDTO[], refs?: Omit<MessageRefDTO, 'name'>[]) { const m = await this.request<MessageDTO>(`/messages/${id}`, { method: 'PATCH', json: { body, ...(mentions ? { mentions } : {}), ...(refs ? { refs } : {}) } }); this.upsertLocal(m); }

  // ---------- Tanda 1.7: buscar en el chat, una sola vista, comentarios de eventos ----------
  /** Busca dentro de una conversación (q ≥ 2 caracteres; admite from:Nombre). before = seq del último resultado. */
  /** Buscar en todos mis chats (mensajes, adjuntos, notas de voz, correos y WhatsApps compartidos). */
  searchAll(q: string, before?: string, limit = 20, signal?: AbortSignal) {
    return this.request<import('@tiecoms/contracts').GlobalSearchPageDTO>(`/search/messages?q=${encodeURIComponent(q)}&limit=${limit}${before ? `&before=${encodeURIComponent(before)}` : ''}`, { signal });
  }
  searchChat(conversationId: string, q: string, before?: number, limit = 30, signal?: AbortSignal) {
    return this.request<ChatSearchPageDTO>(`/conversations/${conversationId}/search?q=${encodeURIComponent(q)}&limit=${limit}${before ? `&before=${before}` : ''}`, { signal });
  }
  /** Abre un mensaje de una sola vista (una vez). Localmente queda «Abierto» aunque no llegue el evento. */
  async openViewOnce(m: MessageDTO): Promise<ViewOnceOpenDTO> {
    const r = await this.request<ViewOnceOpenDTO>(`/messages/${m.id}/open`, { method: 'POST', json: {} });
    const me = this.state.data?.me.id;
    if (me) this.upsertLocal({ ...m, viewOnceState: 'opened', openedBy: [...(m.openedBy ?? []).filter((o) => o.userId !== me), { userId: me, at: new Date().toISOString() }] });
    return r;
  }
  /** Marca «Abierto» localmente (p. ej. el servidor respondió 410 already_opened desde otro dispositivo). */
  markViewOnceOpened(m: MessageDTO) {
    const me = this.state.data?.me.id;
    if (me) this.upsertLocal({ ...m, viewOnceState: 'opened', openedBy: [...(m.openedBy ?? []).filter((o) => o.userId !== me), { userId: me, at: new Date().toISOString() }] });
  }
  async eventComments(eventId: string) { return (await this.request<{ comments: EventCommentDTO[] }>(`/events/${eventId}/comments`)).comments; }
  async commentEvent(eventId: string, body: string) {
    const r = await this.request<{ comment: EventCommentDTO; event: CalendarEventDTO }>(`/events/${eventId}/comments`, { method: 'POST', json: { body } });
    this.set({ events: { ...this.state.events, [r.event.id]: r.event } });
    return r;
  }
  // ---------- Correo en el chat (docs/CORREO.md) ----------
  /** Una tarjeta sin cuerpo no borra el cuerpo que ya se había cargado al abrir el correo. */
  private putMail(m: import('@tiecoms/contracts').SharedMailDTO) {
    const prev = this.state.mails[m.id];
    // En vivo el hilo llega sin sus mensajes: se conservan los que ya se tenían.
    const kept = prev?.thread && !m.thread?.last && !m.thread?.items ? { ...m, thread: m.thread === null ? null : { ...prev.thread, ...m.thread } } : m;
    const merged = !m.full && prev?.full ? { ...kept, body: prev.body, thread: prev.thread ?? kept.thread, full: true } : kept;
    this.set({ mails: { ...this.state.mails, [m.id]: merged } });
    return merged;
  }
  // Tarjetas del chat: se piden juntas (hasta 50 por petición) en vez de una por tarjeta.
  private mailWanted = new Map<string, { resolve: (m: import('@tiecoms/contracts').SharedMailDTO) => void; reject: (e: unknown) => void }[]>();
  private mailTimer: ReturnType<typeof setTimeout> | null = null;
  private flushMailBatch = async () => {
    this.mailTimer = null;
    const batch = [...this.mailWanted.entries()].slice(0, 50);
    for (const [id] of batch) this.mailWanted.delete(id);
    if (this.mailWanted.size) this.mailTimer = setTimeout(this.flushMailBatch, 0);
    try {
      const r = await this.request<{ emails: import('@tiecoms/contracts').SharedMailDTO[] }>(`/mail/shared?ids=${batch.map(([id]) => id).join(',')}`);
      const got = new Map(r.emails.map((e) => [e.id, this.putMail(e)]));
      for (const [id, waiters] of batch) for (const w of waiters) { const e = got.get(id); if (e) w.resolve(e); else w.reject(new ApiRequestError(404, 'not_found', 'Correo no disponible')); }
    } catch (e) { for (const [, waiters] of batch) for (const w of waiters) w.reject(e); }
  };
  /** Sin leer en Principal/Prioritarios de los correos conectados (para el riel de la web). */
  async mailUnread() { return (await this.request<{ unread: number }>('/mail/unread')).unread; }
  async mailConnections() { return (await this.request<{ connections: import('@tiecoms/contracts').MailConnectionDTO[] }>('/mail/connections')).connections; }
  connectMailProvider(provider: import('@tiecoms/contracts').MailProvider, proofChallenge: string, platform: 'web' | 'ios' | 'android' | 'desktop' = 'web') {
    return this.request<{ url: string }>(`/mail/connect/${provider}`, { method: 'POST', json: { platform, proofChallenge } });
  }
  confirmMailProvider(receipt: string, proofVerifier: string) {
    return this.request<{ ok: true; provider: import('@tiecoms/contracts').MailProvider }>('/mail/connect/confirm', { method: 'POST', json: { receipt, proofVerifier } });
  }
  /** Sin cuenta, todas las de ese proveedor. */
  async disconnectMailProvider(provider: import('@tiecoms/contracts').MailProvider, account?: string) { await this.request(`/mail/connections/${provider}${account ? `?account=${account}` : ''}`, { method: 'DELETE' }); }
  // Hilos como chat (docs/CORREO.md): lo hablado por correo con alguien o con un grupo. En vivo y solo para mí.
  mailBook() { return this.request<import('@tiecoms/contracts').MailBookDTO>('/mail/contacts'); }
  /** Un correo o un número de WhatsApp de alguien, en mi libreta. Quien no está en chaggu va con `outside`: la dirección por la que se le conoce. */
  saveMailContact(input: import('@tiecoms/contracts').ContactAddressQuery) { return this.request<import('@tiecoms/contracts').ContactAddressDTO>('/mail/contacts', { method: 'POST', json: input }); }
  labelMailContact(id: string, label: 'work' | 'personal') { return this.request<import('@tiecoms/contracts').ContactAddressDTO>(`/mail/contacts/${id}`, { method: 'PATCH', json: { label } }); }
  async removeMailContact(id: string) { await this.request(`/mail/contacts/${id}`, { method: 'DELETE' }); }
  suggestMailContacts(personId: string) { return this.request<import('@tiecoms/contracts').MailSuggestDTO>(`/mail/with/person/${personId}/suggest`, { method: 'POST' }); }
  // La gente de una relación (docs/GRUPOS.md › Su gente): cada canal se pide aparte, porque el correo hay que ir a buscarlo.
  mailAround(input: import('@tiecoms/contracts').AroundQuery) { return this.request<import('@tiecoms/contracts').MailAroundDTO>('/mail/with/many', { method: 'POST', json: input }); }
  waAround(input: import('@tiecoms/contracts').AroundQuery) { return this.request<import('@tiecoms/contracts').WaAroundDTO>('/whatsapp/with/many', { method: 'POST', json: input }); }
  async peopleSaid(input: import('@tiecoms/contracts').AroundQuery) { return (await this.request<{ people: import('@tiecoms/contracts').PersonSaidDTO[] }>('/people/said', { method: 'POST', json: input })).people; }
  /** «Ya está»: lo que alguien esperaba de mí se resolvió por otro lado. */
  async owedDone(input: import('@tiecoms/contracts').OwedDone) { await this.request('/people/done', { method: 'POST', json: input }); }
  /** Quien ya no trabaja en su empresa, según yo (docs/GRUPOS.md › Quien ya no está). */
  async leftMarks() { return (await this.request<{ marks: import('@tiecoms/contracts').LeftMarkDTO[] }>('/people/left')).marks; }
  /** La marca de alguien de chaggu se ve de una vez en toda la app: en su cara, en sus chats y en las listas. */
  private paintLeft(personId: string, left: import('@tiecoms/contracts').LeftDTO | null) {
    const d = this.state.data;
    if (d) this.set({ data: { ...d, people: d.people.map((p) => (p.id === personId ? { ...p, left } : p)) } });
  }
  async markLeft(input: import('@tiecoms/contracts').LeftQuery) {
    const id = input.personId, was = id ? this.state.data?.people.find((p) => p.id === id)?.left ?? null : null;
    if (id) this.paintLeft(id, input.state === 'gone' ? { at: input.at ?? new Date().toISOString(), by: 'me' } : null);
    try { return (await this.request<{ marks: import('@tiecoms/contracts').LeftMarkDTO[] }>('/people/left', { method: 'POST', json: input })).marks; }
    catch (e) { if (id) this.paintLeft(id, was); throw e; }
  }
  // WhatsApp de una persona o un grupo (docs/WHATSAPP.md › Con quién hablo). Solo para mí, y mirarlo no marca nada como leído.
  waBook() { return this.request<import('@tiecoms/contracts').WaBookDTO>('/whatsapp/with'); }
  waWith(where: 'person' | 'chat', id: string) { return this.request<import('@tiecoms/contracts').WaWithDTO>(`/whatsapp/with/${where}/${id}`); }
  async waSuggest(personId: string) { return (await this.request<{ suggestions: { phone: string; name: string }[] }>(`/whatsapp/with/person/${personId}/suggest`)).suggestions; }
  /** Un contacto o un grupo de mi WhatsApp es de una empresa, o no lo es. Solo para mí. */
  async setWaOrg(input: import('@tiecoms/contracts').WaOrgQuery) { await this.request('/whatsapp/with/org', { method: 'PUT', json: input }); }
  async waContacts(q: string) { return (await this.request<{ people: import('@tiecoms/contracts').WaContactDTO[] }>(`/whatsapp/with/contacts?q=${encodeURIComponent(q)}`)).people; }
  async linkWaChat(conversationId: string, input: { accountId: string; jid: string; state: 'linked' | 'hidden' | null }) { await this.request(`/whatsapp/with/chat/${conversationId}/link`, { method: 'PUT', json: input }); }
  /** Los mensajes de un chat de WhatsApp. Abrirlo lo marca como leído. */
  waMessages(accountId: string, jid: string, before?: string, limit = 60) { return this.request<{ messages: import('@tiecoms/contracts').WaMessageDTO[]; hasMore: boolean }>(`/whatsapp/chats/${accountId}/${encodeURIComponent(jid)}/messages?limit=${limit}${before ? `&before=${encodeURIComponent(before)}` : ''}`); }
  // Microsoft Teams (docs/TEAMS.md): mi cuenta de trabajo, en vivo y solo para mí. Microsoft no deja consultar en bucle: se pide al abrir algo.
  teamsConnection() { return this.request<import('@tiecoms/contracts').TeamsConnectionDTO>('/teams/connection'); }
  connectTeams(proofChallenge: string, platform: 'web' | 'ios' | 'android' | 'desktop' = 'web') { return this.request<{ url: string }>('/teams/connect', { method: 'POST', json: { platform, proofChallenge } }); }
  confirmTeams(receipt: string, proofVerifier: string) { return this.request<{ ok: true; accountEmail: string | null }>('/teams/connect/confirm', { method: 'POST', json: { receipt, proofVerifier } }); }
  async disconnectTeams() { await this.request('/teams/connection', { method: 'DELETE' }); }
  teamsBook() { return this.request<import('@tiecoms/contracts').TeamsBookDTO>('/teams/with'); }
  teamsWith(where: 'person' | 'chat', id: string) { return this.request<import('@tiecoms/contracts').WaWithDTO>(`/teams/with/${where}/${id}`); }
  async teamsSuggest(personId: string) { return (await this.request<{ suggestions: import('@tiecoms/contracts').TeamsAccountDTO[] }>(`/teams/with/person/${personId}/suggest`)).suggestions; }
  /** Esa cuenta de Teams es de esta persona, o no lo es. */
  async setTeamsOwner(personId: string, input: { id: string; yes: boolean }) { await this.request(`/teams/with/person/${personId}/account`, { method: 'PUT', json: input }); }
  async teamsChats(q: string) { return (await this.request<{ chats: import('@tiecoms/contracts').WaTalkDTO[] }>(`/teams/with/chats?q=${encodeURIComponent(q)}`)).chats; }
  async linkTeamsChat(conversationId: string, input: { chatId: string; state: 'linked' | 'hidden' | null }) { await this.request(`/teams/with/chat/${conversationId}/link`, { method: 'PUT', json: input }); }
  teamsAround(input: import('@tiecoms/contracts').AroundQuery) { return this.request<import('@tiecoms/contracts').TeamsAroundDTO>('/teams/with/many', { method: 'POST', json: input }); }
  /** Los mensajes de un chat de Teams. Abrirlo lo marca como leído allá. */
  teamsMessages(chatId: string, before?: string) { return this.request<{ messages: import('@tiecoms/contracts').WaMessageDTO[]; hasMore: boolean }>(`/teams/chats/${encodeURIComponent(chatId)}/messages${before ? `?before=${encodeURIComponent(before)}` : ''}`); }
  sendTeams(chatId: string, text: string) { return this.request<{ id: string }>(`/teams/chats/${encodeURIComponent(chatId)}/messages`, { method: 'POST', json: { text } }); }
  mailThreads(where: 'person' | 'chat', id: string, page?: string) { return this.request<import('@tiecoms/contracts').MailThreadListDTO>(`/mail/with/${where}/${id}${page ? `?page=${encodeURIComponent(page)}` : ''}`); }
  async linkMailThread(conversationId: string, input: { provider: import('@tiecoms/contracts').MailProvider; threadId: string; state: 'linked' | 'hidden' | null }) { await this.request(`/mail/with/chat/${conversationId}/link`, { method: 'PUT', json: input }); }
  mailThread(provider: import('@tiecoms/contracts').MailProvider, id: string, fresh = false) { return this.request<import('@tiecoms/contracts').MailThreadFullDTO>(`/mail/threads/${provider}/${encodeURIComponent(id)}${fresh ? '?fresh=1' : ''}`); }
  /** Lo que sale por correo. Con archivos va como formulario y dice cuánto lleva; los archivos no se guardan en chaggu. */
  private postMail<T>(path: string, mail: object, files: readonly { name: string; blob: Blob }[] = [], onProgress?: (p: number) => void): Promise<T> {
    if (!files.length) return this.request<T>(path, { method: 'POST', json: mail });
    const form = new FormData(); form.set('mail', JSON.stringify(mail));
    for (const f of files) form.append('file', f.blob, f.name);
    return this.postWithProgress<T>(path, form, {}, { onProgress });
  }
  /** Responder en el hilo. `on`, en cuál parte si se abrió en varias (null, a todos). `to` y `cc` solo van si cambié a quién le llega; `bcc` no lo ve nadie más. */
  async replyMailThread(provider: import('@tiecoms/contracts').MailProvider, id: string, input: { body: string; on?: string | null; lang?: 'es' | 'en'; timezone?: string; recipients: string[]; to?: string[]; cc?: string[]; bcc?: string[]; /** Con qué nombre va cada correo. */ names?: Record<string, string> }, files?: readonly { name: string; blob: Blob }[], onProgress?: (p: number) => void) { await this.postMail(`/mail/threads/${provider}/${encodeURIComponent(id)}/reply`, input, files, onProgress); }
  /** Un correo nuevo, que sale ya: antes se le muestra a la persona a quién le llega. */
  async sendNewMail(input: { provider: import('@tiecoms/contracts').MailProvider; account?: string; to: string[]; cc?: string[]; bcc?: string[]; names?: Record<string, string>; subject: string; body: string }, files?: readonly { name: string; blob: Blob }[], onProgress?: (p: number) => void): Promise<{ ok: true; /** En qué hilo quedó. */ threadId?: string }> { return this.postMail('/mail/send', input, files, onProgress); }
  mailFilePath(provider: import('@tiecoms/contracts').MailProvider, messageId: string, n: number) { return `/mail/messages/${provider}/${encodeURIComponent(messageId)}/files/${n}`; }
  /** Lista en vivo (Gmail/Outlook). Los filtros van tal cual al proveedor; nada se guarda. */
  listMail(q: { provider: import('@tiecoms/contracts').MailProvider; box?: 'inbox' | 'sent' | 'all'; category?: string; q?: string; from?: string; to?: string; after?: string; before?: string; attachments?: boolean; unread?: boolean; label?: string; page?: string; fresh?: boolean; account?: string }) {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== '' && v !== false) p.set(k, v === true ? '1' : String(v));
    return this.request<import('@tiecoms/contracts').MailListDTO>(`/mail/messages?${p}`);
  }
  getMail(provider: import('@tiecoms/contracts').MailProvider, id: string) {
    return this.request<import('@tiecoms/contracts').MailMessageDTO>(`/mail/messages/${provider}/${encodeURIComponent(id)}`);
  }
  /** Llevar un correo a uno o varios chats (conversationIds, hasta 10). */
  async shareMail(input: { provider: import('@tiecoms/contracts').MailProvider; messageId: string; threadId?: string; conversationIds: string[]; comment?: string; topicId?: string | null }) {
    const r = await this.request<{ emails: import('@tiecoms/contracts').SharedMailDTO[] }>('/mail/share', { method: 'POST', json: input });
    return r.emails.map((e) => this.putMail(e));
  }
  loadSharedMail(id: string): Promise<import('@tiecoms/contracts').SharedMailDTO> {
    return new Promise((resolve, reject) => {
      const list = this.mailWanted.get(id) ?? [];
      list.push({ resolve, reject });
      this.mailWanted.set(id, list);
      this.mailTimer ??= setTimeout(this.flushMailBatch, 16);
    });
  }
  /** El correo con su cuerpo (al abrir el panel). */
  async loadSharedMailFull(id: string) { return this.putMail(await this.sharedGet<import('@tiecoms/contracts').SharedMailDTO>(`/mail/shared/${id}?full=1`)); }
  /** El correo tal como está en el buzón (con historial citado y firma), en vivo y sin guardar. */
  mailOriginal(id: string) { return this.request<{ body: string }>(`/mail/shared/${id}/original`); }
  /** Responder un correo de tu buzón en vivo (panel de la cuadrícula): sale ya, en su mismo hilo. */
  replyLiveMail(provider: import('@tiecoms/contracts').MailProvider, id: string, input: { body: string; cc?: string[] }) {
    return this.request<{ ok: true; to: import('@tiecoms/contracts').MailAddressDTO[] }>(`/mail/messages/${provider}/${encodeURIComponent(id)}/reply`, { method: 'POST', json: input });
  }
  /** Pone o quita una fila de WhatsApp de la bandeja (bootstrap.waInbox). Sale si inboxPlace es null o está oculto. */
  putWaInbox(chat: import('@tiecoms/contracts').WaChatDTO) {
    const d = this.state.data;
    if (!d) return;
    const same = (x: import('@tiecoms/contracts').WaChatDTO) => x.accountId === chat.accountId && x.jid === chat.jid;
    const rest = (d.waInbox ?? []).filter((x) => !same(x));
    this.set({ data: { ...d, waInbox: chat.inboxPlace && !chat.hidden && this.isWaChatVisible(chat.accountId, chat.jid) ? [...rest, chat] : rest } });
  }
  /**
   * WhatsApp en la bandeja (docs/WA-BANDEJA-GG-CHAT.md): mover a Grupos/DMs ('auto' = la sugerida), sacar (null)
   * o fijar arriba. No es el fijado dentro de WhatsApp (pinned).
   */
  async setWaInbox(accountId: string, jid: string, patch: { inboxPlace?: 'groups' | 'dms' | 'auto' | null; inboxPinned?: boolean }) {
    const chat = await this.request<import('@tiecoms/contracts').WaChatDTO>(`/whatsapp/chats/${accountId}/${encodeURIComponent(jid)}`, { method: 'PATCH', json: patch });
    this.putWaInbox(chat);
    return chat;
  }
  /** Fijar una conversación de correo en la pantalla principal (main) y/o en Correo (mail). La lista queda en data.mailPins. */
  async setMailPin(input: import('@tiecoms/contracts').MailPinInputDTO) {
    const r = await this.request<{ pins: import('@tiecoms/contracts').MailPinDTO[] }>('/mail/pins', { method: 'PUT', json: input });
    if (this.state.data) this.set({ data: { ...this.state.data, mailPins: r.pins } });
    return r.pins;
  }
  /** Leí un chat de WhatsApp de la bandeja: su contador se apaga aquí sin esperar el aviso. */
  markWaInboxRead(accountId: string, jid: string) {
    const c = this.state.data?.waInbox?.find((x) => x.accountId === accountId && x.jid === jid);
    if (c && c.unread) this.putWaInbox({ ...c, unread: 0 });
  }

  // ---------- «gg de este chat» (docs/WA-BANDEJA-GG-CHAT.md) ----------
  ggSide(source: string) { return this.request<import('@tiecoms/contracts').GgSideThreadDTO>(`/gg/side?source=${encodeURIComponent(source)}`); }
  ggSideOpen(source: string) { return this.request<{ message: import('@tiecoms/contracts').GgSideMessageDTO }>('/gg/side/open', { method: 'POST', json: { source } }); }
  ggSideAsk(source: string, text: string, quotedMessageIds?: string[]) {
    return this.request<{ message: import('@tiecoms/contracts').GgSideMessageDTO }>('/gg/side', { method: 'POST', json: { source, text, ...(quotedMessageIds?.length ? { quotedMessageIds } : {}) } });
  }
  ggSideReply(source: string, tone?: 'me' | 'shorter' | 'formal' | 'more', quotedMessageIds?: string[]) {
    return this.request<{ drafts: import('@tiecoms/contracts').GgSideDraft[] }>('/gg/side/reply-for-me', { method: 'POST', json: { source, ...(tone ? { tone } : {}), ...(quotedMessageIds?.length ? { quotedMessageIds } : {}) } });
  }
  ggSideSuggest(source: string, messageIds: string[]) {
    return this.request<{ suggestions: import('@tiecoms/contracts').GgSideSuggestion[] }>('/gg/side/suggest', { method: 'POST', json: { source, messageIds } });
  }
  ggSideNew(source: string) { return this.request<{ session: number }>('/gg/side/new', { method: 'POST', json: { source } }); }
  ggSidePending(sources: string[]) { return this.request<Record<string, number>>(`/gg/side/pending?sources=${encodeURIComponent(sources.join(','))}`); }
  ggSidePendingRefresh(source: string) { return this.request<{ source: string; pending: number; recalculated: boolean }>('/gg/side/pending/refresh', { method: 'POST', json: { source } }); }

  /** Responder un chat de WhatsApp desde chaggu. Solo si esa cuenta tiene «Responder desde chaggu» activado. */
  sendWhatsApp(accountId: string, jid: string, text: string) {
    return this.request<{ id: string; status: 'sent' | 'queued' | 'failed'; error?: string; messageId?: string }>(`/whatsapp/chats/${accountId}/${encodeURIComponent(jid)}/send`, { method: 'POST', json: { text } });
  }
  /** El HTML limpio de un correo de tu buzón, en vivo (vista previa antes de llevarlo al chat); null si solo tiene texto. */
  liveMailHtml(provider: import('@tiecoms/contracts').MailProvider, id: string) {
    return this.request<{ html: string | null }>(`/mail/messages/${provider}/${encodeURIComponent(id)}/html`);
  }
  /** El HTML del correo (limpio) para verlo con su diseño; null si solo tiene texto. */
  mailHtml(id: string) { return this.request<{ html: string | null }>(`/mail/shared/${id}/html`); }
  async mailComments(id: string) { return (await this.request<{ comments: import('@tiecoms/contracts').SharedMailCommentDTO[] }>(`/mail/shared/${id}/comments`)).comments; }
  async commentMail(id: string, body: string) {
    const r = await this.request<{ comment: import('@tiecoms/contracts').SharedMailCommentDTO; email: import('@tiecoms/contracts').SharedMailDTO }>(`/mail/shared/${id}/comments`, { method: 'POST', json: { body } });
    this.putMail({ ...r.email, scheduledReply: this.state.mails[id]?.scheduledReply ?? r.email.scheduledReply });
    return r;
  }
  mailAttachmentPath(id: string, attachmentId: string) { return `/mail/shared/${id}/attachments/${encodeURIComponent(attachmentId)}`; }
  draftMailReply(id: string, lang: 'es' | 'en' = 'es') { return this.request<{ body: string }>(`/mail/shared/${id}/draft`, { method: 'POST', json: { lang } }); }
  async replyMail(id: string, input: { body: string; cc?: string[]; attachmentIds?: string[]; sendAt?: string; notifyChat?: boolean }) {
    return this.putMail(await this.request<import('@tiecoms/contracts').SharedMailDTO>(`/mail/shared/${id}/reply`, { method: 'POST', json: input }));
  }
  async cancelMailReply(id: string) { return this.putMail(await this.request<import('@tiecoms/contracts').SharedMailDTO>(`/mail/shared/${id}/reply`, { method: 'DELETE' })); }
  async mailTask(id: string, input: { title: string; assigneeIds?: string[]; attachmentIds?: string[]; ownerId?: string | null; dueDate?: string | null; closeOnReply?: boolean }) {
    const r = await this.request<{ issue: IssueDTO; email: import('@tiecoms/contracts').SharedMailDTO }>(`/mail/shared/${id}/task`, { method: 'POST', json: input });
    this.putMail(r.email);
    return r;
  }
  /** Reenviar la tarjeta de un correo o WhatsApp a otros chats (cada uno con su hilo). */
  async forwardShared(id: string, conversationIds: string[], comment?: string) {
    const r = await this.request<{ emails: import('@tiecoms/contracts').SharedMailDTO[] }>(`/mail/shared/${id}/forward`, { method: 'POST', json: { conversationIds, comment } });
    r.emails.forEach((e) => this.putMail(e));
    return r;
  }
  /** messageId (uno) o messageIds (varios del mismo chat: llegan en una sola tarjeta con wa.items). */
  async shareWhatsApp(input: { accountId: string; jid: string; messageId?: string; messageIds?: string[]; conversationIds: string[]; comment?: string }) {
    const r = await this.request<{ message: MessageDTO; messages: MessageDTO[]; emails: import('@tiecoms/contracts').SharedMailDTO[] }>('/whatsapp/share', { method: 'POST', json: input });
    r.emails?.forEach((e) => this.putMail(e));
    return r;
  }
  /** Bandeja «Menciones»: más recientes primero; before = createdAt del último que ya tienes. */
  listMentions(before?: string, limit = 50, opts: { q?: string; pending?: boolean } = {}) {
    const extra = `${opts.q?.trim() ? `&q=${encodeURIComponent(opts.q.trim())}` : ''}${opts.pending ? '&pending=1' : ''}`;
    return this.request<{ mentions: MentionItemDTO[]; hasMore: boolean }>(`/mentions?limit=${limit}${before ? `&before=${encodeURIComponent(before)}` : ''}${extra}`);
  }
  async deleteMessage(id: string) { const m = await this.request<MessageDTO>(`/messages/${id}`, { method: 'DELETE' }); this.upsertLocal(m); }
  async setMessagePinned(m: MessageDTO, pinned: boolean) {
    const r = await this.request<{ messageIds: string[] }>(`/messages/${m.id}/pin`, { method: pinned ? 'POST' : 'DELETE' });
    this.set({ pins: { ...this.state.pins, [m.conversationId]: r.messageIds } });
  }
  // ---------- Temas (docs/TEMAS.md) ----------
  private putTopics(conversationId: string, topics: TopicDTO[]) { this.set({ topics: { ...this.state.topics, [conversationId]: topics } }); }
  async loadTopics(conversationId: string) {
    const r = await this.request<{ topics: TopicDTO[] }>(`/conversations/${conversationId}/topics`);
    this.putTopics(conversationId, r.topics);
    return r.topics;
  }
  async createTopic(conversationId: string, input: { name: string; color?: TopicColor; icon?: string }) {
    const r = await this.request<{ topic: TopicDTO; topics: TopicDTO[] }>(`/conversations/${conversationId}/topics`, { method: 'POST', json: input });
    this.putTopics(conversationId, r.topics);
    return r.topic;
  }
  async updateTopic(t: TopicDTO, patch: { name?: string; color?: TopicColor; icon?: string; archived?: boolean; position?: number }) {
    const r = await this.request<{ topics: TopicDTO[] }>(`/topics/${t.id}`, { method: 'PATCH', json: patch });
    this.putTopics(t.conversationId, r.topics);
  }
  /** Orden nuevo de las banderitas (arrastrar); se ve al instante y se corrige con lo que responda el API. */
  async reorderTopics(conversationId: string, list: TopicDTO[], ids: string[]) {
    const pos = new Map(ids.map((id, i) => [id, i]));
    this.putTopics(conversationId, list.map((t) => (pos.has(t.id) ? { ...t, position: pos.get(t.id)! } : t)).sort((a, b) => a.position - b.position));
    try {
      const r = await this.request<{ topics: TopicDTO[] }>(`/conversations/${conversationId}/topics/order`, { method: 'PUT', json: { ids } });
      this.putTopics(conversationId, r.topics);
    } catch (e) { this.putTopics(conversationId, list); throw e; }
  }
  async deleteTopic(t: TopicDTO) {
    const r = await this.request<{ topics: TopicDTO[]; cleared: number }>(`/topics/${t.id}`, { method: 'DELETE' });
    this.putTopics(t.conversationId, r.topics);
    const local = this.state.conversations[t.conversationId];
    if (local?.loaded) this.setConv(t.conversationId, { messages: local.messages.map((m) => (m.topicId === t.id ? { ...m, topicId: null, topicBy: null } : m)) });
    return r.cleared;
  }
  async setMessageTopic(m: MessageDTO, topicId: string | null) {
    const out = await this.request<MessageDTO>(`/messages/${m.id}/topic`, { method: 'PUT', json: { topicId } });
    this.upsertLocal(out);
    return out;
  }
  async loadPins(conversationId: string) {
    const r = await this.sharedGet<{ messages: MessageDTO[] }>(`/conversations/${conversationId}/pins`, 3000);
    this.set({ pins: { ...this.state.pins, [conversationId]: r.messages.map((m) => m.id) } });
    return r.messages;
  }

  // ---------- Reacciones ----------
  /** Aviso local: una reacción nueva de otra persona a un mensaje mío. */
  private noticeReaction(before: MessageDTO | undefined, after: MessageDTO) {
    const me = this.state.data?.me.id;
    if (!before || !me || after.authorId !== me) return;
    const had = new Set((before.reactions ?? []).flatMap((r) => r.userIds.map((u) => `${r.emoji}|${u}`)));
    for (const r of after.reactions ?? []) for (const u of r.userIds) {
      if (u !== me && !had.has(`${r.emoji}|${u}`)) { this.opts.onNotice?.({ kind: 'reaction', conversationId: after.conversationId, message: after, userId: u, emoji: r.emoji }); return; }
    }
  }
  /**
   * Pone o quita mi reacción (optimista). remindAt: hora del recordatorio de 👀 en la zona horaria local.
   * Devuelve lo que hizo el servidor (recordatorio creado, recordatorios cerrados, asunto que se puede cerrar).
   */
  async react(m: MessageDTO, rawEmoji: string, on: boolean, opts: { remindAt?: string } = {}) {
    const emoji = normalizeEmoji(rawEmoji);
    const me = this.state.data?.me.id;
    if (!emoji || !me) throw new Error('invalid_emoji');
    const prev = m.reactions ?? [];
    let next: ReactionDTO[] = prev.map((r) => ({ ...r, userIds: r.userIds.filter((u) => u !== me || r.emoji !== emoji) }));
    if (on) {
      const hit = next.find((r) => r.emoji === emoji);
      if (hit) hit.userIds = [...hit.userIds, me]; else next = [...next, { emoji, userIds: [me] }];
    }
    next = next.filter((r) => r.userIds.length || r.external?.length);
    this.upsertLocal({ ...m, reactions: next });
    try {
      const r = await this.request<{ message: MessageDTO; reminder?: ReminderDTO; closedReminderIds?: string[]; openIssueId?: string }>(
        `/messages/${m.id}/reactions/${encodeURIComponent(emoji)}`, { method: on ? 'PUT' : 'DELETE', ...(on && opts.remindAt ? { json: { remindAt: opts.remindAt } } : {}) });
      this.upsertLocal(r.message);
      if (r.reminder || r.closedReminderIds?.length) {
        const closed = new Set(r.closedReminderIds ?? []);
        this.set({ reminders: [...this.state.reminders.filter((x) => !closed.has(x.id)), ...(r.reminder ? [r.reminder] : [])].sort((a, b) => a.remindAt.localeCompare(b.remindAt)) });
      }
      return r;
    } catch (e) { this.upsertLocal({ ...m, reactions: prev }); throw e; }
  }
  /** Reacciones con acción (👀/✅) para la gente de la empresa (solo owner/admin). */
  async setReactionActions(orgId: string, enabled: boolean) {
    await this.request(`/organizations/${orgId}/reaction-actions`, { method: 'PUT', json: { reactionActions: enabled } });
    await this.loadBootstrap();
  }

  // ---------- Agentes (docs/AGENTES.md) ----------
  listOrgAgents(orgId: string) {
    return this.request<{ agents: AgentDTO[]; canCreate: boolean }>(`/organizations/${orgId}/agents`);
  }
  async createOrgAgent(orgId: string, input: { name: string; title?: string; conversationIds?: string[] }) {
    const r = await this.request<{ agentId: string; name: string; groups: { id: string; ok: boolean; error?: string }[]; token: string; endpoint: string }>(`/organizations/${orgId}/agents`, { method: 'POST', json: input });
    await this.loadBootstrap();
    return r;
  }
  rotateOrgAgentToken(orgId: string, agentId: string) {
    return this.request<{ agentId: string; token: string; endpoint: string }>(`/organizations/${orgId}/agents/${agentId}/token`, { method: 'POST', json: {} });
  }
  async disableOrgAgent(orgId: string, agentId: string) {
    await this.request(`/organizations/${orgId}/agents/${agentId}`, { method: 'DELETE' });
    await this.loadBootstrap();
  }

  // ---------- Enlaces ----------
  listLinks(conversationId: string, q: { kind?: string; q?: string; before?: string; limit?: number } = {}) {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== '') p.set(k, String(v));
    return this.request<LinksPageDTO>(`/conversations/${conversationId}/links${p.size ? `?${p}` : ''}`);
  }
  listSavedLinks(state: 'pending' | 'seen' | 'all' = 'pending', before?: string) {
    return this.request<LinksPageDTO & { pending: number }>(`/links/saved?state=${state}${before ? `&before=${encodeURIComponent(before)}` : ''}`);
  }
  setLinkState(linkId: string, state: { saved?: boolean; seen?: boolean }) {
    return this.request<LinkItemDTO>(`/links/${linkId}/state`, { method: 'PUT', json: state });
  }
  summarizeLink(linkId: string, lang: 'es' | 'en') {
    return this.request<LinkSummaryDTO>(`/links/${linkId}/summary`, { method: 'POST', json: { lang } });
  }
  async setLinkPreviewMode(conversationId: string, mode: LinkPreviewMode) {
    this.patchConversationMeta(conversationId, { linkPreviews: mode });
    await this.request(`/conversations/${conversationId}/prefs`, { method: 'PUT', json: { linkPreviews: mode } });
  }
  private patchMe(patch: Partial<UserDTO>) {
    const d = this.state.data;
    if (d) this.set({ data: { ...d, me: { ...d.me, ...patch } } });
  }
  /**
   * «No molestar» (silenciar todo) hasta `until` (ISO; MUTE_FOREVER = hasta que lo reactive); null lo apaga.
   * Si el servidor no conoce la ruta (404), se guarda solo en este dispositivo y devuelve { local: true }.
   */
  /** Modo sueño: horario diario sin sonidos. Devuelve el horario guardado. */
  async setSleep(patch: { on?: boolean; start?: string; end?: string; tz?: string; tzAuto?: boolean }) {
    const r = await this.request<{ sleep: SleepDTO }>('/me/sleep', { method: 'PUT', json: patch });
    this.patchMe({ sleep: r.sleep });
    return r.sleep;
  }
  async setDnd(until: string | null): Promise<{ dndUntil: string | null; local: boolean }> {
    const prev = this.state.data?.me.dndUntil ?? null;
    this.patchMe({ dndUntil: until });
    try {
      const r = await this.request<{ dndUntil: string | null }>('/me/dnd', { method: 'PUT', json: { until } });
      this.set({ dndLocalOnly: false });
      this.patchMe({ dndUntil: r.dndUntil });
      return { dndUntil: r.dndUntil, local: false };
    } catch (e) {
      const me = this.state.data?.me.id;
      if (e instanceof ApiRequestError && e.status === 404 && me) {
        await this.opts.storage.set(`u:${me}:dnd`, until);
        this.set({ dndLocalOnly: true });
        return { dndUntil: until, local: true };
      }
      this.patchMe({ dndUntil: prev });
      throw e;
    }
  }
  /** Resumen semanal de enlaces por correo (opt-in). */
  async setLinkDigest(on: boolean) {
    const d = this.state.data;
    if (d) this.set({ data: { ...d, me: { ...d.me, linkDigest: on } } });
    const me = await this.request<UserDTO>('/me', { method: 'PATCH', json: { linkDigest: on } });
    const d2 = this.state.data;
    if (d2) this.set({ data: { ...d2, me: { ...d2.me, ...me } } });
  }

  // ---------- Recordatorios ----------
  // ---------- Mensajes programados ----------
  private putScheduled(x: ScheduledMessageDTO) {
    const rest = this.state.scheduled.filter((y) => y.id !== x.id);
    const keep = x.status === 'pending' || x.status === 'sending' || x.status === 'failed';
    this.set({ scheduled: (keep ? [...rest, x] : rest).sort((a, b) => a.sendAt.localeCompare(b.sendAt)) });
  }
  async loadScheduled() {
    try {
      const r = await this.request<{ scheduled: ScheduledMessageDTO[] }>('/scheduled');
      this.set({ scheduled: r.scheduled });
      return r.scheduled;
    } catch { return this.state.scheduled; } // servidor viejo sin /scheduled
  }
  async scheduleMessage(conversationId: string, input: { body: string; sendAt: string; mentions?: { userId: string; start: number; length: number }[]; replyTo?: string | null; /** Lo que pide cuando salga. */ ask?: AskInput | null }) {
    const x = await this.request<ScheduledMessageDTO>(`/conversations/${conversationId}/scheduled`, { method: 'POST', json: input });
    this.putScheduled(x);
    return x;
  }
  async updateScheduled(id: string, patch: { body?: string; sendAt?: string }) {
    const x = await this.request<ScheduledMessageDTO>(`/scheduled/${id}`, { method: 'PATCH', json: patch });
    this.putScheduled(x);
    return x;
  }
  async cancelScheduled(id: string) { this.putScheduled(await this.request<ScheduledMessageDTO>(`/scheduled/${id}`, { method: 'DELETE' })); }
  async sendScheduledNow(id: string) { this.putScheduled(await this.request<ScheduledMessageDTO>(`/scheduled/${id}/send`, { method: 'POST', json: {} })); }

  /** Personas que bloqueé (compartido por un minuto). */
  async loadBlocks() { return (await this.sharedGet<{ userIds: string[] }>('/blocks', 60_000)).userIds; }
  async issueReport() {
    const generation = this.sessionGeneration;
    const hiddenRevision = this.issueHiddenRevision;
    const r = await this.request<{ issues: IssueDTO[] }>('/issues/report');
    this.assertSession(generation);
    // Un GET iniciado antes de una revocación o de un cambio de estado no restaura ese estado antiguo.
    const fresh = r.issues.filter((i) => !((this.issueHiddenAt.get(i.id) ?? 0) > hiddenRevision && !this.state.issues[i.id]))
      .map((i) => { const live = this.state.issues[i.id]; return live && live.updatedAt > i.updatedAt ? live : i; });
    this.putIssues(fresh);
    return fresh;
  }
  uploadIssueAttachment(issueId: string, file: Blob, name: string) {
    if (file.size > MAX_ATTACHMENT_BYTES) return this.uploadLargeFile(`/issues/${issueId}/files`, file, name);
    return this.request<AttachmentDTO>(`/issues/${issueId}/attachments`, { method: 'POST', body: file, headers: { 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(name), 'x-file-type': file.type || 'application/octet-stream' } });
  }
  async loadReminders() { const r = await this.request<{ reminders: ReminderDTO[] }>('/reminders'); this.set({ reminders: r.reminders }); return r.reminders; }
  async createReminder(input: { conversationId: string; messageId?: string | null; note?: string | null; remindAt: string }) {
    const r = await this.request<ReminderDTO>('/reminders', { method: 'POST', json: input });
    this.set({ reminders: [...this.state.reminders, r].sort((a, b) => a.remindAt.localeCompare(b.remindAt)) });
    return r;
  }
  async completeReminder(id: string) {
    await this.request(`/reminders/${id}/done`, { method: 'POST', json: {} });
    this.set({ reminders: this.state.reminders.filter((r) => r.id !== id) });
  }
  async snoozeReminder(id: string, until: string) {
    await this.request(`/reminders/${id}/snooze`, { method: 'POST', json: { until } });
    this.set({ reminders: this.state.reminders.map((r) => (r.id === id ? { ...r, remindAt: until, firedAt: null } : r)).sort((a, b) => a.remindAt.localeCompare(b.remindAt)) });
  }

  // ---------- Calendario ----------
  private putEvents(list: CalendarEventDTO[]) { const n = { ...this.state.events }; for (const e of list) n[e.id] = e; this.set({ events: n }); }
  async loadEvents(from: Date, to: Date, conversationId?: string) {
    const q = new URLSearchParams({ from: from.toISOString(), to: to.toISOString(), ...(conversationId ? { conversationId } : {}) });
    const r = await this.sharedGet<{ events: CalendarEventDTO[] }>(`/events?${q}`);
    this.putEvents(r.events);
    return r.events;
  }
  /** Un evento por id (compartido: varias tarjetas del mismo evento piden una sola vez). */
  async loadEvent(id: string) {
    const e = await this.sharedGet<CalendarEventDTO>(`/events/${id}`);
    this.putEvents([e]);
    return e;
  }
  async createEvent(conversationId: string, input: { title: string; description?: string | null; location?: string | null; startsAt: string; endsAt: string; timezone: string; inviteeIds?: string[]; originMessageId?: string | null }) {
    const e = await this.request<CalendarEventDTO>(`/conversations/${conversationId}/events`, { method: 'POST', json: input });
    this.putEvents([e]); return e;
  }
  async updateEvent(id: string, patch: Record<string, unknown>) { const e = await this.request<CalendarEventDTO>(`/events/${id}`, { method: 'PATCH', json: patch }); this.putEvents([e]); return e; }
  async cancelEvent(id: string) { const e = await this.request<CalendarEventDTO>(`/events/${id}`, { method: 'DELETE' }); this.putEvents([e]); return e; }
  async rsvp(id: string, answer: Exclude<Rsvp, 'pending'>) { const e = await this.request<CalendarEventDTO>(`/events/${id}/rsvp`, { method: 'POST', json: { rsvp: answer } }); this.putEvents([e]); return e; }

  // ---------- Bifurcaciones ----------
  async derive(conversationId: string, input: { messageId: string; kind: 'same' | 'internal' | 'directive'; name?: string; reason?: string }) {
    const r = await this.request<{ id: string }>(`/conversations/${conversationId}/derive`, { method: 'POST', json: input });
    await this.loadBootstrap();
    return r;
  }
  async returnResult(conversationId: string, summary: string) {
    const r = await this.request<{ parentId: string; messageId: string }>(`/conversations/${conversationId}/return`, { method: 'POST', json: { summary } });
    await this.loadBootstrap();
    return r;
  }

  // ---------- Adjuntos ----------
  /**
   * Archivo de más de 25 MB (≤ MAX_LARGE_FILE_BYTES, p. ej. Illustrator) por la ruta de stream de un chat o una tarea.
   * Más grande: error claro antes de subir (antes nginx cortaba con 413 y la pantalla se quedaba «Subiendo…»).
   */
  private uploadLargeFile(path: string, file: Blob, name: string) {
    if (file.size > MAX_LARGE_FILE_BYTES) return Promise.reject(new ApiRequestError(413, 'too_large', `«${name}» pesa ${Math.round(file.size / 1048576)} MB; el máximo es ${MAX_LARGE_FILE_BYTES / 1048576} MB`));
    return this.request<AttachmentDTO>(path, { method: 'POST', body: file, headers: { 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(name), 'x-file-type': file.type || 'application/octet-stream' } });
  }
  /** Sube un archivo a una conversación (queda pendiente hasta que un mensaje lo use). Más de 25 MB va por stream (≤ 150 MB). */
  uploadAttachment(conversationId: string, file: Blob, name: string, voice?: { durationMs: number; waveform?: number[]; aiConsent?: boolean }) {
    if (!voice && file.size > MAX_ATTACHMENT_BYTES) return this.uploadLargeFile(`/conversations/${conversationId}/files`, file, name);
    return this.request<AttachmentDTO>(`/conversations/${conversationId}/attachments`, {
      method: 'POST', body: file,
      headers: {
        'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(name), 'x-file-type': file.type || 'application/octet-stream',
        ...(voice ? { 'x-voice-note': '1', ...(voice.aiConsent === true ? { 'x-ai-consent': '1' } : {}), 'x-duration-ms': String(Math.round(voice.durationMs)), ...(voice.waveform?.length ? { 'x-waveform': voice.waveform.map((v) => v.toFixed(2)).join(',') } : {}) } : {}),
      },
    });
  }
  /** Vuelve a pedir la transcripción de una nota de voz que falló. */
  retryTranscription(attachmentId: string, aiConsent = false) {
    return this.request<AttachmentDTO>(`/attachments/${attachmentId}/transcribe`, { method: 'POST', json: { aiConsent } });
  }
  /**
   * Video ya comprimido (≤ 150 MB) por la ruta de stream (docs/VIDEO.md). Con XMLHttpRequest para informar el
   * progreso de subida (0–1) y cancelar con signal. Sin XHR (entornos raros) cae a fetch sin progreso.
   */
  async uploadVideo(conversationId: string, file: Blob, meta: { name: string; durationMs?: number; width?: number; height?: number },
    opts: { onProgress?: (p: number) => void; signal?: AbortSignal } = {}): Promise<AttachmentDTO> {
    const headers: Record<string, string> = {
      'content-type': file.type && file.type.startsWith('video/') ? file.type : 'video/mp4', 'x-file-name': encodeURIComponent(meta.name),
      ...(meta.durationMs ? { 'x-duration-ms': String(Math.round(meta.durationMs)) } : {}),
      ...(meta.width ? { 'x-width': String(Math.round(meta.width)) } : {}), ...(meta.height ? { 'x-height': String(Math.round(meta.height)) } : {}),
    };
    return this.postWithProgress<AttachmentDTO>(`/conversations/${conversationId}/videos`, file, headers, opts);
  }
  /** Una subida que dice cuánto lleva y se puede cancelar. Sin XHR cae a fetch, sin progreso. */
  private async postWithProgress<T>(path: string, body: Blob | FormData, headers: Record<string, string>, opts: { onProgress?: (p: number) => void; signal?: AbortSignal }): Promise<T> {
    if (typeof XMLHttpRequest === 'undefined') return this.request<T>(path, { method: 'POST', body, headers, signal: opts.signal });
    const generation = this.sessionGeneration;
    const once = () => new Promise<{ status: number; body: string }>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', this.url(path));
      xhr.withCredentials = true;
      xhr.setRequestHeader('x-tiecoms-client', this.opts.platform);
      xhr.setRequestHeader('x-tiecoms-contract', CONTRACT_VERSION);
      if (this.accessToken) xhr.setRequestHeader('authorization', `Bearer ${this.accessToken}`);
      for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);
      xhr.upload.onprogress = (e) => { if (e.lengthComputable && e.total) opts.onProgress?.(e.loaded / e.total); };
      xhr.onload = () => resolve({ status: xhr.status, body: xhr.responseText });
      xhr.onerror = () => reject(new ApiRequestError(0, 'network', 'No hay conexión'));
      xhr.onabort = () => reject(new ApiRequestError(0, 'canceled', 'Cancelado'));
      if (opts.signal) { if (opts.signal.aborted) { reject(new ApiRequestError(0, 'canceled', 'Cancelado')); return; } opts.signal.addEventListener('abort', () => xhr.abort(), { once: true }); }
      xhr.send(body);
    });
    if (this.accessToken && Date.now() > this.accessExp - 60_000) await this.refresh();
    this.assertSession(generation);
    this.sending++;
    let r;
    try {
      r = await once();
      if (r.status === 401 && (await this.refresh())) { this.assertSession(generation); r = await once(); }
    } finally { this.sending--; }
    this.assertSession(generation);
    if (r.status < 200 || r.status >= 300) throw await parseError(new Response(r.body || null, { status: r.status }));
    return JSON.parse(r.body) as T;
  }
  /** URL prefirmada de S3 para reproducir un video en streaming (o descargarlo con download). */
  videoPlayUrl(attachmentId: string, download = false) {
    return this.request<VideoPlayDTO>(`/attachments/${attachmentId}/play${download ? '?download=1' : ''}`);
  }
  /** Almacenamiento usado (solo medición). */
  myStorage() { return this.request<StorageUsageDTO>('/me/storage'); }
  orgStorage(orgId: string) { return this.request<StorageUsageDTO>(`/organizations/${orgId}/storage`); }
  /** Miniatura opcional (JPEG/PNG/WebP ≤ 512 KB) de un adjunto aún pendiente. */
  uploadAttachmentThumb(id: string, thumb: Blob) {
    return this.request<AttachmentDTO>(`/attachments/${id}/thumb`, { method: 'POST', body: thumb, headers: { 'content-type': 'application/octet-stream' } });
  }
  // ---------- Firmar PDFs ----------
  /** Mis firmas guardadas (PNG transparentes; url solo me sirve a mí). */
  listSignatures() { return this.request<{ signatures: SignatureDTO[] }>('/me/signatures'); }
  /** Guarda una firma o iniciales ya recortadas (PNG ≤ 512 KB). */
  createSignature(png: Blob, kind: SignatureDTO['kind'], source: SignatureDTO['source']) {
    return this.request<SignatureDTO>('/me/signatures', { method: 'POST', body: png, headers: { 'content-type': 'image/png', 'x-signature-kind': kind, 'x-signature-source': source } });
  }
  deleteSignature(id: string) { return this.request<{ ok: true }>(`/me/signatures/${id}`, { method: 'DELETE' }); }
  /** Historial «Documentos que firmé» (lo más reciente primero; before = nextBefore de la página anterior). */
  listSignings(q: { before?: string | null; limit?: number; q?: string } = {}) {
    const p = new URLSearchParams();
    if (q.before) p.set('before', q.before);
    if (q.limit) p.set('limit', String(q.limit));
    if (q.q?.trim()) p.set('q', q.q.trim());
    const qs = p.toString();
    return this.request<SigningHistoryPageDTO>(`/me/signings${qs ? `?${qs}` : ''}`);
  }
  /** Antes de firmar: si ya trae firma digital, si está cifrado y quién lo ha firmado en Chaggu. */
  signInfo(attachmentId: string) { return this.request<SignInfoDTO>(`/attachments/${attachmentId}/sign-info`); }
  /** Estampa las marcas en el servidor y responde en el hilo con el PDF firmado. Idempotente por clientMessageId. */
  signPdf(attachmentId: string, input: SignPdfInput) {
    return this.request<SignPdfResult>(`/attachments/${attachmentId}/sign`, { method: 'POST', json: input });
  }
  /** ¿Se pueden editar documentos en este servidor? */
  officeStatus() { return this.request<{ edit: boolean }>('/office/status'); }
  /** Abre la copia de trabajo de un Word, Excel o PowerPoint del chat; `path` es la página del editor. */
  officeSession(attachmentId: string, lang: 'es' | 'en') {
    return this.request<{ docId: string; name: string; canWrite: boolean; path: string }>(`/attachments/${attachmentId}/office-session`, { method: 'POST', json: { lang } });
  }
  /** Descarga autenticada (Bearer) de una ruta del API, p. ej. AttachmentDTO.url. */
  async fetchBlob(apiPath: string): Promise<Blob> {
    const generation = this.sessionGeneration;
    const privacyIdentity = this.getWaPathPrivacyIdentity(apiPath);
    const scope = waPathScope(apiPath);
    const assertPrivacy = () => {
      if (privacyIdentity !== this.getWaPathPrivacyIdentity(apiPath)) throw new ApiRequestError(409, 'wa_privacy_changed', 'El archivo de WhatsApp ya no está disponible.');
      if (scope && !this.isWaChatVisible(scope.accountId, scope.jid)) throw new ApiRequestError(404, 'wa_private', 'Archivo de WhatsApp no disponible.');
    };
    assertPrivacy();
    const path = apiPath.replace(/^\/api\/v1/, '');
    if (this.accessToken && Date.now() > this.accessExp - 30_000) await this.refresh();
    this.assertSession(generation);
    assertPrivacy();
    let res = await this.raw(path);
    this.assertSession(generation);
    assertPrivacy();
    if (res.status === 401 && (await this.refresh())) { this.assertSession(generation); assertPrivacy(); res = await this.raw(path); this.assertSession(generation); assertPrivacy(); }
    if (!res.ok) {
      if (res.status === 404 && scope) this.invalidateWaPrivacy({ type: 'wa.privacy', accountId: scope.accountId, jids: [scope.jid!] });
      throw await parseError(res);
    }
    const blob = await res.blob();
    this.assertSession(generation);
    assertPrivacy();
    return blob;
  }

  /** Conversación lateral privada desde un mensaje (no publica nada en el origen). */
  async openSide(conversationId: string, input: { messageId?: string; issueId?: string; userIds: string[]; question?: string }) {
    const r = await this.request<{ id: string }>(`/conversations/${conversationId}/side`, { method: 'POST', json: input });
    await this.loadBootstrap();
    return r;
  }
  /** Nuevo chat: una persona → directo (reutiliza el existente); varias → chat grupal. */
  async createChat(userIds: string[], name?: string) {
    const r = await this.request<{ id: string; kind: 'direct' | 'multi' }>('/chats', { method: 'POST', json: { userIds, ...(name ? { name } : {}) } });
    await this.loadBootstrap();
    return r;
  }
  /** Foto de grupo o chat: bytes de la imagen (PNG, JPG o WebP, ≤ 3 MB). */
  async setConversationAvatar(conversationId: string, image: Blob) {
    const r = await this.request<{ avatarUrl: string }>(`/conversations/${conversationId}/avatar`, { method: 'POST', body: image, headers: { 'content-type': image.type || 'image/jpeg' } });
    await this.loadBootstrap();
    return r;
  }
  async removeConversationAvatar(conversationId: string) {
    const r = await this.request<{ avatarUrl: null }>(`/conversations/${conversationId}/avatar`, { method: 'DELETE' });
    await this.loadBootstrap();
    return r;
  }

  /** Carga hacia atrás hasta tener el mensaje con ese seq (para saltar a un mensaje de origen). */
  async ensureMessage(conversationId: string, seq: number) {
    const generation=this.sessionGeneration;
    await this.openConversation(conversationId);
    this.assertSession(generation);
    if (this.state.conversations[conversationId]?.messages.some((m)=>m.seq===seq)) return true;
    // Keep one continuous window. Merging a distant /around page would leave an
    // unread gap that loadOlder cannot fill, and could advance the read cursor past it.
    // An explicit jump may load at most 2,000 messages; callers offer Retry beyond that.
    for (let guard=0; guard<20; guard++) {
      this.assertSession(generation);
      const current=this.state.conversations[conversationId];
      if(!current?.loaded) return false;
      if(current.messages.some((message)=>message.seq===seq)) return true;
      if(!current.hasMore || (current.messages[0]?.seq ?? 0)<=seq) return false;
      if(!await this.loadOlder(conversationId,100)) return false;
    }
    return this.state.conversations[conversationId]?.messages.some((message)=>message.seq===seq) ?? false;
  }

  patchPersonalPreferences(input: import('zod').z.infer<typeof import('@tiecoms/contracts').PersonalPreferencesPatchInput>) {
    return this.request<import('@tiecoms/contracts').PersonalPreferencesDTO>('/me/personal-preferences',{method:'PATCH',json:input});
  }
  async setAvailability(input: {mode:import('@tiecoms/contracts').AvailabilityMode|null;until?:string|null}) {
    const r=await this.request<{availability:import('@tiecoms/contracts').AvailabilityDTO}>('/me/availability',{method:'PUT',json:input});
    this.patchMe({availability:r.availability}); return r.availability;
  }

  // ---------- Espacios, grupos, invitaciones ----------
  async createWorkspace(input: { name: string; department?: string }) {
    const r = await this.request<{ id: string; generalConversationId: string }>('/workspaces', { method: 'POST', json: input });
    await this.loadBootstrap();
    return r;
  }
  async createConversation(workspaceId: string, input: { name: string; kind: 'group' | 'internal'; level: 'directivo' | 'operativo' | null; memberIds: string[] }) {
    const r = await this.request<{ id: string }>(`/workspaces/${workspaceId}/conversations`, { method: 'POST', json: input });
    await this.loadBootstrap();
    return r;
  }
  async addMembers(conversationId: string, userIds: string[], history: 'now' | 'all') {
    const r = await this.request<{ added: string[] }>(`/conversations/${conversationId}/members`, { method: 'POST', json: { userIds, history } });
    await this.loadBootstrap();
    return r;
  }
  async removeMember(conversationId: string, userId: string) {
    await this.request(`/conversations/${conversationId}/members/${userId}`, { method: 'DELETE' });
    await this.loadBootstrap();
  }
  /** Nombrar o quitar admin del grupo (como WhatsApp). */
  async setMemberAdmin(conversationId: string, userId: string, admin: boolean) {
    const r = await this.request<{ adminIds: string[] }>(`/conversations/${conversationId}/members/${userId}/admin`, { method: 'PUT', json: { admin } });
    this.patchConversationMeta(conversationId, { adminIds: r.adminIds });
    await this.loadBootstrap();
    return r;
  }
  /** Rol de una persona en el grupo (CH125). A los demás les llega con members.changed; aquí no hace falta recargar todo. */
  async setMemberTag(conversationId: string, userId: string, tag: string | null) {
    const r = await this.request<{ memberTags: Record<string, string> }>(`/conversations/${conversationId}/members/${userId}/tag`, { method: 'PUT', json: { tag } });
    this.patchConversationMeta(conversationId, { memberTags: r.memberTags });
    return r;
  }
  listIntegrations(conversationId: string) {
    return this.request<{ integrations: IntegrationDTO[]; canConfigure: boolean }>(`/conversations/${conversationId}/integrations`);
  }
  createIntegration(conversationId: string, input: { name: string; outgoingUrl?: string | null }) {
    return this.request<IntegrationSecretDTO>(`/conversations/${conversationId}/integrations`, { method: 'POST', json: input });
  }
  updateIntegration(id: string, input: { name?: string; outgoingUrl?: string | null; rotateOutgoingSecret?: boolean }) {
    return this.request<{ integration: IntegrationDTO; outgoingSecret: string | null }>(`/integrations/${id}`, { method: 'PATCH', json: input });
  }
  rotateIntegrationToken(id: string) {
    return this.request<IntegrationSecretDTO>(`/integrations/${id}/rotate`, { method: 'POST', json: {} });
  }
  revokeIntegration(id: string) {
    return this.request<{ ok: true }>(`/integrations/${id}`, { method: 'DELETE' });
  }
  async openDirect(userId: string) {
    const r = await this.request<{ id: string }>('/directs', { method: 'POST', json: { userId } });
    await this.loadBootstrap();
    return r;
  }
  createInvitation(workspaceId: string, input: { email?: string; role: 'member' | 'guest' | 'admin'; conversationIds: string[]; expiresInDays?: number; accessUntil?: string; history?: 'now' | 'all'; lang?: 'es' | 'en'; multiUse?: boolean }) {
    return this.request<InvitationCreatedDTO>(`/workspaces/${workspaceId}/invitations`, { method: 'POST', json: input });
  }
  /** El «+» de Grupos: grupo interno, en una relación existente o en una relación nueva (ver docs/GRUPOS.md). */
  async createGroup(input: CreateGroupRequest) {
    const r = await this.request<CreateGroupResultDTO>('/groups', { method: 'POST', json: input });
    await this.loadBootstrap();
    return r;
  }
  /** Archivar un grupo (quien lo administra). Si era el último de un espacio, el espacio también se archiva. */
  async archiveGroup(conversationId: string) {
    const r = await this.request<{ archived: boolean; workspaceArchived: boolean }>(`/conversations/${conversationId}/archive`, { method: 'POST', json: {} });
    await this.loadBootstrap();
    return r;
  }
  /** Entrada automática por dominio verificado (solo owner/admin). */
  async setJoinPolicy(orgId: string, joinPolicy: 'invite' | 'auto') {
    await this.request(`/organizations/${orgId}/join-policy`, { method: 'PUT', json: { joinPolicy } });
    await this.loadBootstrap();
  }
  /** CH102: cambiar el nombre de un grupo (quien lo administra; en chats grupales, cualquiera). */
  async renameConversation(conversationId: string, name: string) {
    const r = await this.request<{ name: string }>(`/conversations/${conversationId}/name`, { method: 'PUT', json: { name } });
    await this.loadBootstrap();
    return r;
  }
  /** CH102: cambiar el nombre de la empresa (solo owner/admin). */
  async renameOrg(orgId: string, name: string) {
    const r = await this.request<{ name: string; mark: string }>(`/organizations/${orgId}/name`, { method: 'PUT', json: { name } });
    await this.loadBootstrap();
    return r;
  }
  /** Origen del API ('' = mismo origen). Para abrir rutas públicas fuera de request() (p. ej. el iframe de un comunicado). */
  get apiOrigin() { return this.opts.baseUrl; }
  /** CH102 Comunicados vigentes (público; docs/COMUNICADOS.md). */
  loadAnnouncements(platform: AnnouncementPlatform, signedIn: boolean) {
    return this.request<{ announcements: AnnouncementDTO[] }>(`/announcements/active?platform=${platform}&signedIn=${signedIn ? 1 : 0}`);
  }
  adminAnnouncements() { return this.request<{ announcements: AnnouncementAdminDTO[] }>('/admin/announcements'); }
  saveAnnouncement(id: string | null, input: AnnouncementInput) {
    return this.request<AnnouncementAdminDTO>(id ? `/admin/announcements/${id}` : '/admin/announcements', { method: id ? 'PUT' : 'POST', json: input });
  }
  deleteAnnouncement(id: string) { return this.request<{ ok: true }>(`/admin/announcements/${id}`, { method: 'DELETE' }); }
  /** Seguridad: cierra la sesión de una persona de mi empresa en todos sus dispositivos (solo owner/admin). */
  signOutMember(orgId: string, userId: string, reason?: string) {
    return this.request<{ sessions: number }>(`/organizations/${orgId}/members/${userId}/sign-out`, { method: 'POST', json: { reason: reason?.trim() || null } });
  }
  /** «¿Es la tuya?»: otra empresa dice ser de mi dominio y yo estoy a mi nombre (docs/REGISTRO.md). */
  async companyMatch(): Promise<CompanyMatchDTO | null> { return (await this.request<CompanyMatchResultDTO>('/me/company-match')).match; }
  /** Es la mía (pide entrar, o entra) o no lo es (abre la mía, con ese dominio). `orgId`: por cuál contesta. */
  async answerCompanyMatch(input: { mine: boolean; orgId: string; orgName?: string }) {
    const r = await this.request<CompanyMatchResultDTO>('/me/company-match', { method: 'POST', json: input });
    if (r.done === 'joined' || r.done === 'created') await this.loadBootstrap();
    return r;
  }
  /** Quien administra contesta a quien pide entrar a la empresa. */
  answerJoinRequest(orgId: string, userId: string, accept: boolean) {
    return this.request<{ status: 'added' | 'declined' }>(`/organizations/${orgId}/requests/${userId}`, { method: 'POST', json: { accept } });
  }
  /** Supervisión: grupos donde está la gente de mi empresa (solo owner/admin). */
  loadOversight(orgId: string) {
    return this.request<OversightDTO>(`/organizations/${orgId}/oversight`);
  }
  /** Mensajes de un grupo en solo lectura (supervisión): no toca la caché de conversaciones. */
  readOnlyMessages(conversationId: string, before?: number) {
    return this.request<{ messages: MessageDTO[]; hasMore: boolean }>(`/conversations/${conversationId}/messages?limit=50${before ? `&before=${before}` : ''}`);
  }
  async previewInvitation(token: string): Promise<InvitationPreviewDTO> {
    const res = await this.raw(`/invitations/${encodeURIComponent(token)}`, {}, false);
    if (!res.ok) throw await parseError(res);
    return res.json();
  }
  /** Acepta una invitación a un espacio o (con kind 'org') a una empresa y sus grupos. `workspaceId` puede ser null en una de empresa sin grupos. */
  async acceptInvitation(token: string) {
    const r = await this.request<{ workspaceId: string | null; conversationIds: string[]; orgId?: string; kind?: 'workspace' | 'org' }>(`/invitations/${encodeURIComponent(token)}/accept`, { method: 'POST', json: {} });
    await this.loadBootstrap();
    return r;
  }
  /**
   * Invitar a un colega a mi empresa. Con `conversationIds` entra también a esos grupos (cualquier miembro
   * puede, desde un grupo donde participa); `multiUse` = enlace y código para varias personas.
   */
  createOrgInvitation(orgId: string, input: { email?: string; role?: 'member' | 'admin'; lang?: 'es' | 'en'; workspaceId?: string; conversationIds?: string[]; history?: 'now' | 'all'; multiUse?: boolean; expiresInDays?: number } = {}) {
    return this.request<OrgInvitationCreatedDTO>(`/organizations/${orgId}/invitations`, { method: 'POST', json: input });
  }
  /** Invitaciones con correo aún sin aceptar de una empresa o un espacio. */
  async listInvitations(scope: 'organizations' | 'workspaces', id: string) {
    return (await this.request<{ invitations: PendingInvitationDTO[] }>(`/${scope}/${id}/invitations`)).invitations;
  }
  /** Reenvía el correo con un enlace nuevo (el anterior deja de servir). */
  resendInvitation(scope: 'organizations' | 'workspaces', id: string, invitationId: string) {
    return this.request<{ token: string; /** El enlace nuevo, por si el correo no sale. */ url?: string; emailSent: boolean; emailStatus: 'sent' | 'failed' | 'skipped' }>(`/${scope}/${id}/invitations/${invitationId}/resend`, { method: 'POST', json: {} });
  }
  revokeInvitation(scope: 'organizations' | 'workspaces', id: string, invitationId: string) {
    return this.request<{ ok: true }>(`/${scope}/${id}/invitations/${invitationId}`, { method: 'DELETE' });
  }
  async previewOrgInvitation(token: string): Promise<OrgInvitationPreviewDTO> {
    const res = await this.raw(`/org-invitations/${encodeURIComponent(token)}`, {}, false);
    if (!res.ok) throw await parseError(res);
    return res.json();
  }
  sessions() { return this.request<{ sessions: { id: string; deviceName: string; platform: string; lastSeenAt: string }[]; current: string }>('/sessions'); }
  revokeSession(id: string) { return this.request(`/sessions/${id}`, { method: 'DELETE' }); }
  // Conector MCP para IAs (Claude, Codex…): el token se muestra una sola vez.
  mcpTokens() { return this.request<{ tokens: McpTokenInfo[] }>('/me/mcp-tokens'); }
  createMcpToken(name: string, opts: { scopes?: string[] | null; waAccountIds?: string[] | null; expiresAt?: string | null } = {}) {
    return this.request<{ id: string; name: string; token: string }>('/me/mcp-tokens', { method: 'POST', json: { name, ...opts } });
  }
  updateMcpToken(id: string, opts: { scopes?: string[] | null; waAccountIds?: string[] | null; expiresAt?: string | null }) { return this.request(`/me/mcp-tokens/${id}`, { method: 'PATCH', json: opts }); }
  mcpActivity(tokenId?: string) { return this.request<{ activity: { app: string; tool: string; target: string | null; items: number; ok: boolean; error: string | null; at: string }[] }>(`/me/mcp-activity${tokenId ? `?tokenId=${tokenId}` : ''}`); }
  readingList(state: 'pending' | 'seen' | 'all' = 'pending', source: 'whatsapp' | 'chaggu' | 'all' = 'all') { return this.request<{ items: ReadingItemInfo[]; pendingWhatsApp: number }>(`/reading?state=${state}&source=${source}`); }
  readingDigest(opts: { ids?: string[]; markRead?: boolean; source?: 'whatsapp' | 'chaggu' | 'all' } = {}) {
    return this.request<{ digest: string; items: (Pick<ReadingItemInfo, 'id' | 'url' | 'title' | 'from' | 'kind'> & { summary: string | null; basis: string | null; topic: string | null; markedRead: boolean })[]; remaining: number }>('/reading/digest', { method: 'POST', json: opts });
  }
  setReadingSeen(ids: string[], seen: boolean) { return this.request('/reading/state', { method: 'PUT', json: { ids, seen } }); }
  addReading(url: string) { return this.request<{ id: string; url: string }>('/reading', { method: 'POST', json: { url } }); }
  waDrafts() { return this.request<{ drafts: WaDraftInfo[] }>('/whatsapp/drafts'); }
  sendWaDraft(id: string, text?: string) { return this.request<{ status: string; error?: string }>(`/whatsapp/drafts/${id}/send`, { method: 'POST', json: text ? { text } : {} }); }
  discardWaDraft(id: string) { return this.request(`/whatsapp/drafts/${id}`, { method: 'DELETE' }); }
  revokeMcpToken(id: string) { return this.request(`/me/mcp-tokens/${id}`, { method: 'DELETE' }); }

  // ---------- Guardados, encuestas, respuestas, comunidades y espacio anónimo (CH125) ----------
  private patchMessage(conversationId: string, id: string, fn: (m: MessageDTO) => MessageDTO) {
    const local = this.state.conversations[conversationId];
    if (local?.messages.some((m) => m.id === id)) this.setConv(conversationId, { messages: local.messages.map((m) => (m.id === id ? fn(m) : m)) });
  }

  /** Qué tengo guardado. Un servidor anterior no lo conoce: queda en null y la app no lo ofrece. */
  async loadSaved(): Promise<SavedIndexDTO> {
    for (;;) {
      await this.savedGoing;
      const turn = this.savedTurn;
      const saved = await this.request<SavedIndexDTO>('/saved/index');
      if (turn === this.savedTurn) { this.set({ saved }); return saved; }
      // Guardé o quité algo mientras venía: esta lista es de antes y desharía por un instante lo que acabo de tocar.
    }
  }
  private savedTurn = 0;
  private savedGoing: Promise<unknown> = Promise.resolve();
  private patchSaved(id: string, folderId: string | null | undefined) {
    const s = this.state.saved;
    if (!s) return;
    const messages = { ...s.messages };
    if (folderId === undefined) delete messages[id]; else messages[id] = folderId;
    const count = (f: string) => Object.values(messages).filter((x) => x === f).length;
    this.set({ saved: { total: s.total + Number(id in messages) - Number(id in s.messages), messages, folders: s.folders.map((f) => ({ ...f, count: count(f.id) })) } });
  }
  /** Se pinta ya; si el servidor no lo acepta, solo ese mensaje vuelve a como estaba. */
  private async changeSaved(id: string, folderId: string | null | undefined, sending: Promise<unknown>) {
    const was = this.state.saved?.messages[id];
    this.savedTurn++;
    this.patchSaved(id, folderId);
    this.savedGoing = Promise.allSettled([this.savedGoing, sending]);
    try { await sending; } catch (e) { this.patchSaved(id, was); throw e; }
  }
  /** Guarda un mensaje, o lo mueve de carpeta (null = sin carpeta). */
  saveMessage(id: string, folderId?: string | null) {
    return this.changeSaved(id, folderId === undefined ? this.state.saved?.messages[id] ?? null : folderId,
      this.request(`/saved/messages/${id}`, { method: 'PUT', json: folderId === undefined ? {} : { folderId } }));
  }
  unsaveMessage(id: string) { return this.changeSaved(id, undefined, this.request(`/saved/messages/${id}`, { method: 'DELETE' })); }
  listSaved(q: { folder?: string; kind?: SavedKind; q?: string; before?: string; limit?: number } = {}, signal?: AbortSignal) {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== '') p.set(k, String(v));
    return this.request<SavedPageDTO>(`/saved?${p}`, { signal });
  }
  async createSavedFolder(name: string) { const f = await this.request<SavedFolderDTO>('/saved/folders', { method: 'POST', json: { name } }); await this.loadSaved(); return f; }
  async renameSavedFolder(id: string, name: string) { await this.request(`/saved/folders/${id}`, { method: 'PATCH', json: { name } }); await this.loadSaved(); }
  async deleteSavedFolder(id: string) { await this.request(`/saved/folders/${id}`, { method: 'DELETE' }); await this.loadSaved(); }

  private pollTurns = new PollTurns();
  /** Vota (o quita el voto con la lista vacía). Se pinta ya; el servidor confirma con los votos de todos. */
  async votePoll(m: MessageDTO, optionIds: string[]) {
    const me = this.state.data?.me.id, now = this.state.conversations[m.conversationId]?.messages.find((x) => x.id === m.id) ?? m;
    const r = await this.pollTurns.vote(m.id, now.poll?.mine ?? [], optionIds,
      (ids) => this.patchMessage(m.conversationId, m.id, (x) => (x.poll ? { ...x, poll: pollAfterVote(x.poll, ids, me) } : x)),
      () => this.request<{ message: MessageDTO }>(`/messages/${m.id}/poll/vote`, { method: 'PUT', json: { optionIds }, signal: AbortSignal.timeout?.(15_000) }));
    if (r) this.upsertLocal(r.message);
  }
  /** Voté desde otro de mis dispositivos, o es el eco de lo que acabo de tocar. De una encuesta secreta no llega qué elegí: se le pregunta al servidor. */
  private async votedElsewhere(conversationId: string, messageId: string, optionIds?: string[]) {
    if (this.pollTurns.want(messageId) || !this.state.conversations[conversationId]?.messages.some((m) => m.id === messageId && m.poll)) return;
    const mine = optionIds ?? (await this.pollVotes(messageId).catch(() => null))?.mine;
    if (mine && !this.pollTurns.want(messageId)) this.patchMessage(conversationId, messageId, (m) => (m.poll ? { ...m, poll: { ...m.poll, mine } } : m));
  }
  /** Con más de 60 votos el mensaje no trae quién votó qué: se pide al abrir la lista. */
  pollVotes(messageId: string) { return this.request<{ poll: PollDTO }>(`/messages/${messageId}/poll`).then((r) => r.poll); }
  async closePoll(m: MessageDTO) { this.upsertLocal((await this.request<{ message: MessageDTO }>(`/messages/${m.id}/poll/close`, { method: 'POST', json: {} })).message); }

  /** Lo que me piden en un chat (lista completa, del más viejo al más nuevo). */
  private applyAsks(conversationId: string, asks: PendingAskDTO[]) {
    this.patchConversationMeta(conversationId, { asks: asks.length ? asks : undefined });
    // En un grupo grande el mensaje no trae quién va en qué: si ya no está pendiente, cumplí (quizá desde otro dispositivo).
    const local = this.state.conversations[conversationId];
    const left = new Set(asks.map((a) => a.messageId));
    if (local?.messages.some((m) => m.ask?.mine === 'pending' && !left.has(m.id))) {
      this.setConv(conversationId, { messages: local.messages.map((m) => (m.ask?.mine === 'pending' && !left.has(m.id) ? { ...m, ask: { ...m.ask, mine: 'done' as const } } : m)) });
    }
  }
  private async askAction(m: Pick<MessageDTO, 'id' | 'conversationId'>, action: 'confirm' | 'decline' | 'withdraw', json: object = {}) {
    const r = await this.request<{ message: MessageDTO }>(`/messages/${m.id}/ask/${action}`, { method: 'POST', json });
    this.upsertLocal(r.message);
    if (action !== 'withdraw') this.applyAsks(m.conversationId, (this.state.data?.conversations.find((c) => c.id === m.conversationId)?.asks ?? []).filter((a) => a.messageId !== m.id));
  }
  confirmAsk(m: Pick<MessageDTO, 'id' | 'conversationId'>) { return this.askAction(m, 'confirm'); }
  /** «No puedo responder ahora»: libera el chat y le avisa a quien preguntó. */
  declineAsk(m: Pick<MessageDTO, 'id' | 'conversationId'>, note?: string) { return this.askAction(m, 'decline', note?.trim() ? { note: note.trim() } : {}); }
  withdrawAsk(m: Pick<MessageDTO, 'id' | 'conversationId'>) { return this.askAction(m, 'withdraw'); }
  /** Confirma de una vez todo lo que solo pide «Recibido» en un chat. */
  async confirmAsks(conversationId: string) {
    const r = await this.request<{ confirmed: number; asks: PendingAskDTO[] }>(`/conversations/${conversationId}/asks/confirm`, { method: 'POST', json: {} });
    this.applyAsks(conversationId, r.asks);
    return r.confirmed;
  }
  askDetail(messageId: string) { return this.request<{ ask: AskDTO }>(`/messages/${messageId}/ask`).then((r) => r.ask); }
  askProof(messageId: string) { return this.request<AskProofDTO>(`/messages/${messageId}/ask/proof`); }

  private communityTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Cambió una comunidad. Si no la tengo, me acaban de sumar. Se espacia: entran muchas personas seguidas y avisa a todas. */
  private communityChanged(id: string) {
    if (!this.state.data?.workspaces.some((w) => w.id === id)) return this.scheduleBootstrap();
    if (this.communityTimers.has(id)) return;
    this.communityTimers.set(id, setTimeout(() => { this.communityTimers.delete(id); void this.loadCommunity(id).catch(() => {}); }, 300 + Math.random() * 1200));
  }
  /** Lo que una empresa cuenta de sí misma: lema, descripción, productos… Un servidor anterior no lo tiene (404). */
  async loadCompany(id: string, /** Para guardar encima hay que partir de lo que hay ahora, no de lo de hace unos segundos. */ now = false): Promise<OrgProfileDTO> {
    const p = await this.sharedGet<OrgProfileDTO>(`/organizations/${id}/profile`, now ? 0 : undefined);
    this.set({ companies: { ...this.state.companies, [id]: p } });
    return p;
  }
  /** Lo que se guarda del perfil de una empresa queda a la vista de una, sin volver a pedirlo. */
  private keepCompany(id: string, p: Partial<OrgProfileDTO>) {
    // Lo pedido hace unos segundos ya no es lo que hay.
    this.sharedGets.delete(`/organizations/${id}/profile`);
    const was = this.state.companies[id];
    if (was) this.set({ companies: { ...this.state.companies, [id]: { ...was, ...p } } });
  }
  async saveCompany(id: string, input: OrgProfilePatch): Promise<OrgProfileDTO> {
    const p = await this.request<OrgProfileDTO>(`/organizations/${id}/profile`, { method: 'PUT', json: input });
    this.keepCompany(id, p);
    return p;
  }
  /** Una foto para la portada, lo que ofrece o la galería. Queda en el perfil cuando se guarda. */
  addShowPhoto(owner: ShowOwner, image: Blob) { return this.request<ShowPhotoDTO>(`/${owner.kind === 'company' ? 'organizations' : 'communities'}/${owner.id}/photos`, { method: 'POST', body: image, headers: { 'content-type': image.type || 'image/jpeg' } }); }
  /** Lee una página web y propone el perfil: no guarda nada. */
  suggestShow(owner: ShowOwner, url: string, lang: 'es' | 'en') { return this.request<ShowSuggestDTO>(owner.kind === 'company' ? `/organizations/${owner.id}/profile/suggest` : `/communities/${owner.id}/suggest`, { method: 'POST', json: { url, lang } }); }
  /** Los papeles para contratar: RUT, cámara de comercio, certificación bancaria, portafolio. */
  async addCompanyDocument(id: string, file: Blob, about: OrgDocumentInput): Promise<OrgDocumentDTO[]> {
    const q = new URLSearchParams({ kind: about.kind, name: about.name, ...(about.issuedOn ? { issuedOn: about.issuedOn } : {}) });
    const { documents } = await this.request<{ documents: OrgDocumentDTO[] }>(`/organizations/${id}/documents?${q}`, { method: 'POST', body: file, headers: { 'content-type': 'application/octet-stream' } });
    this.keepCompany(id, { documents });
    return documents;
  }
  async removeCompanyDocument(id: string, documentId: string): Promise<OrgDocumentDTO[]> {
    const { documents } = await this.request<{ documents: OrgDocumentDTO[] }>(`/organizations/${id}/documents/${documentId}`, { method: 'DELETE' });
    this.keepCompany(id, { documents });
    return documents;
  }
  /** Una dirección que dura cinco minutos. */
  openCompanyDocument(id: string, documentId: string) { return this.request<{ url: string; name: string; type: string }>(`/organizations/${id}/documents/${documentId}`); }
  /** Las empresas de una comunidad, con lo que ofrece cada una. */
  communityCompanies(id: string) { return this.request<{ companies: CommunityCompanyDTO[] }>(`/communities/${id}/companies`).then((r) => r.companies); }
  async loadCommunity(id: string): Promise<CommunityDTO> {
    let c: CommunityDTO;
    try { c = await this.request<CommunityDTO>(`/communities/${id}`); }
    catch (e) {
      // Me sacaron, me salí o la archivaron.
      if (e instanceof ApiRequestError && e.status === 404) { const { [id]: _, ...communities } = this.state.communities; this.set({ communities }); this.scheduleBootstrap(); }
      throw e;
    }
    this.putCommunity(c);
    const known = new Set(this.state.data?.people.map((p) => p.id));
    if (c.memberIds.some((p) => p !== this.state.data?.me.id && !known.has(p))) this.scheduleBootstrap();
    return c;
  }
  private putCommunity(c: CommunityDTO) {
    const { description, icon, color, photoUrl, coverUrl, announcementsId, joinPolicy, membersCreate, anon, requests, more, boards, store } = c;
    this.set({ communities: { ...this.state.communities, [c.id]: c } });
    this.patchCommunity(c.id, () => ({ description, icon, color, photoUrl, coverUrl, announcementsId, joinPolicy, membersCreate, anon, requests, more, boards, store }), { name: c.name, memberIds: c.memberIds });
    this.bootDirty = true; this.schedulePersist();
  }
  /** Lo que se ve de la comunidad en la lista de chats (y en su página, si está abierta). */
  private patchCommunity(id: string, fn: (c: CommunityInfoDTO) => Partial<CommunityInfoDTO>, space: { name?: string; memberIds?: string[] } = {}) {
    const d = this.state.data, w = d?.workspaces.find((x) => x.id === id);
    if (!d || !w?.community) return;
    const patch = fn(w.community), open = this.state.communities[id];
    this.set({
      data: { ...d, workspaces: d.workspaces.map((x) => (x.id === id ? { ...x, ...space, community: { ...x.community!, ...patch } } : x)) },
      ...(open ? { communities: { ...this.state.communities, [id]: { ...open, ...patch } } } : {}),
    });
  }
  /** Tras un cambio mío: la comunidad y, si nació o murió un grupo, la lista de chats. */
  private async afterCommunity<T>(id: string, work: Promise<T>, lists = false): Promise<T> {
    const r = await work;
    await Promise.all([this.loadCommunity(id).catch(() => {}), lists ? this.loadBootstrap().catch(() => {}) : null]);
    return r;
  }
  discoverCommunities() { return this.request<{ communities: CommunityCardDTO[] }>('/communities/discover').then((r) => r.communities); }
  async createCommunity(input: CreateCommunityInput) {
    const r = await this.request<{ id: string; announcementsId: string; conversationIds: string[] }>('/communities', { method: 'POST', json: input });
    await this.loadBootstrap();
    return r;
  }
  updateCommunity(id: string, patch: { name?: string; description?: string; icon?: string | null; color?: string | null; joinPolicy?: 'invite' | 'org'; membersCreate?: boolean; anonWords?: string[]; show?: CommunityShowPatch }) {
    return this.afterCommunity(id, this.request(`/communities/${id}`, { method: 'PATCH', json: patch }));
  }
  setCommunityPhoto(id: string, blob: Blob) { return this.afterCommunity(id, this.request(`/communities/${id}/avatar`, { method: 'PUT', body: blob, headers: { 'content-type': blob.type || 'image/jpeg' } })); }
  removeCommunityPhoto(id: string) { return this.afterCommunity(id, this.request(`/communities/${id}/avatar`, { method: 'DELETE' })); }
  joinCommunity(id: string) { return this.afterCommunity(id, this.request(`/communities/${id}/join`, { method: 'POST', json: {} }), true); }
  /** Enlace para entrar: vale para cualquier empresa. */
  communityInvite(id: string) { return this.request<{ url: string; expiresAt: string | null }>(`/communities/${id}/invite`, { method: 'POST', json: {} }); }
  /** `force`: ya se le avisó que hay compras pagadas (conflict, reason «store_paid»). */
  async archiveCommunity(id: string, force = false) { await this.request(`/communities/${id}${force ? '?force=true' : ''}`, { method: 'DELETE' }); await this.loadBootstrap(); }
  createCommunityGroup(id: string, input: { name: string; description?: string; access?: Exclude<CommunityAccess, 'announcements'>; anon?: boolean; memberIds?: string[] }) {
    return this.afterCommunity(id, this.request<{ conversationId: string }>(`/communities/${id}/groups`, { method: 'POST', json: input }), true);
  }
  updateCommunityGroup(id: string, conversationId: string, patch: { description?: string; access?: Exclude<CommunityAccess, 'announcements'>; anon?: boolean }) {
    return this.afterCommunity(id, this.request(`/communities/${id}/groups/${conversationId}`, { method: 'PATCH', json: patch }), patch.anon !== undefined);
  }
  joinCommunityGroup(id: string, conversationId: string) {
    return this.afterCommunity(id, this.request<{ conversationId: string; joined: boolean }>(`/communities/${id}/groups/${conversationId}/join`, { method: 'POST', json: {} }), true);
  }
  /** Pedir entrar a un grupo privado. Si mientras tanto se abrió, entro de una vez. */
  async requestCommunityGroup(id: string, conversationId: string) {
    const r = await this.request<{ conversationId: string; joined: boolean; requested: boolean }>(`/communities/${id}/groups/${conversationId}/request`, { method: 'POST', json: {} });
    return this.afterCommunity(id, Promise.resolve(r), r.joined);
  }
  cancelCommunityRequest(id: string, conversationId: string) { return this.afterCommunity(id, this.request(`/communities/${id}/groups/${conversationId}/request`, { method: 'DELETE' })); }
  answerCommunityRequest(id: string, conversationId: string, userId: string, accept: boolean | null) {
    return this.afterCommunity(id, this.request(`/communities/${id}/groups/${conversationId}/requests/${userId}`, { method: 'POST', json: { accept } }));
  }
  addCommunityMembers(id: string, userIds: string[]) { return this.afterCommunity(id, this.request<{ added: string[] }>(`/communities/${id}/members`, { method: 'POST', json: { userIds } })); }
  /** Salir, o sacar a alguien. `force`: aunque tenga una entrada pagada o un pago por confirmar (conflict, reason «has_purchases»). */
  async removeCommunityMember(id: string, userId: string, force = false) {
    const work = this.request(`/communities/${id}/members/${userId}${force ? '?force=true' : ''}`, { method: 'DELETE' });
    if (userId !== this.state.data?.me.id) return void (await this.afterCommunity(id, work));
    await work;
    const { [id]: _, ...communities } = this.state.communities;
    this.set({ communities });
    await this.loadBootstrap();
  }
  setCommunityAdmin(id: string, userId: string, admin: boolean) { return this.afterCommunity(id, this.request(`/communities/${id}/members/${userId}/admin`, { method: 'PUT', json: { admin } })); }

  /** Lo que publiqué desde aquí, para no contarlo como nuevo; y los avisos que llegaron mientras se publicaba. */
  private anonOwn = new Set<string>();
  private anonPosting = 0;
  private anonHeld: Extract<AccountEvent, { type: 'anon.updated' }>[] = [];
  private anonChanged(e: Extract<AccountEvent, { type: 'anon.updated' }>) {
    if (e.what === 'post' && this.anonPosting) { this.anonHeld.push(e); return; }
    const r = this.state.anonRevision, next = { ...r };
    for (const k of [e.communityId, e.roomId, e.postId]) next[k] = (r[k] ?? 0) + 1;
    this.set({ anonRevision: next });
    if (e.what === 'post' && !this.anonOwn.has(e.postId)) this.patchAnonUnread(e.communityId, e.roomId, (n) => n + 1);
  }
  /** Lo nuevo de un grupo anónimo, o de todos. El total es la suma. */
  private patchAnonUnread(id: string, roomId: string | null, fn: (n: number) => number) {
    this.patchCommunity(id, (c) => {
      if (!c.anon) return {};
      const rooms = c.anon.rooms.map((x) => (!roomId || x.id === roomId ? { ...x, unread: Math.max(0, fn(x.unread)) } : x));
      return { anon: { rooms, unread: rooms.reduce((n, x) => n + x.unread, 0) } };
    });
  }
  createAnonRoom(communityId: string, input: { name: string; icon?: string | null; description?: string }) {
    return this.afterCommunity(communityId, this.request<{ roomId: string }>(`/communities/${communityId}/rooms`, { method: 'POST', json: input }));
  }
  updateAnonRoom(communityId: string, roomId: string, patch: { name?: string; icon?: string | null; description?: string; archived?: boolean }) {
    return this.afterCommunity(communityId, this.request(`/communities/${communityId}/rooms/${roomId}`, { method: 'PATCH', json: patch }));
  }
  /** Lo de un grupo anónimo; sin `room`, lo de todos los de la comunidad. */
  anonFeed(communityId: string, q: { room?: string; sort?: AnonSort; tag?: AnonTag; q?: string; mine?: boolean; offset?: number; limit?: number } = {}, signal?: AbortSignal) {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== '' && v !== false) p.set(k, v === true ? '1' : String(v));
    return this.request<AnonFeedDTO>(`/communities/${communityId}/anon?${p}`, { signal });
  }
  async anonSeen(communityId: string, roomId?: string) {
    this.patchAnonUnread(communityId, roomId ?? null, () => 0);
    await this.request(`/communities/${communityId}/anon/seen`, { method: 'POST', json: roomId ? { roomId } : {} });
  }
  anonThread(postId: string, signal?: AbortSignal) { return this.request<AnonThreadDTO>(`/anon/posts/${postId}`, { signal }); }
  async anonPost(communityId: string, input: AnonPostInput) {
    this.anonPosting++;
    try {
      const { post } = await this.request<{ post: AnonPostDTO }>(`/communities/${communityId}/anon/posts`, { method: 'POST', json: input, signal: AbortSignal.timeout?.(30_000) });
      this.anonOwn.add(post.id);
      return post;
    } finally {
      if (!--this.anonPosting) for (const e of this.anonHeld.splice(0)) this.anonChanged(e);
    }
  }
  anonEditPost(id: string, body: string) { return this.request<{ post: AnonPostDTO }>(`/anon/posts/${id}`, { method: 'PATCH', json: { body } }).then((r) => r.post); }
  anonDeletePost(id: string) { return this.request(`/anon/posts/${id}`, { method: 'DELETE' }); }
  /** `clientId`: uno por borrador, para que reintentar no lo publique dos veces. */
  anonComment(postId: string, body: string, parentId?: string | null, clientId?: string) { return this.request<{ comment: AnonCommentDTO }>(`/anon/posts/${postId}/comments`, { method: 'POST', json: { body, ...(parentId ? { parentId } : {}), ...(clientId ? { clientId } : {}) }, signal: AbortSignal.timeout?.(30_000) }).then((r) => r.comment); }
  anonEditComment(id: string, body: string) { return this.request<{ comment: AnonCommentDTO }>(`/anon/comments/${id}`, { method: 'PATCH', json: { body } }).then((r) => r.comment); }
  anonDeleteComment(id: string) { return this.request(`/anon/comments/${id}`, { method: 'DELETE' }); }
  anonVote(target: 'posts' | 'comments', id: string, value: -1 | 0 | 1) { return this.request<{ score: number; myVote: -1 | 0 | 1 }>(`/anon/${target}/${id}/vote`, { method: 'PUT', json: { value } }); }
  anonVotePoll(postId: string, optionIds: string[]) { return this.request<{ post: AnonPostDTO }>(`/anon/posts/${postId}/poll`, { method: 'PUT', json: { optionIds }, signal: AbortSignal.timeout?.(15_000) }).then((r) => r.post); }
  anonReport(target: 'posts' | 'comments', id: string, reason: string) { return this.request(`/anon/${target}/${id}/report`, { method: 'POST', json: { reason } }); }
  anonReports(communityId: string) { return this.request<{ reports: AnonReportDTO[] }>(`/communities/${communityId}/anon/reports`).then((r) => r.reports); }
  anonModerate(target: 'posts' | 'comments', id: string, action: 'remove' | 'restore' | 'lock' | 'unlock' | 'pin' | 'unpin' | 'mute' | 'unmute' | 'dismiss', days?: number) {
    return this.request<{ post?: AnonPostDTO; comment?: AnonCommentDTO | null }>(`/anon/${target}/${id}/moderate`, { method: 'POST', json: { action, ...(days ? { days } : {}) } });
  }

  // ---------- Participar con un alias en un grupo ----------
  /** Lo escribí yo en anónimo, hoy u otro de estos días: no me lo aviso a mí. */
  private fromMyAlias(m: MessageDTO) {
    const me = m.anon && this.state.anonMe[m.conversationId];
    return !!me && (me.alias.key === m.anon!.key || me.mine.includes(m.anon!.key));
  }
  /**
   * Mi propio mensaje anónimo no es nuevo para mí, aunque salga del chat enseguida. El servidor no mueve mi lectura al escribirlo
   * (la hora diría quién fue), así que se la cuento yo un rato después, y solo si no tenía nada más por leer.
   */
  private ownAnon(m: MessageDTO) {
    const c = this.state.data?.conversations.find((x) => x.id === m.conversationId);
    if (!c || m.seq <= c.lastReadSeq) return;
    this.seenAhead(c.id).add(m.seq);
    if (this.unreadAfter(c.id, m.seq, c.lastReadSeq, c.historyFromSeq)) this.refreshSeenAhead(c.id);
    else this.markRead(c.id, m.seq, 20_000 + Math.random() * 40_000);
  }
  /** De qué día es el alias que conozco en cada chat. Cambia a las 4 de la mañana (hora de Bogotá), igual que en el servidor. */
  private aliasDay = new Map<string, string>();
  private aliasToday = () => new Date(Date.now() - 9 * 3_600_000).toISOString().slice(0, 10);
  /**
   * Avisa de un mensaje anónimo, menos si es mío: pude escribirlo en otra pestaña o en otro equipo. Si aquí aún no sé cuál es mi
   * alias de hoy, lo pregunto una vez; con un respiro, para que no pregunten a la vez todos los que están en el grupo.
   */
  private async unlessMine(m: MessageDTO, tell: () => void) {
    const id = m.conversationId, generation = this.sessionGeneration;
    if (this.aliasDay.get(id) !== this.aliasToday()) {
      await new Promise((r) => setTimeout(r, Math.random() * 1200));
      if (generation !== this.sessionGeneration) return;
      if (this.aliasDay.get(id) !== this.aliasToday()) await this.sharedGet<AnonMeDTO>(`/anon/conversations/${id}/me`).then((me) => this.putAnonMe(id, me)).catch(() => {});
      if (generation !== this.sessionGeneration) return;
    }
    if (this.fromMyAlias(m)) this.ownAnon(m); else tell();
  }
  /** Permitir, o quitar, escribir en anónimo en un grupo que no es de una comunidad. */
  async letAnon(conversationId: string, on: boolean) {
    await this.request(`/anon/conversations/${conversationId}`, { method: 'PUT', json: { on } });
    await this.loadBootstrap();
  }
  async loadAnonMe(conversationId: string) {
    const me = await this.request<AnonMeDTO>(`/anon/conversations/${conversationId}/me`);
    this.putAnonMe(conversationId, me);
    return me;
  }
  private putAnonMe(conversationId: string, me: AnonMeDTO) {
    this.aliasDay.set(conversationId, this.aliasToday());
    this.set({ anonMe: { ...this.state.anonMe, [conversationId]: me } });
  }
  /**
   * Va por su propio camino, no por la cola de envíos: lo pendiente se guarda en el dispositivo y diría que es mío. Con tope de
   * espera (igual que publicar y comentar): mientras tanto la caja no deja seguir, y reintentar con el mismo id no lo repite.
   */
  async sendAnon(conversationId: string, body: string, replyTo?: string | null, clientMessageId: string = uid(), topicId?: string | null) {
    const r = await this.request<{ message: MessageDTO }>(`/anon/conversations/${conversationId}/messages`, { method: 'POST', json: { clientMessageId, body, ...(replyTo ? { replyTo } : {}), ...(topicId ? { topicId } : {}) }, signal: AbortSignal.timeout?.(30_000) });
    // El alias queda asignado al escribir por primera vez en el día: si alguien tomó antes el que me mostraba, o ya es otro día, el mío es este.
    const me = this.state.anonMe[conversationId], alias = r.message.anon;
    if (me && alias) this.set({ anonMe: { ...this.state.anonMe, [conversationId]: { ...me, alias, mine: me.mine.includes(alias.key) ? me.mine : [...me.mine, alias.key] } } });
    this.upsertLocal(r.message);
    this.bumpMeta(r.message);
    this.ownAnon(r.message);
    return r.message;
  }
  async editAnon(id: string, body: string) { this.upsertLocal((await this.request<{ message: MessageDTO }>(`/anon/messages/${id}`, { method: 'PATCH', json: { body } })).message); }
  async removeAnon(id: string) { this.upsertLocal((await this.request<{ message: MessageDTO }>(`/anon/messages/${id}`, { method: 'DELETE' })).message); }
  moderateAnon(id: string, action: 'remove' | 'mute' | 'unmute', days?: number) { return this.request(`/anon/messages/${id}/moderate`, { method: 'POST', json: { action, ...(days ? { days } : {}) } }); }

  // ---------- Tableros ----------
  private boardTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Cada petición de un tablero: solo cuenta la última, y ninguna pisa un cambio mío que va en camino. */
  private boardAsk = new Map<string, number>();
  private boardBusy = new Map<string, number>();
  private boardChanged(e: Extract<AccountEvent, { type: 'board.updated' }>) {
    if (this.state.boards[e.boardId]) this.reloadBoard(e.boardId);
    // Los números de la lista (cuántas hay, cuántas nuevas).
    if (e.what !== 'comment') this.communityChanged(e.communityId);
  }
  private reloadBoard(id: string) {
    if (this.boardTimers.has(id)) return;
    this.boardTimers.set(id, setTimeout(() => {
      this.boardTimers.delete(id);
      if (this.boardBusy.get(id)) return this.reloadBoard(id);
      void this.loadBoard(id).catch(() => {});
    }, 200 + Math.random() * 400));
  }
  async loadBoard(id: string): Promise<BoardDTO> {
    const n = (this.boardAsk.get(id) ?? 0) + 1;
    this.boardAsk.set(id, n);
    let b: BoardDTO;
    try { b = await this.request<BoardDTO>(`/boards/${id}`); }
    catch (e) {
      if (e instanceof ApiRequestError && e.status === 404) { const { [id]: _, ...boards } = this.state.boards; this.set({ boards }); }
      throw e;
    }
    if (this.boardAsk.get(id) === n && !this.boardBusy.get(id)) this.set({ boards: { ...this.state.boards, [id]: b } });
    return b;
  }
  private patchBoard(id: string, fn: (b: BoardDTO) => Partial<BoardDTO>) {
    const b = this.state.boards[id];
    if (b) this.set({ boards: { ...this.state.boards, [id]: { ...b, ...fn(b) } } });
  }
  private putCard(card: BoardCardDTO) {
    this.patchBoard(card.boardId, (b) => ({ cards: b.cards.some((c) => c.id === card.id) ? b.cards.map((c) => (c.id === card.id ? card : c)) : [card, ...b.cards] }));
  }
  /** Un cambio que se pinta ya. Si el servidor no lo acepta, vuelve a como está allá. */
  private async boardWork<T>(boardId: string, paint: (b: BoardDTO) => Partial<BoardDTO>, work: () => Promise<T>): Promise<T> {
    this.patchBoard(boardId, paint);
    this.boardBusy.set(boardId, (this.boardBusy.get(boardId) ?? 0) + 1);
    let failed = true;
    try { const r = await work(); failed = false; return r; }
    finally {
      this.boardBusy.set(boardId, this.boardBusy.get(boardId)! - 1);
      if (failed) void this.loadBoard(boardId).catch(() => {});
    }
  }
  async createBoard(communityId: string, input: CreateBoardInput) { return this.afterCommunity(communityId, this.request<{ boardId: string }>(`/communities/${communityId}/boards`, { method: 'POST', json: input })); }
  async updateBoard(id: string, communityId: string, patch: UpdateBoardInput) {
    await this.afterCommunity(communityId, this.request(`/boards/${id}`, { method: 'PATCH', json: patch }));
    if (patch.archived) { const { [id]: _, ...boards } = this.state.boards; this.set({ boards }); } else await this.loadBoard(id);
  }
  async boardSeen(id: string, communityId: string) {
    this.patchCommunity(communityId, (c) => (c.boards ? { boards: c.boards.map((b) => (b.id === id ? { ...b, fresh: 0 } : b)) } : {}));
    await this.request(`/boards/${id}/seen`, { method: 'POST', json: {} });
  }
  async createCard(boardId: string, input: BoardCardInput) { const { card } = await this.request<{ card: BoardCardDTO }>(`/boards/${boardId}/cards`, { method: 'POST', json: input }); this.putCard(card); return card; }
  async updateCard(id: string, patch: UpdateBoardCardInput) { const { card } = await this.request<{ card: BoardCardDTO }>(`/cards/${id}`, { method: 'PATCH', json: patch }); this.putCard(card); return card; }
  moveCard(card: BoardCardDTO, columnId: string, beforeId: string | null = null) {
    return this.boardWork(card.boardId, (b) => ({ cards: cardMoved(b, card.id, columnId, beforeId) }), async () => {
      this.putCard((await this.request<{ card: BoardCardDTO }>(`/cards/${card.id}/move`, { method: 'POST', json: { columnId, beforeId } })).card);
    });
  }
  removeCard(card: BoardCardDTO) { return this.boardWork(card.boardId, (b) => ({ cards: b.cards.filter((c) => c.id !== card.id) }), () => this.request(`/cards/${card.id}`, { method: 'DELETE' })); }
  async restoreCard(card: BoardCardDTO) { await this.request(`/cards/${card.id}/restore`, { method: 'POST', json: {} }); await this.loadBoard(card.boardId); }
  cardDetail(id: string, signal?: AbortSignal) { return this.request<BoardCardDetailDTO>(`/cards/${id}`, { signal }); }
  cardInterest(card: BoardCardDTO, on: boolean) {
    return this.boardWork(card.boardId, (b) => ({ cards: b.cards.map((c) => (c.id === card.id && c.iAmIn !== on ? { ...c, iAmIn: on, interested: Math.max(0, c.interested + (on ? 1 : -1)) } : c)) }),
      async () => { this.putCard((await this.request<{ card: BoardCardDTO }>(`/cards/${card.id}/interest`, on ? { method: 'PUT', json: {} } : { method: 'DELETE' })).card); });
  }
  async commentCard(card: BoardCardDTO, body: string) {
    const { comment } = await this.request<{ comment: BoardCommentDTO }>(`/cards/${card.id}/comments`, { method: 'POST', json: { body } });
    this.patchBoard(card.boardId, (b) => ({ cards: b.cards.map((c) => (c.id === card.id ? { ...c, comments: c.comments + 1 } : c)) }));
    return comment;
  }
  removeCardComment(id: string) { return this.request(`/board-comments/${id}`, { method: 'DELETE' }); }

  // ---------- Compras ----------
  private storeTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** `seats`: solo cambió cuántos cupos quedan por la compra de alguien. Eso no cambia lo que debo ni lo que hay a la venta. */
  private storeChanged(communityId: string, seats: boolean) {
    if (!seats) this.communityChanged(communityId);
    if (!this.state.stores[communityId] || this.storeTimers.has(communityId)) return;
    this.storeTimers.set(communityId, setTimeout(() => { this.storeTimers.delete(communityId); void this.loadStore(communityId).catch(() => {}); }, 200 + Math.random() * 600));
  }
  private storeAsk = new Map<string, number>();
  async loadStore(communityId: string): Promise<StoreDTO> {
    const n = (this.storeAsk.get(communityId) ?? 0) + 1;
    this.storeAsk.set(communityId, n);
    const st = await this.request<StoreDTO>(`/communities/${communityId}/store`);
    if (this.storeAsk.get(communityId) === n) this.set({ stores: { ...this.state.stores, [communityId]: st } });
    return st;
  }
  /** Tras una compra o un cambio en la tienda: la tienda y lo que se debe. */
  private async afterStore<T>(communityId: string, work: Promise<T>): Promise<T> {
    const r = await work;
    await Promise.all([this.loadStore(communityId).catch(() => {}), this.loadCommunity(communityId).catch(() => {})]);
    return r;
  }
  createStoreItem(communityId: string, input: CreateStoreItemInput, lang: 'es' | 'en' = 'es') { return this.afterStore(communityId, this.request<{ itemId: string }>(`/communities/${communityId}/store/items`, { method: 'POST', json: { ...input, lang } })); }
  updateStoreItem(communityId: string, itemId: string, patch: UpdateStoreItemInput) { return this.afterStore(communityId, this.request(`/store/items/${itemId}`, { method: 'PATCH', json: patch })); }
  saveStore(communityId: string, x: StoreSettingsInput) { return this.afterStore(communityId, this.request(`/communities/${communityId}/store/settings`, { method: 'PUT', json: x })); }
  buy(communityId: string, itemId: string, input: CreateOrderInput = {}) { return this.afterStore(communityId, this.request<{ order: OrderDTO }>(`/store/items/${itemId}/orders`, { method: 'POST', json: input })).then((r) => r.order); }
  payTest(communityId: string, orderId: string, approve: boolean) { return this.afterStore(communityId, this.request<{ order: OrderDTO; declined: boolean }>(`/store/orders/${orderId}/pay-test`, { method: 'POST', json: { approve } })); }
  /** «Ya pagué» (por fuera), o que todavía no. */
  markSent(communityId: string, orderId: string, sent: boolean) { return this.afterStore(communityId, this.request<{ order: OrderDTO }>(`/store/orders/${orderId}/sent`, { method: 'POST', json: { sent } })).then((r) => r.order); }
  cancelOrder(communityId: string, orderId: string) { return this.afterStore(communityId, this.request(`/store/orders/${orderId}/cancel`, { method: 'POST', json: {} })); }
  storePeople(itemId: string, signal?: AbortSignal) { return this.request<StorePeopleDTO>(`/store/items/${itemId}/people`, { signal }); }
  /** `force`: aunque ya tenga la suya o no queden cupos (conflict con `details.canForce`). */
  confirmOrder(communityId: string, orderId: string, input: { note?: string; force?: boolean } = {}) { return this.afterStore(communityId, this.request<{ order: OrderDTO }>(`/store/orders/${orderId}/confirm`, { method: 'POST', json: input })).then((r) => r.order); }
  registerPayment(communityId: string, itemId: string, input: { userId: string; qty?: number; note?: string; force?: boolean }) { return this.afterStore(communityId, this.request<{ order: OrderDTO }>(`/store/items/${itemId}/payments`, { method: 'POST', json: input })).then((r) => r.order); }
  refundOrder(communityId: string, orderId: string, note = '') { return this.afterStore(communityId, this.request<{ order: OrderDTO }>(`/store/orders/${orderId}/refund`, { method: 'POST', json: { note } })).then((r) => r.order); }
  markInvoiceSent(orderId: string, sent: boolean) { return this.request<{ order: OrderDTO }>(`/store/orders/${orderId}/invoice`, { method: 'POST', json: { sent } }).then((r) => r.order); }
  remindFee(itemId: string, keys?: string[]) { return this.request<{ reminded: string[] }>(`/store/items/${itemId}/remind`, { method: 'POST', json: keys ? { keys } : {} }).then((r) => r.reminded); }
  /** Se marcó por error: `entered` personas de esa entrada vuelven a quedar por entrar. */
  undoCheckIn(orderId: string, entered: number) { return this.request<{ order: OrderDTO }>(`/store/orders/${orderId}/undo-check-in`, { method: 'POST', json: { entered } }); }
  checkIn(communityId: string, input: CheckInInput) { return this.request<CheckInDTO>(`/communities/${communityId}/store/check-in`, { method: 'POST', json: input }); }
}

function upsertMessage(list: MessageDTO[], m: MessageDTO, meId: string | undefined): MessageDTO[] {
  // Las secuencias son inmutables. Para el caso habitual no recorrer el historial buscando duplicados.
  if (!list.length || list[list.length - 1]!.seq < m.seq) return [...list, withOwn(m, undefined, meId)];
  const i = list.findIndex((x) => x.id === m.id);
  if (i >= 0) { const copy = list.slice(); copy[i] = withOwn(m, list[i], meId); return copy; }
  return [...list, withOwn(m, undefined, meId)].sort((a, b) => a.seq - b.seq);
}

/** Token del conector MCP como lo ve su dueño (Tú › Conector para IAs). */
export interface McpTokenInfo {
  id: string; name: string; app: string; tokenHint: string; createdAt: string; lastUsedAt: string | null; oauth: boolean;
  scopes: string[]; expiresAt: string | null; expired: boolean; whatsapp: { mode: 'shared' | 'chosen'; numbers: string[] }; waAccountIds: string[] | null;
  today: { tool: string; n: number }[]; webhook: boolean;
}
/** WhatsApp que dejó una integración para que la persona lo apruebe. */
export interface WaDraftInfo { id: string; chat: string; to: string | null; account: string; text: string; source: string | null; externalRef: string | null; status: string; createdAt: string }

/** Elemento de la lista de lectura (r: lista de lectura / l: Ver después de chaggu). */
export interface ReadingItemInfo {
  id: string; url: string; title: string | null; description: string | null; kind: string; provider: string | null; host: string;
  source: 'whatsapp' | 'chaggu' | 'manual'; from: string | null; chat: string | null; sharedAt: string; seen: boolean; imageUrl: string | null;
}
