# Viralidad entre empresas (CH102, 2-dic-2026)

Cuando la empresa A invita a alguien de la empresa B a un grupo, B debe poder configurar su espacio y crear
más grupos sin pedirle nada a A, y llevar Chaggu a una tercera empresa. Tres piezas, iguales en web,
escritorio, iOS y Android.

## 1. Avisos del API (compatibles hacia atrás)

No hay tipos de aviso nuevos: se agregan campos a avisos que ya existen, así las versiones publicadas siguen
mostrando su línea de siempre.

| Aviso | Campos nuevos | Cuándo |
|---|---|---|
| `member.joined` | `company`, `companyId`, `host` | La primera persona de una empresa nueva en la relación acepta la invitación (`acceptInvitation`, `firstOfOrg`). `company` = nombre de su empresa, `host` = empresa dueña del espacio. |
| `group.created` | `with` | Se crea un grupo con una empresa nueva (`createGroup` con `target.kind = 'company'`); `with` = nombre que escribió quien lo creó. |

Nuevo endpoint: `PUT /api/v1/organizations/:id/name` `{ name }` (2–120), solo owner/admin de la empresa.
Responde `{ name, mark }` y avisa `scope.changed` a la empresa y a quienes comparten espacio con ella.

## 2. Tarjetas en el chat

- **Bienvenida de empresa** (`member.joined` con `company`): marcas de las dos empresas con 🤝, título
  «¡Bienvenidos, {company}!» (si soy yo quien llegó: «¡Ya estás en el grupo!»), texto, chips
  Conversar · Asuntos y tareas · Archivos · Llamadas, y botones:
  - Si soy de la empresa que llegó (`companyId` es una de mis empresas): «Invitar a mi equipo» (Agregar al
    grupo ya en «de mi empresa») y «Nuevo grupo» (crear grupo en este espacio).
  - Si soy de la otra empresa, no soy quien llegó y puedo escribir: «👋 Saludar a {nombre}», que envía
    «¡Bienvenido, {nombre}! 👋 Qué bueno tener a {company} por aquí.» y queda «✓ Saludaste».
- **Grupo con otra empresa** (`group.created` con `with`): marcas (la pendiente con borde punteado), `#nombre`,
  «{creador} abrió este grupo para que {host} y {with} trabajen juntas.» y tres consejos (historial visible
  para quien llegue, grupo interno 🔒 para lo propio, convertir mensajes en asuntos). Mientras la otra empresa
  no haya entrado: etiqueta «Esperando a {with}» y botón «Invitar a {with}».

## 3. «Configura tu empresa» (guía)

Lógica pura en `apps/web/src/company-setup.ts` (con pruebas en `company-setup.test.ts`). Portarla tal cual:

Para cada espacio `w` del bootstrap:
1. Saltar si `w.isOrgHome`, si `w.myRole == 'guest'` o si `w.owningOrgId` es una de mis empresas (solo
   relaciones que abrió **otra** empresa).
2. `orgId` = mi empresa en el espacio (`myOrgIn`: entre `organizationIds + owningOrgId` las mías, prefiriendo
   `me.primaryOrgId`). Sin ella, saltar.
3. Pasos:
   - `team`: algún `w.memberIds` distinto de mí es persona (no tercero) con `orgId` igual al mío.
   - `group`: alguna conversación `group`/`internal` de `w` con `createdBy` de mi empresa (yo cuento).
   - `company`: alguna relación propia: espacio con `owningOrgId == orgId`, no casa, con `counterpartName` o
     con otra empresa en `organizationIds`.
4. Si los tres están hechos, no sale. Si no: `conversationId` = primer grupo de `w` donde estoy;
   `canRename` = soy owner/admin de mi empresa.

Tarjeta: marca de mi empresa, «Configura {org} en Chaggu» con «✎ Cambiar nombre» si `canRename`, subtítulo
«Llegaste por {host}. Tu empresa tiene su propio espacio, gratis.», contador `n/3`, barra de progreso, ×
(«Ahora no»: se oculta en ese dispositivo por espacio) y los tres pasos con su botón (el siguiente
pendiente resaltado):

| Paso | Título | Ayuda | Botón → acción |
|---|---|---|---|
| team | Invita a tu equipo de {org} | Entran a tu empresa y a este grupo con un enlace o por correo. | Invitar a mi equipo → Agregar al grupo en «de mi empresa» |
| group | Crea otro grupo con {host} | Uno por proyecto, cliente o tema. Lo administras tú. | Nuevo grupo → crear grupo en ese espacio |
| company | Trae a otra empresa | Tus clientes y proveedores también trabajan mejor aquí. Para ellos es gratis. | Invitar empresa → crear grupo con empresa nueva |

Dónde: arriba de los mensajes de un grupo de ese espacio, y en la pantalla de Grupos (todas las pendientes).
Textos en inglés: ver `apps/web/src/i18n.ts` (claves `welcome.*`, `gwelcome.*`, `setup.*`).
