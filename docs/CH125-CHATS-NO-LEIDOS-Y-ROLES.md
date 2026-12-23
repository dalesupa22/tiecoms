# CH125 · Chats, no leídos, eventos y roles

Pedido del usuario: chats más rápidos y fáciles de leer, no leídos confiables, acabado «liquid glass», mejores eventos (agenda y dentro del grupo), una vista de participantes donde todo esté conectado, un rol por persona como la etiqueta de miembro de WhatsApp, y arreglar gg y «Responder por mí».

## No leídos: se cuentan chats, no mensajes

La regla vive en un solo sitio, `apps/web/src/inbox.ts` (`buildRows` y `countUnread`), y la usan la lista, la barra, la página Hoy, el título de la pestaña y el ícono de la app de escritorio:

- Un hilo cuenta por su grupo; un sidechat es un chat aparte.
- Lo silenciado cuenta solo si me mencionan. Lo que archivé no cuenta.
- Suman los chats de WhatsApp que puse en la bandeja.
- Escribir en un chat deja leído lo anterior, menos cuando lo marqué «no leído» a mano (`read_cursors.kept_unread`): esa marca solo se quita al leer.

Si lo único pendiente de un grupo está en un hilo, la fila muestra ese mensaje y tocarla abre el hilo (`lead` en `inbox.ts`; primero las menciones y luego lo más nuevo). Al grupo se entra desde el menú de la fila o desde «N sin leer en…», arriba del chat. Funciona igual en la web, en iOS (`InboxChat.lead`) y en Android (`ReadTree.lead`).

`POST …/read-tree` solo acepta el chat de la ruta y sus hijos directos. Para marcar como leído un hilo dentro de otro hilo hay que hacer una llamada por cada padre: `client.markTreeRead` ya lo hace.

El servidor calcula lo mismo para el globo del ícono en `badges()` (`apps/api/src/modules/push.ts`). Devuelve las dos cuentas, `messages` y `chats`, y a cada teléfono le manda la que su versión entiende: si la app registró su token con `badge: 'chats'` recibe chats; si no, mensajes como antes. Así el número no cambia solo al abrir una versión anterior. **Si cambia la regla, hay que cambiarla en los dos sitios**: `apps/api/test/member-tags.test.ts` compara el servidor con el código real de la web.

## Rol en el grupo

- `PUT /api/v1/conversations/:id/members/:userId/tag` con `{ "tag": string | null }`. Cada quien pone el suyo; el de los demás, quien administra el grupo. No aplica en directos.
- Hasta 40 letras, una línea, sin marcas invisibles (`cleanMemberTag` en `packages/contracts`). Vacío lo quita.
- No da permisos ni deja aviso en el chat. A los demás les llega con el evento `members.changed` (`memberTags`), y va en `bootstrap`.
- Se borra al salir del grupo: quien vuelve entra sin rol.
- **Dónde se ve.** Encima de cada mensaje van siempre el nombre, la institución y el rol, en ese orden: ninguno reemplaza a otro. En la 1.7.32 y en la web que está publicada hoy, en pantallas angostas el rol tapaba la institución. Si no caben en un renglón, la institución y el rol bajan juntos (con el nombre corto, «U. de los Andes»); un rol muy largo se corta. Los participantes van agrupados por institución, con su rol debajo del nombre, y en la lista de «@» salen los dos.
- **Quien no ha escogido rol**: si en el grupo hay gente de varias empresas se muestra su cargo, que sale de su perfil; entre colegas no, porque ya se conocen. En los directos, en los bots y en los mensajes con alias no va nada. La misma regla en web (`tagsShown`), iPhone y Android (`MemberTags.shown`).
- **En un hilo del grupo** cada quien conserva el rol que escogió en el grupo, mientras no ponga otro ahí (`activeMemberTags` en `workspaces.ts` y `member_tags` en `bootstrap.ts`). Si lo cambia en el grupo, el hilo lo muestra al volver a cargar. En una consulta aparte o en una decisión de la dirección no se trae: ahí puede haber gente que no está en el grupo.

## Foto del grupo

- Se pone, se cambia y se quita en la info del grupo, y también se puede elegir al crearlo. En grupos la cambia quien los administra; en un chat grupal, cualquier participante. En directos no aplica.
- El API acepta PNG, JPG o WebP de hasta 3 MB, pero nginx cortaba en 128 KB y respondía 413: por eso casi ningún grupo tenía foto. La ruta de la foto tiene su propio límite en `infra/nginx` y en producción (`~/chaggu-stage/nginx/api-locations.conf`). **El archivo de producción no es igual al del repo: se edita, nunca se reemplaza.** Si se agrega otra ruta que reciba archivos, necesita su propia excepción.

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

## iPhone y Android

Las mismas reglas, con código nativo: iOS 1.7.32 (73) en `ch121/ios` y Android 1.7.32 (73) en `ch121/android`. El detalle por archivo está en el README de cada app.

- Los dos registran el token de avisos con `badge: 'chats'`, así que el ícono cuenta chats.
- Desarchivar un grupo todavía es solo de la web.
- iOS, corregido de paso: al volver a un chat largo la lista saltaba al primer mensaje, porque la rueda de «mensajes anteriores» pedía otra página al reaparecer.
- Android, corregido de paso: con el tema claro, la hora y los íconos del teléfono quedaban blancos sobre crema.

## gg y «Responder por mí»

Se corrigieron en la web y en las dos apps tres fallas: mostraba borradores viejos después de un mensaje nuevo, quedaba vacío si algo fallaba y borraba lo que la persona llevaba escrito. gg todavía no entiende notas de voz ni adjuntos sin texto.

## Pruebas

- Web y cliente: 60 y 5 archivos de vitest, y comprobación de tipos en los cuatro paquetes.
- API: el conjunto completo en `xertiflow-fidel-pruebas` contra un Postgres desechable con las migraciones reales de producción (incluidas 114 a 124, que solo están en la imagen) más la 136. La misma corrida se hizo con el código que estaba en producción (`2ca405fc`): ninguna prueba falla aquí que no falle también allá. Las que fallan en ambas necesitan IA, audio o correo reales, o bases dedicadas.
- De noche en Bogotá las pruebas de avisos fallan porque el descanso (22 a 7) está prendido por defecto; hay que correrlas con una zona horaria donde sea de día.
- iOS: 792 pruebas unitarias pasan (38 omitidas por necesitar servidor o cuentas) y las de desplazamiento del chat en simulador. Android: 699 pruebas unitarias sin fallas (10 omitidas).
- La web y las dos apps se usaron contra ese servidor de prueba con cuentas inventadas: entrar, leer, roles en vivo entre dos personas, responder una reunión, abrir un directo y gg con error y reintento.

## Entrega (22 de diciembre de 2026)

| Dónde | Versión | Estado |
| --- | --- | --- |
| API y worker | `chaggu-api:ch125-45b5e5ab`, migración 136 | Producción |
| Web | `f4237436`, compilación `20261222054434-dd2b5y` | Producción |
| Escritorio | 0.3.32 (`579403e4`), Windows y Mac | Publicado |
| iPhone | 1.7.32 (73), `5d35f191` en `ch121/ios` | TestFlight; en revisión de App Store desde las 7:43, sale sola al aprobarse |
| Android | 1.7.32 (73), `f1f3c3fb` en `ch121/android` | Google Play, para todos desde las 7:41 |

Las dos versiones móviles incluyen además lo de CH121 que no se había repartido: abrir los PDF dentro de Android y alejar o acercar la página en iPhone (50 % a 400 %; el archivo no cambia de tamaño).

## Memoria del API y del worker

Cada conexión nueva a la base volvía a leer el paquete de Amazon (114 certificados) y dejaba ocupados 0,85 MB. El pool abre una por minuto, así que el worker subía unos 55 MB por hora hasta su tope de 256 MB y se reiniciaba (38 veces entre el 3 y el 22 de diciembre). Ahora `pgSsl()` los carga una sola vez y todas las conexiones los comparten: 120 conexiones pasan de ocupar 102 MB a 4 MB. La verificación del servidor es la misma (`apps/api/test/database-tls.test.ts`).
