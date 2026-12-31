/**
 * Contrato público de chaggu.
 *
 * Lo comparten el API, la web y las apps (escritorio, Android, iOS). Una app
 * instalada no se actualiza con cada despliegue, así que los cambios aquí son
 * aditivos; un cambio incompatible exige subir API_VERSION y mantener la
 * versión anterior durante la ventana de soporte (MIN_CLIENT_CONTRACT).
 */
import { z } from 'zod';
import type { DriveFileDTO } from './drive.ts';
import type { MailSign } from './mail-chat.ts';
import type { MailBubble } from './mail-tree.ts';
import { ORG_CONTACTS_MAX, OrgContactInput, OrgOfferInput, SHOW_OFFERS_MAX, ShowcaseInput, type OrgContactDTO, type OrgDocumentDTO, type OrgOfferDTO, type ShowPhotoDTO } from './showcase.ts';
import { AskInput, AskKind, PollInput, type AnonAliasDTO, type AskDTO, type CommunityAccess, type CommunityCardDTO, type CommunityInfoDTO, type PendingAskDTO, type PollDTO, type SocialAccountEvent } from './social.ts';

export const API_VERSION = 1;
export const CONTRACT_VERSION = '2026-09-29.2';
/** Clientes con un contrato anterior a este deben actualizarse. */
export const MIN_CLIENT_CONTRACT = '2026-09-23';

/** GET /api/v1/app-version?platform=ios|android (público): última versión publicada (docs/ACTUALIZAR.md). */
export interface AppVersionDTO {
  platform: 'ios' | 'android';
  latestVersion: string;
  latestBuild: number;
  /** Builds menores que este deben actualizar para seguir usando la app (0 = ninguno). */
  minBuild: number;
  /** Dónde se actualiza: TestFlight/App Store o Google Play. */
  url: string;
  notes: string | null;
}

export const Platform = z.enum(['web', 'macos', 'windows', 'android', 'ios', 'agent']);
export type Platform = z.infer<typeof Platform>;

export const DeviceInfo = z.object({
  deviceId: z.string().min(8).max(64),
  name: z.string().max(120).default('Navegador'),
  platform: Platform.default('web'),
  contract: z.string().max(20).default(CONTRACT_VERSION),
});
export type DeviceInfo = z.infer<typeof DeviceInfo>;

const email = z.email().max(254).transform((s) => s.trim().toLowerCase());
const password = z.string().min(10).max(200);
const personName = z.string().trim().min(2).max(120);

// ---------- Auth ----------
export const SignupInput = z.object({
  name: personName,
  email,
  password,
  /** Crea una empresa nueva… */
  orgName: z.string().trim().min(2).max(120).optional(),
  /** …o se une a una existente con una invitación de empresa. */
  orgInviteToken: z.string().min(8).max(200).optional(),
  title: z.string().trim().max(120).optional(),
  /** A dónde vuelve tras registrarse. Si es el enlace de un grupo (/invite/…) cuenta como su invitación, y al confirmar entra a ese grupo. */
  next: z.string().max(400).regex(/^\/(?!\/)[^\s\\]*$/).optional(),
  /** Algo al azar que se queda en este navegador: con eso, al confirmar aquí mismo no hay que volver a escribir la contraseña. */
  confirmKey: z.string().min(20).max(100).optional(),
  device: DeviceInfo,
});
/** Sin empresa ni invitación solo con correo corporativo: se suma a la del dominio o la crea con su nombre (el API lo valida). */
export type SignupInput = z.infer<typeof SignupInput>;

export const LoginInput = z.object({ email, password: z.string().min(1).max(200), device: DeviceInfo });
/**
 * POST /auth/signup/confirm: el enlace del correo de confirmación (registro con correo corporativo). `join`: entrar con la empresa que
 * dice la vista previa en `join`; sin él (y en clientes viejos) entra a su nombre. Si la vista previa no trae `join`, no cambia nada.
 * `key`: lo que guardó este navegador al pedir la cuenta (`confirmKey`). Sin eso hay que mandar `password`, que reemplaza la de quien la pidió:
 * el correo de otro lo puede escribir cualquiera. Si falta, contesta `password_needed`.
 */
export const SignupConfirmInput = z.object({ token: z.string().min(20).max(100), device: DeviceInfo, join: z.boolean().optional(), key: z.string().max(100).optional(), password: password.optional() });
/** POST /auth/password/forgot: contesta siempre `{ ok: true }`, haya o no cuenta. El correo trae un enlace a /clave/<token>. */
export const PasswordForgotInput = z.object({ email, lang: z.enum(['es', 'en']).optional() });
/** POST /auth/password/reset: cambia la contraseña con ese enlace y devuelve la sesión (AuthResult). */
export const PasswordResetInput = z.object({ token: z.string().min(20).max(100), password, device: DeviceInfo });
/** GET /auth/password/reset/:token: de quién es el enlace, a medio tapar (a…@empresa.com). */
export interface PasswordResetPreviewDTO { email: string }
/**
 * GET /auth/signup/options: quién puede abrir una cuenta por su lado (docs/REGISTRO.md). `corporate`: con el correo de su empresa, si queda
 * probado; con uno personal, invitado. `invite`: solo invitados. `mail`: se puede confirmar un correo con un enlace; sin eso, el de empresa se prueba con Google o Microsoft.
 */
export interface SignupOptionsDTO { mode: 'open' | 'corporate' | 'invite'; mail: boolean; google: boolean; microsoft: boolean }
/**
 * `orgName`: a la que entra (`joining`) o la que abre; null = a su nombre. `join`: antes hay que preguntarle si es de esa empresa (`join: true`); si no,
 * abre `orgName` o entra a su nombre. Es la de su dominio, que solo se probó por correo, o una que lo invitó sin haberlo comprobado (`invited`).
 * `orgDomain`: el dominio que comprobó la empresa que lo invitó (null: ninguno). `group`: a dónde más entra, por el enlace con el que se pidió la cuenta.
 */
export interface SignupConfirmPreviewDTO {
  email: string; name: string; orgName: string | null; joining: boolean; orgDomain?: string | null; group?: { name: string; by: string };
  join?: { orgName: string; domain: string; invited?: true; orgDomain?: string | null };
}
export type LoginInput = z.infer<typeof LoginInput>;

export const RefreshInput = z.object({ refreshToken: z.string().optional() });

// ---------- Inicio de sesión con Google / Microsoft ----------
export const SsoProvider = z.enum(['google', 'microsoft']);

// ---------- Reuniones con proveedores (Meet, Teams, Zoom) ----------
export const MeetingProvider = z.enum(['google', 'microsoft', 'zoom']);
export type MeetingProvider = z.infer<typeof MeetingProvider>;
/** Estado de mi conexión con un proveedor. available=false: falta configurarlo en el servidor (unavailableReason). */
export interface MeetingConnectionDTO {
  provider: MeetingProvider; label: string; available: boolean; unavailableReason: string | null;
  status: 'none' | 'active' | 'reconnect'; accountEmail: string | null;
}
export interface MeetingDTO {
  id: string; provider: MeetingProvider; status: 'creating' | 'created' | 'failed'; title: string;
  startsAt: string; endsAt: string; timezone: string;
  /** Enlace real devuelto por el proveedor (nunca inventado). */
  joinUrl: string | null; conversationId: string | null; calendarEventId: string | null; messageId: string | null; error: string | null;
}
/** The client retains a random verifier (32+ bytes); only its S256 challenge leaves at start.
 * Callback returns a one-use receipt, NOT an active connection. Confirm on the original authenticated client. */
export const MeetingConnectInput = z.object({
  platform: z.enum(['web', 'ios', 'android', 'desktop']).default('web'),
  redirectScheme: z.enum(['chaggu', 'tiecoms']).optional(),
  proofChallenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});
export const MeetingConfirmInput = z.object({
  receipt: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  proofVerifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/),
});
/** POST /meetings: sin startsAt = reunión ahora. share=true la publica en la conversación y el calendario. */
export const CreateMeetingInput = z.object({
  provider: MeetingProvider,
  conversationId: z.uuid().nullable().optional(),
  idempotencyKey: z.string().min(8).max(80),
  title: z.string().trim().min(2).max(200),
  startsAt: z.iso.datetime({ offset: true }).nullable().optional(),
  durationMin: z.number().int().min(15).max(480).default(30),
  timezone: z.string().min(1).max(64),
  share: z.boolean().default(true),
});
export type SsoProvider = z.infer<typeof SsoProvider>;

// ---------- Llamadas (Amazon Chime SDK) ----------
export const CallKind = z.enum(['audio', 'video']);
export type CallKind = z.infer<typeof CallKind>;
/**
 * Dispositivo dentro de una llamada (1.7.1, docs/LLAMADAS.md › Varios dispositivos): los primeros 8 caracteres del
 * id de sesión o de dispositivo. El attendee de Chime queda con ExternalUserId = "{userId}#{deviceKey}"; los
 * clientes toman el id de la persona con externalUserId.split('#')[0]. Sin deviceKey (clientes 1.7.0) = 'legacy'.
 */
export const CallDeviceKey = z.string().regex(/^[A-Za-z0-9_-]{1,16}$/);
export const LEGACY_DEVICE_KEY = 'legacy';
/** Capacidad de cortar la captura al silenciar la pista de la llamada. No sustituye la autenticación. */
export const SYNC_MIC_PREFIX = 'mic2-';
/** La persona de un externalUserId de Chime ("{userId}#{deviceKey}" o solo "{userId}"). */
export const callUserId = (externalUserId: string) => externalUserId.split('#')[0]!;
/** POST /conversations/:id/call: empieza la llamada o entra a la que ya está en curso. */
export const StartCallInput = z.object({ kind: CallKind.default('audio'), deviceKey: CallDeviceKey.optional() });
/** POST /calls/:id/join y /heartbeat: desde qué dispositivo. POST /calls/:id/leave: qué dispositivo mío sale («Pasar aquí» = el otro). */
export const CallDeviceInput = z.object({ deviceKey: CallDeviceKey.optional() });
/** Un dispositivo mío que está dentro de la llamada. platform y label vienen de la sesión («iPhone», «Navegador»). */
export interface CallDeviceDTO { deviceKey: string; platform: string; label: string }
/** GET /calls/active: llamadas sin terminar de mis conversaciones (y a las que me agregaron). */
export interface ActiveCallDTO { call: CallDTO; title: string | null }
export interface CallDTO {
  id: string;
  conversationId: string;
  kind: CallKind;
  startedBy: string;
  startedAt: string;
  endedAt: string | null;
  /** Quienes están dentro ahora mismo. */
  activeUserIds: string[];
  /** La transcripción está prendida (todos lo ven en la llamada). */
  transcribing: boolean;
  transcriptionProvider?: 'cloudflare';
  /** Hay transcripción guardada para leer. */
  hasTranscript: boolean;
  /** Personas agregadas a la llamada que no están en el chat. */
  invitedUserIds?: string[];
  /** Nombres de quienes están o fueron agregados (para quien no los tiene en su lista de personas). */
  names?: Record<string, string>;
  /**
   * 1.7.1: mis dispositivos dentro de la llamada. Solo llega en eventos de MI cuenta (call.updated por la cuenta),
   * en /calls/active y en BootstrapDTO.myActiveCall; el call.updated de la conversación no lo trae (el cliente
   * conserva el último que recibió para esa llamada).
   */
  myDevices?: CallDeviceDTO[];
  /**
   * 1.7.1: a quién se llamó con «＋ Agregar» (POST /calls/:id/invite), del chat o de fuera, y si ya entró después de
   * esa llamada. Los clientes muestran «Llamando…» y, pasados 45 s sin entrar, «No contestó» con «Volver a llamar».
   */
  invited?: { userId: string; at: string; joined: boolean }[];
  /**
   * CH029: personas a las que les está sonando el teléfono (su dispositivo lo confirmó con POST /calls/:id/ringing)
   * y que aún no entran ni rechazaron. Quien llama ve «Sonando…» en vez de «Llamando…». Clientes viejos lo ignoran.
   */
  ringingUserIds?: string[];
  /** Invitados por enlace que están dentro ahora (sin cuenta). En Chime su externalUserId es "guest:{id}". */
  guests?: CallGuestDTO[];
  /** Llamada de una sala (reunión por enlace, docs/LLAMADAS.md › Salas): vive en el chat «Tú» de su dueño. */
  roomId?: string;
}
export interface CallGuestDTO { id: string; name: string }
/** externalUserId de Chime de un invitado por enlace. */
export const guestExternalId = (guestId: string) => `guest:${guestId}`;
export const isGuestExternalId = (id: string | null | undefined) => !!id && id.startsWith('guest:');
/** POST /calls/:id/link: enlace para que terceros entren sin cuenta (vale mientras la llamada siga abierta). */
export interface CallLinkDTO { url: string; token: string }
/** GET /api/v1/call-links/:token (público): qué llamada es, antes de pedir el nombre. */
export interface GuestCallPreviewDTO { title: string | null; hostName: string; orgName: string | null; kind: CallKind; active: boolean }
export const GuestJoinInput = z.object({ name: z.string().trim().min(1).max(60), syncedMic: z.boolean().optional() });
/** Lo que ve el invitado de la llamada (sin ids de la conversación ni del resto de chaggu). */
export interface GuestCallStateDTO {
  callId: string; kind: CallKind; active: boolean; transcribing: boolean; transcriptionProvider?: 'cloudflare';
  /** Personas con cuenta que están dentro (ids solo para asociar los recuadros de video). */
  activeUserIds: string[];
  guests: CallGuestDTO[];
  names: Record<string, string>;
  /** Cuándo empezó la llamada (los pedazos de audio del invitado se ubican desde ahí). */
  startedAt?: string;
}
/** Sala de reunión abierta: un enlace permanente que cualquiera con el enlace puede usar (docs/LLAMADAS.md › Salas). */
export interface RoomDTO { id: string; code: string; title: string; url: string; live: boolean; guests: number; createdAt: string }
export const CreateRoomInput = z.object({ title: z.string().trim().max(120).default('') });
export interface GuestJoinDTO { guestId: string; secret: string; call: GuestCallStateDTO; meeting: unknown; attendee: unknown }
export const GuestSecretInput = z.object({ secret: z.string().min(20).max(100) });
/** POST /calls/:id/invite: suma personas a la llamada en curso (les suena aunque no estén en el chat). */
export const CallInviteInput = z.object({ userIds: z.array(z.uuid()).min(1).max(20) });
/** aiSummary: quien la prende autoriza que DeepSeek resuma la transcripción al colgar. */
export const CallTranscriptionInput = z.object({ on: z.boolean(), aiSummary: z.boolean().default(false) });
/** Frases finales que el cliente recibió del SDK (TranscriptEvent con isPartial=false). */
export const CallTranscriptInput = z.object({
  segments: z.array(z.object({
    resultId: z.string().min(1).max(128),
    attendeeId: z.string().max(128).nullable().optional(),
    externalUserId: z.string().max(128).nullable().optional(),
    language: z.string().max(16).nullable().optional(),
    text: z.string().trim().min(1).max(4000),
    startMs: z.number().int().min(0),
    endMs: z.number().int().min(0),
  })).min(1).max(50),
});
export type CallTranscriptSegmentInput = z.input<typeof CallTranscriptInput>['segments'][number];
export interface CallTranscriptSegmentDTO { resultId: string; speakerUserId: string | null; speakerName: string | null; language: string | null; text: string; startMs: number; endMs: number }
/** Una fila del historial de llamadas (pestaña «Llamadas»). */
export interface CallHistoryItemDTO {
  call: CallDTO;
  /** Todos los que entraron alguna vez, en orden de llegada. */
  participantIds: string[];
  durationSec: number | null;
  hasSummary: boolean;
  /** Me sonó, no la rechacé y no entré (llamada perdida). */
  missed?: boolean;
}
export const CallHistoryQuery = z.object({ before: z.iso.datetime({ offset: true }).optional(), limit: z.coerce.number().int().min(1).max(100).default(30) });
/** Compartir el resumen o la transcripción en otra conversación (como mensaje mío). */
export const CallShareInput = z.object({ conversationId: z.uuid(), what: z.enum(['summary', 'transcript', 'both']).default('both') });
export interface CallTranscriptDTO { call: CallDTO; summary: string | null; segments: CallTranscriptSegmentDTO[] }
/**
 * Lo que el cliente pasa tal cual al SDK de Chime (MeetingSessionConfiguration(meeting, attendee)).
 * `meeting` es la respuesta de CreateMeeting y `attendee` la de CreateAttendee (con JoinToken): no se guardan
 * en el cliente ni se reenvían.
 */
export interface CallJoinDTO {
  call: CallDTO;
  meeting: { Meeting: Record<string, unknown> };
  attendee: { Attendee: { AttendeeId: string; ExternalUserId: string; JoinToken: string } };
}

/**
 * Flujo para todas las plataformas (web, iOS, Android, escritorio):
 * 1. El cliente abre en el navegador del sistema
 *    GET /api/v1/auth/{provider}/start?platform=&code_challenge=&code_challenge_method=S256[&org=<token>][&org_name=][&next=]
 * 2. El servidor habla con Google/Microsoft y redirige a
 *    web: {origen}/auth/sso?code=…   nativas y escritorio: chaggu://auth/callback?code=… si /start recibe
 *    redirect_scheme=chaggu (apps com.chaggu.app); sin ese parámetro, tiecoms://auth/callback (apps anteriores).
 *    (si falla: …?error=<código>&message=<texto>)
 * 3. El cliente canjea el código (60 s, un solo uso) con su code_verifier.
 */
const pkceVerifier = z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/);
/** Acepta `codeVerifier` (web) y `code_verifier` (apps iOS y Android, estilo RFC 7636). */
export const SsoExchangeInput = z.preprocess(
  (v: any) => (v && typeof v === 'object' && v.codeVerifier === undefined && v.code_verifier !== undefined ? { ...v, codeVerifier: v.code_verifier } : v),
  z.object({ code: z.string().min(16).max(200), codeVerifier: pkceVerifier, device: DeviceInfo }),
);
export type SsoExchangeInput = z.infer<typeof SsoExchangeInput>;

/** Native Sign in with Apple. The server issues a five-minute, single-use nonce
 * bound to the device and its S256 proof. Apple is not a browser SsoProvider. */
export const AppleChallengeInput = z.object({
  codeChallenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  device: DeviceInfo.extend({ platform: z.literal('ios') }),
  orgInviteToken: z.string().min(8).max(200).optional(),
  orgName: z.string().trim().min(2).max(120).optional(),
  /** El enlace del grupo que abrió (/invite/…): cuenta como su invitación. */
  next: z.string().max(400).regex(/^\/(?!\/)[^\s\\]*$/).optional(),
});
export type AppleChallengeInput = z.infer<typeof AppleChallengeInput>;
export interface AppleChallengeDTO { challengeId: string; nonce: string; expiresAt: string }
export const AppleCompleteInput = z.object({
  challengeId: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  codeVerifier: pkceVerifier,
  identityToken: z.string().min(20).max(16384),
  authorizationCode: z.string().min(1).max(4096),
  fullName: z.string().trim().min(1).max(120).optional(),
  device: DeviceInfo.extend({ platform: z.literal('ios') }),
});
export type AppleCompleteInput = z.infer<typeof AppleCompleteInput>;

/** Eliminar la cuenta: se confirma escribiendo el correo; con contraseña, también se pide. */
export const DeleteAccountInput = z.object({ confirmEmail: email, password: z.string().max(200).optional() });
export const UpdateProfileInput = z.object({
  phone: z.string().trim().max(40).regex(/^[+\d\s().-]*$/, 'Teléfono inválido').nullable().optional(),
  company: z.string().trim().max(120).nullable().optional(),
  bio: z.string().trim().max(1000).nullable().optional(),
  name: personName.optional(),
  title: z.string().trim().max(120).nullable().optional(),
  area: z.string().trim().max(120).nullable().optional(),
  /** Resumen semanal de enlaces por correo (opt-in). */
  linkDigest: z.boolean().optional(),
});
export const AddDomainInput = z.object({ domain: z.string().trim().min(3).max(253) });

export interface AuthResult {
  accessToken: string;
  accessExpiresAt: string;
  /** Solo para clientes nativos; la web lo recibe en cookie httpOnly. */
  refreshToken?: string;
  sessionId: string;
  user: UserDTO;
  /** Tras confirmar el registro desde el enlace de un grupo: la ruta de ese grupo. También si lo habían invitado por correo y llegó sin el enlace. */
  next?: string;
  /** 'password_cleared': al entrar con Google o Microsoft se borró una contraseña puesta antes de comprobar el correo y se cerraron sus sesiones. Decirlo una vez. */
  notice?: 'password_cleared';
}

// ---------- Entidades ----------
export type OrgRole = 'owner' | 'admin' | 'member';
export type WorkspaceRole = 'lead' | 'admin' | 'member' | 'guest';
/** multi = chat grupal entre personas (de una o varias empresas) que no vive en un espacio. */
export type ConversationKind = 'group' | 'internal' | 'direct' | 'multi';
export type ConversationLevel = 'directivo' | 'operativo' | null;

export interface UserDTO {
  phone?: string | null;
  company?: string | null;
  bio?: string | null;
  id: string;
  name: string;
  email?: string;
  kind: 'human' | 'agent';
  title?: string | null;
  area?: string | null;
  primaryOrgId: string | null;
  /** Ruta de la foto (/api/v1/avatars/…) o null. */
  avatarUrl?: string | null;
  /** Solo en bootstrap.me: es del equipo de chaggu (PLATFORM_ADMIN_EMAILS) y ve el panel de comunicados. */
  platformAdmin?: boolean;
  /** Solo en bootstrap.me: recibe el resumen semanal de enlaces por correo. */
  linkDigest?: boolean;
  /**
   * Solo en bootstrap.me: «No molestar» activo hasta esta fecha (ISO), o null si está apagado.
   * Ausente = servidor anterior a «No molestar».
   */
  dndUntil?: string | null;
  /** Sonido predeterminado de los chats y tono de llamada (null = los de fábrica: pop y clasico). */
  messageSound?: SoundChoice | null;
  ringtone?: Ringtone | null;
  /** Solo en bootstrap.me: mi modo sueño (horario de descanso diario). Ausente = servidor anterior. */
  sleep?: SleepDTO;
  /** Solo en bootstrap.me: autorizó usar IA con gg (su chat y @gg). */
  aiConsent?: boolean;
  availability?: AvailabilityDTO;
}

/** Modo sueño: todas las noches, de `start` a `end` (HH:MM en `tz`), no suena nada. */
export const AvailabilityMode = z.enum(['available', 'busy', 'focus', 'dnd', 'rest']);
export type AvailabilityMode = z.infer<typeof AvailabilityMode>;
export interface AvailabilityDTO { mode: AvailabilityMode | null; until: string | null; silent: boolean; revision: number }
export const AvailabilityInput = z.object({ mode: AvailabilityMode.nullable(), until: z.iso.datetime({ offset: true }).nullable().optional() });

export interface SleepDTO { on: boolean; start: string; end: string; tz: string; tzAuto: boolean }

export interface OrganizationDTO {
  id: string;
  name: string;
  mark: string;
  colorBg: string;
  colorFg: string;
  /** Solo presente en organizaciones donde el usuario es miembro. */
  myRole?: OrgRole;
  /** CH102: logo subido por la empresa (si no, se usa la marca con iniciales). */
  logoUrl?: string | null;
  /** none: sin verificar; idp: dominio confirmado por Google Workspace o Microsoft Entra; dns: registro TXT verificado. */
  verification?: 'none' | 'idp' | 'dns';
  verifiedDomain?: string | null;
  /** El dominio que alguien de la empresa probó como suyo, de cualquier forma (también confirmando su correo). null: nadie lo ha probado, y su nombre es solo lo que escribieron. */
  mailDomain?: string | null;
  /** No es una empresa: es esta persona, que entró invitada con un correo personal y participa a su nombre. En `people` va sin empresa. */
  personId?: string;
  /**
   * Solo para owner/admin: 'auto' = quien entra con Google Workspace o Microsoft Entra del dominio verificado
   * queda en la empresa sin invitación; 'invite' = hace falta invitación.
   */
  joinPolicy?: 'invite' | 'auto';
  /**
   * Reacciones con acción para la gente de esta empresa (👀 = «lo reviso» crea un recordatorio personal,
   * ✅ = «hecho» lo cierra). Solo presente para miembros. Clientes viejos: ausente (= true).
   */
  reactionActions?: boolean;
}

// ---------- CH102 Administrar la empresa y su perfil público ----------
/** Perfil público: lo ven las otras empresas en los grupos (de chaggu o de WhatsApp) que comparten. */
export interface OrgProfileDTO {
  id: string; name: string; mark: string; colorBg: string; colorFg: string; logoUrl: string | null;
  color: string | null; tagline: string | null; website: string | null; description: string | null; industry: string | null;
  city: string | null; size: string | null; founded: number | null; offers: OrgOfferDTO[]; verified: boolean; domain: string | null;
  /** CH125 · La vitrina (showcase.ts). */
  cover?: ShowPhotoDTO | null; links?: string[]; gallery?: ShowPhotoDTO[];
  /** Solo al pedir una empresa; en una lista no van. `documents`: los que puede abrir quien pregunta. */
  contacts?: OrgContactDTO[]; documents?: OrgDocumentDTO[];
}
export interface OrgAdminMemberDTO {
  userId: string; name: string; email: string | null; title: string | null; avatarUrl: string | null;
  role: OrgRole; status: 'active' | 'suspended'; joinedAt: string;
  /** Vacío desde CH125: de la última actividad solo va el día (`lastActiveDay`, 'AAAA-MM-DD'), y solo a quien administra. */
  lastActiveAt: string | null; lastActiveDay?: string | null;
}
export interface OrgAdminInviteDTO { id: string; email: string; role: OrgRole; createdAt: string; expiresAt: string; invitedBy: string | null }
/** Alguien con un correo comprobado del dominio que la empresa dice tener, y que pide que lo sumen (docs/REGISTRO.md). */
export interface OrgJoinRequestDTO { userId: string; name: string; email: string; avatarUrl: string | null; domain: string; askedAt: string }
/** `requests` solo cuando hay alguien esperando. */
export interface OrgAdminDTO { org: OrgProfileDTO; myRole: OrgRole; members: OrgAdminMemberDTO[]; invitations: OrgAdminInviteDTO[]; requests?: OrgJoinRequestDTO[] }
/** POST /organizations/:id/requests/:userId */
export const OrgJoinAnswerInput = z.object({ accept: z.boolean() });
/**
 * GET /me/company-match: estoy a mi nombre y hay una empresa que puede ser la mía. `proven`: comprobó mi dominio; si no, dice que es suyo, o me invitó a
 * su equipo sin haberlo comprobado (`invited`). `enters`: con «Es la mía» entro de una; si no, queda pedido. `asked`: ya pedí que me sumen;
 * `declined`: contestaron que no. `opens`: con «No es la mía» abro la mía; si no, solo se quita la pregunta.
 */
export interface CompanyMatchDTO { orgId: string; orgName: string; domain: string; proven: boolean; invited: boolean; enters: boolean; opens: boolean; asked: boolean; declined: boolean }
export interface CompanyMatchResultDTO { match: CompanyMatchDTO | null; /** Qué pasó al contestar: me sumaron, quedó pedido o nació mi empresa. */ done?: 'joined' | 'asked' | 'created'; orgId?: string }
/** POST /me/company-match. `orgId`: por cuál empresa contesta (la que vio). `orgName`: cómo se llama la mía (con `mine: false`); sin él, lo que escribí al registrarme o el dominio. */
export const CompanyMatchInput = z.object({ mine: z.boolean(), orgId: z.uuid(), orgName: z.string().trim().min(2).max(120).optional() });
/** Sin el campo queda lo que había; vacío o null lo quita. */
const optText = (n: number) => z.string().trim().max(n).nullish().transform((v) => (v === undefined ? undefined : v || null));
export const OrgProfileInput = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  tagline: optText(140), website: optText(300), description: optText(600), industry: optText(60), city: optText(60), size: optText(40),
  founded: z.number().int().min(1000).max(2100).nullish(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullish(),
  offers: z.array(OrgOfferInput).max(SHOW_OFFERS_MAX).optional(),
  ...ShowcaseInput.shape,
  contacts: z.array(OrgContactInput).max(ORG_CONTACTS_MAX).optional(),
});
export type OrgProfileInput = z.infer<typeof OrgProfileInput>;
/** Lo que manda una app: solo lo que cambió. */
export type OrgProfilePatch = z.input<typeof OrgProfileInput>;
export const OrgMemberRoleInput = z.object({ role: z.enum(['owner', 'admin', 'member']) });

// ---------- CH102 Empresas en un grupo de WhatsApp ----------
export type WaTaskStatus = 'open' | 'doing' | 'done';
export interface WaGroupPersonDTO {
  name: string; phone: string; title: string | null; me: boolean; admin: boolean; companyId: string | null;
  /** Está en chaggu: su id (para escribirle o asignarle tareas). */
  userId: string | null; onChaggu: boolean; email: string | null; avatarUrl: string | null;
  messages: number; lastAt: string | null; groupRole: string | null;
  groupsInCommon: number; commonGroups: { name: string; kind: 'wa' | 'chaggu'; members: number; lastAt: string | null; accountId?: string; jid?: string; conversationId?: string }[];
  commonTasks: { id: string; title: string; status: WaTaskStatus; due: string | null; who: 'me' | 'them' | 'both' }[];
}
export interface WaGroupCompanyDTO extends OrgProfileDTO {
  /** Empresa de chaggu (false = solo un nombre que alguien le puso a unos contactos). */
  onChaggu: boolean; mine: boolean; groupsInCommon: number; logoUrl: string | null;
  /** Otros grupos (WhatsApp y chaggu) que compartes con gente de esta empresa, del más activo al menos. */
  /** iAmMember=false: grupo de mi empresa que veo por administrarla (se abre en solo lectura). */
  commonGroups: { name: string; kind: 'wa' | 'chaggu'; members: number; lastAt: string | null; people: number; accountId?: string; jid?: string; conversationId?: string; iAmMember?: boolean }[];
}
export interface WaGroupTaskDTO { id: string; title: string; status: WaTaskStatus; owner: string | null; ownerPhone: string | null; due: string | null; fromMsg: boolean }
export interface WaGroupAgentDTO { id: string; icon: string; name: string; desc: string; eta: string; hot?: boolean; joined: boolean }
export interface WaGroupCompaniesDTO {
  companies: WaGroupCompanyDTO[]; people: WaGroupPersonDTO[]; roles: string[];
  tasks: WaGroupTaskDTO[]; agents: WaGroupAgentDTO[]; waitlist: number;
}
export const WaGroupPersonInput = z.object({
  phone: z.string().regex(/^\+?[0-9 ]{6,20}$/),
  role: z.string().trim().max(40).nullish(),
  /** Empresa de chaggu (id) o nombre libre; null para quitarla. */
  companyId: z.string().nullish(),
  companyName: z.string().trim().min(2).max(80).nullish(),
});
export const AgentWaitlistInput = z.object({ agent: z.string().regex(/^[a-z0-9-]{2,40}$/), join: z.boolean().default(true) });


export interface OrgDomainDTO {
  domain: string;
  status: 'pending' | 'idp' | 'dns';
  /** Registro TXT que el administrador debe crear en su DNS. */
  txtName: string;
  txtValue: string;
  verifiedAt: string | null;
  lastCheckedAt: string | null;
}

export interface PersonDTO {
  phone?: string | null;
  company?: string | null;
  bio?: string | null;
  id: string;
  name: string;
  kind: 'human' | 'agent';
  orgId: string | null;
  title: string | null;
  area: string | null;
  guest: boolean;
  guestUntil: string | null;
  availability?: AvailabilityDTO;
  avatarUrl?: string | null;
  /** Horario de descanso de la persona (solo si lo tiene encendido): a quien escribe se le avisa que no le sonará. */
  sleep?: { start: string; end: string; tz: string } | null;
  /** Ya no trabaja en su empresa. null o ausente: sigue ahí. */
  left?: LeftDTO | null;
}
/** Desde cuándo y cómo se sabe: `company`, su empresa le cerró la cuenta; `me`, lo marqué yo y solo yo lo veo (left.ts). */
export interface LeftDTO { at: string; by: 'company' | 'me' }

export interface WorkspaceDTO {
  id: string;
  name: string;
  department: string | null;
  glyph: string | null;
  owningOrgId: string;
  organizationIds: string[];
  /** Participantes activos del espacio (vacío para terceros: solo ven sus grupos). */
  memberIds: string[];
  myRole: WorkspaceRole;
  createdAt: string;
  pinnedAt: string | null;
  /**
   * Espacio casa de una empresa: sus grupos internos se muestran en «Tu organización» sin cabecera de espacio.
   * Clientes viejos: ausente (se trata como false).
   */
  isOrgHome?: boolean;
  /**
   * Empresa invitada que aún no entra (el nombre que escribió quien creó la relación). Mientras el espacio
   * no tenga otra empresa, se muestra en «Relaciones» con este nombre y como pendiente. Clientes viejos: ausente.
   */
  counterpartName?: string | null;
  /** CH125 El espacio es una comunidad: varios grupos con anuncios y, si quiere, un espacio anónimo. Ausente = no lo es. */
  community?: CommunityInfoDTO;
}

export interface ConversationDTO {
  id: string;
  workspaceId: string | null;
  kind: ConversationKind;
  level: ConversationLevel;
  name: string | null;
  internalOrgId: string | null;
  memberIds: string[];
  /**
   * Admins del grupo (como WhatsApp): pueden sumar, sacar y nombrar o quitar admins. Quien administra el espacio
   * también puede hacerlo aunque no esté aquí (eso se ve en canManage). Ausente = servidor anterior.
   */
  adminIds?: string[];
  /** Quién creó el grupo: no se le puede sacar ni quitar el admin. Ausente = servidor anterior. */
  createdBy?: string;
  /**
   * CH125 Rol de cada persona en el grupo, con sus palabras («Líder de proyecto»): persona → rol, solo quienes tienen uno.
   * Lo ven todos y no da permisos. Ausente en los directos y con un servidor anterior.
   */
  memberTags?: Record<string, string>;
  /** La archivé en mis preferencias personales: no va en mis listas ni cuenta en los globos. Ausente = no. */
  archived?: boolean;
  lastMessageSeq: number;
  lastEventSeq: number;
  lastMessageAt: string | null;
  lastMessagePreview: string | null;
  lastReadSeq: number;
  readRevision?: number;
  unread: number;
  canPost: boolean;
  canManage: boolean;
  /** Mensajes visibles para mí a partir de este seq (exclusivo). */
  historyFromSeq: number;
  /** Bifurcación: de qué conversación y mensaje se derivó. El nombre del origen solo se conoce si también lo puedo leer. */
  parentId: string | null;
  parentMessageId: string | null;
  parentMessageSeq: number | null;
  deriveKind: DeriveKind | null;
  /** Sidechat abierto desde un asunto: las tareas creadas aquí son hijas de él. */
  sideIssueId?: string | null;
  deriveReason: string | null;
  returnedAt: string | null;
  openIssues: number;
  /** Preferencias personales. */
  pinnedAt: string | null;
  mutedUntil: string | null;
  /** Foto del grupo o chat (/api/v1/avatars/…) o null. Clientes viejos pueden no traerla. */
  avatarUrl?: string | null;
  /**
   * Vista previa preferida para la lista: el último mensaje de texto (de una persona o un agente) entre los
   * últimos 20 visibles, aunque después haya mensajes de sistema. null si no hay ninguno. Clientes viejos: ausente.
   */
  lastHumanPreview?: MessagePreviewDTO | null;
  /** Menciones a mí (o @todos) sin leer: con seq mayor que lo que ya leí. Clientes viejos: ausente. */
  unreadMentions?: number;
  /** CH125 De lo que cuenta `unread`, los avisos que la web no muestra en el chat (tareas y abrir un hilo): ella los descuenta. Ausente = ninguno. */
  quietSeqs?: number[];
  /** Preferencia personal de vista previa de enlaces en esta conversación (ausente = 'large'). */
  linkPreviews?: LinkPreviewMode;
  /** Sonido de este chat para mí (ausente o null = mi predeterminado). */
  sound?: SoundChoice | null;
  /** Enlaces compartidos en la conversación (visibles para mí). Clientes viejos: ausente. */
  linkCount?: number;
  /** CH125 Lo que me piden confirmar o contestar aquí, del más viejo al más nuevo. Ausente = nada pendiente. */
  asks?: PendingAskDTO[];
  /** CH125 Lo que pido siempre al escribir aquí (preferencia mía). Ausente = nada. */
  alwaysAsk?: AskKind;
  /** CH125 Grupo de una comunidad: cómo se entra. Ausente = no es de una comunidad. */
  communityAccess?: CommunityAccess;
  /** CH125 En este grupo se puede participar con un alias en vez del nombre. */
  anonAllowed?: boolean;
}

/** Una entrada de la bandeja «Menciones» (GET /mentions). */
export interface MentionItemDTO {
  message: MessageDTO;
  conversationId: string;
  /** true si fue @todos y no una mención directa. */
  all: boolean;
  read: boolean;
  /** Ya escribí en esa conversación después de la mención (o la respondí citándola). Servidor anterior: ausente. */
  answered?: boolean;
  createdAt: string;
}

/** Resumen de adjuntos para vistas previas: «📷 Foto», «📷 3 fotos», «🎬 Video», «📎 nombre». */
export interface AttachmentSummaryDTO {
  count: number; images: number; videos: number; files: number; firstName: string | null;
  /** Notas de voz (no cuentan en files) y la duración de la primera. Clientes viejos: ausentes. */
  voices?: number; voiceDurationMs?: number | null;
}
export interface MessagePreviewDTO {
  messageId: string;
  seq: number;
  authorId: string;
  /** Texto (puede ser '' si el mensaje solo trae adjuntos). */
  body: string;
  attachments: AttachmentSummaryDTO | null;
  createdAt: string;
  /** Una sola vista (tanda 1.7): mostrar «① Foto», «① Mensaje» o «① Nota de voz», nunca el contenido. */
  viewOnce?: boolean;
  /** CH125 Lo escribió alguien del grupo con su alias. */
  anon?: AnonAliasDTO | null;
}

/**
 * Adjunto de un mensaje. url y thumbUrl son rutas del API que exigen Bearer (quien puede leer el mensaje).
 * width/height solo en imágenes cuyo formato el servidor sabe leer; thumbUrl solo si alguien subió la miniatura.
 */
export interface AttachmentProvenanceDTO { version: 1; provider: 'openverse' | 'memegen' | 'klipy'; title: string; attribution: string; sourceUrl: string | null; author?: string | null; license?: string | null; licenseUrl?: string | null }
export interface AttachmentDTO {
  provenance?: AttachmentProvenanceDTO | null;
  id: string;
  name: string;
  contentType: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  url: string;
  thumbUrl: string | null;
  /** 'voice' = nota de voz. Ausente en adjuntos viejos (= 'file'). */
  kind?: 'file' | 'voice';
  durationMs?: number | null;
  /** ≤ 64 valores entre 0 y 1 para dibujar la onda. */
  waveform?: number[] | null;
  transcript?: VoiceTranscriptDTO | null;
  /** Solo en PDFs firmados con Chaggu (POST /attachments/:id/sign): quién firmó, cuándo y la huella del resultado. */
  signing?: AttachmentSigningDTO | null;
  /**
   * Solo en videos (contentType video/*, kind sigue siendo 'file' para no romper apps viejas): ruta del API que,
   * con Bearer, responde { url, expiresIn } con una URL prefirmada de S3 para reproducir en streaming (Range directo
   * a S3). En videos, durationMs, width y height vienen del cliente que lo subió (docs/VIDEO.md).
   */
  playUrl?: string | null;
}

/** GET /attachments/:id/play: URL prefirmada de S3 (inline, o attachment con ?download=1) válida expiresIn segundos. */
export interface VideoPlayDTO { url: string; expiresIn: number; contentType: string }

/** Bytes por categoría. Cada objeto de S3 cuenta una sola vez (los reenvíos comparten el objeto). */
export interface StorageBreakdownDTO { videos: number; photos: number; files: number; voice: number }
/** GET /me/storage y GET /organizations/:id/storage: solo medición, todavía no hay cupo ni cobro. */
export interface StorageUsageDTO {
  scope: 'user' | 'organization';
  id: string;
  totalBytes: number;
  objects: number;
  breakdown: StorageBreakdownDTO;
  /** De dónde viene: adjuntos del chat o archivos del árbol (Drive). */
  bySource: { chat: number; drive: number };
  /** Solo en organization: cuántas personas con esa empresa principal suman algo. */
  people?: number;
  measuredAt: string;
}

/** Referencia corta de una firma (8 caracteres): va impresa en el sello del PDF y sirve para buscarla en el historial. */
export const signingRef = (signingId: string) => signingId.replace(/-/g, '').slice(0, 8).toUpperCase();

export interface AttachmentSigningDTO {
  id: string;
  signerId: string;
  signerName: string;
  signedAt: string;
  /** SHA-256 en hexadecimal del PDF original y del firmado. */
  originalSha256: string;
  signedSha256: string;
}

// ---------- Firmar PDFs ----------
/** Límite de firmas guardadas por persona y tamaño de cada PNG. */
export const MAX_SAVED_SIGNATURES = 12;
export const MAX_SIGNATURE_BYTES = 512 * 1024;
export const MAX_SIGN_PLACEMENTS = 300;

/**
 * Firma guardada: PNG con fondo transparente. url es una ruta del API que solo sirve a su dueño.
 * kind: firma completa o iniciales (rúbrica). source: cómo se hizo (solo informativo).
 */
export interface SignatureDTO {
  id: string;
  kind: 'signature' | 'initials';
  source: 'drawn' | 'typed' | 'uploaded';
  width: number;
  height: number;
  url: string;
  createdAt: string;
}

/**
 * Una marca sobre una página, en proporciones (0–1) de la página tal como se ve (ya girada),
 * con el origen arriba a la izquierda. page empieza en 1. La imagen llena la caja: el cliente
 * conserva la proporción de la firma.
 */
const PlacementBox = {
  page: z.number().int().min(1).max(5000),
  x: z.number().min(0).max(1), y: z.number().min(0).max(1),
  w: z.number().min(0.004).max(1), h: z.number().min(0.004).max(1),
};
export const SignPlacementInput = z.discriminatedUnion('type', [
  z.object({ type: z.literal('signature'), signatureId: z.uuid(), ...PlacementBox }),
  /** Texto libre, nombre o fecha ya formateada por el cliente. La letra se ajusta a la caja. */
  z.object({ type: z.literal('text'), text: z.string().trim().min(1).max(300), ...PlacementBox }),
]).refine((p) => p.x + p.w <= 1.001 && p.y + p.h <= 1.001, { message: 'outside_page' });
export type SignPlacementInput = z.infer<typeof SignPlacementInput>;

export const SignPdfInput = z.object({
  /** Para Word y Excel se firma únicamente la conversión revisada por este usuario. */
  officePdfSha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  clientMessageId: z.string().min(8).max(64),
  /** Texto del mensaje que acompaña al PDF firmado ('' = el servidor pone «✍️ Documento firmado»). */
  body: z.string().trim().max(2000).default(''),
  placements: z.array(SignPlacementInput).min(1).max(MAX_SIGN_PLACEMENTS),
  /** Sello pequeño bajo cada firma: «Firmado electrónicamente por … · fecha». */
  stamp: z.boolean().default(true),
  /** Agrega al final una hoja de constancia con las huellas y los datos de la firma. */
  certificate: z.boolean().default(false),
  /** El PDF ya trae una firma digital que se invalidaría: hay que confirmarlo (si no, 409 has_digital_signature). */
  acceptBreakingSignatures: z.boolean().default(false),
  /** Zona horaria IANA para las fechas del sello y la constancia. */
  timeZone: z.string().max(64).optional(),
});
export type SignPdfInput = z.input<typeof SignPdfInput>;
export interface SignInfoDTO {
  attachmentId: string; name: string; sizeBytes: number;
  hasDigitalSignature: boolean; encrypted: boolean;
  /** Si este adjunto ya es un PDF firmado con Chaggu. */
  signing: AttachmentSigningDTO | null;
  /** Firmas hechas en Chaggu sobre este documento (como original o como resultado). */
  history: AttachmentSigningDTO[];
}
/**
 * Historial «Documentos que firmé» (GET /me/signings). attachment es el PDF firmado si todavía puedo
 * leerlo (null si salí de la conversación o se borró); la constancia se conserva igual.
 */
export interface SigningHistoryItemDTO extends AttachmentSigningDTO {
  ref: string;
  documentName: string;
  conversationId: string;
  conversationName: string | null;
  messageId: string | null;
  sourceAttachmentId: string;
  resultAttachmentId: string;
  /** Quién mandó el PDF a firmar (autor del mensaje original), si no fui yo. */
  requestedById: string | null;
  requestedByName: string | null;
  /** Total de marcas (firmas, iniciales, textos) y en cuántas páginas del total. */
  marks: number;
  signatureMarks: number;
  pagesMarked: number;
  pages: number;
  stamp: boolean;
  certificate: boolean;
  attachment: AttachmentDTO | null;
}
export interface SigningHistoryPageDTO { signings: SigningHistoryItemDTO[]; nextBefore: string | null; total: number }
export const SigningHistoryQuery = z.object({
  before: z.iso.datetime().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  /** Busca en el nombre del documento, en quién lo pidió o por referencia (REF). */
  q: z.string().trim().max(120).optional(),
});
export interface SignPdfResult { message: MessageDTO; attachment: AttachmentDTO; signing: AttachmentSigningDTO; duplicate: boolean }

/**
 * Transcripción de una nota de voz. pending: en proceso; disabled: el servidor no tiene transcripción configurada
 * (la nota se escucha igual); failed: se puede reintentar con POST /attachments/:id/transcribe.
 * summary: una línea si la nota dura más de 45 s; suggestedIssue: título sugerido si la nota pide algo.
 */
export interface VoiceTranscriptDTO {
  status: 'pending' | 'done' | 'failed' | 'disabled';
  text?: string | null;
  language?: string | null;
  summary?: string | null;
  suggestedIssue?: string | null;
}
export const MAX_VOICE_MS = 15 * 60_000;
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
/** Videos (POST /conversations/:id/videos, subida por stream): la web y las apps los comprimen antes a H.264 720p. */
export const MAX_VIDEO_BYTES = 150 * 1024 * 1024;
export const MAX_ATTACHMENTS_PER_MESSAGE = 10;
/**
 * Archivos grandes (Illustrator, PSD, ZIP… de más de MAX_ATTACHMENT_BYTES): POST /conversations/:id/files y
 * /issues/:id/files, subida por stream como los videos (sin quedar enteros en memoria ni en el disco del servidor).
 * Reporte de Lorena 9-oct-2026: un .ai de 30 MB se quedaba «cargando».
 */
export const MAX_LARGE_FILE_BYTES = 150 * 1024 * 1024;

export type ForwardSource = 'whatsapp' | 'slack' | 'email' | 'teams' | 'tiecoms' | 'other';
/** Qué es el enlace (lo decide el servidor por dominio y ruta; 'link' si no se sabe). */
export type LinkKind = 'video' | 'short' | 'post' | 'article' | 'audio' | 'image' | 'doc' | 'code' | 'link';
export type LinkProvider = 'youtube' | 'tiktok' | 'instagram' | 'x' | 'linkedin' | 'facebook' | 'vimeo' | 'spotify' | 'google' | 'github';
export type LinkPreviewMode = 'large' | 'compact' | 'none';
/**
 * imageUrl es una ruta del API (/api/v1/previews/…): la miniatura ya está en chaggu.
 * kind, provider, author y durationSec son aditivos (clientes viejos los ignoran).
 */
export interface LinkPreviewDTO {
  url: string; title: string | null; description: string | null; siteName: string | null; imageUrl: string | null;
  kind?: LinkKind; provider?: LinkProvider | null;
  /** Canal o cuenta que publicó (YouTube, TikTok, Instagram, X). */
  author?: string | null;
  /** Duración del video o audio en segundos, si la página la declara. */
  durationSec?: number | null;
  /** Solo en MessageDTO.linkPreview(s): id del enlace en la biblioteca (PUT /links/:id/state, POST /links/:id/summary). */
  linkId?: string;
}

/** Reacción agregada: quién reaccionó con ese emoji (orden de la primera reacción). */
export interface ReactionDTO {
  emoji: string;
  userIds: string[];
  /** Reacciones que llegaron por un puente (WhatsApp): nombre visible, sin cuenta en chaggu. */
  external?: { name: string; source: ForwardSource }[];
}
/** Máximo de emojis distintos por mensaje. */
export const MAX_REACTIONS_PER_MESSAGE = 20;
/** Barra rápida (mismo orden en web, iOS y Android). 👀 y ✅ tienen acción si la empresa la tiene activa. */
export const QUICK_REACTIONS = ['👍', '❤️', '😂', '👀', '✅', '🙏'] as const;
export const REACTION_ACTIONS = { look: '👀', done: '✅' } as const;

/**
 * Forma canónica de un emoji para reaccionar: sin selectores de variación sobrantes y con U+FE0F
 * donde hace falta para verse como emoji (❤ → ❤️, 👍️ → 👍). null si no es exactamente un emoji.
 * Web, iOS y Android deben mandar esta forma; el servidor la vuelve a aplicar de todos modos.
 */
export function normalizeEmoji(input: string): string | null {
  const raw = input.trim();
  if (!raw || raw.length > 32) return null;
  const parts = raw.replace(/\uFE0F/g, '').split('\u200D').map((part) => {
    if (/^[0-9#*]\u20E3$/u.test(part)) return `${part[0]}\uFE0F\u20E3`;
    const first = String.fromCodePoint(part.codePointAt(0)!);
    const rest = part.slice(first.length);
    const needs = /\p{Extended_Pictographic}/u.test(first) && !/\p{Emoji_Presentation}/u.test(first) && !/^[\u{1F3FB}-\u{1F3FF}]/u.test(rest);
    return needs ? `${first}\uFE0F${rest}` : part;
  });
  const out = parts.join('\u200D');
  const Seg = (Intl as any).Segmenter;
  if (Seg && [...new Seg(undefined, { granularity: 'grapheme' }).segment(out)].length !== 1) return null;
  if (!/\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u.test(out)) return null;
  return out;
}

/** Un enlace de la biblioteca del chat (GET /conversations/:id/links, GET /links/saved). */
export interface LinkItemDTO {
  id: string;
  conversationId: string;
  messageId: string;
  messageSeq: number;
  authorId: string | null;
  url: string;
  host: string;
  kind: LinkKind;
  provider: LinkProvider | null;
  preview: LinkPreviewDTO | null;
  createdAt: string;
  /** Estado personal (solo mío). */
  savedAt: string | null;
  seenAt: string | null;
}
export interface LinksPageDTO { links: LinkItemDTO[]; hasMore: boolean }
export const LinkKindFilter = z.enum(['all', 'video', 'social', 'article', 'doc', 'other']);
export const LinksQuery = z.object({
  kind: LinkKindFilter.default('all'),
  q: z.string().trim().max(120).optional(),
  /** createdAt del último que ya tienes. */
  before: z.iso.datetime().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(40),
});
export const SavedLinksQuery = z.object({
  state: z.enum(['pending', 'seen', 'all']).default('pending'),
  before: z.iso.datetime().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export const LinkStateInput = z.object({ saved: z.boolean().optional(), seen: z.boolean().optional() })
  .refine((v) => v.saved !== undefined || v.seen !== undefined, { message: 'saved_or_seen' });
/** PUT /messages/:id/reactions/:emoji (cuerpo opcional). remindAt: hora del recordatorio de 👀 (el cliente sabe la zona horaria). */
export const ReactInput = z.object({ remindAt: z.iso.datetime().optional() });
export const ReactionActionsInput = z.object({ reactionActions: z.boolean() });
/** Agentes miembro (docs/AGENTES.md): lista de la empresa, alta, token y apagado. */
export const CreateAgentInput = z.object({
  name: z.string().trim().min(2).max(40).regex(/^@?[\p{L}\p{N}][\p{L}\p{N} ._-]*$/u, 'Usa letras, números, espacio, punto, guion o guion bajo'),
  title: z.string().trim().max(80).optional(),
  conversationIds: z.array(z.uuid()).max(50).optional(),
});
export interface AgentTaskDTO { id: string; title: string; status: string; chatId: string; chat: string | null; updatedAt: string }
export interface AgentDTO {
  id: string;
  name: string;
  title: string | null;
  area: string | null;
  avatarUrl: string | null;
  owner: { id: string; name: string } | null;
  createdAt: string;
  lastUsedAt: string | null;
  /** Tiene al menos un token MCP activo. */
  connected: boolean;
  /** Grupos del agente que quien mira también ve; hiddenGroups = los demás. */
  groups: { id: string; name: string | null }[];
  hiddenGroups: number;
  tasks: { open: number; done: number; recent: AgentTaskDTO[] };
  /** Quien mira puede rotar el token o apagarlo (administración o dueño). */
  canManage: boolean;
  /**
   * Webhook de salida (responde al instante). null = no tiene: el agente consulta por MCP cada cierto tiempo.
   * host y pending solo para quien lo administra; host nunca trae la ruta (puede llevar secretos).
   */
  webhook: { allMessages: boolean; host: string | null; pending: number | null; lastDeliveredAt: string | null } | null;
}

/** Resumen con IA bajo pedido. basis = de qué salió: el texto del artículo o solo la descripción (videos, redes). */
export interface LinkSummaryDTO { summary: string; basis: 'article' | 'description'; lang: 'es' | 'en' }
/**
 * messageId: mensaje original (p. ej. «Responder en privado»); el enlace solo abre si el lector puede leer el origen.
 * messageSeq y excerpt (≤ 200) los pone el servidor a partir del original cuando llega messageId.
 */
export interface ForwardedInfo {
  source: ForwardSource; author?: string | null; sentAt?: string | null; fromConversationId?: string | null;
  messageId?: string | null; messageSeq?: number | null; excerpt?: string | null;
}

/** Mensaje programado: solo lo ve quien lo escribió, hasta que sale. */
export interface ScheduledMessageDTO {
  id: string;
  conversationId: string;
  body: string;
  mentions: { userId: string; start: number; length: number }[];
  replyTo: string | null;
  sendAt: string;
  status: 'pending' | 'sending' | 'sent' | 'cancelled' | 'failed';
  messageId: string | null;
  error: string | null;
  createdAt: string;
  sentAt: string | null;
  /** CH125 Lo que pide al salir: confirmar recibido o una respuesta. */
  ask?: AskInput;
}

export interface ReminderDTO {
  id: string;
  conversationId: string;
  messageId: string | null;
  messageSeq: number | null;
  note: string | null;
  remindAt: string;
  firedAt: string | null;
  doneAt: string | null;
}

export type Rsvp = 'pending' | 'yes' | 'no' | 'maybe';
export interface CalendarEventDTO {
  id: string;
  /** null en reuniones de directos y chats grupales (multi, laterales). */
  workspaceId: string | null;
  conversationId: string;
  originMessageId: string | null;
  title: string;
  description: string | null;
  location: string | null;
  startsAt: string;
  endsAt: string;
  timezone: string;
  organizerId: string;
  invitees: { userId: string; rsvp: Rsvp }[];
  cancelledAt: string | null;
  updatedAt: string;
  /** Comentarios del evento (tanda 1.7). Ausente = servidor anterior. */
  commentCount?: number;
  /** Los 2 últimos comentarios, del más viejo al más nuevo. */
  lastComments?: EventCommentDTO[];
}

/** Comentario de un evento del calendario (GET/POST /events/:id/comments). */
export interface EventCommentDTO {
  id: string;
  eventId: string;
  authorId: string;
  body: string;
  createdAt: string;
}
export const EventCommentInput = z.object({ body: z.string().trim().min(1).max(4000) });

// ---------- Correo en el chat (docs/CORREO.md) ----------
/** Proveedor de correo: Gmail (google) u Outlook (microsoft). */
export const MailProvider = z.enum(['google', 'microsoft']);
export type MailProvider = z.infer<typeof MailProvider>;
export interface MailConnectionDTO {
  provider: MailProvider; label: 'Gmail' | 'Outlook'; available: boolean; unavailableReason: string | null;
  status: 'none' | 'active' | 'reconnect'; accountEmail: string | null;
  /** Todas las cuentas de ese proveedor, de la más antigua a la más nueva. status y accountEmail son los de la que se usa por defecto. */
  accounts?: { id: string; email: string | null; status: 'active' | 'reconnect' }[];
  /** Sirve, pero todavía no está abierto para su empresa (docs/CORREO.md › A quién le sale). Cada app lo dice en su idioma. */
  closed?: true;
}
export interface MailAddressDTO { name: string | null; email: string }
export interface MailAttachmentInfoDTO { id: string; name: string; size: number; contentType: string; /** Una imagen pegada en el texto, no un archivo adjunto. */ inline?: true; /** Su puesto en el correo, para pedirlo. Solo viene en los hilos. */ n?: number }
/** Fila de la lista (en vivo, no se guarda). */
export interface MailListItemDTO {
  provider: MailProvider; id: string; threadId: string | null; from: MailAddressDTO | null; to: MailAddressDTO[];
  subject: string; snippet: string; date: string | null; unread: boolean; hasAttachments: boolean; box: 'inbox' | 'sent';
}
export interface MailListDTO { items: MailListItemDTO[]; nextPage: string | null; accountEmail: string | null }
/**
 * Conversación de correo fijada (2-oct-2026). Dos pines independientes, como WhatsApp:
 * mainPinnedAt = arriba en la pantalla principal; mailPinnedAt = arriba en la pantalla Correo.
 */
export interface MailPinDTO {
  provider: MailProvider; threadKey: string; messageId: string; subject: string; from: MailAddressDTO | null; date: string | null;
  mainPinnedAt: string | null; mailPinnedAt: string | null;
}
/** PUT /mail/pins. threadKey = threadId del proveedor (o el id del correo si no tiene hilo). main/mail: true fija, false quita, ausente no cambia. */
export const MailPinInput = z.object({
  provider: z.enum(['google', 'microsoft']), threadKey: z.string().min(1).max(500), messageId: z.string().min(1).max(500),
  subject: z.string().max(300).default(''), from: z.object({ name: z.string().max(200).nullable().optional(), email: z.string().max(254) }).nullable().optional(),
  date: z.iso.datetime({ offset: true }).nullable().optional(), main: z.boolean().optional(), mail: z.boolean().optional(),
});
export type MailPinInputDTO = z.input<typeof MailPinInput>;
/** Correo completo leído en vivo (vista previa antes de compartir). */
export interface MailMessageDTO extends MailListItemDTO { cc: MailAddressDTO[]; /** A quién le mandé copia oculta. Solo viene en los míos. */ bcc?: MailAddressDTO[]; body: string; attachments: MailAttachmentInfoDTO[] }
// Hilos como chat (CH140): lo hablado por correo con una persona o un grupo. Se lee en vivo y no se guarda.
/** Un hilo en la lista. `mails` es null cuando el proveedor no lo dice sin abrirlo (Outlook). */
export interface MailThreadDTO {
  provider: MailProvider; id: string; accountEmail: string | null; subject: string; mails: number | null; people: MailAddressDTO[];
  last: { from: MailAddressDTO | null; mine: boolean; /** Lo escribió alguien de mi empresa. */ ours: boolean; snippet: string; at: string }; unread: boolean;
  /** Alguien de afuera me escribió a mí o a mi empresa, pide algo y nadie ha respondido (people.ts). */
  owed: boolean;
  /** Quién espera, si no es el de lo último: en un hilo puede haber una respuesta para otras personas después (mail-tree.ts). */
  ask?: { from: MailAddressDTO; snippet: string; at: string };
  /** Si el hilo tiene apartes, en cuáles está la gente por la que se buscó (null: en lo de todos). En el chat con Rosa interesa lo de Rosa. */
  here?: (string | null)[];
  /** Las direcciones de cada persona del chat que están en el hilo, y cuántas deben ir juntas: al abrirlo se sabe en cuáles partes está. Es más de fiar que `here`, que es de cuando se pidió la lista y en Outlook no se sabe. */
  near?: { people: string[][]; need: number };
  /** Lo puso a mano en este chat (no salió por las direcciones). */
  linked?: boolean;
  /** Nadie lo escribió: lo manda un sistema o es publicidad. No espera respuesta. */
  auto?: boolean;
}
export interface MailThreadListDTO {
  threads: MailThreadDTO[]; next: string | null;
  /** Buzones que no respondieron esta vez: lo que se ve puede estar incompleto. */
  failed: { provider: MailProvider; email: string | null; code: string }[];
  /** Cuentas conectadas que se consultaron. 0 = no hay correo conectado. */
  accounts: number;
  /** De cuántas personas del chat (sin contarme) hay correo guardado. */
  known: number; others: number;
  /** Direcciones de esos hilos que ya no existen: un correo rebotó y no han vuelto a escribir desde ahí. */
  bounced?: { email: string; at: string }[];
}
export interface MailThreadItemDTO extends MailBubble<MailAttachmentInfoDTO> { /** Lo escribí yo. */ mine: boolean; /** Lo escribió alguien de mi empresa. */ ours: boolean; /** A quién le mandé copia oculta: solo lo sé yo, y no va cuando el hilo se lleva a un chat. */ bcc?: MailAddressDTO[] }
/** Quienes van juntos en un hilo que se abrió en varios: `id` null es lo de todos; un aparte lleva el id de su primer correo (mail-tree.ts). */
export interface MailCircleDTO {
  id: string | null; people: MailAddressDTO[]; /** El correo del que salió el aparte. */ of: string | null; /** Empezó con un reenvío. */ fwd?: true;
  reply: MailThreadFullDTO['reply']; /** Lo último es de afuera y nadie ha respondido. */ owed: boolean; /** Entonces, cuál correo es. */ ask?: string; /** Su último correo. */ lastId: string;
}
export interface MailThreadFullDTO {
  provider: MailProvider; id: string; accountEmail: string | null; subject: string; mails: number; people: MailAddressDTO[]; items: MailThreadItemDTO[];
  /** Solo vienen los más recientes: el hilo es más largo. */
  cut: boolean;
  /** A quién le llega lo que se responda aquí si no escojo, y con qué asunto. null = no hay a quién. */
  reply: { to: MailAddressDTO[]; cc: MailAddressDTO[]; subject: string } | null;
  /** Lo que se le mandó a otras personas o a menos: solo viene si hay algún aparte, con lo de todos de primero. */
  circles?: MailCircleDTO[];
  /** A cuál de los apartes va `reply`. Sin esto, a todos. */
  front?: string;
  /** El correo más reciente que vieron todos (para llevar el hilo al chat). */
  lastId: string;
  /** Alguien de afuera espera respuesta; `ask`, en cuál correo la pidió. */
  owed: boolean; ask?: string;
  /** El cargo y el teléfono con que firma cada quien, por su correo. Solo para quien mira: no va cuando el hilo se lleva a un chat. */
  signs?: Record<string, MailSign>;
  /** Se reconoció a alguien de chaggu en este hilo y quedó en mi libreta: hay que volver a leerla. */
  met?: boolean;
}
/** Lo que pesan entre todos los adjuntos de un correo que sale de chaggu. Es lo que dejan Gmail y casi todos los que lo reciben. */
export const MAX_MAIL_FILES_BYTES = 25 * 1024 * 1024;
export const MAX_MAIL_FILES = 20;
const MailTo = (max: number) => z.array(z.email().max(254)).max(max);
/** Con qué nombre va cada quien: el mismo que se mostró antes de enviar. De quien no venga, el que firma en el hilo o el de mi libreta. */
const MailNames = z.record(z.string().max(254), z.string().max(200).transform((x) => x.replace(/[\x00-\x1f\x7f]+/g, ' ').trim())).refine((x) => Object.keys(x).length <= 150).default({});
/**
 * Responder en un hilo. `on`: a quiénes, si se abrió en varios (null, a todos; el id de un correo, a los de ese). Sin él, a donde diga `reply`.
 * recipients: a quiénes se le mostró que iba el hilo. Si ya no coincide (alguien entró o salió), no sale: 409
 * recipients_changed. `to` y `cc`: solo si cambié a quién le llega; sin ellos, a todos los del hilo. Con archivos, va como formulario:
 * `mail` es esto en JSON y cada `file`, un adjunto; entonces puede ir sin texto.
 */
export const MailThreadReplyInput = z.object({ body: z.string().trim().max(20000), on: z.string().max(500).nullable().optional(), recipients: z.array(z.string().max(254)).min(1).max(200), to: MailTo(50).min(1).optional(), cc: MailTo(50).optional(), bcc: MailTo(50).default([]), names: MailNames,
  /** Si le llega a alguien que no tenía el correo, va citado debajo: en qué idioma y con la hora de dónde se dice cuándo fue. */ lang: z.enum(['es', 'en']).default('es'), timezone: z.string().max(64).optional() });
/** Un correo nuevo para alguien, desde una de mis cuentas. Los archivos, como al responder. */
export const MailNewInput = z.object({ provider: MailProvider, account: z.uuid().optional(), to: MailTo(50).min(1), cc: MailTo(50).default([]), bcc: MailTo(50).default([]), names: MailNames,
  subject: z.string().max(300).transform((x) => x.replace(/[\r\n]+/g, ' ').trim()).default(''), body: z.string().trim().max(20000) });
export const MailThreadLinkInput = z.object({ provider: MailProvider, threadId: z.string().min(1).max(500), state: z.enum(['linked', 'hidden']).nullable() });
/**
 * Un correo o un número de WhatsApp de alguien, en mi libreta privada. El número va con indicativo y solo dígitos. De quien no está en
 * chaggu no hay `personId`: `outside` es la dirección por la que se le conoce, m:<correo> o w:<número>.
 */
export interface ContactAddressDTO { id: string; personId: string | null; outside?: string; channel: 'mail' | 'whatsapp'; address: string; label: 'work' | 'personal' }
/** Mi libreta. `chats`: donde puse algún correo a mano. `accounts`: cuentas de correo conectadas. */
export interface MailBookDTO { contacts: ContactAddressDTO[]; chats: string[]; accounts: number }
export const ContactAddressInput = z.object({ personId: z.uuid().optional(), outside: z.string().max(260).regex(/^(?:m:[^\s@]+@[^\s@]+|w:[1-9]\d{7,14})$/).optional(), channel: z.enum(['mail', 'whatsapp']).default('mail'), address: z.string().trim().min(5).max(254), label: z.enum(['work', 'personal']).default('work'), rejected: z.boolean().default(false) })
  .refine((x) => x.channel !== 'mail' || z.email().safeParse(x.address).success, { path: ['address'], message: 'Escribe un correo válido' })
  .refine((x) => !x.personId !== !x.outside && !(x.outside && x.rejected), { path: ['personId'], message: 'Falta de quién es' });
export type ContactAddressQuery = z.input<typeof ContactAddressInput>;
export const ContactAddressPatch = z.object({ label: z.enum(['work', 'personal']) });
/** `sure`: además de firmar con su nombre, escribe desde el dominio que su empresa probó. Esos quedan guardados sin preguntar. */
export interface MailSuggestDTO { added: ContactAddressDTO[]; suggestions: MailAddressDTO[] }

// La gente de una relación (CH140): una empresa, varias, o sus grupos. Se pide por canal, porque WhatsApp está en casa y el correo hay que ir a buscarlo.
export const AroundInput = z.object({ people: z.array(z.uuid()).max(400).default([]), orgs: z.array(z.uuid()).max(30).default([]), chats: z.array(z.uuid()).max(200).default([]), page: z.string().max(8000).optional(),
  /** Por correo, también quien no está en chaggu: alguien por sus direcciones, o toda la gente de una empresa por sus dominios. */
  emails: z.array(z.email().max(254).transform((x) => x.toLowerCase())).max(20).default([]), domains: z.array(z.string().max(253).regex(/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i).transform((x) => x.toLowerCase())).max(10).default([]),
  /** Por WhatsApp, el chat con quien no está en chaggu: su número, solo dígitos. */
  phones: z.array(z.string().regex(/^\d{7,15}$/)).max(20).default([]) });
export type AroundQuery = z.input<typeof AroundInput>;
/** Lo último que alguien dijo en los chats de chaggu que comparto con esa persona. `owed`: lo que espera respuesta mía en nuestro directo. */
export type SaidDTO = MessagePreviewDTO & { conversationId: string };
export interface PersonSaidDTO { personId: string; said: SaidDTO | null; owed: SaidDTO | null }
/**
 * «Ya está»: lo que alguien esperaba de mí se resolvió por otro lado (una llamada, en persona). Vale hasta `at`: si escribe algo después,
 * vuelve a faltar. `undo`: no era eso.
 */
export const OwedDoneInput = z.object({ at: z.iso.datetime({ offset: true }), undo: z.boolean().default(false), of: z.discriminatedUnion('channel', [
  z.object({ channel: z.literal('chaggu'), conversationId: z.uuid() }),
  z.object({ channel: z.literal('whatsapp'), accountId: z.uuid(), jid: z.string().min(3).max(120) }),
  z.object({ channel: z.literal('teams'), chatId: z.string().min(3).max(320) }),
  z.object({ channel: z.literal('mail'), provider: MailProvider, threadId: z.string().min(1).max(500) }),
]) });
export type OwedDone = z.input<typeof OwedDoneInput>;
/**
 * Marcar para mí que alguien ya no trabaja en su empresa (`gone`), que sigue ahí (`here`: no se vuelve a preguntar por lo de antes) o
 * quitar lo que marqué (`none`). Alguien de chaggu va por su id; quien no está, por sus correos y sus números. `at`: desde cuándo.
 */
export const LeftInput = z.object({ personId: z.uuid().optional(), emails: z.array(z.email().max(254)).max(20).default([]), phones: z.array(z.string().regex(/^[1-9]\d{7,14}$/)).max(20).default([]),
  state: z.enum(['gone', 'here', 'none']), at: z.iso.datetime({ offset: true }).optional() }).refine((x) => !!x.personId || x.emails.length + x.phones.length > 0, { path: ['personId'], message: 'Falta de quién se trata' });
export type LeftQuery = z.input<typeof LeftInput>;
/** Alguien que está en esos correos, esté o no en chaggu. */
export interface MailPersonDTO {
  email: string; name: string | null; /** Quién es en chaggu, si lo sé. */ personId: string | null; /** De mi empresa. */ ours: boolean; /** En cuántos hilos está. */ threads: number;
  /** Lo último que escribió. null: solo ha estado en copia. */
  said: { at: string; snippet: string; subject: string; provider: MailProvider; threadId: string } | null;
  /** No es alguien: un sistema que avisa, o publicidad. */
  auto?: boolean;
}
export interface MailAroundDTO extends MailThreadListDTO { people: MailPersonDTO[]; /** Con qué correos de empresa se buscó. */ domains: string[] }

// WhatsApp de una persona, un grupo o una relación (CH140, docs/WHATSAPP.md). Solo de mis cuentas, y nada marca como leído.
export interface WaTalkDTO {
  accountId: string; accountLabel: string; accountKind: WaKind; accountStatus: WaStatus; sendEnabled: boolean;
  jid: string; name: string; isGroup: boolean; participants: number | null;
  /** En un 1 a 1: su número, solo dígitos. */
  phone: string | null; personId: string | null; unread: number;
  last: { mine: boolean; author: string | null; kind: string; text: string; at: string } | null;
  /** Lo último que escribió la otra persona, aunque yo ya haya contestado. null: no ha escrito, o es un grupo. */
  heard: { at: string; text: string } | null;
  /** Lo que escribió después de lo último mío y espera respuesta. No siempre es lo último: «¿me la mandas?» y después «gracias». Nunca en un grupo. */
  owed: { at: string; text: string } | null;
  /** Cuándo le mandé por aquí un enlace para entrar a chaggu, si es de lo último que se dijo. */
  invited?: string;
  /** Lo puse a mano en este chat. */
  linked?: boolean;
  /** Sus mensajes ya se copian a este chat de chaggu (o de ahí salió la invitación). */
  copied?: boolean;
  /** En un grupo: cuántas de estas personas están. */
  common?: number;
  /** Teams: la cuenta de la otra persona, para poder decir que no es suya. */
  owner?: { id: string; email: string | null };
  /** Teams: el mismo chat, en Teams. */
  webUrl?: string;
}
/** Una cuenta mía. `ready` false: está sincronizando lo privado y todavía no se muestra nada de ella. */
export interface WaSourceDTO { id: string; label: string; kind: WaKind; status: WaStatus; ready: boolean; sendEnabled: boolean; /** Mi número en esa cuenta, solo dígitos: dice mi indicativo. */ phone: string | null }
/** Un número de alguien. `id` null: sale de su perfil de chaggu, no de mi libreta. */
export interface WaNumberDTO { id: string | null; personId: string; address: string; label: 'work' | 'personal' }
export interface WaWithDTO { accounts: WaSourceDTO[]; numbers: WaNumberDTO[]; chats: WaTalkDTO[]; /** Una persona: los grupos en común. Un grupo: los que parecen ser el mismo y todavía no puse. */ groups: WaTalkDTO[] }
/** Con quién tengo chat de WhatsApp y en qué chats de chaggu puse alguno: para saber dónde mostrarlo sin preguntar uno por uno. */
export interface WaBookDTO { accounts: number; people: string[]; chats: string[] }
export const WaTalkLinkInput = z.object({ accountId: z.uuid(), jid: z.string().min(3).max(120), state: z.enum(['linked', 'hidden']).nullable() });
export interface WaPersonDTO {
  phone: string; name: string | null; personId: string | null; /** La empresa que yo le puse en WhatsApp, si no se sabe por chaggu. */ orgId: string | null;
  chat: { accountId: string; jid: string } | null;
  said: { at: string; text: string; accountId: string; jid: string; /** El grupo donde lo dijo. null: a mí. */ group: string | null } | null;
  groups: number;
}
export interface WaAroundDTO { accounts: WaSourceDTO[]; people: WaPersonDTO[]; chats: WaTalkDTO[]; groups: WaTalkDTO[]; /** Mis chats con los números que le agregué a quien no está en chaggu, sea o no de esta relación. */ outside?: WaTalkDTO[]; /** Quién más parece ser de esa empresa. Solo si se pregunta por una. */ maybe?: WaMaybeDTO[] }
/** Un contacto o un grupo de mi WhatsApp que se llama como la empresa: se pregunta si es de ella. `ref`: su número, o el jid del grupo. */
export interface WaMaybeDTO { ref: string; accountId: string; jid: string; name: string; isGroup: boolean; participants: number | null; at: string }
/** Un contacto o un grupo de mi WhatsApp es de esa empresa (`in`), no lo es (`out`), o se deja como estaba (null). Solo para mí. */
export const WaOrgInput = z.object({ ref: z.string().max(120).regex(/^(?:[1-9]\d{7,14}|[\w.-]{3,100}@g\.us)$/), orgId: z.uuid(), state: z.enum(['in', 'out']).nullable() });
export type WaOrgQuery = z.input<typeof WaOrgInput>;

// Microsoft Teams como un canal más (CH140, docs/TEAMS.md). Se lee en vivo de la cuenta de trabajo de cada quien y no se guarda.
/** Sus chats se entregan como los de WhatsApp (WaTalkDTO) y esta es su «cuenta»: hay una sola por persona. `jid` es el id del chat. */
export const TEAMS = 'teams';
export interface TeamsConnectionDTO { available: boolean; unavailableReason: string | null; /** Como en MailConnectionDTO. */ closed?: true; status: 'none' | 'active' | 'reconnect'; accountEmail: string | null; displayName: string | null }
/** Si tengo Teams, con quién tengo chat y en qué chats de chaggu puse alguno. */
export interface TeamsBookDTO { available: boolean; status: TeamsConnectionDTO['status']; email: string | null; people: string[]; chats: string[] }
/** Una cuenta de Teams que parece de alguien: se pregunta. `loose`: no se pudo comprobar que ese correo sea de su organización. */
export interface TeamsAccountDTO { id: string; name: string; email: string | null; loose: boolean }
/** Esa cuenta de Teams es de esta persona, o no lo es. Queda en mi libreta privada. */
export const TeamsOwnerInput = z.object({ id: z.string().regex(/^[\w-]{3,80}$/).transform((x) => x.toLowerCase()), yes: z.boolean() });
export const TeamsLinkInput = z.object({ chatId: z.string().min(3).max(320), state: z.enum(['linked', 'hidden']).nullable() });
export const TeamsSendInput = z.object({ text: z.string().trim().min(1).max(4000) });
export interface TeamsPersonDTO {
  id: string; name: string | null; email: string | null; personId: string | null; /** Su chat conmigo. */ jid: string | null;
  said: { at: string; text: string; jid: string; /** El chat de grupo donde lo dijo. null: a mí. */ group: string | null } | null;
  groups: number;
}
export interface TeamsAroundDTO { people: TeamsPersonDTO[]; chats: WaTalkDTO[]; groups: WaTalkDTO[] }
/** Un contacto de mi WhatsApp, para escogerlo sin escribir el número. */
export interface WaContactDTO { phone: string; name: string; accountLabel: string; lastAt: string | null }
/** Un hilo de correo dentro de una tarjeta del chat. items solo llega con full=true; last, en la tarjeta. */
export interface SharedThreadDTO { mails: number; people: MailAddressDTO[]; count: number; last?: SharedThreadItemDTO[]; items?: SharedThreadItemDTO[] }
export interface SharedThreadItemDTO extends Omit<MailBubble<MailAttachmentInfoDTO>, 'aside' | 're'> { /** Del lado de quien lo llevó. */ out: boolean }

export const MailListQuery = z.object({
  provider: MailProvider,
  /** Cuál de mis cuentas de ese proveedor (MailConnectionDTO.accounts). Sin esto, la que se usa por defecto. */
  account: z.uuid().optional(),
  box: z.enum(['inbox', 'sent', 'all']).default('inbox'),
  /** Pestaña de Recibidos: Gmail primary/promotions/updates/social/forums; Outlook focused/other. any = todas. */
  category: z.enum(['primary', 'promotions', 'updates', 'social', 'forums', 'focused', 'other', 'any']).optional(),
  q: z.string().trim().max(200).optional(),
  from: z.string().trim().max(200).optional(),
  to: z.string().trim().max(200).optional(),
  after: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  before: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  attachments: z.enum(['1', 'true']).optional(),
  unread: z.enum(['1', 'true']).optional(),
  label: z.string().trim().max(100).optional(),
  page: z.string().max(2000).optional(),
});
export const ShareMailInput = z.object({
  provider: MailProvider,
  messageId: z.string().min(1).max(500),
  /** Llevar todo el hilo, hasta messageId (el último que se vio). */
  threadId: z.string().min(1).max(500).optional(),
  /** Un chat (clientes anteriores) o varios a la vez (conversationIds, hasta 10). */
  conversationId: z.uuid().optional(),
  conversationIds: z.array(z.uuid()).min(1).max(10).optional(),
  comment: z.string().trim().max(4000).optional(),
  topicId: z.uuid().nullable().optional(),
}).refine((x) => x.conversationId || x.conversationIds?.length, { message: 'Elige al menos un chat' });
export type SharedMailStatus = 'pending' | 'scheduled' | 'replied';
export interface SharedMailCommentDTO { id: string; emailId: string; authorId: string; body: string; createdAt: string }
/**
 * Un mensaje dentro de una tarjeta de WhatsApp con varios (SharedMailDTO.wa.items). attachmentId apunta a
 * chagguAttachments (si ya no está ahí, se eliminó del chat: no se pinta).
 */
export interface WaSharedItemDTO { waMessageId: string; author: string | null; fromMe: boolean; text: string; sentAt: string | null; attachmentId: string | null }
export interface SharedMailDTO {
  /** provider 'whatsapp': un mensaje de WhatsApp llevado al chat (sin responder desde chaggu; datos en wa). */
  id: string; conversationId: string; sharedBy: string; provider: MailProvider | 'whatsapp'; accountEmail: string | null;
  wa?: { chatName: string | null; isGroup: boolean; accountKind: 'personal' | 'business'; accountId: string; jid: string;
    /** Varios mensajes llevados juntos (2 a 50, en orden de envío): una sola tarjeta. Ausente con uno solo y en clientes viejos. */
    items?: WaSharedItemDTO[] } | null;
  direction: 'in' | 'out'; from: MailAddressDTO | null; to: MailAddressDTO[]; cc: MailAddressDTO[];
  /** body solo llega con full=true (GET /mail/shared/:id?full=1); en tarjetas y en vivo va ''. */
  subject: string; snippet: string; body: string; full?: boolean;
  /** Se guardó solo lo nuevo: el historial citado y la firma se ven con GET /mail/shared/:id/original (en vivo). */
  trimmed?: boolean;
  sentAt: string | null; attachments: MailAttachmentInfoDTO[];
  chagguAttachments?: AttachmentDTO[];
  mediaStatus?: WaMediaDTO['status'];
  messageId: string | null; comment: string | null; status: SharedMailStatus; repliedAt: string | null; repliedBy: string | null;
  /** Respuesta programada pendiente (solo la ve quien la programó). */
  scheduledReply: { id: string; sendAt: string } | null;
  issueId: string | null; commentCount: number; lastComments: SharedMailCommentDTO[]; createdAt: string;
  /** Abrir en Gmail/Outlook (solo para quien lo compartió; null para los demás y en vivo). */
  webLink?: string | null;
  /** Se llevó el hilo entero: los demás campos son los de su último correo. */
  thread?: SharedThreadDTO | null;
}
/** Responder un correo de tu buzón en vivo (sin traerlo antes a un chat). */
export const MailLiveReplyInput = z.object({ body: z.string().trim().min(1).max(20000), cc: z.array(z.email()).max(20).optional() });
export const MailReplyInput = z.object({
  body: z.string().trim().min(1).max(20000),
  cc: z.array(z.email()).max(20).optional(),
  /** Adjuntos que ya están en el chat (se envían con la respuesta). */
  attachmentIds: z.array(z.uuid()).max(10).optional(),
  /** Programar: si no llega, sale ya. */
  sendAt: z.iso.datetime({ offset: true }).optional(),
  notifyChat: z.boolean().default(true),
});
export const MailTaskInput = z.object({
  title: z.string().trim().min(2).max(200),
  ownerId: z.uuid().nullable().optional(),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  closeOnReply: z.boolean().default(true),
});
/** «Comentar en chaggu» desde un mensaje de WhatsApp. */
/** Reenviar una tarjeta de correo o WhatsApp a otros chats: cada chat recibe su copia con hilo propio. */
export const ForwardSharedInput = z.object({ conversationIds: z.array(z.uuid()).min(1).max(10), comment: z.string().trim().max(4000).optional() });
/** Máximo de mensajes de WhatsApp que se llevan juntos en una tarjeta, y de archivos entre ellos. */
export const WA_SHARE_MAX_MESSAGES = 50;
export const WA_SHARE_MAX_FILES = 10;
/**
 * Llevar mensajes de WhatsApp a uno o varios chats. messageId (uno, clientes viejos) o messageIds (varios del
 * mismo chat de WhatsApp, cualquier orden): con varios llega una sola tarjeta con wa.items en orden de envío.
 */
export const ShareWaInput = z.object({
  clientMessageId: z.string().min(1).max(64).optional(),
  accountId: z.uuid(), jid: z.string().min(3).max(200),
  messageId: z.string().min(1).max(200).optional(),
  messageIds: z.array(z.string().min(1).max(200)).min(1).max(WA_SHARE_MAX_MESSAGES).optional(),
  conversationId: z.uuid().optional(), conversationIds: z.array(z.uuid()).min(1).max(10).optional(),
  comment: z.string().trim().max(4000).optional(),
}).refine((x) => x.conversationId || x.conversationIds?.length, { message: 'Elige al menos un chat' })
  .refine((x) => x.messageId || x.messageIds?.length, { message: 'Elige al menos un mensaje', path: ['messageIds'] });

/** side = conversación lateral: consulta privada desde un mensaje (chat multi que cuelga de su origen). */
export type DeriveKind = 'same' | 'internal' | 'directive' | 'side';
export type IssueStatus = 'open' | 'in_progress' | 'waiting' | 'done' | 'cancelled';
/**
 * Revisión humana (2026-10-07, llamada con Lorena): la IA resuelve un ticket y lo deja «pending» para que una
 * persona lo apruebe antes de entregarlo; «changes» pide corrección y «human» marca que necesita intervención
 * humana (p. ej. radicar una factura). null = sin revisión. Es independiente del estado.
 */
export type IssueReview = 'pending' | 'approved' | 'changes' | 'human' | 'deploy';
/** deploy (9-oct): «Aprobar y desplegar»: la persona aprueba el plan y la tarjeta vuelve a quien la resolvió para aplicarlo. */
export const ISSUE_REVIEWS = ['pending', 'approved', 'changes', 'human', 'deploy'] as const;
/** Por qué una tarea está en mi bandeja de «Nuevas»: me la asignaron, me piden revisarla, revisaron la que pedí o llegó un ticket sin responsable a mi grupo. */
export type TaskInboxReason = 'assigned' | 'review' | 'reviewed' | 'ticket';
export interface TaskInboxItemDTO { issueId: string; reason: TaskInboxReason; actorId: string | null; at: string }

export interface IssueDTO {
  id: string;
  /** null en asuntos de directos y chats grupales (multi, laterales) y en los personales. */
  workspaceId: string | null;
  /** null = asunto personal (solo lo ve su dueño; solo lo reciben clientes con contrato ≥ 2026-09-28). */
  conversationId: string | null;
  originMessageId: string | null;
  originMessageSeq: number | null;
  title: string;
  status: IssueStatus;
  waitingOnOrgId: string | null;
  ownerId: string | null;
  /** Todos los responsables; ownerId conserva el primero para clientes anteriores. */
  assigneeIds?: string[];
  /** Imágenes y documentos de la tarea, con el mismo acceso que la tarea. */
  attachments?: AttachmentDTO[];
  requestedBy: string | null;
  dueDate: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  /** Desde cuándo está en el estado actual (para detectar cuellos de botella). */
  statusSince: string;
  closedAt: string | null;
  commentCount: number;
  /** Tarea derivada de este asunto (null = asunto principal). Ausente = servidor anterior. */
  parentIssueId?: string | null;
  /** Quién la ve: 'all' (todo el chat), 'org' (solo visibleOrgId + viewerIds), 'private' (solo viewerIds). */
  visibility?: IssueVisibility;
  visibleOrgId?: string | null;
  /** Personas con acceso explícito (solo en 'org' y 'private'). */
  viewerIds?: string[];
  /** Tema del chat (docs/TEMAS.md). null = sin tema; ausente = servidor anterior. */
  topicId?: string | null;
  /** Asunto que viene de una integración (p. ej. un ticket de la mesa de ayuda). Ausente = servidor anterior. */
  integrationId?: string | null;
  externalId?: string | null;
  /** Datos del sistema externo para mostrar (cliente, correo, prioridad, categoría…): pares texto→texto. */
  externalMeta?: Record<string, string> | null;
  /** Campos dinámicos (columnas propias de la tarea): nombre → texto, número o sí/no. Ausente = sin campos o servidor anterior. */
  fields?: Record<string, IssueFieldValue> | null;
  /** Revisión humana (ausente = sin revisión o servidor anterior). */
  review?: IssueReview | null;
  reviewBy?: string | null;
  reviewAt?: string | null;
  /** Quién la dejó por revisar (quien la resolvió): a quien vuelve al pedir corrección. */
  reviewRequestedBy?: string | null;
  /** Agente (o persona) trabajándola ahora mismo, con reserva vigente hasta claimedUntil. Ausente = libre. */
  claimedBy?: string | null;
  claimedUntil?: string | null;
}
export type IssueFieldValue = string | number | boolean;
export type IssueVisibility = 'all' | 'org' | 'private';

export interface IssueEventDTO {
  id: number;
  issueId: string;
  actorId: string;
  kind: 'created' | 'status' | 'owner' | 'due' | 'title' | 'comment' | 'waiting' | 'visibility' | 'assignees' | 'attachments' | 'moved' | 'fields' | 'review';
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface MessageDTO {
  id: string;
  conversationId: string;
  seq: number;
  authorId: string;
  clientMessageId: string | null;
  kind: 'text' | 'system';
  body: string;
  /** Server-authored comment without verified automatic credits; absent on legacy. Never disclosed before one-view opening. */
  displayBody?: string | null;
  replyTo: string | null;
  /** Si este mensaje trae de vuelta el resultado de una conversación derivada. */
  mergedFrom: string | null;
  /** Tipo de la conversación que devolvió el resultado ('side' = «Desde un sidechat»). Ausente en mensajes viejos. */
  mergedKind?: DeriveKind | null;
  /** Mensaje traído desde WhatsApp, Slack, correo u otra conversación. */
  forwarded: ForwardedInfo | null;
  /** Vista previa del primer enlace; llega después con message.updated. Clientes viejos pueden no traerla. */
  linkPreview?: LinkPreviewDTO | null;
  /** Vistas previas de hasta 3 enlaces (la primera = linkPreview). Ausente en mensajes viejos. */
  linkPreviews?: LinkPreviewDTO[];
  /** Reacciones (llegan con message.updated; no cuentan como no leído ni editan el mensaje). */
  reactions?: ReactionDTO[];
  /** Adjuntos en el orden de envío ([] o ausente si no hay; [] si el mensaje se eliminó). */
  attachments?: AttachmentDTO[];
  /** Menciones válidas (ya filtradas por el servidor); [] o ausente si no hay. */
  mentions?: MentionDTO[];
  /** Tema del mensaje (docs/TEMAS.md). null = sin tema; ausente = servidor anterior. */
  topicId?: string | null;
  /** Quién le puso el tema (cualquiera del chat puede). */
  topicBy?: string | null;
  /** Etiquetas #Nombre a otras conversaciones (tanda 1.7). name = el nombre al enviar. Ausente = sin refs. */
  refs?: MessageRefDTO[];
  /**
   * Mensaje de una sola vista (tanda 1.7). body llega '' y los adjuntos con url '' y thumbUrl null (conservan
   * kind, contentType, name y durationMs): el contenido solo sale por POST /messages/:id/open.
   */
  viewOnce?: boolean;
  /**
   * Para quien no es autor: 'unopened' | 'opened'. Para el autor: 'sent'. En los eventos en vivo (iguales para
   * todos) llega 'unopened': el cliente calcula 'sent' si authorId soy yo, y 'opened' si estoy en openedBy.
   */
  viewOnceState?: ViewOnceState;
  /** Quién lo abrió y cuándo (el autor lo muestra como «Visto por …»). */
  openedBy?: { userId: string; at: string }[];
  /** CH125 Encuesta. `body` trae la pregunta y las opciones en texto para versiones anteriores. */
  poll?: PollDTO | null;
  /** CH125 Pide confirmar recibido o una respuesta obligatoria. */
  ask?: AskDTO | null;
  /** CH125 Lo escribió alguien del grupo con su alias. `authorId` es ANON_USER_ID: quién fue no se sabe. */
  anon?: AnonAliasDTO | null;
  createdAt: string;
  editedAt: string | null;
  deletedAt: string | null;
}

/** Tema fijo de una conversación: banderita con color e ícono. TOPIC_LIMIT es solo un tope técnico. */
export interface TopicDTO {
  id: string;
  conversationId: string;
  name: string;
  color: TopicColor;
  icon: string;
  position: number;
  archivedAt: string | null;
  createdBy: string;
  createdAt: string;
}
export const TOPIC_LIMIT = 50;
export const TOPIC_COLORS = ['blue', 'green', 'orange', 'violet', 'magenta', 'aqua', 'red', 'yellow'] as const;
export type TopicColor = (typeof TOPIC_COLORS)[number];
export const CreateTopicInput = z.object({
  name: z.string().trim().min(1).max(40),
  color: z.enum(TOPIC_COLORS).optional(),
  icon: z.string().trim().min(1).max(8).optional(),
});
export const UpdateTopicInput = z.object({
  name: z.string().trim().min(1).max(40).optional(),
  color: z.enum(TOPIC_COLORS).optional(),
  icon: z.string().trim().min(1).max(8).optional(),
  archived: z.boolean().optional(),
  position: z.number().int().min(0).max(1000).optional(),
});
export const SetMessageTopicInput = z.object({ topicId: z.uuid().nullable() });
/** PUT /conversations/:id/topics/order: el orden nuevo de las banderitas (arrastrar). */
export const ReorderTopicsInput = z.object({ ids: z.array(z.uuid()).min(1).max(100) });

export interface BootstrapDTO {
  contract: string;
  serverTime: string;
  me: UserDTO;
  organizations: OrganizationDTO[];
  workspaces: WorkspaceDTO[];
  conversations: ConversationDTO[];
  people: PersonDTO[];
  /** Compartían algo conmigo y su empresa les cerró la cuenta: su nombre y su cara siguen en lo que escribieron, pero ya no se les puede escribir ni sumar a nada. */
  former?: PersonDTO[];
  /**
   * Funciones que el servidor tiene prendidas (aditivo: clientes viejos lo ignoran). `mail`: el correo está prendido, y se ven las tarjetas de
   * lo que alguien llevó a un chat. `mailbox` (CH140) y `teams`: si esta persona puede conectar su buzón y su Teams. Sin `mailbox` (servidor
   * anterior), lo mismo que `mail`.
   */
  features?: { calls: boolean; mail?: boolean; mailbox?: boolean; teams?: boolean };
  /** Id de gg (participante bot): su chat es el directo con este id; «Tú» es el directo con uno mismo. */
  assistantId?: string;
  /** 1.7.1: la llamada en la que estoy desde algún dispositivo (con myDevices), o null. Ausente = servidor anterior. */
  myActiveCall?: CallDTO | null;
  /** Llamadas perdidas desde la última vez que abrí Llamadas (número rojo). POST /calls/seen lo pone en 0. */
  missedCalls?: number;
  /** Chats de WhatsApp movidos a la bandeja (inboxPlace no null), de cuentas no removidas y sin ocultar. */
  waInbox?: WaChatDTO[];
  /** Conversaciones de correo fijadas (en la principal, en Correo o en las dos). Ausente = servidor anterior. */
  mailPins?: MailPinDTO[];
}

// ---------- Espacios y conversaciones ----------
export const CreateWorkspaceInput = z.object({
  name: z.string().trim().min(2).max(120),
  department: z.string().trim().max(160).optional(),
  glyph: z.string().trim().max(4).optional(),
  orgId: z.uuid().optional(),
});

export const CreateConversationInput = z.object({
  name: z.string().trim().min(2).max(120),
  kind: z.enum(['group', 'internal']).default('group'),
  level: z.enum(['directivo', 'operativo']).nullable().default(null),
  memberIds: z.array(z.uuid()).max(500).default([]),
});

/**
 * Nuevo grupo (el «+» de Grupos). Tres destinos:
 *  - org: grupo interno de mi empresa (va al espacio casa de la empresa; se crea si falta).
 *  - workspace: grupo dentro de una relación existente (espacio con otra empresa).
 *  - company: relación nueva: crea el espacio con esa empresa, el grupo y las invitaciones.
 * Un tercero invitado (guest) no puede crear grupos.
 */
export const CreateGroupInput = z.object({
  name: z.string().trim().min(2).max(120),
  target: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('org'), orgId: z.uuid().optional() }),
    z.object({ kind: z.literal('workspace'), workspaceId: z.uuid() }),
    z.object({ kind: z.literal('company'), companyName: z.string().trim().min(2).max(120), orgId: z.uuid().optional() }),
  ]),
  memberIds: z.array(z.uuid()).max(500).default([]),
  /** Correos a invitar al grupo (personas de la otra empresa o terceros). */
  inviteEmails: z.array(email).max(50).default([]),
  /** guest = tercero a título propio (asesor, mentor): no suma su empresa al espacio. */
  inviteRole: z.enum(['member', 'guest']).default('member'),
  /** Grupo solo de mi empresa dentro de la relación (su propio canal); no aplica a target org, que ya es interno. */
  internal: z.boolean().default(false),
  /** Además, un enlace directo con código corto para compartir por WhatsApp o donde sea (varias personas, 14 días). */
  shareLink: z.boolean().default(false),
  lang: z.enum(['es', 'en']).default('es'),
});
/** Lo que envía un cliente (los campos con valor por defecto son opcionales). */
export type CreateGroupRequest = z.input<typeof CreateGroupInput>;
export interface CreateGroupResultDTO {
  workspaceId: string; conversationId: string; invited: number;
  /** Con shareLink: el enlace y el código para compartir. */
  inviteUrl?: string; inviteCode?: string | null;
  /** A quienes no les salió el correo: la invitación sirve, y se les pasa su enlace por otro lado. */
  unsent?: { email: string; url: string }[];
  /** Con shareLink: lo hizo alguien a su nombre, y solo sirve con correo de empresa o a quien ya tenga cuenta. */
  workEmailOnly?: true;
}

/** Supervisión: los grupos donde participa gente de mi empresa (solo owner/admin de la empresa). */
export interface OversightGroupDTO {
  conversationId: string;
  name: string | null;
  kind: 'group' | 'internal';
  workspaceId: string;
  workspaceName: string;
  owningOrgId: string;
  organizationIds: string[];
  memberCount: number;
  /** Personas de mi empresa en el grupo. */
  myOrgMemberIds: string[];
  lastMessageAt: string | null;
  /** Si ya soy miembro; si no, lo abro en solo lectura. */
  iAmMember: boolean;
}
export interface OversightDTO { orgId: string; groups: OversightGroupDTO[] }

export const SetAdminInput = z.object({ admin: z.boolean() });

/** Largo máximo del rol en el grupo (en letras, no en bytes). */
export const MEMBER_TAG_MAX = 40;
/** Una sola línea, sin caracteres de control ni marcas invisibles de dirección. Vacío = sin rol. */
export function cleanMemberTag(x: string | null | undefined): string | null {
  const t = (x ?? '').normalize('NFC').replace(/[\p{Cc}\u2028\u2029]+/gu, ' ').replace(/[\u200B\u200E\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/g, '');
  return [...t.replace(/\s+/g, ' ').trim()].slice(0, MEMBER_TAG_MAX).join('').trim() || null;
}
export const SetMemberTagInput = z.object({ tag: z.string().max(400).nullable().transform(cleanMemberTag) });

// ---------- Integraciones por grupo ----------
// Las crea quien administra el espacio (lead/admin) o la empresa dueña (owner/admin). Publican como un bot del grupo.

export interface IntegrationDTO {
  id: string;
  workspaceId: string;
  conversationId: string;
  botUserId: string;
  name: string;
  /** Últimos 4 caracteres del token, para reconocerlo. */
  tokenHint: string;
  /** URL del webhook entrante (formato Slack). El token va en `Authorization: Bearer`. */
  webhookUrl: string;
  outgoingUrl: string | null;
  createdBy: string;
  createdAt: string;
  lastUsedAt: string | null;
  /** Entregas de salida que siguen fallando (para avisar al admin). */
  failingDeliveries: number;
}
/** Respuesta al crear o rotar: el token (y el secreto de salida) se muestran una sola vez. */
export interface IntegrationSecretDTO {
  integration: IntegrationDTO;
  token: string;
  /** URL con el token incluido, para sistemas que solo aceptan una URL (como un Incoming Webhook de Slack). */
  webhookUrlWithToken: string;
  outgoingSecret: string | null;
}

const OutgoingUrl = z.url().max(500).refine((u) => /^https:\/\//.test(u) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(u), 'Debe ser https');

export const CreateIntegrationInput = z.object({
  name: z.string().trim().min(2).max(80),
  outgoingUrl: OutgoingUrl.nullable().optional(),
});
export const UpdateIntegrationInput = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  outgoingUrl: OutgoingUrl.nullable().optional(),
  /** true = generar un secreto de salida nuevo (se muestra una vez). */
  rotateOutgoingSecret: z.boolean().optional(),
});

/** Webhook entrante con el formato de Slack (Incoming Webhooks): basta cambiar la URL. */
export const IncomingWebhookInput = z.object({
  text: z.string().max(12_000).optional(),
  blocks: z.array(z.any()).max(50).optional(),
  attachments: z.array(z.any()).max(20).optional(),
  username: z.string().max(80).optional(),
  mrkdwn: z.boolean().optional(),
  /** Tema del chat donde cae el mensaje: su id o su nombre. Sin tema (o si no existe / está archivado) va a General. */
  topic: z.string().trim().max(80).optional(),
  topic_id: z.string().trim().max(80).optional(),
  topicId: z.string().trim().max(80).optional(),
}).passthrough();

/**
 * Campos dinámicos de una tarea: hasta 30 columnas nombre → valor. Al editar, `null` borra el campo y los que no
 * vienen se conservan (se mezclan). Los nombres se guardan tal cual («Servicios», «Motivo», «Ambiente»…).
 */
export const IssueFieldKey = z.string().trim().min(1).max(60);
export const IssueFieldsInput = z.record(IssueFieldKey, z.union([z.string().max(2000), z.number().finite(), z.boolean(), z.null()]))
  .refine((m) => Object.keys(m).length <= 30, 'Máximo 30 campos');
export const ISSUE_FIELDS_MAX = 30;

/**
 * Columnas de las tareas de un grupo (las define un admin). `select` es una lista desplegable con opciones fijas
 * (p. ej. «Tipo»: Bug, Funcionalidad nueva, Mejora): un valor fuera de la lista se rechaza. Una tarea puede traer
 * además campos libres que no estén aquí.
 */
export type TaskColumnType = 'text' | 'select' | 'number' | 'checkbox';
export interface TaskColumnDTO { name: string; type: TaskColumnType; options?: string[] }
export const TaskColumnInput = z.object({
  name: IssueFieldKey,
  type: z.enum(['text', 'select', 'number', 'checkbox']),
  options: z.array(z.string().trim().min(1).max(80)).max(50).optional(),
}).refine((c) => c.type !== 'select' || (c.options?.length ?? 0) > 0, 'Una lista desplegable necesita opciones');
export const TaskColumnsInput = z.object({ columns: z.array(TaskColumnInput).max(ISSUE_FIELDS_MAX) });

/**
 * Al llegar un ticket (pedido de Danny 9-oct): por grupo, a quién se asigna solo (persona o agente 🤖 del grupo),
 * en qué estado entra y qué valores de columna trae (p. ej. «Estado»: «Ticket nuevo»). null = manual: llega sin
 * responsable, avisa al grupo en «Nuevas» y una persona decide si se lo pasa a la IA. Solo aplica a tickets que
 * llegan por una integración del grupo sin responsable propio.
 */
export interface TicketIntakeDTO { assigneeIds: string[]; status: 'open' | 'in_progress'; fields?: Record<string, IssueFieldValue> }
export const TicketIntakeInput = z.object({
  intake: z.object({
    assigneeIds: z.array(z.uuid()).min(1).max(5),
    status: z.enum(['open', 'in_progress']).default('open'),
    fields: IssueFieldsInput.optional(),
  }).nullable(),
});

const ExternalMeta = z.record(z.string().max(60), z.string().max(500)).refine((m) => Object.keys(m).length <= 20, 'Máximo 20 campos');

/** API de asuntos para integraciones (token del grupo). */
export const IntegrationCreateIssueInput = z.object({
  title: z.string().trim().min(2).max(200),
  /** Tema activo del mismo grupo; al omitirlo, la tarea queda sin tema. */
  topicId: z.uuid().nullable().optional(),
  /** Primer comentario (la descripción del ticket). */
  description: z.string().max(20_000).optional(),
  externalId: z.string().trim().min(1).max(120),
  externalMeta: ExternalMeta.optional(),
  status: z.enum(['open', 'in_progress', 'waiting', 'done', 'cancelled']).optional(),
  /** Avisar en el chat con un mensaje del bot (por defecto sí). */
  announce: z.boolean().default(true),
  /** Comentarios anteriores (migración): se guardan en orden con su autor y fecha como texto. */
  history: z.array(z.object({ author: z.string().max(120), body: z.string().max(20_000), at: z.string().max(40).optional() })).max(200).optional(),
  /** Campos dinámicos de la tarea (columnas). */
  fields: IssueFieldsInput.optional(),
  /** Responsables por correo: solo los que participan en el grupo (los demás se ignoran y se devuelven en `ignoredAssignees`). */
  assigneeEmails: z.array(z.string().trim().toLowerCase().max(200)).max(20).optional(),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
});
/**
 * Webhook de tareas: `POST /api/hooks/{id}/{token}/tasks` (o `/api/hooks/{id}/tasks` con Bearer). Igual que crear un
 * asunto por la API, pero `externalId` es opcional (sin él, cada llamada crea una tarea; con `Idempotency-Key` no se duplica).
 * Acepta `description`, `body` o `text` como descripción, y cualquier otra llave de primer nivel que no sea del contrato
 * se ignora: los datos extra van en `fields`.
 */
export const WebhookTaskInput = IntegrationCreateIssueInput.extend({
  externalId: z.string().trim().min(1).max(120).optional(),
  body: z.string().max(20_000).optional(),
  text: z.string().max(20_000).optional(),
});
export const IntegrationUpdateIssueInput = z.object({
  status: z.enum(['open', 'in_progress', 'waiting', 'done', 'cancelled']).optional(),
  title: z.string().trim().min(2).max(200).optional(),
  /** Omitir conserva el tema; null lo quita. Solo acepta un tema activo del mismo grupo. */
  topicId: z.uuid().nullable().optional(),
  externalMeta: ExternalMeta.optional(),
  /** Se mezclan con los que ya tiene; `null` borra un campo. */
  fields: IssueFieldsInput.optional(),
  /** Revisión humana: «pending» deja el ticket listo para que una persona lo apruebe. */
  review: z.enum(ISSUE_REVIEWS).nullable().optional(),
});
export const IntegrationCommentInput = z.object({
  body: z.string().trim().min(1).max(20_000),
  /** Quién lo escribió en el sistema externo (p. ej. «Ana Pérez (cliente)»). */
  author: z.string().trim().max(120).optional(),
});

/** Lo que recibe el webhook de salida (firmado: X-Chaggu-Signature: t=<unix>,v1=<hex hmac-sha256 de "t.body">). */
export interface IntegrationEventDTO {
  id: string;
  type: 'issue.status_changed' | 'issue.commented' | 'issue.updated' | 'issue.review_changed';
  createdAt: string;
  integrationId: string;
  issue: { id: string; externalId: string | null; title: string; status: IssueStatus; url: string };
  actor: { id: string; name: string };
  /** issue.status_changed */
  from?: IssueStatus;
  to?: IssueStatus;
  /** issue.commented */
  comment?: { body: string };
  /** issue.review_changed: «approved» = la persona aprobó y ya se puede entregar al cliente. */
  review?: { from: IssueReview | null; to: IssueReview | null; note?: string };
}

export const AddMembersInput = z.object({
  userIds: z.array(z.uuid()).min(1).max(200),
  /** 'now' = ven solo lo nuevo (por defecto); 'all' = concesión explícita del historial. */
  history: z.enum(['now', 'all']).default('now'),
});

export const CreateDirectInput = z.object({ userId: z.uuid() });
/** Nuevo chat: con una persona abre (o reutiliza) el directo; con varias crea un chat grupal. */
export const CreateChatInput = z.object({ userIds: z.array(z.uuid()).min(1).max(50), name: z.string().trim().min(2).max(120).optional() });

export const CreateInvitationInput = z.object({
  email: email.optional(),
  role: z.enum(['member', 'guest', 'admin']).default('member'),
  conversationIds: z.array(z.uuid()).max(50).default([]),
  expiresInDays: z.number().int().min(1).max(60).default(7),
  /** Para terceros (guest): fecha de salida del espacio. */
  accessUntil: z.iso.datetime().optional(),
  history: z.enum(['now', 'all']).default('now'),
  /** Idioma del correo de invitación (si hay `email`). */
  lang: z.enum(['es', 'en']).default('es'),
  /** Sin correo: el enlace (y su código corto) sirve a varias personas hasta vencer. */
  multiUse: z.boolean().optional(),
});
/** Respuesta de crear una invitación: `url` para compartir y, si no lleva correo, `code` (K7QM-4XPA) para escribir en la app. */
export interface InvitationCreatedDTO {
  id: string; token: string; url: string; code: string | null; expiresAt: string; emailSent: boolean; emailStatus: string | null;
  /** Lo hizo alguien a su nombre: solo sirve con correo de empresa o a quien ya tenga cuenta. Avisar a quien lo crea. */
  workEmailOnly?: true;
}

export const JoinPolicyInput = z.object({ joinPolicy: z.enum(['invite', 'auto']) });

/**
 * Invitar a un colega a mi empresa. Con `conversationIds` (grupos donde participo, de un mismo espacio de mi
 * empresa: el de «Tu organización» o una relación) la persona, al aceptar, entra a la empresa y además a esos
 * grupos con el historial `history`. Así cualquier miembro (no solo owner/admin) puede invitar colegas desde un
 * grupo. `workspaceId` es opcional (se deduce de los grupos; si viene, debe coincidir). `multiUse` = enlace y
 * código para varias personas, sin correo. Clientes viejos: sin estos campos, igual que antes.
 */
export const CreateOrgInvitationInput = z.object({
  email: email.optional(),
  role: z.enum(['member', 'admin']).default('member'),
  expiresInDays: z.number().int().min(1).max(60).default(14),
  lang: z.enum(['es', 'en']).default('es'),
  workspaceId: z.uuid().optional(),
  conversationIds: z.array(z.uuid()).max(50).default([]),
  history: z.enum(['now', 'all']).default('now'),
  multiUse: z.boolean().optional(),
});
/** Respuesta de crear una invitación a la empresa. `url` y `code` son nuevos (28-sep-2026); `code` solo sin correo. */
export interface OrgInvitationCreatedDTO { id: string; token: string; url?: string; code?: string | null; expiresAt: string; emailSent: boolean; emailStatus: string | null }

export interface OrgInvitationPreviewDTO {
  orgName: string;
  invitedByName: string;
  email: string | null;
  expiresAt: string;
  valid: boolean;
  /** Grupos a los que entra además de la empresa. Clientes viejos: ausente. */
  groupNames?: string[];
  multiUse?: boolean;
  /** El dominio que la empresa comprobó. null = sin comprobar: su nombre es lo que escribieron. */
  orgDomain?: string | null;
}

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const CreateIssueInput = z.object({
  title: z.string().trim().min(2).max(200),
  ownerId: z.uuid().nullable().optional(),
  assigneeIds: z.array(z.uuid()).max(20).optional(),
  attachmentIds: z.array(z.uuid()).max(20).optional(),
  dueDate: isoDate.nullable().optional(),
  originMessageId: z.uuid().nullable().optional(),
  visibility: z.enum(['all', 'org', 'private']).optional(),
  /** Personas extra con acceso (solo 'org' y 'private'). Pueden no estar en la conversación. */
  viewerIds: z.array(z.uuid()).max(50).optional(),
  /** Tarea hija de este asunto: en su misma conversación o en un sidechat que salió de ella. */
  parentIssueId: z.uuid().nullable().optional(),
  /** Tema activo del chat. Si no llega y la tarea sale de un mensaje con tema, hereda ese tema. */
  topicId: z.uuid().nullable().optional(),
  /** Campos dinámicos (columnas propias). */
  fields: IssueFieldsInput.optional(),
  /** CH102: creada desde un grupo de WhatsApp: queda en el panel de tareas de ese grupo. */
  wa: z.object({ accountId: z.uuid(), jid: z.string().min(3).max(200) }).optional(),
});
/** POST /issues/:id/children: tarea derivada. Por defecto la ve solo mi empresa si en el chat hay más de una. */
/** POST /issues: asunto personal (sin conversación, solo para mí). */
export const CreatePersonalIssueInput = z.object({ title: z.string().trim().min(2).max(200), dueDate: isoDate.nullable().optional(), wa: z.object({ accountId: z.uuid(), jid: z.string().min(3).max(200) }).optional() });
export const CreateChildIssueInput = z.object({
  title: z.string().trim().min(2).max(200),
  /** Sidechat que salió del chat del asunto (si no, la tarea queda en el mismo chat). */
  conversationId: z.uuid().optional(),
  ownerId: z.uuid().nullable().optional(),
  assigneeIds: z.array(z.uuid()).max(20).optional(),
  attachmentIds: z.array(z.uuid()).max(20).optional(),
  dueDate: isoDate.nullable().optional(),
  visibility: z.enum(['all', 'org', 'private']).optional(),
  viewerIds: z.array(z.uuid()).max(50).optional(),
});
export const UpdateIssueInput = z.object({
  /** Mover la tarea a otro chat donde puedo escribir. */
  conversationId: z.uuid().optional(),
  visibility: z.enum(['all', 'org', 'private']).optional(),
  viewerIds: z.array(z.uuid()).max(50).optional(),
  title: z.string().trim().min(2).max(200).optional(),
  status: z.enum(['open', 'in_progress', 'waiting', 'done', 'cancelled']).optional(),
  ownerId: z.uuid().nullable().optional(),
  assigneeIds: z.array(z.uuid()).max(20).optional(),
  attachmentIds: z.array(z.uuid()).max(20).optional(),
  dueDate: isoDate.nullable().optional(),
  waitingOnOrgId: z.uuid().nullable().optional(),
  topicId: z.uuid().nullable().optional(),
  /** Se mezclan con los que ya tiene; `null` borra un campo. */
  fields: IssueFieldsInput.optional(),
  /** Revisión humana; null la quita. */
  review: z.enum(ISSUE_REVIEWS).nullable().optional(),
  /** Comentario que acompaña la revisión (p. ej. qué corregir); queda como comentario de la tarea. */
  reviewNote: z.string().trim().min(1).max(4000).optional(),
  /** Capturas o archivos de la nota de revisión («mira, esto quedó mal»), subidos antes a la tarea. Requieren reviewNote. */
  reviewAttachmentIds: z.array(z.uuid()).max(10).optional(),
});
export const TaskInboxSeenInput = z.object({ issueIds: z.array(z.uuid()).max(500).optional() });
/** Comentario de una tarea: hasta 20.000 caracteres y capturas/archivos subidos a la tarea (POST /issues/:id/attachments). */
export const IssueCommentInput = z.object({
  body: z.string().trim().max(20_000).default(''),
  attachmentIds: z.array(z.uuid()).max(10).optional(),
  /** Tickets de una integración: true = este comentario también le llega al cliente. Por defecto es interno (8-oct). */
  toClient: z.boolean().optional(),
}).refine((v) => v.body.length > 0 || (v.attachmentIds?.length ?? 0) > 0, { message: 'Escribe algo o adjunta un archivo' });

export const DeriveInput = z.object({
  messageId: z.uuid(),
  kind: z.enum(['same', 'internal', 'directive']),
  name: z.string().trim().min(2).max(120).optional(),
  reason: z.string().trim().max(300).optional(),
});
/**
 * Conversación lateral desde un mensaje: pregunta en privado a colegas de tu empresa o a
 * participantes del origen. No publica nada en el origen. Más adelante userIds podrá incluir agentes.
 */
export const SideConversationInput = z.object({
  /** Desde un mensaje visible, o desde un asunto (issueId): sus tareas nacen ahí como hijas del asunto. */
  messageId: z.uuid().optional(),
  issueId: z.uuid().optional(),
  userIds: z.array(z.uuid()).min(1).max(20),
  question: z.string().trim().min(1).max(4000).optional(),
}).refine((v) => !!v.messageId !== !!v.issueId, { message: 'message_or_issue', path: ['messageId'] });
export const ReturnResultInput = z.object({ summary: z.string().trim().min(2).max(4000) });

export const AcceptInvitationInput = z.object({ orgId: z.uuid().optional() });

/** Invitación con correo que aún no se acepta (lista de pendientes para reenviar o revocar). */
export interface PendingInvitationDTO {
  id: string;
  email: string;
  role: string;
  invitedById: string;
  invitedByName: string;
  createdAt: string;
  expiresAt: string;
  expired: boolean;
  /** Resultado del último envío: null si nunca se intentó. */
  emailStatus: 'sent' | 'failed' | 'skipped' | null;
  emailSentAt: string | null;
  sendCount: number;
  /** Quien invitó o quien administra puede reenviar y revocar. */
  canManage: boolean;
  /** Grupos a los que entra al aceptar (para filtrar las pendientes de un grupo). Servidores viejos: ausente. */
  conversationIds?: string[];
}

export interface InvitationPreviewDTO {
  workspaceName: string;
  invitedByName: string;
  invitedByOrg: string;
  role: WorkspaceRole;
  email: string | null;
  expiresAt: string;
  valid: boolean;
  /** Grupos a los que entra la persona. Clientes viejos: ausente. */
  groupNames?: string[];
  /** Enlace o código para varias personas. */
  multiUse?: boolean;
  /** Invitación a un grupo interno de una empresa (se entra como invitado de fuera). */
  orgHome?: boolean;
  /**
   * 'org' = invitación a unirse a una empresa como colega (y a sus grupos), resuelta por el mismo
   * `/invitations/:token` (token o código). Ausente o 'workspace' = invitación a un espacio.
   * Si es 'org' y no hay sesión, el registro va por `/signup?org={token}`.
   */
  kind?: 'workspace' | 'org';
  /** Con kind 'org': la empresa a la que entra. */
  orgName?: string;
  /** Es una comunidad (CH125): su cara y de qué se trata. Clientes viejos: solo ven el nombre. */
  community?: Omit<CommunityCardDTO, 'name' | 'groupCount'>;
  /** El dominio que comprobó la empresa de quien invita. null = sin comprobar (su nombre es lo que escribieron); ausente si invita a su nombre. */
  invitedByDomain?: string | null;
  /** Lo hizo alguien a su nombre: sin cuenta, solo sirve con correo de empresa. No prometer Gmail. */
  workEmailOnly?: true;
}

// ---------- Mensajes ----------
export const ForwardedInput = z.object({
  source: z.enum(['whatsapp', 'slack', 'email', 'teams', 'tiecoms', 'other']),
  author: z.string().trim().max(120).nullable().optional(),
  sentAt: z.string().max(40).nullable().optional(),
  fromConversationId: z.uuid().nullable().optional(),
  /** Mensaje original dentro de fromConversationId (exige fromConversationId). */
  messageId: z.uuid().nullable().optional(),
});
/**
 * Mención con @: tramo del body (offsets en unidades UTF-16, como String.length de JS/Kotlin y NSString.length)
 * que empieza con «@». userId 'all' = @todos / @all.
 */
export const MentionInput = z.object({
  userId: z.union([z.uuid(), z.literal('all')]),
  start: z.number().int().min(0).max(8000),
  length: z.number().int().min(2).max(200),
});
/** Cuántas personas se pueden nombrar en un mensaje. */
export const MENTIONS_MAX = 50;
export interface MentionDTO { userId: string | 'all'; start: number; length: number }

/**
 * Etiqueta #Nombre a una conversación (tanda 1.7): tramo del body (offsets UTF-16, como las menciones) que
 * empieza con «#». El servidor descarta sin error las que el autor no puede leer. Máximo 20.
 */
export const RefInput = z.object({
  conversationId: z.uuid(),
  start: z.number().int().min(0).max(8000),
  length: z.number().int().min(2).max(200),
});
export interface MessageRefDTO { conversationId: string; name: string; start: number; length: number }
export const MAX_REFS_PER_MESSAGE = 20;

export type ViewOnceState = 'unopened' | 'opened' | 'sent';
/** POST /messages/:id/open (una vez por persona; 410 already_opened la segunda). URLs firmadas de 60 s. */
export interface ViewOnceOpenDTO { body: string; displayBody?: string | null; attachments: AttachmentDTO[] }

export const SendMessageInput = z.object({
  clientMessageId: z.string().min(8).max(64),
  /** Puede ir vacío ('') si el mensaje lleva adjuntos. */
  body: z.string().trim().max(8000),
  replyTo: z.uuid().nullable().optional(),
  forwarded: ForwardedInput.nullable().optional(),
  /** Adjuntos subidos por mí a esta conversación y aún sin usar (POST /conversations/:id/attachments). */
  attachmentIds: z.array(z.uuid()).max(10).optional(),
  /** Reenvío: adjuntos de mensajes que puedo leer; el servidor crea copias que apuntan al mismo archivo. */
  forwardAttachmentIds: z.array(z.uuid()).max(10).optional(),
  /** Menciones sobre el body. Las inválidas se descartan (droppedMentions en la respuesta), no dan error. */
  mentions: z.array(MentionInput).max(MENTIONS_MAX).optional(),
  /** Tema activo de esta conversación (docs/TEMAS.md). */
  topicId: z.uuid().nullable().optional(),
  /** #grupos etiquetados (tanda 1.7). */
  refs: z.array(RefInput).max(MAX_REFS_PER_MESSAGE).optional(),
  /** Una sola vista: texto, imágenes y notas de voz; no con archivos ni reenvíos (400). */
  viewOnce: z.boolean().optional(),
  /** CH125 Encuesta: el texto del mensaje lo arma el servidor. */
  poll: PollInput.optional(),
  /** CH125 Pedir confirmar recibido o una respuesta obligatoria. */
  ask: AskInput.optional(),
  /**
   * CH125 Esta app muestra en el chat lo que me piden: solo a ella se le exige contestar antes de seguir. A una anterior no se
   * le puede exigir (no explicaría por qué no sale el mensaje), y tampoco se toma lo que escriba como respuesta.
   */
  showsAsks: z.boolean().optional(),
}).refine((v) => v.body.length > 0 || !!v.attachmentIds?.length || !!v.forwardAttachmentIds?.length || !!v.poll, { message: 'body_or_attachments', path: ['body'] })
  .refine((v) => (v.attachmentIds?.length ?? 0) + (v.forwardAttachmentIds?.length ?? 0) <= 10, { message: 'max_10_attachments', path: ['attachmentIds'] });
export const EditMessageInput = z.object({ body: z.string().trim().min(1).max(8000), mentions: z.array(MentionInput).max(MENTIONS_MAX).optional(), refs: z.array(RefInput).max(MAX_REFS_PER_MESSAGE).optional() });

// ---------- Buscar dentro del chat (tanda 1.7) ----------
/** GET /conversations/:id/search?q=&before=&limit= — before = seq del último resultado que ya tienes. */
export const ChatSearchQuery = z.object({
  q: z.string().trim().min(2).max(120),
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});
export interface ChatSearchResultDTO {
  message: MessageDTO;
  /** Fragmento de texto alrededor de la coincidencia (cuerpo, nombre del adjunto o transcripción). */
  snippet: string;
  /** Coincidencias dentro de snippet: [inicio, largo] en unidades UTF-16. */
  matches: [number, number][];
  /** Dónde coincidió. */
  field?: 'body' | 'attachment' | 'transcript' | 'mail';
}
/** GET /search/messages: buscar en todos mis chats (más recientes primero). before = createdAt ISO del último recibido. */
export const GlobalSearchQuery = z.object({
  q: z.string().trim().min(2).max(120),
  before: z.iso.datetime({ offset: true }).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export interface GlobalSearchPageDTO { results: ChatSearchResultDTO[]; hasMore: boolean }
export interface ChatSearchPageDTO { results: ChatSearchResultDTO[]; hasMore: boolean }

// ---------- Mensajes de sistema nuevos (tanda 1.7): body = JSON.stringify({ k, ... }) ----------
export const SYSTEM_KEYS_17 = ['event.today', 'issue.done', 'issue.overdue', 'issue.comments', 'event.comments'] as const;
export type SystemBody17 =
  | { k: 'event.today'; eventId: string; title: string; startsAt: string; timezone: string }
  | { k: 'issue.done'; issueId: string; title: string; byId: string; byName: string }
  /** dueDate = AAAA-MM-DD. */
  | { k: 'issue.overdue'; issueId: string; title: string; ownerId: string | null; ownerName: string | null; dueDate: string }
  /** Se actualiza con message.updated (count + 1) mientras esté entre los últimos 15 mensajes del chat. */
  | { k: 'issue.comments'; issueId: string; title: string; count: number; lastById: string; lastByName: string; lastExcerpt: string }
  | { k: 'event.comments'; eventId: string; title: string; count: number; lastById: string; lastByName: string; lastExcerpt: string };
// ---------- Sonidos (docs/SONIDOS.md) ----------
/** Sonidos de mensaje: se generan en cada cliente (web con WebAudio; móvil con archivos del mismo nombre). */
export const MESSAGE_SOUNDS = ['pop', 'gota', 'campana', 'marimba', 'burbuja', 'cristal', 'acorde', 'silbido', 'tambor', 'brisa', 'energy', 'spark', 'portal', 'victory'] as const;
export type MessageSound = (typeof MESSAGE_SOUNDS)[number];
/** 'none' = sin sonido. */
export const SoundChoice = z.enum([...MESSAGE_SOUNDS, 'none']);
export type SoundChoice = z.infer<typeof SoundChoice>;
export const RINGTONES = ['clasico', 'suave', 'marimba'] as const;
export type Ringtone = (typeof RINGTONES)[number];
/** PUT /me/sounds: el sonido predeterminado de los chats y el tono de llamada (null = el de fábrica). */
export const SoundsInput = z.object({ messageSound: SoundChoice.nullable().optional(), ringtone: z.enum(RINGTONES).nullable().optional() });
/** sound: el de este chat (null = el predeterminado de la persona). */
export const ConversationPrefsInput = z.object({ pinned: z.boolean().optional(), mutedUntil: z.iso.datetime().nullable().optional(), linkPreviews: z.enum(['large', 'compact', 'none']).optional(), sound: SoundChoice.nullable().optional(),
  /** CH125 Pedir siempre confirmar recibido o respuesta en lo que yo escriba aquí (null = no). */
  alwaysAsk: AskKind.nullable().optional() });
export const WorkspacePrefsInput = z.object({ pinned: z.boolean() });
/** Constante para «Hasta que lo reactive» (chat silenciado o «No molestar»). */
export const MUTE_FOREVER = '9999-12-31T00:00:00Z';
/** PUT /me/dnd: «No molestar» hasta `until` (ISO; MUTE_FOREVER = hasta que lo reactive); null lo apaga. */
export const DndInput = z.object({ until: z.iso.datetime({ offset: true }).nullable() });
export interface DndDTO { dndUntil: string | null }
const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
/** PUT /me/sleep: cualquier campo; `tz` explícito fija la zona (tzAuto=false) salvo que venga `tzAuto: true`. */
export const SleepInput = z.object({ on: z.boolean().optional(), start: HHMM.optional(), end: HHMM.optional(), tz: z.string().min(1).max(64).optional(), tzAuto: z.boolean().optional() });
export const MarkUnreadInput = z.object({ seq: z.number().int().min(1) });
export const CreateScheduledInput = z.object({
  body: z.string().trim().min(1).max(8000),
  mentions: z.array(MentionInput).max(MENTIONS_MAX).optional(),
  replyTo: z.uuid().nullable().optional(),
  sendAt: z.iso.datetime({ offset: true }),
  ask: AskInput.nullable().optional(),
});
export const UpdateScheduledInput = z.object({
  body: z.string().trim().min(1).max(8000).optional(),
  mentions: z.array(MentionInput).max(MENTIONS_MAX).optional(),
  sendAt: z.iso.datetime({ offset: true }).optional(),
});
export const CreateReminderInput = z.object({
  conversationId: z.uuid(), messageId: z.uuid().nullable().optional(), note: z.string().trim().max(300).nullable().optional(), remindAt: z.iso.datetime(),
});
export const CreateEventInput = z.object({
  title: z.string().trim().min(2).max(200),
  description: z.string().trim().max(4000).nullable().optional(),
  location: z.string().trim().max(500).nullable().optional(),
  startsAt: z.iso.datetime(), endsAt: z.iso.datetime(),
  timezone: z.string().min(1).max(64),
  inviteeIds: z.array(z.uuid()).max(200).optional(),
  originMessageId: z.uuid().nullable().optional(),
});
export const UpdateEventInput = CreateEventInput.partial();
export const RsvpInput = z.object({ rsvp: z.enum(['yes', 'no', 'maybe']) });
export type SendMessageInput = z.infer<typeof SendMessageInput>;

export const MarkReadInput = z.object({ seq: z.number().int().min(0) });
/** POST /conversations/:id/read-tree: el grupo y sus derivadas, cada una hasta el seq que el cliente vio. */
export const MarkTreeReadInput = z.object({ items: z.array(z.object({ conversationId: z.uuid(), seq: z.number().int().min(0) })).min(1).max(200) });

export const PageQuery = z.object({
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const EventsQuery = z.object({
  after: z.coerce.number().int().min(0),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});

// ---------- Notificaciones push ----------
/** Token del dispositivo de ESTA sesión (reemplaza el anterior). sandbox = compilación Debug de Xcode. */
export const PushTokenInput = z.object({
  /** apns_voip (CH029): token de PushKit del iPhone, solo para el push de llamada entrante (timbra con CallKit). */
  provider: z.enum(['apns', 'fcm', 'apns_voip']),
  token: z.string().trim().min(8).max(4096),
  environment: z.enum(['sandbox', 'production']).default('production'),
  /** Idioma de los textos que arma el servidor (recordatorios, reuniones). Por defecto, Accept-Language. */
  lang: z.enum(['es', 'en']).optional(),
  /** CH125: esta app cuenta chats por leer en el globo del ícono. Sin esto se le mandan mensajes, como antes. */
  badge: z.enum(['chats']).optional(),
});

/**
 * Datos que acompañan cada push (APNs: junto a `aps`; FCM: mensaje de datos, todos los valores como texto).
 * type: message | reminder | event. Clientes: ignorar campos y tipos desconocidos.
 */
export interface PushData {
  /** side = mensaje de un sidechat (categoría TC_SIDE; trae sideOf). reaction = reaccionaron a mi mensaje (abre el mensaje). */
  /** call = llamada entrante (categoría TC_CALL; trae callId y kind). */
  /** wa.drafts = hay WhatsApp por aprobar que dejó una integración (abrir WhatsApp › Por enviar; conversationId vacío). */
  /** CH125 group_join = alguien pide entrar a un grupo privado de una comunidad, o ya me aceptaron (abre el grupo). */
  /** CH125 store = confirmaron mi pago o me falta la cuota de una comunidad (abre su tienda en itemId; conversationId es el de avisos). */
  /**
   * Android hasta la 1.7.32 descarta los tipos que no conoce. Por FCM esos dos llegan como 'reminder' (un aviso sencillo que abre
   * el chat, sin botón de responder), con lo que son en `what`.
   */
  type: 'message' | 'reminder' | 'event' | 'side' | 'mention' | 'reaction' | 'issue' | 'call' | 'wa.drafts' | 'group_join' | 'store';
  what?: 'group_join' | 'store';
  conversationId: string;
  communityId?: string;
  itemId?: string;
  count?: number;
  callId?: string;
  kind?: 'audio' | 'video';
  /** type 'issue': me asignaron esta tarea. Abrir el asunto; si inChat es false, sin abrir el chat (no lo puedo leer). */
  issueId?: string;
  inChat?: boolean;
  messageId?: string;
  authorId?: string;
  authorName?: string;
  /** Ruta relativa (/api/v1/avatars/…) como en los DTO, o vacío. */
  authorAvatarUrl?: string;
  reminderId?: string;
  eventId?: string;
  /** Solo en el aviso «empieza pronto» de una reunión (type 'event'): minutos que faltan. */
  minutes?: number;
  /**
   * Solo en sidechats: de qué conversación y mensaje cuelga y su extracto (≤ 60). En FCM llega como JSON en `sideOf`
   * y aplanado en sideOfConversationId, sideOfMessageId y sideOfExcerpt.
   */
  sideOf?: { conversationId: string | null; messageId: string | null; excerpt: string | null };
}

// ---------- Archivos (árbol de carpetas) ----------
export * from './drive.ts';

// ---------- Conectar WhatsApp ----------
export const WaKind = z.enum(['personal', 'business']);
export type WaKind = z.infer<typeof WaKind>;
export const WaCategory = z.enum(['trabajo', 'clientes', 'familia', 'amigos', 'comunidad', 'otros']);
export type WaCategory = z.infer<typeof WaCategory>;
export type WaStatus = 'pending' | 'qr' | 'connected' | 'reconnecting' | 'expired' | 'logged_out' | 'error';

/** Número con indicativo para vincular con código de 8 letras en vez de QR (útil desde el mismo teléfono). */
const PairPhone = z.string().trim().max(24).regex(/^[+\d\s()-]*$/, 'Solo números').nullable().optional();
export const CreateWaAccountInput = z.object({ label: z.string().trim().min(1).max(60), kind: WaKind, pairPhone: PairPhone });
export const UpdateWaAccountInput = z.object({ label: z.string().trim().min(1).max(60).optional(), kind: WaKind.optional(), /** Permitir responder desde chaggu con esta cuenta (apagado por defecto: solo lectura). */ sendEnabled: z.boolean().optional(),
  /** Compartir este número con integraciones (Claude, ChatGPT, Semillero…). Personal: apagado por defecto (docs/MCP.md). */ integrationsEnabled: z.boolean().optional() });
/** Responder un chat de WhatsApp desde chaggu: solo si la cuenta lo tiene activado. */
export const WaSendInput = z.object({ text: z.string().trim().min(1).max(4000) });
export const RelinkWaAccountInput = z.object({ pairPhone: PairPhone });
export const WaChatsQuery = z.object({
  cursor: z.string().max(4096).optional(),
  accountId: z.uuid().optional(),
  category: WaCategory.optional(),
  groups: z.enum(['1', '0']).optional(),
  q: z.string().max(100).optional(),
  hidden: z.enum(['1', '0']).optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(500),
});
export const UpdateWaChatInput = z.object({
  /** null = volver a la categoría sugerida. */
  category: WaCategory.nullable().optional(),
  pinned: z.boolean().optional(),
  hidden: z.boolean().optional(),
  /** Conversación de chaggu a la que llegan los mensajes nuevos de este chat (null = desvincular). */
  linkedConversationId: z.uuid().nullable().optional(),
  /**
   * WhatsApp en la bandeja (docs/WA-BANDEJA-GG-CHAT.md). 'auto' = grupo → 'groups', 1 a 1 → 'dms'.
   * null = sacarlo de la bandeja (también lo desfija de ahí).
   */
  inboxPlace: z.enum(['groups', 'dms', 'auto']).nullable().optional(),
  /** true = fijarlo arriba en la bandeja (si no estaba, lo mueve con 'auto'); false = quitar de fijados. */
  inboxPinned: z.boolean().optional(),
  /** Compartir este chat con integraciones aunque su número no esté compartido (docs/MCP.md). */
  integrationsShared: z.boolean().optional(),
  /** «📚 Enlaces a Ver después»: los enlaces que llegan a este chat entran a mi lista de lectura (docs/LECTURA.md). */
  readingList: z.boolean().optional(),
});
export const WaMessagesQuery = z.object({ before: z.iso.datetime().optional(), limit: z.coerce.number().int().min(1).max(200).default(60) });

export interface WaAccountDTO {
  id: string;
  /** Lo ven las integraciones (MCP). Ausente = servidor anterior. */
  integrationsEnabled?: boolean;
  /** False mientras el puente comprueba los chats bloqueados de WhatsApp. */
  privacyReady?: boolean;
  /** La sesión ya sincronizó su estado, pero aún falta verificar la privacidad de los chats. */
  privacyVerificationPending?: boolean;
  /** ¿Se puede responder desde chaggu con esta cuenta? Por defecto no. */
  sendEnabled: boolean;
  label: string;
  kind: WaKind;
  status: WaStatus;
  phone: string | null;
  pushName: string | null;
  platform: string | null;
  /** data:image/png del QR mientras status = 'qr'. */
  qr: string | null;
  pairingCode: string | null;
  lastError: string | null;
  connectedAt: string | null;
  lastSyncAt: string | null;
  chats: number;
  groups: number;
  createdAt: string;
}
export interface WaChatDTO {
  accountId: string;
  accountLabel: string;
  accountKind: WaKind;
  jid: string;
  name: string;
  isGroup: boolean;
  participants: number | null;
  description: string | null;
  lastMessageAt: string | null;
  lastPreview: string | null;
  unread: number;
  category: WaCategory;
  categoryManual: boolean;
  pinned: boolean;
  hidden: boolean;
  archivedInWhatsApp: boolean;
  linkedConversationId: string | null;
  /** En qué lista de la bandeja de chaggu vive (null = solo en la pantalla WhatsApp). */
  inboxPlace?: 'groups' | 'dms' | null;
  /** Fijado arriba en la bandeja (hace de pinnedAt). No es `pinned`, que es el fijado dentro de WhatsApp. */
  inboxPinnedAt?: string | null;
  /** Estado de la cuenta: si no es 'connected', la fila sale atenuada con «WhatsApp desconectado». */
  accountStatus?: WaStatus;
  /** Compartido con integraciones aunque su número no lo esté. Ausente = servidor anterior. */
  integrationsShared?: boolean;
  /** Sus enlaces entran a mi lista de lectura. Ausente = servidor anterior. */
  readingList?: boolean;
}
export interface WaMediaDTO { status: 'pending' | 'ready' | 'failed' | 'unavailable' | 'restricted'; attachment?: AttachmentDTO | null; error?: string | null }
export interface WaMessageDTO { media?: WaMediaDTO; id: string; fromMe: boolean; author: string | null; /** En un grupo, el número de quien escribió, si se sabe: para mostrarlo como la misma persona de chaggu. */ authorPhone?: string; kind: string; body: string; sentAt: string; reactions?: { emoji: string; name: string }[]; /** Teams: quién escribió, si sé quién es en chaggu. */ personId?: string; /** Teams: sus archivos viven en SharePoint y allá se abren. */ files?: { name: string; url: string | null }[] }

// ---------- Eventos en tiempo real ----------
/** Evento durable de una conversación, ordenado por eventSeq. */
export type ConversationEvent =
  | { type: 'message.created'; conversationId: string; eventSeq: number; message: MessageDTO }
  | { type: 'message.updated'; conversationId: string; eventSeq: number; message: MessageDTO }
  | { type: 'members.changed'; conversationId: string; eventSeq: number; memberIds: string[]; adminIds?: string[]; memberTags?: Record<string, string> }
  | { type: 'issue.updated'; conversationId: string; eventSeq: number; issue: IssueDTO }
  | { type: 'pins.changed'; conversationId: string; eventSeq: number; messageIds: string[] }
  /** Lista completa de temas (activos y archivados) tras crear, editar, archivar o quitar uno. */
  | { type: 'topics.changed'; conversationId: string; eventSeq: number; topics: TopicDTO[] }
  | { type: 'calendar.updated'; conversationId: string; eventSeq: number; event: CalendarEventDTO }
  | { type: 'mail.updated'; conversationId: string; eventSeq: number; email: SharedMailDTO }
  /** Empezó, cambió quién está dentro o terminó una llamada de la conversación. */
  | { type: 'call.updated'; conversationId: string; eventSeq: number; call: CallDTO }
  /** Evento fuera de tu historial visible: solo avanza el cursor. */
  | { type: 'redacted'; conversationId: string; eventSeq: number };

/** Aviso a una cuenta: algo cambió en su alcance; el cliente vuelve a pedir /bootstrap. */
export type AccountEvent =
  | { type: 'scope.changed'; reason: string }
  | { type: 'read.updated'; conversationId: string; seq: number; readRevision?: number; unreadMentions?: number }
  | { type: 'reminder.due'; reminder: ReminderDTO }
  /** Mis recordatorios cambiaron desde otro dispositivo (p. ej. una reacción 👀): volver a pedirlos. */
  | { type: 'reminders.changed' }
  /** Un mensaje programado mío cambió (creado, editado, enviado, cancelado o fallido), en cualquier dispositivo. */
  | { type: 'scheduled.updated'; scheduled: ScheduledMessageDTO }
  /** Una reunión a la que voy (sí, quizá o sin responder) empieza en `minutes` minutos (10 por defecto). */
  | { type: 'event.soon'; event: CalendarEventDTO; minutes: number }
  | { type: 'prefs.updated'; conversationId?: string; workspaceId?: string }
  /** Cambió mi «No molestar» (desde este u otro dispositivo). */
  | { type: 'me.dnd'; dndUntil: string | null }
  /** Me están llamando en una conversación (no llega a quien la empezó ni a quien tiene No molestar). */
  | { type: 'call.ringing'; call: CallDTO; conversationTitle: string | null; callerName: string }
  /**
   * La llamada a la que me agregaron cambió (no estoy en su chat), o (1.7.1) cambiaron mis dispositivos en ella:
   * entonces trae myDevices.
   */
  | { type: 'call.updated'; call: CallDTO }
  /** Perdidas sin ver (el número rojo de Llamadas): al colgar una que me perdí (callId) o al abrir Llamadas en otro dispositivo (0). */
  | { type: 'calls.missed'; callId: string | null; missedCalls: number }
  /** 1.7.1: contesté desde un dispositivo: los demás dejan de sonar y cierran el aviso (ignorar si deviceKey es el mío). */
  | { type: 'call.answered'; callId: string; conversationId: string; deviceKey: string; platform: string; label: string }
  /** 1.7.1: rechacé en un dispositivo (POST /calls/:id/decline): todos mis dispositivos dejan de sonar. */
  | { type: 'call.declined'; callId: string; conversationId: string }
  /** Un pedazo de audio de `userId` se está transcribiendo: los clientes muestran «Procesando…». Un invitado por enlace llega como "guest:{id}". */
  | { type: 'call.processing'; callId: string; userId: string; segId: string }
  /** Frases de ese pedazo ya guardadas (vacío si no tenía voz; failed si Groq falló). */
  | { type: 'call.transcript'; callId: string; userId: string; segId: string; segments: CallTranscriptSegmentDTO[]; failed?: boolean }
  /** Un asunto restringido (visibilidad 'org' o 'private') que puedo ver cambió: no viaja por la conversación. */
  | { type: 'issue.updated'; issue: IssueDTO }
  /** Mi asunto personal cambió (no tiene conversación). */
  | { type: 'issue.personal'; issue: IssueDTO }
  /** Perdí acceso a un asunto (cambió su visibilidad o me quitaron): sacarlo de la lista. */
  | { type: 'issue.hidden'; issueId: string; conversationId: string }
  /** Llegó algo a mi bandeja de tareas (me asignaron, me piden revisar o revisaron la mía); seen = se vieron (ids o todas). */
  | { type: 'issue.inbox'; item: TaskInboxItemDTO; issue: IssueDTO | null }
  | { type: 'issue.inbox_seen'; issueIds: string[] | null }
  /** Cambió mi modo sueño (desde este u otro dispositivo). */
  | { type: 'me.sleep'; sleep: SleepDTO }
  | { type: 'person.availability'; userId: string; availability: AvailabilityDTO }
  | { type: 'whatsapp.updated'; accountId: string }
  /** Cambiaron los WhatsApp por aprobar que dejaron las integraciones (docs/MCP.md). */
  | { type: 'wa.drafts' }
  /** Revoca de inmediato la vista local; reset invalida toda la cuenta durante su verificación. */
  | { type: 'wa.privacy'; accountId: string; jids?: string[]; reset?: boolean }
  /** Cambió un chat de WhatsApp de la bandeja (se movió, fijó o sacó, o le entró un mensaje): reemplazar la fila por accountId+jid. */
  | { type: 'wa.inbox'; chat: WaChatDTO }
  | { type: 'drive.updated'; workspaceId: string | null; conversationId?: string | null }
  | SocialAccountEvent;

export interface EventsPage {
  events: ConversationEvent[];
  /** true si el cursor es demasiado antiguo: el cliente debe pedir un snapshot nuevo. */
  resetRequired: boolean;
  lastEventSeq: number;
}

export const SOCKET_EVENTS = {
  conversationEvent: 'conv.event',
  accountEvent: 'account.event',
  send: 'message.send',
  typing: 'typing',
} as const;

export interface ApiErrorBody {
  error: { code: string; message: string; details?: unknown };
}

// ---------- Asistente (IA) ----------
/** Una vuelta de la conversación con el asistente. El historial vive en el cliente (últimos 20 turnos). */
export const AssistantTurnInput = z.object({
  aiConsent: z.boolean().optional(),
  messages: z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().trim().min(1).max(4000) })).min(1).max(20),
  timezone: z.string().min(1).max(64).default('America/Bogota'),
  lang: z.enum(['es', 'en']).default('es'),
});
/** Confirmar una acción pendiente (token firmado por el servidor) o deshacer una hecha. `text` = texto editado de un mensaje. */
export const AssistantRunInput = z.object({ token: z.string().min(10).max(8000), text: z.string().trim().min(1).max(8000).optional() });

export type AssistantActionKind = 'send_message' | 'create_group' | 'create_issue' | 'update_issue' | 'create_event' | 'cancel_event' | 'mark_read' | 'save_note' | 'remind';
export interface AssistantActionDTO {
  id: string;
  kind: AssistantActionKind;
  /** pending = espera tu confirmación; done = hecho (quizá con undoToken); failed = no se pudo; undone = deshecho. */
  status: 'pending' | 'done' | 'failed' | 'undone';
  /** A quién o dónde: «Laura Méndez», «Andes · Operación». */
  target: string;
  /** Texto del mensaje, título del asunto o de la reunión. */
  text: string;
  /** Línea secundaria: fecha, responsable, invitados… */
  detail?: string | null;
  /** Para confirmar (status pending). */
  token?: string;
  /** Para deshacer (status done). */
  undoToken?: string;
  /** Ruta de la app para abrirlo (/c/…, /asuntos, /agenda). */
  link?: string | null;
  error?: string | null;
}
// ---------- «gg de este chat» (docs/WA-BANDEJA-GG-CHAT.md) ----------
/** 'c:<conversationId>' o 'wa:<accountId>:<jid>'. */
export const GgSideSource = z.string().regex(/^(c:[0-9a-f-]{36}|wa:[0-9a-f-]{36}:[^\s]{3,200})$/i, 'Fuente inválida');
export const GgSideQuery = z.object({ source: GgSideSource });
export const GgSideSourceInput = z.object({ source: GgSideSource });
export const GgCalendarWindow = z.object({from:z.iso.datetime({offset:true}),to:z.iso.datetime({offset:true}),durationMin:z.number().int().min(15).max(240),timezone:z.string().min(1).max(64),startHour:z.number().int().min(0).max(23).optional(),endHour:z.number().int().min(1).max(24).optional()}).refine(v=>(v.endHour ?? 18)>(v.startHour ?? 9),'Invalid daily hours');
export interface GgCalendarSlotsDTO {status:'ready'|'needs_connect'|'reconnect'|'error'|'needs_clarification';provider:'google'|'microsoft'|null;checkedAt:string|null;timezone:string|null;slots:{startsAt:string;endsAt:string}[];calendar?:'primary'|null;scope?:'owned-primary-and-chaggu'|null;startHour?:number;endHour?:number}
export const GgSideAskInput = z.object({ source: GgSideSource, text: z.string().trim().min(1).max(2000), quotedMessageIds: z.array(z.string().min(1).max(200)).max(20).optional(), calendar:GgCalendarWindow.optional() });
export const GgSideTone = z.enum(['me', 'shorter', 'formal', 'more']);
export const GgSideReplyInput = z.object({ source: GgSideSource, tone: GgSideTone.optional(), quotedMessageIds: z.array(z.string().min(1).max(200)).max(20).optional() });
export const GgSideSuggestInput = z.object({ source: GgSideSource, messageIds: z.array(z.string().min(1).max(200)).min(1).max(30),calendar:GgCalendarWindow.optional() });
export const GgSidePendingQuery = z.object({ sources: z.string().min(1).max(8000) });
export interface GgSideDraft {
  style: 'short' | 'warm' | 'action';
  text: string;
  action?: { kind: 'task' | 'reminder'; title: string; assigneeName?: string | null; due?: string | null } | null;
}
export interface GgSideSuggestion {
  id: string;
  kind: 'reply' | 'task' | 'reminder' | 'message_person' | 'summary';
  title: string;
  detail?: string | null;
  draft?: string | null;
  /** p. ej. { assigneeName, due, personName }. */
  params?: Record<string, string | null> | null;
  forMessageIds: string[];
}
export interface GgSideMessageDTO {
  id: string;
  role: 'user' | 'gg';
  body: string;
  quoted?: { id: string; author: string; text: string }[] | null;
  extra?: { calendar?:GgCalendarSlotsDTO; followUps?: string[]; drafts?: GgSideDraft[]; suggestions?: GgSideSuggestion[]; pending?: { text: string; messageId?: string }[] } | null;
  createdAt: string;
}
export interface GgSideThreadDTO { session: number; messages: GgSideMessageDTO[]; pending: number }

export interface AssistantTurnDTO { reply: string; actions: AssistantActionDTO[]; /** 2-3 respuestas rápidas que el usuario probablemente dirá después (chips). */ suggestions?: string[] }


// ---------- Citas por enlace, tipo Calendly (docs/CITAS.md) ----------
export const BookingMode = z.enum(['collective', 'round_robin']);
export type BookingMode = z.infer<typeof BookingMode>;
/** Horario de atención: día de la semana (0 = domingo … 6) → tramos «HH:MM». */
const HhMm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const BookingHours = z.record(z.string().regex(/^[0-6]$/), z.array(z.tuple([HhMm, HhMm])).max(6));
export type BookingHours = z.infer<typeof BookingHours>;
export const BookingSlug = z.string().regex(/^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/);

export interface BookingHostDTO { id: string; name: string; avatarUrl: string | null }
/** Lo que ve cualquier persona en la página pública. */
export interface BookingPagePublicDTO {
  slug: string; title: string; description: string; durationMin: number; timezone: string; orgName: string | null;
  hosts: BookingHostDTO[]; mode: BookingMode; minNoticeMin: number; horizonDays: number;
  /** false: nadie tiene un calendario conectado todavía; no hay horarios que ofrecer. */
  ready: boolean;
}
export interface BookingSlotsDTO { slots: string[]; timezone: string }
export const BookingCreateInput = z.object({
  startsAt: z.iso.datetime({ offset: true }),
  name: z.string().trim().min(1).max(120),
  email: z.string().trim().toLowerCase().email().max(254),
  note: z.string().trim().max(2000).optional(),
  /** Más personas invitadas por quien reserva (máx. 10): van al evento y reciben la confirmación. */
  guests: z.array(z.string().trim().toLowerCase().email().max(254)).max(10).default([]),
  timezone: z.string().min(1).max(64).default('UTC'),
  lang: z.enum(['es', 'en']).default('es'),
  /** Campo trampa: las personas no lo ven ni lo llenan. */
  website: z.string().max(200).optional(),
});
export const BookingRescheduleInput = z.object({ startsAt: z.iso.datetime({ offset: true }) });
export interface BookingDTO {
  status: 'confirmed' | 'cancelled'; startsAt: string; endsAt: string; guestName: string; guestEmail: string; note: string;
  guests: string[]; joinUrl: string | null; hosts: BookingHostDTO[]; page: BookingPagePublicDTO;
  /** Solo al crear: el enlace para cambiar o cancelar (no se puede recuperar después). */
  manageToken?: string;
}

/** Administración (autenticado). */
export interface BookingHostStatusDTO extends BookingHostDTO { email: string; calendar: 'google' | 'microsoft' | 'none' | 'reconnect' }
export interface BookingPageDTO extends BookingPagePublicDTO {
  id: string; ownerId: string; titleEn: string | null; descriptionEn: string | null; bufferMin: number; stepMin: number; hours: BookingHours; active: boolean;
  hostsStatus: BookingHostStatusDTO[]; url: string; upcoming: number;
}
export const BookingPageInput = z.object({
  slug: BookingSlug,
  title: z.string().trim().min(2).max(120), titleEn: z.string().trim().max(120).nullable().optional(),
  description: z.string().trim().max(1000).default(''), descriptionEn: z.string().trim().max(1000).nullable().optional(),
  mode: BookingMode,
  durationMin: z.number().int().min(10).max(240),
  bufferMin: z.number().int().min(0).max(120).default(0),
  stepMin: z.number().int().min(5).max(240).default(30),
  minNoticeMin: z.number().int().min(0).max(43200).default(240),
  horizonDays: z.number().int().min(1).max(180).default(30),
  timezone: z.string().min(1).max(64).default('America/Bogota'),
  hours: BookingHours,
  hostIds: z.array(z.uuid()).min(1).max(12),
  active: z.boolean().default(true),
});
// Editar: solo cambia lo que llega. Sin `.default()` (en zod 4 un campo con valor por defecto lo rellena aunque sea
// opcional, y cambiar el título reiniciaba zona, intervalo, aviso y «activa»; CH101).
export const BookingPagePatch = z.object({
  slug: BookingSlug,
  title: z.string().trim().min(2).max(120), titleEn: z.string().trim().max(120).nullable(),
  description: z.string().trim().max(1000), descriptionEn: z.string().trim().max(1000).nullable(),
  mode: BookingMode,
  durationMin: z.number().int().min(10).max(240),
  bufferMin: z.number().int().min(0).max(120),
  stepMin: z.number().int().min(5).max(240),
  minNoticeMin: z.number().int().min(0).max(43200),
  horizonDays: z.number().int().min(1).max(180),
  timezone: z.string().min(1).max(64),
  hours: BookingHours,
  hostIds: z.array(z.uuid()).min(1).max(12),
  active: z.boolean(),
}).partial();
export interface BookingHostBookingDTO { id: string; pageId: string; pageTitle: string; startsAt: string; endsAt: string; guestName: string; guestEmail: string; guests: string[]; note: string; joinUrl: string | null; status: 'confirmed' | 'cancelled'; hostIds: string[] }

// ---------- Private notes and personal chat organization ----------
export const NoteTagInput = z.object({ kind: z.enum(['label', 'conversation', 'issue']), label: z.string().trim().min(1).max(120), id: z.uuid().optional() }).refine((tag) => tag.kind === 'label' || !!tag.id, 'Falta la referencia');
export type NoteTagDTO = z.infer<typeof NoteTagInput>;
export const NoteInput = z.object({
  title: z.string().trim().min(1).max(200), body: z.string().max(50000).default(''),
  tags: z.array(NoteTagInput).max(50).default([]), fileIds: z.array(z.uuid()).max(50).default([]),
  links: z.array(z.url().refine((url) => /^https?:\/\//i.test(url), 'Usa un enlace http o https')).max(50).default([]),
});
export type NoteInput = z.infer<typeof NoteInput>;
export interface NoteDTO extends NoteInput { id: string; createdAt: string; updatedAt: string; files: DriveFileDTO[] }
export const ChatPersonalPreferenceInput = z.object({
  favorite: z.boolean().optional(), archived: z.boolean().optional(), sectionId: z.uuid().nullable().optional(),
  background: z.enum(['default', 'sand', 'mint', 'sky', 'rose', 'dusk']).optional(),
  font: z.enum(['system', 'serif', 'mono', 'rounded']).optional(), hideBar: z.boolean().optional(),
});
export type ChatPersonalPreferenceDTO = z.infer<typeof ChatPersonalPreferenceInput>;
export const IssuePersonalPreferencesInput = z.object({ view: z.enum(['list', 'cards', 'board']).optional(), grouping: z.enum(['group', 'assignee']).optional(), filter: z.enum(['mine', 'open', 'completed']).optional() });
export const PersonalPreferencesInput = z.object({
  issues: IssuePersonalPreferencesInput.optional(),
  appearance: z.object({ mode: z.enum(['system', 'light', 'dark']), accent: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable() }).optional(),
  sections: z.array(z.object({ id: z.uuid(), name: z.string().trim().min(1).max(80) })).max(100).default([]),
  conversations: z.record(z.uuid(), ChatPersonalPreferenceInput).default({}),
}).refine((value) => Object.keys(value.conversations).length <= 5000, 'Demasiados chats').refine((value) => new Set(value.sections.map((s) => s.id)).size === value.sections.length, 'Secciones duplicadas').refine((value) => Object.values(value.conversations).every((p) => !p.sectionId || value.sections.some((s) => s.id === p.sectionId)), 'La sección no existe');
export type PersonalPreferencesDTO = z.infer<typeof PersonalPreferencesInput>;
// GIFs y memes (docs/GIFS.md).
export * from './gifs.ts';
export * from './task-state.ts';
export * from './community.ts';
export * from './company-names.ts';
export * from './mail-domains.ts';
export * from './mail-chat.ts';
export * from './mail-quote.ts';
export * from './mail-tree.ts';
export * from './people.ts';
export * from './left.ts';
export * from './showcase.ts';
export * from './social.ts';

/** Atomic partial merge; a legacy full PUT does not erase additive preferences. */
export const PersonalPreferencesPatchInput = z.object({ appearance: z.object({ mode: z.enum(['system', 'light', 'dark']).optional(), accent: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional() }).optional(), issues: IssuePersonalPreferencesInput.optional() });

// ── CH102 Comunicados (docs/COMUNICADOS.md) ─────────────────────────────────────────────────────────────────────
// Escenas y avisos generales que se prenden y se cambian desde el panel de chaggu, sin publicar otra versión.
// Una escena «nativa» (christmas, …) la dibuja cada app con sus parámetros; «html» es HTML/CSS/JS libre que corre
// aislado (iframe/WebView con origen opaco, sin acceso a la sesión).
export const AnnouncementPlatform = z.enum(['web', 'desktop', 'ios', 'android']);
export type AnnouncementPlatform = z.infer<typeof AnnouncementPlatform>;
export const AnnouncementScene = z.enum(['christmas']);
export type AnnouncementScene = z.infer<typeof AnnouncementScene>;
export const AnnouncementFrequency = z.enum(['once', 'daily', 'every_open']);
export type AnnouncementFrequency = z.infer<typeof AnnouncementFrequency>;
const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/);
export const LocalizedText = z.object({ es: z.string().trim().max(160).default(''), en: z.string().trim().max(160).default('') });
export type LocalizedText = z.infer<typeof LocalizedText>;
/** Parámetros de la escena navideña. Lo que falte toma el valor por defecto (los clientes aplican el mismo parse). */
export const ChristmasParams = z.object({
  title: LocalizedText.default({ es: 'Feliz Navidad', en: 'Merry Christmas' }),
  subtitle: LocalizedText.default({ es: 'de parte de todo el equipo de chaggu ✨', en: 'from all of us at chaggu ✨' }),
  /** Duración total de la escena antes de cerrarse sola. */
  durationMs: z.number().int().min(2500).max(20000).default(6200),
  /** Degradado del cielo: arriba, medio, abajo. */
  sky: z.tuple([hexColor, hexColor, hexColor]).default(['#1d3b6b', '#0f2347', '#08142b']),
  stars: z.number().int().min(0).max(120).default(46),
  snow: z.number().int().min(0).max(150).default(60),
  moon: z.boolean().default(true),
  sleigh: z.boolean().default(true),
  /** 0 a 3: gorro, bufanda, pequeño. */
  penguins: z.number().int().min(0).max(3).default(3),
  /** Gorrito de Santa en el logo mientras la campaña esté vigente (web y escritorio). */
  logoHat: z.boolean().default(true),
  /** Santa en trineo cruzando de vez en cuando el fondo del chat abierto (web y escritorio), sin tapar nada. */
  chatSleigh: z.boolean().default(true),
  /** Cada cuántos segundos cruza, más o menos (±30 %, solo con la ventana visible). */
  chatSleighEveryS: z.number().int().min(20).max(3600).default(120),
});
export type ChristmasParams = z.infer<typeof ChristmasParams>;
export const SCENE_PARAMS = { christmas: ChristmasParams } as const;

export interface AnnouncementDTO {
  id: string;
  /** Sube cuando el panel pide «volver a mostrarlo»: la marca de «ya visto» del cliente es por id+revisión. */
  revision: number;
  kind: 'scene' | 'html';
  scene: AnnouncementScene | null;
  params: Record<string, unknown>;
  /** Solo kind html: página aislada que el cliente abre en un iframe/WebView (ruta relativa al API). */
  frameUrl: string | null;
  frequency: AnnouncementFrequency;
  startsAt: string;
  endsAt: string;
  priority: number;
  /** También se muestra en la pantalla de entrada (sin sesión). */
  signedOut: boolean;
}
export interface AnnouncementAdminDTO extends AnnouncementDTO {
  name: string;
  enabled: boolean;
  platforms: AnnouncementPlatform[];
  html: string | null;
  createdAt: string;
  updatedAt: string;
}
export const AnnouncementInput = z.object({
  name: z.string().trim().min(2).max(120),
  kind: z.enum(['scene', 'html']),
  scene: AnnouncementScene.nullable().default(null),
  params: z.record(z.string(), z.unknown()).default({}),
  html: z.string().max(300_000).nullable().default(null),
  startsAt: z.iso.datetime({ offset: true }),
  endsAt: z.iso.datetime({ offset: true }),
  frequency: AnnouncementFrequency.default('daily'),
  platforms: z.array(AnnouncementPlatform).min(1).default(['web', 'desktop', 'ios', 'android']),
  signedOut: z.boolean().default(false),
  priority: z.number().int().min(-100).max(100).default(0),
  enabled: z.boolean().default(false),
  /** Al guardar: subir la revisión para que lo vuelvan a ver quienes ya lo vieron. */
  reshow: z.boolean().optional(),
}).superRefine((v, ctx) => {
  if (new Date(v.endsAt) <= new Date(v.startsAt)) ctx.addIssue({ code: 'custom', path: ['endsAt'], message: 'Debe terminar después de empezar' });
  if (v.kind === 'scene') {
    if (!v.scene) ctx.addIssue({ code: 'custom', path: ['scene'], message: 'Elige la escena' });
    else { const r = SCENE_PARAMS[v.scene].safeParse(v.params); if (!r.success) ctx.addIssue({ code: 'custom', path: ['params'], message: r.error.issues[0]?.message ?? 'Parámetros inválidos' }); }
  }
  if (v.kind === 'html' && !v.html?.trim()) ctx.addIssue({ code: 'custom', path: ['html'], message: 'Falta el HTML' });
});
export type AnnouncementInput = z.infer<typeof AnnouncementInput>;

/**
 * Texto de un mensaje sin las marcas de formato (*negrilla*, **negrilla**, _cursiva_, ~tachado~, `código`, ```bloques```,
 * «# títulos» y viñetas «- »/«* » → «• »). Para lo que se muestra como texto plano: vistas previas y notificaciones.
 */
export function stripChatFormat(text: string): string {
  return text
    .replace(/^```[^\n]*\n?/gm, '')
    .replace(/^#{1,6}[ \t]+/gm, '')
    .replace(/^([ \t]*)[-*][ \t]+(?=\S)/gm, '$1• ')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/__([^_\n]+)__/g, '$1')
    .replace(/(^|[^\p{L}\p{N}*])\*([^\s*](?:[^*\n]*[^\s*])?)\*(?![\p{L}\p{N}*])/gu, '$1$2')
    .replace(/(^|[^\p{L}\p{N}_])_([^\s_](?:[^_\n]*[^\s_])?)_(?![\p{L}\p{N}_])/gu, '$1$2')
    .replace(/(^|[^\p{L}\p{N}~])~([^\s~](?:[^~\n]*[^\s~])?)~(?![\p{L}\p{N}~])/gu, '$1$2');
}
