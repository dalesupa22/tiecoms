-- Credenciales dedicadas a la aceptación de mensajes. La clave privada no llega a Chaggu.
CREATE TABLE receipt_passkeys (
  credential_id text PRIMARY KEY CHECK (length(credential_id) BETWEEN 1 AND 1364),
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rp_id         text NOT NULL,
  public_key    bytea NOT NULL,
  counter       bigint NOT NULL CHECK (counter BETWEEN 0 AND 4294967295),
  device_type   text NOT NULL CHECK (device_type IN ('singleDevice', 'multiDevice')),
  backed_up     boolean NOT NULL,
  enrolled_by   text NOT NULL CHECK (enrolled_by IN ('login', 'password')),
  created_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_used_at  timestamptz,
  revoked_at    timestamptz
);
CREATE INDEX receipt_passkeys_owner ON receipt_passkeys(user_id, rp_id) WHERE revoked_at IS NULL;

-- El reto se consume junto con la operación. Las sesiones revocadas o vencidas se rechazan también al cerrar.
CREATE TABLE receipt_passkey_challenges (
  challenge text PRIMARY KEY CHECK (length(challenge) = 43),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id uuid NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  origin text NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('login', 'password', 'assert')),
  digest text,
  nonce text,
  allowed_ids text[],
  expires_at timestamptz NOT NULL DEFAULT (clock_timestamp() + interval '5 minutes'),
  CHECK (CASE WHEN purpose = 'assert'
    THEN digest IS NOT NULL AND digest ~ '^[0-9a-f]{64}$' AND nonce IS NOT NULL AND length(nonce) = 43
      AND allowed_ids IS NOT NULL AND cardinality(allowed_ids) > 0
    ELSE digest IS NULL AND nonce IS NULL AND allowed_ids IS NULL END)
);
CREATE INDEX receipt_passkey_expiry ON receipt_passkey_challenges(expires_at);
CREATE INDEX receipt_passkey_sessions ON receipt_passkey_challenges(session_id);

-- La baja de una cuenta anonimiza users en vez de borrar su fila. No reutilizar llaves tras una reactivación.
CREATE FUNCTION revoke_disabled_receipt_passkeys() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE receipt_passkeys SET revoked_at = clock_timestamp()
    WHERE user_id = NEW.id AND revoked_at IS NULL;
  DELETE FROM receipt_passkey_challenges WHERE user_id = NEW.id;
  RETURN NEW;
END $$;
CREATE TRIGGER revoke_disabled_receipt_passkeys AFTER UPDATE OF disabled_at ON users
  FOR EACH ROW WHEN (OLD.disabled_at IS NULL AND NEW.disabled_at IS NOT NULL)
  EXECUTE FUNCTION revoke_disabled_receipt_passkeys();
