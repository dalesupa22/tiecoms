# Contactos en mensajes de Chaggu · 14 de diciembre de 2026

La función se aplica cuando Chaggu muestra cada mensaje. No hubo que modificar los mensajes históricos ni migrar la base de datos. Las horas corresponden a Bogotá.

## Cómo usarla

- **Correo.** Toca la dirección resaltada para abrir un borrador en tu aplicación de correo o copiarla con el alias completo. El mensaje de Chaggu no se incluye en el correo.
- **Teléfono.** Toca el número para llamar con la aplicación del equipo, escribir por WhatsApp o copiar el número. En equipos móviles compatibles también se puede preparar un SMS. Los celulares y fijos colombianos reconocidos sin indicativo reciben +57 al marcarlos o copiarlos. El chat mantiene el formato en que se escribieron.
- **Guardar el contacto.** En web y escritorio, se puede escribir un nombre y descargar una tarjeta de contacto (.vcf). La tarjeta solo lleva el dato seleccionado y el nombre elegido. El menú del teléfono también permite copiar un enlace directo de WhatsApp.
- **Privacidad.** Chaggu no consulta la agenda ni comprueba a quién pertenece un número. Se descartan fechas, importes y números identificados como documentos o pedidos en los casos probados. Un número suelto con el formato de un teléfono puede ser ambiguo. Llamar o redactar requiere elegir una acción y disponer de la aplicación correspondiente.

## Web

A las 15:04 se publicó el [cambio 47f52ec0](https://github.com/dalesupa22/tiecoms/commit/47f52ec007b9fad1d53d3319a981673c0d18f2de) como [compilación web](https://app.chaggu.com/version.json) `20261214200354-cabm6m`. Pasaron la comprobación de tipos y 385 pruebas, incluidas 57 de contactos. El despliegue actualizó la web y recreó solo Nginx. Se conservó el montaje anterior y se comprobaron los archivos públicos y la [salud de la API](https://app.chaggu.com/api/health/ready).

Se probaron los recursos de producción en Chrome con API ficticia y lanzamientos externos interceptados. Se validó el texto recibido y enviado, el toque en web móvil, el teclado, el pegado de números y correos con alias, el enlace de WhatsApp y el contenido del archivo .vcf. Se usaron datos de prueba y no se realizaron llamadas, envíos ni altas de contactos reales.

Además, se volvió a probar el recorrido de los enlaces de mensajes de la entrega anterior. Se conservaron el tema seleccionado, el cambio entre conversaciones, el resaltado, el retorno tras iniciar sesión y las restricciones de una cuenta sin acceso.

## Escritorio

Los tres instaladores corresponden al [cambio 8b8080ec](https://github.com/dalesupa22/tiecoms/commit/8b8080ec9b80d1925a54d4c8d9b60a89c9fd3cc4) y contienen la compilación de interfaz `20261214200350-iq6qr1`. Se comprobó el JavaScript integrado en los ejecutables. Se probó la interfaz en Chrome con el puente de escritorio simulado, incluidos el pegado y la tarjeta de contacto. Pasaron cuatro pruebas de Rust y dos comprobaciones del lanzador simulado.

| Descarga | Verificación de distribución |
| --- | --- |
| [Windows 0.3.26 EXE](https://www.chaggu.com/descargas/chaggu-0.3.26-windows.exe) | Instalador NSIS, extracción, protocolo, binario x64 y cargador de WebView2. |
| [Windows 0.3.26 MSI](https://www.chaggu.com/descargas/chaggu-0.3.26-windows.msi) | Instalación, actualización desde 0.3.25, desinstalación y registro en Wine con WebView2 simulado. |
| [Mac 0.3.26 DMG](https://www.chaggu.com/descargas/chaggu-0.3.26-mac.dmg) | Apple Silicon e Intel, firma Developer ID Application de CERTILABOR SAS, notarización de Apple y Gatekeeper para la aplicación y el DMG. |

Los SHA-256 de instaladores locales, descargas con versión y enlaces fijos coinciden. Se verificaron el [manifiesto público](https://www.chaggu.com/descargas/latest.json?schema=2), los enlaces de la página y los avisos de actualización a 326, con la mínima en 0. El canal de Windows conserva los instaladores sin Authenticode. Quedan sin probar las acciones en Windows nativo y en una sesión independiente de macOS. La app instalada del usuario se mantuvo abierta y sin cambios.

## iPhone

A las 15:29 Apple confirmó que [Chaggu 1.7.31 (72)](https://appstoreconnect.apple.com/apps/6816439007/testflight/ios/4b744765-0147-45d4-bd7d-a9ab2ac4fc50) estaba disponible en el grupo de TestFlight Chaggu Internal. La compilación [02f56eb2](https://github.com/dalesupa22/tiecoms/commit/02f56eb2d4a23446cea068b70479a96599397994) quedó en estado `VALID` e `IN_BETA_TESTING`, sin errores ni advertencias. Se conservaron los seis integrantes del grupo y la versión pública 1.7.28 de App Store.

En iPhone se puede llamar, abrir WhatsApp, preparar un SMS o un correo, copiar el dato y compartir una tarjeta de contacto que solo contiene el valor seleccionado. Pasaron 138 pruebas unitarias y tres de interfaz en el simulador de iPhone 17, con pegado de un correo con alias y un teléfono colombiano, además de las pruebas de navegación a mensajes.

## Android

A las 15:30 Google Play confirmó que Chaggu 1.7.31 (72) está disponible en [pruebas internas](https://play.google.com/apps/internaltest/4701693954296475255). El archivo firmado del [cambio 3d4138a4](https://github.com/dalesupa22/tiecoms/commit/3d4138a43cf2dae70af64a403cfd3fae1bb2e17f) conserva los permisos de la versión anterior. Android presenta el marcador, WhatsApp, la aplicación de mensajes o la de correo según la acción elegida. «Agregar a contactos» abre el formulario del sistema con el dato seleccionado.

Se comprobaron 656 pruebas unitarias y tres de interfaz en Android 16 emulado. Se omitieron diez integraciones externas. El APK firmado arrancó hasta el acceso. La versión pública de Google Play se mantuvo en 1.7.28 (69). Las pruebas internas conservaron sus dos listas de acceso.

## Verificación

Se mantuvieron intactos los avisos de actualización de las tiendas públicas y las revisiones existentes. Las acciones externas dependen de las aplicaciones instaladas. No se hicieron llamadas o envíos reales ni se verificaron dispositivos móviles físicos. Las capturas, registros y paquetes quedaron fuera del repositorio en `entregas/contactos-2026-12-14`.

| Archivo | SHA-256 |
| --- | --- |
| `chaggu-0.3.26-windows.exe` | `cfbe98f027bd1299953605117f3b1c5924dbd84ee30be62c28e78ca8c659c6c0` |
| `chaggu-0.3.26-windows.msi` | `2101c4905507b36f7fbedfd2748935dee4c31f447d3cac4eb021b91d25b08b07` |
| `chaggu-0.3.26-mac.dmg` | `46b25ce7c76e344925c5a6f2f9a91884d12c9f2c6220999067edfe2ef59a57b5` |
| `Chaggu-1.7.31-72.ipa` | `2afde746db9e1cbba1b4a5416e5cde03354f80f92444172f6296079e7857799f` |
| `Chaggu-1.7.31-72.aab` | `3cbaf52c203ece6ce2462f7d53814ff3280f50b54a2fc4886ea72d6e29f7dcd8` |
