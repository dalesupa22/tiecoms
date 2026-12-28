import type { Db } from '../db.ts';
import { forbidden } from '../errors.ts';
import type { McpCtx } from './mcp-wa.ts';

/** Never trust the authorization snapshot from a previous request or retry. Share locks serialize revocation. */
export async function currentMcpContext(db: Db, userId: string, tokenId: string, requiredScope: string, lock = true): Promise<McpCtx> {
  const r = (await db.query(`SELECT t.id, t.user_id, t.scopes, t.wa_account_ids, COALESCE(t.client_name,t.name) AS app
    FROM mcp_tokens t JOIN users u ON u.id=t.user_id WHERE t.id=$1 AND t.user_id=$2
      AND t.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at>now()) AND u.disabled_at IS NULL
      AND (t.scopes IS NULL OR $3=ANY(t.scopes)) ${lock ? 'FOR SHARE OF t,u' : ''}`, [tokenId, userId, requiredScope])).rows[0];
  if (!r) throw forbidden('La autorización MCP venció, fue revocada o ya no permite esta operación');
  return { userId: r.user_id, tokenId: r.id, scopes: r.scopes, waAccountIds: r.wa_account_ids, clientName: r.app };
}
