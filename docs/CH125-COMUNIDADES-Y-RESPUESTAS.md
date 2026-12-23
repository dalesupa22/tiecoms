# CH125 · Guardados, empresas, comunidades, encuestas y respuesta obligatoria

Pedido del usuario (22-dic-2026): guardar mensajes como los marcadores de X; ver de un vistazo con qué empresa es cada grupo, también cuando son varias; que cada empresa vea a la otra; comunidades con grupos públicos y privados; encuestas; escribir con el nombre o en anónimo dentro de un mismo grupo, también en los que no son de una comunidad y tienen mucha gente, y grupos anónimos como los de Reddit; tableros, compras y pagos en la comunidad; y poder exigir que confirmen recibido o que respondan antes de seguir en el chat.

**Estado: servidor y web hechos y probados en local. Nada de esto está en producción todavía.** Qué hay en cada teléfono: [Qué va en cada app](#qué-va-en-cada-app).

Todo lo nuevo del contrato es aditivo y opcional (`packages/contracts/src/social.ts` y `community.ts`). Una app anterior ignora los campos nuevos y ve los mensajes de siempre: una encuesta le llega como texto con las opciones numeradas, y un mensaje anónimo, a nombre de «Anónimo».

## Con qué empresa es cada grupo

La regla vive en `apps/web/src/companies.ts` (`companiesIn`) y `places.ts` (`groupCards`, `withWho`):

- Sale de **quiénes están adentro**, no del nombre del grupo. Mi empresa y los agentes no cuentan.
- Si de la otra empresa aún no entra nadie, vale la de la relación (o la que se espera, `counterpartName`).
- Entre varias, primero la de la relación y luego por cantidad de personas.

Cómo se ve, igual en Grupos, la bandeja, el buscador y el encabezado del chat:

| Grupo | Foto | Texto |
| --- | --- | --- |
| Con una empresa | El logo de esa empresa | Su nombre, en su color |
| Entre varias | Los logos juntos | «Los Andes + Rosario», «Los Andes + 2» |
| Solo de mi empresa | `#` en el color del grupo | Nada |
| De mi empresa con alguien de fuera | `#` con el logo pequeño de esa empresa | Su nombre |
| Canal propio dentro de una relación | Logo con candado | «U. de los Andes · interno» |
| De una comunidad | La cara de la comunidad | El nombre de la comunidad |
| Con foto | La foto, con el logo pequeño | Igual que arriba |

- El nombre de la empresa no se repite si el grupo ya lo trae («Los Andes - Finanzas»).
- La pantalla de Grupos (tarjeta por empresa, «Entre varias empresas» y comunidades) y el perfil de cada empresa está en [GRUPOS.md](GRUPOS.md#grupos-por-empresa-ch125-22-dic-2026).

### Cada quien ve a la otra empresa

Quien abre una relación escribe el nombre de la otra empresa, y el espacio queda guardado así. Para la gente de esa otra empresa el espacio es con quien lo abrió. Lo resuelve el servidor (`apps/api/src/modules/space-name.ts`), así que también lo ven bien las apps ya instaladas:

- En el mismo grupo, Xertify ve «U. de los Andes» y alguien de los Andes ve «Xertify».
- En uno de tres empresas, cada quien ve a las otras dos.
- En un enlace o correo de invitación todavía no se sabe de qué lado está quien lo abre: salen las dos («Xertify + U. de los Andes»).
- Una comunidad va siempre con su propio nombre y su cara, sin importar cuántas empresas tenga.

## Guardados

- Un toque guarda y otro quita: al pasar el mouse, en el menú del mensaje o con pulsación larga. La carpeta se elige después, desde el aviso o en Guardados.
- Página `/guardados`: buscar, filtrar por carpeta y por tipo (enlaces, fotos y videos, archivos, notas de voz), y volver al mensaje en su chat.
- Es personal: quien escribió el mensaje no se entera. Hasta 50 carpetas.
- Si salgo de un chat, lo que guardé de ahí deja de verse, y vuelve si regreso con ese historial. Los mensajes de una sola vista no se guardan.

## Encuestas

- Desde el ＋ del chat. De 2 a 12 opciones, una o varias respuestas, con o sin hora de cierre.
- **Voto secreto:** nadie ve quién votó qué, tampoco quien la creó. No se guarda la persona ni la hora, solo una huella para no contar dos veces. Lo que eligió queda cifrado con la clave del servidor (`poll_ballots.sealed`): con la base de datos sola no se puede leer un voto.
  - En un chat, **el resultado sale al cerrarla y solo si votaron al menos 3 personas** (`PollDTO.hidden`, `POLL_SECRET_MIN`). Mientras tanto se ve cuántas han votado. Con el resultado en vivo bastaba mirar qué opción subía cuando alguien contestaba, y más si todos tenían que votar.
  - Si cierra sola, el resultado lo manda el worker a esa hora (`poll.close`).
  - Lo que no se puede evitar: si todos eligen lo mismo, el resultado dice lo que votó cada quien.
- **Todos tienen que votar:** es una respuesta obligatoria; se cumple votando o contestando el mensaje.
- El voto se puede cambiar hasta que cierre. La cierra quien la creó o quien administra el chat.

## Confirmar recibido y respuesta obligatoria

Un mensaje puede pedir una de dos cosas:

- **Confirmar recibido** (`receipt`): se cumple con el botón «Recibido», con 👍 o ✅, o contestando.
- **Exigir respuesta** (`answer`): se cumple escribiendo una respuesta. Una reacción no cuenta.

A quien se lo piden no puede seguir escribiendo **en ese chat** hasta cumplir. Lo demás sigue libre: leer, reaccionar y usar los otros chats.

- Mientras deba una respuesta, lo que escriba **es** la respuesta: sale citando ese mensaje. Lo que ya llevaba escrito nunca se pierde.
- **«No puedo ahora»** libera el chat y quien preguntó lo ve, con la nota si la dejó. Solo aplica a «exigir respuesta».
- Se le pide a todo el grupo o a personas elegidas (hasta 30). No cuentan los bots ni quienes me bloquearon.
- **Siempre en este chat** (info del chat › «Pedir en cada mensaje mío»): contestar el último mensaje cubre los anteriores.
- Hasta 5 mensajes con algo pendiente por persona en cada chat, sin contar los de «siempre».
- Quien lo pidió ve quién contestó, quién lo vio y a quién le falta; puede recordarles (cita el mensaje y no vuelve a exigir) o retirarlo. El recordatorio nombra hasta 50 personas (`MENTIONS_MAX`); si faltan más, la ventana dice cuántas quedan por fuera.
- Con alguien que ya cumplió, el texto del mensaje no se puede cambiar: si no, la confirmación no probaría nada.
- Se exige en lo que la persona escribe (HTTP y socket), **y solo desde una app que muestra lo que le piden** (`showsAsks: true` al enviar). Las ya instaladas siguen escribiendo como siempre: frenarlas sin que vean por qué las dejaría trabadas. Los mensajes programados, los agentes, gg y las integraciones no se frenan.
- Un mensaje programado también puede pedir confirmación o respuesta: pide lo que diga la barra de encima al programarlo, se ve en la lista y «Deshacer» lo conserva.
- Si la piden mientras se graba una nota de voz, antes de enviarla la app dice que saldrá como la respuesta. Un mensaje de una sola vista no sirve de respuesta: queda con «Reintentar» para cuando ya no se deba nada.
- El bloqueo responde `409 conflict` con `details.reason = 'answer_required'`. **No usar un código nuevo:** las apps anteriores reintentan sin fin lo que no conocen.

### Constancia

Documento para copiar, imprimir o descargar: el texto exacto, quién lo envió y cuándo, quién lo vio, quién confirmó o contestó y cuándo, y la huella SHA-256 de cada texto. Quien lo pidió o administra la ve completa; quien contestó, solo la suya.

En el texto para copiar, cada renglón escrito por la gente (el mensaje, las respuestas, el motivo de un «No puedo ahora») sale con `>` adelante. Lo que no lo lleva lo puso Chaggu: así nadie escribe un mensaje que parezca otro renglón de la constancia.

Es distinta de los recibos firmados de `ch121/constancias` (piloto sin publicar), que siguen aparte.

### Parte legal (Colombia)

Leído en los textos oficiales del Senado el 22-dic-2026. **No reemplaza el concepto de un abogado**, que debería validar la redacción final.

- **Ley 527 de 1999** (<http://www.secretariasenado.gov.co/senado/basedoc/ley_0527_1999.html>):
  - Arts. 5 y 10: un mensaje de datos tiene efectos y sirve como prueba.
  - Art. 20: si quien envía pide acuse y no se acordó una forma, basta cualquier comunicación o acto del destinatario que muestre que lo recibió. Si dijo expresamente que los efectos dependen del acuse, el mensaje se tiene por no enviado hasta que llegue.
  - Art. 21: con el acuse se presume que lo recibió, pero no que el contenido coincida. Por eso la constancia lleva la huella del texto.
  - Art. 22: esas reglas son solo sobre el acuse; lo demás depende de cada acto.
- **Qué prueba:** que se envió, que llegó y qué contestó. **No prueba que esté de acuerdo.**
- **La ley no obliga a contestar.** Que haya que responder para seguir es una regla del chat, no una obligación legal.
- **Ley 2191 de 2022, desconexión laboral** (<http://www.secretariasenado.gov.co/senado/basedoc/ley_2191_2022.html>): fuera de la jornada, el empleador debe abstenerse de hacer requerimientos (art. 3), y pasar por encima de eso de forma repetida puede ser acoso laboral (art. 4). Por eso existe «No puedo ahora», y al pedir respuesta la app avisa si la persona está en su horario de descanso.
- El art. 5 de esa ley pide un canal de quejas, a nombre propio o anónimo: es un uso natural del espacio anónimo.

## Comunidades

Una comunidad es un espacio (`workspaces`) con fila en `communities`: un grupo de **Avisos** que todos ven, los grupos que haga falta y, si se quiere, grupos anónimos, tableros y una tienda. Página `/comunidad/:id`, con pestañas Inicio · Anónimos · Tableros · Tienda · Directorio. El directorio tiene dos caras: **Empresas** (se busca por lo que ofrecen: «¿Qué necesitas?») y **Personas**; si toda la gente es de una sola empresa, solo Personas.

Se presenta como una empresa: portada, página web, redes, lo que ofrece y fotos. Las reglas son las mismas y están en [GRUPOS.md](GRUPOS.md#la-vitrina-con-qué-se-presenta). Lo que ofrece y las fotos van en Inicio.

| Tipo de grupo (`access`) | Cómo se ve | Quién entra |
| --- | --- | --- |
| Avisos (`announcements`) | 📣 | Todos; escribe solo quien administra |
| Para todos (`everyone`) | `#` | Todos, solos, al entrar a la comunidad |
| Público (`open`) | `#` «Público» | Quien quiera, con un toque |
| Privado (`private`) | 🔒 «Privado» | Se ve que existe y se pide entrar; lo acepta quien lleva el grupo |
| Oculto (`hidden`) | 🔒 «Oculto» | Solo a quien agreguen. Saben que existe quienes están adentro y quien administra la comunidad |

- **Administran** quien la creó y a quien nombre. Solo quien la creó puede cerrarla, y no se le puede sacar ni quitar la administración.
- **Un grupo privado lo lleva quien lo creó.** Quien administra la comunidad o la empresa no entra a leerlo ni decide quién entra, salvo que también lleve ese grupo. Las reglas completas están en [Privacidad](#privacidad).
- Quien administra agrega directo a personas **de su empresa**. A las demás se les comparte el enlace, que sirve para personas de cualquier empresa.
- «Que la gente de {empresa} la encuentre» (`joinPolicy: 'org'`) deja que los colegas entren sin invitación.
- Los demás crean grupos solo con «Cualquiera puede crear grupos» (`membersCreate`), y nunca «para todos». Tope: 100 grupos.
- Los ajustes de la comunidad, de un grupo, de un grupo anónimo o de un tablero mandan **solo lo que la persona cambió** (`onlyChanged`): si dos administran a la vez, lo de una no deshace lo de la otra.
- Un grupo hecho por el camino de siempre dentro de una comunidad nace **oculto** (`adoptGroup`); ahí no hay grupos «solo mi empresa».
- **Quien entra puede leer todo el historial, pero nada le sale como no leído** (`enterGroup` deja la lectura al día).
- La info del grupo dice quién puede leerlo según su tipo (`cm.scope.*`): en Avisos y «para todos», toda la comunidad; en uno público, cualquiera que entre; en uno privado, quien acepten. «Solo las personas de este grupo» queda para los ocultos y los que no son de una comunidad.
- Si la comunidad o el tablero que alguien mira se cierra, o lo sacan, la página dice que ya no está y ofrece salir.
- No hay forma todavía de mover a una comunidad un grupo que ya existe.
- La página anterior «novedades de un grupo» se retiró: estos grupos la reemplazan.

### Pedir entrar a un grupo privado

- La petición le llega a quien lleva el grupo: aviso, franja dentro del chat y línea en Grupos («N personas piden entrar»).
- «Aceptar» mete a la persona y le avisa. **«Ahora no» no se le avisa**, y se puede deshacer (`accept: null`) desde el aviso o en «Quién entra», en la info del grupo. Después de un «ahora no», la persona puede volver a pedirlo a las 24 horas.
- Si un grupo privado pasa a público, quienes esperaban entran solos.

### Tableros

Tarjetas en columnas, para una cartelera (Busco y ofrezco, Convocatorias, Beneficios) o para trabajo en equipo.

- Publica cualquiera o solo quien administra (`posting`). Con «Es de todo el equipo» (`shared`), cualquiera mueve y edita; si no, solo quien publicó y quien administra.
- Una tarjeta lleva título, detalle, enlace, etiqueta, fecha, **persona encargada**, comentarios y «Me interesa». A quien queda encargado **no** se le notifica todavía.
- Al quitar una columna, sus tarjetas pasan a la primera; la app lo avisa antes de guardar.
- Quitar una tarjeta se puede deshacer. Lo que quitó quien administra no lo devuelve su autor.
- Topes: 20 tableros, 8 columnas y 1.000 tarjetas por tablero.

### Tienda, cuota y pagos

Vende la comunidad, no su gente entre sí (para eso está el tablero «Busco y ofrezco»). Tres cosas (`kind`):

- **Cuota** (`fee`), por persona o por empresa, con fecha hasta la que vale. Quien la paga queda **«al día»**; por empresa, queda al día toda su gente. La empresa dueña de la comunidad cuenta como cubierta. Quien administra ve quién pagó y a quién le falta, y puede recordarles (una vez cada 20 horas). Con pagos hechos ya no se cambia si es por persona o por empresa.
- **Entrada** (`ticket`): fecha, lugar, cupos que se descuentan solos, código para la puerta y lista de asistentes.
- **Producto** (`product`): lo demás, con o sin límite de unidades.

Una entrada o un producto pueden tener **precio para quien está al día** o ser solo para ellos. Lo que alguien ya pagó se pausa, pero no se quita de la tienda: se perdería la lista de quién compró.

**Chaggu no mueve la plata.** Hay dos formas (`payWith`):

- **Por fuera** (`manual`), la que iría a producción: la persona ve cómo pagar (transferencia o el enlace que ya usen), el cupo le queda guardado 3 días y quien administra confirma. También puede registrar un pago que ya recibió, devolver y marcar la factura como enviada.
- **De prueba** (`test`): simula que pasó o que lo rechazaron. Solo con `TEST_PAYMENTS=true`, y el servidor **no arranca** si está prendido en producción.

Nunca se piden ni se guardan datos de tarjetas o cuentas. Lo que alguien compra lo ven esa persona y quien administra; los demás, a lo sumo, cuántos cupos quedan. El precio se escribe con impuestos: la tienda no los calcula ni emite facturas, solo pasa los datos de quien pide una y deja marcarla como enviada.

#### Plazos, y lo que no puede pasar

La regla que manda: **nada de lo que alguien pagó, o dijo que pagó, desaparece sin que se entere.**

- Una compra sin pagar guarda el cupo 3 días si se paga por fuera y 30 minutos en el pago de prueba, sin pasar de cuando cierra la venta o empieza el evento (siempre quedan 2 horas para transferir). Cambiar la cantidad o retomarla no alarga el plazo.
- **«Ya pagué»** detiene el plazo: ya no se vence ni se borra de un toque, y le toca a quien administra confirmar o decir «No llegó». Quien compró se entera de las dos.
- **Si se venció, sigue a la vista 60 días** con su número, por si la plata iba en camino: la persona puede decir «Ya pagué» o volver a apartar.
- **Dos personas de la misma empresa** no pagan dos veces la cuota: la segunda ve «Andrés la está pagando» y puede tomarla, salvo que ya hayan dicho que pagaron.
- **Entre que se vence una cuota y sale la siguiente** sigue al día quien pagó la última. Con dos a la venta se pide primero la que vence antes.
- **En la puerta**, cada código sirve solo para su evento. Una entrada para tres deja pasar a tres, de a una o juntas, y se puede deshacer.
- Anotar dos veces el mismo pago, pasarse del tope, salir con una entrada pagada, sacar a quien la tiene o cerrar la comunidad con compras vivas: se pregunta antes (`409`, `canForce`). Con plata en camino o entradas pagadas la comunidad no se cierra.
- Quien administra sola nombra a alguien antes de irse, para que la tienda no quede sin quien responda.

#### Quién vende

La Ley 1480 de 2011 obliga a decir a quién se le compra (art. 50), y a quien presta la plataforma —Chaggu— a exigirle a cada vendedor nombre, documento, dirección y teléfonos (art. 53). Por eso:

- Nada con precio se publica sin esos datos (`409 conflict`, `reason: 'need_seller'`). Se piden **una vez**, al poner el primer precio, sin perder lo escrito. Lo gratis no los necesita.
- Quien compra los ve en la página de lo que compra, antes de pagar y en el comprobante, con las condiciones de cambio y el enlace a la Superintendencia. Si la comunidad no escribe condiciones propias, sale el derecho de retracto del art. 47 (solo cuando el precio es en pesos).
- Cada compra guarda a quién se le compró **ese día**, aunque después cambien los datos.

#### Qué falta para cobrar de verdad

1. **Una pasarela de pagos** (Wompi, PayU, Mercado Pago…), si se quiere tarjeta o PSE dentro de la app. La cuenta la abre el dueño de Chaggu; el pago entra por su página y vuelve confirmado por el servidor de la pasarela, nunca por lo que diga el navegador. Hay que decidir de quién es la cuenta: de Chaggu o de cada comunidad.
2. **Del art. 50 falta:** radicar reclamos con número, fecha y seguimiento; condiciones generales de la venta que se puedan descargar; y confirmar el pedido por correo a más tardar el día siguiente.
3. **Art. 51:** devolver pagos con tarjeta o PSE cuando hubo fraude, no llegó o llegó mal. Aplica al conectar la pasarela.
4. Que un abogado valide los textos y quién responde ante quien compra.

Textos leídos el 22-dic-2026 en el sitio del Senado: <http://www.secretariasenado.gov.co/senado/basedoc/ley_1480_2011_pr001.html>. El plazo de 15 días calendario para devolver la plata viene de la Ley 2439 de 2024, art. 3.

#### En los teléfonos

La tienda no está en iPhone ni en Android. Antes de llevarla hay que separar qué se vende ([Apple 3.1](https://developer.apple.com/app-store/review/guidelines/), [Google Play](https://support.google.com/googleplay/android-developer/answer/9858738)):

- Entradas a eventos presenciales y cosas físicas: se cobran por fuera de la compra dentro de la app.
- Contenido digital (una guía en PDF) y charlas en línea para muchos: Apple exige su propia compra dentro de la app; Google pide la suya para lo digital y, por deducción, para las charlas.
- La cuota anual de un gremio no la resuelve el texto de ninguna de las dos: hay que preguntarles.
- En la tienda de Colombia, Apple no deja poner botones o enlaces a otra forma de pago para lo que exige su compra.

## Con mi nombre o en anónimo

Hay dos formas, y las dos cumplen las mismas reglas.

**Un solo grupo, no uno con nombre y otro anónimo.** Con dos, la conversación se parte: la pregunta queda en uno y la respuesta en el otro, y quien aparece en el anónimo ya se está señalando. En uno solo, quien escribe en anónimo está entre todos los demás, y mientras más gente haya más difícil es saber quién fue. El grupo totalmente anónimo se deja para lo que se lee por temas y no como un chat.

### 1. En un grupo normal, cada quien escoge

Sirve en cualquier grupo, sea de una comunidad o no, también entre empresas. En directos, hilos y Avisos no.

- Viene apagado. Lo enciende quien administra el grupo: en Info del grupo → «Escribir en anónimo», y en una comunidad, donde se escoge quién entra. En el chat queda dicho que cambió la regla.
- La foto junto al campo de texto dice con qué nombre se sale; al tocarla se cambia entre el nombre y el alias («🐧 Pingüino índigo»). En anónimo, el borde del campo cambia de color y arriba queda «Hoy escribes como…».
- **El alias cambia cada día** (a las 4:00 a. m. de Colombia) y es otro en cada grupo: lo que alguien dijo ayer no se puede juntar con lo de hoy. Un mismo nombre no se repite en dos meses.
- **A los 7 días se borra lo que permitiría saber de quién era** (`ANON_KEEP_DAYS`, `forgetDays` en `anon-chat.ts`). Hasta ese día la persona puede corregir o borrar lo suyo; después nadie puede saber que es suyo, tampoco quien tiene la clave del servidor. Quien administra lo puede quitar siempre.
- Corregir pasa por la misma revisión que enviar (`leakIn`): un teléfono o un correo no salen; si quedó su nombre o un enlace que la delata, se le avisa y decide. El editor se cierra solo cuando el servidor aceptó; si no, lo escrito se queda ahí.
- La elección se recuerda por chat en ese dispositivo. Lo que se estaba escribiendo no se pierde al cambiar.
- **En anónimo solo va el texto** (y citar un mensaje), en el tema que esté abierto. Un archivo, una nota de voz, una mención o una tarea llevan o dejan rastro de quién es.
- Lo demás sigue siendo con nombre, y la app lo pregunta antes: reaccionar, votar en una encuesta abierta, fijar, soltar una tarea, un correo o un WhatsApp sobre el chat, compartir ahí un enlace o una llamada. Donde se escribe o se escoge en una ventana (un hilo, una tarea, una reunión, un chat aparte, reenviar, contestar desde Menciones), la ventana avisa «Esto sale con tu nombre, no con tu alias». **Toda forma nueva de mandar algo a un chat pasa por una de las dos:** `asMyself` o `<NamedHere>` (`screens/AnonMode.tsx`).
- Un mensaje anónimo no cumple con una respuesta pendiente: esa se contesta con el nombre. Pero deber una respuesta **no** impide escribir en anónimo: si un alias se callara hasta que alguien contesta, se sabría quién es.
- La persona sigue en la lista del grupo. Sacarla diría quién es por descarte.

Cómo queda guardado: el mensaje es de la cuenta compartida **«Anónimo»** (`ANON_USER_ID`) con el alias al lado (`messages.anon`). Las apps ya instaladas muestran «Anónimo». A esa cuenta no se le puede escribir, llamar ni bloquear, y no sale en Directorio; un mensaje suyo sí se puede reportar. Una tarea hecha a partir de un mensaje anónimo dice «Pedido por Anónimo», y un hilo no agrega a quien lo escribió.

### 2. Grupos anónimos

Publicaciones con votos, comentarios anidados, encuestas, etiquetas (Pregunta, Idea, Inquietud, Gracias), búsqueda y orden por lo más movido, lo nuevo o lo más votado. Una comunidad puede tener hasta 30, cada uno con nombre e ícono. En cada grupo la persona tiene un alias fijo («Jirafa coral»), como en Reddit, y puede publicar con uno de una sola vez («Anónimo 4821»).

### Lo que sostiene la promesa. Si algo cambia aquí, que siga cumpliéndose

- Ninguna tabla `anon_*` guarda quién escribió: solo huellas HMAC con la clave del servidor (`ANON_KEY`) y una sal al azar **por cuarto**. Cada cuarto da un alias distinto, así que lo dicho en uno no se ata con lo dicho en otro. En un grupo normal la sal es **por día** (`anon_days`): borrarla deja la huella sin forma de comprobarse. Las huellas de voto y reporte cambian en cada publicación.
- **Reintentar no lo publica dos veces.** La app manda un id por borrador (`clientId`, `clientMessageId`) y el servidor devuelve lo que ya salió. En publicaciones y comentarios ese id no se guarda: el de la publicación es una huella suya con la sal del cuarto (`draftId` en `anon.ts`). En la app, lo que va saliendo vive solo en memoria (`sendOnce` en `anon-mode.ts`).
- No deja rastro en auditoría, en los avisos en vivo, en notificaciones a su nombre ni en gg. Las rutas van sin registro (`logLevel: 'silent'`).
- Con menos de 5 personas no se puede escribir: sería adivinar.
- **No es anonimato absoluto.** Quien opera los servidores y tiene la clave podría comprobar de quién es algo: en un grupo anónimo, siempre; en un grupo normal, durante 7 días. La app se lo dice a la gente en «¿Qué tan anónimo es?».
- Lo que se borra aquí sigue en las copias de respaldo de la base (RDS) mientras existan, y por eso la app dice que ahí puede durar más. Antes de desplegar hay que mirar cuántos días se guardan y si hay copias hechas a mano.

### Moderación

- En un grupo normal, quien lo administra quita el mensaje o pausa el alias por un día, una semana o un mes. La pausa vale para los alias de los días que siguen, y mientras dura se conserva la sal del día en que se puso. Un mensaje de hace más de 7 días ya solo se puede quitar (`reason: 'anon_old'`).
- En un grupo anónimo puede fijar (hasta 3), cerrar comentarios, quitar, revisar reportes y **pausar** por un día, una semana o un mes a quien escribió, sin saber quién es. La pausa se puede quitar. Pausar no cierra el reporte.
- Se rechazan teléfonos, correos, insultos y las palabras que agregue la comunidad.
- 15 publicaciones por hora por persona. Lo propio no se puede votar.
- El motivo de un reporte se guarda como clave y cada quien lo lee en su idioma.
- Códigos propios, solo en rutas que las apps anteriores no usan: `anon_few_people` (409), `anon_muted` (403), `anon_contact` y `anon_words` (400).

### App Store

La regla 1.2 de Apple (<https://developer.apple.com/app-store/review/guidelines/>) pide a las apps con contenido de la gente un filtro, una forma de reportar, bloquear a quien abusa y un contacto publicado. Dice también que las usadas *principalmente* para chat anónimo pueden salir de la tienda sin aviso. En iPhone tiene que ir como algo secundario y moderado dentro de una comunidad, que es lo que es.

## Privacidad

Dos revisiones aparte intentaron leer lo que no les tocaba y averiguar quién había escrito algo. Cada regla de aquí tiene su prueba en `apps/api/test/privacy.test.ts`.

### Grupos privados y ocultos

- Administrar la comunidad o la empresa no da permiso adentro: ni leer, ni agregar, ni nombrar, ni conectar un bot. Decide quien lleva ese grupo (`CLOSED_GROUP` y `ConversationAccess.closed` en `access.ts`). Un hilo que sale de uno privado sigue la misma regla.
- La [supervisión de la empresa](GRUPOS.md#supervisión-administradores) no entra a las comunidades. En los demás grupos sigue igual.
- A quiénes invitaron por correo lo ve quien administra; los demás ven solo a quienes invitaron ellos.

### Invitaciones, en todos los grupos

- **Un enlace abre lo que su autor puede abrir hoy.** Si salió del grupo, lo sacaron o desactivaron su cuenta, ya no sirve (`opensGroups`; `409 conflict`, `reason: 'invite_dead'`). El que alguien sin administración hizo desde un grupo tampoco deja entrar a la empresa. Los de quien administra la empresa no dependen de ningún grupo (`orgInviteStands`).
- A un grupo de una comunidad invita quien la administra. Si es privado, además tiene que llevarlo.
- **Nadie da más historia de la que ve.** Quien entró «desde ahora» y agrega a alguien «con todo» le abre el chat desde donde lo ve él.
- **Cambia los grupos de siempre.** En la versión publicada, a quien sacan puede volver con un enlace que hizo antes y leer lo que se escribió después, y quien entró «desde ahora» puede abrirle a otra persona todo lo anterior. Eso se cierra con un arreglo que sale aparte ([CH125-PUERTAS.md](CH125-PUERTAS.md)) y que aquí ya está incluido: desde ese momento dejan de servir los enlaces cuyo autor ya no está en el grupo.

- Abrir el enlace de otro grupo del mismo espacio no le quita a nadie el cargo que ya tenía.

### Quien entra «desde ahora»

- No ve los mensajes, los correos compartidos ni las llamadas de antes: ni en el chat, ni en el historial de llamadas, ni al ponerse al día (`/events`), ni en vivo. Si alguien corrige, comenta o reacciona a algo de antes, su app solo sabe que pasó algo (`redacted`, `enteredLater` en `messages.ts`). A la llamada que está en curso sí puede entrar.
- Sí ve lo que hoy es del grupo: quiénes están, los temas, las tareas de todo el chat y la agenda, con las reuniones que ya estaban puestas.

### A quien sacan

- **De la comunidad:** no la encuentra, no puede entrar por su cuenta (`reason: 'expelled'`) y no le sirve un enlace de antes. Vuelve si la agregan o con un enlace nuevo.
- **De un grupo público:** tiene que pedirlo (`mustAsk` en el grupo; `reason: 'kicked'`).
- Quien se sale solo vuelve cuando quiera.
- Se guarda quién la sacó en `conversation_memberships.removed_by` y `workspace_memberships.revoked_by`.

**Al sacar a alguien se cierra lo que tenía abierto, en cualquier grupo.** Sale del grupo, de los hilos que cuelgan de él y de la llamada en curso. Los enlaces de invitado de esa llamada se apagan todos, para que no vuelva con uno que pegó otra persona; los invitados de los demás siguen adentro. En su historial, la llamada queda como terminada cuando ella salió, sin quién entró después. Dejan de servir las claves de integraciones que tenía ahí o en sus hilos, y el chat lo dice. Deja de ver las tareas restringidas de ese grupo hasta que la vuelvan a agregar a él o le asignen la tarea de nuevo; que la tarea cambie de chat o pase a ser restringida no se la devuelve. Los agentes que maneja con su llave salen de los chats que ella ya no puede leer. Si la suspenden, es lo mismo en todos sus grupos y además se apagan las llaves de sus agentes, que se quedan. Quien se va por su cuenta solo sale de la llamada; en un grupo cerrado de una comunidad también se apagan sus claves de integraciones, y si deja toda la comunidad ya no ve sus tareas restringidas. A un grupo del que la sacaron no vuelve por su cuenta. Un enlace, también el de un archivo, vale mientras quien lo hizo pueda hacerlo hoy. La integración que se quedó sin clave (`tokenHint` vacío) sale en la info del grupo como «Necesita una clave nueva». Cuando un grupo privado se abre, lo escrito hasta ahí lo siguen viendo solo quienes ya estaban, y la app lo dice antes de guardar. gg y los resúmenes usan solo lo que puede leer quien pregunta. Si quien lidera una comunidad borra su cuenta o la suspenden, hereda primero alguien de la empresa que organiza. El aviso de «leído» y el de un voto se borran al entregarse. Pruebas: `apps/api/test/{puertas,doors}.test.ts`.

**Lo que sale solo, más tarde,** se revisa al salir: un mensaje o una respuesta de correo programados no se mandan si quien los escribió ya no puede escribir en ese chat, y el aviso de una tarea vencida solo le llega a quien todavía la ve. Al tercero que se le vence el plazo se le cierra lo mismo que a quien sacan (`expireGuests` en `leaving.ts`), pero no cuenta como que alguien lo sacó: con un plazo nuevo vuelve por el mismo enlace.

Lo que **no** se cierra solo: a quien vuelve no se le devuelve a los hilos; borrar la propia cuenta no apaga las claves de integraciones ni las llaves de agentes que tenía, y ese cierre no queda con `removed_by`.

### Donde se puede escribir en anónimo

- Vale igual en los grupos que no son de una comunidad y en los chats con varias personas que no son un grupo. Ahí no hay quien administre: cualquiera lo enciende, lo apaga o pausa un alias, y queda dicho en el chat. Sigue valiendo aunque después se apague (basta con que el grupo tenga fila en `anon_rooms`; `archived_at` = apagado).
- No sale «escribiendo…» ni se cuenta quién vio un mensaje que pide confirmación (`seenHidden`). Confirmar o contestar sí queda con nombre y hora: para eso se pidió.
- Lo corregido o borrado no se puede releer en el historial de eventos: viaja siempre el texto de hoy (`withCurrentText`).
- En la administración de la empresa, la última actividad de cada persona sale por día y no por hora.
- Un voto secreto no deja escrito qué se eligió, tampoco en el aviso a los otros dispositivos de quien votó.
- **Los registros del servidor no dicen en qué chat fue algo.** Con la hora y la IP de quien acaba de leer un chat se sabría quién escribió un alias. El API anota la ruta sin el chat, sin el mensaje, sin la consulta y sin las llaves que van en la dirección (`log-safety.ts`); lo anónimo, el «leído» y los votos no se anotan. En nginx va la misma regla (`$tiecoms_safe_request_uri` y `$tiecoms_log`).
- **Nada sale con el nombre por accidente.** En anónimo no aparece «Responder por mí», pegar un enlace de Chaggu que dice quién lo hizo avisa antes de enviar, y un borrador de gg no se puede mandar con el alias, porque gg lo guarda a nombre de la persona.

### Lo que no se puede evitar

- **La hora.** En un grupo pequeño o callado, si alguien reacciona con su nombre y enseguida escribe un alias, se adivina. Quien administra puede sacar a alguien y mirar si el alias sigue. El mínimo de 5 cuenta cuentas, no personas.
- Pausar un alias de una sola vez calla también el alias fijo de esa persona en el mismo grupo.
- En una encuesta secreta se sabe el voto si todos eligieron lo mismo o si se lo cuentan.
- Citar un mensaje viejo muestra desde cuándo puede leer quien lo cita.
- Cuando alguien sale del grupo, o pasan los 7 días, lo que escribió con alias solo lo quita quien modera.
- Quien siga una conversación de un día para otro puede notar que «Gato rosa» y «Búho verde» hablan de lo mismo. El alias nuevo separa los mensajes, no lo que dicen.
- Quien tenga `ANON_KEY` podría comprobar de quién es algo, en un grupo normal solo durante 7 días. Con la base de datos sola no, aunque en un chat callado la hora de lectura puede sugerirlo.

## Con el teclado y el lector de pantalla

- **Grupos de opciones y pestañas** hechos con botones: `arrows` y `tabStop` (`apps/web/src/arrows.ts`). Con Tab se entra una sola vez, a lo escogido; con las flechas, Inicio y Fin se pasa a las demás. Donde escoger ya hace algo (votar, ir a otra pantalla), las flechas solo mueven el foco y se escoge con Enter o Espacio (`pick: false`). Una pestaña que cambia de dirección usa `keepFocus`: `navigate` quita el foco, y quien va con el teclado debe seguir en ella.
- El borde del foco va hacia adentro (`outline-offset` negativo) en lo que vive dentro de una caja que recorta: filas de una lista, pestañas y columnas.
- Los colores de una comunidad tienen nombre («Azul», «Verde»); el lector no dice solo «color 3».
- Al cerrar una caja (corregir un mensaje, contestar desde Menciones), el foco vuelve a donde estaba la persona. En el celular no vuelve a la caja del chat, porque subiría el teclado.
- Lo que avisa algo que hay que saber ya («Esto sale con tu nombre», «ya no está») va con `role="alert"`.

## Qué va en cada app

| | Web y escritorio | iPhone | Android |
| --- | --- | --- | --- |
| Grupos por empresa, tripartitos y comunidades | Sí | Sí | En curso |
| Entrar o pedir entrar a un grupo, aceptar | Sí | Sí | En curso |
| Perfil de empresa y de comunidad | Sí | Se ve; se edita en la web | En curso |
| Institución y rol encima de cada mensaje | Sí | Sí | En curso |
| Crear la cuenta desde un enlace | Sí | Sí | En curso |
| Crear y configurar comunidades | Sí | No | No |
| Escribir en anónimo en un grupo | Sí | Solo se ve el alias | Sale «Anónimo» |
| Grupos anónimos, tableros y tienda | Sí | No | No |
| Guardados, encuestas y respuesta obligatoria | Sí | No | No |
| Entrada sin el «Acepto los términos» arriba | No aplica | Sí | Sí |

## Servidor

- Migraciones `137_social.sql`, `138_comunidad_tableros_compras.sql`, `139_fundacion.sql`, `140_registro.sql` ([REGISTRO.md](REGISTRO.md)), `141_vitrina.sql` y `142_puertas.sql` ([CH125-PUERTAS.md](CH125-PUERTAS.md), puede haber salido antes). Piden PostgreSQL 15 o más (producción tiene 17.11). El API anterior funciona con la base ya migrada; el nuevo las necesita antes de arrancar.
- Rutas en `apps/api/src/social-routes.ts`; módulos `asks`, `polls`, `saved`, `communities`, `community-extras`, `anon`, `anon-rooms`, `anon-seen`, `anon-words`, `anon-chat`, `boards`, `store`, `space-name`, `leaving`, `company-profile`, `showcase` y `site-reader`.
- Notificaciones nuevas: `group_join` y `store` (ver [PUSH.md](PUSH.md)).
- Corregido de paso:
  - Los controladores del socket se registraban después de avisar `ready`: un mensaje enviado en ese instante esperaba 8 segundos y salía por HTTP.
  - En la lista de chats, al editar o borrar el último mensaje seguía saliendo el texto viejo hasta recargar (`patchPreviewIfLast` en `client-core`).
  - Si la base se cortaba, el API dejaba de entregar mensajes en vivo hasta reiniciarlo; y un enlace o un webhook lento detenía las notificaciones y a gg. Está en [CH125-PUERTAS.md](CH125-PUERTAS.md#el-segundo-arreglo-en-el-mismo-despliegue).
- Un enlace a una comunidad dentro de un mensaje sale como una ficha con su cara, y abre en la misma ventana.
- **Primero el API y después la web.** El API publicado borra del perfil de empresa lo que no le mandan; la web nueva lo nota (ese perfil llega sin `gallery`) y le manda todo (`company-form.ts`). Es una red, no el orden.

### Antes de llevarlo a producción

1. Crear **una sola vez** `ANON_KEY` en `shared/api.env` (`openssl rand -base64 48`). **No se cambia nunca:** con otra clave nadie podría editar lo que publicó ni cambiar su voto secreto. El API y el worker necesitan **la misma**, y sin ella no arrancan. Guardarla con las demás llaves.
2. No poner nunca `TEST_PAYMENTS`: con eso prendido, el API de producción no arranca.
3. En nginx, llevar lo de CH125 que está en `infra/nginx`: en `00-tiecoms-cloudflare.conf`, los mapas `$tiecoms_api_uri`, `$tiecoms_safe_request_uri`, `$tiecoms_safe_referer` y `$tiecoms_log`; en `tiecoms.conf`, el `if=$tiecoms_log` de los tres `access_log`; en `api-locations.conf`, las ubicaciones nuevas (lo anónimo sin registro de errores, fotos hasta 3 MB y documentos hasta 11 MB). Los archivos de producción se editan, no se reemplazan. Después `nginx -t`. Las expresiones se probaron con 47 direcciones de ejemplo, no con un nginx: `infra/test-nginx-oauth.py` lo hace, pero necesita la imagen `nginx:1.27-alpine`, que no está en el Mac. Los registros viejos ya tienen los chats y las direcciones: conviene rotarlos al desplegar.
4. Construir las imágenes a partir de la que está corriendo: las migraciones 114 a 124 solo existen ahí. Las 134 y 135 las usan ramas sin publicar.
5. Orden: migraciones 137 a 142, nginx, API y worker, web, escritorio. La app de Mac necesita versión nueva (0.3.33): trae la web por dentro, y en la publicada las preguntas de sí o no no se ven y cuentan como «no» (`asking.tsx`).
6. En AWS, al usuario del servidor: `chime:DeleteAttendee` (ver [LLAMADAS.md](LLAMADAS.md)), con el que se saca de la llamada a quien sacan del grupo; y `s3:DeleteObject` sobre `chaggu/org-documents/*` (ver [MODERATION.md](MODERATION.md)), con el que se borran los papeles de una empresa que se queda sin nadie. `node deletion.js probe` comprueba el segundo.
7. Cuando ya no quede corriendo el API anterior, repetir el relleno de `removed_by` que trae `142_puertas.sql`: lo que sacó el API viejo mientras convivían no quedó anotado.
8. No poner nunca `PREVIEW_ALLOW_LOCAL`: deja que el lector de páginas entre a la red interna (es para las pruebas).

**Si toca volver al API anterior a mano:** correr primero `infra/ch125-antes-de-volver.sql`. El anterior no sabe que la supervisión de la empresa no entra a las comunidades: sin ese archivo, quien administra una empresa podría leer los grupos privados y ocultos de las comunidades donde está su gente (`oversight-scope.ts`). Se puede repetir.

## Pruebas

- API: `apps/api/test/{asks,polls-saved,communities,privacy,anon,anon-chat,boards,store,space-name,doors,puertas,company-profile,showcase,live-after-cut,worker-lanes,page-html,mail-html,log-safety}.test.ts`, con lo mismo que haría una app anterior. `store.test.ts` necesita `TEST_PAYMENTS=true`.
- Cliente: `packages/client-core/test/{social,read-sync}.test.ts` y `social-live.test.ts` (este último con `API_URL`).
- Web: `companies`, `groups-home`, `name-tap`, `asks`, `anon`, `alias`, `store`, `showcase`, `company-form`, `question`, `rail-fit`, `notices`, `add-invite`, `app-links` y `community-routes`.
- A mano en la web: once personas inventadas de cuatro empresas, en claro y oscuro, computador y celular, en español e inglés.
- **Sin probar:** lector de pantalla real, Safari, Windows, teléfonos físicos, y arrastrar tarjetas con un mouse de verdad (se probó con eventos simulados).
