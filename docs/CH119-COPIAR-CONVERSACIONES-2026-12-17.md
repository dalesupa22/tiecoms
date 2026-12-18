# CH119 · Copiar conversaciones con autor, fecha y hora

17 de diciembre de 2026 · Publicado en web · [Pendiente para el próximo despliegue de escritorio](ESCRITORIO.md).

El pedido fue que al pegar la selección «aparezca chaggu conversation la hora» y que se entienda «la fecha hora y demas bro tambien y quien». La selección nativa incluía botones y avatares. Cuando empezaba en el cuerpo del mensaje, perdía al primer autor. Las filas agrupadas tampoco mostraban su propia hora.

## Comportamiento

- Al seleccionar un mensaje completo o varios mensajes de texto dentro del mismo chat, ⌘C, Ctrl+C y «Copiar selección» producen texto plano. La cabecera identifica a Chaggu y al chat. Cada mensaje incluye su fecha, año, hora local, autor y empresa cuando está disponible. Se usa el idioma de la interfaz. Los sidechats conservan el título visible «Sidechat».
- Solo se recorre el texto marcado en las filas visibles. Se respetan ambos extremos de la selección, las menciones, las listas y los bloques de código. Quedan fuera los controles, las reacciones, las vistas previas, los mensajes del sistema, los eliminados y los de una sola vista.
- Un fragmento de un solo mensaje o código seleccionado dentro de un bloque se copia sin cabecera. Los editores y las acciones «Copiar código» y «Copiar mensaje completo» conservan su uso independiente.
- La selección con Shift y clic usa la misma cabecera, en orden cronológico. Conserva el cuerpo completo del mensaje y los nombres de los adjuntos permitidos, sin sus URL.

## Verificación

La aplicación Tauri integra el mismo frontend de `apps/web` en Mac y Windows. No se cambian la API, los permisos ni los clientes móviles.

| Cliente local | Evidencia con datos ficticios |
| --- | --- |
| Web · compilación `20261218025413-q0eob6` | Compilación y tipos correctos. Pasaron 401 pruebas, incluidas seis nuevas de atribución, formato y protección de contenido. |
| Chrome Headless Shell 141 · arnés de desarrollo | Pasaron 35 verificaciones en español y 35 en inglés. Arrastre, selección inversa, clic derecho, cambio de día, mensajes agrupados, editores, copia por selección múltiple y pegado real en el compositor y en un editor enriquecido. |
| Mac Apple Silicon · interfaz `20261218025316-136vxj` | Compilación local de Tauri en modo debug sin instalador. Pasaron las seis pruebas de Rust. |
| WKWebView de macOS · puente Tauri simulado | Seis copias y pegados desde la vista del chat a un NSTextView mediante el portapapeles del sistema. Se probó la selección en ambos sentidos, un mensaje agrupado, un fragmento, código y el editor. |

## Despliegue web

El 17 de diciembre de 2026 a las 22:03 de Bogotá se publicó [`5da2ada2`](https://github.com/dalesupa22/tiecoms/commit/5da2ada213578d6ad87a597bfcd0af8b1b903d0f) en [app.chaggu.com](https://app.chaggu.com/). La compilación `20261218030208-51jfd2` reemplazó a `20261216170106-qenlgk` y conserva los recursos de las pestañas abiertas.

Durante la recreación de Nginx se observó un 502 transitorio. Después se verificaron la salud de la API, el arranque de la pantalla de acceso en Chrome y los contenidos de 24 rutas públicas. API, WhatsApp y el proceso de tareas continuaron en ejecución.

Con los archivos descargados de producción, Chrome pasó 35 comprobaciones por idioma en español e inglés. Se usaron mensajes ficticios con sesión, API y conexión en tiempo real simuladas. El pegado real en el compositor y en un editor de texto enriquecido produjo el mismo texto.

La versión pública de escritorio se mantuvo en 0.3.27 para Mac y Windows. No se cambiaron instaladores ni anuncios de actualización. Queda pendiente empaquetar y probar CH119 en los dos clientes nativos.
