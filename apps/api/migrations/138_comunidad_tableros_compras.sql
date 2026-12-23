-- CH125 Tableros y compras de una comunidad (docs/CH125-COMUNIDADES-Y-RESPUESTAS.md).
SET LOCAL lock_timeout = '5s';

-- 1. Tableros: columnas y tarjetas. Sirven de cartelera (busco y ofrezco, convocatorias, beneficios) o de trabajo en equipo.
CREATE TABLE community_boards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  community_id uuid NOT NULL REFERENCES communities(workspace_id) ON DELETE CASCADE,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  icon text CHECK (icon IS NULL OR length(icon) <= 16),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 300),
  -- Quién publica.
  posting text NOT NULL DEFAULT 'members' CHECK (posting IN ('members','admins')),
  -- Cualquiera mueve y edita las tarjetas; si no, solo quien publicó y quien administra.
  shared boolean NOT NULL DEFAULT false,
  position int NOT NULL DEFAULT 0,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz
);
CREATE INDEX community_boards_open ON community_boards (community_id, position) WHERE archived_at IS NULL;
CREATE TABLE board_columns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  board_id uuid NOT NULL REFERENCES community_boards(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
  color text CHECK (color IS NULL OR color ~ '^#[0-9a-fA-F]{6}$'),
  -- Lo que llega aquí queda terminado.
  done boolean NOT NULL DEFAULT false,
  position int NOT NULL
);
CREATE INDEX board_columns_board ON board_columns (board_id, position);
CREATE TABLE board_cards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  board_id uuid NOT NULL REFERENCES community_boards(id) ON DELETE CASCADE,
  column_id uuid NOT NULL REFERENCES board_columns(id),
  author_id uuid NOT NULL REFERENCES users(id),
  org text,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 140),
  body text NOT NULL DEFAULT '' CHECK (length(body) <= 4000),
  link text CHECK (link IS NULL OR length(link) <= 2000),
  tag text CHECK (tag IS NULL OR length(tag) <= 30),
  due_on date,
  assignee_id uuid REFERENCES users(id) ON DELETE SET NULL,
  position double precision NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- Quién cambió lo que dice, si no fue quien la publicó: en un tablero de trabajo cualquiera puede.
  edited_by uuid REFERENCES users(id) ON DELETE SET NULL,
  done_at timestamptz,
  removed_at timestamptz,
  removed_by uuid REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX board_cards_board ON board_cards (board_id, column_id, position) WHERE removed_at IS NULL;
CREATE TABLE board_interest (
  card_id uuid NOT NULL REFERENCES board_cards(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (card_id, user_id)
);
CREATE TABLE board_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  card_id uuid NOT NULL REFERENCES board_cards(id) ON DELETE CASCADE,
  author_id uuid NOT NULL REFERENCES users(id),
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz
);
CREATE INDEX board_comments_card ON board_comments (card_id, created_at) WHERE removed_at IS NULL;
CREATE TABLE board_seen (
  board_id uuid NOT NULL REFERENCES community_boards(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (board_id, user_id)
);

-- 2. Compras. Los valores van en centavos. Aquí no se guarda ningún dato de tarjetas ni de cuentas bancarias.
ALTER TABLE communities
  ADD COLUMN pay_note text NOT NULL DEFAULT '' CHECK (length(pay_note) <= 1000),
  -- Quién vende: nombre, NIT, dirección, teléfono y correo. Sin esto no se vende nada con precio (Ley 1480 de 2011, arts. 50 y 53).
  ADD COLUMN seller jsonb,
  -- Consecutivo de los comprobantes.
  ADD COLUMN order_seq bigint NOT NULL DEFAULT 0;
CREATE TABLE store_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  community_id uuid NOT NULL REFERENCES communities(workspace_id) ON DELETE CASCADE,
  -- fee: la cuota, que deja al día. ticket: entrada a un evento. product: cualquier otra cosa.
  kind text NOT NULL CHECK (kind IN ('fee','ticket','product')),
  name text NOT NULL CHECK (length(name) BETWEEN 2 AND 100),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 2000),
  icon text CHECK (icon IS NULL OR length(icon) <= 16),
  currency text NOT NULL DEFAULT 'COP' CHECK (currency IN ('COP','USD')),
  price bigint NOT NULL CHECK (price >= 0),
  -- Para quien está al día con la cuota.
  member_price bigint CHECK (member_price >= 0),
  only_active boolean NOT NULL DEFAULT false,
  per text CHECK (per IN ('person','company')),
  valid_until date,
  starts_at timestamptz,
  ends_at timestamptz,
  place text CHECK (place IS NULL OR length(place) <= 200),
  capacity int CHECK (capacity > 0),
  max_each int NOT NULL DEFAULT 1 CHECK (max_each BETWEEN 1 AND 50),
  closes_at timestamptz,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  paused_at timestamptz,
  archived_at timestamptz,
  CHECK ((kind = 'fee') = (per IS NOT NULL) AND (kind = 'fee') = (valid_until IS NOT NULL)),
  CHECK (kind <> 'fee' OR (member_price IS NULL AND NOT only_active))
);
CREATE INDEX store_items_community ON store_items (community_id, created_at DESC) WHERE archived_at IS NULL;
CREATE TABLE store_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  community_id uuid NOT NULL REFERENCES communities(workspace_id) ON DELETE CASCADE,
  number bigint NOT NULL,
  item_id uuid NOT NULL REFERENCES store_items(id),
  kind text NOT NULL,
  -- Lo que se compró, como estaba ese día: cambiar el precio después no cambia lo ya vendido.
  item_name text NOT NULL,
  qty int NOT NULL CHECK (qty BETWEEN 1 AND 50),
  unit_price bigint NOT NULL CHECK (unit_price >= 0),
  total bigint NOT NULL CHECK (total = unit_price * qty),
  currency text NOT NULL,
  user_id uuid NOT NULL REFERENCES users(id),
  org_id uuid REFERENCES organizations(id) ON DELETE SET NULL,
  org text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','cancelled','expired','refunded')),
  pay_with text NOT NULL CHECK (pay_with IN ('free','test','manual')),
  code text,
  note text CHECK (note IS NULL OR length(note) <= 200),
  confirmed_by uuid REFERENCES users(id) ON DELETE SET NULL,
  invoice jsonb,
  -- Quién vendía ese día: es a quien se le reclama, aunque después cambien los datos.
  seller jsonb,
  invoice_sent_at timestamptz,
  -- Entrada: cuántas personas han llegado con ella, y cuándo la primera.
  arrived int NOT NULL DEFAULT 0,
  checked_in_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- «Ya pagué»: lo dice quien compró cuando paga por fuera. Desde ahí la compra no se vence: espera a que la confirmen.
  sent_at timestamptz,
  expires_at timestamptz,
  paid_at timestamptz,
  closed_at timestamptz,
  -- Quién la dejó sin efecto, si no fue quien compró.
  closed_by uuid REFERENCES users(id) ON DELETE SET NULL,
  UNIQUE (community_id, number),
  CHECK (arrived BETWEEN 0 AND qty),
  CHECK (status <> 'pending' OR sent_at IS NOT NULL OR expires_at IS NOT NULL),
  CHECK ((status IN ('paid','refunded')) = (paid_at IS NOT NULL))
);
CREATE INDEX store_orders_item ON store_orders (item_id, status);
CREATE INDEX store_orders_user ON store_orders (user_id, community_id, created_at DESC);
CREATE UNIQUE INDEX store_orders_code ON store_orders (community_id, code) WHERE code IS NOT NULL;
-- Una sola compra sin terminar de lo mismo por persona: volver a tocar «Comprar» retoma la que había.
CREATE UNIQUE INDEX store_orders_one_pending ON store_orders (item_id, user_id) WHERE status = 'pending';
-- A quién se le recordó la cuota, para no insistir varias veces el mismo día. key: la persona o la empresa.
CREATE TABLE store_reminders (
  item_id uuid NOT NULL REFERENCES store_items(id) ON DELETE CASCADE,
  key uuid NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now(),
  sent_by uuid REFERENCES users(id) ON DELETE SET NULL,
  PRIMARY KEY (item_id, key)
);
