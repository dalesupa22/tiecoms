/** Constancias privadas. La única información que viaja en el chat es el tipo de tarjeta y un UUID. */
import { createHash, createPrivateKey, createPublicKey, randomUUID, sign, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { canonicalJson, type ReceiptParty, type ReceiptView } from '@tiecoms/contracts';
import { conversationAccess } from '../access.ts';
import { tx, type Tx } from '../db.ts';
import { ApiError, badRequest, conflict, forbidden, notFound } from '../errors.ts';
import { appendMessage } from './messages.ts';
import { keyStatus, registerOptions, registerFinish, assertionOptions, verifyAssertion } from './receipt-passkeys.ts';

const format = 'chaggu-receipt-v1';
const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const hash = (data: unknown) => sha(canonicalJson(data));
const statement = {
  accepted: 'Acepto expresamente el texto íntegro de este mensaje. / I expressly accept this message in full.',
  declined: 'Rechazo el texto íntegro de este mensaje. / I decline this message in full.',
};
const createInput = z.strictObject({
  clientMessageId: z.uuid(), conversationId: z.uuid(), recipientId: z.uuid(), sourceMessageId: z.uuid(),
  text: z.string().max(8000).refine((s) => !!s.trim() && !s.includes('\0')),
});
const decisionInput = z.strictObject({
  sha256: z.string().regex(/^[a-f0-9]{64}$/), decision: z.enum(['accepted', 'declined']), consent: z.literal(true),
  timeZone: z.string().min(1).max(64).refine((timeZone) => {
    try { new Intl.DateTimeFormat('es', { timeZone }); return true; } catch { return false; }
  }),
  location: z.strictObject({
    latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180),
    accuracy: z.number().min(0).max(40_000_000),
  }).nullable(),
});
const response = z.record(z.string(), z.unknown());
type Decision = z.infer<typeof decisionInput>;
type ReceiptRef = { id: string; conversation_id: string; sender_id: string; recipient_id: string; source_message_id: string; message_id: string };
type Payload = { format: string; id: string; at: string; previous: string | null; actor: ReceiptParty } & (
  | { type: 'sent'; conversationId: string; messageId: string; sourceMessageId: string; sourceCreatedAt: string; recipient: ReceiptParty; text: string; sha256: string }
  | { type: 'opened' }
  | { type: Decision['decision']; messageId: string; intent: Decision & Record<string, unknown>; proof: unknown }
);
type Event = { payload: Payload; keyId: string; signature: string };

function signingKey(file: string) {
  const privateKey = createPrivateKey(readFileSync(file));
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('La clave dedicada de constancias debe ser Ed25519');
  const publicKey = createPublicKey(privateKey);
  const keyId = sha(publicKey.export({ format: 'der', type: 'spki' }));
  return { privateKey, publicKey, keyId };
}
// Nunca usar el secreto de sesiones, una clave de prueba o una clave efímera en su lugar.
const keys = process.env.RECEIPT_SIGNING_KEY_PATH ? signingKey(process.env.RECEIPT_SIGNING_KEY_PATH) : null;
const pilot = new Set((process.env.RECEIPT_USER_IDS ?? '').split(',').map((s) => s.trim()).filter(Boolean));
export const receiptsEnabled = (uid: string) => !!keys && (pilot.has(uid) || pilot.has('*'));
const unavailable = () => new ApiError(503, 'receipt_unavailable', 'Las constancias no están habilitadas para estas cuentas.');
const invalid = () => new ApiError(409, 'receipt_integrity', 'No se pudo verificar la constancia.');

type Unsigned<P> = P extends Payload ? Omit<P, 'format' | 'at' | 'previous'> : never;
async function append(c: Tx, list: Event[], data: Unsigned<Payload>) {
  if (!keys) throw unavailable();
  const last = list.at(-1);
  const at = new Date((await c.query('SELECT clock_timestamp() AS t')).rows[0].t).toISOString();
  if (last && at < last.payload.at) throw invalid();
  const payload: Payload = { ...data, format, at, previous: last ? hash(last) : null };
  const event = { payload, keyId: keys.keyId, signature: sign(null, Buffer.from(canonicalJson(payload)), keys.privateKey).toString('base64url') };
  await c.query('INSERT INTO message_receipt_events(receipt_id, step, event) VALUES ($1,$2,$3)', [payload.id, list.length + 1, JSON.stringify(event)]);
  list.push(event);
}

async function readChain(c: Tx, row: ReceiptRef): Promise<Event[]> {
  const { rows } = await c.query('SELECT step, event FROM message_receipt_events WHERE receipt_id = $1 ORDER BY step', [row.id]);
  if (!keys || !rows.length || rows.length > 3) throw invalid();
  const list: Event[] = [];
  for (const { step, event } of rows) {
    const { payload: p, signature, keyId } = event as Event;
    const prev = list.at(-1);
    if (step !== list.length + 1 || keyId !== keys.keyId || p.format !== format || p.id !== row.id ||
      !verify(null, Buffer.from(canonicalJson(p)), keys.publicKey, Buffer.from(signature, 'base64url')) ||
      p.previous !== (prev ? hash(prev) : null) || (prev && p.at < prev.payload.at)) throw invalid();
    if (step === 1) {
      if (p.type !== 'sent' || p.actor.id !== row.sender_id || p.recipient.id !== row.recipient_id ||
        p.messageId !== row.message_id || p.sourceMessageId !== row.source_message_id ||
        p.conversationId !== row.conversation_id || p.sha256 !== sha(p.text)) throw invalid();
    } else if (p.actor.id !== row.recipient_id || (step === 2 ? p.type !== 'opened' : !['accepted', 'declined'].includes(p.type))) throw invalid();
    list.push(event);
  }
  return list;
}

function sentEvent(events: Event[]) {
  const p = events[0]?.payload;
  if (p?.type !== 'sent') throw invalid();
  return p;
}

async function direct(c: Tx, cid: string, uid: string, other: string, write: boolean) {
  const acc = await conversationAccess(c, uid, cid, write ? 'post' : 'read', true);
  if (acc.kind !== 'direct' || acc.oversight || uid === other) throw notFound('Constancia');
  return acc;
}

async function parties(c: Tx, cid: string, uid: string, other: string) {
  const { rows } = await c.query(
    `SELECT u.id, u.name, u.kind, u.disabled_at, cm.history_from_seq FROM conversation_memberships cm
     JOIN users u ON u.id=cm.user_id JOIN conversations conv ON conv.id=cm.conversation_id
     WHERE cm.conversation_id=$1 AND cm.removed_at IS NULL AND conv.parent_conversation_id IS NULL
       AND conv.derive_kind IS NULL FOR SHARE OF cm, u`, [cid]);
  if (rows.length !== 2 || !rows.some((u) => u.id === uid) || !rows.some((u) => u.id === other) ||
    rows.some((u) => u.disabled_at || u.kind !== 'human')) throw notFound('Constancia');
  if (!receiptsEnabled(other)) throw unavailable();
  return rows;
}

async function load(c: Tx, uid: string, id: string, mode: 'open' | 'read' | 'decide') {
  const { rows: [row] } = await c.query<ReceiptRef>(
    'SELECT * FROM message_receipts WHERE id=$1 AND (sender_id=$2 OR recipient_id=$2)', [id, uid]);
  if (!row) throw notFound('Constancia');
  const recipient = uid === row.recipient_id;
  if (mode === 'decide' && !recipient) throw forbidden('Solo puede decidir el destinatario.');
  // El bloqueo de la conversación serializa la primera apertura y las decisiones concurrentes.
  const other = recipient ? row.sender_id : row.recipient_id;
  const access = await direct(c, row.conversation_id, uid, other, mode === 'decide');
  const { rows: [card] } = await c.query(
    "SELECT seq FROM messages WHERE id=$1 AND conversation_id=$2 AND deleted_at IS NULL AND kind='system'", [row.message_id, row.conversation_id]);
  if (!card || access.historyFromSeq >= card.seq) throw notFound('Constancia');
  const list = await readChain(c, row);
  // Una decisión ya firmada sigue disponible para quien conserva acceso al chat
  // aunque la otra cuenta se haya dado de baja. No se puede reabrir la decisión.
  if (list.length === 3 && mode !== 'decide') return list;
  await parties(c, row.conversation_id, uid, other);
  if (recipient && list.length === 1) {
    if (mode !== 'open') throw conflict('Abre primero la solicitud de constancia.');
    await append(c, list, { id, type: 'opened', actor: sentEvent(list).recipient });
  }
  return list;
}

async function create(c: Tx, uid: string, input: z.infer<typeof createInput>) {
  const { conversationId, recipientId, sourceMessageId, clientMessageId, text } = input;
  await direct(c, conversationId, uid, recipientId, true);
  const people = await parties(c, conversationId, uid, recipientId);
  const { rows: [existing] } = await c.query<ReceiptRef>(
    'SELECT * FROM message_receipts WHERE sender_id=$1 AND (request_id=$2 OR source_message_id=$3) ORDER BY (request_id=$2) DESC',
    [uid, clientMessageId, sourceMessageId]);
  if (existing) {
    if (existing.conversation_id !== conversationId || existing.source_message_id !== sourceMessageId || existing.recipient_id !== recipientId) throw conflict('Solicitud reutilizada.');
    const list = await load(c, uid, existing.id, 'read');
    if (sentEvent(list).text !== text) throw conflict('El mensaje ya tiene una constancia sobre otro texto.');
    return list;
  }
  const { rows: [source] } = await c.query(
    `SELECT * FROM messages WHERE id=$1 AND conversation_id=$2 AND author_id=$3 AND kind='text'
       AND deleted_at IS NULL AND NOT view_once AND display_body IS NULL AND forwarded IS NULL
       AND merged_from_conversation_id IS NULL AND source_channel='tiecoms' FOR SHARE`, [sourceMessageId, conversationId, uid]);
  if (!source || source.attachments?.length || people.some((u) => u.history_from_seq >= source.seq)) throw badRequest('Selecciona un mensaje de texto propio y visible para ambos.');
  if (source.body !== text) throw conflict('El mensaje cambió. Revisa de nuevo su contenido.');
  const id = randomUUID();
  const message = await appendMessage(c, { conversationId, authorId: uid, kind: 'system',
    body: JSON.stringify({ k: 'receipt.sent', id }), replyTo: sourceMessageId });
  await c.query(
    `INSERT INTO message_receipts (id,conversation_id,sender_id,recipient_id,source_message_id,message_id,request_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`, [id, conversationId, uid, recipientId, sourceMessageId, message.id, clientMessageId]);
  const list: Event[] = [];
  const who = (user: string) => ({ id: user, name: people.find((u) => u.id === user).name });
  await append(c, list, { id, type: 'sent', actor: who(uid), recipient: who(recipientId), messageId: message.id,
    conversationId, sourceMessageId, sourceCreatedAt: new Date(source.created_at).toISOString(), text, sha256: sha(text) });
  return list;
}

function intentFor(list: Event[], request: Decision) {
  const sent = sentEvent(list);
  if (list.length !== 2) throw conflict('Ya se registró una decisión.');
  if (request.sha256 !== sent.sha256) throw conflict('El texto revisado no coincide.');
  const { sha256, consent, decision, location, timeZone } = request;
  return { id: sent.id, conversationId: sent.conversationId, messageId: sent.messageId, sourceMessageId: sent.sourceMessageId,
    senderId: sent.actor.id, recipientId: sent.recipient.id, sha256, decision, consent, statement: statement[decision],
    timeZone, location, previous: hash(list[1]) };
}

async function view(list: Event[], req: FastifyRequest): Promise<ReceiptView> {
  const sent = sentEvent(list);
  const last = list[2]?.payload;
  const decision = last?.type === 'accepted' || last?.type === 'declined' ? last : null;
  return {
    id: sent.id, conversationId: sent.conversationId, messageId: sent.messageId, sourceMessageId: sent.sourceMessageId,
    sender: sent.actor, recipient: sent.recipient, text: sent.text, sha256: sent.sha256,
    sourceCreatedAt: sent.sourceCreatedAt, sentAt: sent.at, openedAt: list[1]?.payload.at ?? null, decidedAt: decision?.at ?? null,
    decision: decision?.type ?? null, location: decision?.intent.location ?? null, timeZone: decision?.intent.timeZone ?? null,
    keys: await keyStatus(req.userId, req.sessionId),
  };
}

const idOf = (req: FastifyRequest) => z.object({ id: z.uuid() }).parse(req.params).id;
export async function receiptRoutes(app: FastifyInstance) {
  app.addHook('onRequest', async (req, reply) => {
    reply.header('cache-control', 'private, no-store').header('x-content-type-options', 'nosniff');
    if (!receiptsEnabled(req.userId)) throw unavailable();
  });
  const limit = (max: number) => ({ config: { rateLimit: { max, timeWindow: '1 minute',
    hook: 'preHandler' as const, keyGenerator: (req: FastifyRequest) => req.userId } } });
  app.get('/key.pem', async (_req, reply) => reply.type('application/x-pem-file')
    .header('content-disposition', 'attachment; filename="chaggu-receipts.pem"')
    .send(keys!.publicKey.export({ format: 'pem', type: 'spki' })));
  app.post('/keys/options', limit(5), async (req) => {
    const { password } = z.strictObject({ password: z.string().max(512).optional() }).parse(req.body);
    return registerOptions(req.userId, req.sessionId, password);
  });
  app.post('/keys/register', limit(5), async (req) =>
    registerFinish(req.userId, req.sessionId, z.strictObject({ response }).parse(req.body).response));
  app.post('/', limit(10), async (req) => {
    const input = createInput.parse(req.body);
    return view(await tx((c) => create(c, req.userId, input)), req);
  });
  app.get('/:id', async (req) => view(await tx((c) => load(c, req.userId, idOf(req), 'read')), req));
  app.post('/:id/open', limit(30), async (req) => view(await tx((c) => load(c, req.userId, idOf(req), 'open')), req));
  app.get('/:id/evidence', async (req, reply) => {
    const id = idOf(req);
    const events = await tx((c) => load(c, req.userId, id, 'read'));
    return reply.header('content-disposition', 'attachment; filename="chaggu-' + id + '.json"')
      .type('application/json').send(canonicalJson({ format, events }));
  });
  app.post('/:id/options', limit(10), async (req) => {
    const input = decisionInput.parse(req.body);
    const events = await tx((c) => load(c, req.userId, idOf(req), 'decide'));
    return assertionOptions(req.userId, req.sessionId, hash(intentFor(events, input)));
  });
  app.post('/:id/decide', limit(10), async (req) => {
    const input = decisionInput.extend({ response }).parse(req.body);
    const id = idOf(req);
    const list = await tx(async (c) => {
      const events = await load(c, req.userId, id, 'decide');
      const intent = intentFor(events, input);
      const proof = await verifyAssertion(c, req.userId, req.sessionId, hash(intent), input.response);
      const message = await appendMessage(c, { conversationId: intent.conversationId, authorId: req.userId, kind: 'system',
        body: JSON.stringify({ k: 'receipt.decided', id }), replyTo: intent.messageId });
      await append(c, events, { type: input.decision, id, actor: sentEvent(events).recipient, intent, proof, messageId: message.id });
      return events;
    });
    return view(list, req);
  });
}
