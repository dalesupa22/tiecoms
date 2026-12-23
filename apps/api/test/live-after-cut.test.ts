/**
 * Los mensajes en vivo vuelven solos después de un corte de la base (CH125 · realtime.ts). RDS se reinicia, cambia de máquina o se
 * corta la red: el API se reconectaba y decía estar sano, pero nadie volvía a recibir un mensaje sin recargar.
 * Corta las conexiones del adaptador en la base de esta prueba (DATABASE_URL): que sea local y que nadie más la use a la vez.
 */
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { io } from 'socket.io-client';
import { expect, it } from 'vitest';

const API = process.env.API_URL ?? 'http://localhost:3020', DB = process.env.DATABASE_URL ?? '';
const post = async (path: string, body: object, token = '') => {
  const r = await fetch(`${API}/api/v1${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.9.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`, ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  expect(r.ok, `${path} ${r.status}`).toBe(true);
  return (await r.json()) as any;
};

it.runIf(/@(localhost|127\.0\.0\.1)[:/]/.test(DB))('llegan después de varios cortes seguidos', async () => {
  const db = new pg.Client({ connectionString: DB }), mail = `corte.${randomUUID().slice(0, 8)}@example.com`;
  const me = await post('/auth/signup', { name: 'Ana Corte', orgName: 'Corte SAS', email: mail, password: 'clave-segura-123', device: { deviceId: randomUUID(), name: 'vitest', platform: 'web' } });
  const { conversationId } = await post('/groups', { name: 'Corte', target: { kind: 'org' }, memberIds: [] }, me.accessToken);
  await db.connect();
  const got: string[] = [], socket = io(API, { path: '/api/socket.io', transports: ['websocket'], auth: { token: me.accessToken } });
  socket.on('conv.event', (e) => { if (e.type === 'message.created') got.push(e.message.body); });
  await new Promise<void>((resolve, reject) => { socket.on('ready', () => resolve()); socket.on('connect_error', reject); });
  try {
    for (const turn of ['antes', 'uno', 'dos', 'tres']) {
      if (turn !== 'antes') {
        expect((await db.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND application_name = 'tiecoms-sio-adapter'")).rowCount).toBeGreaterThan(0);
        // El adaptador espera entre 1 y 3 segundos antes de reconectarse.
        await new Promise((r) => setTimeout(r, 4000));
      }
      await post(`/conversations/${conversationId}/messages`, { clientMessageId: randomUUID(), body: `vuelta ${turn}` }, me.accessToken);
      await expect.poll(() => got, { timeout: 6000 }).toContain(`vuelta ${turn}`);
    }
  } finally { socket.close(); await db.end(); }
}, 60_000);
