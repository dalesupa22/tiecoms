-- CH125 Abrir cuenta con el correo de la empresa (docs/REGISTRO.md).
SET LOCAL lock_timeout = '5s';
-- El enlace del grupo que trae quien entra con Apple.
ALTER TABLE apple_auth_challenges ADD COLUMN IF NOT EXISTS next_path text;
-- Quien entra invitado con un correo personal participa a su nombre: su «empresa» es solo esa persona.
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS solo boolean NOT NULL DEFAULT false;
-- Lo que hay que decirle una sola vez al volver de Google o Microsoft (se borró una contraseña puesta antes de comprobar el correo).
ALTER TABLE sso_codes ADD COLUMN IF NOT EXISTS notice text;

-- Quien pide una cuenta con contraseña. `browser_hash`: la huella de una prueba que solo tiene el navegador donde se pidió; sin ella, al confirmar se
-- escribe la contraseña. `mail_key` e `ip_key`: el buzón y la conexión, cifrados con clave, para contar los pedidos.
ALTER TABLE signup_confirmations ADD COLUMN IF NOT EXISTS browser_hash bytea, ADD COLUMN IF NOT EXISTS mail_key text, ADD COLUMN IF NOT EXISTS ip_key text;
CREATE INDEX IF NOT EXISTS signup_confirmations_mail ON signup_confirmations (mail_key, created_at) WHERE mail_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS signup_confirmations_ip ON signup_confirmations (ip_key, created_at) WHERE ip_key IS NOT NULL;

-- Un dominio queda comprobado si lo prueba quien lo escribió. El que nació con la empresa no decía quién: fue su primera persona, si tiene ese correo.
UPDATE org_domains d SET created_by = f.user_id
  FROM (SELECT DISTINCT ON (om.org_id) om.org_id, om.user_id, split_part(lower(u.email::text), '@', 2) AS domain
          FROM organization_memberships om JOIN users u ON u.id = om.user_id AND u.kind = 'human' ORDER BY om.org_id, om.joined_at, (om.role = 'owner') DESC) f
 WHERE f.org_id = d.org_id AND f.domain = d.domain AND d.created_by IS NULL AND d.status = 'pending';

-- «Olvidé mi contraseña». Del enlace solo queda su huella; del correo y la IP, una cifrada con clave, para contar los pedidos.
-- Un correo sin cuenta también deja fila (sin usuario): así el tope y la respuesta son iguales para todos.
CREATE TABLE IF NOT EXISTS password_resets (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash bytea UNIQUE,
  user_id    uuid REFERENCES users(id) ON DELETE CASCADE,
  email_key  text NOT NULL,
  ip_key     text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at    timestamptz
);
CREATE INDEX IF NOT EXISTS password_resets_email ON password_resets (email_key, created_at);
CREATE INDEX IF NOT EXISTS password_resets_ip ON password_resets (ip_key, created_at);
CREATE INDEX IF NOT EXISTS password_resets_user ON password_resets (user_id) WHERE user_id IS NOT NULL;

-- Alguien probó un correo y entró a su nombre, y hay una empresa que tiene ese dominio, que dice tenerlo o que lo invitó a su equipo sin haberlo
-- comprobado (`invite_id`): escoge si es la suya. `status` y `idp_*` guardan con qué lo probó, para dejar el dominio comprobado si abre la suya, y
-- `proved_at`, la última vez: quien dejó la empresa hace meses no entra a ella con una prueba vieja.
-- `dismissed_at`: contestó que la de `org_id` no es, y por esa no se le vuelve a preguntar.
CREATE TABLE IF NOT EXISTS company_matches (
  user_id      uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  org_id       uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  domain       text NOT NULL,
  status       text NOT NULL CHECK (status IN ('email','idp')),
  idp_provider text,
  idp_tenant   text,
  proved_at    timestamptz NOT NULL DEFAULT now(),
  asked_at     timestamptz,
  declined_at  timestamptz,
  invite_id    uuid REFERENCES org_invitations(id) ON DELETE SET NULL,
  dismissed_at timestamptz
);
CREATE INDEX IF NOT EXISTS company_matches_org ON company_matches (org_id) WHERE asked_at IS NOT NULL;

-- Cuántas invitaciones por correo salieron en el día (de Colombia): los topes que evitan usar chaggu para mandar correo no pedido. `key`: la empresa
-- (org:…), el dominio principal de quien invita (site:…) o el buzón que las recibe (to:…, cifrado con clave). Se borran a los 30 días (sso.ts).
CREATE TABLE IF NOT EXISTS invite_mail_days (
  key  text NOT NULL,
  day  date NOT NULL,
  sent integer NOT NULL,
  PRIMARY KEY (key, day)
);
