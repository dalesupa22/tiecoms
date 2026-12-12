# CH114 · Distribución del 12 de diciembre de 2026

Todas las horas corresponden a Bogotá. Los instaladores se generaron en el Mac Studio y se verificaron las descargas públicas servidas desde Linux.

## iPhone

**Chaggu 1.7.29 (70) está disponible en TestFlight.** En el iPhone, abrir TestFlight, seleccionar chaggu y pulsar Actualizar o Instalar con la cuenta invitada al grupo interno.

Apple recibió el IPA a las 17:29. A las 17:32 se comprobó el estado `VALID` e `IN_BETA_TESTING` y la presencia de esta compilación en el grupo Chaggu Internal, con cinco testers. El procesamiento terminó sin errores ni advertencias. Se conservaron los grupos existentes y la publicación 1.7.28 de App Store. No se abrió una beta externa ni se solicitó una nueva revisión pública.

Se verificaron las firmas de la aplicación, la extensión de notificaciones y la extensión de compartir. La compilación [35206a76](https://github.com/dalesupa22/tiecoms/commit/35206a767aa6e2e33c1c397136633e647ee8ba36) cambia la numeración respecto a las pruebas de interfaz en simulador. El video de la prueba con 100 líneas está en `evidencia/ios/editor-100-lineas.mp4` dentro de la entrega local de CH114. No se comprobó la instalación física en el iPhone del usuario.

## Android

**Chaggu 1.7.29 (70) está disponible en [pruebas internas de Google Play](https://play.google.com/apps/internaltest/4701693954296475255)** desde las 17:33. La publicación del [cambio 1622ceed](https://github.com/dalesupa22/tiecoms/commit/1622ceeda1999b740495ba327fae661485e4e2ab) se verificó en la consola y en el canal interno. Las dos listas de testers se conservaron. La versión pública de Play sigue en 1.7.28 (69).

Google confirmó el mismo SHA-256 del AAB firmado localmente. Las 644 pruebas JVM y 9 pruebas del emulador pasaron en esta versión. Hubo 10 integraciones omitidas. El APK de lanzamiento arrancó hasta el acceso en Android 16 emulado. No se usaron teléfonos físicos ni entregas reales de APNs o Firebase.

## Escritorio

| Instalador público | Cambio | Comprobación |
| --- | --- | --- |
| [Windows x64 por usuario, EXE](https://www.chaggu.com/descargas/chaggu-0.3.24-windows.exe) | 0.3.23 → 0.3.24 | Instalador NSIS, extracción, dependencias y correspondencia del ejecutable y su cargador de WebView2. |
| [Windows x64 para empresas, MSI](https://www.chaggu.com/descargas/chaggu-0.3.24-windows.msi) | 0.3.23 → 0.3.24 | En Wine se verificó instalación limpia, actualización de 0.3.23, registro, archivos y desinstalación. Se simuló la presencia de WebView2. |
| [macOS universal, DMG](https://www.chaggu.com/descargas/chaggu-0.3.24-mac.dmg) | 0.3.22 → 0.3.24 | Apple Silicon e Intel. Se verificaron firma, notarización de la app y de la imagen, comprobantes adjuntos y aceptación de Gatekeeper. |

El código de [escritorio 150c7613](https://github.com/dalesupa22/tiecoms/commit/150c761354d021f7c8378c7fc5a26bcaad27eb18) contiene el cliente web actualizado. El [manifiesto](https://www.chaggu.com/descargas/latest.json?schema=2) identifica la versión de cada descarga. Se comprobaron los tres instaladores por su SHA-256 en la ruta versionada y en el enlace fijo. Windows y Mac anuncian la compilación 324 y conservan el mínimo en 0. Se guardó en Linux una copia de los ficheros y del manifiesto previos a cada cambio.

Windows mantiene su distribución sin Authenticode. No se verificó el arranque en Windows nativo. En macOS se emitió un Developer ID Application adicional de CERTILABOR SAS en el Mac Studio, con autorización del titular. La identidad anterior se conserva. Se mantuvo abierta la sesión de la aplicación instalada, por lo que queda sin verificar el arranque de la nueva versión de Mac en una sesión independiente.

## Web y servidor

Se volvió a verificar la [web de Chaggu](https://app.chaggu.com), compilación `20261212220549-ih7eaf` del [cambio 19a89faa](https://github.com/dalesupa22/tiecoms/commit/19a89faa6187a401524c61fb17eb27bf1b372069), y la [disponibilidad de la API](https://app.chaggu.com/api/health/ready). Esta entrega no necesitó actualizar el código del servidor. Los anuncios de escritorio se actualizaron después de validar las descargas. Los de iOS y Android permanecieron iguales para que una beta no se ofreciera a los usuarios de las tiendas públicas.


## Comprobantes de publicación

En la carpeta local `entregas/CH114/distribucion` se encuentran los recibos de Apple y Google, las comprobaciones de notarización, los instaladores entregados y los resultados de descarga en `comprobacion-publica.json`. Los SHA-256 de los paquetes distribuidos son los siguientes.

| Paquete | SHA-256 |
| --- | --- |
| `Chaggu-1.7.29-70.aab` | `86654eab260a8ca5b9cd13ab677484f0c6440b0a864d961e2ced146edd89f343` |
| `chaggu-0.3.24-mac.dmg` | `672d3a580c7fad0089378d89d748dbefbf3dff596e883815453e3c6f49cc7514` |
| `chaggu-0.3.24-windows.exe` | `7a379ea8e6136a6830e36e6a30d339d7f3f5f44d7a350c06ad66a1a6f4aa8d62` |
| `chaggu-0.3.24-windows.msi` | `1d6c62686d5d228c711bd8ebe1afa9018707fa69f12c9b64ef9346b66f6f44ab` |
| `Chaggu-1.7.29-70.ipa` | `f884383e9e17dc4f81f036636635bb4d819fecc89d9c0375ae6040a28fda8905` |
