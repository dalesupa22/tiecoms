/**
 * La vitrina de una empresa y de una comunidad (CH125 · docs/GRUPOS.md): portada, redes, lo que ofrece y fotos. Las dos la guardan
 * igual, en su columna `showcase`: ids de fotos y textos, nunca direcciones de fotos.
 *
 * Una foto se sube antes de guardar el perfil. Solo entra la que subió esa misma empresa o comunidad, y la que ya nadie usa se borra
 * al guardar (la de hace menos de un día se deja: puede ser de quien está llenando el formulario).
 */
import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import { SHOW_GALLERY_MAX, SHOW_LINKS_MAX, SHOW_OFFERS_MAX, type CommunityShowDTO, type OrgOfferDTO, type OrgOfferInput, type ShowPhotoDTO, type ShowcaseInput } from '@tiecoms/contracts';
import { pool, type Tx } from '../db.ts';
import { badRequest, conflict } from '../errors.ts';
import { deleteObject, objectKey, putObject } from '../storage.ts';
import { avatarUrl, checkImage } from './profile.ts';

export interface StoredOffer { icon: string; name: string; desc: string; tag?: string; url?: string; photo?: string }
export interface StoredShow { cover?: string; links?: string[]; gallery?: { id: string; caption?: string }[]; website?: string; offers?: StoredOffer[]; contacts?: { userId: string; topic: string }[] }

const folder = (ownerId: string) => objectKey(`showcase/${ownerId}/`);
const photo = (id: string, caption?: string | null): ShowPhotoDTO => ({ id, url: avatarUrl(id)!, ...(caption ? { caption } : {}) });

/**
 * Solo http(s): lo que alguien escribió como dirección se vuelve un enlace que otros tocan. `max` cuenta la dirección ya limpia, donde
 * cada tilde ocupa seis letras: medida antes, se guardaba una que después impedía volver a guardar el perfil.
 */
export function cleanUrl(v: string | null | undefined, message = 'La página web no es válida', max = 300): string | null {
  const text = v?.trim();
  if (!text) return null;
  let clean: string;
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) && !/^[^/]*:\d/.test(text) ? text : `https://${text}`);
    if (!['http:', 'https:'].includes(u.protocol) || !u.hostname.includes('.') || u.username || u.password) throw 0;
    clean = u.toString().replace(/\/$/, '');
  } catch { throw badRequest(message); }
  if (clean.length > max) throw badRequest(`Esa dirección es muy larga: «${clean.slice(0, 40)}…». Usa una más corta`, { reason: 'url_too_long' });
  return clean;
}

export function offersOf(v: unknown): OrgOfferDTO[] {
  if (!Array.isArray(v)) return [];
  return v.slice(0, SHOW_OFFERS_MAX).flatMap((o: any) => (o && typeof o.name === 'string'
    ? [{ icon: String(o.icon ?? '•').slice(0, 8), name: String(o.name).slice(0, 60), desc: String(o.desc ?? '').slice(0, 200), tag: o.tag ? String(o.tag).slice(0, 24) : null, url: o.url ?? null, photo: o.photo ? photo(o.photo) : null }]
    : []));
}
export const showOf = (s: StoredShow | null | undefined) => ({
  cover: s?.cover ? photo(s.cover) : null, links: (s?.links ?? []).slice(0, SHOW_LINKS_MAX), gallery: (s?.gallery ?? []).slice(0, SHOW_GALLERY_MAX).map((g) => photo(g.id, g.caption)),
});
export const communityShow = (s: StoredShow | null | undefined): CommunityShowDTO => ({ ...showOf(s), website: s?.website ?? null, offers: offersOf(s?.offers) });

/** Subir una foto para la vitrina. Quien llama ya comprobó que administra. */
export async function addPhoto(userId: string, ownerId: string, body: Buffer): Promise<ShowPhotoDTO> {
  const img = checkImage(body), id = randomUUID(), key = `${folder(ownerId)}${id}.${img.ext}`;
  const { rows: [now] } = await pool.query("SELECT count(*)::int AS n FROM files WHERE purpose = 'showcase' AND starts_with(s3_key, $1) AND deleted_at IS NULL", [folder(ownerId)]);
  if (now.n >= 80) throw conflict('Hay demasiadas fotos sin guardar: guarda el perfil y vuelve a intentar', { reason: 'too_many_photos' });
  await putObject(key, body, img.type);
  await pool.query("INSERT INTO files (id, owner_id, purpose, s3_key, content_type, size_bytes) VALUES ($1,$2,'showcase',$3,$4,$5)", [id, userId, key, img.type, body.length]);
  return photo(id);
}

/** Lo que queda guardado con lo que llega: direcciones limpias, sin repetir, y solo fotos propias. Lo que no viene se conserva. */
export async function nextShow(c: Tx, ownerId: string, was: StoredShow, wasOffers: StoredOffer[], input: z.infer<typeof ShowcaseInput> & { website?: string | null; offers?: z.infer<typeof OrgOfferInput>[] }): Promise<{ show: StoredShow; offers: StoredOffer[] }> {
  const show: StoredShow = { ...was };
  const put = <K extends keyof StoredShow>(k: K, v: StoredShow[K] | null | undefined) => { if (v && (!Array.isArray(v) || v.length)) show[k] = v; else delete show[k]; };
  if (input.cover !== undefined) put('cover', input.cover);
  if (input.links !== undefined) put('links', [...new Set(input.links.map((x) => cleanUrl(x, 'Una de las direcciones no es válida')).filter((x): x is string => !!x))]);
  if (input.gallery !== undefined) put('gallery', input.gallery.map((g) => ({ id: g.id, ...(g.caption ? { caption: g.caption } : {}) })));
  if (input.website !== undefined) put('website', cleanUrl(input.website));
  const befores = input.offers && previous(wasOffers, input.offers);
  const offers = input.offers?.map((o, i): StoredOffer => {
    const before = befores![i], url = o.url === undefined ? before?.url : cleanUrl(o.url, `El enlace de «${o.name}» no es válido`), pic = o.photoId === undefined ? before?.photo : o.photoId;
    return { icon: o.icon || '•', name: o.name, desc: o.desc, ...(o.tag ? { tag: o.tag } : {}), ...(url ? { url } : {}), ...(pic ? { photo: pic } : {}) };
  }) ?? wasOffers;
  const used = photosIn(show, offers), { rows } = await c.query("SELECT id FROM files WHERE id = ANY($1::uuid[]) AND purpose = 'showcase' AND starts_with(s3_key, $2) AND deleted_at IS NULL", [used, folder(ownerId)]);
  if (rows.length !== used.length) throw badRequest('Una de las fotos ya no está: súbela otra vez', { reason: 'photo_gone' });
  return { show, offers };
}
/** Cuál era antes cada tarjeta: la que se llamaba igual o, si solo le cambiaron el nombre, la que estaba en ese lugar con la misma descripción. */
function previous(was: StoredOffer[], now: { name: string; desc: string }[]): (StoredOffer | undefined)[] {
  const left = [...was] as (StoredOffer | undefined)[], take = (i: number) => { const x = left[i]; left[i] = undefined; return x; };
  const found = now.map((o) => take(left.findIndex((x) => x?.name === o.name)));
  return found.map((x, i) => x ?? (left[i] && left[i]!.desc === now[i]!.desc ? take(i) : undefined));
}
const photosIn = (show: StoredShow, offers: StoredOffer[]) => [...new Set([show.cover, ...(show.gallery ?? []).map((g) => g.id), ...offers.map((o) => o.photo)].filter((x): x is string => !!x))];

/** Borra las fotos que acaba de dejar de usar. Devuelve cómo sacarlas del almacén cuando la transacción termine. */
export async function dropUnused(c: Tx, ownerId: string, was: { show: StoredShow; offers: StoredOffer[] }, now: { show: StoredShow; offers: StoredOffer[] }): Promise<() => void> {
  const { rows } = await c.query(
    `UPDATE files SET deleted_at = now() WHERE purpose = 'showcase' AND starts_with(s3_key, $1) AND deleted_at IS NULL AND NOT (id = ANY($2::uuid[]))
        AND (created_at < now() - interval '1 day' OR id = ANY($3::uuid[])) RETURNING s3_key`,
    [folder(ownerId), photosIn(now.show, now.offers), photosIn(was.show, was.offers)]);
  return () => { for (const r of rows) void deleteObject(r.s3_key).catch((e) => console.error('[files] no pude borrar una foto de la vitrina', e?.message)); };
}

/** Una foto que la app trajo de la página web de la empresa. null si no es una imagen que sirva. */
export async function keepPhoto(userId: string, ownerId: string, body: Buffer): Promise<ShowPhotoDTO | null> {
  try { return await addPhoto(userId, ownerId, body); } catch { return null; }
}
