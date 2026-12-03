/**
 * CH102 Comunicados (docs/COMUNICADOS.md): escenas y avisos generales que el equipo de chaggu prende, cambia y
 * apaga desde el panel, sin publicar otra versión de las apps.
 *
 * - `active(platform, signedIn)` es público y barato (caché de 30 s): lo piden todas las apps al abrir.
 * - Las campañas «html» se sirven en `/announcements/:id/frame` con CSP `sandbox allow-scripts` (origen opaco: sin
 *   cookies, sin almacenamiento, sin acceso al API con la sesión de nadie) y solo enmarcables por chaggu.
 * - La administración exige ser del equipo (PLATFORM_ADMIN_EMAILS) y queda en la auditoría.
 */
import { SCENE_PARAMS, type AnnouncementAdminDTO, type AnnouncementDTO, type AnnouncementInput, type AnnouncementPlatform } from '@tiecoms/contracts';
import { config } from '../config.ts';
import { audit, pool, tx } from '../db.ts';
import { forbidden, notFound } from '../errors.ts';

const COLS = `id, name, kind, scene, params, html, starts_at, ends_at, frequency, platforms, signed_out, priority, enabled, revision, created_at, updated_at`;

type Row = {
  id: string; name: string; kind: 'scene' | 'html'; scene: string | null; params: Record<string, unknown>; html: string | null;
  starts_at: Date; ends_at: Date; frequency: AnnouncementDTO['frequency']; platforms: AnnouncementPlatform[]; signed_out: boolean;
  priority: number; enabled: boolean; revision: number; created_at: Date; updated_at: Date;
};

/** Los parámetros salen ya completos (con los valores por defecto) para que cada cliente no tenga que adivinarlos. */
function fullParams(r: Pick<Row, 'kind' | 'scene' | 'params'>) {
  if (r.kind !== 'scene' || !r.scene) return {};
  const schema = SCENE_PARAMS[r.scene as keyof typeof SCENE_PARAMS];
  const parsed = schema?.safeParse(r.params ?? {});
  return parsed?.success ? parsed.data as Record<string, unknown> : (schema?.parse({}) as Record<string, unknown> ?? {});
}

const toDTO = (r: Row): AnnouncementDTO => ({
  id: r.id, revision: r.revision, kind: r.kind, scene: (r.scene as AnnouncementDTO['scene']) ?? null, params: fullParams(r),
  frameUrl: r.kind === 'html' ? `/api/v1/announcements/${r.id}/frame?r=${r.revision}` : null,
  frequency: r.frequency, startsAt: r.starts_at.toISOString(), endsAt: r.ends_at.toISOString(), priority: r.priority, signedOut: r.signed_out,
});
const toAdminDTO = (r: Row): AnnouncementAdminDTO => ({
  ...toDTO(r), name: r.name, enabled: r.enabled, platforms: r.platforms, html: r.html,
  createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString(),
});

const cache = new Map<string, { at: number; value: AnnouncementDTO[] }>();
const CACHE_MS = 30_000;

/** Campañas vigentes para una plataforma, de mayor a menor prioridad. */
export async function active(platform: AnnouncementPlatform, signedIn: boolean): Promise<{ announcements: AnnouncementDTO[] }> {
  const key = `${platform}:${signedIn ? 1 : 0}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return { announcements: hit.value };
  const { rows } = await pool.query<Row>(
    `SELECT ${COLS} FROM announcements
      WHERE enabled AND starts_at <= now() AND ends_at > now() AND $1 = ANY(platforms) AND ($2 OR signed_out)
      ORDER BY priority DESC, starts_at DESC LIMIT 5`, [platform, signedIn]);
  const value = rows.map(toDTO);
  cache.set(key, { at: Date.now(), value });
  return { announcements: value };
}

/** HTML de una campaña «html». Se sirve aunque esté apagada (vista previa del panel); no es información privada. */
export async function frame(id: string) {
  const { rows } = await pool.query<{ html: string | null }>(`SELECT html FROM announcements WHERE id = $1 AND kind = 'html'`, [id]);
  if (!rows[0]?.html) throw notFound('Comunicado');
  return rows[0].html;
}

/**
 * Cabeceras de la página aislada: scripts y estilos en línea permitidos, recursos solo por https, sin formularios ni
 * plugins; `sandbox allow-scripts` sin `allow-same-origin` deja la página en un origen opaco. Solo chaggu la enmarca.
 */
export const FRAME_CSP = [
  "default-src 'none'", "script-src 'unsafe-inline' https:", "style-src 'unsafe-inline' https:", "img-src data: blob: https:",
  "font-src data: https:", "media-src data: blob: https:", "connect-src https:",
  "frame-ancestors 'self' tauri://localhost http://tauri.localhost https://tauri.localhost",
  "form-action 'none'", "base-uri 'none'", 'sandbox allow-scripts',
].join('; ');

export async function isPlatformAdmin(userId: string) {
  if (!config.platformAdminEmails.length) return false;
  const { rows } = await pool.query<{ email: string | null }>('SELECT email FROM users WHERE id = $1 AND disabled_at IS NULL', [userId]);
  return !!rows[0]?.email && config.platformAdminEmails.includes(rows[0].email.toLowerCase());
}
async function requireAdmin(userId: string) {
  if (!(await isPlatformAdmin(userId))) throw forbidden('Solo el equipo de chaggu administra los comunicados');
}

export async function list(userId: string): Promise<{ announcements: AnnouncementAdminDTO[] }> {
  await requireAdmin(userId);
  const { rows } = await pool.query<Row>(`SELECT ${COLS} FROM announcements ORDER BY ends_at DESC, created_at DESC LIMIT 200`);
  return { announcements: rows.map(toAdminDTO) };
}

const values = (i: AnnouncementInput) => [
  i.name, i.kind, i.kind === 'scene' ? i.scene : null, i.kind === 'scene' ? i.params : {}, i.kind === 'html' ? i.html : null,
  i.startsAt, i.endsAt, i.frequency, i.platforms, i.signedOut, i.priority, i.enabled,
];

export async function create(userId: string, input: AnnouncementInput): Promise<AnnouncementAdminDTO> {
  await requireAdmin(userId);
  return tx(async (c) => {
    const { rows } = await c.query<Row>(
      `INSERT INTO announcements (name, kind, scene, params, html, starts_at, ends_at, frequency, platforms, signed_out, priority, enabled, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING ${COLS}`, [...values(input), userId]);
    await audit(c, userId, 'announcement.created', { type: 'announcement', id: rows[0]!.id }, { name: input.name, enabled: input.enabled });
    cache.clear();
    return toAdminDTO(rows[0]!);
  });
}

export async function update(userId: string, id: string, input: AnnouncementInput): Promise<AnnouncementAdminDTO> {
  await requireAdmin(userId);
  return tx(async (c) => {
    const { rows } = await c.query<Row>(
      `UPDATE announcements SET name = $2, kind = $3, scene = $4, params = $5, html = $6, starts_at = $7, ends_at = $8, frequency = $9,
              platforms = $10, signed_out = $11, priority = $12, enabled = $13, revision = revision + $14, updated_at = now()
        WHERE id = $1 RETURNING ${COLS}`, [id, ...values(input), input.reshow ? 1 : 0]);
    if (!rows[0]) throw notFound('Comunicado');
    await audit(c, userId, 'announcement.updated', { type: 'announcement', id }, { name: input.name, enabled: input.enabled, reshow: !!input.reshow });
    cache.clear();
    return toAdminDTO(rows[0]);
  });
}

export async function remove(userId: string, id: string) {
  await requireAdmin(userId);
  return tx(async (c) => {
    const r = await c.query<{ name: string }>('DELETE FROM announcements WHERE id = $1 RETURNING name', [id]);
    if (!r.rows[0]) throw notFound('Comunicado');
    await audit(c, userId, 'announcement.deleted', { type: 'announcement', id }, { name: r.rows[0].name });
    cache.clear();
    return { ok: true };
  });
}
