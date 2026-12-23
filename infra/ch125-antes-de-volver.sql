-- CH125: SOLO antes de volver a mano al API anterior (docs/CH125-COMUNIDADES-Y-RESPUESTAS.md). El anterior no sabe
-- que la supervisión de la empresa no entra a las comunidades: sin esto, quien administra una empresa podría leer los grupos privados de las
-- comunidades donde está su gente. Se puede repetir.
CREATE OR REPLACE FUNCTION community_org_closed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN IF EXISTS (SELECT 1 FROM communities k WHERE k.workspace_id = NEW.workspace_id) THEN NEW.left_at := COALESCE(NEW.left_at, now()); END IF; RETURN NEW; END $$;
DROP TRIGGER IF EXISTS community_org_closed ON workspace_organizations;
CREATE TRIGGER community_org_closed BEFORE INSERT OR UPDATE ON workspace_organizations FOR EACH ROW EXECUTE FUNCTION community_org_closed();
UPDATE workspace_organizations wo SET left_at = now() FROM communities k WHERE k.workspace_id = wo.workspace_id AND wo.left_at IS NULL;
