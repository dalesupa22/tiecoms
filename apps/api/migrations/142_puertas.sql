-- migrate:no-transaction
-- CH125 Cerrar las puertas que quedaban abiertas al sacar a alguien o suspenderlo (docs/CH125-PUERTAS.md).
-- removed_by: quién sacó a la persona del chat (ella misma si se fue). Una invitación vieja no la vuelve a meter si la sacó otra persona.
-- renewed_at: cuándo se reenvió la invitación; reenviarla es volver a invitar.
-- Va sin transacción para no tener la tabla tomada mientras se llena, y todo se puede repetir. El API anterior no usa estas columnas: puede
-- seguir corriendo a la vez y se puede volver a él. Lo que él saque o sume mientras tanto queda sin anotar: por eso se repite entera cuando para.
-- Mientras espera por la tabla, todos esperan detrás. El API se rinde a los 5 s: esto se rinde antes, sin dejar nada a medias, y se vuelve a correr.
SET lock_timeout = '2s';
ALTER TABLE conversation_memberships ADD COLUMN IF NOT EXISTS removed_by uuid REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE invitations ADD COLUMN IF NOT EXISTS renewed_at timestamptz;
ALTER TABLE org_invitations ADD COLUMN IF NOT EXISTS renewed_at timestamptz;
-- El índice del final, si una corrida anterior se cortó mientras lo hacía: así no sirve, y con ese nombre ya no se vuelve a crear.
DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('audit_events_keys') AND NOT indisvalid) THEN DROP INDEX audit_events_keys; END IF; END $$;
RESET lock_timeout;
-- Quienes salieron antes: lo dice la última salida que quedó en la auditoría (guarda 24 meses).
UPDATE conversation_memberships m SET removed_by = a.actor_id
  FROM (SELECT DISTINCT ON (target_id, meta->>'targetId') target_id, meta->>'targetId' AS user_id, actor_id, created_at FROM audit_events
         WHERE action = 'conversation.member_removed' AND actor_id IS NOT NULL ORDER BY target_id, meta->>'targetId', id DESC) a
 WHERE m.conversation_id = a.target_id AND m.user_id::text = a.user_id AND m.removed_at IS NOT NULL AND a.created_at >= m.removed_at
   AND m.removed_by IS DISTINCT FROM a.actor_id;
-- Quien está adentro no tiene quién la haya sacado: el API anterior la vuelve a sumar sin borrarlo.
UPDATE conversation_memberships SET removed_by = NULL WHERE removed_at IS NULL AND removed_by IS NOT NULL;
-- Quién sacó de último cada clave y cada llave de agente: se busca al sacar o suspender a alguien, con el chat tomado (leaving.ts).
CREATE INDEX CONCURRENTLY IF NOT EXISTS audit_events_keys ON audit_events (target_id, id DESC)
  WHERE action IN ('integration.created','integration.token_rotated','agent.created','agent.token_rotated');
