/**
 * El perfil de una empresa para quien ya la ve en la app (CH125 · docs/GRUPOS.md), sus papeles para contratar y el directorio de
 * empresas de una comunidad.
 */
import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import { OPEN_DOCUMENTS, ORG_DOCUMENTS_MAX, ORG_DOCUMENT_BYTES, type CommunityCompanyDTO, type OrgDocumentDTO, type OrgDocumentInput, type OrgProfileDTO } from '@tiecoms/contracts';
import { audit, pool, tx, type Db } from '../db.ts';
import { badRequest, conflict, notFound } from '../errors.ts';
import { deleteObject, objectKey, presignDownload, putObject } from '../storage.ts';
import { communityAccess } from './communities.ts';
import { loadProfile, loadProfiles, requireAdmin } from './company.ts';
import { ensureCompany } from './domains.ts';
import { sniffImage } from './link-preview.ts';

const ACTIVE = `wm.revoked_at IS NULL AND (wm.expires_at IS NULL OR wm.expires_at > now())`;
/** La misma lista que trae el arranque (bootstrap.ts): la suya, la de un espacio suyo y la de cada persona de su directorio. */
const SEES = `EXISTS (SELECT 1 FROM users me WHERE me.id = $1 AND me.primary_org_id = $2)
  OR EXISTS (SELECT 1 FROM workspace_memberships wm JOIN workspaces w ON w.id = wm.workspace_id AND w.archived_at IS NULL
               JOIN workspace_organizations wo ON wo.workspace_id = w.id AND wo.org_id = $2 AND wo.left_at IS NULL
              WHERE wm.user_id = $1 AND ${ACTIVE})
  OR EXISTS (
     SELECT 1 FROM users u WHERE u.primary_org_id = $2 AND u.disabled_at IS NULL
        -- Quien en todas partes es invitado no muestra su empresa.
        AND (SELECT bool_and(g.role = 'guest') FROM workspace_memberships g WHERE g.user_id = u.id AND g.revoked_at IS NULL) IS NOT TRUE
        AND (EXISTS (SELECT 1 FROM organization_memberships mine JOIN organization_memberships o ON o.org_id = mine.org_id AND o.user_id = u.id WHERE mine.user_id = $1)
          OR EXISTS (SELECT 1 FROM workspace_memberships wm JOIN workspaces w ON w.id = wm.workspace_id AND w.archived_at IS NULL
                       JOIN workspace_memberships o ON o.workspace_id = wm.workspace_id AND o.user_id = u.id AND o.revoked_at IS NULL AND (o.expires_at IS NULL OR o.expires_at > now())
                      WHERE wm.user_id = $1 AND wm.role <> 'guest' AND ${ACTIVE})
          OR EXISTS (SELECT 1 FROM conversation_memberships m JOIN conversation_memberships o ON o.conversation_id = m.conversation_id AND o.user_id = u.id AND o.removed_at IS NULL
                       JOIN conversations c ON c.id = m.conversation_id AND c.archived_at IS NULL
                       LEFT JOIN workspaces w ON w.id = c.workspace_id AND w.archived_at IS NULL
                       LEFT JOIN workspace_memberships wm ON wm.workspace_id = c.workspace_id AND wm.user_id = m.user_id
                      WHERE m.user_id = $1 AND m.removed_at IS NULL AND (c.workspace_id IS NULL OR (w.id IS NOT NULL AND wm.user_id IS NOT NULL AND ${ACTIVE})))))`;
/**
 * Trabaja directo con ella, o es de ella. Coincidir en una comunidad, o estar de invitado, no alcanza para ver sus papeles. Y en algún
 * grupo entre las dos tiene que estar alguien que administra la empresa: si no, bastaba con que cualquier empleado aceptara una
 * invitación para que otra empresa abriera la certificación del banco, sin que nadie que mande lo supiera ni pudiera cortarlo.
 * Quien mira también tiene que seguir en uno: sacarlo del grupo no le quita el espacio, pero sí los papeles.
 */
const WORKS = `EXISTS (SELECT 1 FROM organization_memberships om WHERE om.user_id = $1 AND om.org_id = $2 AND om.suspended_at IS NULL)
  OR EXISTS (SELECT 1 FROM workspace_memberships wm JOIN workspaces w ON w.id = wm.workspace_id AND w.archived_at IS NULL
               JOIN workspace_organizations wo ON wo.workspace_id = w.id AND wo.org_id = $2 AND wo.left_at IS NULL
               JOIN workspace_memberships b ON b.workspace_id = w.id AND b.role <> 'guest' AND b.revoked_at IS NULL AND (b.expires_at IS NULL OR b.expires_at > now())
               JOIN organization_memberships bo ON bo.user_id = b.user_id AND bo.org_id = $2 AND bo.role IN ('owner', 'admin') AND bo.suspended_at IS NULL
               JOIN users bu ON bu.id = b.user_id AND bu.disabled_at IS NULL
               JOIN conversation_memberships bm ON bm.user_id = b.user_id AND bm.removed_at IS NULL JOIN conversations bc ON bc.id = bm.conversation_id AND bc.workspace_id = w.id AND bc.archived_at IS NULL
              WHERE wm.user_id = $1 AND wm.role <> 'guest' AND ${ACTIVE} AND NOT EXISTS (SELECT 1 FROM communities k WHERE k.workspace_id = w.id)
                AND EXISTS (SELECT 1 FROM conversation_memberships vm JOIN conversations vc ON vc.id = vm.conversation_id AND vc.workspace_id = w.id AND vc.archived_at IS NULL WHERE vm.user_id = $1 AND vm.removed_at IS NULL))`;

async function accessTo(db: Db, userId: string, orgId: string): Promise<{ sees: boolean; works: boolean }> {
  return (await db.query(`SELECT (${SEES}) AS sees, (${WORKS}) AS works`, [userId, orgId])).rows[0];
}
/** La ve en la app. */
export const seesCompany = async (db: Db, userId: string, orgId: string): Promise<boolean> => (await accessTo(db, userId, orgId)).sees;

/** GET /organizations/:id/profile · de una empresa que no ve no se dice ni que existe. */
export async function companyProfile(userId: string, orgId: string): Promise<OrgProfileDTO> {
  const { sees, works } = await accessTo(pool, userId, orgId), profile = sees ? await loadProfile(pool, orgId) : null;
  if (!profile) throw notFound('Empresa');
  return { ...profile, documents: (await documentsOf(pool, orgId)).filter((x) => works || OPEN_DOCUMENTS.includes(x.kind)) };
}

/** Su empresa la puso para que le escriban: quien ve el perfil le puede escribir aunque no compartan nada. */
export async function isContactFor(db: Db, userId: string, otherId: string): Promise<boolean> {
  const { rows } = await db.query(
    `SELECT o.id FROM organizations o JOIN organization_memberships om ON om.org_id = o.id AND om.user_id = $1 AND om.suspended_at IS NULL
       JOIN users u ON u.id = $1 AND u.disabled_at IS NULL WHERE o.showcase->'contacts' @> jsonb_build_array(jsonb_build_object('userId', $1::text))`, [otherId]);
  for (const r of rows) if ((await accessTo(db, userId, r.id)).sees) return true;
  return false;
}

// ---------- Papeles para contratar ----------
const documentsOf = async (db: Db, orgId: string): Promise<OrgDocumentDTO[]> => (await db.query(
  `SELECT d.id, d.kind, d.name, to_char(d.issued_on, 'YYYY-MM-DD') AS issued_on, d.created_at, f.content_type, f.size_bytes FROM org_documents d JOIN files f ON f.id = d.file_id AND f.deleted_at IS NULL
    WHERE d.org_id = $1 ORDER BY array_position(ARRAY['brochure','rut','existence','bank','other'], d.kind), d.created_at`, [orgId])).rows
  .map((r) => ({ id: r.id, kind: r.kind, name: r.name, type: r.content_type, size: r.size_bytes, issuedOn: r.issued_on, addedAt: new Date(r.created_at).toISOString() }));

/** Un día que existe y no es futuro. El 31 de febrero, `Date` lo lee como marzo y la base lo rechaza. */
const realDay = (day: string) => { const at = Date.parse(day); return at <= Date.now() + 86_400_000 && day >= '1900' && new Date(at).toISOString().slice(0, 10) === day; };

/** POST /organizations/:id/documents · PDF o imagen de hasta 10 MB. Del RUT, la cámara de comercio y el banco queda solo el último. */
export async function addDocument(userId: string, orgId: string, input: z.infer<typeof OrgDocumentInput>, body: Buffer): Promise<{ documents: OrgDocumentDTO[] }> {
  await requireAdmin(pool, userId, orgId, 'editar el perfil de la empresa');
  await ensureCompany(pool, orgId);
  if (!body.length) throw badRequest('Falta el archivo');
  if (body.length > ORG_DOCUMENT_BYTES) throw badRequest('El archivo pesa más de 10 MB');
  const img = sniffImage(body), type = body.subarray(0, 1024).includes('%PDF-') ? { type: 'application/pdf', ext: 'pdf' } : img && img.ext !== 'gif' ? img : null;
  if (!type) throw badRequest('Usa un PDF o una imagen PNG, JPG o WebP');
  if (input.issuedOn && !realDay(input.issuedOn)) throw badRequest('La fecha del documento no es válida');
  const id = randomUUID(), key = objectKey(`org-documents/${orgId}/${id}.${type.ext}`);
  await putObject(key, body, type.type);
  const old = await tx(async (c) => {
    await c.query('SELECT id FROM organizations WHERE id = $1 FOR UPDATE', [orgId]);
    const one = ['rut', 'existence', 'bank'].includes(input.kind) ? await dropDocuments(c, 'd.org_id = $1 AND d.kind = $2', [orgId, input.kind]) : [];
    if ((await c.query('SELECT count(*)::int AS n FROM org_documents WHERE org_id = $1', [orgId])).rows[0].n >= ORG_DOCUMENTS_MAX) throw conflict(`Caben ${ORG_DOCUMENTS_MAX} documentos: quita uno para agregar otro`, { reason: 'too_many_documents' });
    await c.query("INSERT INTO files (id, owner_id, purpose, s3_key, content_type, size_bytes) VALUES ($1,$2,'org_document',$3,$4,$5)", [id, userId, key, type.type, body.length]);
    await c.query('INSERT INTO org_documents (org_id, kind, name, file_id, issued_on, added_by) VALUES ($1,$2,$3,$4,$5,$6)', [orgId, input.kind, input.name, id, input.issuedOn ?? null, userId]);
    await audit(c, userId, 'org.document_added', { type: 'organization', id: orgId }, { kind: input.kind });
    return one;
  });
  forget(old);
  return { documents: await documentsOf(pool, orgId) };
}
const dropDocuments = async (c: Db, where: string, args: unknown[]): Promise<string[]> => {
  const { rows } = await c.query(`DELETE FROM org_documents d USING files f WHERE f.id = d.file_id AND ${where} RETURNING f.id, f.s3_key`, args);
  if (rows.length) await c.query('UPDATE files SET deleted_at = now() WHERE id = ANY($1::uuid[])', [rows.map((r) => r.id)]);
  return rows.map((r) => r.s3_key as string);
};
const forget = (keys: string[]) => { for (const k of keys) void deleteObject(k).catch((e) => console.error('[files] no pude borrar un documento de la empresa', e?.message)); };

export async function removeDocument(userId: string, orgId: string, id: string): Promise<{ documents: OrgDocumentDTO[] }> {
  await requireAdmin(pool, userId, orgId, 'editar el perfil de la empresa');
  const old = await tx(async (c) => {
    const gone = await dropDocuments(c, 'd.org_id = $1 AND d.id = $2', [orgId, id]);
    if (!gone.length) throw notFound('Documento');
    await audit(c, userId, 'org.document_removed', { type: 'organization', id: orgId });
    return gone;
  });
  forget(old);
  return { documents: await documentsOf(pool, orgId) };
}

/** Un enlace que dura cinco minutos. Queda registrado quién lo abrió. */
export async function openDocument(userId: string, orgId: string, id: string): Promise<{ url: string; name: string; type: string }> {
  const { sees, works } = await accessTo(pool, userId, orgId);
  const { rows: [doc] } = await pool.query('SELECT d.kind, d.name, f.s3_key, f.content_type FROM org_documents d JOIN files f ON f.id = d.file_id AND f.deleted_at IS NULL WHERE d.id = $1 AND d.org_id = $2', [id, orgId]);
  if (!doc || !sees || !(works || OPEN_DOCUMENTS.includes(doc.kind))) throw notFound('Documento');
  await tx((c) => audit(c, userId, 'org.document_opened', { type: 'organization', id: orgId }, { kind: doc.kind }));
  const ext = doc.content_type === 'application/pdf' ? '.pdf' : `.${doc.content_type.split('/')[1]}`, name = doc.name.toLowerCase().endsWith(ext) ? doc.name : `${doc.name}${ext}`;
  return { url: await presignDownload(doc.s3_key, name, doc.content_type, 300, true), name, type: doc.content_type };
}

/** GET /communities/:id/companies · qué empresas hay adentro y qué ofrece cada una. */
export async function communityCompanies(userId: string, id: string): Promise<{ companies: CommunityCompanyDTO[] }> {
  await communityAccess(pool, userId, id);
  const { rows } = await pool.query(
    `SELECT u.primary_org_id AS id, count(*)::int AS people FROM workspace_memberships wm JOIN users u ON u.id = wm.user_id AND u.disabled_at IS NULL AND u.kind = 'human'
       JOIN organizations o ON o.id = u.primary_org_id AND NOT o.solo WHERE wm.workspace_id = $1 AND wm.role <> 'guest' AND ${ACTIVE} GROUP BY 1`, [id]);
  const people = new Map(rows.map((r) => [r.id as string, r.people as number]));
  return { companies: (await loadProfiles(pool, [...people.keys()])).map((p) => ({ ...p, description: null, gallery: [], people: people.get(p.id)! })).sort((a, b) => b.people - a.people || a.name.localeCompare(b.name)) };
}
