# Registro: quién puede abrir una cuenta y a dónde entra

Pedido de Danny (30-sep-2026): la primera persona que llega de una compañía crea la empresa y las demás se suman. Desde CH125 el registro queda abierto a cualquiera con **el correo de su empresa, si queda probado que es suyo**. Con un correo personal (Gmail, Hotmail…) se entra **por invitación de una empresa**.

## Modos

`SIGNUP_MODE` dice quién puede crear una cuenta por su lado. Quien ya tiene cuenta entra siempre.

| Modo | Quién crea cuenta | Dónde se usa |
| --- | --- | --- |
| `corporate` | Quien pruebe el correo de su empresa, o a quien hayan invitado | Producción, al abrir |
| `invite` | Solo a quien invitaron (pausa) | Para cerrar el registro |
| `open` | Cualquiera | Desarrollo y pruebas |

- **`SIGNUP_MODE` escrito manda.** Sin él vale el interruptor anterior: `SIGNUP_INVITE_ONLY=true` es `invite`. Sin ninguno: `corporate` en producción y `open` en desarrollo.
- **Producción deja los dos puestos** (`SIGNUP_MODE=corporate` y `SIGNUP_INVITE_ONLY=true`). El API anterior solo conoce el segundo: si hay que volver a él, el registro queda cerrado y no abierto a cualquiera.
- Un valor que no existe no deja arrancar el API.

`GET /auth/signup/options` le dice a la pantalla el modo, si salen correos (`mail`) y si hay Google y Microsoft. La piden el registro, la entrada y la contraseña olvidada, y una oficina entera sale por la misma IP: su tope es de 120 por minuto, no de 10 como entrar o crear la cuenta. El de «Continuar con Google» o «con Microsoft» es de 60, y a quien se pasa se le devuelve a la entrada con `rate_limited`.

## Cómo se prueba un correo

| Prueba | Qué demuestra | Estado del dominio |
| --- | --- | --- |
| Google con el Workspace de la empresa, o Microsoft con el Entra de la empresa | El correo es suyo y la empresa lo maneja | `idp` |
| Abrir el enlace que mandamos a ese correo (confirmar o cambiar la contraseña) | El correo es suyo | `email` |
| Registro TXT en el DNS | La empresa maneja el dominio. Le gana a las otras dos | `dns` |
| Google o Apple con una cuenta cualquiera | Que alguna vez abrió ese correo. **No prueba la empresa** | |

`pending` quiere decir que alguien lo escribió y nadie lo ha probado. Un dominio probado es de una sola empresa.

**Quién deja comprobado un dominio con su correo: solo quien lo escribió** en su empresa, al abrirla o al agregarlo (`org_domains.created_by`). Invitar a alguien de ese dominio, agregarlo, aceptar su pedido o que recupere su cuenta no lo comprueba. Si no, cualquiera escribiría el dominio de un banco, invitaría a una persona de ahí y se quedaría con él y con su gente.

- Si lo escribió antes de probar su propio correo, además tiene que estar sola en la empresa o con gente que ya probó uno de ahí: esa cuenta la pudo abrir otra persona. Si no es así, vuelve a escribir el dominio y entra otra vez con Google o Microsoft, o usa el DNS.
- El DNS comprueba siempre, y se lo quita a quien lo tuviera por correo o con Google.
- Escribir un dominio no lo aparta. Una empresa tiene hasta **5 sin comprobar** (`domain_limit`) y cada uno cuenta **30 días**; después, solo si adentro hay alguien con un correo de ahí. Que otra empresa también lo haya escrito no le impide a la dueña comprobar el suyo.
- **Hoy los dominios se agregan y se comprueban por DNS solo desde el celular:** en «Tú», *Dominios de la empresa* (iPhone) o *Tu empresa* (Android). La web y el escritorio no tienen esa pantalla.

**Correo personal** (`packages/contracts/src/mail-domains.ts`): cerca de 1.500 dominios gratuitos, de proveedores de internet y desechables, más los patrones con que se nombran los desechables. Si uno faltara, la primera persona que llegue con él abriría «la empresa» de todos los que lo usan: se agrega ahí. En Gmail, los puntos y lo que va después de «+» no cambian de persona.

**Universidades y colegios** (`.edu`, `.edu.co`, `.ac.uk`, y en el mismo archivo una lista de las que usan otro nombre: `unam.mx`, `usp.br`, `uc.cl`…): estudiantes y empleados comparten el dominio, así que un correo no prueba a la universidad. Quien llega entra a su nombre, también con el enlace de un grupo de otra empresa. **La institución se abre por DNS**, y a su equipo se entra con una invitación de ese equipo. Si una falta en la lista, su primer estudiante quedaría de dueño: se agrega ahí.

## A dónde entra cada quien

«A su nombre» es una cuenta sin empresa (`organizations.solo`, `OrganizationDTO.personId`): participa en los grupos donde la invitaron, no se pone el nombre ni el logo de una empresa, y al cambiar su nombre cambia el de su espacio. Deja de estarlo cuando entra a una empresa, o cuando abre la suya desde «¿Es tu empresa?» o por DNS.

### Llega con el correo de su empresa, probado

| Quién tiene el dominio | Qué pasa |
| --- | --- |
| Nadie | Crea la empresa y el dominio queda probado |
| Una empresa que lo probó con Google, Microsoft o DNS | Se suma sola |
| Una empresa que solo lo probó por correo, y llega con Google o Microsoft | Se suma sola |
| Una empresa que solo lo probó por correo, y llega por correo | **Escoge** al confirmar: entrar con esa empresa o a su nombre |
| Una empresa donde ya no queda nadie activo | Igual, pero entra como dueña o dueño. En una universidad, a su nombre |
| Una empresa que solo admite invitados | `domain_claimed`: que se lo pida a quien administra. Con el enlace de un grupo hecho por alguien de **esa** empresa, entra a ella; con el de cualquier otra gente, a su nombre y al grupo. Si es una universidad, entra a su nombre |
| Una empresa que **dice** tenerlo y no lo ha probado | Entra a su nombre y le preguntamos (ver «¿Es la tuya?») |

La empresa se decide **al confirmar**, no al pedir el enlace: si dos personas de la misma compañía se registran a la vez, no quedan dos empresas. Si confirman en el mismo instante, a la segunda le sale `confirm_choose`: al volver a cargar la página ya ve la empresa y escoge.

### Al confirmar

El correo que se escribe al pedir una cuenta lo puede escribir cualquiera, y la contraseña también. Por eso:

- **En el mismo navegador donde se pidió**, se confirma con un toque. Al pedir la cuenta, la web guarda ahí un secreto al azar (`confirmKey`) y en la base queda solo su huella (`signup_confirmations.browser_hash`).
- **Desde otro lado, la página pide la contraseña con la que la persona quiere entrar** (`password_needed`). Esa queda, y la que se escribió al pedir la cuenta no sirve nunca. Es también el caso de quien la pide desde las apps instaladas, que no mandan ese secreto: el enlace se abre en el navegador del celular.
- **Antes de tocar nada se ve todo lo que va a pasar:** qué empresa abre o a cuál entra, y a qué grupo entra además y quién hizo ese enlace. Eso se escribió al pedir la cuenta, y pudo ser otra persona.
- **Topes por hora:** 5 correos a un mismo buzón, sin contar lo que va después de «+» (`too_many_requests`), y 100 desde una misma conexión (`signup_limit`).
- **El asunto y el cuerpo solo nombran a una empresa que ya comprobó un dominio.** Si no, dice «Una empresa te invitó a su equipo», y cuál es se ve en la página.

### Llega invitada

| Qué trae | Con correo personal | Con el correo de su empresa |
| --- | --- | --- |
| El enlace de un grupo que le mandaron a **ese** correo | Entra a su nombre, sin confirmar nada | Prueba el correo y entra como en la tabla de arriba, además del grupo |
| Un enlace para varios, hecho desde una empresa | Entra a su nombre, sin confirmar nada | Prueba el correo y entra como en la tabla de arriba, además del grupo |
| Un enlace para varios, hecho por alguien **a su nombre** | No crea cuenta (`invite_needs_work_email`); si ya tiene, entra | Prueba el correo y entra como en la tabla de arriba, además del grupo |
| Nada, pero lo invitaron a un grupo | Lo prueba y cae en ese grupo | Lo prueba y entra como en la tabla de arriba, además del grupo |
| Nada, pero lo invitaron al equipo de una empresa | Lo prueba y entra a ese equipo | Si esa empresa comprobó ese dominio, entra a su equipo. Si no, **escoge**: al confirmar, o en su inicio si llegó con Google o Microsoft |
| La invitación de **otro** correo | `invite_other_email`, con ese correo a medio tapar | Si prueba el suyo entra como en la tabla de arriba, pero no a ese grupo |
| Invitación al equipo de una empresa (`/signup?org=…`) | Entra al equipo, sin confirmar nada | Entra al equipo, sin confirmar nada |

- **El enlace de un grupo vale como invitación a una empresa solo si lo hizo alguien de esa empresa.** Si valiera el de cualquiera, bastaría hacerse uno desde otra cuenta para entrar a una que pide invitación. Uno para entrar como tercero no vale nunca.
- **Que una empresa invite a alguien de otra no lo vuelve de la suya.** Si no ha comprobado el dominio de ese correo, la persona ve quién la invita, que está sin comprobar y que quien la administre podrá desactivar su cuenta, y escoge.
- **Si no salen correos y no entra con Google o Microsoft**, el enlace que le mandaron a su correo de empresa le sirve sin probar nada: crea su empresa con el dominio sin comprobar. Entra a su nombre si esa empresa ya está en chaggu, si otra dice tener el dominio o si es una universidad.
- **Quien está a su nombre no le abre la puerta a otra persona con correo personal.** Sin esa regla bastaría un enlace para que entrara cualquiera. A quien crea ese enlace se le avisa ahí mismo, y a quien lo recibe se le dice con qué correo sirve antes de crear la cuenta (`workEmailOnly`).

### Llega sin invitación y con un correo personal

`work_email_needed`. En un celular el mensaje explica qué hacer ahí: copiar el enlace que le mandaron y abrirlo en el navegador.

## ¿Es la tuya?

A quien probó su correo y quedó a su nombre, el inicio le pregunta por la empresa que puede ser la suya. Una sola, en este orden: la que comprobó su dominio, la que lo invitó a su equipo, o una que dice tener el dominio y no lo ha probado. Así también lo arregla quien al confirmar tocó por error «No es mi empresa».

- **Es la mía.** Entra de una si esa empresa lo invitó a su equipo, o si comprobó el dominio, deja entrar sin invitación y la persona probó su correo hace menos de 30 días. Si no, **lo pide**: les llega un correo a quienes administran, y en Administrar empresa → Personas sale con su correo completo, «Agregar» y «No la conozco». Quien se agrega entra como Miembro; eso no comprueba el dominio. Si le dicen que no, se le dice en su inicio y puede volver a pedirlo a las 24 horas.
- **No es la mía.** Si nadie ha comprobado el dominio, abre la suya: pregunta cómo se llama, y en blanco vale lo que escribió al registrarse, o su dominio. Su organización pasa a ser empresa con ese dominio, y la otra deja de decir que lo tiene. Si otra ya lo comprobó, sigue a su nombre y por esa no se le vuelve a preguntar.
- **Mientras no escoja «Es la mía», a esa empresa no se le dice nada**: ni que llegó alguien ni quién es.
- Con el correo de una universidad solo se le pregunta por el equipo que lo haya invitado.

`GET` y `POST /me/company-match`, `POST /organizations/:id/requests/:userId` (`company-match.ts`).

## Contraseña olvidada

1. `POST /auth/password/forgot` contesta lo mismo haya o no cuenta, y contesta antes de mandar el correo. Tope por hora: 3 correos por buzón (el cuarto no se manda, sin decirlo) y 10 pedidos por IP.
2. El correo trae `/clave/<token>`: un solo uso, una hora. Del enlace solo se guarda la huella; del correo y la IP, otra hecha con la clave del servidor, solo para contar.
3. `POST /auth/password/reset` cambia la contraseña, cierra las demás sesiones, anula los otros enlaces, lo deja en la auditoría y entra.

- Si a su empresa solo se entra con Google o Microsoft (`require_sso`), el correo lo dice y no trae enlace. Hoy ninguna pantalla prende esa marca, y la entrada con contraseña todavía no la mira (pendiente en `docs/SSO.md`).
- Quien siempre entró con Google, Microsoft o Apple recibe un enlace para ponerse una contraseña; lo otro sigue sirviendo.
- **Abrir el enlace prueba el correo.** Si nadie lo había probado, la cuenta la pudo abrir otra persona: se borran su contraseña, sus sesiones, las cuentas que haya vinculado y sus conexiones con otras IA. Pasa igual al entrar por primera vez con Google o Microsoft a una cuenta sin comprobar, y en ese caso se le avisa una vez (`notice: "password_cleared"`).
- Sin correos (`mail: false`) no hay enlace: la entrada no ofrece «¿Olvidaste tu contraseña?», y `/clave` lo dice y ofrece el botón de Google o Microsoft, si ese servidor lo tiene. No manda a pedírselo a nadie: hoy nadie puede cambiarle la contraseña a otra persona.
- Las apps instaladas no tienen ese botón. Cuando un mensaje suyo habla de la contraseña olvidada, trae la dirección completa de `/clave`.

## Correos sin confirmar

Al invitar o agregar por correo, una cuenta que no ha confirmado el suyo **no se casa por correo**: recibe el enlace, como cualquiera. Si no, bastaría registrarse con el correo de otra persona para entrar a sus grupos.

## Invitaciones por correo

- **De parte de quién.** El nombre de una empresa es lo que alguien escribió. En el correo y en la página de la invitación va con el `@dominio` que probó, o con «sin comprobar». Quien está a su nombre invita a su nombre.
- **Los nombres van limpios** (`mailName`, en `mail.ts`): el de la persona, la empresa y el grupo salen en el asunto de un correo nuestro, y los escribe cualquiera. Van en una línea, sin direcciones web ni teléfonos y con un largo máximo.
- **Topes al día** (de Colombia, contando los reenvíos). Compartir un enlace no gasta.

  | Tope | Al pasarse |
  | --- | --- |
  | 20 por empresa sin dominio comprobado, 200 con él | `invite_limit`. Al crear un grupo es todo o nada |
  | 200 entre todas las empresas de un mismo dominio principal: `norte.acme.co` y `sur.acme.co` cuentan juntas | `invite_limit` |
  | 10 a una misma persona, vengan de donde vengan | No es un error: la invitación queda, con su enlace |

- **Si un correo no sale**, la invitación queda y se devuelve su enlace para pasarlo por otro lado (`unsent` al crear un grupo, `url` al reenviar). La pantalla no dice «Invitación enviada»: deja ese enlace a mano.
- **El grupo de alguien a su nombre va con el nombre del grupo.** Su espacio se llama como esa persona: el correo diría «Eli te invitó a Eli», y que ahí trabajan juntas varias empresas. Y a una comunidad se invita a «la comunidad».
- **El enlace del correo también sirve para volver.** Usado o vencido, a quien ya está en ese grupo lo lleva allá; a los demás les dice a quién pedirle otro. A quien sacaron no lo devuelve.

## Qué muestra la web

| Dónde | Qué |
| --- | --- |
| `/signup` | Pregunta `signup/options` antes de pintar el formulario. Sin correos deja solo Google y Microsoft; en pausa, solo el código de invitación. Mientras la persona escribe su correo le dice qué va a pasar con él |
| `/signup?next=/invite/…` | Lo mismo, con quién invita y a qué, y al terminar ya está en el grupo. Si la invitación es al equipo de una empresa, pasa sola a la siguiente |
| `/signup?org=…` | «Te unes a {empresa}». Si esa invitación venció o no existe, no ofrece crear nada |
| `/confirmar/<token>` | Un botón, o los dos caminos si hay que escoger; desde otro navegador, también la contraseña. Abrirlo no crea la cuenta: los antivirus del correo abren los enlaces solos. También dice que no confirme quien no la pidió |
| `/clave`, `/clave/<token>` | Pedir el enlace y poner la contraseña nueva. Sin correos nombra el botón de Google o Microsoft solo si ese servidor lo tiene |
| `/auth/sso` | Al volver de Google o Microsoft, si se borró una contraseña, lo dice antes de seguir. El texto de un error lo arma la web con `error` y `reason`; el `message` que viene en la dirección es para las versiones de antes y no se muestra, porque ahí lo puede escribir cualquiera |
| `/invite/<token>` | Quién invita, si su empresa comprobó el dominio y con qué correo se puede crear la cuenta. Si ya no sirve, a quién pedirle otra y cómo entrar |
| Inicio | «¿Es tu empresa?», a quien está a su nombre |
| Administrar empresa → Personas | Quiénes piden entrar |

- **Qué se ofrece en cada caso** son reglas sin pantalla, en `apps/web/src/signup.ts`. El que decide es el API; la web solo evita que alguien llene un formulario que no lo va a dejar entrar.
- **Los enlaces de los correos también se abren donde ya hay una sesión.** Si era de otra persona, se cierra entera antes de entrar (`enter`, en `client-core`): nada de una queda a la vista de la otra.
- **El nombre de una empresa y su dominio van en frases aparte** («Acme comprobó que usa correos @acme.co»). El nombre lo escribe cualquiera, y podría traer un «@banco.com».

## Empresas sin gente

Cuando la última persona activa borra su cuenta, se sueltan los dominios de la empresa. Si quedó un dominio en una empresa sin nadie activo, quien lo pruebe entra como dueña o dueño.

## Errores

En español se muestra el `message` del servidor. En inglés, y al volver de Google o Microsoft, la web usa `err.why.<reason>` o `err.<code>`: los dos diccionarios traen los mismos (`registro.test.tsx` lo revisa).

| Código | Cuándo |
| --- | --- |
| `email_confirm_sent` (409) | No es una falla: revisa tu correo. Con `details.join`, al confirmar escoge |
| `password_needed` (409) | Confirma desde otro lado y no escribió con qué contraseña va a entrar |
| `confirm_choose` (409) | Un colega abrió la empresa en ese instante: que vuelva a cargar y escoja |
| `confirm_used`, `confirm_expired` (410); `not_found` (404), con `confirm_cut` o `confirm_gone` | El enlace de confirmar se usó, venció, está incompleto o ya se borró |
| `too_many_requests`, `signup_limit` (429) | Tope de correos para confirmar: del buzón o de la conexión |
| `conflict`, con `email_taken` (409) | Ya existe una cuenta con ese correo |
| `signup_paused` (503) | En pausa. Sale antes que «ya existe una cuenta», para no contar quién tiene cuenta. Con Google o Microsoft sin el correo verificado lleva `sso_paused` |
| `work_email_needed` (403) | Correo personal sin invitación. Si traía una que ya no sirve lleva `invite_dead`, y le dice que pida otra |
| `work_email_unproven` | Google no prueba que el correo sea de la empresa: que use correo y contraseña |
| `work_email_sso`, `work_email_ask`, `work_email_or_personal`, `work_email_open_link` | No salen correos y falta probar el de la empresa. Cada uno dice la salida que sí hay: Google o Microsoft, pedir invitación, un correo personal o abrir su enlace |
| `invite_other_email`, `invite_needs_work_email` | La invitación es para otro correo, o la hizo alguien a su nombre |
| `invite_limit` (429) | Tope de invitaciones del día |
| `domain_claimed` (409) | A esa empresa se entra con invitación |
| `domain_limit` (409) | La empresa ya tiene 5 dominios sin comprobar |
| `unauthorized`, con `wrong_login` (401) | Correo o contraseña incorrectos: igual exista o no la cuenta. `how` trae los botones que tiene ese servidor |
| `rate_limited` (429) | Muchos intentos desde esa conexión |
| `sso_link_unproven`, `sso_link_password` | Ya hay cuenta con ese correo y Google no puede confirmar que hoy sea suyo. El segundo, para correos personales, no ofrece Microsoft |
| `sso_email_unverified`, `sso_unverified_ask` | Google o Microsoft no han verificado ese correo. El segundo, cuando la contraseña tampoco serviría |
| `reset_used`, `reset_expired`, `reset_sso_only`, `reset_limit`, `reset_unavailable` | Contraseña olvidada |

Ningún mensaje ofrece una salida que no exista en ese momento: si no salen correos no se habla de enlaces, a un correo personal no se le ofrece Microsoft, y no se nombra un botón que ese servidor no tiene (`ssoNames`, en `config.ts`).

## Antes de abrir en producción

En este orden:

1. **Que salgan los correos.** `BREVO_API_KEY` puesta y probada con un correo real. Sin correos, a quien llega por su cuenta solo le sirven Google o Microsoft con el dominio de su empresa, y nadie puede recuperar su contraseña.
2. **Los dominios de las empresas de hoy, comprobados.** Las que queden pendientes le van a salir a su propia gente en «¿Es la tuya?». Se comprueban por DNS desde el celular («Tú» → dominios), o cuando entra con Google o Microsoft la persona que abrió la empresa. Si adentro ya hay alguien que no ha probado un correo de ahí, eso no basta: tiene que volver a escribir el dominio en esa pantalla y entrar otra vez. **Las universidades, solo por DNS.** Las que faltan:

   ```sql
   SELECT o.name AS empresa, count(m.user_id) FILTER (WHERE u.disabled_at IS NULL) AS personas,
          COALESCE(string_agg(DISTINCT d.domain || ' (' || d.status || ')', ', '), 'ninguno') AS dominios
     FROM organizations o JOIN organization_memberships m ON m.org_id = o.id AND m.suspended_at IS NULL
     JOIN users u ON u.id = m.user_id AND u.kind = 'human' LEFT JOIN org_domains d ON d.org_id = o.id
    WHERE NOT o.solo AND NOT EXISTS (SELECT 1 FROM org_domains p WHERE p.org_id = o.id AND p.status <> 'pending')
    GROUP BY o.id ORDER BY personas DESC;
   ```

3. **Quitar la lista de Google.** Con `GOOGLE_SSO_RESTRICT_DOMAIN` o `GOOGLE_SSO_ALLOWED_EMAILS` puestas, a los demás les sale `sso_restricted`.
4. **La web, enseguida del API.** Con la de antes nadie puede confirmar una cuenta: no guarda el secreto ni pide la contraseña, y el API contesta `password_needed`. Tampoco abre `/clave/<token>`.
   Que el nginx en vivo no escriba en sus registros las direcciones con llave (`/clave/`, `/confirmar/`, `/invite/`, y `/auth/sso`, que puede traer la de una invitación en `next`): ya está en `infra/nginx/00-tiecoms-cloudflare.conf` y falta llevarlo. El API ya las tapa en los suyos.
5. **`SIGNUP_MODE=corporate`, dejando `SIGNUP_INVITE_ONLY=true`.**

Para cerrar otra vez: `SIGNUP_MODE=invite` y reiniciar el API.

Mientras falte la verificación de publicador en Microsoft (pendiente en `docs/SSO.md`), la gente de otras empresas solo entra con Microsoft si lo autoriza quien administra el Microsoft de su empresa. Con el paso 1 hecho les queda el correo con contraseña.

## Por decidir

- **Al equipo de una empresa se entra con su enlace sin probar el correo**, también con uno de otra empresa. Quien tenga el enlace puede abrir ahí una cuenta con un correo ajeno. Esa cuenta no le da el dominio a nadie, y cuando la dueña del correo la recupera se borran la contraseña y las sesiones de quien la abrió; pero queda adentro de ese equipo. Se cierra pidiendo que confirme el correo cuando es de una empresa.
- **Entrar con contraseña solo tiene tope por conexión** (10 por minuto): probar claves contra una cuenta desde muchas no se frena. Ya era así. Se cierra con un tope por cuenta y hora.
- **La web no tiene pantalla para los dominios.** Hoy solo está en el celular, y las universidades no tienen otra forma de abrirse.

## Migración

`140_registro.sql`: `organizations.solo`, `apple_auth_challenges.next_path`, `sso_codes.notice`, tres columnas de `signup_confirmations` (`browser_hash`, `mail_key`, `ip_key`) y las tablas `password_resets`, `company_matches` e `invite_mail_days`. También anota quién escribió los dominios que ya estaban sin comprobar (`org_domains.created_by`): la primera persona de la empresa, si su correo es de ahí. El API anterior funciona con ella puesta. Lo vencido se borra solo: enlaces de contraseña a los 7 días; confirmaciones y cuentas de invitaciones, a los 30.

## Pruebas

| Archivo | Qué cubre | Qué necesita |
| --- | --- | --- |
| `signup-corporate` | La regla de producción, caso por caso | Base y API (los correos van a uno falso dentro de la prueba, `test/inbox.ts`) |
| `company-match` | «¿Es la tuya?» | Base y API |
| `password-reset` | Contraseña olvidada | Base, API y correo falso |
| `invite-mail` | De parte de quién, topes, correos que no salen, cuentas sin confirmar | Base, API y correo falso |
| `mail-domains`, `mail`, `log-safety` | Qué dominio es personal o de una universidad; los nombres limpios; que ninguna llave quede en los registros | Nada |
| `auth-refresh-rotation` | Una llave de sesión vieja cierra la sesión | Nada |
| `signup-domain`, `org-invite-groups`, `invitations` | Registro y grupos por HTTP | Base, API y correo falso (`node test/fake-brevo.mjs`). `invitations` pide el API con `INVITE_RESEND_COOLDOWN_S=2` |
| `sso`, `apple-auth` | Entrar con Google, Microsoft y Apple | Su propia base (`tiecoms_test…`, `tiecoms_test_apple`) |

De la web, sin servidor ni navegador: `apps/web/test/signup.test.ts` (qué se ofrece en cada caso, las rutas, y que los dos idiomas pidan los mismos datos) y `registro.test.tsx` (lo que se ve y lo que pasa al tocar; `live.ts` corre una pantalla con sus efectos). De la sesión: `packages/client-core/test/enter.test.ts`.
