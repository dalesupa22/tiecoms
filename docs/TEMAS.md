# Temas del chat

Pedido de Danny (28-sep-2026). Un chat sigue siendo un solo chat. Los **temas** son etiquetas que se le ponen a los mensajes, y se muestran como banderitas en una fila arriba del chat.

Los temas no son hilos ni tareas:
- Un **hilo** es una conversación aparte que se abre desde un mensaje, y sigue igual que antes.
- Una **tarea** es lo que antes se llamaba «asunto». En la interfaz ahora dice «Tareas».

## Reglas (iguales en web, iOS y Android)

- No hay límite práctico de temas activos. Danny lo pidió el 28-sep-2026, después de probar con 5. `TOPIC_LIMIT` = 50 es solo un tope técnico, y los archivados no cuentan.
- Cualquiera que pueda escribir en el chat puede crear, renombrar, cambiar de color, archivar o quitar un tema.
- Cualquiera también puede etiquetar **cualquier mensaje**, sea suyo o de otra persona. Queda registrado quién le puso el tema (`topicBy`), y la interfaz muestra «tema puesto por X» cuando no fue el autor del mensaje.
- **Fila de banderitas**: va debajo de los chips (Fijados, Tareas, Hilos, Agenda, Enlaces) y tiene scroll horizontal.
  - Primero «Todo» (el chat entero; en web tiene otra forma, porque no es un tema) y después «💬 General» (lo que no se puso en ningún tema). En web los dos **llevan siempre su nombre y no se corren** con los demás: con solo el ícono no se sabía qué eran (Danny, 28-dic-2026). Sin temas activos son lo mismo, y queda uno solo, «Todo».
  - Después van los temas activos. El que está abierto siempre se ve: si no cabe en la fila, pasa de primero mientras se siga en él. Ninguno se ve a la mitad: los que no caben salen en «N más», que abre la lista completa con lo que falta por leer en cada uno. Orden (Danny, 30-sep-2026): primero los temas con algo **sin leer para mí**, y luego el resto; los dos grupos en el **orden guardado del chat** (por defecto el de llegada; se cambia arrastrando, `PUT /conversations/:id/topics/order`). Entre los no leídos no se ordena por hora. Un tema nunca sale dos veces, y al leerse vuelve a su lugar; en web, cuando se sale de él, para que no se pierda de vista. El bloque de no leídos es solo presentación: arrastrar mueve el tema dentro del orden guardado. En web el cálculo vive en `apps/web/src/topic-order.ts` (`orderTopicsForDock`), con los mensajes que tiene el cliente (seq > lo leído y `topicId`); no hace falta nada del API.
  - Al final va «Archivados N», si hay alguno.
- **Tres vistas** (pedido de Danny, 29-sep-2026, reemplaza la regla anterior de «Todo» con los no leídos):
  - **General** (así abre el chat): solo los mensajes **sin tema**, sin las tarjetas de tareas de un tema. Los mensajes de temas archivados cuentan como sin tema.
  - **Todo**: todos los mensajes, cada uno con su etiqueta.
  - **Un tema**: solo sus mensajes y las tarjetas de sus tareas. Tocar la misma banderita otra vez vuelve a General.
- **Lo que se escribe** en General o en Todo sale sin tema, y en web el campo lo dice: «Mensaje en General». Dentro de un tema sale con ese tema, y el campo lo indica con «Mensaje en X».
- **Abrir un enlace a un mensaje** (`?m=`) selecciona el tema actual incluso desde **Todo**, centra el mensaje y lo resalta. Si no tiene tema o el tema está archivado, se abre en **Todo**. Se espera la carga de los temas antes de elegir el filtro. Los saltos locales, como una búsqueda dentro del chat, conservan **Todo** si ya estaba seleccionado. Véase [ENL-03](APP_LINKS.md#enlaces-de-mensajes-del-14-de-diciembre-de-2026).
- **El número de cada banderita** es lo que tiene **sin leer**. En General es lo sin leer que no tiene tema. Así no se pierde lo que llega a un tema mientras estás en General. Sin pendientes, no sale número. Los mensajes propios y los de sistema no cuentan.
- **Al abrir un chat desde la lista con no leídos** (sin un mensaje concreto): abre en el tema del **primer no leído**, en ese mensaje y con la línea «N mensajes nuevos». Si ese primer no leído no tiene tema, abre en General. Sin no leídos, abre en General como siempre.
- **Ponerse al día por temas** (Danny, 28-dic-2026; web). Las reglas están en `topic-order.ts` y se prueban en `topic-order.test.ts`, `topic-dock.test.tsx` y `read-actions.test.ts`:
  - **Tocar un tema que tiene algo sin leer** abre en lo primero que falta, con la línea «Nuevos» encima. Antes abría al final.
  - **Tocar en la lista el chat que ya está abierto** lleva al tema con lo que falta. Antes no pasaba nada.
  - **Al terminar un tema** sale «Siguiente tema: X», y solo cuando no queda ninguno se propone el chat siguiente. La flecha ↓ de la barra de sin leer y el atajo ⌥⇧↓ hacen el mismo recorrido. El orden es el de la fila, con General al final.
  - Un tema que se deja con algo sin leer no se vuelve a proponer, salvo que le llegue algo más: si no, se iría y volvería entre dos.
- **Un tema (o General) sin nada reciente** (web): al abrir un chat solo se traen los últimos 50 mensajes, y pueden ser todos de otro tema. En ese caso se buscan hasta 300 más, y después ofrece «Buscar más atrás» o «Ver todo el chat». Antes salía en blanco, o decía que no había mensajes.
- **Mantener presionada una banderita** (o clic derecho) abre: Renombrar, Cambiar color, Archivar y Quitar tema.
  - **Archivar** saca la banderita de la fila. Los mensajes conservan la etiqueta en gris y el tema se puede restaurar si hay espacio.
  - **Quitar** borra el tema y deja sus mensajes sin tema. Pide confirmación y no borra ningún mensaje.
- **«＋ Tema» va siempre al final de la fila y a la vista** (web; `AddTopic`), también en un chat con otros canales que todavía no tiene temas: ahí solo estaba en ⋯ y no se encontraba (Danny, 28-dic-2026). En el celular, si hay temas que no caben, queda dentro de «+N». Un chat sin canales ni temas no tiene fila: se crea desde ⋯.
- **Etiquetar un mensaje**: desde la barra al pasar el mouse («🏷 Tema»), desde el menú del mensaje (submenú «Tema») o tocando la etiqueta que ya tiene. Solo se puede usar un tema activo del mismo chat. En web, «💬 General» es la primera opción y le quita el tema. La etiqueta se ve en «Todo»; dentro de un tema sobra.
- **Con otros canales conectados** (correo, WhatsApp o Teams; docs/CORREO.md), en web los canales se recogen en un solo botón al comienzo y la fila queda para los temas.

**Pendiente en iOS y Android:** lo que dice «web» o «en web» arriba. Allá la fila sigue con «General» de primera y no hay «Siguiente tema».

## API

| Método | Ruta | Qué hace |
| --- | --- | --- |
| GET | `/conversations/:id/topics` | Lista activos y archivados |
| POST | `/conversations/:id/topics` | Crea un tema con `{ name, color?, icon? }`. Responde 409 si el nombre está repetido o se llega al tope técnico |
| PATCH | `/topics/:id` | Cambia `{ name?, color?, icon?, archived?, position? }`. Restaurar también respeta el límite |
| DELETE | `/topics/:id` | Quita el tema. Sus mensajes quedan con `topicId: null` |
| PUT | `/messages/:id/topic` | Pone `{ topicId }` o `{ topicId: null }` |

`SendMessageInput.topicId` manda el mensaje directamente con ese tema (en anónimo, `AnonMessageInput.topicId`). Cualquier cambio de temas emite el evento `topics.changed`, que lleva la lista completa. Etiquetar un mensaje emite `message.updated`.

Los cambios de base de datos están en la migración `032_conversation_topics.sql`. Crea la tabla `conversation_topics`, agrega `messages.topic_id` y `messages.topic_by`, y agrega `issues.topic_id`. Una tarea lleva el tema del mensaje del que sale, o el filtro activo al crearla; en la lista, la ✕ se lo quita y el menú de la tarea lo cambia (`PATCH /issues/:id { topicId }`).

## Tarjeta de tarea en el chat

Cuando alguien crea una tarea (el mensaje de sistema `issue.created`, sin `parentIssueId`), el chat ya no muestra la línea «Creó la tarea…». En su lugar muestra una **tarjeta completa**, como un evento:
- Encabezado «☑ TAREA DE <nombre>», con la etiqueta del tema a la derecha y la ✕ para quitarlo.
- Casilla para marcar hecha, título (al tocarlo se abre la tarea), responsable con avatar, fecha (en rojo si está vencida), estado y 💬 con el número de comentarios.
- Los 2 últimos comentarios y «Ver los N comentarios».
- Un campo «Comenta esta tarea…» para comentar desde el chat (`POST /issues/:id/comments`). No aparece si la tarea está cerrada.
- El borde izquierdo es naranja, rojo si está vencida y verde si está hecha. Clic derecho o pulsación larga abre el menú rápido de la tarea.
- Al filtrar por un tema se ven también las tarjetas de las tareas de ese tema.
