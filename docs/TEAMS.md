# Microsoft Teams en chaggu

Teams es un canal más de lo hablado con una persona, un grupo o una empresa, junto con chaggu, correo y WhatsApp. Se puede leer y contestar desde la ficha y desde el chat. Pedido de Danny (28-dic-2026). Solo lo ve quien conectó su cuenta: a los demás no les sale nada nuevo.

## Reglas

- **No se guarda nada.** Los chats y los mensajes se leen en vivo con la cuenta de cada quien. En la base quedan los permisos (cifrados) y qué chat de Teams va con qué chat de chaggu.
- **Es privado.** De quién es cada cuenta de Teams queda en la libreta de quien mira (`contact_addresses`, la misma del correo y WhatsApp). chaggu nunca le muestra a nadie la cuenta de otra persona.
- **Se reconoce solo** cuando el correo de esa cuenta ya es de la persona, o firma con su nombre desde el dominio de su empresa y Microsoft confirma que ese dominio es de su organización. El correo de una cuenta de afuera lo escribe el administrador de allá y puede poner cualquiera: si no se puede comprobar, chaggu pregunta.
- **Un grupo de Teams** se puede poner en un grupo de chaggu, a mano o confirmando la sugerencia («¿Es este mismo grupo?»). Eso solo cambia lo que ve quien lo hizo (`teams_chat_links`). Donde se permite el anonimato no se busca por miembros.
- **Se escribe siempre por chaggu.** Teams hay que escogerlo, igual que correo y WhatsApp (docs/CORREO.md › Hilos como chat).
- **Mirar la ficha no marca nada como leído.** Abrir el chat, sí.

## Cuándo se actualiza

Microsoft no permite consultar en bucle. chaggu pide lo nuevo al abrir el chat o su pestaña, al volver a la ventana, después de enviar y con «Actualizar». Por eso un mensaje de Teams **no llega al instante** ni manda aviso: para eso está Teams.

- La lista de chats completa se vuelve a leer cada 15 minutos, si alguien la está usando; mientras tanto, solo lo más reciente (20 s).
- Lo último de cada chat vale un minuto si no ha llegado nada nuevo.
- Todo eso vive en la memoria del API, por persona, y se borra al desconectar.

## Lo que hay que configurar

1. **Microsoft Entra (la misma app «Chaggu» del inicio de sesión):** permisos delegados `User.Read` y `Chat.ReadWrite` de Microsoft Graph. Ya están puestos (dic-2026). La dirección de vuelta es la que ya existe (`/api/v1/auth/microsoft/callback`); el `state` con prefijo `teams_` distingue el flujo.
2. **Servidor:** `TEAMS_ENABLED=true`. Opcional: `TEAMS_TOKEN_KEY`, que si falta se deriva de `JWT_SECRET`; si cambia, hay que volver a conectar. `CHANNELS_ORGS` decide a quién le sale, igual que el correo (docs/CORREO.md › A quién le sale).
3. **Base de datos:** migraciones `145_teams.sql` y `146_aprobacion_microsoft.sql`.

**Para que las personas puedan conectarse:** solo sirven cuentas de trabajo o de estudio; las personales (hotmail, outlook.com) no tienen esa parte en Microsoft. En muchas empresas, un administrador tiene que aprobar la app una vez antes de que alguien la pueda usar: se le manda app.chaggu.com/microsoft (docs/CORREO.md › Que lo apruebe el administrador).

## API

| Ruta (`/api/v1/teams`) | Qué hace |
|---|---|
| `GET /connection` · `POST /connect` · `POST /connect/confirm` · `DELETE /connection` | Conexión, con recibo de un solo uso y prueba PKCE, como la del correo |
| `GET /with` | Mi libreta de Teams: con qué personas y chats hay algo |
| `GET /with/chats?q=` | Mis chats de Teams, para escoger uno |
| `POST /with/many` | El Teams de una relación entera |
| `GET /with/person/:id` · `GET /with/person/:id/suggest` · `PUT /with/person/:id/account` | Lo hablado con una persona y de quién es cada cuenta |
| `GET /with/chat/:id` · `PUT /with/chat/:id/link` | Lo de un chat de chaggu, y poner o quitar uno |
| `GET /chats/:chatId/messages?before=` · `POST /chats/:chatId/messages` | Leer y contestar |

Los chats viajan con la misma forma que los de WhatsApp (`WaTalkDTO`), que es como los pinta la web. El módulo de conexión es `apps/api/src/modules/teams.ts`; lo demás, `teams-people.ts`.

## Pruebas locales

`apps/api/test/fake-teams.mjs <puerto>` es un Teams **falso**: pasar con él no demuestra que los permisos reales funcionen. Las direcciones se cambian con `TEAMS_MS_AUTH`, `TEAMS_MS_TOKEN`, `TEAMS_MS_API` y `TEAMS_MS_LOGIN`. Las pruebas están en `apps/api/test/teams.test.ts`.

## Pendiente

- Probarlo con una cuenta real.
- iOS y Android.
- Archivos: por ahora se dice que hay uno y se abre en Teams.
