-- CH102 Administrar la empresa y empresas en los grupos de WhatsApp.

-- 1. Perfil público de la empresa (lo editan owner/admin; lo ven las otras empresas en los grupos que comparten).
ALTER TABLE organizations
  ADD COLUMN IF NOT EXISTS tagline      text CHECK (tagline IS NULL OR length(tagline) <= 140),
  ADD COLUMN IF NOT EXISTS website      text CHECK (website IS NULL OR length(website) <= 200),
  ADD COLUMN IF NOT EXISTS description  text CHECK (description IS NULL OR length(description) <= 600),
  ADD COLUMN IF NOT EXISTS industry     text CHECK (industry IS NULL OR length(industry) <= 60),
  ADD COLUMN IF NOT EXISTS city         text CHECK (city IS NULL OR length(city) <= 60),
  ADD COLUMN IF NOT EXISTS size_label   text CHECK (size_label IS NULL OR length(size_label) <= 40),
  ADD COLUMN IF NOT EXISTS founded      int  CHECK (founded IS NULL OR founded BETWEEN 1800 AND 2100),
  ADD COLUMN IF NOT EXISTS brand_color  text CHECK (brand_color IS NULL OR brand_color ~ '^#[0-9a-fA-F]{6}$'),
  -- [{icon, name, desc, tag?}] · máximo 12 (lo valida el API).
  ADD COLUMN IF NOT EXISTS offers       jsonb,
  ADD COLUMN IF NOT EXISTS logo_file_id uuid REFERENCES files(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS profile_updated_at timestamptz;

-- 2. Desactivar a alguien de la empresa (sin borrar su cuenta): mientras esté suspendido no entra.
ALTER TABLE organization_memberships ADD COLUMN IF NOT EXISTS suspended_at timestamptz;

-- 3. Empresa de cada contacto de WhatsApp según quien mira (la corrige a mano en el grupo).
--    Teléfono en dígitos (E.164 sin «+»). org_id si es una empresa de chaggu; si no, solo el nombre.
CREATE TABLE IF NOT EXISTS wa_contact_orgs (
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  phone        text NOT NULL CHECK (phone ~ '^[0-9]{6,16}$'),
  org_id       uuid REFERENCES organizations(id) ON DELETE CASCADE,
  company_name text CHECK (company_name IS NULL OR length(company_name) BETWEEN 2 AND 80),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, phone),
  CHECK (org_id IS NOT NULL OR company_name IS NOT NULL)
);

-- 4. Rol de cada participante dentro de un grupo de WhatsApp (distinto de su cargo y de su rol en la empresa).
CREATE TABLE IF NOT EXISTS wa_group_roles (
  account_id uuid NOT NULL REFERENCES wa_accounts(id) ON DELETE CASCADE,
  chat_jid   text NOT NULL,
  phone      text NOT NULL CHECK (phone ~ '^[0-9]{6,16}$'),
  role       text NOT NULL CHECK (length(role) BETWEEN 1 AND 40),
  set_by     uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, chat_jid, phone)
);

-- 5. Tareas creadas desde un grupo de WhatsApp: quedan atadas al grupo para verlas en su panel.
ALTER TABLE issues
  ADD COLUMN IF NOT EXISTS wa_account_id uuid REFERENCES wa_accounts(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS wa_chat_jid   text;
CREATE INDEX IF NOT EXISTS issues_wa_chat ON issues(wa_account_id, wa_chat_jid) WHERE wa_account_id IS NOT NULL;

-- 6. Lista de espera de los agentes de grupo (aún no disponibles).
CREATE TABLE IF NOT EXISTS agent_waitlist (
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  agent_key  text NOT NULL CHECK (agent_key ~ '^[a-z0-9-]{2,40}$'),
  org_id     uuid REFERENCES organizations(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, agent_key)
);

-- 7. Logo de la empresa: se sirve como las fotos de perfil (/api/v1/avatars/:id).
ALTER TABLE files DROP CONSTRAINT IF EXISTS files_purpose_check;
ALTER TABLE files ADD CONSTRAINT files_purpose_check CHECK (purpose IN ('avatar', 'attachment', 'document', 'preview', 'group_avatar', 'org_logo'));
