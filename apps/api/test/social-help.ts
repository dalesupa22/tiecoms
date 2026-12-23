/** Lo que comparten las pruebas de guardados, encuestas, respuestas, comunidades y espacio anónimo. Necesitan el API (API_URL). */
import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import { io } from 'socket.io-client';
import type { AccountEvent, BootstrapDTO, ConversationDTO, ConversationEvent, MessageDTO } from '@tiecoms/contracts';

export const API = process.env.API_URL ?? 'http://localhost:3020';
export const run = randomUUID().slice(0, 8);
/** Con DATABASE_URL en una base local se mira además qué quedó guardado. */
export const localDb = !!process.env.DATABASE_URL && ['localhost', '127.0.0.1'].includes(new URL(process.env.DATABASE_URL).hostname);

// Cada petición desde una IP distinta para no chocar con los límites por minuto.
const ip = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
export async function call(path: string, opts: { method?: string; token?: string; body?: unknown } = {}) {
  const res = await fetch(`${API}/api/v1${path}`, {
    method: opts.method ?? (opts.body ? 'POST' : 'GET'),
    headers: { 'x-forwarded-for': ip(), ...(opts.body ? { 'content-type': 'application/json' } : {}), ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  return { status: res.status, json: (await res.json().catch(() => ({}))) as any };
}
export interface Actor { token: string; id: string; orgId: string; name: string }
export const mail = (name: string, domain = 'example.com') => `${name.toLowerCase().replace(/\W+/g, '')}.soc.${run}@${domain}`;
export async function signup(name: string, orgInviteToken?: string, domain?: string): Promise<Actor> {
  const r = await call('/auth/signup', { body: {
    name, ...(orgInviteToken ? { orgInviteToken } : { orgName: `${name} SAS ${run}` }), email: mail(name, domain),
    password: 'clave-segura-123', device: { deviceId: randomUUID(), name: 'vitest', platform: 'web' },
  } });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  return { token: r.json.accessToken, id: r.json.user.id, orgId: r.json.user.primaryOrgId, name };
}
export async function colleague(of: Actor, name: string): Promise<Actor> {
  const inv = await call(`/organizations/${of.orgId}/invitations`, { token: of.token, body: { email: mail(name), role: 'member' } });
  expect(inv.status).toBe(200);
  return signup(name, inv.json.token);
}
/** Llama y exige que salga bien (o con el estado que se diga). */
export async function ok<T = any>(a: Actor, path: string, body?: unknown, method?: string, status = 200): Promise<T> {
  const r = await call(path, { token: a.token, body, method });
  expect(r.status, `${method ?? (body ? 'POST' : 'GET')} ${path} → ${JSON.stringify(r.json).slice(0, 300)}`).toBe(status);
  return r.json as T;
}
export const fails = async (a: Actor, status: number, path: string, body?: unknown, method?: string) => ok(a, path, body, method, status) as Promise<{ error: { code: string; message: string; details?: any } }>;
/** Un celular que recibe avisos a cualquier hora: el descanso de noche, que viene prendido, los calla. */
export async function phone(a: Actor, token: string) {
  await ok(a, '/me/sleep', { on: false }, 'PUT');
  await ok(a, '/push/token', { provider: 'fcm', token, environment: 'production' }, 'PUT');
}
export const boot = (a: Actor) => ok<BootstrapDTO>(a, '/bootstrap');
export const chat = async (a: Actor, id: string): Promise<ConversationDTO | undefined> => (await boot(a)).conversations.find((c) => c.id === id);
/** Escribe como la app de ahora, que muestra en el chat lo que le piden. */
export const send = async (a: Actor, conv: string, body: string, extra: object = {}): Promise<MessageDTO> =>
  (await ok(a, `/conversations/${conv}/messages`, { clientMessageId: randomUUID(), body, showsAsks: true, ...extra }, 'POST', 201)).message;
export const cantSend = (a: Actor, conv: string, body: string, extra: object = {}, status = 409) => fails(a, status, `/conversations/${conv}/messages`, { clientMessageId: randomUUID(), body, showsAsks: true, ...extra });
export const messages = async (a: Actor, conv: string): Promise<MessageDTO[]> => (await ok(a, `/conversations/${conv}/messages`)).messages;
export const message = async (a: Actor, conv: string, id: string) => (await messages(a, conv)).find((m) => m.id === id)!;
export const group = async (a: Actor, name: string, members: Actor[]): Promise<string> =>
  (await ok(a, '/groups', { name, target: { kind: 'org' }, memberIds: members.map((m) => m.id) })).conversationId;
export const direct = async (a: Actor, b: Actor): Promise<string> => (await ok(a, '/directs', { userId: b.id })).id;

/** Espera a que salgan los avisos de lo que ya pasó, para mirar solo los de lo que sigue. */
export async function settled() {
  const { pool } = await import('../src/db.ts'), at = new Date();
  for (let i = 0; localDb && i < 60 && (await pool.query('SELECT 1 FROM outbox WHERE dispatched_at IS NULL AND created_at <= $1 LIMIT 1', [at])).rowCount; i++) await new Promise((r) => setTimeout(r, 50));
  await new Promise((r) => setTimeout(r, localDb ? 50 : 500));
}

/** Una app conectada: junta lo que le llega en vivo. */
export async function live(a: Actor) {
  const events: (ConversationEvent | AccountEvent)[] = [];
  const socket = io(API, { path: '/api/socket.io', transports: ['websocket'], auth: { token: a.token } });
  socket.on('conv.event', (e) => events.push(e));
  socket.on('account.event', (e) => events.push(e));
  await new Promise<void>((resolve, reject) => { socket.on('ready', () => resolve()); socket.on('connect_error', reject); });
  return {
    events, socket, close: () => socket.close(),
    /** Espera hasta que llegue uno que cumpla. */
    async wait<T = any>(match: (e: any) => boolean, ms = 4000): Promise<T> {
      const until = Date.now() + ms;
      for (;;) {
        const hit = events.find(match);
        if (hit) return hit as T;
        if (Date.now() > until) throw new Error(`no llegó el aviso; llegaron: ${events.map((e: any) => e.type).join(', ')}`);
        await new Promise((r) => setTimeout(r, 25));
      }
    },
  };
}
