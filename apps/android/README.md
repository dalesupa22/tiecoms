# Chaggu para Android (nativa)

App nativa en Kotlin + Jetpack Compose (Material 3). No usa WebView ni Capacitor. Sigue las especificaciones comunes con iOS (`SPEC.md` y `SPEC-v2.md`): la navegación, los textos, los sonidos, los enlaces, la sincronización y el splash son los mismos en las dos apps y en la web.

| | |
|---|---|
| applicationId | `com.chaggu.app` (app nueva en Play desde 1.6.0 / 14; la anterior era `com.tiecoms.app`). El `namespace` y los paquetes Kotlin siguen siendo `com.tiecoms.app`. |
| minSdk / target / compile | 26 / 36 / 36 |
| Versión | `versionName 1.7.32`, `versionCode 73`. Sube el `versionCode` en cada envío a Play. |
| Contrato | `2026-09-28` (`CONTRACT_VERSION` en core/Models.kt y `BuildConfig.CONTRACT_VERSION`). Se envía en `x-tiecoms-contract` y en `device.contract`. |
| API por defecto | `https://app.chaggu.com` (web pública: `https://www.chaggu.com`) |
| Marca | **Chaggu** desde 1.6.0 (antes TieComs). Cambia solo lo visible: nombre, textos, dominios, ícono, splash y colores (tinta `#17161F`, mandarina `#FF5A36`, papel `#F6F3EC`). Se publica como app nueva: `applicationId` `com.chaggu.app` y esquema propio `chaggu://` (el SSO pide `redirect_scheme=chaggu`), para convivir con la app TieComs instalada. Lo demás interno se mantiene: `namespace`/paquetes Kotlin `com.tiecoms.app`, clave de subida `tiecoms-upload`, proyecto Firebase `tiecoms`, headers `x-tiecoms-*`, claves de SharedPreferences, IDs de canales y nombres de sonidos. |
| Toolchain | Gradle 8.14.3 (wrapper), AGP 8.13.2, Kotlin 2.3.21 y JDK 17 |

## CH125 · 1.7.32 (73): no leídos en chats, rol en el grupo y fichas conectadas

- **No leídos en chats, no en mensajes** (`core/InboxCount.kt`): una sola cuenta para el globo de Grupos, el de DMs y el número del ícono, con la regla de la web y del servidor. Un hilo, una rama o una interna cuenta por la fila de la que cuelga (`ReadTree.rows`, hasta 12 niveles). Un sidechat cuenta solo, en DMs. Lo silenciado cuenta si me mencionan y lo archivado nunca. Suman los chats de WhatsApp puestos en la bandeja. `PUT /push/token` va con `badge: "chats"` para que el servidor mande el globo en la misma unidad. Cada fila sigue mostrando sus mensajes. `InboxCountTest`.
- **De quién habla la fila** (`ReadTree.lead`): si lo único pendiente está en un hilo, la fila muestra ese mensaje y su hora, y tocarla abre el hilo (igual que en la web y en iOS). Al grupo se entra por «Abrir» en el menú de la fila.
- **Barra de estado**: `windowLightStatusBar` y `windowLightNavigationBar` van en el tema. Al terminar el splash, androidx vuelve a aplicar esos atributos y no lo que puso `enableEdgeToEdge`. En las pantallas oscuras completas (entrada animada, llamada, comunicado) `WhiteSystemIcons()` (`ui/SystemIcons.kt`) los pone blancos y al cerrarse vuelven a los del tema.
- **Rol en el grupo** (`core/MemberTags.kt`, `MemberTagSheet`): `memberTags` llega en `/bootstrap` y en `members.changed`; `PUT /conversations/:id/members/:userId/tag`. El mío siempre, el de otra persona solo si administro, nunca en directos. Máximo 40 letras. Sin `memberTags` (servidor anterior) no se muestra ni se ofrece. `MemberTagsTest`.
- **Info del grupo y ficha de persona** (`ui/InfoViews.kt`, `DetailsScreen`, `PersonProfileSheet`): foto grande que se cambia al tocarla (`GroupInfo.canEditFace`), acciones rápidas, participantes, reuniones y tareas. La misma ficha sale al tocar a alguien en el chat, en los participantes o en su directo. La foto también se elige al crear el grupo y sube después de crearlo. `GroupInfoTest`.
- **Agenda** (`core/AgendaRules.kt`, `ui/AgendaTop.kt`): la reunión en curso, o que empieza en 45 minutos o menos, va arriba de su chat. En Agenda, primero lo que sigue y lo que espera mi respuesta. `AgendaRulesTest`.
- **gg y «Responder por mí»** (`GgSide.draftState`, `GgSideModel`): los borradores son para un mensaje; si llega otro, se avisa y se redactan de nuevo. Si gg falla o tarda, se dice y se puede reintentar. Un borrador nunca borra lo que ya estaba escrito: se ofrece «Deshacer». `GgDraftStateTest`.

## CH114 · Lectura mientras se desplaza el chat

- Android registra la permanencia de cada mensaje visible durante 350 ms. Desplazar la lista no reinicia el reloj de las filas que siguen a la vista. Un salto sobre mensajes pendientes conserva el hueco. El indicador interno de hilo y los mensajes eliminados no bloquean el avance.
- La sesión confirma las lecturas en orden y agrupa las que llegan durante una petición. Salir del chat permite que termine la confirmación pendiente. El número en el chat y las menciones cambian con la respuesta del servidor o el evento de otra sesión.
- Android retira los avisos identificables que ya se leyeron y actualiza en silencio el número de los que quedan. Conserva las burbujas del sistema y los avisos cuyo mensaje todavía no puede identificar. El lanzador decide si muestra un número o un punto en el icono.

Para probar con servidor simulado, ejecutar `./gradlew :app:testDebugUnitTest`. En un emulador aislado, correr `ReadProgressUiTest`, `PushDeliveryTest` y `RecomposicionUiTest` con AndroidJUnitRunner. Cubren el teclado, la paginación, el salto sobre mensajes pendientes, la salida con una respuesta demorada, los avisos de Android y el coste de actualizar un chat. El servicio de Firebase se simula dentro del proceso.

## Entrega 1.7.5 (44): orden de los temas y abrir en el tema del mensaje

- **Fila de temas** (`Topics.rowOrder` / `rowKeys`): «General», «Todo», los temas con no leídos para mí (en el orden guardado) y luego el resto en el orden guardado; sin repetidos. Al leerse, el tema vuelve a su lugar. El arrastre sigue sobre el orden guardado (`Topics.ordered`). Los no leídos salen de los mensajes del cliente (seq > leído, de otra persona, texto, no borrado).
- **Abrir en el tema y el mensaje**: burbuja de Android (ahora con la fila de temas), notificación (FCM y socket: `chaggu://c/<id>?m=&mid=&t=`, `DeepLinks.conversationUri`), mención, búsqueda y enlaces dejan el chat filtrado en el tema del mensaje y resaltado en él; sin tema (o tema archivado), en «Todo» (`Topics.jumpFilter`). El salto espera los temas del API antes de decidir. Desde la lista con no leídos: el tema del primer no leído, o «General» si no tiene (`Topics.autoTopic`). El push acepta `seq` y `topicId` opcionales. `TopicsUnreadFirstTest`.

## Entrega 1.6.7 (26): temas del chat, tareas y aviso de actualización

- **Temas del chat** (`core/Topics.kt`, `ui/TopicViews.kt`, docs/TEMAS.md): banderitas bajo la barra de accesos que filtran el chat y ponen el tema a lo que se envía; etiqueta por mensaje y «🏷 Tema» en su menú. `TopicsTest`.
- **Tarjeta de tarea en el chat** (`ui/IssueChatCard.kt`): `issue.created` se ve como tarjeta completa, con comentarios y para comentar ahí mismo.
- **«Asunto» → «Tarea»** en todos los textos visibles; las tareas de un asunto ahora son subtareas.
- **Actualización disponible** (`core/AppUpdate.kt`, `ui/UpdateViews.kt`): al abrir y al volver al frente, `GET /api/v1/app-version?platform=android&lang=…` (público; una petición a la vez, fuera del hilo principal; si falla no muestra nada). Con `versionCode < latestBuild`, franja fija arriba que empuja el contenido y no se cierra; con `versionCode < minBuild`, pantalla que bloquea. «Actualizar» abre `market://details?id=…` y, si falla, la url del endpoint. `AppUpdateTest`.

## Entrega 1.6.6 (25): lectura, asuntos personales, reuniones y calendario

Guía común: `docs/TANDA-LECTURA-REUNIONES.md` (rama `tanda-lectura-reuniones`). Necesita el API final de esta tanda con confirmación OAuth y la migración 030 para conservar pendientes al enviar.

- **Pendientes del árbol** (`core/ReadTree.kt`): no leídos del grupo + sus derivadas (sin sidechats) en la sección y el filtro «No leídos», el orden, la «@» y el chip «⑂ N». «Marcar como leído» llama a `POST /conversations/:id/read-tree` con el seq que el cliente conoce; en el chat, la franja «⑂ N sin leer en X conversaciones de este grupo · Ver».
- **Asuntos**: sin el párrafo explicativo; asuntos personales (`POST /issues`, `conversationId` null) con «🔒 Personal · solo tú» en «¿Dónde?», su sección en «Por grupo» y un detalle sin responsable, tareas ni sidechat.
- **Reuniones** (`core/Meetings.kt`, `ui/MeetingViews.kt`): «📹 Reunión ahora» y «📅 Agendar reunión con enlace» en el ＋ del chat, con un `idempotencyKey` por intento; Tú › «Reuniones» conecta en Custom Tabs y vuelve por `chaggu://meetings/connected`.
- **Calendario** (`core/CalendarGrid.kt`): Día / Semana / Mes, con Semana por defecto y recordado (`calendarView`), ‹ Hoy ›, y en Mes una cuadrícula de 6×7 desde el lunes con «+N más».
- Pruebas: `ReadTreeTest`, `PersonalIssuesTest`, `MeetingsTest` y `CalendarGridTest` (unitarias), y `Tanda166UiTest` (instrumentada, contra el API local y el proveedor falso `apps/api/test/fake-meetings.mjs`, que es un MOCK).

La conexión a reuniones usa un verifier aleatorio en memoria y un challenge SHA-256. La vuelta del navegador sólo entrega un recibo de un uso; la cuenta queda conectada después del POST autenticado `/meetings/connect/confirm`. Cancelar o cambiar de sesión descarta el verifier. Un intento de reunión incierto conserva payload, llave e ID en el almacén AES-GCM del Android Keystore antes de enviar; sobrevive al cierre del proceso y se elimina al cerrar sesión. Un reintento conserva la operación original y sólo un estado `created` con URL HTTPS habilita compartir/copiar.

El chat carga todas las páginas necesarias para llegar al primer pendiente. Sólo confirma un prefijo continuo de mensajes vistos; saltar a una mención o al final no borra el hueco. Los contadores de lectura y de lectura del árbol se actualizan con la respuesta confirmada del servidor. `MeetingSecurityTest`, `ReadProgressTest` y `ReadProgressUiTest` cubren carreras entre cuentas, reinicio, errores de red y un historial sintético de seis páginas. Estas pruebas locales no demuestran entrega FCM ni conexiones reales con proveedores.

### Admins de grupo integrados

Sobre la tanda corregida de lectura/reuniones se integra `android-admins` (`043d3b8`). En Participantes se distinguen Admin y Bot; mantener pulsado abre las acciones permitidas, con confirmación antes de nombrar, retirar el rol o sacar del grupo. El creador y los bots conservan las restricciones del API. Los campos nuevos son opcionales para tolerar servidores anteriores. Las confirmaciones se invalidan al cambiar de sesión, y las respuestas tardías no actualizan la cuenta siguiente. Las integraciones/webhooks se administran en web; Android sólo muestra sus bots y mensajes.

Verificación local adicional: `GroupAdminsTest`, guardias A→B en `MeetingSecurityTest` y `GroupAdminsUiTest` (interfaz real con servidor sintético dentro del emulador). No prueban entrega FCM ni proveedores OAuth reales.

## Entrega 1.6.5 (24)

Integra gg, tareas derivadas, mensajes programados, horario de descanso y firma de PDFs. Antes de enviar la primera solicitud a gg, se explica el envío a DeepSeek y se pide permiso para la apertura actual del panel. Cancelar conserva el borrador y no envía la solicitud; cerrar gg o salir de la cuenta revoca ese permiso. El cliente manda `aiConsent: true` únicamente después de permitirlo. El dictado usa el servicio de reconocimiento de voz de Android, que puede procesar audio fuera del dispositivo.

## Qué hace

- **Pestañas (docs/GRUPOS.md):** Grupos · DMs · Asuntos · Calendario · Tú (la foto como ícono). WhatsApp, Trazo, Archivos y Recordatorios se abren desde Tú.
- **Grupos:** Tu organización · X (el espacio casa sin cabecera), Relaciones (con «Invitación pendiente») e Invitado en, con los asuntos abiertos bajo cada grupo (3 y «+N asuntos»). El «+» abre Nuevo grupo (`POST /groups`) y, con enlace, la pantalla de compartir con el código. Invitar a un grupo por correo o con enlace y código; Unirme con código en Tú. Los terceros no crean asuntos. Supervisión (owner/admin) con visor de solo lectura. `GroupsTree` tiene la regla y `GroupsTreeTest` la prueba; `GroupsUiTest` recorre la interfaz contra el API de pruebas.
- **DMs:** directos y chats `multi`, incluidos los sidechats («Sidechat», «desde #Grupo»), con «Mensaje nuevo».
- **Menú del mensaje** (pulsación larga; es el clic derecho de la web):
  - Responder, con la cita visible.
  - Copiar texto y copiar enlace.
  - Fijar o quitar de fijados, con la barra 📌 N.
  - Recordarme, con tiempos rápidos o fecha y hora.
  - Marcar como no leído desde aquí.
  - Derivar, abrir un asunto y agendar una reunión.
  - Reenviar a otra conversación de Chaggu, por WhatsApp o por correo, o copiarlo para Slack o Teams.
  - Editar y eliminar, solo en los mensajes propios.
- **Menú de conversación** (pulsación larga en Inicio, o ⋯ en la cabecera):
  - Fijar arriba.
  - Marcar como leído o como no leído.
  - Silenciar por 1 h, 8 h, 1 semana o hasta reactivar.
  - Recordarme y agendar una reunión.
  - Copiar enlace y salir del grupo.
  - En los espacios también hay «Fijar arriba».
- **Asuntos:** filtros Míos, Abiertos y Cerrados, agrupados por espacio. El detalle trae estado, responsable, fecha, «esperando a <empresa>», origen, historial y comentarios. Cada conversación muestra sus «Asuntos aquí» y el contador en Inicio.
- **Trazo y bifurcaciones:** una barra de linaje en el chat (viene de…, derivó en…, «Devolver el resultado») y la pantalla Trazo. El resultado devuelto llega al origen como mensaje `mergedFrom`.
- **Agenda:**
  - Semana por días, con navegación entre semanas.
  - Crear y editar reuniones, con zona horaria e invitados, y cancelarlas.
  - Responder asistencia (RSVP).
  - Añadir la reunión al calendario del teléfono, a Google o a Outlook.
  - Tarjeta de la reunión dentro del chat, con RSVP.
- **Recordatorios:** la lista con Ahora y Próximos, Hecho y Posponer 1 h. El evento `reminder.due` genera una notificación local con `tc_notify`.
- **Reenviados:** la burbuja muestra «Reenviado desde WhatsApp · Juan · fecha» o «Reenviado desde «<conversación>»». Traer desde WhatsApp, Slack o correo (⤓ en el compositor) interpreta los chats exportados de WhatsApp y las cabeceras De/Asunto de los correos.
- **Chats entre personas** (✎ en Inicio → «Nuevo chat»):
  - Personas de `bootstrap.people` (solo humanas, sin mí) por empresa: «Tu equipo» primero, luego las demás por nombre y al final los terceros. Cada fila lleva foto o iniciales, el logo de la empresa, nombre y «cargo · área». Buscador por nombre, cargo, área o empresa (sin tildes) y chips con los elegidos.
  - Una persona abre su directo y varias crean un chat `multi` (`POST /chats {userIds, name?}`), con los logos de las empresas y un nombre opcional. Después se recarga `/bootstrap` y se abre el chat.
  - Sin nombre, el título son los primeros nombres («Mateo, Ana, Laura y 2 más»). Subtítulo «Chat grupal · empresas». En Inicio van con los directos (sección «Chats») con caritas apiladas.
  - Detalles: cargo · área · empresa de cada persona; en un `multi`, «Agregar al grupo» (`history: now`) y «Salir del grupo».
- **Vista previa de enlaces:** los enlaces del texto son tocables (`LinkAnnotation`, sin la puntuación final) y, cuando llega `message.updated` con `linkPreview`, se pinta la tarjeta (miniatura pública `/api/v1/previews/…`, sitio, título y descripción). Se abre en Custom Tabs.
- **Reenviar a otro chat** (pulsación larga): hoja con buscador, hasta 10 chats y comentario opcional. Por destino, primero el comentario y luego el original con `forwarded {source: tiecoms, author, sentAt, fromConversationId}`, todo por la cola persistente (un `clientMessageId` por envío).
- **Perfil** (Ajustes → Editar perfil): nombre, cargo y área (`PATCH /me`); foto con el Photo Picker del sistema, con orientación EXIF, recorte al centro a 512×512 JPEG (`POST /me/avatar`, máx. 3 MB) y «Quitar foto». Las fotos se ven en todos los avatares, con las iniciales de respaldo. El cargador es propio (`platform/ImageLoader`): LRU en memoria y caché HTTP de OkHttp en disco.
- **Archivos** (Ajustes o el acceso de Inicio): «Mis archivos» y una raíz por espacio, con migas, buscador en todo el árbol, crear carpeta, subir (octet-stream + `x-file-type`, hasta 25 MB) y abrir con el enlace firmado. `drive.updated` recarga la carpeta abierta.
- **Firmar PDFs** (FIRMAR-NATIVO-SPEC): los PDF de la burbuja traen «✍️ Firmar» y «✓ Firmado por …». Visor propio con `PdfRenderer` (`platform/PdfPages`: un Mutex, `LruCache`, tamaños ya girados por /Rotate) en un `LazyColumn`. En modo firma: Firma · Iniciales · Fecha · Texto; la marca se arrastra con el dedo a cualquier parte, también a otra página (fantasma sobre la hoja, desplazamiento automático en los bordes, la página de origen queda fijada con `LocalPinnableContainer`), se agranda con el asa o con pellizco y tiene Quitar · Duplicar · En todas · Editar. Firmas guardadas (`/me/signatures`): dibujar (curvas cuadráticas, grosor por velocidad), escribir con Dancing Script, Great Vibes o Caveat (OFL, `res/font`, licencias en `assets/licenses`) o foto con fondo quitado por Otsu. Confirmar con sello, constancia y firma digital previa; `POST /attachments/:id/sign`. La geometría y el recorte están en `core/Signing` y `core/SignImage` (`SigningTest`); `FirmarUiTest` y `FirmarPantallasUiTest` lo recorren contra el API de pruebas y `PdfRotationTest` comprueba las páginas giradas.
- **Documentos que firmé** (Tú): historial `GET /me/signings` con buscador, por día, sello con la referencia del PDF, detalle con huellas SHA-256 copiables, «Ver PDF firmado» e «Ir al mensaje», y «Mis firmas guardadas».
- **Compartir hacia Chaggu:** es un destino `ACTION_SEND text/plain`. Se elige la conversación y el texto se envía con `forwarded`. El origen se detecta por el paquete de la app que comparte (WhatsApp, Slack, Teams, Gmail u Outlook); si no se reconoce, queda como `other`.
- **WhatsApp:**
  - Cuentas personal y Business, vinculadas con QR (imagen `data:` del API) o con código de 8 letras.
  - Re-vincular y desconectar.
  - Organizador por categorías, con búsqueda, filtro de grupos y ocultos.
  - Ver los mensajes, fijar u ocultar un chat y vincularlo a una conversación. El evento `whatsapp.updated` refresca la pantalla.
- **Empresa → Dominios** (solo owner o admin): listar, agregar y verificar con TXT. También se muestra el sello «Empresa verificada».
- **Eliminar cuenta:** `DELETE /api/v1/account {confirmEmail, password?}`. La pantalla explica qué se borra y qué se conserva. Responde 400 si el correo no coincide y 403 si la contraseña está mal o falta. Al terminar borra las credenciales locales y vuelve al login.
- **Seguridad de la comunidad:** los detalles de conversación permiten reportar y bloquear/desbloquear participantes; la pulsación larga permite reportar mensajes. El API guarda los reportes para revisión. El bloqueo oculta los mensajes del usuario y sus notificaciones y evita mensajes directos y nuevos chats entre las partes. Los grupos existentes siguen disponibles. El registro requiere aceptar los términos y la política de privacidad, accesibles también desde Login y Ajustes.
- **Login y registro:** «Continuar con Google / Microsoft» y «o con tu correo». En el registro, el SSO exige antes el nombre de la empresa (`org_name`) o usa la invitación (`org`). Los errores `sso_*` y `domain_claimed` usan los textos de la web.
- **Deep links:** `/c/<id>` (con `?m=<seq>` salta al mensaje), `/w/<id>`, `/invite/<token>`, `/signup?org=`, `/asuntos`, `/agenda`, `/trazo`, `/whatsapp`, `/ajustes` y `/share?text=`. Funcionan con `autoVerify` en `app.chaggu.com`, `chaggu.com` y `www.chaggu.com`, y también en los tres hosts de `tiecoms.com` (marca anterior, en un intent-filter aparte), y con el esquema `chaggu://`. Los enlaces que genera la app usan `https://app.chaggu.com`. `chaggu://auth/*` está reservado para el SSO (`/api/v1/auth/{google|microsoft}/start?…&redirect_scheme=chaggu`).

### Splash «Un solo hilo» (SPEC-v2 §4)

- **Coreografía:** es una función pura del tiempo en `core/SplashChoreo.kt` (probada en la JVM) y se dibuja en un `Canvas` de Compose (`ui/Splash.kt`) a 60 fps. No usa GIF ni video.
- **Fases:** personas → hilo (Catmull-Rom + `PathMeasure`) → se amarra, con giro de 20° y háptico en t=1,02 → nace el logo, con pulso, 10 chispas, resorte mandarina (la burbuja de la segunda «g» del logo Chaggu) y tinta de izquierda a derecha → eslogan → salida.
- **Sonido:** `tc_splash` suena en t=0,30. Respeta el interruptor de Sonidos y el modo silencio.
- **Cuándo se muestra:** solo en el arranque en frío. Si el arranque en frío viene de un deep link, hay versión corta (salta a la fase 4 y dura 1,2 s). Un toque salta al final. Con las animaciones del sistema desactivadas, solo se funde el logo en 0,4 s.
- **Espera:** si la sesión todavía carga, un punto late bajo el eslogan hasta 6 s.
- **Reloj:** arranca en el primer fotograma fluido y cada fotograma avanza como máximo 50 ms. Si el hilo principal se traba, la animación no se salta fases.
- **Splash del sistema:** Android 12+ usa la SplashScreen API (fondo crema, o `#17161F` en oscuro, con el símbolo de Chaggu sobre un círculo tinta), que da paso al splash animado con un fundido de 150 ms.
- **Textos:** «Conecta humanos, empresas y bots» / «Cada empresa. Cada canal.» / «**Un solo hilo.**». En inglés: «Connects humans, companies & bots» / «Every company. Every channel.» / «One thread.».

### Sonidos y avisos

| Sonido | Cuándo suena |
|---|---|
| `tc_splash` | Splash en frío |
| `tc_send` | El servidor confirmó el mensaje (y háptico ligero al pulsar Enviar) |
| `tc_receive` | Mensaje en la conversación abierta |
| `tc_notify` | Otra conversación, recordatorio vencido, reunión nueva/movida/cancelada (si te invitaron y no la organizaste) |

- En primer plano el sonido lo pone SoundPool y la notificación sale en silencio. En segundo plano la notificación usa el canal «Mensajes».
- Las conversaciones silenciadas no suenan ni notifican.
- Los eventos de catch-up no suenan: solo cuenta lo creado después de que la conexión quedó en vivo.

### Feedback de TestFlight (SPEC-v3)

- **Pulsación larga (como en iPhone):** háptico `LongPress`, la burbuja se eleva (escala 1,03 y sombra) y se abre un menú anclado con íconos, en el mismo orden que iOS. Se cierra al tocar fuera o con Atrás. El clic derecho (ratón o trackpad) abre el mismo menú. En Inicio, la pulsación larga sobre una conversación ofrece fijar, silenciar, marcar como no leída y Detalles.
- **Quién escribió qué:** en grupos y chats `multi`, las burbujas ajenas llevan un avatar de 28 dp (foto, o iniciales sobre un color estable por persona) y el nombre en color. Las rachas del mismo autor de menos de 5 minutos se agrupan. El color es idéntico al de la web (`personColor` de `apps/web/src/ui.tsx`: FNV-1a de 32 bits sobre el id en minúsculas, módulo 8) y nunca es naranja. Mis burbujas usan `#E8710A` en claro y `#C75F08` en oscuro. Los directos no llevan avatar.
- **Inicio:** hay dos secciones, «Empresas y espacios» y «Chats», cada una con su «+». La jerarquía es empresa contraparte → espacio → conversaciones; las laterales cuelgan de su origen. Empresas y espacios se pueden contraer, el estado se recuerda y, contraídos, suman los no leídos (sin contar los silenciados). Cada conversación lleva el chip «◆ N asuntos», que abre la lista filtrada. El encabezado del chat muestra «Empresa · Espacio» y lleva a ese espacio. Bajo los fijados aparece la barra «Asuntos abiertos (N)». La pestaña Asuntos agrupa por empresa → espacio → conversación, con los filtros Míos, Abiertos y Todos. Las vistas previas de mensajes de sistema nunca muestran JSON crudo.
- **Laterales:** «Preguntar en privado (lateral)» abre un selector con las personas del chat y las colegas de tu empresa. Quien sea de otra empresa aparece deshabilitado, con el motivo (`side_outsider` trae sus ids). La pregunta es opcional. En pantallas anchas (≥ 840 dp) la lateral abre como panel a la derecha; en teléfono, como hoja casi a pantalla completa con el ancla fija arriba. Bajo el mensaje ancla queda el chip «💬 Consulta lateral · N». Desde ahí se puede «Llevar la respuesta al hilo». Las laterales no aparecen en la barra de linaje.
- **Responder en privado:** envía `forwarded.messageId` al directo. El servidor agrega `messageSeq` y `excerpt`, y la cita «Respondiste en privado a: «…» en «General» · Ver original» abre `/c/<origen>?m=<seq>`.
- **Fotos:** perfil y grupo usan el mismo flujo: galería, cámara (FileProvider) o archivos → editor de recorte circular (mover y pellizcar) → Guardar, con progreso y aviso. La foto sale como JPEG de 512 × 512 comprimido por debajo de 3 MB. Quitar la foto pide confirmación. Un formato inválido muestra error. En el perfil, Guardar se habilita solo si hay cambios. La foto de grupo solo se puede cambiar con `canManage`, o en cualquier chat `multi`; en directos, nunca.
- **Comentarios de asuntos:** un solo compositor («Escribe una actualización o una pregunta…» + Comentar). El historial muestra autor, avatar y hora, y se actualiza en vivo con `issue.updated`.
- **Textos:** `tools/strings_v3.py` genera `strings_v3.xml` desde `apps/web/src/i18n.ts` (rama `mobile-feedback`, 86341e1), con 100 claves de la web. Solo 4 textos son propios de Android.

### Compartir, adjuntos, pestañas, chats y voz (SPEC-v4)

- **Compartir hacia Chaggu:** `ShareActivity` recibe `ACTION_SEND` y `ACTION_SEND_MULTIPLE` de fotos, videos, archivos, texto y enlaces (`image/*`, `video/*`, `application/*`, `text/*`, `*/*`).
  - Copia lo recibido a caché mientras tiene el permiso de lectura del URI.
  - Muestra una vista previa de hasta 10 elementos, un buscador y las conversaciones: primero Recientes y luego agrupadas como Inicio.
  - Permite elegir hasta 5 conversaciones y agregar «Añadir un mensaje…».
  - Al tocar Enviar se ve el progreso de cada archivo, sale un aviso y la hoja se cierra.
  - La subida y el envío corren en WorkManager (`ShareWorker`, en primer plano con una notificación de progreso). Una subida grande sigue aunque se cierre la hoja, y un reintento no duplica.
  - Sin sesión muestra «Inicia sesión en Chaggu para compartir» con un botón para abrir la app.
  - Si el origen es WhatsApp, Slack, Teams o correo, el mensaje se marca como `forwarded.source`. Las fotos de la galería no son reenvíos.
- **Direct Share:** `res/xml/shortcuts.xml` declara el `<share-target>` con la categoría `com.tiecoms.app.SHARE_TARGET`.
  - La app publica como atajos de larga vida las 8 conversaciones recientes (sin silenciadas ni laterales), con `Person`, `LocusId` y la foto del grupo o de la persona. Si no hay foto, usa iniciales sobre el color de la persona.
  - Son los mismos atajos de las notificaciones y las burbujas. Tocar uno abre la hoja con esa conversación elegida (`EXTRA_SHORTCUT_ID`).
  - Se borran al cerrar sesión. En Android 8 y 9 funciona con `androidx.sharetarget`.
- **Adjuntos (contrato `e68dbe8`):** el clip del compositor ofrece Fotos y videos (selector del sistema), Cámara o Archivos.
  - Antes de enviar se ve una vista previa con «Quitar» y, al enviar, la barra de subida de cada archivo.
  - El cliente genera la miniatura (JPEG de 480 px, ≤ 512 KB) y la sube a `/attachments/:id/thumb`.
  - En la burbuja, las fotos van en cuadrícula (1–4 y «+N»). El visor a pantalla completa permite deslizar y hacer zoom (pellizcar o doble toque).
  - Los videos se reproducen con Media3 y un `OkHttpDataSource` que pasa el Bearer (y admite Range).
  - Los archivos abren una descarga autenticada con caché y luego «Abrir con…» (`FileProvider`).
  - Reenviar un mensaje manda `forwardAttachmentIds`.
- **Pestañas de Inicio:** Todo · No leídos · Asuntos · Chats · Laterales, con contador. La pestaña elegida se recuerda. Al filtrar se mantiene la jerarquía y se ocultan los grupos vacíos; si no queda nada, se muestra un estado vacío por pestaña.
- **Badges:** usan el color de la empresa solo si el número blanco llega a 4,5:1. Si no, usan `#B45309`; las silenciadas, `#7A7368`.
- **Vista previa en la lista:** se prefiere `lastHumanPreview` («Ana: 📷 3 fotos»).
- **Orden (§D):** es el mismo `compareConversations` y `sortHome` de la web: primero con no leídos, luego fijadas, luego por actividad, con desempate por id. Las empresas y los espacios se ordenan por sus no leídos agregados. Las filas se deslizan a su lugar con `animateItem`.
- **Nuevo chat:** tiene un selector arriba: «Persona o chat grupal» o «Grupo en un espacio».
  - En «Grupo en un espacio» se elige el espacio (solo los que no son de terceros), un nombre y si es «Solo mi empresa (interno)». La casilla «Nivel directivo» se oculta si el grupo es interno.
  - Los miembros salen de ese espacio. Si no hay espacios, aparece «Crear espacio».
- **Chats (§E):** los asuntos, las reuniones y los recordatorios también funcionan en directos y en chats `multi`.
  - En la pestaña Asuntos y en la Agenda tienen su propia sección «Chats».
  - El aviso de reunión llega 10 minutos antes: por el socket (`event.soon`) o por push (`type: event` con `minutes`). Tiene su propio canal, «Avisos de reunión», y no se duplica entre las dos vías.
- **Notas de voz (§F):**
  - **Grabar:** se mantiene pulsado el micrófono con el compositor vacío. Soltar envía, deslizar a la izquierda cancela y deslizar arriba bloquea (manos libres, con Descartar y Enviar).
  - **Formato:** AAC m4a mono de 24 kHz a 32 kbps (MediaRecorder), máximo 15 minutos. La grabación se pausa si otra app toma el audio.
  - **Permiso:** se pide `RECORD_AUDIO` con una explicación previa. El micrófono se declara opcional (`android.hardware.microphone`, `required=false`) para que Play no excluya equipos que pueden usar chats y adjuntos sin grabar audio.
  - **Subir:** es un adjunto con `x-voice-note`, `x-duration-ms`, `x-waveform` y `Accept-Language`.
  - **Burbuja:** play/pausa, onda con progreso (se puede tocar para saltar), velocidad 1× / 1,5× / 2×, un punto para «sin escuchar» y reproducción continua de las notas seguidas.
  - **Transcripción:** antes de enviar cada nota se explica qué reciben Inworld (audio e idioma) y DeepSeek (transcripción, nombres y contexto). «Permitir esta solicitud» envía `x-ai-consent: 1`; «Continuar sin IA» envía la nota reproducible sin transcribir. Reintentar también exige permiso para esa solicitud. «Ver transcripción» trae texto copiable, resumen y asuntos sugeridos.
- **Textos:** `tools/strings_v4.py` los genera desde `apps/web/src/i18n.ts`: 100 de la web y 11 propios de Android (sobre todo la subida en segundo plano y el diálogo del micrófono).
- **Play Console:** la app ahora pide `RECORD_AUDIO` (notas de voz) y `FOREGROUND_SERVICE_DATA_SYNC` (subidas desde «Compartir»). Hay que declararlos en la ficha y en la sección de seguridad de los datos.

### Sidechats y menciones (SPEC-v4 §G, §H)

- **Sidechats:**
  - **Iniciar:** desde el menú del mensaje o deslizando la burbuja hacia la derecha. La hoja muestra el ancla como burbuja, las sugerencias (el autor, los mencionados y quienes más escriben), chips con avatar y «¿Qué quieres preguntar?» con foco. Con una sola persona, Enter envía.
  - **Pantalla ancha (≥ 840 dp):** split 60/40 con un conector curvo que sale de la burbuja ancla (con halo) y llega a la tarjeta del ancla; sigue al hacer scroll.
  - **Teléfono:** hoja con detents medio y grande, más una línea fina hasta el ancla. Se minimiza a una burbuja flotante con los avatares y los no leídos.
  - **Panel:**
    - La cabecera lleva avatares apilados, «Privado · solo ustedes N» y ⋯ (añadir persona, silenciar, llevar al hilo, salir).
    - Debajo va la tarjeta del ancla con «Ver en el chat».
    - En el compositor, el placeholder «Responde a … en privado» y las respuestas rápidas; «No sé, pregúntale a…» abre el diálogo para sumar personas.
  - **Bajo el ancla:** el chip-hilo con «Sidechat · N mensajes» (N = lastMessageSeq − 1, como la web), la última respuesta y un punto de no leídos. Si hay varios sidechats, «N sidechats» abre la lista. Una vez llevado al hilo, el chip se ve en verde: «✓ Llevado al hilo».
  - **Llevar al hilo:** propone un resumen (`POST /return/suggest`, con IA o con las últimas respuestas), editable, con vista previa. En el grupo aparece como «Desde un sidechat» (`mergedKind`).
  - **Push `TC_SIDE`:** Responder en línea envía al sidechat. Al tocar la notificación se abre el chat de origen con el sidechat desplegado (`chaggu://c/<origen>?side=<id>`); si el origen no se puede leer, se abre el sidechat a pantalla completa.
  - **Nombres:** los sidechats viejos «Consulta · …» se muestran como «Sidechat · …».
- **Menciones:**
  - **Buscador:** se abre al escribir «@» al inicio o tras un espacio. Muestra los participantes (primero quienes más escriben ahí), filtra sin tildes y agrega «@todos» en los grupos.
  - **Alguien de fuera:** «Laura no está en este chat · Añadir / Preguntarle en un sidechat».
  - **Token:** al elegir se inserta un token resaltado (`VisualTransformation`). Un retroceso lo borra entero y escribir dentro lo vuelve texto normal.
  - **Offsets:** son UTF-16, como los `String` de Kotlin (un emoji ocupa 2 o 4 unidades). El body se recorta antes de enviar y se corren los offsets. Al editar se mandan siempre las menciones.
  - **`droppedMentions`:** llega en el ACK o en la respuesta HTTP y se muestra como un aviso sutil.
  - **Burbuja:** cada mención va en negrita con el color de la persona. Si me mencionan a mí o a @todos, lleva fondo naranja suave y la burbuja una barra de acento. Tocar una mención abre la tarjeta de la persona con «Enviar mensaje».
  - **Inicio:** badge «@» junto a los no leídos, y la conversación sube en el orden aunque esté silenciada. La pastilla «@ Menciones N» abre la bandeja (`GET /mentions`, paginada con `before`).
  - **Notificaciones:** la mención llega aunque la conversación esté silenciada, salvo con el silencio «siempre». El título es «<autor> te mencionó».
- **Textos:** `tools/strings_v5.py` los genera desde la web: 50 claves. Solo 3 son propios de Android: dos respuestas rápidas que en la web aún no tienen versión en inglés y el título local de la notificación.

### Notificaciones push (FCM)

- **Contrato:** mensajes data-only según el contrato de `mobile-feedback`. Llevan `title`, `subtitle`, `body`, `badge`, `type` (message, reminder o event), `conversationId`, `messageId`, `authorId`, `authorName` y `authorAvatarUrl`; ver `core/PushPayload.kt`. El token se registra con `PUT /api/v1/push/token` (`provider: fcm`, `lang`) después del login. Al cerrar sesión el servidor borra el token.
- **Notificación:** usa `MessagingStyle` con la `Person` del autor y su foto. Crea un atajo de conversación de larga duración (`LocusId`), así aparece en la sección Conversaciones y se puede abrir como burbuja (`BubbleActivity`). Trae las acciones Responder (RemoteInput, sin abrir la app) y Marcar como leído. Hay tres canales: Mensajes, Recordatorios y Reuniones, todos con el sonido `tc_notify`. El badge es la suma de no leídos de las conversaciones no silenciadas.
- **Duplicados:** si el mismo mensaje llega por el socket y por push, se muestra una sola vez (se deduplica por `messageId`). Con la app en primer plano y el socket en vivo, el push se ignora.
- **Configuración Firebase:** `app/google-services.json` del proyecto `tiecoms` se mantiene fuera de git. `verifyReleaseFirebase` bloquea release si falta el archivo o no corresponde al proyecto/paquete de producción. Debug puede compilar sin el archivo, con push remoto desactivado. Para configurar otra máquina:
  1. Crear el proyecto de Firebase (o usar el GCP `tiecoms`) y agregar la app Android `com.chaggu.app` (el archivo puede traer también el cliente viejo `com.tiecoms.app`), con los SHA-256 de la clave de subida y de la firma de Play.
  2. Descargar `google-services.json` a `apps/android/app/`. Está en `.gitignore` y no se sube.
  3. En el servidor, configurar la cuenta de servicio de FCM (HTTP v1) según el README del API de `mobile-feedback`.
- **Antes de pedir el permiso:** en Android 13+ se muestra una explicación («Activa las notificaciones») antes de pedir `POST_NOTIFICATIONS`.
- **Burbujas:** la conversación embebida conserva su notificación al reanudarse; cancelarla haría que Android cerrara la burbuja. La conversación a pantalla completa sí cancela el aviso. `BubbleDeliveryUiTest` comprueba ambas rutas contra un fixture local. El usuario controla las burbujas en los ajustes de Android y debe conceder el permiso de notificaciones.
- **Entrega en segundo plano:** el callback FCM publica la notificación antes de retornar, usando el avatar de caché o el ícono local. No espera descargas ni depende de una coroutine fuera del ciclo de vida del servicio.
- **Registro fiable:** al restaurar la sesión, volver al primer plano, recuperar conexión o conceder el permiso, se registra el token con hasta tres intentos. Se respeta el permiso de notificaciones y se interrumpe el reintento si ya no hay sesión.
- **Verificación:** `PushDeliveryTest` bloquea el hilo principal y usa un avatar inaccesible para comprobar publicación dentro del callback, acciones y deduplicación. `PushRegistrationTest` cubre reintentos, cancelación y sesión/permiso. `FcmProvisioningTest` se ejecuta explícitamente para obtener un token real del proyecto de Firebase y lo guarda solo en el archivo privado `files/fcm-test-token`, sin imprimirlo.

## Estructura

```
app/src/main/java/com/tiecoms/app/
  core/            Kotlin puro (JVM): DTO tolerantes, eventos, Socket.IO propio, cliente, SSO/PKCE, deep links,
                   SplashChoreo (coreografía), Bring (interpretar WhatsApp y correo)
  platform/        Keystore (refresh token), SharedPreferences, SoundPool, notificaciones (MessagingStyle, atajos,
                   burbujas), FCM (TcMessagingService, NotificationActionReceiver), recorte de fotos
  ui/              AppRoot (pestañas y rutas), Splash, AuthScreens, HomeScreen, ConversationScreen, ChatDialogs,
                   IssuesScreens, AgendaScreens, MoreScreens (Trazo, Recordatorios, Compartir, Dominios, Eliminar cuenta),
                   WhatsAppScreen, OtherScreens (Detalles, Ajustes, Invitación), Widgets
tools/strings_v2.py  textos v2 (es/en) copiados de apps/web/src/i18n.ts → res/values{,-es}/strings_v2.xml
tools/strings_v3.py  textos v3 leídos de apps/web/src/i18n.ts (mobile-feedback) → strings_v3.xml
```

Hay unos pocos textos que la web todavía no tiene: dominios, eliminar cuenta, «Calendario del teléfono» y los avisos de reunión. Están marcados como «nativo» en `tools/strings_v2.py`, para copiarlos igual en iOS.

## Compilar

```bash
export JAVA_HOME=/opt/homebrew/opt/openjdk@17
echo "sdk.dir=/opt/homebrew/share/android-commandlinetools" > local.properties   # no se commitea
./gradlew :app:assembleDebug
```

**Servidor en debug.** Mantén pulsado el logo en Login o usa `adb shell am start -n com.chaggu.app/com.tiecoms.app.MainActivity -e apiUrl http://10.0.2.2:3041`. El emulador ve el host en `10.0.2.2`. El HTTP sin cifrar se permite solo en debug.

## Probar

Nunca contra producción. El API de pruebas es `http://localhost:3041` (base `tiecoms_mobile`, con worker). El 3042 lleva la rama `account-deletion`. Los scripts de Node necesitan `node_modules`; `realtime-peer2-android.mjs` los toma de `NODE_ROOT`.

```bash
# 1. JVM: unitarias + integración en vivo (dos clientes reales A y B contra 3041) + eliminar cuenta contra 3042
API_URL=http://localhost:3041 FIXTURE_OUT=/tmp/fx.json node scripts/mobile-fixture.mjs
TIECOMS_FIXTURE=/tmp/fx.json TIECOMS_PEER_DIR=<carpeta con scripts/ y node_modules> TIECOMS_DELETE_API=http://localhost:3042 \
  ./gradlew :app:testDebugUnitTest

# 2. UI en el emulador (conviene -gpu host: con swiftshader y la máquina cargada, el splash se traba)
./gradlew :app:installDebug :app:installDebugAndroidTest
adb shell am instrument -w -e apiUrl http://10.0.2.2:3041 -e class com.tiecoms.app.SplashUiTest com.chaggu.app.test/androidx.test.runner.AndroidJUnitRunner
FIXTURE=/tmp/fx.json API_URL=http://localhost:3041 NODE_ROOT=<carpeta con node_modules> node scripts/realtime-peer2-android.mjs &
adb shell am instrument -w -e apiUrl http://10.0.2.2:3041 -e email <a.email> -e password <password> -e conversationId <id> \
  -e class com.tiecoms.app.LiveUiTest com.chaggu.app.test/androidx.test.runner.AndroidJUnitRunner
adb pull /sdcard/Android/data/com.chaggu.app/files/   # splash-*.png, ui-*.png
```

- **v3** (chats `multi`, vista previa, perfil y archivos) necesita un API con almacenamiento y worker. Se probó con una base propia en el Postgres Docker (`tiecoms-sso-pg`, puerto 55432, base `tiecoms_android_v3`), el S3 falso de main (`node apps/api/test/fake-s3.mjs 59044`) y el API en el 3044 (`S3_BUCKET=local S3_ENDPOINT=http://localhost:59044 AWS_ACCESS_KEY_ID=x AWS_SECRET_ACCESS_KEY=y`, con `src/server.ts` y `src/worker.ts`). `V3DecodingTest` y `V3ApiContractTest` corren sin servidor.
- `TIECOMS_PEER_DIR` debe tener `scripts/` copiado (no enlazado) junto a `node_modules`: Node resuelve los módulos desde la ruta real del script.
- **`SplashUiTest`** usa UiAutomator con el reloj real; la regla de Compose usa un reloj virtual. En debug, las etiquetas de prueba se exponen como `resource-id`.
- **`LiveUiTest`** recorre login → pestañas → conversación → eco del par → pulsación larga → fijar («visto fijado: 1» del par) → editar («visto editado: …» del par) → compartir con `ACTION_SEND` → deep links → rotación.
- **v3 feedback (3043, rama `mobile-feedback`):**
  ```bash
  API_URL=http://localhost:3043 FIXTURE_OUT=/tmp/fx3043.json node scripts/mobile-fixture.mjs
  TIECOMS_FIXTURE=/tmp/fx3043.json ./gradlew :app:testDebugUnitTest --tests '*LiveV3Feedback*'
  FIXTURE=/tmp/fx3043.json API_URL=http://localhost:3043 NODE_ROOT=<node_modules> node scripts/realtime-peer2-android.mjs &
  adb shell am instrument -w -e apiUrl http://10.0.2.2:3043 -e email <a.email> -e password <pw> -e conversationId <id> -e peerId <b.id> \
    -e class com.tiecoms.app.FeedbackUiTest,com.tiecoms.app.CropEditorUiTest com.chaggu.app.test/androidx.test.runner.AndroidJUnitRunner
  ```
  - `FeedbackUiTest` recorre: jerarquía de Inicio → menú de la lista → avatares → menú anclado del mensaje (toque fuera y clic derecho) → lateral → respuesta en privado → barra de asuntos → comentario → foto del grupo → push de FCM simulado con `TcMessagingService.handle` (verifica `MessagingStyle`, atajo, burbuja, acciones y badge) → Responder desde la notificación.
  - `CropEditorUiTest` recorta una foto real y verifica un JPEG de 512 × 512 de ≤ 3 MB.
  - `FeedbackV3Test` corre en la JVM sin servidor.
- **v4 (3043, `mobile-feedback` 6f58087 / 1fa4c21 / cbeebe7):** `ShareV4Test` corre en la JVM. `LiveV4ShareTest` prueba adjuntos, miniaturas, envío a 2 conversaciones, descarga, reenvío, borrado, `lastHumanPreview`, límites y grupos en espacio. `LiveV4ChatsVoiceTest` prueba asuntos, reuniones y recordatorios en directos, el aviso `event.soon` y las notas de voz. `ShareUiTest` recorre en el emulador la hoja de compartir del sistema con Direct Share, `ShareActivity` con 3 fotos de la galería, la cuadrícula, el visor, las pestañas y «Nuevo chat». `LiveUiTest` ya comparte por `ShareActivity`.
- **§G y §H (3043):** `SidechatTest` y `MentionsTest` corren en la JVM. `LiveSidechatTest` prueba el sidechat, la respuesta, el resumen de IA y «Llevar al hilo» con `mergedKind`. `LiveMentionsTest` prueba offsets con emoji, recorte, `unreadMentions`, la bandeja, `droppedMentions`, @todos y la edición. `SidechatUiTest` corre en teléfono y en pantalla ancha (`adb shell wm size 2560x1600; adb shell wm density 320`). `MentionsUiTest` recorre el buscador, el token, el retroceso, el resaltado, el badge y la bandeja.
- **App Links `https://`:** sin un `assetlinks.json` válido, Android 12+ abre Chrome. Para probar sin verificar: `adb shell pm set-app-links-user-selection --user 0 --package com.chaggu.app true all`.

## Firmar

La firma de subida se lee del entorno o de `-P`, nunca del repo:

- `TIECOMS_UPLOAD_STORE=/Users/danny/Documents/EntreEmpresas/tiecoms/.secrets/android-upload.jks`
- `TIECOMS_UPLOAD_ALIAS=tiecoms-upload` (es el valor por defecto)
- `TIECOMS_UPLOAD_PASSWORD_FILE=/Users/danny/Documents/EntreEmpresas/tiecoms/.secrets/android_upload_password` (la misma contraseña sirve para el almacén y para la clave)

```bash
S=/Users/danny/Documents/EntreEmpresas/tiecoms/.secrets
TIECOMS_UPLOAD_STORE=$S/android-upload.jks TIECOMS_UPLOAD_PASSWORD_FILE=$S/android_upload_password ./gradlew :app:bundleRelease
jarsigner -verify app/build/outputs/bundle/release/app-release.aab
keytool -printcert -jarfile app/build/outputs/bundle/release/app-release.aab   # SHA256 12:2C:D6:…:F4:B7
```

El release lleva R8 y reducción de recursos. Las reglas de serialización están en `proguard-rules.pro`.

## Publicar en Google Play Console

1. **Crear la app.** Nombre «Chaggu», idioma predeterminado español, gratuita.
2. **Play App Signing.** Google genera la clave de firma de la app. Se sube el AAB firmado con la clave de subida `tiecoms-upload`, cuyo SHA-256 es `12:2C:D6:DA:89:5C:D5:D6:39:55:D9:C4:0A:9A:89:80:41:51:94:98:59:A6:40:E9:29:A5:02:2D:13:41:F4:B7`.
3. **App Links.** Copia el **SHA-256 del certificado de firma de la app** desde Integridad de la app › Firma de apps y agrégalo a `sha256_cert_fingerprints` de `/.well-known/assetlinks.json` en los hosts de `chaggu.com` (y mientras sigan activos, en los de `tiecoms.com`), junto al de subida. Sin ese valor, los enlaces `https` abren el navegador. Las rutas nuevas (`/asuntos`, `/agenda`, `/trazo`, `/whatsapp`, `/share`, `/ajustes`) no requieren cambios en `assetlinks.json`, que cubre todo el dominio.
4. **Ficha de Play Store.**
   - Ícono: `play-512.png`, junto a este README (ícono Chaggu, generado desde `chaggu-marca/definitivo/chaggu-appstore-1024.png`).
   - Gráfico de funciones: 1024×500.
   - Categoría: Empresa. Contacto: admin@chaggu.com.

   Capturas sugeridas (teléfono, en español; en el scratchpad de pruebas hay versiones de referencia):
   1. Splash «Un solo hilo» (fotograma del logo con el eslogan).
   2. Inicio con los accesos y los espacios.
   3. Conversación entre dos empresas, con respuesta citada y mensaje reenviado desde WhatsApp.
   4. Menú de pulsación larga.
   5. Asuntos con estados.
   6. Agenda con la tarjeta de la reunión y el RSVP.
   7. WhatsApp organizado por categorías.
   8. Modo oscuro.

   Textos de la ficha:

   | Campo | ES | EN |
   |---|---|---|
   | Nombre | Chaggu | Chaggu |
   | Descripción corta | «Un solo hilo entre las empresas con las que trabajas.» | «One thread across the companies you work with.» |
   | Descripción completa | «Chaggu conecta a personas, empresas y bots en un mismo lugar. Cada empresa conserva su identidad y cada persona ve solo su alcance. Conversa en espacios compartidos con clientes y proveedores; convierte mensajes en asuntos con responsable y fecha; agenda reuniones con confirmación; deriva una conversación para resolver algo aparte y devuelve el resultado; recibe recordatorios; trae mensajes desde WhatsApp, Slack o el correo con su origen; y organiza tus grupos de WhatsApp personal y Business. Cada empresa. Cada canal. Un solo hilo.» | «Chaggu connects people, companies and bots in one place. Each company keeps its identity and everyone sees only their own scope. Talk in spaces shared with clients and suppliers; turn messages into issues with an owner and a date; schedule meetings with RSVPs; branch a conversation to solve something separately and bring the result back; get reminders; bring messages from WhatsApp, Slack or email with their origin; and organise your personal and Business WhatsApp groups. Every company. Every channel. One thread.» |

5. **Contenido de la app.**
   - **Privacidad:** `https://www.chaggu.com/privacidad/`.
   - **Borrado de cuenta:** dentro de la app (Ajustes › Eliminar cuenta). Enlace web: `https://www.chaggu.com/eliminar-cuenta/`.
   - **Anuncios:** no.
   - **IARC:** los usuarios interactúan entre sí y comparten contenido.
   - **Público:** mayores de 18.
   - **Seguridad de los datos:** nombre, correo, identificadores de usuario y dispositivo, mensajes, actividad en la app (inicio de sesión, última actividad de sesión y confirmaciones de lectura) y, de forma opcional, cargo/área, foto de perfil, archivos, reuniones, reportes, chats y contactos de WhatsApp de una cuenta conectada (sin permiso para acceder a la agenda del teléfono). La actividad de uso está vinculada al usuario y se utiliza para el funcionamiento de la app. Los datos viajan cifrados en tránsito. Declara los fines y la retención según la política publicada; el contenido compartido se muestra a los participantes autorizados.
   - **Cuenta demo para la revisión:** crea una cuenta en producción, por ejemplo `admin@chaggu.com`, con una empresa y un espacio de ejemplo con otra cuenta demo de otra empresa. Pon las credenciales en «Acceso a la app». No uses las cuentas de prueba de 3041, que no existen en producción.
6. **Permisos y por qué:**

   | Permiso | Uso |
   |---|---|
   | `INTERNET` | API y tiempo real |
   | `ACCESS_NETWORK_STATE` | Reconectar al volver la red |
   | `POST_NOTIFICATIONS` | Mensajes, recordatorios y reuniones |

   | `RECORD_AUDIO` | Grabar notas de voz, tras permiso del usuario |
   | `FOREGROUND_SERVICE` / `FOREGROUND_SERVICE_DATA_SYNC` | Subidas iniciadas al compartir, con progreso y Cancelar en la notificación |

   La cámara se abre con la app del sistema; no se pide permiso `CAMERA` propio. No se piden contactos ni ubicación. El QR de WhatsApp lo muestra la app.
7. **Pruebas internas.** Crea la versión, sube `app-release.aab` y agrega a los testers. Verifica login, SSO, envío, notificaciones, compartir desde WhatsApp y los enlaces `https`, que con la app de Play ya deberían verificar.

## Pendientes y puntos de extensión

- **Push remoto (FCM):** `com.chaggu.app` está registrado en el proyecto `tiecoms`; el AAB 1.6.0 (14) incluye los recursos del cliente de Firebase correcto y conserva la entrega síncrona y los reintentos de registro. `google-services.json` sigue fuera de git. El 26 de septiembre de 2026, un FCM real despertó `com.chaggu.app` 1.6.0 (13) en un emulador con el proceso cerrado y mostró su notificación y burbuja. El build 14 corrige que la burbuja se cerrara al abrirse; su regresión y apertura persistente se verifican aparte con notificaciones sintéticas locales. Las preferencias de burbujas siguen dependiendo del usuario y del sistema.
- **Backend de publicación:** eliminación de cuenta, reportes y bloqueo están integrados en `main` (`e679a10`) y verificados en producción el 24 de septiembre de 2026. El bloqueo de mensajes directos se aplica en el servidor, no solo en la interfaz.
- **SSO en vivo:** 3041 no tiene credenciales de Google/Microsoft y `/start` responde 503 `sso_unavailable` (controlado). El canje está probado con MockWebServer. Falta la prueba real en producción.
- **WhatsApp:** en pruebas no hay WhatsApp real. Los estados y la interfaz se probaron con el API (lista vacía) y con MockWebServer (cuentas, QR, chats, vínculo). Falta una prueba con una cuenta real.
- **Dominios:** falta la verificación real con DNS.
- **Gestión de miembros:** la web tiene más herramientas de administración (crear grupo, invitar, quitar miembros) que no se portaron; crear espacio sí está desde Inicio.
