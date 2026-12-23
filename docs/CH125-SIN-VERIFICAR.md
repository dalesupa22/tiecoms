# CH125, segunda tanda: lo que no se ha verificado

Todo se probó en un equipo de desarrollo, contra una base desechable y servicios falsos. Antes de darlo por bueno falta:

## Servidor y despliegue
- El despliegue mismo y sus guiones. Las migraciones 137 a 141 se aplicaron sobre una base con las migraciones de producción pero sin sus datos: no se sabe cuánto tardan allá.
- Amazon S3 y Chime, Brevo, Google, Microsoft y Apple de verdad.
- El editor de documentos contra Collabora con este API.
- Los cambios de nginx sobre los archivos que usa producción.

## Apps
- Las apps de iPhone, Android y escritorio ya instaladas, contra este API.
- La web en Safari, Firefox, un celular y con lector de pantalla: las pruebas de pantalla corren en un DOM mínimo.
- El micrófono y las llamadas entre aparatos reales.

## Pendiente conocido en la web
- Si la primera carga de una comunidad, un tablero, una sala anónima o la tienda falla, la pantalla se queda en «Cargando…» hasta recargar.
- Solo con el teclado no se puede reenviar a un grupo donde se escribe en anónimo.
- Pasar a anónimo mientras se graba una nota de voz la descarta sin avisar.
- Un mensaje anónimo propio puede sonar y contar como no leído en otra pestaña o aparato.
