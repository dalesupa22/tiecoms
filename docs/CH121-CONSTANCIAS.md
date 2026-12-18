# CH121-4 · Mensajes con constancia

18 de diciembre de 2026. Piloto web privado en la rama `ch121/constancias`. La [entrega pública de documentos](CH121-DOCUMENTOS.md) es independiente. El piloto no ha cambiado el esquema, la configuración ni los clientes públicos.

## Pedido y uso

> quiero una funcionalidad nueva para recibir un mensaje legal que tenga todo lo legal validacion de identidad tiemstamp y aceptacion

> eso seria una opcion cuando uno mantiene el mensaje oprimido no se no aplica para todos bro es como una notificacion oficial que aveces uno recibe

- En un chat directo entre dos cuentas personales habilitadas, mantener pulsado o hacer clic derecho en un texto propio ya enviado. Seleccionar **Solicitar constancia**, revisar destinatario y texto y pulsar **Enviar solicitud**. No se incluyen adjuntos, reenvíos, mensajes de una sola vista, grupos, bots ni conversaciones derivadas.
- Cada mensaje admite una solicitud. Se guarda su versión exacta en el momento de solicitar la constancia. Las ediciones y borrados posteriores del original no cambian esa versión. La fecha original y la de solicitud se muestran por separado. Una solicitud sobre un mensaje editado no prueba que esa redacción existiera en la primera fecha.
- El chat muestra una tarjeta. **Abrir mensaje** registra la primera apertura de la solicitud por la cuenta destinataria. Estar en el chat, recibir un aviso o abrir la tarjeta no supone lectura íntegra, aceptación ni rechazo. La apertura se registra en el servidor al procesar la petición, incluso si se pierde la respuesta de red.
- Solo el destinatario puede **Aceptar** o **Rechazar**. Se requiere elegir una opción, confirmar explícitamente la declaración y verificar la llave de acceso. Se puede salir sin responder. Ninguna casilla está seleccionada de antemano. La ubicación es opcional y, si se comparte, los dos participantes ven coordenadas y precisión declaradas por el dispositivo. No acredita presencia física.
- Descargar el **JSON firmado** de la decisión y conservarlo. La opción de impresión permite guardar un PDF legible que excluye el resto del chat. El PDF es una representación. Para verificar las firmas se necesita el JSON.

## Qué acredita el piloto

El evento inicial registra las dos cuentas, nombres de perfil, IDs de conversación y mensajes, texto y SHA-256. PostgreSQL proporciona la hora UTC de cada evento. La decisión incorpora la zona horaria declarada, el consentimiento, la ubicación si fue autorizada y una prueba [WebAuthn](https://www.w3.org/TR/webauthn-3/). Esta prueba vincula el contenido, la apertura, la cuenta y la decisión a una llave registrada. El servidor exige origen correcto, presencia y verificación del usuario, un desafío de cinco minutos y una sesión activa. Para registrar la llave exige inicio de sesión en los diez minutos previos o confirmar la contraseña. Chaggu recibe la clave pública y una prueba, sin recibir la huella dactilar o el rostro.

El servidor firma cada evento con Ed25519 e incluye la huella del evento anterior. Se validan firmas, partes, orden y huellas al leer. Un bloqueo de conversación serializa operaciones concurrentes. Los disparadores de la base impiden cambios y borrados ordinarios. No impiden que un administrador destruya datos. Una exportación parcial solo acredita los eventos que incluye. Tras la baja de una de las cuentas, la otra parte puede recuperar una decisión cerrada mientras conserve acceso al chat, a la tarjeta y al piloto. No se admiten nuevas decisiones sin las dos cuentas activas.

## Verificación independiente

Usar Node 22 con las dependencias del repositorio instaladas. Obtener la clave pública del entorno de forma independiente y comprobar su huella por un canal de confianza. Aceptar como confiable cualquier clave que acompañe al JSON permitiría sustituir los dos archivos a la vez. Ejemplo para la demostración local con cuentas ficticias.

```sh
node scripts/verify-receipt.mjs ejemplo.json ejemplo.pem --origin http://localhost:18421 --require-accepted
```

La verificación no consulta Chaggu. Rechaza pruebas alteradas, una clave equivocada y, con la opción indicada, cualquier estado distinto de aceptación. Para comprobar una apertura o rechazo, omitir la opción y revisar el estado. El verificador confía en la asignación de cuentas a credenciales que atestigua el servidor. No prueba que la hora sea independiente ni que la persona sea titular de una identidad civil determinada.

## Preparación técnica

- Migraciones 134 y 135. API y web con las dependencias fijadas en el archivo de bloqueo. Si se usan avisos en dispositivos, actualizar también el worker. Los avisos remiten a la web y omiten texto, decisión y ubicación. Los móviles nativos y el escritorio publicados no incluyen esta interfaz.
- Se necesitan `PUBLIC_ORIGIN` HTTPS exacto o localhost en desarrollo, `RECEIPT_SIGNING_KEY_PATH` con una clave privada Ed25519 dedicada por entorno y `RECEIPT_USER_IDS` con UUID separados por comas. Sin clave o sin lista queda deshabilitado. Reservar `*` para pruebas aisladas. El servidor valida a ambos participantes. La geolocalización en la web requiere permitir el origen propio en la política del navegador. El perfil de demostración local la bloquea para evitar recopilar datos reales.
- Las rutas bajo `/api/v1/receipts` requieren sesión. POST en la raíz crea la solicitud. POST en `/:id/open` registra apertura. El par `/keys/options` y `/keys/register` sirve para alta. El par `/:id/options` y `/:id/decide` vincula desafío y respuesta. GET en `/:id`, `/:id/evidence` y `/key.pem` devuelve el estado, la evidencia y la clave pública respectivamente.
- Antes de admitir datos reales, definir custodia y recuperación de claves, conservación y acceso tras la baja, derechos de supresión, recuperación de llaves perdidas y archivo de evidencias. Esta versión usa una sola clave de servidor por entorno. Cambiarla sin un mecanismo de rotación impediría leer constancias antiguas desde la API. Conservar y publicar por separado las claves públicas históricas.

## Uso en varios países

La primera versión acredita actividad de cuentas. No ofrece validación de identidad civil, sello de tiempo independiente ni entrega certificada. Antes de presentar una notificación como oficial, identificar país, tipo de acto, formalidades, forma de acreditar el destinatario y plazo de conservación con asesoría local. Para usos de mayor riesgo se recomienda integrar verificación de identidad civil y, cuando proceda, representación, un proveedor de sellado de tiempo y un servicio de entrega reconocido en la jurisdicción. El acuse de recibo y la aceptación del contenido tienen finalidades distintas.

En Colombia importan, entre otros aspectos, la identificación, aprobación, integridad, fiabilidad y conservación del mensaje según la [Ley 527 de 1999, artículos 7 a 12 y 20 a 22](https://www1.funcionpublica.gov.co/eva/gestornormativo/norma.php?i=4276). En la Unión Europea, los servicios cualificados de sellado de tiempo y entrega electrónica certificada tienen requisitos y efectos específicos según [eIDAS, artículos 41 a 44](https://eur-lex.europa.eu/eli/reg/2014/910/2024-10-18). No existe una garantía común de eficacia probatoria para todos los actos y países.

## Verificación del piloto

Pruebas locales de web, API, verificador y PostgreSQL 16. Chrome 141 con dos sesiones ficticias, llave virtual CTAP2 y ubicación simulada. Se verificaron tarjeta recibida por socket, solicitud sobre texto propio, primera apertura, decisión explícita, impresión aislada, descarga y verificación externa. También se probaron la pulsación larga en pantalla táctil simulada, rechazo sin posición, tercero sin acceso, cambio de texto, intentos simultáneos, reutilización de pruebas, revocación y baja de la otra parte. Se usó transporte simulado para avisos. No se probó la entrega de push a teléfonos reales.

Pruebas reproducibles con `npm -w @tiecoms/web test`, `node --test scripts/verify-receipt.test.mjs` y `npm -w @tiecoms/api test -- test/receipts.test.ts test/receipt-passkeys.test.ts test/push-delivery.test.ts`. Para la integración HTTP usar una API de prueba en loopback, `API_URL`, `PUBLIC_ORIGIN` coincidente y `RECEIPT_TESTS=1`. Las pruebas de credenciales con base real requieren una base local migrada y dedicada llamada `tiecoms_test_passkeys`. No usar datos, claves ni servicios de producción.
