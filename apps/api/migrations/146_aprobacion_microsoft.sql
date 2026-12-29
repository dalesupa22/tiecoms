-- CH140 Aprobar chaggu en Microsoft por toda una empresa (docs/CORREO.md, «Que lo apruebe el administrador»).
-- Nada de esto da acceso a ninguna cuenta: eso lo decide Microsoft cada vez. Solo sirve para no esconderle Outlook y Teams a quien ya puede
-- conectarlos.

-- 1. Organizaciones de Microsoft cuyo administrador ya la aprobó, como las nombra Microsoft al volver.
CREATE TABLE ms_approvals (
  tenant_id   text PRIMARY KEY CHECK (tenant_id ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'),
  approved_at timestamptz NOT NULL DEFAULT now()
);

-- 2. De qué organización de Microsoft es cada dominio de correo. Lo responde Microsoft y se guarda para no preguntarle cada vez que alguien
--    abre la app. Sin organización: ese dominio no es de Microsoft.
CREATE TABLE ms_domains (
  domain     citext PRIMARY KEY,
  tenant_id  text,
  checked_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ms_domains_tenant ON ms_domains(tenant_id) WHERE tenant_id IS NOT NULL;
