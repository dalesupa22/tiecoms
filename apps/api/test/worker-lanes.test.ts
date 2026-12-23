/**
 * Un enlace a un sitio que contesta a gotas no deja a los demás sin notificaciones (CH125 · worker.ts). Necesita la base (DATABASE_URL),
 * el API (API_URL) y su worker, los tres con PREVIEW_ALLOW_LOCAL=true para poder leer un sitio de este mismo equipo.
 */
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { expect, it } from 'vitest';

const API = process.env.API_URL ?? 'http://localhost:3020', DB = process.env.DATABASE_URL ?? '';

it.runIf(process.env.PREVIEW_ALLOW_LOCAL === 'true' && /@(localhost|127\.0\.0\.1)[:/]/.test(DB))('los avisos salen mientras la vista previa espera', async () => {
  const db = new pg.Client({ connectionString: DB });
  await db.connect();
  // Un byte cada 200 ms: nunca se calla y nunca termina.
  const site = createServer((_, res) => { res.setHeader('content-type', 'text/html'); const t = setInterval(() => res.write('a'), 200); res.on('close', () => clearInterval(t)); });
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', r));
  const post = async (path: string, body: object, token = '') => (await fetch(`${API}/api/v1${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body),
  })).json() as Promise<any>;
  const job = async (id: string) => (await db.query('SELECT attempts, last_error, locked_until > now() AS working, done_at FROM jobs WHERE id = $1', [id])).rows[0];
  try {
    const me = await post('/auth/signup', { name: 'Ana Gota', orgName: 'Gota SAS', email: `gota.${randomUUID().slice(0, 8)}@example.com`, password: 'clave-segura-123', device: { deviceId: randomUUID(), name: 'vitest', platform: 'web' } });
    const { conversationId } = await post('/groups', { name: 'Gotas', target: { kind: 'org' }, memberIds: [] }, me.accessToken);
    const { message } = await post(`/conversations/${conversationId}/messages`, { clientMessageId: randomUUID(), body: `miren http://127.0.0.1:${(site.address() as AddressInfo).port}/gotas` }, me.accessToken);
    const slow = (await db.query("SELECT id FROM jobs WHERE kind = 'link.preview' AND payload->>'messageId' = $1", [message.id])).rows[0].id;
    await expect.poll(async () => (await job(slow)).working, { timeout: 8000 }).toBe(true);
    // Un tipo de aviso que no existe: el worker lo toma y anota que no sabe qué hacer. Basta para ver que ese carril sigue andando.
    const push = (await db.query("INSERT INTO jobs (kind, payload, max_attempts) VALUES ('push.prueba', '{}', 1) RETURNING id")).rows[0].id;
    await expect.poll(async () => (await job(push)).last_error, { timeout: 4000 }).toMatch(/sin handler/);
    expect((await job(slow)).done_at).toBeNull();
    // Y la vista previa tampoco se queda para siempre: se corta al llegar al plazo.
    await expect.poll(async () => (await job(slow)).working, { timeout: 16_000 }).not.toBe(true);
  } finally { site.closeAllConnections(); site.close(); await db.end(); }
}, 45_000);
