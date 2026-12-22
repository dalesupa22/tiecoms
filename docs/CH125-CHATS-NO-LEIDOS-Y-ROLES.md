# CH125 · Chats, no leídos, eventos y roles

Pedido del usuario: chats más rápidos y fáciles de leer, no leídos confiables, acabado «liquid glass», mejores eventos (agenda y dentro del grupo), una vista de participantes donde todo esté conectado, un rol por persona como la etiqueta de miembro de WhatsApp, y arreglar gg y «Responder por mí».

## No leídos: se cuentan chats, no mensajes

La regla vive en un solo sitio, `apps/web/src/inbox.ts` (`buildRows` y `countUnread`), y la usan la lista, la barra, la página Hoy, el título de la pestaña y el ícono de la app de escritorio:

- Un hilo cuenta por su grupo; un sidechat es un chat aparte.
- Lo silenciado cuenta solo si me mencionan. Lo que archivé no cuenta.
- Suman los chats de WhatsApp que puse en la bandeja.

El servidor calcula lo mismo para el globo del ícono en `badges()` (`apps/api/src/modules/push.ts`). Devuelve las dos cuentas, `messages` y `chats`, y a cada teléfono le manda la que su versión entiende: si la app registró su token con `badge: 'chats'` recibe chats; si no, mensajes como antes. Así el número no cambia solo al abrir una versión anterior. **Si cambia la regla, hay que cambiarla en los dos sitios**: `apps/api/test/member-tags.test.ts` compara el servidor con el código real de la web.

## Rol en el grupo

- `PUT /api/v1/conversations/:id/members/:userId/tag` con `{ "tag": string | null }`. Cada quien pone el suyo; el de los demás, quien administra el grupo. No aplica en directos.
- Hasta 40 letras, una línea, sin marcas invisibles (`cleanMemberTag` en `packages/contracts`). Vacío lo quita.
- No da permisos ni deja aviso en el chat. A los demás les llega con el evento `members.changed` (`memberTags`), y va en `bootstrap`.
- Se borra al salir del grupo: quien vuelve entra sin rol.

## Servidor

- Migración `136_member_tags_badge_chats.sql`: dos columnas nuevas, `conversation_memberships.tag` y `push_subscriptions.badge_chats`. Los números 134 y 135 los usan ramas sin publicar (Teams y constancias); el migrador aplica por nombre, así que el orden de llegada no importa.
- `bootstrap` agrega `memberTags` (grupos) y `archived` (lo que archivé en mis preferencias).
- La migración va antes que el API y el worker nuevos: ambos leen las columnas. El API y el worker anteriores funcionan con la base ya migrada.

## Web y escritorio

- **Lista** (`screens/InboxList.tsx`, `inbox.css`): filas de dos líneas, logo de la empresa, tres niveles (mención, sin leer, silenciado) y orden que no salta mientras la uso (`steady.ts`).
- **Chat** (`screens/Messages.tsx`, `screens/Composer.tsx`, `chat.css`): los mensajes no se redibujan con cada tecla; acciones cortas al pasar el mouse; deslizar para responder en celular (`swipe.ts`); borradores por chat (`drafts.ts`); «Siguiente chat por leer» (`screens/NextUnread.tsx`).
- **Info del grupo y de la persona** (`screens/Info.tsx`, `info.css`): se abre tocando el nombre. Nombre, foto, participantes, roles, agregar personas, reuniones y tareas; en la persona, además, escribirle, llamarla y lo que tenemos en común.
- **Agenda** (`screens/Agenda.tsx`, `agenda.ts`, `agenda.css`): primero lo que está en curso y lo que falta responder. En el chat, la reunión en curso queda arriba con «Unirse».
- **Vidrio** (`glass.css`): solo en lo que flota; el texto siempre va sobre fondo sólido y respeta «reducir transparencia».
- **Carga**: cada pantalla se descarga al entrar (`vite.config.ts` separa react y los paquetes de base).
- `src/caso.ts`, `src/agenda-ejemplo.ts` y `src/gg-ejemplo.ts` son datos inventados del arnés (`harness.html`); no entran en la compilación de producción.

Medido en el Mac Studio, sin red, con un chat de 500 mensajes: cada tecla pasó de 46,9 a 4,0 ms, abrir el chat de 247 a 98 ms y recibir un mensaje en otro chat de 22,7 a 2,9 ms. El código de arranque bajó de 519,6 a 374,3 kB comprimidos.

## gg y «Responder por mí»

Se corrigieron en la web tres fallas: mostraba borradores viejos después de un mensaje nuevo, quedaba vacío si algo fallaba y borraba lo que la persona llevaba escrito. gg todavía no entiende notas de voz ni adjuntos sin texto.

## Pruebas

- Web y cliente: 60 y 5 archivos de vitest, y comprobación de tipos en los cuatro paquetes.
- API: el conjunto completo en `xertiflow-fidel-pruebas` contra un Postgres desechable con las migraciones reales de producción (incluidas 114 a 124, que solo están en la imagen) más la 136. La misma corrida se hizo con el código que estaba en producción (`2ca405fc`): ninguna prueba falla aquí que no falle también allá. Las que fallan en ambas necesitan IA, audio o correo reales, o bases dedicadas.
- De noche en Bogotá las pruebas de avisos fallan porque el descanso (22 a 7) está prendido por defecto; hay que correrlas con una zona horaria donde sea de día.
- La web se usó contra ese servidor de prueba con cuentas inventadas: entrar, leer, roles en vivo entre dos personas, responder una reunión, abrir un directo y gg con error y reintento.
