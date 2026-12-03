/**
 * Presencia de clientes (CH092): un registro por socket con su tipo (escritorio, web, móvil) y si la ventana está a la
 * vista. Sirve para que un aviso salga por un solo lado: si la app de escritorio está abierta, ella avisa y la web no
 * (ni la pestaña ni el Web Push); si la pestaña web está a la vista, ya se ve allí y no hace falta Web Push.
 * Un socket vivo renueva seen_at cada minuto; lo que no se renueva en 3 minutos ya no cuenta (caída del proceso).
 */
import { pool } from '../db.ts';

export type ClientKind = 'desktop' | 'web' | 'mobile';
/** `desktop`: hay un escritorio abierto que SÍ puede avisar (CH093); uno con las notificaciones bloqueadas no cuenta. */
export interface DevicesState { desktop: boolean; webFocused: boolean }

export const kindOf = (platform: string | null | undefined): ClientKind =>
  platform === 'macos' || platform === 'windows' ? 'desktop' : platform === 'web' ? 'web' : 'mobile';

const LIVE = "seen_at > now() - interval '3 minutes'";

/**
 * `alerts` (CH093): el cliente confirma que el sistema le deja mostrar notificaciones (permiso de macOS/Windows en el
 * escritorio). Un escritorio que no lo confirma no le quita el aviso a la web.
 */
export async function addSocket(socketId: string, sessionId: string, userId: string, kind: ClientKind, focused = false, alerts = false) {
  await pool.query(
    `INSERT INTO client_presence (socket_id, session_id, user_id, kind, focused, alerts) VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (socket_id) DO UPDATE SET focused = EXCLUDED.focused, alerts = EXCLUDED.alerts, seen_at = now()`,
    [socketId, sessionId, userId, kind, focused, alerts],
  );
}

export async function removeSocket(socketId: string) {
  await pool.query('DELETE FROM client_presence WHERE socket_id = $1', [socketId]);
}

/** Devuelve true si cambió. */
export async function setFocused(socketId: string, focused: boolean): Promise<boolean> {
  const r = await pool.query('UPDATE client_presence SET focused = $2, seen_at = now() WHERE socket_id = $1 AND focused <> $2', [socketId, focused]);
  return !!r.rowCount;
}

/** Devuelve true si cambió. */
export async function setAlerts(socketId: string, alerts: boolean): Promise<boolean> {
  const r = await pool.query('UPDATE client_presence SET alerts = $2, seen_at = now() WHERE socket_id = $1 AND alerts <> $2', [socketId, alerts]);
  return !!r.rowCount;
}

/** Latido de los sockets de este proceso y limpieza de los que quedaron de procesos caídos. */
export async function touch(socketIds: string[]) {
  if (socketIds.length) await pool.query('UPDATE client_presence SET seen_at = now() WHERE socket_id = ANY($1)', [socketIds]);
  await pool.query("DELETE FROM client_presence WHERE seen_at < now() - interval '10 minutes'");
}

export async function devicesState(userId: string): Promise<DevicesState> {
  const { rows } = await pool.query(
    `SELECT bool_or(kind = 'desktop' AND alerts) AS desktop, bool_or(kind = 'web' AND focused) AS web_focused
       FROM client_presence WHERE user_id = $1 AND ${LIVE}`,
    [userId],
  );
  return { desktop: !!rows[0]?.desktop, webFocused: !!rows[0]?.web_focused };
}

/**
 * Personas a las que NO se manda Web Push: tienen un escritorio abierto que puede mostrar notificaciones, o una
 * pestaña de chaggu a la vista.
 */
export async function webPushQuiet(userIds: string[]): Promise<Set<string>> {
  if (!userIds.length) return new Set();
  const { rows } = await pool.query(
    `SELECT DISTINCT user_id FROM client_presence
      WHERE user_id = ANY($1) AND ${LIVE} AND ((kind = 'desktop' AND alerts) OR (kind = 'web' AND focused))`,
    [userIds],
  );
  return new Set(rows.map((r) => r.user_id as string));
}
