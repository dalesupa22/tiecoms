import { briefCompany, companyNames, shortCompany, type BootstrapDTO, type ConversationDTO, type OrganizationDTO, type WorkspaceDTO } from '@tiecoms/contracts';

/**
 * Con qué empresas es un chat (CH125 · mismas reglas en web e iOS, Companies.swift; docs/GRUPOS.md).
 *
 * Sale de quiénes están adentro, no de en qué espacio se creó: si a un grupo con Los Andes entra alguien de Rosario, es
 * un grupo con las dos. Mi empresa no se cuenta (se da por hecha) ni los agentes. Si de la otra empresa aún no entra
 * nadie, vale la de la relación, con `people: 0`.
 */
export interface Company { key: string; name: string; org: OrganizationDTO | null; pending: boolean; people: number }

type Source = Pick<BootstrapDTO, 'me' | 'people' | 'organizations' | 'workspaces'>;
/** Mi empresa. null: entré a mi nombre, y mi espacio propio no es una empresa. */
export const myCompany = (d: Pick<BootstrapDTO, 'me' | 'organizations'>): OrganizationDTO | null => {
  const mine = d.organizations.filter((o) => o.myRole && !o.personId);
  return mine.find((o) => o.id === d.me.primaryOrgId) ?? mine[0] ?? null;
};

export interface CompanyIndex { mine: ReadonlySet<string>; of: (c: ConversationDTO) => Company[] }

function build(d: Source): CompanyIndex {
  const orgs = new Map(d.organizations.map((o) => [o.id, o])), spaces = new Map(d.workspaces.map((w) => [w.id, w]));
  const orgOf = new Map(d.people.filter((p) => p.kind !== 'agent').map((p) => [p.id, p.orgId]));
  const mine = new Set(d.organizations.filter((o) => o.myRole).map((o) => o.id));
  const company = (id: string, people: number): Company[] => { const org = orgs.get(id); return org ? [{ key: `org:${id}`, name: org.name, org, pending: false, people: org.personId ? 1 : people }] : []; };
  /** La otra parte de un espacio. `only`: es la única, así que sus grupos son con ella aunque aún no haya entrado nadie. */
  const relation = (w: WorkspaceDTO): { co: Company | undefined; only: boolean } => {
    const others = w.myRole === 'guest' ? [w.owningOrgId] : w.organizationIds.filter((x) => !mine.has(x));
    const id = others.find((x) => !mine.has(x));
    if (id) return { co: company(id, 0)[0], only: others.length === 1 };
    return { co: w.counterpartName ? { key: `pending:${w.counterpartName.toLowerCase()}`, name: w.counterpartName, org: null, pending: true, people: 0 } : undefined, only: false };
  };
  return {
    mine,
    of: (c) => {
      // El canal propio de una relación habla de la otra empresa, pero nadie de ella está adentro.
      if (c.kind === 'internal') return [];
      const count = new Map<string, number>();
      for (const m of c.memberIds) { const o = orgOf.get(m); if (o && !mine.has(o)) count.set(o, (count.get(o) ?? 0) + 1); }
      const w = c.workspaceId ? spaces.get(c.workspaceId) : undefined;
      const { co: first, only } = w && !w.community ? relation(w) : { co: undefined, only: false };
      const list = [...count].flatMap(([id, n]) => company(id, n));
      // Una relación pendiente se queda con el nombre que alguien escribió: solo vale mientras no haya nadie de fuera.
      if (first && (!list.length || (only && !list.some((x) => x.key === first.key)))) list.push(first);
      return list.sort((a, b) => Number(b.key === first?.key) - Number(a.key === first?.key) || b.people - a.people || a.name.localeCompare(b.name));
    },
  };
}
let last: { d: Source; index: CompanyIndex } | null = null;
/** El mismo índice mientras no cambien personas, empresas ni espacios (un mensaje nuevo no lo rehace). */
export function companyIndex(d: Source): CompanyIndex {
  if (!last || last.d.people !== d.people || last.d.organizations !== d.organizations || last.d.workspaces !== d.workspaces) last = { d, index: build(d) };
  return last.index;
}
export const companiesIn = (d: Source, c: ConversationDTO) => companyIndex(d).of(c);

// ---------- Cómo se escribe ----------
export { briefCompany, shortCompany };
/** «U. de los Andes», «Los Andes + Rosario» o «Los Andes + 3». */
export const companiesShort = (list: readonly Company[]) => companyNames(list.map((x) => x.name));

// ---------- Su color como texto ----------
const channel = (hex: string, i: number) => parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16);
const light = (rgb: number[]) => { const [r, g, b] = rgb.map((v) => { const x = v / 255; return x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4; }); return .2126 * r! + .7152 * g! + .0722 * b!; };
const contrast = (a: number[], b: number[]) => { const [x, y] = [light(a), light(b)].sort((p, q) => q - p); return (x! + .05) / (y! + .05); };
/** Los fondos donde se escribe: el más oscuro del tema claro y el más claro del tema oscuro. */
const ON = { light: [224, 218, 206], dark: [42, 39, 36] };
const inks = new Map<string, { light: string; dark: string }>();
/**
 * El tono de la empresa que se deja leer (≥ 4,5) en claro y en oscuro: entre su fondo y su letra, el más vivo que
 * cumpla. Los colores de una empresa son un fondo suave con letra casi negra; su letra sola parecería gris.
 */
export function companyInk(org: Pick<OrganizationDTO, 'colorBg' | 'colorFg'>): { light: string; dark: string } {
  const key = `${org.colorBg}${org.colorFg}`;
  const known = inks.get(key);
  if (known) return known;
  if (!/^#[0-9a-f]{6}#[0-9a-f]{6}$/i.test(key)) return { light: 'var(--ink-2)', dark: 'var(--ink-2)' };
  const ends = [org.colorBg, org.colorFg].map((h) => [0, 1, 2].map((i) => channel(h, i))).sort((a, b) => light(b) - light(a));
  const pick = (from: number[], to: number[], on: number[], limit: number[]) => {
    for (let s = 0; s <= 20; s++) { const rgb = from.map((v, i) => Math.round(v + (to[i]! - v) * s / 20)); if (contrast(rgb, on) >= 4.6) return rgb; }
    // Ni su tono más oscuro (o más claro) alcanza: se sigue hacia el negro o el blanco.
    for (let s = 1; s <= 20; s++) { const rgb = to.map((v, i) => Math.round(v + (limit[i]! - v) * s / 20)); if (contrast(rgb, on) >= 4.6) return rgb; }
    return limit;
  };
  const css = (rgb: number[]) => `rgb(${rgb.join(' ')})`;
  const out = { light: css(pick(ends[0]!, ends[1]!, ON.light, [0, 0, 0])), dark: css(pick(ends[1]!, ends[0]!, ON.dark, [255, 255, 255])) };
  inks.set(key, out);
  return out;
}

/** La tarjeta en cada tema (--card), que es sobre lo que se pinta el tono. */
const CARD = { light: [251, 249, 244], dark: [31, 29, 27] };
const tints = new Map<string, { light: string; dark: string }>();
/**
 * El color de la empresa como fondo de su encabezado: suave, y siempre con la misma claridad para que encima se lea el
 * texto de la app (≥ 4,5 con --ink-2). Una marca de color fuerte se aclara más que una de tono pastel.
 */
export function companyTint(org: Pick<OrganizationDTO, 'colorBg' | 'colorFg'>): { light: string; dark: string } {
  const key = `${org.colorBg}${org.colorFg}`;
  const known = tints.get(key);
  if (known) return known;
  if (!/^#[0-9a-f]{6}#[0-9a-f]{6}$/i.test(key)) return { light: 'var(--paper-3)', dark: 'var(--paper-3)' };
  const [soft, deep] = [org.colorBg, org.colorFg].map((h) => [0, 1, 2].map((i) => channel(h, i))).sort((a, b) => light(b) - light(a));
  // Un blanco o un negro no dicen de quién es: se usa el otro color de la pareja.
  const vivid = (rgb: number[]) => Math.max(...rgb) - Math.min(...rgb) >= 20;
  const mix = (from: number[], card: number[], top: number, ok: (x: number) => boolean) => {
    for (let p = top; p > .04; p -= .02) { const rgb = from.map((v, i) => Math.round(v * p + card[i]! * (1 - p))); if (ok(light(rgb))) return `rgb(${rgb.join(' ')})`; }
    return `rgb(${card.join(' ')})`;
  };
  const out = { light: mix(vivid(soft!) ? soft! : deep!, CARD.light, .72, (x) => x >= .7), dark: mix(vivid(deep!) ? deep! : soft!, CARD.dark, .8, (x) => x <= .06) };
  tints.set(key, out);
  return out;
}

/** Blanco o casi negro, lo que mejor se lea sobre un color sólido (la cara de una comunidad o de un alias). */
export const textOn = (hex: string) => { const rgb = [0, 1, 2].map((i) => channel(hex, i)); return contrast(rgb, [255, 255, 255]) >= 3.4 ? '#ffffff' : '#1b1917'; };
