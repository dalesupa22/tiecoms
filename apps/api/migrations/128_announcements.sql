-- CH102 Comunicados: escenas y avisos generales controlados desde el panel de chaggu (docs/COMUNICADOS.md).
-- Cambiar el texto, las fechas o apagar una campaña no requiere publicar otra versión de las apps.
CREATE TABLE IF NOT EXISTS announcements (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('scene', 'html')),
  scene       text,
  params      jsonb NOT NULL DEFAULT '{}'::jsonb,
  html        text,
  starts_at   timestamptz NOT NULL,
  ends_at     timestamptz NOT NULL,
  frequency   text NOT NULL DEFAULT 'daily' CHECK (frequency IN ('once', 'daily', 'every_open')),
  platforms   text[] NOT NULL DEFAULT ARRAY['web', 'desktop', 'ios', 'android'],
  signed_out  boolean NOT NULL DEFAULT false,
  priority    integer NOT NULL DEFAULT 0,
  enabled     boolean NOT NULL DEFAULT false,
  revision    integer NOT NULL DEFAULT 1,
  created_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);
CREATE INDEX IF NOT EXISTS announcements_active ON announcements (starts_at, ends_at) WHERE enabled;

-- La navidad 2026 que ya estaba en las apps, ahora como campaña editable (hora de Bogotá).
INSERT INTO announcements (id, name, kind, scene, params, starts_at, ends_at, frequency, signed_out, enabled)
VALUES ('6f0c1f0e-2b0a-4c8e-9a10-0c4a1d2e2026', 'Navidad 2026', 'scene', 'christmas', '{}'::jsonb,
        '2026-12-01T00:00:00-05:00', '2027-01-07T00:00:00-05:00', 'daily', true, true)
ON CONFLICT (id) DO NOTHING;
