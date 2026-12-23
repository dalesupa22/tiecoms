/** La vitrina de una empresa o de una comunidad (CH125 · docs/GRUPOS.md): lo que no depende de la pantalla. */
import { SHOW_LINKS_MAX, SHOW_OFFERS_MAX, type CommunityCompanyDTO, type OrgContactDTO, type OrgDocumentDTO, type OrgOfferDTO, type OrgProfileDTO, type ShowPhotoDTO } from '@tiecoms/contracts';
import { fold } from './quick-search.ts';

/** Lo que comparten las dos. En la empresa, además, van a quién escribirle y los papeles para contratar. */
export interface Show { cover: ShowPhotoDTO | null; website: string; links: string[]; offers: OrgOfferDTO[]; gallery: ShowPhotoDTO[] }
export const showOf = (x?: { cover?: ShowPhotoDTO | null; website?: string | null; links?: string[]; offers?: OrgOfferDTO[]; gallery?: ShowPhotoDTO[] } | null): Show =>
  ({ cover: x?.cover ?? null, website: x?.website ?? '', links: x?.links ?? [], offers: x?.offers ?? [], gallery: x?.gallery ?? [] });
/** Una dirección no lleva espacios: pegar «wa.me/57 300 123 4567» también sirve. */
const site = (v?: string | null) => v?.replace(/\s+/g, '') || null;
/** Como lo recibe el servidor: las fotos ya subidas, por su id. Una tarjeta que nadie llenó no se guarda. */
export const showInput = (s: Show) => ({
  cover: s.cover?.id ?? null, website: site(s.website), links: [...new Set(s.links.flatMap((x) => site(x) ?? []))],
  gallery: s.gallery.map((x) => ({ id: x.id, caption: x.caption?.trim() || null })),
  offers: s.offers.filter((x) => x.name.trim()).map((x) => ({ icon: x.icon || '•', name: x.name.trim(), desc: x.desc.trim(), tag: x.tag?.trim() || null, url: site(x.url), photoId: x.photo?.id ?? null })),
});
export const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** Solo lo que cambió frente a lo guardado: mandarlo todo borra lo que otra persona guardó mientras tanto. */
export function showPatch(now: Show, saved: Show): Partial<ReturnType<typeof showInput>> {
  const was = showInput(saved);
  return Object.fromEntries(Object.entries(showInput(now)).filter(([k, v]) => !same(v, was[k as keyof typeof was])));
}

/** Qué distingue a cada cosa de una lista. */
const ID: Record<string, (x: any) => string> = { links: (x) => x, offers: (x) => fold(x.name), gallery: (x) => x.id, contacts: (x) => x.userId };
function mergeList<T>(base: readonly T[], mine: readonly T[], theirs: readonly T[], id: (x: T) => string): T[] {
  const was = new Map(base.map((x) => [id(x), x])), now = new Map(theirs.map((x) => [id(x), x])), kept = new Set(mine.map(id));
  const out = mine.flatMap((x) => {
    const before = was.get(id(x)), after = now.get(id(x));
    if (!before || !same(x, before)) return [x];
    return after ? [after] : [];
  });
  return [...out, ...theirs.filter((x) => !was.has(id(x)) && !kept.has(id(x)))];
}
/**
 * Lo que escribí, puesto sobre lo que hay ahora en el servidor: lo que no toqué queda como lo dejó la otra persona. En una lista se mira
 * cosa por cosa: su oferta nueva no se pierde porque yo haya corregido otra.
 */
export function mergeForm<T extends object>(base: T, mine: T, theirs: T): T {
  return Object.fromEntries((Object.keys(theirs) as (keyof T & string)[]).map((k) => {
    if (same(mine[k], theirs[k])) return [k, mine[k]];
    if (same(mine[k], base[k])) return [k, theirs[k]];
    return [k, ID[k] && !same(base[k], theirs[k]) ? mergeList(base[k] as unknown[], mine[k] as unknown[], theirs[k] as unknown[], ID[k]!) : mine[k]];
  })) as T;
}

/** Lo que trae la página se suma a lo que ya había: una tarjeta con el mismo nombre se queda como la escribieron. */
export function addOffers(mine: readonly OrgOfferDTO[], found: readonly OrgOfferDTO[]): OrgOfferDTO[] {
  const own = mine.filter((o) => o.name.trim() || o.desc.trim() || o.url || o.photo), names = new Set(own.map((o) => fold(o.name)));
  return [...own, ...found.filter((o) => !names.has(fold(o.name)))].slice(0, SHOW_OFFERS_MAX);
}
export const addLinks = (mine: readonly string[], found: readonly string[]) => [...new Set([...mine.filter((x) => x.trim()), ...found])].slice(0, SHOW_LINKS_MAX);

/** ¿Es una dirección de internet? La misma regla del servidor. */
export const isSite = (v: string): boolean => { const u = webUrl(v); if (!u) return false; const { hostname, username, password } = new URL(u); return hostname.includes('.') && !username && !password; };
export interface Lack { why: 'name' | 'topic' | 'address'; field: 'website' | 'links' | 'offers' | 'contacts'; i: number; text: string }
/** Lo primero que le falta al formulario para poder guardarse. Antes se guardaba sin eso, y lo escrito desaparecía. */
export function lacking(s: Show & { contacts?: readonly OrgContactDTO[] }): Lack | null {
  const url = (v: string | null | undefined, field: Lack['field'], i = 0): Lack[] => { const x = site(v); return x && !isSite(x) ? [{ why: 'address', field, i, text: v!.trim() }] : []; };
  return [
    ...url(s.website, 'website'), ...s.links.flatMap((x, i) => url(x, 'links', i)),
    ...s.offers.flatMap((o, i): Lack[] => (o.name.trim() ? url(o.url, 'offers', i) : o.desc.trim() || o.url?.trim() || o.photo ? [{ why: 'name', field: 'offers', i, text: '' }] : [])),
    ...(s.contacts ?? []).flatMap((c, i): Lack[] => (c.topic.trim() ? [] : [{ why: 'topic', field: 'contacts', i, text: c.name }])),
  ][0] ?? null;
}

/** Lo que le falta al perfil de una empresa, en el orden en que más ayuda. */
export const GAPS = ['cover', 'logo', 'about', 'website', 'offers', 'contacts', 'papers'] as const;
export type Gap = typeof GAPS[number];
export function gapsOf(p: OrgProfileDTO): Gap[] {
  const has: Record<Gap, boolean> = { cover: !!p.cover, logo: !!p.logoUrl, about: !!(p.tagline && p.description), website: !!p.website, offers: p.offers.length > 0, contacts: !!p.contacts?.length, papers: !!p.documents?.length };
  return GAPS.filter((g) => !has[g]);
}

/** Muchas empresas piden una cámara de comercio de menos de 30 días para contratar. */
export const PAPER_FRESH_DAYS = 30;
/** Cuántos días tiene un papel, contados por fecha; null si nadie dijo de cuándo es. */
export function paperDays(x: Pick<OrgDocumentDTO, 'issuedOn'>, now = new Date()): number | null {
  if (!x.issuedOn) return null;
  const from = new Date(`${x.issuedOn}T00:00:00`), today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.max(0, Math.round((today.getTime() - from.getTime()) / 86400_000));
}
export const paperOld = (x: Pick<OrgDocumentDTO, 'issuedOn' | 'kind'>, now = new Date()) => x.kind === 'existence' && (paperDays(x, now) ?? 0) > PAPER_FRESH_DAYS;

/** A quién le llega «Me interesa»: quien atiende ventas, si lo dice su tema; si no, el primero de la lista. */
export const sellerOf = (contacts?: readonly OrgContactDTO[]): OrgContactDTO | null => contacts?.find((c) => /venta|comerc|sale|negoci|client/.test(fold(c.topic))) ?? contacts?.[0] ?? null;

/** Una página web escrita sin https. Lo que no es de internet no se abre. */
export const webUrl = (v: string): string | null => { try { const u = new URL(/^[a-z][a-z\d+.-]*:/i.test(v) ? v : `https://${v}`); return /^https?:$/.test(u.protocol) ? u.toString() : null; } catch { return null; } };

export interface Firm { company: CommunityCompanyDTO; /** Lo que ofrece y calza con lo buscado. */ hits: OrgOfferDTO[] }
/** El directorio de una comunidad: por nombre, por a qué se dedica o por lo que ofrece. Quien ofrece lo buscado va primero. */
export function findFirms(all: readonly CommunityCompanyDTO[], q: string): Firm[] {
  const words = fold(q).split(/\s+/).filter(Boolean), has = (text: string) => { const s = fold(text); return words.every((w) => s.includes(w)); };
  const byName = (a: Firm, b: Firm) => a.company.name.localeCompare(b.company.name);
  if (!words.length) return all.map((company) => ({ company, hits: [] })).sort(byName);
  return all.flatMap((company): Firm[] => {
    const hits = company.offers.filter((o) => has([o.name, o.desc, o.tag].filter(Boolean).join(' ')));
    return hits.length || has([company.name, company.tagline, company.industry, company.city, ...company.offers.map((o) => o.name)].filter(Boolean).join(' ')) ? [{ company, hits }] : [];
  }).sort((a, b) => Number(b.hits.length > 0) - Number(a.hits.length > 0) || byName(a, b));
}

/** El tamaño de una empresa se guarda con estas palabras; quien tiene la app en inglés lo lee en inglés. */
export const ORG_SIZES = ['1–10 personas', '11–50 personas', '51–200 personas', '201–1.000 personas', 'Más de 1.000'] as const;
const SIZES_EN = ['1–10 people', '11–50 people', '51–200 people', '201–1,000 people', 'Over 1,000 people'];
export const sizeText = (size: string, locale: string): string => (locale.startsWith('en') ? SIZES_EN[(ORG_SIZES as readonly string[]).indexOf(size)] ?? size : size);
