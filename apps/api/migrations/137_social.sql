-- CH125 Guardados, encuestas, confirmar recibido y respuesta obligatoria, comunidades y espacio anónimo
-- (docs/CH125-COMUNIDADES-Y-RESPUESTAS.md). Todo es aditivo: el API anterior sigue funcionando con este esquema.

-- Si algo largo tiene tomada una tabla, mejor fallar y reintentar que dejar a todos esperando.
SET LOCAL lock_timeout = '5s';
-- En el mismo orden en que escribe quien manda un mensaje: tomarlas de a una, a medida que hacen falta, se cruza con él.
LOCK TABLE conversations, conversation_memberships, messages, read_cursors IN ACCESS EXCLUSIVE MODE;

-- 1. Guardados, como los de X. Son personales: nadie más sabe qué guarda cada quien.
CREATE TABLE saved_folders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX saved_folders_name ON saved_folders (user_id, lower(name));
CREATE TABLE saved_messages (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message_id uuid NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  folder_id uuid REFERENCES saved_folders(id) ON DELETE SET NULL,
  saved_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, message_id)
);
CREATE INDEX saved_messages_recent ON saved_messages (user_id, saved_at DESC);
CREATE INDEX saved_messages_message ON saved_messages (message_id);
CREATE INDEX saved_messages_folder ON saved_messages (folder_id) WHERE folder_id IS NOT NULL;

-- 2. Lo que viaja dentro del mensaje: la encuesta y la petición de respuesta, ya resumidas (como messages.reactions).
ALTER TABLE messages ADD COLUMN poll jsonb, ADD COLUMN ask jsonb;
-- «No leído» puesto a mano: escribir en el chat deja leído lo anterior, menos esto. Se quita al leer.
ALTER TABLE read_cursors ADD COLUMN kept_unread boolean NOT NULL DEFAULT false;

-- 3. Encuestas. Una sirve a un mensaje o a una publicación anónima (post_id).
CREATE TABLE polls (
  id uuid PRIMARY KEY,
  message_id uuid UNIQUE REFERENCES messages(id) ON DELETE CASCADE,
  post_id uuid UNIQUE,
  question text NOT NULL,
  multiple boolean NOT NULL DEFAULT false,
  secret boolean NOT NULL DEFAULT false,
  closes_at timestamptz,
  closed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (message_id IS NULL OR post_id IS NULL)
);
CREATE TABLE poll_options (
  id uuid PRIMARY KEY,
  poll_id uuid NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
  position int NOT NULL,
  text text NOT NULL,
  UNIQUE (poll_id, position)
);
CREATE TABLE poll_votes (
  poll_id uuid NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
  option_id uuid NOT NULL REFERENCES poll_options(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  voted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (poll_id, user_id, option_id)
);
CREATE INDEX poll_votes_option ON poll_votes (option_id);
-- El voto secreto: una huella de la persona y lo que eligió, cifrado con la clave del servidor (src/fingerprint.ts). Sin
-- cifrar no bastaría: al mismo tiempo que un voto queda escrito, con nombre, quién acaba de contestar.
CREATE TABLE poll_ballots (
  poll_id uuid NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
  voter_key text NOT NULL,
  sealed text NOT NULL,
  PRIMARY KEY (poll_id, voter_key)
);

-- 4. Confirmar recibido y respuesta obligatoria. message_asks: qué pidió el mensaje; message_ask_people: en qué va cada quien.
CREATE TABLE message_asks (
  message_id uuid PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  seq bigint NOT NULL,
  author_id uuid NOT NULL REFERENCES users(id),
  kind text NOT NULL CHECK (kind IN ('receipt','answer')),
  for_all boolean NOT NULL,
  -- La persona pide respuesta en todos sus mensajes de ese chat: contestar el último cubre los anteriores.
  auto boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  withdrawn_at timestamptz,
  withdrawn_by uuid REFERENCES users(id)
);
CREATE INDEX message_asks_open ON message_asks (conversation_id, author_id) WHERE withdrawn_at IS NULL;
CREATE TABLE message_ask_people (
  message_id uuid NOT NULL REFERENCES message_asks(message_id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id),
  conversation_id uuid NOT NULL,
  seen_at timestamptz,
  done_at timestamptz,
  how text CHECK (how IN ('button','reply','reaction','vote','declined')),
  reply_id uuid REFERENCES messages(id) ON DELETE SET NULL,
  -- Huella del texto con el que contestó, tal como estaba en ese momento.
  reply_sha256 bytea,
  note text CHECK (note IS NULL OR length(note) <= 300),
  PRIMARY KEY (message_id, user_id),
  CHECK ((done_at IS NULL) = (how IS NULL))
);
CREATE INDEX message_ask_people_pending ON message_ask_people (user_id, conversation_id) WHERE done_at IS NULL;
CREATE INDEX message_ask_people_unseen ON message_ask_people (user_id, conversation_id) WHERE seen_at IS NULL;

-- «Pedir siempre en este chat»: lo que se marca solo al escribir ahí.
ALTER TABLE conversation_prefs ADD COLUMN always_ask text CHECK (always_ask IN ('receipt','answer'));
-- Lo que pide un mensaje programado cuando sale.
ALTER TABLE scheduled_messages ADD COLUMN ask jsonb;

-- 5. Comunidades: un espacio con varios grupos y su grupo de avisos.
CREATE TABLE communities (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 500),
  icon text CHECK (icon IS NULL OR length(icon) <= 16),
  color text CHECK (color IS NULL OR color ~ '^#[0-9a-fA-F]{6}$'),
  avatar_file_id uuid REFERENCES files(id),
  announcements_id uuid REFERENCES conversations(id),
  join_policy text NOT NULL DEFAULT 'invite' CHECK (join_policy IN ('invite','org')),
  members_create boolean NOT NULL DEFAULT false,
  -- Palabras que no se admiten en lo anónimo, además de las de siempre.
  anon_words text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
-- everyone: todos entran solos. open: público, entra quien quiera. private: a la vista con candado, se pide entrar.
-- hidden: privado y además no aparece para quien no está.
CREATE TABLE community_groups (
  conversation_id uuid PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES communities(workspace_id) ON DELETE CASCADE,
  access text NOT NULL CHECK (access IN ('announcements','everyone','open','private','hidden')),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 200),
  position int NOT NULL DEFAULT 0,
  -- Si fue privado y se abrió, hasta dónde llegaba lo escrito: eso lo siguen viendo solo quienes ya estaban.
  open_from_seq bigint NOT NULL DEFAULT 0
);
CREATE INDEX community_groups_workspace ON community_groups (workspace_id);
CREATE UNIQUE INDEX community_groups_one_announcements ON community_groups (workspace_id) WHERE access = 'announcements';
-- Quién pide entrar a un grupo privado. Aceptar borra la fila; con un «ahora no» queda la fecha y se puede volver a pedir al otro día.
CREATE TABLE community_join_requests (
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  declined_at timestamptz,
  PRIMARY KEY (conversation_id, user_id)
);
CREATE INDEX community_join_requests_user ON community_join_requests (user_id);
-- Quién sacó a alguien (vacío, o la misma persona, si salió por su cuenta): a quien sacan no le sirven los enlaces de antes
-- y a un grupo público vuelve pidiéndolo.
ALTER TABLE conversation_memberships ADD COLUMN IF NOT EXISTS removed_by uuid REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE workspace_memberships ADD COLUMN revoked_by uuid REFERENCES users(id) ON DELETE SET NULL;
-- Cuándo se reenvió una invitación por correo: a quien sacaron antes de eso, la nueva sí le abre.
ALTER TABLE invitations ADD COLUMN IF NOT EXISTS renewed_at timestamptz;
ALTER TABLE org_invitations ADD COLUMN IF NOT EXISTS renewed_at timestamptz;
-- La sacaron de toda la comunidad y no de este grupo en particular: si la vuelven a invitar, aquí entra como cualquiera.
ALTER TABLE conversation_memberships ADD COLUMN removed_with_space boolean NOT NULL DEFAULT false;
-- Para quienes salieron antes de esta versión, quién fue está en la auditoría.
UPDATE conversation_memberships m SET removed_by = a.actor_id
  FROM (SELECT DISTINCT ON (target_id, meta->>'targetId') target_id, meta->>'targetId' AS user_id, actor_id, created_at FROM audit_events
         WHERE action = 'conversation.member_removed' AND actor_id IS NOT NULL ORDER BY target_id, meta->>'targetId', id DESC) a
 WHERE m.conversation_id = a.target_id AND m.user_id::text = a.user_id AND a.created_at >= m.removed_at AND m.removed_by IS NULL;

-- 6. Lo anónimo. Un cuarto (anon_rooms) es un grupo anónimo tipo Reddit, o los alias de un grupo normal, de una comunidad o
--    no, donde se puede escribir sin nombre (conversation_id; archivado = ya no se puede). Ninguna de estas tablas guarda quién escribió: author_key, voter_key y
--    reporter_key son huellas (HMAC) con la clave del servidor y la sal del cuarto. Con solo la base de datos no se puede
--    saber quién es, ni atar lo que alguien dice en un cuarto con lo que dice en otro.
CREATE TABLE anon_rooms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  community_id uuid REFERENCES communities(workspace_id) ON DELETE CASCADE,
  conversation_id uuid UNIQUE REFERENCES conversations(id) ON DELETE CASCADE,
  name text NOT NULL DEFAULT '' CHECK (length(name) <= 60),
  icon text CHECK (icon IS NULL OR length(icon) <= 16),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 300),
  -- Vacía en un grupo normal: ahí cada día tiene la suya (anon_days).
  salt bytea,
  seq bigint NOT NULL DEFAULT 0,
  position int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  CHECK ((conversation_id IS NULL) = (salt IS NOT NULL)),
  CHECK (conversation_id IS NOT NULL OR (community_id IS NOT NULL AND length(name) >= 2))
);
CREATE INDEX anon_rooms_community ON anon_rooms (community_id) WHERE archived_at IS NULL AND conversation_id IS NULL;
-- En un grupo normal el alias cambia cada día, cada uno con su sal: lo de ayer no se puede juntar con lo de hoy. A los 7
-- días la sal se borra, y desde ahí nadie puede saber de quién era un alias, tampoco con la clave del servidor.
CREATE TABLE anon_days (
  room_id uuid NOT NULL REFERENCES anon_rooms(id) ON DELETE CASCADE,
  day date NOT NULL,
  salt bytea NOT NULL,
  PRIMARY KEY (room_id, day)
);
CREATE TABLE anon_aliases (
  id uuid PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES anon_rooms(id) ON DELETE CASCADE,
  -- Vacío: alias fijo de un grupo anónimo.
  day date,
  author_key text NOT NULL,
  code text NOT NULL,
  UNIQUE (room_id, author_key),
  UNIQUE NULLS NOT DISTINCT (room_id, day, code)
);
CREATE TABLE anon_posts (
  id uuid PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES anon_rooms(id) ON DELETE CASCADE,
  seq bigint NOT NULL,
  author_key text NOT NULL,
  alias_id uuid NOT NULL REFERENCES anon_aliases(id) ON DELETE CASCADE,
  title text NOT NULL,
  body text NOT NULL DEFAULT '',
  tag text CHECK (tag IN ('question','idea','concern','thanks')),
  created_at timestamptz NOT NULL DEFAULT now(),
  edited_at timestamptz,
  removed_at timestamptz,
  removed_by text CHECK (removed_by IN ('author','moderator')),
  pinned_at timestamptz,
  locked_at timestamptz,
  score int NOT NULL DEFAULT 0,
  comment_count int NOT NULL DEFAULT 0,
  UNIQUE (room_id, seq)
);
CREATE INDEX anon_posts_new ON anon_posts (room_id, created_at DESC);
CREATE TABLE anon_comments (
  id uuid PRIMARY KEY,
  post_id uuid NOT NULL REFERENCES anon_posts(id) ON DELETE CASCADE,
  parent_id uuid REFERENCES anon_comments(id) ON DELETE CASCADE,
  author_key text NOT NULL,
  alias_id uuid NOT NULL REFERENCES anon_aliases(id) ON DELETE CASCADE,
  op boolean NOT NULL DEFAULT false,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  edited_at timestamptz,
  removed_at timestamptz,
  removed_by text CHECK (removed_by IN ('author','moderator')),
  score int NOT NULL DEFAULT 0
);
CREATE INDEX anon_comments_post ON anon_comments (post_id, created_at);
CREATE TABLE anon_votes (
  target_id uuid NOT NULL,
  voter_key text NOT NULL,
  value smallint NOT NULL CHECK (value IN (-1, 1)),
  PRIMARY KEY (target_id, voter_key)
);
CREATE TABLE anon_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id uuid NOT NULL REFERENCES anon_rooms(id) ON DELETE CASCADE,
  post_id uuid NOT NULL REFERENCES anon_posts(id) ON DELETE CASCADE,
  comment_id uuid REFERENCES anon_comments(id) ON DELETE CASCADE,
  reporter_key text NOT NULL,
  reason text NOT NULL CHECK (length(reason) <= 500),
  -- Lo que decía al reportarlo: quien lo escribió puede borrarlo, y así no se salva de que lo revisen. Se quita al resolverlo.
  excerpt text,
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);
CREATE UNIQUE INDEX anon_reports_once ON anon_reports (COALESCE(comment_id, post_id), reporter_key);
CREATE INDEX anon_reports_open ON anon_reports (room_id) WHERE resolved_at IS NULL;
-- Silenciar sin saber a quién: por la huella. post_id: el alias valía solo en esa publicación. day: solo ese día.
CREATE TABLE anon_mutes (
  room_id uuid NOT NULL REFERENCES anon_rooms(id) ON DELETE CASCADE,
  author_key text NOT NULL,
  post_id uuid,
  day date,
  until timestamptz NOT NULL,
  PRIMARY KEY (room_id, author_key)
);
-- Hasta dónde leyó cada quien (para «3 nuevas»), por su huella y sin hora.
CREATE TABLE anon_seen (
  room_id uuid NOT NULL REFERENCES anon_rooms(id) ON DELETE CASCADE,
  reader_key text NOT NULL,
  last_seq bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (room_id, reader_key)
);

-- Mensajes anónimos en un grupo: el autor es siempre esta cuenta, la misma para todas las personas, y el alias va aparte.
INSERT INTO users (id, kind, name) VALUES ('0a9a9a9a-0000-4000-8000-0000000000a0', 'agent', 'Anónimo') ON CONFLICT (id) DO NOTHING;
ALTER TABLE messages ADD COLUMN anon jsonb;

-- 7. Alta de mensajes: la misma de 085 más p_extra (encuesta, petición de respuesta y alias). Se quita la anterior para no dejar dos
--    con el mismo nombre; el API anterior, que la llama con 15 valores, sigue entrando a esta.
DROP FUNCTION tiecoms_append_message(uuid, uuid, text, text, text, uuid, uuid, jsonb, jsonb, bytea, jsonb, uuid, jsonb, text, text);
CREATE FUNCTION tiecoms_append_message(
  p_conv uuid, p_author uuid, p_client_id text, p_kind text, p_body text, p_reply uuid, p_merged uuid, p_forwarded jsonb,
  p_attachments jsonb DEFAULT NULL, p_hash bytea DEFAULT NULL, p_mentions jsonb DEFAULT NULL, p_topic uuid DEFAULT NULL,
  p_refs jsonb DEFAULT NULL, p_view_once_body text DEFAULT NULL, p_display_body text DEFAULT NULL, p_extra jsonb DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_seq bigint; v_read_revision bigint; v_eseq bigint; v_id uuid; v_at timestamptz; v_dto jsonb; v_event jsonb; v_once boolean := p_view_once_body IS NOT NULL;
BEGIN
  UPDATE conversations
     SET last_message_seq = last_message_seq + 1, last_event_seq = last_event_seq + 1, last_message_at = now()
   WHERE id = p_conv
   RETURNING last_message_seq, last_event_seq INTO v_seq, v_eseq;
  IF v_seq IS NULL THEN RAISE EXCEPTION 'conversation % not found', p_conv USING ERRCODE = 'P0002'; END IF;

  INSERT INTO messages (conversation_id, seq, author_id, client_message_id, kind, body, body_sha256, reply_to, merged_from_conversation_id, forwarded, attachments, mentions, topic_id, topic_by, refs, view_once, view_once_body, display_body, poll, ask, anon)
  VALUES (p_conv, v_seq, p_author, p_client_id, p_kind, p_body, COALESCE(p_hash, sha256(convert_to(p_body, 'UTF8'))), p_reply, p_merged, p_forwarded, p_attachments, p_mentions, p_topic, CASE WHEN p_topic IS NULL THEN NULL ELSE p_author END, p_refs, v_once, p_view_once_body, p_display_body,
          p_extra->'poll', p_extra->'ask', p_extra->'anon')
  RETURNING id, created_at INTO v_id, v_at;

  v_dto := jsonb_build_object(
    -- En uno anónimo no viaja: la forma de ese id dice desde qué aplicación se escribió.
    'id', v_id, 'conversationId', p_conv, 'seq', v_seq, 'authorId', p_author, 'clientMessageId', CASE WHEN p_extra ? 'anon' THEN NULL ELSE p_client_id END,
    'kind', p_kind, 'body', p_body, 'replyTo', p_reply, 'mergedFrom', p_merged, 'forwarded', p_forwarded,
    'attachments', COALESCE(p_attachments, '[]'::jsonb), 'mentions', COALESCE(p_mentions, '[]'::jsonb),
    'topicId', p_topic, 'topicBy', CASE WHEN p_topic IS NULL THEN NULL ELSE p_author END,
    'createdAt', to_char(v_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'editedAt', NULL, 'deletedAt', NULL);
  IF NOT v_once AND p_display_body IS NOT NULL THEN v_dto := v_dto || jsonb_build_object('displayBody',p_display_body); END IF;
  IF p_refs IS NOT NULL THEN v_dto := v_dto || jsonb_build_object('refs', p_refs); END IF;
  IF v_once THEN v_dto := v_dto || jsonb_build_object('viewOnce', true, 'viewOnceState', 'unopened', 'openedBy', '[]'::jsonb); END IF;
  IF p_extra IS NOT NULL THEN v_dto := v_dto || p_extra; END IF;
  v_event := jsonb_build_object('type', 'message.created', 'conversationId', p_conv, 'eventSeq', v_eseq, 'message', v_dto);

  INSERT INTO conversation_events (conversation_id, event_seq, type, message_id, payload)
  VALUES (p_conv, v_eseq, 'message.created', v_id, v_event);

  INSERT INTO read_cursors (conversation_id, user_id, last_read_seq, revision)
  SELECT p_conv, p_author, v_seq, 1
    FROM conversation_memberships cm
    LEFT JOIN read_cursors rc ON rc.conversation_id = cm.conversation_id AND rc.user_id = cm.user_id
   WHERE cm.conversation_id = p_conv AND cm.user_id = p_author AND cm.removed_at IS NULL
     AND GREATEST(COALESCE(rc.last_read_seq, 0), cm.history_from_seq) >= v_seq - 1
  ON CONFLICT (conversation_id, user_id)
  DO UPDATE SET last_read_seq = GREATEST(read_cursors.last_read_seq, EXCLUDED.last_read_seq), revision = read_cursors.revision + 1, updated_at = now()
    WHERE GREATEST(read_cursors.last_read_seq, COALESCE((
      SELECT cm.history_from_seq FROM conversation_memberships cm
       WHERE cm.conversation_id = p_conv AND cm.user_id = p_author AND cm.removed_at IS NULL
    ), 0)) >= EXCLUDED.last_read_seq - 1
  RETURNING revision INTO v_read_revision;

  -- The author's automatic read is a real cursor mutation: version it before
  -- delivering the message so late HTTP read ACKs cannot undo the new cursor.
  IF v_read_revision IS NOT NULL THEN
    INSERT INTO outbox (topic, payload) VALUES ('account.event', jsonb_build_object(
      'userIds', jsonb_build_array(p_author),
      'event', jsonb_build_object('type', 'read.updated', 'conversationId', p_conv,
        'seq', v_seq, 'readRevision', v_read_revision)));
  END IF;

  INSERT INTO outbox (topic, payload) VALUES ('conv.event', v_event);
  PERFORM pg_notify('tiecoms_outbox', '');
  RETURN v_dto;
END $$;
