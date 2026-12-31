-- Receiving a message must not refresh the timestamp of the group roster.
ALTER TABLE wa_chats ADD COLUMN members_verified_at timestamptz;

-- One short-lived, reauthorized request per physical message. Neither keys
-- nor bearer credentials, filenames, message bodies or file bytes live here.
CREATE TABLE mcp_wa_media_requests (
  ticket uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL,
  chat_jid text NOT NULL,
  message_id text NOT NULL,
  token_id uuid NOT NULL REFERENCES mcp_tokens(id) ON DELETE CASCADE,
  chat_ref text NOT NULL,
  message_ref text NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (account_id,chat_jid,message_id) REFERENCES wa_messages(account_id,chat_jid,id) ON DELETE CASCADE ON UPDATE CASCADE,
  UNIQUE(account_id,chat_jid,message_id)
);
CREATE INDEX mcp_wa_media_account ON mcp_wa_media_requests(account_id,requested_at);
CREATE INDEX mcp_wa_media_token ON mcp_wa_media_requests(token_id);
