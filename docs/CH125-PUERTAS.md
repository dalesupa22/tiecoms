# CH125 · Puertas que quedaban abiertas al sacar a alguien o suspenderlo

Arreglo de permisos para producción: API, worker y una migración (`142_puertas.sql`). La web, el escritorio y los celulares no cambian.
Sale de `926a5231`; el API y el worker publicados son `45b5e5ab`, y entre los dos solo cambian una prueba y un documento.

## Qué se cierra

El número es el de cada prueba en `apps/api/test/puertas.test.ts`. Lo de «Antes» se comprobó con el código publicado.

| | Antes | Ahora |
| --- | --- | --- |
| 1 | Seguía abriendo el enlace de alguien suspendido, sin el cargo o que ya no estaba en el grupo. Un administrador suspendido volvía a entrar con su propio enlace y otro correo. | Un enlace vale mientras quien lo hizo pueda hacerlo hoy. Se mira en la vista previa, al usarlo y al registrarse. Excepción: quien se fue por su cuenta y todavía dirige el espacio. |
| 2 | La persona a la que sacaban volvía con un enlace de antes, con uno suyo o reenviándose la invitación. | Necesita uno hecho después de que la sacaron, o que la agreguen. |
| 3 | Quien entró «desde ahora» invitaba con todo el historial, y la otra persona leía lo de antes. | «Todo el historial» llega hasta donde lee quien invita. |
| 4 | «Con quien dirige» metía a quien escribió el mensaje aunque ya no estuviera en el grupo. | Entra si sigue en el grupo y en el espacio. Antes de oír un chat en vivo se vuelve a comprobar. |
| 5 | gg, su panel y el resumen para devolver un hilo leían mensajes anteriores a la entrada de quien preguntaba. | Leen lo que esa persona puede leer. |
| 6 | La persona a la que sacaban seguía en la llamada (con sus invitados), en los hilos del grupo y viendo las tareas restringidas. | Sale de todo eso. El hilo que abrió queda en manos de alguien que sigue. |
| 7 | El agente que manejaba con su llave se quedaba en los chats, y por ahí los seguía leyendo. | El agente sale con ella de los que ya no puede leer. Si la suspenden, su llave deja de servir y el agente se queda. |
| 8 | Seguían sirviendo la clave de una integración que tenía y los enlaces públicos de archivos que hizo. | La clave deja de servir y el bot se queda. El enlace de un archivo vale mientras quien lo hizo lo pueda abrir. |
| 9 | Un enlace de grupo que ya no abría nada metía a la empresa a quien se registraba con el correo de ella. | Tiene que abrir hoy algún grupo. |
| 10 | Una cuenta desactivada conservaba el acceso a sus espacios en las comprobaciones internas. | Exige la cuenta activa. |
| 11 | Con Google se entraba a una cuenta que ya existía con solo tener ese correo, aunque la empresa no usara Google. | Solo con Gmail o con el Google Workspace de esa empresa. |

Otras del mismo tipo que salieron al revisar:

- **En ese mismo instante.** Lo que pedía mientras la sacaban (abrir un enlace, sumarse, abrir un hilo, sacar una clave) la dejaba adentro, y mientras la suspendían, sacar la llave de un agente o entrar a la llamada. Ahora cada petición espera su turno y mira el permiso después.
- **Un hilo del que ya se había ido.** Al sacarla del grupo seguían sirviendo la clave y el agente que dejó en ese hilo.
- **Tareas restringidas.** Mover la tarea a otro chat, o volver restringida una que era de todos, se la mostraba otra vez. Ahora solo la ve si la vuelven a nombrar en ella.
- **Llamada en curso.** Volvía a oírla con el enlace que otra persona pegó en el chat, y su lista de llamadas le decía quién seguía adentro. Ahora los enlaces de esa llamada dejan de servir y en su lista aparece cuando termina.
- **Llave nueva de un agente.** Quien la sacaba leía los chats privados del agente. Ahora el agente sale de los que esa persona no puede leer, y en los demás lee desde donde ella lee.
- **En vivo.** Al conectarse, la app oía grupos de un espacio donde la persona ya no estaba.
- **Grupos de WhatsApp.** La ficha mostraba tareas que la persona ya no podía ver.
- **Cargo.** Abrir el enlace de otro grupo del mismo espacio le quitaba el cargo a quien lo administra.
- **Moderación por SSH.** `moderation.js … suspend-user` ahora cierra lo mismo que suspender desde la empresa.

## Qué cambia para la gente

- **Un enlace que murió** dice que ya no es válido y que pidan otro. También a quien ya está en el grupo: su chat sigue en su lista, pero por ahí no se abre.
- **Reenviar una invitación por correo** vuelve a invitar también a quien habían sacado, si quien la reenvía está en esos grupos. Si quien invitó ya no puede, queda a nombre de quien la reenvía.
- **Al sacar o suspender a quien tenía la clave de una integración**, el sistema conectado deja de funcionar hasta que alguien saque otra. El chat lo avisa, igual que cuando sale un agente. Si suspenden a quien maneja un agente no hay aviso: el agente se queda y no contesta hasta que le saquen otra llave.
- **Al sacar a alguien durante una llamada** dejan de servir los enlaces para invitados de esa llamada: para invitar a alguien más se crea otro. Los invitados que ya estaban siguen, menos los que entraron por el enlace de la persona a la que sacaron.
- **Al reactivar a alguien** vuelven sus enlaces, pero no las claves ni las llaves: hay que sacar otras.
- **Quien se va por su cuenta** sale de la llamada; sus integraciones y agentes siguen.
- **Entrar con Google por primera vez a una cuenta que ya existe**, con un correo que no es de Gmail ni del Workspace de la empresa, dice que el proveedor no ha verificado el correo y que entre con su contraseña. A quien ya entraba con Google no le cambia nada, y a nadie se le borra nada.

Las apps instaladas ya entienden todo esto: muestran el mensaje del servidor, los avisos del chat van en texto y la llamada se cuelga con el código de siempre (`not_in_call`). Se revisó leyendo su código, no usándolas.

## Desplegar

En `xertiflow-fidel-pruebas`, dentro de `~/chaggu-stage`. El guion por pasos, con respaldo del compose y vuelta atrás, está en `entregas/CH125/pendiente/desplegar-puertas`; las consultas las saca de aquí. Estos comandos se ensayaron en un Mac, con una imagen anterior del API y una base de prueba; en el servidor, no.

```bash
VIEJA=chaggu-api:ch125-45b5e5ab IMG=chaggu-api:ch125-puertas
base() { docker run --rm -i --network chaggu-new_default --env-file shared/migrator.env -v $PWD/shared/ca:/run/secrets/rds:ro -v $PWD/shared/ca:/ca:ro "$@"; }
psql17=(-e PGSSLROOTCERT=/ca/global-bundle.pem postgres:17-alpine sh -c 'psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1')
```

1. **Contar los enlaces** con la consulta de abajo, antes de migrar: `base -e PGOPTIONS='-c default_transaction_read_only=on' "${psql17[@]}" < enlaces.sql`. Y [lo que quedó abierto de antes](#lo-que-quedó-abierto-de-antes).
2. **Permiso de AWS:** agregar `chime:DeleteAttendee` al usuario IAM del servidor. Sin él, sacar a alguien funciona igual y su app cuelga, pero una app alterada podría seguir oyendo hasta que la llamada termine; queda en el registro como `[calls] no pude sacar a alguien de la reunión`.
3. **Imagen:** `node build.mjs` en `apps/api`, y encima de `$VIEJA` copiar a `/app/` los que cambian (`server.js`, `worker.js`, `ops.js` y `moderation.js`, con sus `.map`) y `migrations/142_puertas.sql`. `wa-bridge.js` también cambia, pero ese servicio corre otra imagen y no lo necesita. No armarla desde cero: la publicada trae las migraciones 114 a 124, que no están en el repositorio.
4. **Migrar**, con el API publicado andando. Antes, mirar que nada largo (un respaldo, una consulta) tenga tomadas las tablas; si esto muestra algo, esperar a que termine:

   ```sql
   SELECT l.relation::regclass AS tabla, l.pid, a.usename AS quien, now() - a.xact_start AS abierta, left(a.query, 60) AS consulta
     FROM pg_locks l LEFT JOIN pg_stat_activity a USING (pid)
    WHERE l.granted AND l.relation IN ('conversation_memberships'::regclass, 'invitations'::regclass, 'org_invitations'::regclass)
      AND l.pid <> pg_backend_pid() AND (a.xact_start IS NULL OR a.xact_start < now() - interval '2 seconds');
   ```

   Comprobar que solo falte la 142 (paso `migrar` de `desplegar-web.sh`) y correr `base --entrypoint node $IMG /app/migrate.js`. Agrega tres columnas vacías, llena `removed_by` y hace un índice de la auditoría sin bloquearla. Con 300.000 membresías y un millón de registros de auditoría tardó 1,4 s; con el API publicado atendiendo a la vez, nada falló.
   **Si dice `lock timeout` (55P03)**, algo tenía tomada la tabla: se rindió a los 2 s para no dejar esperando a la gente, no quedó nada a medias y basta con repetir. Cualquier otro corte se arregla igual: todo en la 142 se puede repetir.
5. **Cambiar `worker` y después `api`**, uno a la vez. `office`, `wa` y nginx no se tocan.
6. **Repetir la 142** cuando el API anterior ya paró, con el mismo cuidado del paso 4: lo que él sacó mientras tanto quedó sin `removed_by`, y a quien volvió a sumar se lo dejó puesto. `base "${psql17[@]}" < 142_puertas.sql`. Se puede repetir siempre.
7. **Mirar lo que quedó abierto de antes** (más abajo).

## Volver atrás

Poner otra vez `$VIEJA` en `api` y `worker`. **La base no se toca:** el API publicado no usa las columnas nuevas, y su suite completa da lo mismo con la migración puesta. Las puertas vuelven a quedar abiertas y lo que ya se apagó (claves y llaves) sigue apagado. Al subir de nuevo el arreglo, repetir el paso 6.

## Cuántos enlaces vivos dejarían de servir

Solo lee. Se corre antes de migrar. Dice cuántos siguen igual, cuántos abren menos grupos y cuántos mueren, con el porqué.

```sql
WITH salida AS MATERIALIZED ( -- quién sacó a cada persona de cada chat, según la auditoría: removed_by todavía no existe
  SELECT DISTINCT ON (target_id, meta->>'targetId') target_id AS chat, meta->>'targetId' AS persona, actor_id, created_at
    FROM audit_events WHERE action = 'conversation.member_removed' ORDER BY target_id, meta->>'targetId', id DESC
), vivo AS (
  SELECT 'espacio' AS enlace, id, invited_by, workspace_id, NULL::uuid AS org_id, role, conversation_ids AS chats, multi_use FROM invitations
   WHERE revoked_at IS NULL AND expires_at > now() AND (multi_use OR accepted_at IS NULL)
  UNION ALL SELECT 'empresa', id, invited_by, workspace_id, org_id, role, COALESCE(conversation_ids, '{}'), multi_use FROM org_invitations
   WHERE revoked_at IS NULL AND expires_at > now() AND (multi_use OR accepted_at IS NULL)
), mirado AS (
  SELECT v.*, cardinality(v.chats) AS grupos, u.disabled_at IS NULL AS activa, om.role IN ('owner','admin') AS administra,
         CASE v.enlace WHEN 'espacio' THEN wm.role IS NOT NULL AND wm.role <> 'guest' AND (v.role <> 'admin' OR wm.role IN ('lead','admin'))
              ELSE om.role IS NOT NULL AND (om.role IN ('owner','admin') OR (cardinality(v.chats) > 0 AND v.role = 'member')) END AS puede,
         (SELECT count(*) FROM conversations c JOIN conversation_memberships m ON m.conversation_id = c.id AND m.user_id = v.invited_by
            JOIN workspace_memberships g ON g.workspace_id = c.workspace_id AND g.user_id = m.user_id AND g.role <> 'guest' AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now())
            LEFT JOIN salida s ON s.chat = c.id AND s.persona = m.user_id::text AND s.created_at >= m.removed_at
           WHERE c.id = ANY(v.chats) AND c.archived_at IS NULL AND (m.removed_at IS NULL OR (s.actor_id = m.user_id AND g.role IN ('lead','admin')))) AS abre
    FROM vivo v JOIN users u ON u.id = v.invited_by
    LEFT JOIN workspaces w ON w.id = v.workspace_id AND w.archived_at IS NULL
    LEFT JOIN workspace_memberships wm ON wm.workspace_id = w.id AND wm.user_id = v.invited_by AND wm.revoked_at IS NULL AND (wm.expires_at IS NULL OR wm.expires_at > now())
    LEFT JOIN organization_memberships om ON om.org_id = v.org_id AND om.user_id = v.invited_by AND om.suspended_at IS NULL
), dicho AS (
  SELECT *, CASE WHEN NOT activa THEN 'no sirve: quien lo hizo tiene la cuenta suspendida o cerrada'
                 WHEN NOT puede THEN 'no sirve: quien lo hizo hoy no podría hacerlo'
                 WHEN abre = 0 AND (enlace = 'empresa' AND NOT administra OR enlace = 'espacio' AND grupos > 0) THEN 'no sirve: quien lo hizo ya no está en sus grupos, o se archivaron'
                 WHEN abre < grupos THEN 'sirve, pero abre menos grupos' ELSE 'sigue igual' END AS queda FROM mirado
)
SELECT enlace, queda, multi_use AS para_varias_personas, count(*) AS cuantos FROM dicho GROUP BY 1, 2, 3 ORDER BY 2, 1, 3;
```

## Lo que quedó abierto de antes

Los enlaces, los archivos y las tareas se comprueban al abrirlos, así que lo viejo también queda cerrado. Las claves, los agentes y los hilos se cierran en el momento de sacar o suspender: los de quien salió **antes** del despliegue hay que cerrarlos a mano. Esta consulta dice qué hay; solo lee y sirve antes y después de migrar. Se arregla desde la app: sacar otra clave en Integraciones o en Agentes, o sacar del chat o del hilo a quien sobre.

```sql
WITH tiene AS ( -- quién sacó de último la clave de cada integración y la llave de cada agente
  SELECT DISTINCT ON (target_id) target_id AS cual, actor_id AS quien FROM audit_events
   WHERE action IN ('integration.created', 'integration.token_rotated', 'agent.created', 'agent.token_rotated') ORDER BY target_id, id DESC
), salida AS MATERIALIZED ( -- la última salida de cada persona de cada chat, según la auditoría
  SELECT DISTINCT ON (target_id, meta->>'targetId') target_id AS chat, meta->>'targetId' AS persona, actor_id, created_at
    FROM audit_events WHERE action = 'conversation.member_removed' ORDER BY target_id, meta->>'targetId', id DESC
), sacada AS (
  SELECT m.conversation_id AS chat, m.user_id AS persona, m.removed_at FROM conversation_memberships m
    JOIN salida s ON s.chat = m.conversation_id AND s.persona = m.user_id::text AND s.created_at >= m.removed_at AND s.actor_id <> m.user_id
)
SELECT 'clave de integración' AS que, ig.name AS cual, c.name AS chat, u.name AS persona FROM integrations ig
  JOIN conversations c ON c.id = ig.conversation_id AND c.archived_at IS NULL LEFT JOIN tiene t ON t.cual = ig.id JOIN users u ON u.id = COALESCE(t.quien, ig.created_by)
 WHERE ig.revoked_at IS NULL AND ig.token_hint <> '' AND (u.disabled_at IS NOT NULL OR EXISTS (SELECT 1 FROM sacada s WHERE s.chat = c.id AND s.persona = u.id))
UNION ALL
SELECT 'llave de agente, suspendida', a.name, NULL, u.name FROM users a JOIN tiene t ON t.cual = a.id JOIN users u ON u.id = t.quien AND u.disabled_at IS NOT NULL
 WHERE a.kind = 'agent' AND a.disabled_at IS NULL AND EXISTS (SELECT 1 FROM mcp_tokens k WHERE k.user_id = a.id AND k.revoked_at IS NULL)
UNION ALL
SELECT 'agente en un chat del que la sacaron', a.name, c.name, u.name FROM users a JOIN tiene t ON t.cual = a.id JOIN users u ON u.id = t.quien AND u.disabled_at IS NULL
  JOIN sacada s ON s.persona = u.id JOIN conversation_memberships m ON m.conversation_id = s.chat AND m.user_id = a.id AND m.removed_at IS NULL AND m.joined_at < s.removed_at
  JOIN conversations c ON c.id = s.chat AND c.archived_at IS NULL WHERE a.kind = 'agent' AND a.disabled_at IS NULL
UNION ALL
SELECT 'sigue en un hilo del grupo', h.name, p.name, u.name FROM sacada s JOIN conversations p ON p.id = s.chat
  JOIN conversations h ON h.parent_conversation_id = p.id AND h.derive_kind IN ('same', 'internal', 'directive') AND h.archived_at IS NULL
  JOIN conversation_memberships m ON m.conversation_id = h.id AND m.user_id = s.persona AND m.removed_at IS NULL AND m.joined_at < s.removed_at
  JOIN users u ON u.id = s.persona ORDER BY 1, 3, 4;
```

## El segundo arreglo, en el mismo despliegue

Va en otro commit porque es otra cosa: que un corte o un sitio ajeno lento no dejen a todos sin mensajes ni avisos. Cambian `server.js` y `worker.js`, los mismos archivos; no hay migración ni variables nuevas.

- **Mensajes en vivo después de un corte de la base.** El adaptador de Socket.IO se reconecta, pero no devolvía la conexión caída. Tiene dos cupos: tras uno o dos cortes se llenaban, el API seguía «sano» y nadie recibía mensajes nuevos sin recargar, hasta reiniciarlo. Ahora la devuelve (`realtime.ts`).
- **Un enlace a un sitio lento.** Las vistas previas compartían carril con las notificaciones y solo se cortaban tras 6 s de silencio: un sitio que manda un byte por segundo dejaba a todos sin avisos. Ahora van en su propio carril (`worker.ts`) y todo el intento, con sus redirecciones, dura 12 s como mucho.
- **Un webhook que contesta a gotas** se corta a los 15 s. Antes dejaba esperando a gg, las transcripciones y los resúmenes.
- **Una página hecha para trabar.** Con miles de etiquetas sin cerrar, leerla dejaba el proceso sin responder. `page-html.ts` la recorre una sola vez.

El worker abre una conexión más a la vez; caben en las 5 que tiene (`DB_POOL_MAX`). `PREVIEW_ALLOW_LOCAL` es solo para pruebas y en producción no hace nada. Lo cuidan `live-after-cut`, `worker-lanes` y `page-html`.

## Al juntarlo con lo que sigue de CH125

- `142_puertas.sql` tiene que quedar idéntica en las dos carpetas. `137_social.sql` agrega las mismas columnas: allá van con `ADD COLUMN IF NOT EXISTS`, porque producción ya las tendrá.
- **El orden de los candados.** Primero los chats (`lockChats`): al sacar a alguien de un grupo, él y todos sus hilos de una vez. Después la cuenta (`lockAccount`). El permiso se mira en otra instrucción, cuando ya se tienen: en una sola, quien esperaba se decide con la membresía de antes y vuelve a entrar. En una llamada, el chat va antes que cualquier fila suya (`holdChat`). Al revés se traban, y a quien no para de pedir cosas no habría cómo sacarla ni suspenderla: la base de producción también toma la cuenta cada vez que alguien entra o sale de un chat (`shadow_no_active_membership`, de las migraciones 114 a 124).
- **Un chat se toma con `FOR NO KEY UPDATE`, nunca con `FOR UPDATE`.** Al crear una tarea o comentar en un hilo, la base comprueba que su grupo exista. Con `FOR UPDATE` eso espera a quien tiene el grupo, que a su vez puede estar esperando el hilo.
- `leaving.ts` y las reglas de `agents-directory.ts`, `company.ts`, `integrations.ts`, `issues.ts` y `moderation-cli.ts` valen en **todos** los grupos, no solo en comunidades. Lo cuida `puertas.test.ts`: tiene que pasar completa.

## Pruebas

`puertas.test.ts` necesita la base, el API con `CALLS_PROVIDER=fake`, su worker, `test/fake-s3.mjs` y `test/fake-voice.mjs`; con `CALLS_STT_PROVIDER=fake` prueba además la transcripción. Con lo publicado fallan las 40; con el arreglo pasan todas, también contra el paquete compilado. Al quitar cada cambio por separado (99) siempre falla alguna. El resto de la suite (111 archivos) da el mismo resultado que con lo publicado, prueba por prueba.
