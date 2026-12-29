-- CH140: Microsoft Teams como un canal más de lo hablado con una persona o un grupo (docs/TEAMS.md).
-- Los chats y los mensajes NO se guardan: se leen en vivo de Microsoft Graph con la cuenta de cada quien. Aquí quedan los permisos
-- (cifrados), la conexión a medias, de un solo uso, y qué chat de Teams va con qué chat de chaggu.

CREATE TABLE teams_flows (
  state_hash      bytea PRIMARY KEY,
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  verifier        text NOT NULL,
  platform        text NOT NULL,
  native_scheme   text,
  proof_challenge text NOT NULL,
  expires_at      timestamptz NOT NULL
);
CREATE INDEX teams_flows_user ON teams_flows(user_id);

CREATE TABLE teams_confirmations (
  receipt_hash    bytea PRIMARY KEY,
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  proof_challenge text NOT NULL,
  tokens_enc      bytea NOT NULL,
  expires_at      timestamptz NOT NULL
);

-- Una cuenta de trabajo por persona.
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
  status            text NOT NULL DEFAULT 'active' CHECK (status IN ('active','reconnect')),
  generation        uuid NOT NULL DEFAULT gen_random_uuid(),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

-- Qué chats de mi Teams van con un chat de chaggu, o cuáles quité de los que salen solos. Privado de user_id, como wa_chat_links.
CREATE TABLE teams_chat_links (
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  chat_id         text NOT NULL CHECK (char_length(chat_id) <= 320),
  state           text NOT NULL CHECK (state IN ('linked','hidden')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, conversation_id, chat_id)
);
