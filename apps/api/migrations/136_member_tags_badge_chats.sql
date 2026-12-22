-- CH125 Rol de cada persona en el grupo y globo del ícono contado por chats.
-- El 134 y el 135 los usan ramas sin publicar (Teams y constancias).

-- Si algo largo tiene tomada la tabla, mejor fallar y reintentar que dejar a todos esperando.
SET LOCAL lock_timeout = '5s';

-- 1. Cómo se describe cada quien en el grupo («Líder de proyecto»), como la etiqueta de miembro de WhatsApp. Lo ven
--    todos los del grupo y no da permisos (eso es can_manage). Se borra al salir.
ALTER TABLE conversation_memberships ADD COLUMN IF NOT EXISTS tag text CHECK (tag IS NULL OR length(tag) BETWEEN 1 AND 40);

-- 2. Apps que ya cuentan chats por leer (no mensajes) en el globo del ícono. Las versiones anteriores siguen recibiendo
--    mensajes: así el número no cambia solo al abrirlas.
ALTER TABLE push_subscriptions ADD COLUMN IF NOT EXISTS badge_chats boolean NOT NULL DEFAULT false;
