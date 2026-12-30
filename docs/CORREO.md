# Correo y WhatsApp en el chat

Cuando llega un correo o un WhatsApp que hay que hablar con el equipo, se lleva a un grupo, a un DM o a una tarea. En el chat aparece como una tarjeta, igual que la de un evento, con el icono de Gmail, de Outlook o de WhatsApp. El equipo lo comenta en su hilo. Después, quien lo trajo lo responde o programa la respuesta sin salir de chaggu. Diseño aprobado por Danny el 29-sep-2026: https://claude.ai/artifact/6UF8uafA12q67FX6wrBVyJ

## Reglas de producto

- **No se guarda la bandeja.** La lista, la búsqueda y el correo abierto se leen en vivo de Gmail u Outlook con el token de cada persona.
- **Solo se guarda lo que se comparte:** remitente, destinatarios, asunto y el texto del correo que alguien lleva a un chat. El texto nuevo se recorta sin el historial citado ni la firma. El original completo se trae en vivo al pedirlo.
- **Los adjuntos se bajan bajo demanda** del buzón de quien compartió, cuando alguien los abre. No se guardan. Si esa persona desconecta su correo, la tarjeta dice «pídeselo a …».
- **La lista.** Por defecto muestra los últimos 50 de Recibidos › Principal, sin promociones. Las pestañas son:
  - Gmail: Principal, Notificaciones, Promociones, Social, Foros y Todo.
  - Outlook: Prioritarios, Otros y Todo.
- **La búsqueda** llega a todo el buzón, también a los correos viejos. Filtros: palabras, fecha (hoy, 7 días, 30 días, este año, más de un año o entre dos fechas), De, Para, Con adjuntos, No leídos y Etiqueta o Categoría. Al buscar, la pestaña pasa a Todo, salvo que la persona haya elegido una.
- **Recibido ↙ y enviado ↗ se distinguen** en la lista, en la tarjeta (borde azul o verde azulado) y en el estado («Por responder» o «Enviado por ti»).
- **Dos entradas, un solo gesto:** Más › Correo › «Llevar a un chat», o el ＋ del chat › Correo. Desde el chat, el destino ya viene elegido.
- **El hilo tiene un solo compositor con dos modos:**
  - «Comentar al equipo»: el remitente nunca lo ve.
  - «Responder a …»: solo aparece para quien trajo el correo, porque sale de su buzón. Responde a todos menos a uno mismo y el CC se puede editar. gg redacta con lo que dijo el hilo, y se pueden adjuntar archivos del chat. Con ▾ se programa: en 1 h, en 3 h, mañana 9:00, el lunes 9:00 o una fecha elegida.
- **Tarea desde el correo:** responsable, fecha y la casilla «cerrar cuando se responda».
- **WhatsApp:** clic derecho o pulsación larga sobre un mensaje en la pantalla WhatsApp › «Comentar en chaggu…». Queda una tarjeta verde con el mensaje citado. Solo el dueño de la cuenta de WhatsApp puede compartir sus mensajes.
- **No hay avisos de correo nuevo.** Eso ya lo hace Gmail u Outlook.

## Permisos (se piden una sola vez al conectar)

| Para qué | Gmail | Outlook (Graph, delegados) |
|---|---|---|
| Lista, búsqueda, abrir, adjuntos | `gmail.readonly` | `Mail.ReadWrite` |
| Responder y programar | `gmail.send` | `Mail.Send` |
| Enviar con adjuntos pesados (borrador que sale enseguida) | — | `Mail.ReadWrite` |
| Seguir conectado | refresh token (`access_type=offline`) | `offline_access` |

La conexión es independiente de la de Reuniones: tiene su propia tabla `mail_connections` y su propio consentimiento. Usa las mismas redirect URI del login (`/api/v1/auth/{google|microsoft}/callback`), y el `state` con prefijo `mail_` distingue el flujo. Como en Reuniones, el callback no activa nada. Entrega un recibo de un solo uso, y ese recibo solo lo canjea el navegador que empezó el flujo, con su prueba PKCE (`POST /mail/connect/confirm`).

Programar no necesita un permiso extra: chaggu guarda la respuesta en `mail_replies` y el worker la envía a la hora elegida. Al enviarla se borra el texto, porque la respuesta queda en los Enviados de la persona.

**Desde la app de Mac o Windows** el permiso se da en el navegador, porque Google no lo deja dar en una ventana incrustada. Por eso la app manda `platform: 'desktop'` y el servidor devuelve a `chaggu://correo?…` (igual `chaggu://teams?…` y `chaggu://ajustes?…` en Teams y Reuniones): la prueba de quien empezó quedó en la ventana de la app, y el navegador no podría terminar. La web y las versiones viejas del escritorio siguen con `web` (`apps/web/src/oauth-return.ts`).

Dos respuestas que no son un error de la persona:
- `error=missing_permission`: Google pone una casilla por permiso y deja seguir sin marcarlas. No se conecta nada y la tarjeta de Gmail pide marcarlas todas. No se revoca lo que sí marcó: ese mismo permiso puede ser el de Reuniones.
- `mail_api_off` (503): la Gmail API está apagada en Google Cloud. Al prenderla, el correo carga solo; no hay que reconectar.

**Al eliminar la cuenta** se van las conexiones de correo, Teams y reuniones con sus credenciales (a Google se le retira el permiso), los hilos fijados o asociados, la libreta y las marcas privadas; lo que iba a salir se cancela. En la libreta de los demás esa persona queda como alguien de fuera, por su correo o su número (`forget` en `mailbox.ts`, `teams.ts`, `meetings.ts` y `contact-book.ts`). Una tabla nueva que guarde algo privado de una persona se agrega ahí: la prueba falla sola si guarda credenciales (`*_enc`).

**Redactar con gg** manda a DeepSeek quién escribió, el asunto, el texto de ese correo y los comentarios del equipo. Por eso el servidor pide el permiso de IA de la persona (`users.ai_consent_at`, 403 `ai_consent_required`), el mismo de gg en los chats; la caja de respuesta dice siempre qué se lee y lo pide la primera vez. Google lo exige para lo que sale de Gmail, y la política de privacidad lo promete.

### Lo que hay que configurar

1. **Google Cloud (proyecto `tiecoms`):** activar la **Gmail API** y agregar `gmail.readonly` y `gmail.send` en la pantalla de consentimiento (Data Access). `gmail.readonly` es un permiso **restringido**: exige verificar la app y una evaluación de seguridad cada año (CASA). No pedir más de lo que se usa: cada permiso hay que justificarlo y mostrarlo en el video. Mientras sale, Google muestra «app no verificada» y deja conectar a 100 personas en total.
2. **Microsoft Entra (app «Chaggu»):** permisos delegados `Mail.ReadWrite` y `Mail.Send` de Microsoft Graph. Ya están puestos (dic-2026), igual que `Chat.ReadWrite` y `Calendars.ReadWrite`.
3. **Servidor** (`shared/api.env`):
   - `MAIL_ENABLED=true`. Opcional: `MAIL_TOKEN_KEY`, que si falta se deriva de `JWT_SECRET`; si cambia, hay que volver a conectar.
   - `CHANNELS_ORGS`: a quién le sale (abajo).

### A quién le sale

`CHANNELS_ORGS` son ids de empresa separados por comas: Gmail, Outlook y Teams solo le salen a la gente activa de esas empresas. Vacía, le salen a todo el mundo; mal escrita, a nadie. Está puesta mientras Google y Microsoft verifican la app: a los demás, Google les muestra un aviso que asusta y Microsoft casi nunca los deja pasar. Dos excepciones (`apps/api/src/modules/channel-access.ts`):

- A la gente de una empresa cuyo administrador ya aprobó chaggu en Microsoft se le abren Outlook y Teams, no Gmail.
- Quien ya tenía una cuenta conectada la conserva.

A quien no le sale, el servidor también le niega conectar (`provider_closed`). Los correos que alguien lleva a un chat los sigue viendo todo el grupo: eso depende de `features.mail`, y poder conectar, de `features.mailbox` y `features.teams`. Las apps de iPhone y Android todavía no conocen `mailbox`: ahí la entrada a Correo les sale a todos, y adentro dice que aún no está abierto para su empresa.

### Que lo apruebe el administrador

Muchas empresas no dejan que su gente conecte Outlook o Teams hasta que un administrador apruebe la app en Microsoft. Para eso está **app.chaggu.com/microsoft**, que se abre sin cuenta: explica qué se pide y lleva a Microsoft (`GET /auth/microsoft/approve` → `adminconsent`). Aprueba de una vez correo, Teams y calendario para toda la empresa, y no conecta a nadie.

- A la persona se lo dice la tarjeta de Outlook, la de Teams y Ajustes › Reuniones, con el enlace para copiar. Si Microsoft la devuelve por eso (AADSTS65001, 90094 o 90095), sale abierto.
- Al volver se guarda qué organización aprobó (`ms_approvals`) y de qué organización es cada dominio de correo (`ms_domains`, lo responde Microsoft). Solo sirve para mostrarle los botones a su gente; el permiso lo da Microsoft cada vez.
- Quien aprueba tiene que ser administrador global, de aplicaciones o de aplicaciones en la nube. Se quita en Entra › Aplicaciones empresariales › Chaggu.
- Microsoft muestra la app como no verificada. Para verificarla hay que registrarla otra vez desde la organización de la empresa: una app registrada con una cuenta personal no se puede verificar.

## API

| Ruta | Qué hace |
|---|---|
| `GET /mail/connections` · `POST /mail/connect/:provider` · `POST /mail/connect/confirm` · `DELETE /mail/connections/:provider` | Conexión |
| `GET /mail/messages?provider&box&category&q&from&to&after&before&attachments&unread&label&page` | Lista o búsqueda en vivo (caché de 60 s; `fresh=1` la salta) |
| `GET /mail/messages/:provider/:id` | Correo completo en vivo (vista previa) |
| `POST /mail/share` | Llevar a un chat: crea `shared_emails` y el mensaje de sistema `mail.shared` |
| `GET /mail/shared/:id` · `GET /mail/shared?ids=` | Tarjeta(s) sin cuerpo; hasta 50 por lote. `?full=1` trae el cuerpo |
| `GET /mail/shared/:id/original` | El correo tal cual está en el buzón (con historial y firma), en vivo y sin guardar |
| `GET/POST /mail/shared/:id/comments` | Hilo. Aviso agrupado `mail.comments` en el chat |
| `GET /mail/shared/:id/attachments/:att` | Adjunto bajo demanda |
| `POST /mail/shared/:id/draft` | gg redacta |
| `POST /mail/shared/:id/reply` · `DELETE …/reply` | Responder ya o programar (`sendAt`); cancelar lo programado |
| `POST /mail/shared/:id/task` | Tarea enlazada |
| `POST /whatsapp/share` | «Comentar en chaggu» desde un mensaje de WhatsApp (`wa.shared`) |

Mensajes de sistema nuevos: `mail.shared`, `mail.comments`, `mail.replied`, `mail.reply_failed` y `wa.shared`. Evento en vivo nuevo: `mail.updated`. Las apps que no los conozcan deben mostrar el texto de `sys.*` o ignorarlos.

## Ver el correo con su diseño (30-sep-2026)

- En la tarjeta, «▾ Ver correo» (o tocar el resumen) lo abre ahí mismo; «⤢ Abrir en panel» sigue llevando al panel.
- `GET /mail/shared/:id/html` trae el HTML en vivo del buzón de quien lo compartió, como `/original`: no se guarda. `safeHtml` (modules/mail-html.ts) quita scripts, marcos, formularios, meta/base/link, atributos on* y enlaces javascript:.
- La web lo pinta en un iframe `sandbox` sin scripts (solo abrir enlaces en otra pestaña) y encoge los boletines de 600 px al ancho de la tarjeta. «Ver solo el texto» vuelve al texto.
- Las imágenes pasan por `/api/v1/mail/img/<url>.<firma HMAC>`: la app solo carga imágenes propias (CSP `img-src 'self'`) y así el remitente no ve la IP de quien lee. Máx. 3 MB, solo PNG/JPEG/WebP/GIF, con la misma protección SSRF de las vistas previas.
- Sin HTML (o en el texto), las direcciones de las imágenes («header-logo [http://…png]») se quitan y los enlaces quedan como «dominio ↗» (web/src/mail-text.ts).

## Leer un correo (29-dic-2026)

La ventana de un correo que alguien llevó a un chat es `MailDrawer` (`Mail.tsx`). El encabezado (`MailMeta` en `MailHead.tsx`) es el mismo en la lista de Correo, en los paneles y en «Correo original».

- **El correo sale entero** y baja todo junto, encabezado y texto. El texto no tiene su propia barra: con `overflow: auto` dentro de una columna flexible, en una ventana baja se encogía hasta un renglón. Por eso lo de adentro va con `flex-shrink: 0`. Solo si se abre para ver los comentarios sale recortado, con «Ver el correo completo».
- **Abajo solo hay dos botones,** «Responder a …» y «Comentar al equipo». La caja se abre al tocarlos y se oculta con ⌄. Nada de lo escrito se pierde al ocultarla o al pasar de una a otra: ni el comentario, ni la respuesta con su CC y sus adjuntos.
- **Quien lo mandó y a quienes les llegó se pueden tocar,** y se abre su ficha, estén o no en chaggu. No se tocan: yo, las direcciones automáticas y un WhatsApp, que no trae dirección. En el correo que llevó otra persona, el buzón de donde salió es de ella (`owner`). Si va a seis o más, salen cuatro y «Ver N más».
- **Las acciones van debajo:** «Por responder» abre la respuesta; «Crear tarea» o «Ver tarea». «Abrir en Gmail» le sale solo a quien lo trajo. Al bajar, el asunto pasa a la barra de arriba.
- **Lo que se abra desde el correo queda encima** (`openCard`, no `openDialog`, que lo cerraría). «‹», Esc y «atrás» en el celular vuelven al correo.

## Hilos como chat (28-dic-2026)

Lo hablado por correo con una persona, un grupo o una empresa se ve como un chat: en la ficha, en la gente de la relación (docs/GRUPOS.md › Su gente) y en el chat, con las pestañas Todo, chaggu, Correo, WhatsApp y Teams (docs/TEAMS.md). Cada pestaña solo sale si quien mira conectó esa cuenta y hay algo que mostrar. Si el chat tiene temas, los canales se recogen en un solo botón (`ChannelBar.tsx`).

- **Es privado.** Los hilos se leen en vivo del buzón de quien mira y no se guardan. Los demás solo ven lo que esa persona lleve al chat.
- **Libreta privada** (`contact_addresses`): qué correos son de quién. La escribe cada persona, o confirma una sugerencia que salió de su propio buzón. chaggu nunca revela el correo de otra persona. Cada quien puede tener varias direcciones, de trabajo o personales. De quien no está en chaggu también se guardan: van con la dirección por la que se le conoce (`outside`), y pasan a su perfil cuando entra a chaggu.
- **Agregar un correo o un número** es una sola caja (`AddField` en `CanalesFicha.tsx`, reglas en `add-contact.ts`): se escribe como sea y chaggu reconoce qué es. Completa el indicativo con los países de la persona y los míos (`phoneGuesses` en `contracts/people.ts`), dice si faltan números y, si hay varias opciones, pregunta de qué país es. Al guardar se puede deshacer. Una misma dirección no puede quedar en dos personas.
- **Hilos de un grupo:** salen los que coinciden con las direcciones guardadas de sus miembros. También se puede poner un hilo a mano o quitar uno (`mail_thread_links`), y eso solo cambia lo que ve quien lo hizo. Donde se permite el anonimato no se busca por miembros.
- **Responder:** antes de enviar se muestra a quiénes les llega, uno por renglón. Si los destinatarios cambiaron, la API responde `recipients_changed` y no envía. Si el hilo se abrió en varios, abajo (Un hilo es un árbol).
- **Para, Cc y Cco:** se escribe un nombre y salen las personas conocidas (mi libreta y los hilos que ya vi; `correo-nuevo.ts`), o se pega una lista de direcciones como se copie. Nadie queda en dos renglones. Si se cambia a quiénes les llega una respuesta, se guarda la diferencia: quien entre al hilo mientras tanto también la recibe. **La copia oculta solo la ve quien la mandó**, y no va en la tarjeta si después se lleva el hilo a un chat.
- **Adjuntos:** con el clip, arrastrando o pegando. Hasta 20 archivos y 25 MB por correo (`MAX_MAIL_FILES`). No se guardan en chaggu: salen directo por el buzón de la persona.
- **«Ver cómo llega»** muestra el correo como lo verá quien lo recibe, antes o después de enviarlo: quién lo manda, a quiénes, el asunto y los adjuntos.
- **Quien ya no trabaja ahí** (docs/GRUPOS.md) no entra en un correo al grupo; al escribir sale de último y en gris, y si se pone a mano, chaggu avisa.
- **Llevar el hilo entero:** se guarda una copia de los mensajes de ese momento (`shared_emails.thread`). Lo que llegue después no se comparte, y lo que se habló aparte tampoco. En vivo la tarjeta viaja sin texto y cada cliente lo pide.
- **Texto citado y firmas:** los corta `packages/contracts/src/mail-chat.ts`, con los avisos legales, el «Enviado desde mi iPhone» y el del antivirus. «Cordial saludo,» al empezar es un saludo, no la despedida; la posdata se queda; lo escrito debajo de un hilo muy largo no se pierde. Un aviso legal se reconoce por varias de sus señas juntas: quien escribe «este mensaje es confidencial, no lo reenvíes» sí se lee. El original siempre se puede abrir.
- **Una persona con dos direcciones** (`personKey` en `mail-chat.ts`): se reconoce por las letras de su nombre y apellido, que casi siempre son las de su correo. Es un parecido, no una prueba: por eso el hilo siempre lo dice donde pasa («Rosa Vela aparece con otro correo: …»). En un hilo de facturas, un dominio parecido puede ser un engaño.
- **El título** va sin los «Re:» y «Fwd:». La respuesta sale con el asunto del correo que se contesta, y la vista previa muestra ese mismo (`reply.subject`).
- **«Todo»** junta los canales por fecha. **Cada hilo de correo es un solo renglón**, con lo último, cuántos van y si falta responder: al tocarlo se abre la conversación. Un hilo de veinte correos no puede tapar lo que se habla. Lo de chaggu queda leído cuando pasa por la pantalla, igual que en su pestaña. Los avisos (una llamada, alguien que entró) salen en un renglón.
- **Se escribe siempre por chaggu** (`routeOf` en `canales.ts`), sin importar por dónde escribió la otra persona. En «Todo», lo que falta contestar sale encima de la caja con el botón «Responder por WhatsApp» o «Responder por correo»; ese envío va por ahí y la caja vuelve a chaggu. Las pestañas Correo y WhatsApp envían por su canal y tienen a mano «Escribir en chaggu», que lleva la cita. Contestar en chaggu quita lo pendiente de los otros canales. A quien le cerraron la cuenta no se le ofrece chaggu, porque ya no lee ahí. Un chat se abre siempre en la pestaña chaggu, también si se dejó en Correo (`toChaggu` en `canales-base.ts`).
- **Abrir un chat no carga los otros canales.** Se piden solo los mensajes de chaggu, igual que antes. Lo de correo, WhatsApp y Teams se trae al tocar su pestaña o al abrir la ficha. Con la app ya quieta se pide una vez la libreta (con quién hay algo en cada canal, sin mensajes), que es lo que decide qué pestañas salen. Las pantallas de los otros canales van en archivos aparte y no pesan al arrancar. `arranque.test.ts` cuida que siga así.
- **El resumen de cada renglón** va sin despedida ni firma (`cleanSnippet` en `people.ts`): una firma larga no puede hacer ver un «gracias» como algo por responder.
- **La pantalla Correo** pone un renglón por conversación (`byThread` en `canales.ts`): lo último que llegó, cuántos correos son y quiénes escribieron. Al abrir uno se ve la conversación completa, y «Correo original» muestra el correo como llegó. Lo que la persona escoja se recuerda en ese equipo. Un correo suelto se abre como llegó. Para escoger cuál llevar a un chat, la lista sigue mostrando los correos uno por uno.
- **Hay una sola caja para contestar** (`ThreadBox` en `Canales.tsx`): la misma en la conversación, debajo de un correo suelto, en «Correo original» y en los paneles. Siempre dice a quiénes les llega y nunca deja a nadie por fuera de esa cuenta, tampoco en un celular angosto («para Inés + 3»). Antes, un correo suelto se contestaba con otra caja que decía «Para Inés» y les mandaba copia a los demás sin decirlo. Si el hilo no se pudo leer no hay dónde escribir, porque no se sabe a quiénes les llegaría: se vuelve a intentar. Al enviar, la ventana pasa a la conversación, con lo que se contestó a la vista.
- **`POST /mail/messages/:provider/:id/reply`** queda para el conector de IA (`reply_email`) y las apps sin actualizar, que solo dicen a quién se le contesta: le llega solo a quien lo escribió, salvo que pidan copias en `cc`, y la respuesta trae `to` y `cc` con quienes la recibieron.
- **Rebotes:** si el servidor de correo avisa que una dirección ya no existe, la conversación lo dice en un renglón, la caja de escribir lo advierte y la respuesta nunca va al robot. La lista de una relación trae esas direcciones en `bounced`. Un buzón lleno o una demora no cuentan.
- **Un correo nuevo** sale desde la ficha de la persona o la pestaña Correo del chat (`POST /send`). Queda a la vista de inmediato (`justSent` en `canales.ts`), porque el buzón tarda en mostrarlo. Gmail devuelve el hilo (`threadId`) y se puede seguir ahí mismo. Outlook no dice cuál fue: se muestra lo enviado hasta que aparece en la búsqueda, y la conversación abierta pasa sola al hilo de verdad.
- **El mismo hilo en dos cuentas** sale una sola vez (`onceEach` en `mail-threads.ts`): igual asunto y un correo que está en las dos (mismo remitente, mismo texto y no más de dos minutos de diferencia). Dos facturas distintas con el mismo asunto no se juntan. Se deja el que va más adelante o el de la cuenta a la que iba dirigido, y desde ahí se responde. Si se quitó de un chat, no vuelve por la otra cuenta.
- **Varias cuentas** del mismo proveedor: los `id` y `threadId` de las cuentas que no son la primera van envueltos. Un cliente que no manda `account` usa la más antigua.

### Un hilo es un árbol

Al buzón todo llega revuelto, pero un hilo se abre en varios: alguien reenvía un correo a otra persona, suma gente al contestar o le escribe a uno solo. `mailTree` (`packages/contracts/src/mail-tree.ts`) lo separa **por quién recibió cada correo**. Lo que vieron todos es el hilo; lo que vieron menos personas, u otras, es un **aparte**. Se decide por los destinatarios y por a cuál contesta, nunca por lo que dice el texto. Ante la duda es un aparte: al revés, lo que alguien dijo a solas terminaría en la respuesta de todos.

- **A cuál contesta** (`mail-parents.ts`): Gmail lo dice en `In-Reply-To` y `References`; Outlook, en `conversationIndex` (5 bytes más por respuesta), pero no cuando la otra persona escribe desde otro programa. Si el buzón no lo dice, el que más se le parece en quiénes están; y ahí, a quien ya estaba y no viene en el último se le da por fuera. Suponer que contestaron uno viejo le mandaría la respuesta a quien acaban de sacar.
- **Sumar a alguien no parte el hilo:** se dice quién entró. Si siguen casi todos y falta alguien, tampoco: «Desde aquí, sin Eva». Un aviso automático, un rebote o una reacción no cambian nada. El buzón de un área (marketing@, avisos@) cuenta si alguien le escribe; un no-reply, nunca. Una dirección que rebotó deja de contar desde ese momento, no antes. Si contestan un correo que no me llegó y ya va alguien más, lo de antes queda aparte: nadie sabe si esa persona lo recibió.
- **Dónde se ve** (`branches` en `correo-ramas.ts`): un correo suelto se queda en su sitio y dice «solo a ti» o «solo a Rosa». Si el hilo siguió solo así, una línea lo dice («Desde aquí, solo Valeria y tú») y se lee igual. Si mientras tanto los demás seguían con lo suyo, el aparte va junto en un solo bloque cerrado («Aparte con Laura»), con lo último y cuántos son.
- **Un reenvío** dice «Reenviado». Si el correo ya está en el hilo, se nombra y se toca para ir a él; si no, sale completo, con quién lo escribió y cuándo (`quotedIn` en `mail-quote.ts`). Si no traía comentario, el resumen dice «Reenvío del correo de X».
- **Si me suman a mitad de camino,** lo de antes solo viene citado: sale en orden bajo «Lo que venían hablando», cerrado.
- **A quién le llega:** la caja dice «a todos: …» o, con un candado, «solo a …», y deja escoger. Si no se escoge, va para quien escribió de último, a todos o aparte; en el chat con alguien, a donde está esa persona. Con algo escrito ya no cambia sola: entra quien se sume al hilo después, pero no quien ya estaba y no iba; y nunca pasa sola de un aparte a todos. Otra dirección con mi nombre se muestra por la dirección, porque puede ser de alguien que se llama igual. El menú de cada mensaje trae «Responder a todos» y «Responder solo a X». La vista previa avisa: «Solo le llega a X. Los demás del hilo no lo ven».
- **Al enviar,** `on` dice en qué parte se contesta (null, lo de todos; o un correo de ese aparte). El servidor vuelve a leer el hilo y, si ya no son los mismos, responde `recipients_changed`. Se contesta el último correo que recibieron todos los de esa parte (`base`), porque el buzón cita ese debajo. Si sumaron a dos personas por separado y ningún correo lo tienen las dos, se sigue con quienes recibieron el último, como en cualquier buzón, y el hilo dice «Desde aquí, sin …».
- **Quien entra al contestar recibe también lo que venían hablando,** citado debajo como lo hace Gmail (`trailBelow` en `mailbox.ts`; Outlook lo pone solo). Lo que sale de chaggu no cita nada, así que con solo el último correo no sabría de qué se habla. Va **solo lo que ya tienen todos los que están ahí** (`known`): si a Eva la sumaron en el tercero, los dos primeros no van, porque a ella nunca le llegaron.
- **A quien dejaron por fuera y se le vuelve a escribir** solo se le cita lo que alcanzó a recibir (`quoteFor` en `mail-tree.ts`): lo demás se escribió sin esa persona. Aun así se contesta el último de la charla: contestar uno viejo lo dejaba como si nadie hubiera respondido. Outlook cita por su cuenta el que se contesta; si alguno de los que van no lo tiene, del borrador se quita lo que Outlook puso, con sus imágenes (`msBare` en `mailbox.ts`), y va solo lo que tienen todos.
- **«Sin responder» va por partes:** si alguien me pregunta algo a solas, se le debe aunque los demás sigan hablando, y reenviarle el correo a otra persona no lo da por contestado. Sí queda contestado si alguno de los nuestros respondió un correo de esa parte y le llegó a quien preguntó, aunque la respuesta haya quedado en otra porque salió a solas o sumó a alguien (`isAnswered`). En la lista de un chat, el renglón muestra lo último de la parte donde está esa gente (`here`): en un grupo no sale lo que uno de ellos me escribió aparte. Outlook no muestra las partes sin abrir el hilo, y en Gmail pudo llegar algo después de pedir la lista: por eso va también `near` (quiénes del chat están en el hilo), y con el hilo abierto se mira ahí (`hereOf` en `correo-ramas.ts`).
- **Al llevarlo a un chat:** a un grupo va solo lo que vieron todos. En el chat con una persona también va lo que se habló aparte con ella. La ventana dice qué va y qué no. Si en el camino siguieron sin alguien, también lo dice; y avisa si esa persona está en el chat que se escogió, porque va a leer lo que se escribió sin copiarle.

### Quiénes están

En un hilo se puede tocar a todas las personas: el nombre y la foto de cada mensaje, los de la lista de arriba y los avisos («Ana sumó a Luz», «Rosa aparece con otro correo»). También en WhatsApp, por el número (docs/WHATSAPP.md › Con quién hablo).

- **La lista** (`Quienes.tsx`) se abre con las caras que van junto al asunto. Va por empresa (`sidesOf` en `canales.ts`), aunque tenga dominio en dos países («Andina .co .pe»), y cada quien sale una sola vez. De cada persona dice su cargo, cuántas veces ha escrito, si solo va en copia, quién la sumó y cuándo, si lo que se conteste ya no le llega y si solo está en un aparte (`partOf`). Mi lado va al final. No se le pide nada más al correo: sale del hilo que ya se leyó.
- **«Quiénes lo recibieron»** está en el menú de cada mensaje: De, Para, En copia y En copia oculta. La copia oculta solo sale en los correos que mandé yo.
- **Su ficha:** quien está en chaggu abre la suya de siempre. Para los demás se arma en el momento (`Newcomer` y `Outsider` en `Gente.tsx`) y no se guarda nada: qué ha hecho en ese correo, sus direcciones, lo que hay hablado y «Más gente de…», con quienes trabaja. «Toda su gente» abre `/gente/at:<dominio>` (docs/GRUPOS.md › Su gente).
- **El cargo y el teléfono** se leen de la firma (`signatureOf` en `mail-chat.ts`), del hilo que se abrió, y no se guardan. Un celular se agrega con un toque y se puede deshacer; un fijo solo se copia. Si la firma es una imagen, no hay nada que leer. El cargo que alguien tiene en chaggu vale más.
- **El buzón de una empresa** (`isDesk`: facturacion@, «Mesa de Ayuda») se nombra completo y no se invita a chaggu.
- **Lo automático no es gente:** un no-reply (`isRobot`) va aparte y no se toca. En la gente de una empresa, sus sistemas y la publicidad que Gmail aparta se recogen en «Automáticos y publicidad» (`auto`). Outlook no marca la publicidad. Lo de alguien que está en la libreta nunca va ahí.
- **Cambió de dominio:** la lista y la ficha lo dicen, con la fecha y el correo nuevo, y piden confirmarlo por otro lado antes de darle datos o pagar.
- **A quién no se puede tocar:** a mí, a un robot, a quien escribió en anónimo y a nadie en la tarjeta que ve todo el chat, porque la ficha sale de mi correo.

Rutas (`/api/v1/mail`): `GET|POST /contacts`, `PATCH|DELETE /contacts/:id`, `GET /with/person/:id`, `GET /with/person/:id/suggest`, `GET /with/chat/:id`, `PUT /with/chat/:id/link`, `GET /threads/:provider/:id`, `POST /threads/:provider/:id/reply`, `GET /messages/:provider/:id/files/:n`, `POST /send` (un correo nuevo), `POST /with/many` (el correo de una relación entera). `DELETE /connections/:provider?account=` desconecta una sola cuenta.

**Al desplegar:** la migración 144 cambia la llave primaria de `mail_connections`. Una API vieja no puede conectar cuentas después de aplicarla; hay que cambiar la API enseguida.

## Rendimiento y almacenamiento

- **Gmail:** una página cuesta 2 peticiones, la lista y un lote (`POST /batch/gmail/v1`) con la metadata de los 50 correos, con `fields=`. Si el lote falla, se piden de a 10 en paralelo. Antes eran 51.
- **Outlook:** el correo y la lista de adjuntos se piden juntos con `$expand=attachments($select=…)`.
- **Caché en memoria del API** (`ByteLru`, por persona, nunca en disco): 60 s la lista (16 MB) y 5 min el correo abierto (24 MB). Así la vista previa y compartir no piden el correo dos veces. Desconectar o responder la invalida.
- **Web:** se guarda en memoria la lista por filtro (volver pinta al instante y se refresca por detrás si tiene más de 20 s). La vista previa se precarga al pasar el cursor, y ↻ fuerza `fresh=1`. Las tarjetas del chat se piden en lotes de hasta 50.
- **Base de datos:** `body_text` guarda solo el texto nuevo (`cleanBody`: sin historial citado, sin firma, máx. 20 000 caracteres) y `body_trimmed` marca si se cortó. Las tarjetas y el evento en vivo `mail.updated` van sin cuerpo, así `conversation_events` no repite el texto en cada comentario. El worker borra cada hora las respuestas resueltas de hace más de 30 días y los flujos OAuth vencidos.

## Pruebas locales

```bash
node apps/api/test/fake-mail.mjs 59397
```

Es un Gmail y un Outlook **falsos**: pasar con ellos no demuestra que OAuth ni los permisos reales funcionen. En `apps/api/.env` van `MAIL_ENABLED=true`, `MAIL_GOOGLE_*`, `MAIL_MS_*` y `DEEPSEEK_URL` apuntando al falso. La base es el esquema aislado `correo` de `tiecoms_test`. Las pruebas están en `apps/api/test/mailbox.test.ts` y `mail-threads.test.ts`; las del árbol, en `apps/web/test/mail-tree.test.ts` y `correo-ramas*.test.*`. Un correo falso con `re` contesta a ese otro, como lo dirían Gmail y Outlook. Para verlo sin servidor: `harness.html?canales=1&to=/c/dm-valeria&canal=mail`, hilo «Propuesta de honorarios 2027». Con `FAKE_MAIL_LAG=45000` lo enviado por Outlook tarda 45 s en aparecer en las búsquedas, como pasa de verdad.

## Pendiente

- Paridad en iOS y Android: la tarjeta, el panel, el ＋ › Correo y el menú de WhatsApp. Las apps publicadas hoy mostrarían solo el texto de `sys.mail.*`.
- La verificación de Google para los permisos de Gmail (CASA) y la de Microsoft. Al terminar, vaciar `CHANNELS_ORGS`.
