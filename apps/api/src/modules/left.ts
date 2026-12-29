/**
 * Quien ya no trabaja en su empresa (CH140, docs/GRUPOS.md › Quien ya no está). chaggu lo sabe cuando su empresa le cierra la cuenta
 * (organization_memberships.suspended_at, company.ts); si no, lo marca cada quien para sí, y nadie más lo ve. Un rebote o un «ya no
 * trabajo aquí» solo hacen que la app pregunte (contracts/left.ts): aquí nada se marca solo.
 */
import type { z } from 'zod';
import { leftKeys, type LeftInput, type LeftMarkDTO } from '@tiecoms/contracts';
import { pool } from '../db.ts';
import { known } from './contact-book.ts';

export async function listLeft(userId: string): Promise<{ marks: LeftMarkDTO[] }> {
  const { rows } = await pool.query(
    `SELECT g.key, g.state, g.at FROM people_left g LEFT JOIN users u ON g.key = 'p:' || u.id
      WHERE g.user_id = $1 AND (g.key NOT LIKE 'p:%' OR (u.id IS NOT NULL AND u.primary_org_id IS NOT DISTINCT FROM g.org_id)) ORDER BY g.at DESC LIMIT 5000`, [userId]);
  return { marks: rows.map((r) => ({ key: r.key, state: r.state, at: new Date(r.at).toISOString() })) };
}
export async function setLeft(userId: string, input: z.infer<typeof LeftInput>): Promise<{ marks: LeftMarkDTO[] }> {
  const org = input.personId ? (await known(userId, input.personId)).orgId : null, keys = [...new Set(leftKeys(input))];
  if (input.state === 'none') { await pool.query('DELETE FROM people_left WHERE user_id = $1 AND key = ANY($2::text[])', [userId, keys]); return { marks: [] }; }
  // Nunca más allá de ahora: si no, taparía lo que escriba mañana.
  const { rows } = await pool.query(
    `INSERT INTO people_left (user_id, key, org_id, state, at) SELECT $1, k, $3, $4, LEAST(COALESCE($5::timestamptz, now()), now()) FROM unnest($2::text[]) k
     ON CONFLICT (user_id, key) DO UPDATE SET org_id = EXCLUDED.org_id, state = EXCLUDED.state, at = EXCLUDED.at RETURNING key, state, at`, [userId, keys, org, input.state, input.at ?? null]);
  return { marks: rows.map((r) => ({ key: r.key, state: r.state, at: new Date(r.at).toISOString() })) };
}
