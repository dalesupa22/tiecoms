# Comunicados (CH102)

Escenas y avisos generales (Navidad, lanzamientos, mantenimientos, fechas especiales) que el equipo de chaggu
**prende, cambia y apaga desde el panel**, sin publicar otra versión de las apps.

## Dos tipos

| kind    | Qué es | Quién lo dibuja |
|---------|--------|-----------------|
| `scene` | Escena con nombre (`christmas`, y las que vengan) con parámetros: textos es/en, colores, cuántas estrellas, nieve, personajes, duración… | Cada app, nativo (rápido, sin red extra) |
| `html`  | HTML/CSS/JS libre: cualquier animación o mensaje | Un iframe (web/escritorio) o WebView (iOS/Android) aislado |

Una escena nueva (p. ej. `newyear`) sí requiere versión de las apps **una vez**; después se controla toda desde el
panel. Para algo que no exista como escena, se usa `html` y no requiere versión nunca.

## API

- `GET /api/v1/announcements/active?platform=web|desktop|ios|android&signedIn=0|1` (público, sin token).
  Responde `{ announcements: AnnouncementDTO[] }` ordenados por prioridad. Con `signedIn=0` solo los que tienen
  `signedOut: true` (pantalla de entrada).
- `GET /api/v1/announcements/:id/frame` (público): la página de un comunicado `html`, con
  `Content-Security-Policy: … sandbox allow-scripts; frame-ancestors 'self' tauri…`. Origen opaco: no ve cookies,
  almacenamiento ni la sesión. nginx tiene una ubicación propia para esta ruta (sin `X-Frame-Options`).
- Panel (solo equipo de chaggu, `PLATFORM_ADMIN_EMAILS` en el entorno del API; el bootstrap trae
  `me.platformAdmin: true`): `GET/POST /api/v1/admin/announcements`, `PUT/DELETE /api/v1/admin/announcements/:id`.

`AnnouncementDTO` (packages/contracts): `id, revision, kind, scene, params, frameUrl, frequency, startsAt, endsAt,
priority, signedOut`. `params` llega **completo** (el servidor ya aplicó los valores por defecto).

### Parámetros de `christmas`

```json
{
  "title": { "es": "Feliz Navidad", "en": "Merry Christmas" },
  "subtitle": { "es": "de parte de todo el equipo de chaggu ✨", "en": "from all of us at chaggu ✨" },
  "durationMs": 6200,
  "sky": ["#1d3b6b", "#0f2347", "#08142b"],
  "stars": 46, "snow": 60, "moon": true, "sleigh": true,
  "penguins": 3,
  "logoHat": true
}
```

`penguins` 0–3 en este orden: gorro, bufanda, pequeño. `logoHat`: gorrito en el logo (web/escritorio) mientras la
campaña esté vigente. Un texto vacío en `en` usa el de `es`.

## Lo que hace cada app

1. Al abrir (después del splash) pide `active` con su plataforma y `signedIn` (timeout 4 s). Si falla la red, usa la
   última respuesta guardada, filtrando por `startsAt/endsAt` con la hora del dispositivo. Sin nada → no muestra nada.
2. Toma el primero que sepa mostrar (`scene` conocida o `html`); una escena desconocida se salta (app vieja).
3. Frecuencia, guardada por `id` + `revision` (clave `chaggu.ann.<id>.<revision>`):
   - `once`: una sola vez; `daily`: una vez por día local; `every_open`: cada vez que se abre.
   - Se marca como visto al empezar a mostrarlo. El panel puede subir la revisión («volver a mostrarlo»).
4. Apagado por la persona: `chaggu.ann.off` (y, por compatibilidad, el `chaggu.xmas.off` / `xmas_off` anterior).
5. `?comunicado=<id>` en la web (o el flag de lanzamiento equivalente en las apps) fuerza mostrar ese comunicado aunque
   ya se haya visto: así el panel hace la vista previa.
6. «Reducir movimiento»: la escena queda quieta, solo el mensaje unos 2,2 s.

### Comunicados `html`

- Se cargan en pantalla completa desde `API + frameUrl + '#lang=es&platform=ios&theme=dark&reducedMotion=0'`.
- Siempre hay un botón nativo «Saltar» encima. También se cierran tocando el fondo nativo si la página no ocupa todo,
  y a los 30 s como máximo.
- La página se cierra sola con `parent.postMessage({ type: 'chaggu:close' }, '*')`. En iOS/Android, donde la página
  es el nivel superior, la app inyecta un script que escucha ese mensaje en `window` y lo pasa a nativo (único puente).
- WebView sin almacenamiento persistente, sin cookies del API, sin navegación fuera de la URL inicial (los enlaces
  `https` se abren en el navegador del sistema), sin acceso a archivos.

## Plantilla HTML mínima

```html
<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
<style>html,body{margin:0;height:100%;background:#0f2347;color:#fff;font-family:system-ui;display:grid;place-items:center}</style>
<h1 id="t">¡Hola!</h1>
<script>
  const p = new URLSearchParams(location.hash.slice(1));
  if (p.get('lang') === 'en') document.getElementById('t').textContent = 'Hello!';
  setTimeout(() => parent.postMessage({ type: 'chaggu:close' }, '*'), 4000);
</script>
```
