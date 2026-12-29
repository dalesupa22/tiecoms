# Conectar WhatsApp

Cada persona puede conectar varias cuentas (hasta 5): su WhatsApp personal y su WhatsApp Business. Chaggu lee sus grupos, chats y mensajes y los organiza por tema. Todo es privado de su dueño.

## Cómo funciona

- **Librería:** [Baileys](https://github.com/WhiskeySockets/Baileys) (`baileys@7.0.0-rc14`). Se vincula como *dispositivo vinculado*, igual que WhatsApp Web, así que sirve para la app personal y para la app Business. No es la API oficial de Meta (esa solo sirve para números Business registrados en la Cloud API y no lee grupos de una cuenta personal).
- **Proceso `wa`** (`apps/api/src/wa-bridge.ts`, servicio `wa` en `infra/compose.yml`): mantiene una sesión por cuenta. Reclama cada cuenta con un lease en `wa_accounts` (una sola sesión aunque haya varias réplicas) y se despierta con `NOTIFY tiecoms_wa`.
- **Guardado** (`apps/api/src/modules/wa-sync.ts`): credenciales y llaves de Signal cifradas con AES-256-GCM en `wa_auth` (llave `WA_STORE_KEY`, o derivada de `JWT_SECRET` si no está; si cambia, hay que volver a vincular). Chats, contactos y mensajes de texto en `wa_chats`, `wa_contacts`, `wa_messages` (del historial inicial, solo los últimos 120 días). Lo multimedia se guarda como descripción («📷 Foto»), no se descarga.
- **API** (`apps/api/src/modules/whatsapp.ts`): `/api/v1/whatsapp/accounts` (crear, listar, `relink`, borrar), `/api/v1/whatsapp/chats` (filtros por cuenta, categoría, grupos, búsqueda, ocultos), `PATCH /chats/:accountId/:jid` (categoría, fijar, ocultar, vincular) y `/organize`.
- **Organizador** (`apps/api/src/modules/wa-organize.ts`): sugiere Trabajo, Clientes, Familia, Amigos, Comunidad u Otros por el nombre del grupo o contacto. Lo que la persona mueve a mano no se vuelve a tocar.
- **Vincular a Chaggu:** un chat puede enviar sus mensajes *nuevos* a una conversación donde la persona puede publicar; llegan como «reenviado de WhatsApp», a su nombre, sin duplicados.
- **Solo lectura por defecto:** no envía mensajes, no marca como leído y no se pone «en línea».
- **Responder desde chaggu (opcional, por cuenta):** la persona lo enciende en la tarjeta de la cuenta (`wa_accounts.send_enabled`, apagado por defecto; migración 050). Con eso puede contestar un chat desde un panel de la cuadrícula: el API (`POST /api/v1/whatsapp/chats/:accountId/:jid/send`) encola en `wa_outbox`, el puente manda el texto con la sesión de la cuenta y deja el resultado (`sent`, `failed`; si el puente tarda, la respuesta dice `queued`). El texto se borra al enviar. Sigue sin marcar como leído ni ponerse «en línea». Al encenderlo se avisa del riesgo de suspensión de WhatsApp; es para contestar, no para envíos masivos (límite de 30 por minuto).

## Vincular

QR (Ajustes › Dispositivos vinculados › Vincular un dispositivo) o, desde el mismo teléfono, código de 8 letras con el número («Vincular con el número de teléfono»). El QR vence si nadie lo escanea; la pantalla ofrece otro. Si se cierra la sesión desde el teléfono, la cuenta queda en `logged_out` y se borran sus credenciales.

## Notas

- Con `Browsers.macOS('Desktop')` WhatsApp cierra con 428 antes del QR (probado el 24-sep-2026); se usa `Browsers.macOS('Chrome')`.
- Se anuncia la versión actual de WhatsApp Web (`fetchLatestWaWebVersion`, refrescada cada 6 h).
- Riesgo: WhatsApp no permite oficialmente clientes no oficiales y puede suspender números que los usan de forma abusiva. Para lectura personal el riesgo es bajo, pero existe; al enviar mensajes sube. Por eso responder es opcional y viene apagado.
- Pruebas: `test/whatsapp.test.ts` (API + guardado, sin hablar con WhatsApp).

## Con quién hablo (28-dic-2026)

Los chats de WhatsApp de una persona, un grupo o una empresa se ven en su ficha, en la gente de la relación y en la pestaña WhatsApp del chat. Sirven con las cuentas ya vinculadas; no hay que conectar nada más.

- **De quién es cada número** lo dice la libreta privada de quien mira (`contact_addresses`, la misma del correo). Una persona puede tener varios. El celular que alguien puso en su perfil de chaggu cuenta solo; cualquier otro se guarda a mano o se confirma cuando chaggu lo sugiere. chaggu nunca le muestra a nadie el número de otra persona.
- **Quien escribe en un grupo se puede tocar:** se busca su ficha por el número (`authorPhone`). Si no está en chaggu ni en la libreta, sale una con lo que hay de ese número. `POST /many` recibe `phones` para eso, y solo mira en las cuentas de quien pregunta.
- **No marca nada como leído.** La ficha y la vista de la relación leen por `/whatsapp/with/…`. Abrir el chat en la pestaña sí lo marca, como en la pantalla WhatsApp.
- **Los chats bloqueados con clave no salen** en ninguna parte: ni sus mensajes, ni el nombre, ni como sugerencia. El servidor los quita (`wa_chat_visible`) y la web los vuelve a revisar.
- **Grupos de WhatsApp:** se pueden poner en un grupo de chaggu a mano (`wa_chat_links`). Eso solo cambia lo que ve quien lo hizo.
- **De qué empresa es un contacto** lo dice quien mira, con `PUT /org` (un número o un grupo, y `in` u `out`). El contacto que sí es queda en `wa_contact_orgs`; lo demás, en `wa_org_marks`. Con una sola empresa, `POST /many` trae en `maybe` hasta 12 contactos y grupos guardados con su nombre (`namedAfter` en `people.ts`), solo de chats donde ya se ha hablado. Un grupo que lleva el nombre de la empresa y tiene a alguien de ella sale sin preguntar.
- **Responder** exige «Responder desde chaggu» en esa cuenta, igual que en la pantalla WhatsApp. Por defecto se escribe por chaggu; WhatsApp hay que escogerlo (docs/CORREO.md › Hilos como chat). Lo enviado se ve de inmediato en la conversación, con su estado.
- **Lo último que dijo** (`WaTalkDTO.heard`) es lo último que escribió la otra persona, aunque yo ya haya contestado. `last` es lo último del chat, de quien sea.
- **A quién ya se invitó** (`WaTalkDTO.invited`): si en los últimos mensajes le mandé un enlace de invitación, desde chaggu o desde el celular, ya no sale en «Por invitar» mientras el enlace dure.

Rutas (`/api/v1/whatsapp/with`): `GET /`, `GET /contacts?q=`, `POST /many`, `PUT /org`, `GET /person/:id`, `GET /person/:id/suggest`, `GET /chat/:id`, `PUT /chat/:id/link`. `WaMessageDTO.authorPhone` dice el número de quien escribió en un grupo, para reconocer a quien está en la libreta.
