# Enlaces de Chaggu · 14 de diciembre de 2026

Todas las horas corresponden a Bogotá. La versión web y los instaladores de escritorio están disponibles. El cliente de escritorio requiere instalar la actualización en cada equipo.

## Resultado de ENL-01, ENL-02 y ENL-03

«Copiar enlace» genera `https://app.chaggu.com/c/<conversación>?m=<secuencia>`. Al abrir el enlace desde fuera de Chaggu en Mac o Windows, la web intenta abrir la aplicación y permite reintentarlo con «Abrir en la app». Si el navegador lo bloquea o el usuario cancela, la web conserva el destino. En iOS y Android, intervienen las asociaciones del sistema. Al pulsar dentro del chat, la navegación se realiza en la misma app.

Después del inicio de sesión, el enlace conserva la conversación y el mensaje. El tema se resuelve al abrir el mensaje para respetar cambios de tema posteriores al copiado. Selecciona incluso desde «Todo» el tema activo y destaca el mensaje. Con un tema archivado o un mensaje sin tema, se abre «Todo». Se mantienen los permisos de la conversación.

## Web

A las 11:57 quedó activa [la web](https://app.chaggu.com) con la compilación `20261214165613-y65rju` del [cambio 2fe9175c](https://github.com/dalesupa22/tiecoms/commit/2fe9175c57e71c520ebf9fae702b9118ea8e6c2e). Se comprobaron los archivos de la web y las asociaciones públicas en los dominios de Chaggu, el inicio de sesión sin credenciales en un navegador aislado y el [estado de la API](https://app.chaggu.com/api/health/ready). La navegación con sesión iniciada se probó con datos sintéticos. Se recreó Nginx y se conservaron la API, el procesador de trabajos y WhatsApp. Los dominios antiguos tiecoms.com y www.tiecoms.com agotaron el tiempo de espera en la consulta a la asociación de Apple.

## Escritorio

Los tres instaladores corresponden al [cambio 91cd4633](https://github.com/dalesupa22/tiecoms/commit/91cd463399dce4b6519a8efdda7b9e8b705b21f5) y contienen la web de escritorio `20261214165503-wgmg7g`. Se comprobó el pegado de la URL y el cambio al tema a partir de este paquete con un puente Tauri simulado en Chrome.

| Disponibilidad | Instalador | Verificación |
| --- | --- | --- |
| 12:01 | [Windows 0.3.25 EXE](https://www.chaggu.com/descargas/chaggu-0.3.25-windows.exe) | Integridad, versión, protocolo, ejecutable x64 y cargador de WebView2. |
| 12:01 | [Windows 0.3.25 MSI](https://www.chaggu.com/descargas/chaggu-0.3.25-windows.msi) | Instalación, actualización, desinstalación y registro en Wine con WebView2 simulado. |
| 12:02 | [macOS 0.3.25 DMG](https://www.chaggu.com/descargas/chaggu-0.3.25-mac.dmg) | Intel y Apple Silicon. Firma de distribución, notarización de app y DMG y aceptación por Gatekeeper. |

Las descargas por enlace fijo y por URL de versión coincidieron con los SHA-256 locales. Se verificó el [manifiesto de descargas](https://www.chaggu.com/descargas/latest.json?schema=2) y la selección de los enlaces de la página pública. Se actualizó el aviso de escritorio a la compilación 325 sin cambiar la mínima, que sigue en 0. Los instaladores Windows mantienen el canal sin Authenticode. El arranque y la apertura desde el sistema en Windows nativo o en una sesión nueva de macOS quedaron sin verificar. Se conservó intacta la sesión de escritorio existente.

## iPhone

A las 12:20 se confirmó que TestFlight ofrece Chaggu 1.7.30 (71) al grupo Chaggu Internal. Apple registró `COMPLETE`, `VALID` e `IN_BETA_TESTING` para el [cambio a120dabe](https://github.com/dalesupa22/tiecoms/commit/a120dabe7adbfffb972841bb6b67d4b6b33eb4cc), sin errores ni advertencias. Se conservaron los seis testers y la versión pública 1.7.28 de App Store. Se verificaron las firmas de la aplicación y sus dos extensiones. Pasaron 81 pruebas unitarias y dos de interfaz en el simulador de iPhone, incluidas las comprobaciones de copiar, pegar y abrir el tema.

## Android

A las 12:22, Google Play confirmó la publicación de Chaggu 1.7.30 (71) en [pruebas internas](https://play.google.com/apps/internaltest/4701693954296475255). El SHA-256 del AAB que recibió Google coincide con el del [cambio 0e7ec035](https://github.com/dalesupa22/tiecoms/commit/0e7ec0350be0bcda6ecc1b0fc152dd982716f2fc) compilado y firmado en el Mac Studio. Se mantuvieron las dos listas de pruebas y la versión pública 1.7.28 (69). Pasaron 649 pruebas unitarias y la prueba de interfaz en Android 16 emulado. Se omitieron 10 integraciones externas. El APK de lanzamiento se inició hasta el acceso.

## Alcance de la entrega móvil

Los avisos públicos de iOS y Android permanecieron sin cambios. La disponibilidad se comprobó en TestFlight y Google Play. Queda por validar la apertura del enlace desde aplicaciones externas en teléfonos físicos.

## Comprobación de descargas

Los archivos de entrega y los recibos se conservan en la carpeta local `entregas/enlaces-2026-12-14`, fuera del repositorio.

| Archivo | SHA-256 |
| --- | --- |
| `chaggu-0.3.25-windows.exe` | `8bd55f8ef324e3b254749bea753e5695f17ea8a766ac0067912e6a3a820a9634` |
| `chaggu-0.3.25-windows.msi` | `4317d96fd328191b35032aa05fce0be8a7fe965c2ec1f282e5e0d4824085195f` |
| `chaggu-0.3.25-mac.dmg` | `7fa5d4c59900fd7e5761acf4fab9439ea382fd03d5bb665842fc2b0cde040b45` |
| `Chaggu-1.7.30-71.ipa` | `a237b20a63d9a79016e540ff0bd8235b4d617869e82369cf83fb4bccbd472451` |
| `Chaggu-1.7.30-71.aab` | `ab0e68d556f2b56cd6a1bf52ced9bc2bc63ab4a0a792c3fdb63136d1c52e4bb3` |
