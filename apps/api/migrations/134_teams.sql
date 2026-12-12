-- Microsoft Teams en chaggu (docs/TEAMS.md): cada persona conecta su cuenta de trabajo.
-- Los chats y mensajes se leen en vivo de Microsoft Graph; aquí solo quedan los tokens (cifrados),
-- el vuelo OAuth de un solo uso y lo que la persona decide en chaggu (bandeja y fijados).

CREATE TABLE teams_flows (
  state_hash      bytea PRIMARY KEY,
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  verifier        text NOT NULL,
  platform        text NOT NULL,
  native_scheme   text,
  proof_challenge text NOT NULL,
  expires_at      timestamptz NOT NULL
);
CREATE INDEX teams_flows_user ON teams_flows (user_id);

CREATE TABLE teams_confirmations (
  receipt_hash    bytea PRIMARY KEY,
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  proof_challenge text NOT NULL,
  tokens_enc      bytea NOT NULL,
  expires_at      timestamptz NOT NULL
);

CREATE TABLE teams_connections (
  user_id           uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  ms_user_id        text NOT NULL,
  tenant_id         text,
  account_email     text,
  display_name      text,
  scopes            text NOT NULL DEFAULT '',
  access_token_enc  bytea,
  refresh_token_enc bytea,
  expires_at        timestamptz,
  status            text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'reconnect')),
  generation        uuid NOT NULL DEFAULT gen_random_uuid(),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

-- Lo que la persona decide en chaggu sobre un chat de Teams (como wa_chats.inbox_place).
CREATE TABLE teams_chat_prefs (
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  chat_id         text NOT NULL,
  title           text NOT NULL DEFAULT '',
  inbox_place     text CHECK (inbox_place IN ('groups', 'dms')),
  inbox_pinned_at timestamptz,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, chat_id)
);
