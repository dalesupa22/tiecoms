/**
 * CH125 Guardados, encuestas, confirmar recibido y respuesta obligatoria, comunidades y espacio anónimo
 * (docs/CH125-COMUNIDADES-Y-RESPUESTAS.md). Todo es aditivo: una app anterior ignora estos campos y ve los mensajes
 * con su texto de siempre.
 */
import { z } from 'zod';
import type { BoardInfoDTO } from './community.ts';
import type { MessageDTO, OrgProfileDTO } from './index.ts';
import { CommunityShowInput, type CommunityShowDTO } from './showcase.ts';

// ---------- Guardados (como los de X) ----------
/** Una carpeta mía. Son privadas: nadie más sabe qué guardo ni cómo lo ordeno. */
export interface SavedFolderDTO { id: string; name: string; count: number }
/** GET /saved/index: qué tengo guardado (id del mensaje → carpeta) para marcarlo en el chat sin pedir cada mensaje. */
export interface SavedIndexDTO { folders: SavedFolderDTO[]; messages: Record<string, string | null>; total: number }
export interface SavedItemDTO { message: MessageDTO; folderId: string | null; savedAt: string }
export interface SavedPageDTO { items: SavedItemDTO[]; hasMore: boolean }
export const SAVED_FOLDERS_MAX = 50;
export const SavedKind = z.enum(['all', 'link', 'media', 'file', 'voice']);
export type SavedKind = z.infer<typeof SavedKind>;
export const SavedQuery = z.object({
  /** Una carpeta, o 'none' para lo que no tiene carpeta. */
  folder: z.union([z.uuid(), z.literal('none')]).optional(),
  kind: SavedKind.default('all'),
  q: z.string().trim().max(100).optional(),
  before: z.iso.datetime({ offset: true }).optional(),
  limit: z.coerce.number().int().min(1).max(60).default(30),
});
export const SaveMessageInput = z.object({ folderId: z.uuid().nullable().optional() });
export const SavedFolderInput = z.object({ name: z.string().trim().min(1).max(40) });

// ---------- Encuestas ----------
export const POLL_MAX_OPTIONS = 12;
/** Una encuesta secreta solo muestra su resultado si votaron al menos estas personas. */
export const POLL_SECRET_MIN = 3;
const pollOptions = z.array(z.string().trim().min(1).max(120)).min(2).max(POLL_MAX_OPTIONS)
  .refine((list) => new Set(list.map((x) => x.toLowerCase())).size === list.length, { message: 'opciones_repetidas' });
export const PollInput = z.object({
  question: z.string().trim().min(1).max(300),
  options: pollOptions,
  /** Se puede elegir más de una. */
  multiple: z.boolean().default(false),
  /** Nadie ve quién votó qué. En un chat, además, el resultado sale al cerrar (PollDTO.hidden). */
  secret: z.boolean().default(false),
  closesAt: z.iso.datetime({ offset: true }).nullable().optional(),
});
export type PollInput = z.input<typeof PollInput>;
/** `voterIds`: quiénes la eligieron (no llega si el voto es secreto). */
export interface PollOptionDTO { id: string; text: string; votes: number; voterIds?: string[] }
export interface PollDTO {
  id: string;
  question: string;
  multiple: boolean;
  secret: boolean;
  options: PollOptionDTO[];
  /** Personas que votaron (no votos: en una de varias opciones cada quien puede dar más de uno). */
  voters: number;
  closesAt: string | null;
  /** La cerró quien la hizo o quien administra. */
  closedAt: string | null;
  /**
   * Secreta, en un chat, y todavía sin resultado: sigue abierta o votaron menos de POLL_SECRET_MIN. Los votos de cada opción
   * van en 0. Con el resultado en vivo bastaba mirar qué opción subía cuando alguien contestaba para saber qué votó.
   */
  hidden?: boolean;
  /** Lo que elegí. Solo llega en lo que pide cada quien; en vivo (igual para todos) no viene: se conserva lo que ya tenía. */
  mine?: string[];
}
/** Lista vacía = quitar mi voto. */
export const PollVoteInput = z.object({ optionIds: z.array(z.uuid()).max(POLL_MAX_OPTIONS) });
export const pollClosed = (p: Pick<PollDTO, 'closesAt' | 'closedAt'>, now = Date.now()) => !!p.closedAt || (!!p.closesAt && Date.parse(p.closesAt) <= now);
/** Lo que ve una app anterior a las encuestas: la pregunta y las opciones en texto. */
export function pollText(p: { question: string; options: { text: string }[] }) {
  return `📊 ${p.question}\n${p.options.map((o, i) => `${i + 1}. ${o.text}`).join('\n')}`;
}

// ---------- Confirmar recibido y respuesta obligatoria ----------
/** receipt: que toque «Recibido». answer: que conteste. En las dos, antes de seguir escribiendo en ese chat. */
export const AskKind = z.enum(['receipt', 'answer']);
export type AskKind = z.infer<typeof AskKind>;
/** Con nombre propio se le pide hasta a 30 personas; a todo el grupo, sin tope. */
export const ASK_PEOPLE_MAX = 30;
export const AskInput = z.object({
  kind: AskKind,
  /** A quiénes. Sin lista: en un directo, a la otra persona; en un grupo, a todos. */
  userIds: z.array(z.uuid()).min(1).max(ASK_PEOPLE_MAX).optional(),
  /** Salió solo, porque en este chat lo pido siempre: contestar el último cubre los anteriores. */
  auto: z.boolean().optional(),
});
export type AskInput = z.infer<typeof AskInput>;
/** Cómo cumplió: tocó «Recibido», contestó, reaccionó 👍/✅ (apps anteriores), votó la encuesta o dijo que no puede ahora. */
export type AskHow = 'button' | 'reply' | 'reaction' | 'vote' | 'declined';
export interface AskPersonDTO {
  userId: string;
  doneAt: string | null;
  how: AskHow | null;
  replyId?: string | null;
  /** Solo para quien lo pidió o administra (GET /messages/:id/ask): cuándo lo vio y qué dijo si no podía contestar. */
  seenAt?: string | null;
  note?: string | null;
}
export interface AskDTO {
  kind: AskKind;
  /** Se le pidió a todo el grupo (los que estaban cuando se envió). */
  forAll: boolean;
  total: number;
  done: number;
  declined: number;
  /** Cuántas personas ya lo vieron. */
  seen: number;
  /** En un grupo donde se puede escribir en anónimo no se dice quién lo vio: `seen` va en 0 y no significa que nadie lo haya visto. */
  seenHidden?: boolean;
  auto?: boolean;
  /** Quién va en qué, con hasta 30 personas; con más, GET /messages/:id/ask. */
  people?: AskPersonDTO[];
  /** Quien lo pidió (o quien administra) lo retiró: ya no bloquea a nadie. */
  withdrawnAt: string | null;
  /** En qué voy yo (null: no me lo pidieron). Solo en lo que pide cada quien; en vivo se conserva o se calcula. */
  mine?: 'pending' | 'done' | 'declined' | null;
}
/** Lo que me piden en un chat y aún no contesto (ConversationDTO.asks), del más viejo al más nuevo. */
export interface PendingAskDTO { messageId: string; seq: number; authorId: string; kind: AskKind; excerpt: string; createdAt: string; auto?: boolean; /** Es una encuesta: se contesta votando (o por escrito). */ poll?: boolean }
export const AskDeclineInput = z.object({ note: z.string().trim().max(300).optional() });
/** ¿Me lo pidieron a mí? Con lo que trae el mensaje en vivo (igual para todos). */
export function askMine(ask: AskDTO, authorId: string, meId: string): 'pending' | 'done' | 'declined' | null {
  const p = ask.people?.find((x) => x.userId === meId);
  if (p) return p.doneAt ? (p.how === 'declined' ? 'declined' : 'done') : 'pending';
  if (ask.mine !== undefined) return ask.mine;
  return ask.forAll && !ask.people && authorId !== meId ? 'pending' : null;
}
/** Constancia: qué se dijo, cuándo, quién confirmó o contestó y la huella (SHA-256) de cada texto. */
export interface AskProofDTO {
  messageId: string;
  conversationName: string | null;
  kind: AskKind;
  text: string;
  textSha256: string;
  attachments: { name: string; sizeBytes: number }[];
  author: { name: string; org: string | null };
  sentAt: string;
  withdrawnAt: string | null;
  people: { name: string; org: string | null; seenAt: string | null; doneAt: string | null; how: AskHow | null; reply: string | null; replySha256: string | null;
    /** Cambió o borró su respuesta después: la huella es la de cuando contestó. */
    replyChanged?: boolean; note: string | null }[];
  generatedAt: string;
}

// ---------- Comunidades ----------
/**
 * announcements: están todos y solo escribe quien administra. everyone: todos entran solos. open: público, aparece en la
 * comunidad y entra quien quiera. private: aparece con candado y se pide entrar. hidden: privado que además no aparece para
 * quien no está (salvo para quien administra la comunidad).
 */
export const CommunityAccess = z.enum(['announcements', 'everyone', 'open', 'private', 'hidden']);
export type CommunityAccess = z.infer<typeof CommunityAccess>;
/** Se entra sin pedirle permiso a nadie. */
export const openAccess = (a: CommunityAccess) => a === 'announcements' || a === 'everyone' || a === 'open';
/** Lo que viaja con cada espacio que es una comunidad (WorkspaceDTO.community). */
export interface CommunityInfoDTO {
  description: string;
  icon: string | null;
  color: string | null;
  photoUrl: string | null;
  /** La portada. El resto de la vitrina viene al abrirla (CommunityDTO.show). */
  coverUrl?: string | null;
  announcementsId: string | null;
  /** invite: con el enlace. org: además, la gente de la empresa dueña la encuentra y entra sola. */
  joinPolicy: 'invite' | 'org';
  /** Quien no administra también puede crear grupos. */
  membersCreate: boolean;
  /** Grupos anónimos, como los subreddits. null si la comunidad no tiene ninguno. */
  anon: { rooms: AnonRoomDTO[]; unread: number } | null;
  /** Personas que piden entrar a un grupo que yo administro. */
  requests?: number;
  /** Grupos a la vista donde no estoy (públicos y privados): «Explorar 5 grupos más». */
  more?: number;
  /** Tableros, con lo nuevo desde que los miré. */
  boards?: BoardInfoDTO[];
  /**
   * Hay algo a la venta, tengo una compra o administro. `items`: lo que está a la venta. `due`: 1 si me falta la cuota. `mine`: mis
   * compras pagadas o sin terminar, que siguen ahí aunque ya no se venda nada. Solo a quien administra: `waiting`, los pagos hechos por
   * fuera que faltan por confirmar, y `all`, todo lo que hay en la tienda, también lo que está en pausa o ya cerró.
   */
  store?: { items: number; due: number; mine?: number; waiting?: number; all?: number } | null;
}
export interface CommunityGroupDTO {
  conversationId: string;
  name: string;
  description: string;
  access: CommunityAccess;
  memberCount: number;
  joined: boolean;
  /** null en un grupo privado donde no estoy: cuándo hablan también es de ellos. */
  lastMessageAt: string | null;
  avatarUrl: string | null;
  /** Se puede participar con un alias en vez del nombre. */
  anon?: boolean;
  /** Ya pedí entrar y me falta la respuesta. */
  requested?: boolean;
  /** Es público, pero de él me sacaron: para volver hay que pedirlo. */
  mustAsk?: boolean;
  /** Quiénes piden entrar, del más antiguo al más nuevo (solo para quien administra el grupo). */
  requests?: { userId: string; at: string }[];
  /** Hasta tres personas que administran un grupo privado: a quién le llega mi solicitud. */
  hosts?: string[];
}
/** GET /communities/:id. Los grupos que no aparecen (hidden) y donde no estoy no vienen, salvo que administre. */
export interface CommunityDTO extends CommunityInfoDTO {
  id: string;
  name: string;
  owningOrgId: string;
  canManage: boolean;
  adminIds: string[];
  memberIds: string[];
  groups: CommunityGroupDTO[];
  /** Con qué se presenta: portada, página web y redes, lo que ofrece y fotos. */
  show?: CommunityShowDTO;
  /** Palabras que no se admiten en lo anónimo, además de las de siempre (solo quien administra). */
  anonWords?: string[];
}
/** El directorio de una comunidad: cada empresa que tiene gente adentro, con lo que ofrece. Sin descripción ni fotos. */
export interface CommunityCompanyDTO extends OrgProfileDTO { people: number }
/** Comunidades de mi empresa donde aún no estoy y puedo entrar sola o solo. */
export interface CommunityCardDTO { id: string; name: string; description: string; icon: string | null; color: string | null; photoUrl: string | null; memberCount: number; groupCount: number }
const groupAccess = z.enum(['everyone', 'open', 'private', 'hidden']);
export const CommunityGroupInput = z.object({
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(200).default(''),
  access: groupAccess.default('open'),
  memberIds: z.array(z.uuid()).max(500).default([]),
  anon: z.boolean().default(false),
});
/** Un grupo anónimo tipo Reddit: tema, ícono y reglas. */
export const AnonRoomInput = z.object({
  name: z.string().trim().min(2).max(60),
  icon: z.string().trim().max(16).nullable().optional(),
  description: z.string().trim().max(300).default(''),
});
export const UpdateAnonRoomInput = z.object({
  name: z.string().trim().min(2).max(60).optional(),
  icon: z.string().trim().max(16).nullable().optional(),
  description: z.string().trim().max(300).optional(),
  /** true lo cierra: deja de verse, sin borrar nada. */
  archived: z.boolean().optional(),
});
export const ANON_ROOMS_MAX = 30;
export const CreateCommunityInput = z.object({
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(500).default(''),
  icon: z.string().trim().max(16).nullable().optional(),
  color: z.string().regex(/^#[0-9a-f]{6}$/i).nullable().optional(),
  joinPolicy: z.enum(['invite', 'org']).default('invite'),
  groups: z.array(CommunityGroupInput).max(20).default([]),
  memberIds: z.array(z.uuid()).max(500).default([]),
  /** Grupos anónimos con los que nace. */
  anonRooms: z.array(AnonRoomInput).max(10).default([]),
  lang: z.enum(['es', 'en']).default('es'),
});
export type CreateCommunityInput = z.input<typeof CreateCommunityInput>;
export const UpdateCommunityInput = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  description: z.string().trim().max(500).optional(),
  icon: z.string().trim().max(16).nullable().optional(),
  color: z.string().regex(/^#[0-9a-f]{6}$/i).nullable().optional(),
  joinPolicy: z.enum(['invite', 'org']).optional(),
  membersCreate: z.boolean().optional(),
  anonWords: z.array(z.string().trim().min(2).max(40)).max(200).optional(),
  show: CommunityShowInput.optional(),
});
export const UpdateCommunityGroupInput = z.object({ description: z.string().trim().max(200).optional(), access: groupAccess.optional(), anon: z.boolean().optional() });
export const CommunityMembersInput = z.object({ userIds: z.array(z.uuid()).min(1).max(200) });
/** Contestar una solicitud para entrar a un grupo privado. */
/** `null` deshace un «ahora no»: la solicitud vuelve a quedar por responder. */
export const GroupRequestInput = z.object({ accept: z.boolean().nullable() });

// ---------- Lo anónimo: grupos tipo Reddit y participar con un alias en un grupo ----------
/** Con menos personas sería fácil adivinar quién escribió. */
export const ANON_MIN_MEMBERS = 5;
/**
 * Autor de todos los mensajes anónimos de un grupo. Es uno solo para todas las personas: quién escribió no queda en
 * ninguna parte. El alias va en MessageDTO.anon; una app anterior muestra «Anónimo».
 */
export const ANON_USER_ID = '0a9a9a9a-0000-4000-8000-0000000000a0';
/**
 * En un grupo normal el alias cambia cada día. Pasados estos días se borra lo que permite saber de quién era: ni el servidor
 * con su clave puede, y quien lo escribió ya no lo corrige ni lo borra.
 */
export const ANON_KEEP_DAYS = 7;
/** Lo que queda dicho en el chat al permitir o quitar lo anónimo. Va como texto para que lo muestre cualquier versión; las nuevas lo traducen. */
export const ANON_NOTICE = { on: 'Ahora aquí puedes escoger si escribes con tu nombre o en anónimo.', off: 'Aquí ya no se puede escribir en anónimo.' } as const;
/** Quien escribe, sin decir quién es: un alias fijo en ese grupo anónimo (distinto en cada uno), uno que solo vale en esa publicación, o el de ese día en un grupo normal. */
export interface AnonAliasDTO { key: string; name: string; nameEn: string; emoji: string; color: string; oneTime?: boolean }
export const AnonTag = z.enum(['question', 'idea', 'concern', 'thanks']);
export type AnonTag = z.infer<typeof AnonTag>;
export const AnonSort = z.enum(['hot', 'new', 'top']);
export type AnonSort = z.infer<typeof AnonSort>;
/** Un grupo anónimo de la comunidad: su tema, sus reglas y lo que no he visto. */
export interface AnonRoomDTO { id: string; name: string; icon: string | null; description: string; unread: number }
export interface AnonPostDTO {
  id: string;
  communityId: string;
  roomId: string;
  /** Orden de llegada dentro de su grupo (para contar lo nuevo). */
  seq: number;
  alias: AnonAliasDTO | null;
  mine: boolean;
  title: string;
  body: string;
  tag: AnonTag | null;
  createdAt: string;
  editedAt: string | null;
  /** Queda el hueco para que la conversación se entienda. */
  removed: 'author' | 'moderator' | null;
  pinned: boolean;
  /** Cerrada: se lee, pero no admite más comentarios. */
  locked: boolean;
  score: number;
  myVote: -1 | 0 | 1;
  comments: number;
  poll?: PollDTO | null;
}
export interface AnonCommentDTO {
  id: string;
  postId: string;
  parentId: string | null;
  alias: AnonAliasDTO | null;
  mine: boolean;
  /** Es quien abrió la publicación. */
  op: boolean;
  body: string;
  createdAt: string;
  editedAt: string | null;
  removed: 'author' | 'moderator' | null;
  score: number;
  myVote: -1 | 0 | 1;
}
export interface AnonSpaceDTO {
  communityId: string;
  /** Todos los grupos anónimos de la comunidad. */
  rooms: AnonRoomDTO[];
  /** El que se está viendo; null si es lo de todos junto. */
  roomId: string | null;
  /** Faltan personas para poder escribir (0 = ya se puede). */
  missing: number;
  /** Mi alias en este grupo. Nadie más sabe que es mío. null viendo todos: es distinto en cada uno. */
  me: AnonAliasDTO | null;
  /** Me silenciaron aquí hasta esta hora: puedo leer y votar, no escribir. */
  mutedUntil: string | null;
  canModerate: boolean;
  /** Reportes por revisar (solo quien modera). */
  reports?: number;
}
/** `asOf`: lo publicado después de esta hora es nuevo para quien ya tiene la lista a la vista. */
export interface AnonFeedDTO { space: AnonSpaceDTO; posts: AnonPostDTO[]; hasMore: boolean; asOf: string }
export interface AnonThreadDTO { space: AnonSpaceDTO; post: AnonPostDTO; comments: AnonCommentDTO[] }
export const AnonFeedQuery = z.object({
  /** Un grupo anónimo; sin él, lo de todos. */
  room: z.uuid().optional(),
  sort: AnonSort.default('hot'),
  tag: AnonTag.optional(),
  q: z.string().trim().max(100).optional(),
  mine: z.coerce.boolean().optional(),
  offset: z.coerce.number().int().min(0).max(5000).default(0),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export const AnonPostInput = z.object({
  /** En cuál grupo. Se puede omitir si la comunidad tiene uno solo. */
  roomId: z.uuid().optional(),
  title: z.string().trim().min(3).max(200),
  body: z.string().trim().max(8000).default(''),
  tag: AnonTag.nullable().optional(),
  /** Con un alias nuevo que solo vale en esta publicación (no se puede atar a lo demás que escribí). */
  oneTime: z.boolean().default(false),
  poll: PollInput.omit({ secret: true, question: true }).optional(),
  /** Uno por borrador: si la respuesta se perdió y se vuelve a enviar, el servidor devuelve la que ya publicó. No se guarda. */
  clientId: z.string().min(8).max(100).optional(),
});
export type AnonPostInput = z.input<typeof AnonPostInput>;
export const AnonPostEditInput = z.object({ body: z.string().trim().max(8000) });
export const AnonCommentInput = z.object({
  body: z.string().trim().min(1).max(4000),
  parentId: z.uuid().nullable().optional(),
  /** Uno por borrador, como en AnonPostInput. */
  clientId: z.string().min(8).max(100).optional(),
});
export const AnonCommentEditInput = z.object({ body: z.string().trim().min(1).max(4000) });
export const AnonVoteInput = z.object({ value: z.union([z.literal(-1), z.literal(0), z.literal(1)]) });
export const AnonReportInput = z.object({ reason: z.string().trim().min(2).max(500) });
export const AnonModerateInput = z.object({
  /** mute: esa persona no puede escribir por `days` días. Quien modera ve su alias, nunca quién es. */
  action: z.enum(['remove', 'restore', 'lock', 'unlock', 'pin', 'unpin', 'mute', 'unmute', 'dismiss']),
  days: z.number().int().min(1).max(365).optional(),
});
/** POST /anon/conversations/:id/messages: escribir con mi alias en un grupo que lo permite. Solo texto. */
export const AnonMessageInput = z.object({
  clientMessageId: z.string().min(8).max(100),
  body: z.string().trim().min(1).max(8000),
  replyTo: z.uuid().nullable().optional(),
  /** El tema que está abierto al escribir, como en SendMessageInput. */
  topicId: z.uuid().nullable().optional(),
});
export type AnonMessageInput = z.input<typeof AnonMessageInput>;
/** GET /anon/conversations/:id/me: con qué alias salgo hoy en ese grupo, y los míos de los últimos días (`mine`, sus `key`). Solo lo sabe quien pregunta. */
export interface AnonMeDTO { alias: AnonAliasDTO; mine: string[]; missing: number; mutedUntil: string | null }
/** PUT /anon/conversations/:id: en un grupo que no es de una comunidad, quien lo administra permite escribir en anónimo o lo quita. */
export const LetAnonInput = z.object({ on: z.boolean() });
/** Quien administra el grupo quita un mensaje anónimo o deja en silencio un alias, sin saber de quién es. */
export const AnonMessageModerateInput = z.object({ action: z.enum(['remove', 'mute', 'unmute']), days: z.number().int().min(1).max(30).optional() });
export interface AnonReportDTO {
  id: string;
  roomId: string;
  reason: string;
  createdAt: string;
  target: 'post' | 'comment';
  targetId: string;
  postId: string;
  alias: AnonAliasDTO | null;
  /** Lo que decía cuando lo reportaron. */
  excerpt: string;
  /** Quien lo escribió ya lo borró: queda decidir sobre ese alias. */
  gone?: boolean;
}

/** Avisos a la cuenta de estas funciones (van dentro de AccountEvent). */
export type SocialAccountEvent =
  /** Guardé, moví o quité algo desde otro dispositivo: volver a pedir GET /saved/index. */
  | { type: 'saved.updated' }
  /** Cambió lo que me piden contestar en un chat (lista completa de lo pendiente). */
  | { type: 'ask.updated'; conversationId: string; asks: PendingAskDTO[] }
  /** Voté en una encuesta desde otro dispositivo. */
  /** Voté desde otro de mis dispositivos. En una encuesta secreta no viaja qué elegí: se pide con GET /messages/:id/poll. */
  | { type: 'poll.voted'; conversationId: string; messageId: string; optionIds?: string[] }
  /** Cambió la comunidad (grupos, personas, ajustes): volver a pedirla si está a la vista. */
  | { type: 'community.updated'; communityId: string }
  /** Algo pasó en el espacio anónimo. Va igual a toda la comunidad y nunca dice quién fue. */
  | { type: 'anon.updated'; communityId: string; roomId: string; postId: string; what: 'post' | 'comment' | 'vote' | 'change'; seq?: number }
  /** Cambió un tablero (columnas o tarjetas): volver a pedirlo si está a la vista. */
  | { type: 'board.updated'; communityId: string; boardId: string; cardId?: string; what: 'card' | 'comment' | 'change' }
  /** Cambió la tienda o una compra mía. */
  /** `seats`: solo cambió cuántos cupos quedan (le llega a toda la comunidad; con la tienda cerrada no hay nada que pedir). */
  | { type: 'store.updated'; communityId: string; itemId?: string; orderId?: string; seats?: true };
