# «Actualización disponible»

Pedido de Danny (29-sep-2026). Como se publican versiones seguido y mucha gente sigue en TestFlight o en builds viejas de Android, cada app avisa cuando hay una versión nueva con una franja fija que no se puede cerrar hasta actualizar.

## Apps (iOS y Android)

- `GET /api/v1/app-version?platform=ios|android&lang=es` es público y no se guarda en caché. Responde `{ latestVersion, latestBuild, minBuild, url, notes }` desde la tabla `app_releases` (migración 033).
- La app lo consulta al abrirse, aunque no haya sesión, y cada vez que vuelve al frente.
  - Si su build (CFBundleVersion en iOS, versionCode en Android) es menor que `latestBuild`, muestra arriba la franja «Actualización disponible · chaggu X». No se puede cerrar.
  - Si es menor que `minBuild`, muestra una pantalla completa que pide actualizar para seguir.
- Botón «Actualizar»:
  - iOS abre TestFlight si la app vino de TestFlight (recibo sandbox); si no, abre la App Store.
  - Android abre Google Play (`market://`).

### Al publicar una build nueva

Hazlo solo cuando la build ya esté disponible para los usuarios en TestFlight o en Play.

```
ssh xertiflow-fidel-pruebas 'docker exec chaggu-new-api-1 node /app/ops.js app-version ios 1.7.32 73'
ssh xertiflow-fidel-pruebas 'docker exec chaggu-new-api-1 node /app/ops.js app-version android 1.7.32 73'
```

Después del build van, opcionales y en este orden: `minBuild`, notas en español y notas en inglés (`""` para dejar uno vacío). Sin este paso el
aviso no sale: entre la 1.6.6 y la 1.7.32 nadie lo corrió, y por eso ningún teléfono avisó. Para obligar a actualizar las builds viejas, se pasa `minBuild` como cuarto argumento, que debe ser menor o igual que el build.

## Web

Cada build de la web publica `/version.json` con su id (`__BUILD_ID__`). Una pestaña abierta lo revisa cada 5 minutos y al volver a ella. Si el id cambió, muestra arriba la franja «Hay una versión nueva» con «Recargar». En desarrollo no hace nada.

## Escritorio (Mac y Windows)

La web va empaquetada dentro de la app, así que `/version.json` no sirve: la app compara su versión (`getVersion()` de Tauri, `tauri.conf.json`) con `GET /api/v1/app-version?platform=mac|windows`. En escritorio `latest_build` es la versión como número (0.3.0 → 300). Si hay una más nueva, muestra una franja fija: «chaggu X está lista» con «Actualizar» (siguiente sección) o, si no se puede poner sola, «Actualización disponible» con «Descargar», que abre `url` en el navegador. Sale con la sesión iniciada. Revisa al abrir, al volver a la ventana y cada 5 minutos (migración 046, pedido de Danny 30-sep-2026: «siempre visible en las 5 versiones»).

```
ssh xertiflow-fidel-pruebas 'docker exec chaggu-new-api-1 node /app/ops.js app-version mac 0.3.32 https://www.chaggu.com/descargas/chaggu-mac.dmg'
ssh xertiflow-fidel-pruebas 'docker exec chaggu-new-api-1 node /app/ops.js app-version windows 0.3.32 https://www.chaggu.com/descargas/chaggu-windows.exe'
```

Las apps de escritorio anteriores a este cambio (0.2.0) no traen el aviso: hay que instalar a mano la primera versión que lo tenga.

## Actualizar sin descargar ni reemplazar (CH125, desde la 0.3.33)

Pedido del usuario: que actualizar sea un botón dentro de la app, no descargar y reemplazar.

| Dónde | Cómo se actualiza |
| --- | --- |
| Web | «Recargar» |
| Mac y Windows | La versión nueva se baja sola, sin avisar. Cuando ya está, sale la franja y «Actualizar» la instala y vuelve a abrir en un par de segundos |
| Android | Hoy abre Google Play. Se puede hacer dentro de la app (`app-update` de Play); falta en `ch121/android` |
| iPhone | Abre la App Store o TestFlight. Apple no deja que una app se instale otra versión (regla 2.5.2); con las actualizaciones automáticas del iPhone prendidas, se pone sola |

Cómo funciona en escritorio:

- `apps/web/src/update-desktop.tsx` (la franja) y `updater.ts` (el orden de los pasos) piden cada cosa a `apps/desktop/src-tauri/src/actualizar.rs`: buscar, bajar e instalar. La web no puede llamar al plugin del actualizador directamente.
- La app lee `https://www.chaggu.com/descargas/actualizar.json`, que no es el `latest.json` de la página de descargas. Ahí va, por sistema, el paquete y su firma. Al pedirlo dice qué versión es y con qué se instaló (`?de=0.3.33&tipo=nsis`), para poder responderle distinto a una versión que salga mala.
- Solo instala lo que firmó nuestra llave y que además diga ser de esa versión. Un paquete alterado, uno de otra versión, uno que no esté en `www.chaggu.com`, uno de más de 300 MB o una bajada cortada se descartan y la app queda como estaba.
- **El `.msi` no se actualiza solo.** Lo ponen las áreas de sistemas y Windows pide clave de administrador: si la persona no la tiene, chaggu se cerraría y no volvería a abrir. Ahí la franja ofrece «Descargar».
- **Nada se cierra sin un toque.** Bajar no interrumpe ni avisa; la app solo se cierra cuando la persona toca «Actualizar», y al abrir vuelve a la pantalla en la que estaba.
- **En una llamada no se puede:** ni en curso, ni sonando, ni mientras conecta. La franja lo dice y sigue ahí.
- **Con algo sin guardar o sin enviar, pregunta.** Cuenta cualquier campo con texto que siga en pantalla (`typing.ts`: también los formularios que se agreguen después), un archivo o una nota de voz, lo escrito en anónimo, una firma a medias y lo que está subiendo. No cuentan los buscadores ni lo que se guarda solo: la caja de un chat con nombre propio y la respuesta de un correo compartido. Un campo que se guarda solo lleva `data-kept`; algo que vive en la memoria de un módulo se anota en `holding` (`leaving.ts`).
- **Si no puede, la franja ofrece «Descargar»:** no hay paquete para ese computador, la app está en una carpeta de solo lectura o no se dio la clave del Mac. Una bajada que se corta se intenta otra vez a los 10, 30 y 60 minutos; si lo que falla es instalar, esa versión queda en «Descargar» hasta que se vuelva a abrir la app.
- **Solo pone la versión publicada.** Justo antes de instalar vuelve a preguntar en `/app-version`: si la retiraron, no la instala; si salió otra, baja esa.
- **La primera vez es a mano.** Quien tenga la 0.3.32 o una anterior descarga la 0.3.33 una última vez.

### La llave

El actualizador tiene su propio par de llaves, distinto del certificado de Apple. La pública va en `plugins.updater.pubkey` de `tauri.conf.json`; **mientras esté vacía, la app solo ofrece «Descargar»**. Se crea una sola vez, con permiso del dueño:

```
npx tauri signer generate -w ~/.config/mobile-publishing/secrets/chaggu-actualizador.key
```

**Si se pierde la privada, ninguna app instalada podrá volver a actualizarse sola**, y quien la tenga puede publicar versiones en nuestro nombre. Va fuera del repo y con una copia aparte.

### Al publicar una versión

En la carpeta de la versión van la app ya firmada, notarizada y engrapada (`macos/chaggu.app`), el instalador `chaggu-<v>-windows.exe` y, en `windows/chaggu-desktop.exe`, el programa que `qa-win.sh` saca de ese instalador (`$BUILD/msi/nsis/chaggu-desktop.exe`).

```
CHAGGU_UPDATER_KEY=~/.config/mobile-publishing/secrets/chaggu-actualizador.key node apps/desktop/scripts/actualizar.mjs <carpeta> 0.3.33
```

Deja `chaggu-0.3.33-mac.app.tar.gz` y `actualizar.json`. Se detiene si la app o el instalador no son de esa versión, si no sirven en los dos tipos de Mac, si son una copia de prueba o si **no traen adentro la llave pública**: una app publicada sin ella no se puede arreglar a distancia. Por eso la llave va en `tauri.conf.json`, en un commit, antes de compilar.

Se suben a la carpeta de descargas en este orden: los paquetes, `actualizar.json` y, al final, `ops.js app-version`, que es lo que enciende la franja. `actualizar.json` tiene que responder con `cache-control: no-cache`, igual que `latest.json`.

- Con `mac` al final, `actualizar.json` sale sin Windows: ahí la franja ofrece «Descargar» hasta la próxima publicación completa.
- El mismo número no se publica dos veces con archivos distintos: se sube el número.
- Subir el macOS mínimo (hoy 12.0) detiene el script: un Mac más viejo se instalaría una versión que no abre. Primero hay que decidir qué se les ofrece a esos.

### Si una versión sale mala

Se retira así, y la franja se quita en las apps que estén abiertas la próxima vez que miren (al volver a la ventana o a los 5 minutos):

1. `ops.js app-version mac <la anterior>` y lo mismo con `windows`. Desde ese momento nadie más la instala, aunque ya la tuviera bajada.
2. Se sube el `actualizar.json` anterior y se borran de la carpeta de descargas los paquetes de la versión mala.

Quien ya la instaló no vuelve atrás sola: se publica una nueva con número mayor. Si lo que salió malo es el actualizador, nginx puede dejar sin paquete solo a esa versión, mirando `$arg_de` y `$arg_tipo`.

### Qué se probó

En Mac se repite con `node apps/desktop/pruebas/actualizar-mac.mjs` (pasó el 23 de diciembre sobre la 0.3.33, antes de publicarla). La primera vez se probó con una copia de la app real bajo otro nombre (`com.chaggu.desktop.prueba`) y firmada con nuestro certificado: la 0.3.90 bajó la 0.3.91, se reemplazó y volvió a abrir en unos 2 segundos, sin abrirse dos veces y recibiendo enlaces `chaggu://`. Sin red, con el paquete alterado, con otra versión anunciada, con la bajada cortada y sin paquete para ese computador, quedó la 0.3.90 funcionando.

**En Windows no se ha probado:** el código compila, pero en este Mac la app no abre en Wine. Hasta probarlo en un Windows de verdad, corre el script con `mac` al final: en Windows la franja sigue ofreciendo «Descargar».

La prueba en un Windows de verdad está en `.github/workflows/desktop-update-test.yml`: GitHub compila dos versiones con otro nombre y una llave de mentira, instala la vieja, espera a que el `.exe` se actualice solo y mira que el `.msi` ofrezca «Descargar». No publica nada. Corre a mano desde Actions o al subir cambios del actualizador. **Tiene que pasar antes de compilar la 0.3.33 de Windows con la llave adentro**: si esa versión saliera con el actualizador dañado, encenderlo después también la alcanzaría a ella.

Falta por ver: la ventana de la clave del Mac cuando chaggu está instalada por otra persona, y un computador con el `.exe` y el `.msi` a la vez.
