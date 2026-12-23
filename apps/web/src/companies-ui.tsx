import { Fragment, useMemo, type CSSProperties, type ReactNode } from 'react';
import type { BootstrapDTO, CommunityInfoDTO, ConversationDTO, OrganizationDTO } from '@tiecoms/contracts';
import { groupColorIndex } from '@tiecoms/client-core';
import { apiUrl, useClient } from './app-client.ts';
import { internalPath } from './app-links.ts';
import { briefCompany, companiesIn, companyInk, companyTint, myCompany, shortCompany, textOn, type Company } from './companies.ts';
import { t, tn } from './i18n.ts';
import { Icon } from './icons.tsx';
import { isPrivateHere } from './groups-home.ts';
import { openCompany } from './later.tsx';
import type { MenuItem } from './menu.tsx';
import { keyOf, type GroupCard, type WithWho } from './places.ts';
import { navigate } from './router.ts';
import { communityPath } from './screens/CommunityBits.tsx';
import './companies.css';

/**
 * Cómo se ve con quién es un grupo (CH125). Una sola idea en toda la app: el logo es de la otra empresa; el # de color
 * es un grupo de mi gente. Con dos o más empresas van sus logos juntos, y con foto, la foto y el logo en la esquina.
 */
const photo = (url: string) => (url.startsWith('/api/') ? apiUrl(url) : url);
/** El color de la empresa para escribir su nombre: uno en claro y otro en oscuro (companies.css). */
export const inkOf = (co: Company): CSSProperties | undefined => { if (!co.org) return undefined; const ink = companyInk(co.org); return { '--co': ink.light, '--co-dark': ink.dark } as CSSProperties; };
/** Su color como fondo de un encabezado (groups.css), también en claro y en oscuro. */
export const tintOf = (co: Pick<Company, 'org'>): CSSProperties | undefined => { if (!co.org) return undefined; const tint = companyTint(co.org); return { '--tint': tint.light, '--tint-dark': tint.dark } as CSSProperties; };

export function CompanyLogo({ co, size, radius }: { co: Company; size: number; radius?: number }) {
  const style: CSSProperties = { width: size, height: size, fontSize: Math.round(size * .38), borderRadius: radius ?? Math.round(size * .28) };
  if (co.org?.logoUrl) return <img className="co-logo" src={photo(co.org.logoUrl)} alt="" loading="lazy" draggable={false} style={style} />;
  if (co.org) return <span className="co-logo" style={{ ...style, background: co.org.colorBg, color: co.org.colorFg }} aria-hidden>{co.org.mark}</span>;
  return <span className="co-logo is-pending" style={style} aria-hidden>{co.name.slice(0, 1).toUpperCase()}</span>;
}

/** Una empresa nombrada en una pantalla: su logo y su nombre, y al tocarla, su perfil. */
export function CompanyButton({ org, size = 22, onOpen, ...rest }: { org: OrganizationDTO; size?: number; onOpen?: () => void; 'data-close-header'?: boolean }) {
  return <button type="button" className="co-go co-named" title={t('co.view', { name: org.name })} onClick={() => { onOpen?.(); openCompany(`org:${org.id}`); }} {...rest}><CompanyLogo co={{ key: '', name: org.name, org, pending: false, people: 0 }} size={size} /><b className="ellipsis">{org.name}</b></button>;
}

/** Varias empresas en el espacio de un logo: dos en diagonal; de tres en adelante, en cuadrícula con «+N». */
export function CompanyStack({ list, size }: { list: readonly Company[]; size: number }) {
  if (list.length === 2) {
    const each = Math.round(size * .66);
    return <span className="co-duo" style={{ width: size, height: size }}>{list.map((x) => <span key={x.key}><CompanyLogo co={x} size={each} /></span>)}</span>;
  }
  const each = Math.floor((size - 2) / 2), extra = list.length > 4 ? list.length - 3 : 0;
  return (
    <span className="co-grid" style={{ width: size, height: size, gridTemplateColumns: `${each}px ${each}px` }}>
      {list.slice(0, extra ? 3 : 4).map((x) => <CompanyLogo key={x.key} co={x} size={each} radius={Math.round(each * .3)} />)}
      {extra > 0 && <span className="co-more" style={{ height: each, fontSize: Math.round(each * .5) }} aria-hidden>+{extra}</span>}
    </span>
  );
}

/** La cara de una comunidad: su foto, su emoji o la primera letra, sobre su color. Redonda: lo cuadrado es de una empresa. */
export const COMMUNITY_COLORS = ['#2F6FDB', '#1A7F51', '#7C4DDB', '#0A7C87', '#B83280', '#C2410C', '#4C51BF', '#C53030'] as const;
/** Sin color elegido, uno fijo según su id: la misma comunidad se ve igual en todas partes. */
export const communityColor = (id: string, color?: string | null) => color ?? COMMUNITY_COLORS[groupColorIndex(id) % COMMUNITY_COLORS.length]!;
/** Su color en suave: el emoji se ve igual de bien en cualquier tono, claro u oscuro. */
export const communityTint = (id: string, color?: string | null): CSSProperties => { const c = communityColor(id, color); return { background: `color-mix(in srgb, ${c} 22%, #fff)`, color: companyInk({ colorBg: c, colorFg: c }).light, boxShadow: `inset 0 0 0 1.5px color-mix(in srgb, ${c} 55%, #fff)` }; };
export function CommunityFace({ id, name, info, size }: { id: string; name: string; info: Pick<CommunityInfoDTO, 'photoUrl' | 'icon' | 'color'>; size: number }) {
  const style: CSSProperties = { width: size, height: size, borderRadius: 99 }, color = communityColor(id, info.color);
  if (info.photoUrl) return <img className="co-logo" src={photo(info.photoUrl)} alt="" loading="lazy" draggable={false} style={style} />;
  if (info.icon) return <span className="co-logo" style={{ ...style, ...communityTint(id, info.color), fontSize: Math.round(size * .54) }} aria-hidden>{info.icon}</span>;
  return <span className="co-logo" style={{ ...style, background: color, color: textOn(color), fontSize: Math.round(size * .44) }} aria-hidden>{name.trim().slice(0, 1).toUpperCase()}</span>;
}
const PLACES = { personas: 'cm.people', empresas: 'sw.firms', anonimo: 'cm.tabAnon', tablero: 'cm.tabBoards', tienda: 'cm.tabStore' } as const;
/**
 * Un enlace a una comunidad mía, en corto: su cara y «Red de Registro · Tienda» en vez de una dirección de tres renglones.
 * null si no es de una comunidad; de una que no conozco se ve la dirección, que es lo único que sé de ella.
 */
export function communityOfLink(href: string): { id: string; place: keyof typeof PLACES | null } | null {
  const m = /^\/comunidad\/([\w-]+)(?:\/(personas|empresas|anonimo|tablero|tienda))?/.exec(internalPath(href) ?? '');
  return m ? { id: m[1]!, place: (m[2] as keyof typeof PLACES | undefined) ?? null } : null;
}
export function CommunityLink({ href, to }: { href: string; to: NonNullable<ReturnType<typeof communityOfLink>> }) {
  const ws = useClient((s) => s.data?.workspaces.find((w) => w.id === to.id));
  if (!ws?.community) return href;
  return <span className="co-link" title={href}><CommunityFace id={ws.id} name={ws.name} info={ws.community} size={18} />{ws.name}{to.place && ` · ${t(PLACES[to.place])}`}</span>;
}
/** El nombre de una comunidad con su color, legible en claro y en oscuro. */
export const communityInk = (id: string, color?: string | null): CSSProperties => { const c = communityColor(id, color), ink = companyInk({ colorBg: c, colorFg: c }); return { '--co': ink.light, '--co-dark': ink.dark } as CSSProperties; };
export const communityHead = (id: string, color?: string | null): CSSProperties => { const c = communityColor(id, color), tint = companyTint({ colorBg: c, colorFg: c }); return { '--tint': tint.light, '--tint-dark': tint.dark } as CSSProperties; };

/** Un grupo de mi gente: # sobre el color que ese grupo ya tiene en la Agenda. */
export function OwnFace({ id, size }: { id: string; size: number }) {
  const i = groupColorIndex(id);
  return <span className="co-logo co-own" style={{ width: size, height: size, fontSize: Math.round(size * .5), borderRadius: Math.round(size * .28), background: `var(--gc-${i}-bg)`, color: `var(--gc-${i}-fg)` }}>#</span>;
}

/** Qué clase de grupo es cuando ya se sabe de quién: avisos, privado (o solo de mi gente) o un # cualquiera. */
function signOf(c: ConversationDTO, card: GroupCard, size: number): ReactNode {
  if (c.id === card.ws.community?.announcementsId) return <Icon name="megaphone" size={size} />;
  return card.inside || isPrivateHere(c) ? <Icon name="lock" size={size} /> : '#';
}

/** En el perfil de una empresa, donde su nombre ya está arriba: el mismo # en su tono, o la foto del grupo. */
export function InsideFace({ c, card, size }: { c: ConversationDTO; card: GroupCard; size: number }) {
  const { ws, org } = card;
  const style: CSSProperties = { width: size, height: size, fontSize: Math.round(size * .5), borderRadius: Math.round(size * .28), ...(ws.community ? communityTint(ws.id, ws.community.color) : org ? { background: org.colorBg, color: org.colorFg } : {}) };
  if (c.avatarUrl) return <img className="co-logo" src={photo(c.avatarUrl)} alt="" loading="lazy" draggable={false} style={style} />;
  return <span className={`co-logo co-own ${org || ws.community ? '' : 'is-pending'}`} style={style}>{signOf(c, card, Math.round(size * .5))}</span>;
}

/** En la tarjeta de su empresa no se repite el logo: una seña pequeña y gris. Si hay alguien más adentro, su logo. */
export function RowGlyph({ c, card, size, within }: { c: ConversationDTO; card: GroupCard; size: number; within: string }) {
  if (c.avatarUrl) return <img className="co-logo" src={photo(c.avatarUrl)} alt="" loading="lazy" draggable={false} style={{ width: size, height: size, borderRadius: Math.round(size * .3) }} />;
  const rest = card.ws.community || card.inside ? [] : card.others.filter((x) => x.key !== within);
  if (rest.length > 1) return <CompanyStack list={rest} size={size} />;
  if (rest.length) return <CompanyLogo co={rest[0]!} size={size} />;
  return <span className="row-sign" style={{ width: size, height: size, fontSize: Math.round(size * .74) }}>{signOf(c, card, Math.round(size * .66))}</span>;
}

/** La cara de un grupo según con quién es. */
export function GroupFace({ c, card, size }: { c: ConversationDTO; card: GroupCard; size: number }) {
  const { others, ws } = card, corner = Math.max(14, Math.round(size * .44));
  const badge = (body: ReactNode, title: string, kind = '') => <span className={`co-badge ${kind}`} title={title} style={{ width: corner, height: corner }}>{body}</span>;
  const lock = badge(<Icon name="lock" size={Math.round(corner * .62)} />, t('inbox.internal'), 'is-lock');
  const small = (co: Company) => badge(<CompanyLogo co={co} size={corner} radius={Math.round(corner * .32)} />, co.name);
  const many = badge(<b>+{others.length}</b>, others.map((x) => x.name).join(', '), 'is-many');
  const face = (body: ReactNode, mark?: ReactNode) => <span className="co-face" style={{ width: size, height: size }}>{body}{mark}</span>;
  const from = others.length === 1 ? small(others[0]!) : others.length > 1 ? many : null;
  if (c.avatarUrl) return face(<img className="co-logo" src={photo(c.avatarUrl)} alt="" loading="lazy" draggable={false} style={{ width: size, height: size, borderRadius: Math.round(size * .28) }} />,
    card.inside ? lock : ws.community ? badge(<CommunityFace id={ws.id} name={ws.name} info={ws.community} size={corner} />, ws.name) : from);
  if (ws.community) return face(<CommunityFace id={ws.id} name={ws.name} info={ws.community} size={size} />, c.id === ws.community.announcementsId ? badge(<Icon name="megaphone" size={Math.round(corner * .64)} />, t('cm.announcements'), 'is-lock') : undefined);
  if (card.inside) return face(<CompanyLogo co={{ key: '', name: card.company, org: card.org, pending: card.pending, people: 0 }} size={size} />, lock);
  if (others.length > 1) return face(<CompanyStack list={others} size={size} />);
  // Un grupo de mi casa con alguien de fuera sigue siendo de mi casa: su #, con el logo de quien viene.
  if (card.own || !others.length) return face(<OwnFace id={c.id} size={size} />, card.own ? from : undefined);
  return face(<CompanyLogo co={others[0]!} size={size} />);
}

/** El nombre de cada empresa con su color. En una lista, corto; en el encabezado del chat, completo. `tap`: se puede tocar (name-tap.ts). */
export function WhoText({ who, full = false, tap = false }: { who: WithWho; full?: boolean; tap?: boolean }) {
  const go = (key: string | undefined, name: string) => (tap && key ? { 'data-who': key, title: t(who.community ? 'co.viewCommunity' : 'co.view', { name }) } : {});
  if (who.community) return <b className="co-ink" style={communityInk(who.community.id, who.community.color)} {...go(`community:${who.community.id}`, who.title)}>{who.text}</b>;
  if (who.only) return <span className="co-cut">{t('co.onlyMine', { org: who.text })}</span>;
  // Que es interno no se recorta nunca: es lo que evita escribirle al cliente lo que no es para él.
  if (!who.parts.length) return <>{who.inside && <Icon name="lock" size={12} />}<span className="co-cut" {...go(who.key, who.title)}>{who.text}</span>{who.inside && <i>· {t('co.inside')}</i>}</>;
  const name = full ? (x: Company) => x.name : who.parts.length + who.more > 1 ? (x: Company) => briefCompany(x.name) : (x: Company) => shortCompany(x.name);
  return <>{who.parts.map((x, i) => <Fragment key={x.key}>{(i > 0 || who.plus) && <i>+</i>}<b className="co-ink" style={inkOf(x)} {...go(x.key, x.name)}>{name(x)}</b></Fragment>)}{who.more > 0 && <i>+ {who.more}</i>}</>;
}

/** Lo que abre el nombre de una empresa (su perfil) o el de una comunidad (su página). `from`: el chat donde se tocó. */
export const openWho = (key: string, from?: string) => (key.startsWith('community:') ? navigate(communityPath(key.slice(10))) : openCompany(key, from));
/** Lo mismo, en el menú de un chat: ahí se llega también con el teclado y con lector de pantalla. */
export function whoItems(d: BootstrapDTO, c: ConversationDTO, card?: GroupCard): MenuItem[] {
  const item = (key: string, label: string): MenuItem => ({ label, icon: '🏢', onSelect: () => openWho(key, c.id) });
  if (card?.ws.community) return [item(`community:${card.ws.id}`, t('co.viewCommunity', { name: card.ws.name }))];
  if (card?.inside) return [item(keyOf(card), t('co.view', { name: shortCompany(card.company) }))];
  return (card?.others ?? companiesIn(d, c)).slice(0, 4).map((x) => item(x.key, t('co.view', { name: shortCompany(x.name) })));
}

/** Bajo el nombre del chat abierto: con quién es, escrito completo, y cada nombre abre lo suyo. Es lo último que se mira antes de enviar. */
export function ChatWith({ d, c, card }: { d: BootstrapDTO; c: ConversationDTO; card?: GroupCard }) {
  const others = useMemo(() => card?.others ?? companiesIn(d, c), [d, c, card]);
  const names = (list: readonly Company[]) => list.map((x, i) => <span key={x.key}>{i > 0 && (i === list.length - 1 ? t('co.and') : ', ')}<button type="button" className="co-go co-ink" style={inkOf(x)} title={t('co.view', { name: x.name })} onClick={() => openWho(x.key)}>{others.length > 1 ? shortCompany(x.name) : x.name}</button></span>);
  if (card?.inside) return <span className="co-with is-inside" title={t('co.insideHint', { name: card.company })}><Icon name="lock" size={12} /> {onlyMine(d)} · <button type="button" className="co-go" title={t('co.view', { name: card.company })} onClick={() => openWho(keyOf(card))}>{t('co.about', { name: card.company })}</button></span>;
  if (card?.ws.community) return <span className="co-with">{t('cm.kind')} · <button type="button" className="co-go co-ink" style={communityInk(card.ws.id, card.ws.community.color)} title={t('co.viewCommunity', { name: card.ws.name })} onClick={() => openWho(`community:${card.ws.id}`)}>{card.ws.name}</button>{others.length > 0 && <> · {tn(others.length + 1, 'co.count', 'co.counts')}</>}</span>;
  if (!others.length) return <span className="co-with">{onlyMine(d)}</span>;
  const nobody = others.length === 1 && !others[0]!.people;
  return (
    <span className="co-with" title={others.map((x) => (x.people ? `${x.name}: ${tn(x.people, 'n.participant', 'n.participants')}` : x.name)).join('\n')}>
      {t('co.with')} {others.length > 3 ? <>{names(others.slice(0, 2))} {t('co.andMore', { n: others.length - 2 })}</> : names(others)}{nobody && <i> · {t('co.nobodyYet')}</i>}
    </span>
  );
}
const onlyMine = (d: BootstrapDTO) => { const org = myCompany(d); return org ? t('co.onlyMine', { org: org.name }) : t('co.yours'); };
