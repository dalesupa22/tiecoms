# Editar Word, Excel y PowerPoint (CH132)

En el chat, cada `doc docx xls xlsx ppt pptx odt ods odp` de hasta 25 MB tiene el botón **Editar** en web, escritorio, iPhone y Android.

## Cómo funciona
- Motor: **Collabora Online** (LibreOffice en el servidor). El navegador o el WebView solo pinta; el archivo no se descarga al aparato.
- Cada archivo tiene **una copia de trabajo compartida** (`office_docs`). Quien pueda escribir en el chat la edita, varios a la vez.
- **El original no cambia.** «Enviar al chat» publica la copia como un archivo nuevo, respondiendo al mensaje de origen. Editar esa versión sigue en la misma copia.
- Guarda solo. Quien solo puede leer el chat abre en modo lectura.
- Una sola pantalla (`/api/v1/office-editor`, `apps/api/src/office-page.ts`) para las cuatro apps.

## Seguridad
- El editor lee y guarda por `/wopi/*` en la red interna, con un token HMAC atado a persona, sesión, documento y archivo (10 h). nginx no publica `/wopi`.
- Cada llamada vuelve a comprobar la sesión y el acceso al adjunto: salir del chat o cerrar sesión corta la edición.
- El token va en el fragmento de la URL de la página y en el cuerpo de las peticiones; `office.chaggu.com` no registra accesos.
- El editor corre en otro origen (`office.chaggu.com`), sin acceso a la sesión de la app, y en una red donde solo ve al API.

## Variables del API
`OFFICE_EDITOR_URL` (público), `OFFICE_EDITOR_INTERNAL_URL` (API → editor), `OFFICE_WOPI_URL` (editor → API). Sin la primera y la tercera, el botón no aparece.

## Desplegar
1. `office.chaggu.com` como «published application» del túnel de Cloudflare de producción, hacia `http://127.0.0.1:8089` (crea el DNS; no hace falta certificado en el servidor).
2. `infra/nginx/chaggu-office.conf` en el nginx que corre (ojo: la configuración en vivo difiere de la del repo) y la regla `location = /api/v1/office-editor` de `api-locations.conf`.
3. Fijar la imagen por su digest (probada: 26.04.7.1); copiar los bloques de `infra/office-edit/compose.yml` dentro del compose de producción. Ocupa ~3 GB de disco en el servidor.
4. Migración `143_office_edit.sql`, API y web.
5. Publicar iOS y Android (las versiones viejas no muestran el botón).

## Límites conocidos
- La edición gratuita de Collabora (CODE) muestra un aviso de bienvenida una vez por aparato y se identifica como «Development Edition»; su fabricante no la recomienda para producción. Con suscripción se quita.
- Al guardar, LibreOffice reescribe el archivo: un documento con formato muy particular de Word puede variar en detalles. El original queda intacto.
- Sin Word con contraseña ni macros editables.
- Las copias de trabajo no entran todavía en la medición de almacenamiento.

## Probar en local
`entregas/CH132/seed.mjs` y las entradas `ch132-*` de `.claude/launch.json`. Pruebas: `apps/api/test/office-edit.test.ts`.
