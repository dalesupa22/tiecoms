-- CH132: editar Word, Excel y PowerPoint del chat (docs/EDITAR-OFFICE.md).
-- Cada archivo del chat que alguien edita tiene una copia de trabajo compartida; el original no se toca.
CREATE TABLE office_docs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  name text NOT NULL,
  -- Mientras version = 0 apunta al objeto del adjunto original; al guardar pasa a uno propio.
  s3_key text NOT NULL,
  size_bytes bigint NOT NULL,
  version integer NOT NULL DEFAULT 0,
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Los adjuntos que abren la misma copia: el original y las versiones que se enviaron desde ella.
CREATE TABLE office_doc_files (
  attachment_id uuid PRIMARY KEY REFERENCES attachments(id) ON DELETE CASCADE,
  doc_id uuid NOT NULL REFERENCES office_docs(id) ON DELETE CASCADE
);
CREATE INDEX office_doc_files_doc ON office_doc_files(doc_id);
