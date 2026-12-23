# CH125 · Mensajes que se quedaban en «Enviando…» o salían firmados por otra cuenta

Arreglo para la web publicada (`f4237436`). No toca el API, la base ni variables: sirve con el servidor de antes y con el del [arreglo de permisos](CH125-PUERTAS.md).
El escritorio lleva la web adentro y lo recibe con su próxima versión (0.3.33).

## Qué se corrige

Lo de «Antes» se comprobó con el código publicado.

| | Antes | Ahora |
| --- | --- | --- |
| 1 | Con red lenta, el segundo de dos mensajes seguidos se quedaba en «Enviando…» y solo salía al escribir un tercero. | Salen todos, en orden dentro de cada chat. El que espera un reintento no frena a los de otros chats. |
| 2 | Reenviar o compartir en varios chats decía «Reenviado» aunque faltaran (llegaban 2 de 8). | Dice «Enviando…» mientras tanto, y «Reenviado» cuando el servidor los recibió todos. Si alguno no salió dice cuántos, por qué, y lleva a ese chat. |
| 3 | Con dos pestañas, si en una salía Danny y entraba Lorena, lo que se escribiera en la otra salía firmado por Lorena. | La otra pestaña se cierra sola y dice quién entró. Lo que no alcanzó a salir queda guardado para su dueño. |
| 4 | Lo que esperaba en la cola salía con la cuenta que entrara después. | Sale cuando vuelve a entrar quien lo escribió. |
| 5 | Una pestaña borraba lo que otra tenía por enviar. | La cola del dispositivo es una sola y se junta. |
| 6 | Un borrador era del chat: quien entrara después en ese navegador lo veía en su caja. | Es de cada cuenta. Los que ya había quedan a nombre de la cuenta abierta. |
| 7 | Si el servidor cortaba la conexión, la pestaña se quedaba sin mensajes en vivo hasta recargarla. | Vuelve sola, con espera creciente (hasta 30 s). |
| 8 | Al volver la red, lo pendiente podía esperar hasta 30 s más. | Sale de una vez. |

## Cómo funciona

- `packages/client-core/src/client.ts`. `flush` vuelve a mirar la cola en cada vuelta (`nextPending`) y siempre deja puesta la siguiente; `deliver` no espera más de 30 s a una conexión muda. `send` devuelve con qué id quedó el mensaje y `sent(id)` avisa cuando el servidor lo aceptó o lo rechazó.
- **De quién es la sesión.** La cookie es de todo el navegador. Al renovar la sesión, si el servidor contesta con otra persona, `otherAccount` cierra la pestaña antes de usar esa credencial. Una pestaña recién abierta, que todavía solo mostraba lo guardado, sigue con la cuenta nueva sin decir nada.
- `apps/web/src/sent.ts` da el aviso de «Enviado»; `drafts.ts`, los borradores por cuenta; `onOtherAccount` (`app-client.ts`) es para lo que una pantalla recuerde de una cuenta.

## Publicar

Solo la web: pasos `compilar`, `armar` y `web` de `desplegar-puertas/desplegar.sh`. Quien la tenga abierta ve el aviso de versión nueva de siempre, y los archivos de la anterior siguen ahí.
**Volver atrás:** montar otra vez `ch125-f4237436/web/app` en nginx. Los borradores quedan guardados con su nombre nuevo: la versión anterior no los muestra, y vuelven a verse al subir de nuevo el arreglo.

## En los teléfonos

- **iPhone 1.7.32:** tiene el punto 1. Corregido en `ch121/ios` (`SendQueue`), sale con la próxima versión de la tienda.
- **Android 1.7.32:** igual, en `ch121/android`.
- Los puntos 3 a 6 no aplican: en el teléfono hay una sola sesión abierta, y lo pendiente y los borradores ya son de cada cuenta.

## Pruebas

`packages/client-core/test/{outbox,other-account}.test.ts` y `apps/web/test/{per-account,notices,sent}.test.ts`. De las 18 primeras, 15 fallan con el cliente publicado; las otras tres cuidan que no se rompa lo que ya servía. En el navegador, con la base de ejemplo y el servidor ya arreglado: tres mensajes seguidos y un reenvío a cuatro chats con 1 s de demora por mensaje, y dos pestañas con dos personas. En Safari y Firefox, no.
