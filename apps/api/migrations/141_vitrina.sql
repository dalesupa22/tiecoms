-- CH125 · La vitrina de una empresa y de una comunidad (docs/GRUPOS.md): portada, redes, fotos, a quién escribirle y papeles para contratar.
SET LOCAL lock_timeout = '5s';
-- Ids de fotos y textos; nunca direcciones de fotos. Lo que ofrece una empresa sigue en organizations.offers.
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS showcase jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE communities ADD COLUMN IF NOT EXISTS showcase jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE files DROP CONSTRAINT IF EXISTS files_purpose_check;
ALTER TABLE files ADD CONSTRAINT files_purpose_check CHECK (purpose IN ('avatar', 'attachment', 'document', 'preview', 'group_avatar', 'org_logo', 'showcase', 'org_document'));

CREATE TABLE IF NOT EXISTS org_documents (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  kind       text NOT NULL CHECK (kind IN ('rut', 'existence', 'bank', 'brochure', 'other')),
  name       text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  file_id    uuid NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  issued_on  date,
  added_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS org_documents_org ON org_documents(org_id);
-- El RUT, la cámara de comercio y la certificación bancaria son uno: subir otro reemplaza al anterior.
CREATE UNIQUE INDEX IF NOT EXISTS org_documents_one ON org_documents(org_id, kind) WHERE kind IN ('rut', 'existence', 'bank');
