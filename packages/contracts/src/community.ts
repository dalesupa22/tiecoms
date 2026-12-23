/**
 * CH125 Tableros y compras de una comunidad (docs/CH125-COMUNIDADES-Y-RESPUESTAS.md).
 */
import { z } from 'zod';

const icon = z.string().trim().max(16).nullable().optional();
const hex = z.string().regex(/^#[0-9a-f]{6}$/i).nullable();
const at = z.iso.datetime({ offset: true });

// ---------- Tableros ----------
export const BOARDS_MAX = 20;
export const BOARD_COLUMNS_MAX = 8;
export const BOARD_CARDS_MAX = 1000;
/** Quién publica: cualquiera de la comunidad o solo quien la administra. */
export const BoardPosting = z.enum(['members', 'admins']);
export type BoardPosting = z.infer<typeof BoardPosting>;
/** Lo que viaja con la comunidad en el arranque. */
export interface BoardInfoDTO {
  id: string;
  name: string;
  icon: string | null;
  /** Tarjetas sin terminar. */
  open: number;
  /** Tarjetas de otras personas desde la última vez que lo miré. */
  fresh: number;
}
/** `done`: lo que llega a esta columna queda terminado (resuelto, cerrado, listo). */
export interface BoardColumnDTO { id: string; name: string; color: string | null; done: boolean }
export interface BoardCardDTO {
  id: string;
  boardId: string;
  columnId: string;
  authorId: string;
  /** Empresa de quien la publicó, al publicarla. */
  org: string | null;
  title: string;
  body: string;
  link: string | null;
  /** Ciudad o tema, en una o dos palabras: sirve para filtrar. */
  tag: string | null;
  /** Hasta qué día (AAAA-MM-DD). */
  dueOn: string | null;
  assigneeId: string | null;
  createdAt: string;
  updatedAt: string;
  /** Quién cambió lo que dice, si no fue quien la publicó. */
  editedBy: string | null;
  doneAt: string | null;
  /** Cuántas personas tocaron «Me interesa», y si yo soy una. */
  interested: number;
  iAmIn: boolean;
  comments: number;
}
export interface BoardDTO extends BoardInfoDTO {
  communityId: string;
  description: string;
  posting: BoardPosting;
  /** Cualquiera mueve y edita las tarjetas (un tablero de trabajo). Si no, solo quien publicó y quien administra. */
  shared: boolean;
  canManage: boolean;
  canPost: boolean;
  columns: BoardColumnDTO[];
  cards: BoardCardDTO[];
}
export interface BoardCommentDTO { id: string; cardId: string; authorId: string; body: string; createdAt: string }
/** `interestedIds`: a quiénes les interesa. Lo ve quien publicó y quien administra; los demás, solo el número. */
export interface BoardCardDetailDTO { card: BoardCardDTO; comments: BoardCommentDTO[]; interestedIds?: string[] }

const column = z.object({ name: z.string().trim().min(1).max(40), color: hex.default(null), done: z.boolean().default(false) });
export const CreateBoardInput = z.object({
  name: z.string().trim().min(2).max(60),
  icon,
  description: z.string().trim().max(300).default(''),
  posting: BoardPosting.default('members'),
  shared: z.boolean().default(false),
  columns: z.array(column).min(1).max(BOARD_COLUMNS_MAX),
});
export type CreateBoardInput = z.input<typeof CreateBoardInput>;
export const UpdateBoardInput = z.object({
  name: z.string().trim().min(2).max(60).optional(),
  icon,
  description: z.string().trim().max(300).optional(),
  posting: BoardPosting.optional(),
  shared: z.boolean().optional(),
  /** La lista completa, en orden. Las que ya existían llevan su id; de las que falten, sus tarjetas pasan a la primera. */
  columns: z.array(column.extend({ id: z.uuid().optional() })).min(1).max(BOARD_COLUMNS_MAX).optional(),
  archived: z.boolean().optional(),
});
export type UpdateBoardInput = z.input<typeof UpdateBoardInput>;
const link = z.url({ protocol: /^https?$/ }).max(2000).nullable();
export const BoardCardInput = z.object({
  columnId: z.uuid().optional(),
  title: z.string().trim().min(2).max(140),
  body: z.string().trim().max(4000).default(''),
  link: link.optional(),
  tag: z.string().trim().max(30).nullable().optional(),
  dueOn: z.iso.date().nullable().optional(),
  assigneeId: z.uuid().nullable().optional(),
});
export type BoardCardInput = z.input<typeof BoardCardInput>;
export const UpdateBoardCardInput = z.object({
  title: z.string().trim().min(2).max(140).optional(),
  body: z.string().trim().max(4000).optional(),
  link: link.optional(),
  tag: z.string().trim().max(30).nullable().optional(),
  dueOn: z.iso.date().nullable().optional(),
  assigneeId: z.uuid().nullable().optional(),
});
export type UpdateBoardCardInput = z.input<typeof UpdateBoardCardInput>;
/** Mover: a qué columna y delante de cuál (sin `beforeId`, al final). */
export const MoveBoardCardInput = z.object({ columnId: z.uuid(), beforeId: z.uuid().nullable().optional() });
export const BoardCommentInput = z.object({ body: z.string().trim().min(1).max(2000) });

// ---------- Compras y pagos ----------
export const STORE_ITEMS_MAX = 200;
export const Currency = z.enum(['COP', 'USD']);
export type Currency = z.infer<typeof Currency>;
/** fee: la cuota de la comunidad (deja al día). ticket: la entrada a un evento. product: cualquier otra cosa. */
export const StoreKind = z.enum(['fee', 'ticket', 'product']);
export type StoreKind = z.infer<typeof StoreKind>;
/** La cuota la paga cada persona, o una vez por empresa (paga cualquiera de su gente y quedan todos al día). */
export const FeePer = z.enum(['person', 'company']);
export type FeePer = z.infer<typeof FeePer>;
/**
 * free: no cuesta nada. test: pago de prueba, no mueve plata. manual: se paga por fuera (transferencia, enlace de pago) y
 * lo confirma quien administra. Cobrar con una pasarela dentro de la app sería un valor más aquí.
 */
export type PayWith = 'free' | 'test' | 'manual';
export type OrderStatus = 'pending' | 'paid' | 'cancelled' | 'expired' | 'refunded';
export interface InvoiceData { name: string; taxId: string; email: string }

/** Los precios van en la unidad mínima (centavos): $ 630.000 es 63000000. */
export interface StoreItemDTO {
  id: string;
  communityId: string;
  kind: StoreKind;
  name: string;
  description: string;
  icon: string | null;
  currency: Currency;
  price: number;
  /** Precio para quien está al día con la cuota; null si es el mismo. */
  memberPrice: number | null;
  /** Lo que me cuesta a mí hoy. */
  myPrice: number;
  /** Solo para quien está al día con la cuota. */
  onlyActive: boolean;
  /** Cuota: quién la paga y hasta qué día deja al día (AAAA-MM-DD). */
  per: FeePer | null;
  validUntil: string | null;
  /** Entrada: cuándo y dónde. */
  startsAt: string | null;
  endsAt: string | null;
  place: string | null;
  /** Cupos o unidades; null = sin tope. */
  capacity: number | null;
  left: number | null;
  /** Cuántas puede llevar cada quien. */
  maxEach: number;
  /** Hasta cuándo se puede comprar. */
  closesAt: string | null;
  /** need_fee: hay que estar al día. */
  state: 'open' | 'paused' | 'sold_out' | 'closed' | 'need_fee';
  /** Cuántas tengo pagadas (en la cuota por empresa, si mi empresa ya pagó). */
  mine: number;
  /** Mi compra sin terminar. */
  pending: OrderDTO | null;
  /** Cuota por empresa: otra persona de la mía ya la está pagando (`sent`: dice que ya pagó). */
  payer?: { name: string; number: number; sent: boolean } | null;
  createdAt: string;
  /** Solo para quien administra. */
  stats?: { sold: number; total: number; waiting: number };
}
/**
 * Quién vende. Se pide una sola vez, antes de poner el primer precio, y lo ve quien compra: la ley se lo exige a quien
 * vende en línea y a la plataforma donde lo hace (Colombia, Ley 1480 de 2011, arts. 50 y 53).
 */
export interface SellerDTO { name: string; taxId: string; address: string; phone: string; email: string; /** Cambios y devoluciones; vacío: lo que dice la ley. */ returns: string }
export interface OrderDTO {
  id: string;
  communityId: string;
  /** Consecutivo de la comunidad: el número del comprobante. */
  number: number;
  itemId: string;
  kind: StoreKind;
  itemName: string;
  qty: number;
  unitPrice: number;
  total: number;
  currency: Currency;
  status: OrderStatus;
  payWith: PayWith;
  createdAt: string;
  paidAt: string | null;
  /** Se paga por fuera y quien compró dice que ya pagó: falta que lo confirmen, y mientras tanto no se vence. */
  sentAt: string | null;
  /** Una compra sin pagar guarda el cupo hasta esta hora. */
  expiresAt: string | null;
  userId: string;
  org: string | null;
  /** Entrada: el código que se muestra al llegar. */
  code: string | null;
  /** Cuántas de las `qty` personas ya entraron, y cuándo la primera. */
  arrived: number;
  checkedInAt: string | null;
  invoice: InvoiceData | null;
  invoiceSentAt: string | null;
  /** Quién vendía ese día. null en lo que no costó. */
  seller: SellerDTO | null;
  /** Quién confirmó un pago hecho por fuera, y su nota. */
  confirmedBy?: string | null;
  note?: string | null;
}
/**
 * Cómo voy con la cuota. null en StoreDTO.standing: la comunidad nunca ha cobrado cuota, y todos cuentan como al día.
 * `lapsed`: hasta qué día estuve al día, si ya no lo estoy. Sin `itemId` no hay ninguna que pagar.
 */
export interface StandingDTO { active: boolean; until: string | null; lapsed: string | null; /** La que debo o la que puedo renovar. */ itemId: string | null; name: string | null; amount: number | null; currency: Currency | null; per: FeePer | null }
export interface StoreDTO {
  communityId: string;
  canManage: boolean;
  /** Cómo se paga lo que cuesta algo aquí. `test` solo existe en local, donde la comunidad no ha escrito cómo pagarle. */
  payWith: Exclude<PayWith, 'free'>;
  /** Instrucciones para pagar por fuera (las escribe quien administra). */
  payNote: string;
  /** null: todavía no se ha dicho, y no se puede vender nada con precio (conflict, reason «need_seller»). */
  seller: SellerDTO | null;
  standing: StandingDTO | null;
  items: StoreItemDTO[];
  /** Mis compras, de la más nueva a la más vieja. También las que se vencieron sin pagar (por si pagué) y las que me cancelaron. */
  orders: OrderDTO[];
}
/** GET /store/items/:id/people: cómo va cada quien (solo quien administra). */
export interface StorePersonDTO {
  key: string;
  name: string;
  userId: string | null;
  org: string | null;
  order: OrderDTO | null;
  /** Otras de la misma persona o empresa que también hay que mirar: dos colegas pagaron la misma cuota. */
  others?: OrderDTO[];
  /** Cuota: no la pagó, pero ya está al día con otra que llega más lejos. */
  covered?: boolean;
  remindedAt: string | null;
}
export interface StorePeopleDTO { item: StoreItemDTO; people: StorePersonDTO[]; paid: number; owing: number }

const money = z.number().int().min(0).max(100_000_000_000);
const itemShape = {
  name: z.string().trim().min(2).max(100),
  description: z.string().trim().max(2000),
  icon: z.string().trim().max(16).nullable(),
  currency: Currency,
  price: money,
  memberPrice: money.nullable(),
  onlyActive: z.boolean(),
  per: FeePer.nullable(),
  validUntil: z.iso.date().nullable(),
  startsAt: at.nullable(),
  endsAt: at.nullable(),
  place: z.string().trim().max(200).nullable(),
  capacity: z.number().int().min(1).max(100_000).nullable(),
  maxEach: z.number().int().min(1).max(50),
  closesAt: at.nullable(),
};
export const CreateStoreItemInput = z.object({
  kind: StoreKind,
  ...itemShape,
  description: itemShape.description.default(''),
  icon: itemShape.icon.default(null),
  currency: Currency.default('COP'),
  memberPrice: itemShape.memberPrice.default(null),
  onlyActive: z.boolean().default(false),
  per: itemShape.per.default(null),
  validUntil: itemShape.validUntil.default(null),
  startsAt: itemShape.startsAt.default(null),
  endsAt: itemShape.endsAt.default(null),
  place: itemShape.place.default(null),
  capacity: itemShape.capacity.default(null),
  maxEach: itemShape.maxEach.default(1),
  closesAt: itemShape.closesAt.default(null),
  /** Avisar en el grupo de avisos, con el botón para comprar. */
  announce: z.boolean().default(false),
});
export type CreateStoreItemInput = z.input<typeof CreateStoreItemInput>;
export const UpdateStoreItemInput = z.object({ ...itemShape, paused: z.boolean(), archived: z.boolean() }).partial();
export type UpdateStoreItemInput = z.input<typeof UpdateStoreItemInput>;
const invoice = z.object({ name: z.string().trim().min(2).max(160), taxId: z.string().trim().min(4).max(30), email: z.email().max(200) });
/** `takeOver`: la pago yo aunque alguien de mi empresa haya empezado a pagarla (conflict, reason «colleague»). */
export const CreateOrderInput = z.object({ qty: z.number().int().min(1).max(50).default(1), invoice: invoice.nullable().optional(), takeOver: z.boolean().default(false) });
export type CreateOrderInput = z.input<typeof CreateOrderInput>;
/** Pago de prueba: qué contestaría el banco. */
export const TestPaymentInput = z.object({ approve: z.boolean() });
/** «Ya pagué», o que todavía no. */
export const SentPaymentInput = z.object({ sent: z.boolean() });
/**
 * Registrar un pago hecho por fuera, de quien no lo pidió en la app: a qué persona. `force`: aunque ya tenga la suya, no esté
 * al día o no queden cupos (conflict, con `details.canForce`): quien administra decide.
 */
export const ManualPaymentInput = z.object({ userId: z.uuid(), qty: z.number().int().min(1).max(50).default(1), note: z.string().trim().max(200).default(''), force: z.boolean().default(false) });
export const ConfirmPaymentInput = z.object({ note: z.string().trim().max(200).default(''), force: z.boolean().default(false) });
const seller = z.object({
  name: z.string().trim().min(2).max(160), taxId: z.string().trim().min(4).max(30), address: z.string().trim().min(5).max(200), phone: z.string().trim().min(6).max(40), email: z.email().max(200),
  returns: z.string().trim().max(600).default(''),
});
export const StoreSettingsInput = z.object({ payNote: z.string().trim().max(1000), seller }).partial();
export type StoreSettingsInput = z.input<typeof StoreSettingsInput>;
/** `itemId`: el evento de esta puerta; si la entrada es de otro no se marca (conflict, reason «other_event»). `all`: llegaron todas las personas de esa entrada. */
export const CheckInInput = z.object({ code: z.string().trim().min(4).max(40), itemId: z.uuid().optional(), all: z.boolean().default(false) });
export type CheckInInput = z.input<typeof CheckInInput>;
/** Marcada por error: cuántas de esa entrada vuelven a quedar por entrar. */
export const UndoCheckInInput = z.object({ entered: z.number().int().min(1).max(50).default(1) });
export interface CheckInDTO { order: OrderDTO; /** Ya habían entrado todas. */ already: boolean; /** Cuántas entraron esta vez. */ entered: number }
/** Recordar la cuota: a estas personas o empresas (StorePersonDTO.key), o a todas las que la deben. */
export const RemindInput = z.object({ keys: z.array(z.uuid()).min(1).max(5000).optional() });

/** $ 630.000 · US$ 25. Sin decimales cuando no hacen falta. */
export function moneyText(amount: number, currency: Currency, lang: 'es' | 'en' = 'es') {
  const value = amount / 100;
  const digits = Number.isInteger(value) ? 0 : 2;
  const n = new Intl.NumberFormat(lang === 'en' ? 'en-US' : 'es-CO', { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);
  return `${currency === 'USD' ? 'US$' : '$'}\u00a0${n}`;
}
