/**
 * Rotación del refresh token sin base de datos (tabla `sessions` simulada en memoria).
 *   npx vitest run test/auth-refresh-rotation.test.ts
 * Caso real: dos pestañas (o la app y su extensión, o un reintento tras un 502) presentan el mismo refresh casi a la
 * vez. Antes, el segundo recibía un tercer refresh que pisaba el vigente y el primero quedaba con uno inexistente:
 * su siguiente refresh daba 401 y la sesión «se cerraba sola».
 */
import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  session: null as null | { id: string; user_id: string; refresh_hash: Buffer; prev_refresh_hash: Buffer | null; rotated_at: Date | null; expires_at: Date; revoked_at: Date | null },
  audits: [] as string[], told: [] as string[],
}));
vi.mock('../src/config.ts', async (orig) => {
  const real = await orig<typeof import('../src/config.ts')>().catch(() => null);
  return { config: { ...(real?.config ?? {}), jwtSecret: 'local-test-key', accessTtlSeconds: 900, refreshTtlDays: 60 } };
});
vi.mock('../src/db.ts', () => {
  const client = {
    async query(sql: string, args: any[] = []) {
      const s = db.session;
      if (sql.includes('FROM sessions') && sql.includes('FOR UPDATE')) {
        const h: Buffer = args[0];
        return { rows: s && (s.refresh_hash.equals(h) || s.prev_refresh_hash?.equals(h)) ? [{ ...s }] : [] };
      }
      if (sql.startsWith('UPDATE sessions SET prev_refresh_hash')) {
        Object.assign(s!, { prev_refresh_hash: args[1], refresh_hash: args[2], rotated_at: new Date() });
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith('UPDATE sessions SET revoked_at')) { s!.revoked_at = new Date(); return { rows: [], rowCount: 1 }; }
      if (sql.includes('FROM users u')) return { rows: [{ id: 'u1', name: 'Ana', email: 'ana@example.com', kind: 'human', primary_org_id: null }] };
      return { rows: [], rowCount: 1 };
    },
  };
  return {
    pool: client,
    // Como la de verdad: si algo falla adentro, se deshace todo.
    tx: async (run: (c: typeof client) => Promise<unknown>) => {
      const before = { session: db.session && { ...db.session }, audits: [...db.audits], told: [...db.told] };
      try { return await run(client); } catch (e) { Object.assign(db, before); throw e; }
    },
    audit: async (_c: unknown, _actor: unknown, action: string) => { db.audits.push(action); },
    enqueueOutbox: async (_c: unknown, topic: string) => { db.told.push(topic); },
  };
});

const { refresh, ROTATION_GRACE_MS } = await import('../src/modules/auth.ts');
const sha = (t: string) => createHash('sha256').update(t).digest();

beforeEach(() => {
  db.audits = []; db.told = [];
  db.session = { id: 's1', user_id: 'u1', refresh_hash: sha('T0'), prev_refresh_hash: null, rotated_at: null, expires_at: new Date(Date.now() + 86_400_000), revoked_at: null };
});

describe('refresh: rotación con reintentos y pestañas simultáneas', () => {
  it('el mismo refresh presentado dos veces dentro de la ventana devuelve el mismo par y no deja huérfano a nadie', async () => {
    const a = await refresh('T0');
    const b = await refresh('T0'); // segunda pestaña / reintento tras perder la respuesta
    expect(b.refreshToken).toBe(a.refreshToken);
    expect(db.session!.refresh_hash.equals(sha(a.refreshToken!))).toBe(true);
    // Quien refrescó primero sigue pudiendo refrescar (antes: 401 → sesión cerrada).
    const c = await refresh(a.refreshToken!);
    expect(c.sessionId).toBe('s1');
    expect(db.session!.revoked_at).toBeNull();
    expect(db.audits).toContain('auth.refresh_replay');
  });

  it('fuera de la ventana, presentar el refresh ya rotado cierra la sesión (posible robo), y eso queda guardado aunque conteste 401', async () => {
    const a = await refresh('T0');
    db.session!.rotated_at = new Date(Date.now() - ROTATION_GRACE_MS - 1000);
    await expect(refresh('T0')).rejects.toMatchObject({ status: 401 });
    expect(db.session!.revoked_at).not.toBeNull();
    expect(db.audits).toContain('auth.refresh_reuse');
    // Lo que tuviera abierto se corta, y quien tenga la llave vigente también queda afuera.
    expect(db.told).toContain('session.revoke');
    await expect(refresh(a.refreshToken!)).rejects.toMatchObject({ status: 401 });
  });

  it('un refresh dos rotaciones atrás ya no existe (401 sin revocar)', async () => {
    const a = await refresh('T0');
    await refresh(a.refreshToken!);
    await expect(refresh('T0')).rejects.toMatchObject({ status: 401 });
    expect(db.session!.revoked_at).toBeNull();
  });
});
