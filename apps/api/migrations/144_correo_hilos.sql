-- CH140: lo hablado con una persona, un grupo o una empresa por correo y por WhatsApp (docs/CORREO.md › Hilos como chat, docs/WHATSAPP.md).
-- Los hilos de correo NO se guardan: se leen en vivo del buzón. Aquí queda solo de quién es cada dirección y qué va con qué grupo.

-- Varias cuentas del mismo proveedor por persona. Los clientes que no mandan cuenta usan la más antigua.
ALTER TABLE mail_connections ADD COLUMN id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE mail_connections DROP CONSTRAINT mail_connections_pkey;
ALTER TABLE mail_connections ADD PRIMARY KEY (id);
CREATE UNIQUE INDEX mail_connections_account ON mail_connections(user_id, provider, lower(COALESCE(account_email, '')));

-- La libreta privada de cada quien: a qué correos y a qué números de WhatsApp responde alguien (puede tener varios). Chaggu nunca le
-- dice a nadie el correo ni el número de otra persona: lo que hay aquí lo escribió user_id o salió de su propio buzón o su WhatsApp.
CREATE TABLE contact_addresses (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  person_id  uuid REFERENCES users(id) ON DELETE CASCADE,
  -- Quien no está en chaggu: la dirección por la que se le conoce, m:<correo> o w:<número>. Cuando se sabe quién es, pasa a person_id.
  outside    text CHECK (outside ~ '^[mw]:' AND outside = lower(outside) AND char_length(outside) <= 260),
  channel    text NOT NULL CHECK (channel IN ('mail','whatsapp','teams')),
  -- El correo, el número con indicativo y solo dígitos (573001234567) o, en Teams, el id de su cuenta de Microsoft.
  address    text NOT NULL CHECK (address = lower(address) AND char_length(address) <= 254 AND (channel <> 'whatsapp' OR address ~ '^[1-9][0-9]{7,14}$')),
  label      text NOT NULL DEFAULT 'work' CHECK (label IN ('work','personal')),
  -- «No es él»: no se vuelve a sugerir para esa persona.
  rejected   boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, person_id, channel, address),
  CHECK ((person_id IS NULL) <> (outside IS NULL)),
  CHECK (outside IS NULL OR NOT rejected),
  CHECK (outside IS NULL OR channel <> 'teams')
);
-- Una dirección es de una sola persona: si no, no se sabría a quién pertenece un mensaje.
CREATE UNIQUE INDEX contact_addresses_owner ON contact_addresses(user_id, channel, address) WHERE NOT rejected;
CREATE INDEX contact_addresses_outside ON contact_addresses(user_id, outside) WHERE outside IS NOT NULL;

-- Hilos que alguien puso a mano en un chat, o quitó de los que salen solos. También es privado de user_id.
CREATE TABLE mail_thread_links (
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  connection_id   uuid NOT NULL REFERENCES mail_connections(id) ON DELETE CASCADE,
  thread_id       text NOT NULL CHECK (char_length(thread_id) <= 500),
  state           text NOT NULL CHECK (state IN ('linked','hidden')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, conversation_id, connection_id, thread_id)
);

-- Lo mismo con WhatsApp: qué chats de mis cuentas van con un chat de chaggu. No copia mensajes (eso es wa_chats.linked_conversation_id).
CREATE TABLE wa_chat_links (
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  account_id      uuid NOT NULL,
  jid             text NOT NULL,
  state           text NOT NULL CHECK (state IN ('linked','hidden')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, conversation_id, account_id, jid),
  FOREIGN KEY (account_id, jid) REFERENCES wa_chats(account_id, jid) ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX wa_chat_links_chat ON wa_chat_links(account_id, jid);

-- Qué grupos de mi WhatsApp son de una empresa, y qué contactos o grupos no lo son aunque se llamen como ella. Lo contesté yo y solo
-- lo veo yo. Un contacto que sí es queda en wa_contact_orgs, como desde el grupo de WhatsApp.
CREATE TABLE wa_org_marks (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  org_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  -- El jid de un grupo, o el número de un contacto.
  ref     text NOT NULL CHECK (char_length(ref) <= 120),
  state   text NOT NULL CHECK (state IN ('in','out')),
  PRIMARY KEY (user_id, org_id, ref)
);

-- «Ya está»: lo que alguien me pidió se resolvió por otro lado. Vale hasta esa fecha: si escribe algo después, vuelve a faltar.
CREATE TABLE owed_done (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel IN ('chaggu','whatsapp','teams','mail')),
  -- El directo, el chat de WhatsApp (cuenta|jid), el de Teams o el hilo de correo (cuenta|hilo).
  ref     text NOT NULL CHECK (char_length(ref) <= 600),
  until   timestamptz NOT NULL,
  PRIMARY KEY (user_id, channel, ref)
);

-- Quien ya no trabaja en su empresa, marcado por mí (y solo para mí). Cuando su empresa le cierra la cuenta no hace falta: queda en
-- organization_memberships.suspended_at. `here`: me lo preguntaron y sigue ahí; lo de antes de esa fecha no se vuelve a preguntar.
CREATE TABLE people_left (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- p:<id> (en chaggu), m:<correo> o w:<número> (si no está).
  key     text NOT NULL CHECK (key ~ '^[pmw]:' AND char_length(key) <= 260),
  -- La empresa en la que estaba al marcarlo: si se pasa a otra, la marca ya no vale.
  org_id  uuid REFERENCES organizations(id) ON DELETE CASCADE,
  state   text NOT NULL CHECK (state IN ('gone','here')),
  at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, key)
);

-- Un hilo entero llevado al chat: los mensajes tal como se vieron ese día. Lo que llegue después no se comparte solo.
ALTER TABLE shared_emails ADD COLUMN thread jsonb;
