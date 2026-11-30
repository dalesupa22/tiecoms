-- CH092: qué clientes de cada persona están conectados ahora (un registro por socket), para no repetir avisos:
-- con la app de escritorio abierta, o la pestaña web a la vista, el navegador no recibe Web Push.
-- UNLOGGED: es estado efímero; tras un reinicio de la base se rearma con las reconexiones.
CREATE UNLOGGED TABLE IF NOT EXISTS client_presence (
  socket_id  text PRIMARY KEY,
  session_id uuid NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('desktop', 'web', 'mobile')),
  focused    boolean NOT NULL DEFAULT false,
  seen_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS client_presence_user ON client_presence(user_id);
