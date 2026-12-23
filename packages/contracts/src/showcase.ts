/**
 * La vitrina (CH125 · docs/GRUPOS.md): con qué se presenta una empresa o una comunidad. Portada, página web y redes, lo que ofrece,
 * fotos, a quién escribirle y los papeles para contratar. Todo es opcional: la app que no conoce un campo no lo pinta.
 */
import { z } from 'zod';

/** Una foto ya subida. `url`: como los logos, /api/v1/avatars/:id. */
export interface ShowPhotoDTO { id: string; url: string; caption?: string | null }
export interface OrgOfferDTO {
  icon: string; name: string; desc: string; tag?: string | null;
  /** Dónde leer más: siempre http(s). */
  url?: string | null;
  photo?: ShowPhotoDTO | null;
}
/** A quién escribirle según el tema: «Soporte», «Pagos». Se le puede escribir aunque no compartan un grupo. */
export interface OrgContactDTO { userId: string; name: string; avatarUrl: string | null; title: string | null; topic: string }
/** rut · existence: cámara de comercio · bank: certificación bancaria · brochure: portafolio. */
export type OrgDocumentKind = 'rut' | 'existence' | 'bank' | 'brochure' | 'other';
export interface OrgDocumentDTO {
  id: string; kind: OrgDocumentKind; name: string; type: string; size: number;
  /** De cuándo es el documento, 'AAAA-MM-DD': una cámara de comercio de hace dos meses ya no sirve para contratar. */
  issuedOn: string | null; addedAt: string;
}
/** Del portafolio para abajo los ve cualquiera que vea el perfil; los demás, solo quien trabaja directo con la empresa. */
export const OPEN_DOCUMENTS: readonly OrgDocumentKind[] = ['brochure'];
export const ORG_DOCUMENT_KINDS = ['rut', 'existence', 'bank', 'brochure', 'other'] as const;
export const ORG_DOCUMENTS_MAX = 12, ORG_DOCUMENT_BYTES = 10 * 1024 * 1024, SHOW_OFFERS_MAX = 12, SHOW_GALLERY_MAX = 12, SHOW_LINKS_MAX = 8, ORG_CONTACTS_MAX = 6;

/** Lo que muestra una comunidad de sí, además de su nombre, su descripción y su cara. */
export interface CommunityShowDTO { cover: ShowPhotoDTO | null; website: string | null; links: string[]; offers: OrgOfferDTO[]; gallery: ShowPhotoDTO[] }

/** Lo que la app propone al leer una página web. Nada se guarda: quien administra lo revisa y escoge. */
export interface ShowSuggestDTO {
  website: string; name: string | null; tagline: string | null; description: string | null; industry: string | null; city: string | null; founded: number | null;
  color: string | null; links: string[]; cover: ShowPhotoDTO | null; logo: ShowPhotoDTO | null; offers: OrgOfferDTO[];
  /** gg leyó la página: sin eso no se propone lo que ofrece. */
  ai: boolean;
}

const url = z.string().trim().max(300), photoId = z.uuid();
export const OrgOfferInput = z.object({
  icon: z.string().trim().max(8).default('•'), name: z.string().trim().min(1).max(60), desc: z.string().trim().max(200).default(''), tag: z.string().trim().max(24).nullish(),
  /** Sin el campo (una app anterior no lo conoce) queda lo que ya tenía la tarjeta con ese nombre; null lo quita. */
  url: url.nullish(), photoId: photoId.nullish(),
});
export const ShowcaseInput = z.object({
  cover: photoId.nullish(),
  links: z.array(url).max(SHOW_LINKS_MAX).optional(),
  gallery: z.array(z.object({ id: photoId, caption: z.string().trim().max(120).nullish() })).max(SHOW_GALLERY_MAX).optional(),
});
export const CommunityShowInput = ShowcaseInput.extend({ website: url.nullish(), offers: z.array(OrgOfferInput).max(SHOW_OFFERS_MAX).optional() });
export type CommunityShowInput = z.infer<typeof CommunityShowInput>;
export type CommunityShowPatch = z.input<typeof CommunityShowInput>;
export const OrgContactInput = z.object({ userId: z.uuid(), topic: z.string().trim().min(1).max(40) });
export const ShowSuggestInput = z.object({ url: z.string().trim().min(4).max(300), lang: z.enum(['es', 'en']).default('es') });
export const OrgDocumentInput = z.object({ kind: z.enum(ORG_DOCUMENT_KINDS), name: z.string().trim().min(1).max(120), issuedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() });
export type OrgDocumentInput = z.infer<typeof OrgDocumentInput>;

export type SocialNet = 'linkedin' | 'instagram' | 'facebook' | 'x' | 'youtube' | 'tiktok' | 'whatsapp' | 'web';
const NETS: [SocialNet, RegExp][] = [
  ['linkedin', /(^|\.)linkedin\.com$/], ['instagram', /(^|\.)instagram\.com$/], ['facebook', /(^|\.)(facebook\.com|fb\.com|fb\.me)$/], ['x', /(^|\.)(x\.com|twitter\.com)$/],
  ['youtube', /(^|\.)(youtube\.com|youtu\.be)$/], ['tiktok', /(^|\.)tiktok\.com$/], ['whatsapp', /(^|\.)(wa\.me|whatsapp\.com)$/],
];
/** De qué red es una dirección, por su dominio. */
export function socialNet(link: string): SocialNet {
  let host = '';
  try { host = new URL(link).hostname.toLowerCase(); } catch { return 'web'; }
  return NETS.find(([, re]) => re.test(host))?.[0] ?? 'web';
}
/** «empresa.com», sin https ni www, para mostrarla. */
export function siteLabel(link: string): string {
  try { const u = new URL(link); return (u.hostname.replace(/^www\./i, '') + (u.pathname === '/' ? '' : u.pathname)).replace(/\/$/, ''); } catch { return link; }
}
