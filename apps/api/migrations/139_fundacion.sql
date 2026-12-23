-- CH125 · Hay empresas de antes de 1800: la Universidad del Rosario es de 1653.
SET LOCAL lock_timeout = '5s';
ALTER TABLE organizations DROP CONSTRAINT IF EXISTS organizations_founded_check;
ALTER TABLE organizations ADD CONSTRAINT organizations_founded_check CHECK (founded IS NULL OR founded BETWEEN 1000 AND 2100);
