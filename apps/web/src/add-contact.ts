/**
 * Guardar el número o el correo de alguien sin pensar (CH140): se escribe como salga y se ofrece ya completo, con el país a la vista. Da
 * igual en cuál casilla se escriba: un correo puesto donde va el número se guarda como correo, y al revés.
 */
import { codeOfCountry, emailDomain, isPersonalDomain, phoneCountry, phoneGuesses, waSame, type BootstrapDTO, type ContactAddressDTO, type MailBookDTO } from '@tiecoms/contracts';

export type Kind = ContactAddressDTO['channel'];
/** Lo que se puede guardar. `address`: el correo, o el número con su indicativo y solo dígitos. */
export interface Offer { channel: Kind; address: string }
/** `lacks`: por qué todavía no se puede guardar nada. `name`: parece un nombre, y se busca en mis contactos. */
export interface Offers { offers: Offer[]; lacks: 'digits' | 'mail' | null; name: boolean }
/** De quién es lo que se guarda: alguien de chaggu (`id`) o, si no está, la dirección por la que se le conoce (`outside`) y lo que ya se le sabe. */
export interface Owner { id: string | null; name: string; orgId: string | null; outside?: string; mails?: readonly string[]; phones?: readonly string[] }
export const isTheirs = (c: Pick<ContactAddressDTO, 'personId' | 'outside'>, p: Pick<Owner, 'id' | 'outside'>) => (p.outside ? c.outside === p.outside : !!p.id && c.personId === p.id);
const FULL = /^[^\s@]+@[^\s@]+\.[^\s@.]{2,}$/, NONE: Offers = { offers: [], lacks: null, name: false };
const phone = (address: string): Offer => ({ channel: 'whatsapp', address }), mail = (address: string): Offer => ({ channel: 'mail', address });

export function offersOf(raw: string, kind: Kind, { codes = [], domains = [] }: { codes?: readonly string[]; domains?: readonly string[] } = {}): Offers {
  const text = raw.trim();
  if (!text) return NONE;
  // El enlace que da WhatsApp al compartir un número.
  const link = /wa\.me\/\+?(\d{8,15})/i.exec(text);
  if (link) return { ...NONE, offers: [phone(link[1]!)] };
  if (text.includes('@')) {
    // También como se copia de un correo: «Ana Torres <ana@norte.com>,».
    const word = text.split(/[\s<>()[\],;:"']+/).find((w) => w.includes('@'))?.replace(/\.+$/, '').toLowerCase() ?? '', [who, at = ''] = word.split('@');
    if (FULL.test(word)) return { ...NONE, offers: [mail(word)] };
    const fit = who ? domains.filter((x) => x.startsWith(at)) : [];
    return { ...NONE, offers: fit.map((x) => mail(`${who}@${x}`)), lacks: fit.length ? null : 'mail' };
  }
  if (/^[+\d\s().\-–/]+$/.test(text) && /\d/.test(text)) {
    const fit = phoneGuesses(text, codes);
    return { ...NONE, offers: fit.map(phone), lacks: fit.length ? null : 'digits' };
  }
  if (kind === 'whatsapp') return { ...NONE, name: true };
  // En la casilla del correo, lo de antes de la arroba: se completa con el de su empresa.
  const who = text.toLowerCase(), fit = /^[a-z0-9][a-z0-9._%+-]+$/.test(who) ? domains : [];
  return { ...NONE, offers: fit.map((x) => mail(`${who}@${x}`)), lacks: fit.length ? null : 'mail' };
}

/**
 * Los números con que alguien firma sus correos y todavía no tiene en su ficha. `offer`: es un celular y se sabe de qué país, así que se
 * guarda de un toque. Uno fijo, uno con extensión o uno que cabe en dos países solo se copia: guardar el que no es se nota tarde.
 */
export function signPhones(raw: readonly string[], codes: readonly string[], have: readonly string[]): { text: string; offer: Offer | null }[] {
  const has = new Set(have.flatMap(waSame)), out = new Map<string, { text: string; offer: Offer | null }>();
  for (const text of raw) {
    const { offers } = offersOf(text, 'whatsapp', { codes }), one = offers.length === 1 ? offers[0]! : null;
    if (offers.some((o) => waSame(o.address).some((x) => has.has(x)))) continue;
    // En Colombia los fijos (60…) también caben, porque muchas empresas tienen ahí su WhatsApp. De una firma no se sabe.
    out.set(one?.address ?? text, { text, offer: one && phoneCountry(one.address) && !/^5760/.test(one.address) ? one : null });
  }
  return [...out.values()];
}

/** Lo más repetido primero, sin repetir. */
const ranked = (list: readonly (string | null | undefined)[]) => { const n = new Map<string, number>(); for (const x of list) if (x) n.set(x, (n.get(x) ?? 0) + 1); return [...n].sort((a, b) => b[1] - a[1]).map(([x]) => x); };
/** De qué país es probable que sea su número y cómo terminan los correos de su empresa. `mine`: mis números. */
export function likely(d: BootstrapDTO, book: MailBookDTO | null, p: Pick<Owner, 'id' | 'orgId' | 'mails' | 'phones'>, mine: readonly (string | null | undefined)[] = []): { codes: string[]; domains: string[] } {
  const org = d.organizations.find((o) => o.id === p.orgId && !o.personId), mates = org ? d.people.filter((x) => x.orgId === org.id) : [], ids = new Set<string | null>([p.id, ...mates.map((x) => x.id)]);
  const own = [org?.verifiedDomain, org?.mailDomain].filter((x) => !!x), saved = (book?.contacts ?? []).filter((c) => c.personId && ids.has(c.personId)), code = (x: string | null | undefined) => phoneCountry((x ?? '').replace(/\D/g, ''))?.code;
  const theirs = [...(p.mails ?? []), ...saved.filter((c) => c.channel === 'mail').map((c) => c.address)].map(emailDomain).filter((x) => !isPersonalDomain(x)), domains = [...new Set([...own, ...ranked(theirs)])] as string[];
  return {
    // Primero lo que se sabe de su gente; después el país de su dominio (norte.pe) y, al final, el mío.
    codes: [...new Set([...(p.phones ?? []).map(code), ...ranked([...saved.filter((c) => c.channel === 'whatsapp').map((c) => code(c.address)), ...mates.map((x) => code(x.phone))]), ...domains.map((x) => codeOfCountry(x.split('.').at(-1)!)), ...mine.map(code)].filter((x) => !!x))] as string[],
    domains: domains.slice(0, 2),
  };
}
