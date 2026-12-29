import { useMinuteClock } from './minute-clock.ts';
import { asset } from './router.ts';
import { createContext, useContext, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { ANON_USER_ID, briefCompany, stripChatFormat, type AnonAliasDTO, type BootstrapDTO, type ConversationDTO, type OrganizationDTO, type PersonDTO } from '@tiecoms/contracts';
import { aliasName } from './anon.ts';
import { AliasFace } from './alias-ui.tsx';
import { historicalPerson } from './historical-author.ts';
import { attachmentSummaryText, locale, systemText, t } from './i18n.ts';
import { apiUrl } from './app-client.ts';
import { companyLine, companyOf } from './quick-search.ts';
import { Icon } from './icons.tsx';
import { InDialog, OverPage } from './overlay-host.tsx';

export function initials(name: string) {
  // Solo palabras que empiezan con letra o número: «Laura (cliente)» → LC, no «L(».
  const parts = name.trim().split(/\s+/).map((w) => w.replace(/^[^\p{L}\p{N}]+/u, '')).filter(Boolean);
  return ((parts[0]?.[0] ?? '') + (parts.length > 1 ? parts[parts.length - 1]![0] : '')).toUpperCase() || '?';
}

export function OrgMark({ org, size = 26 }: { org?: OrganizationDTO | null; size?: number }) {
  if (!org) return <span className="mark" style={{ width: size, height: size, background: 'var(--surface)', color: 'var(--ink-2)', fontSize: size * 0.42, border: '1px solid var(--line)' }}>◦</span>;
  if (org.logoUrl) return <img className="mark" src={org.logoUrl.startsWith('/api/') ? apiUrl(org.logoUrl) : org.logoUrl} alt="" title={org.name} loading="lazy" draggable={false} style={{ width: size, height: size, objectFit: 'cover' }} />;
  return <span className="mark" title={org.name} style={{ width: size, height: size, background: org.colorBg, color: org.colorFg, fontSize: size * 0.4 }}>{org.mark}</span>;
}

/**
 * Color estable por persona (el mismo en web, iOS y Android): FNV-1a de 32 bits sobre
 * el id en minúsculas (caracteres ASCII), módulo 8. Paleta accesible con texto blanco, sin naranja
 * (el naranja es de la marca y de mis mensajes).
 */
// Todos cumplen AA (≥ 4.5:1) con texto blanco.
export const PERSON_COLORS = ['#2F6FDB', '#1A7F51', '#7C4DDB', '#0A7C87', '#B83280', '#4C51BF', '#52606D', '#C53030'] as const;

function personIndex(id: string): number {
  let h = 0x811c9dc5;
  for (const ch of id.toLowerCase()) { h ^= ch.charCodeAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
  return h % PERSON_COLORS.length;
}
export function personColor(id: string | null | undefined): string {
  if (!id) return '#8a8177';
  return PERSON_COLORS[personIndex(id)]!;
}
/** El color de la persona como texto (nombre en el chat, menciones): igual en claro; más claro en oscuro para AA (--pc-N). */
export function personInk(id: string | null | undefined): string {
  return id ? `var(--pc-${personIndex(id)})` : 'var(--muted)';
}

/** gg, el asistente: participante bot con id fijo (docs/GG-CHAT.md). */
export const GG_ID = '0a9a9a9a-0000-4000-8000-000000000066';
/** En un directo, la otra persona; en «Tú» (directo contigo mismo), tú. */
export const directOtherId = (d: BootstrapDTO, c: ConversationDTO) => c.memberIds.find((m) => m !== d.me.id) ?? d.me.id;
export const isSelfChat = (d: BootstrapDTO, c: ConversationDTO) => c.kind === 'direct' && c.memberIds.every((m) => m === d.me.id);
export const isGgChat = (c: ConversationDTO) => c.kind === 'direct' && c.memberIds.includes(GG_ID);

export function Avatar({ person, org, size = 34 }: { person?: Author | null; org?: OrganizationDTO | null; size?: number }) {
  useMinuteClock();
  const availability = person?.availability;
  const mode = availability?.until && Date.parse(availability.until) <= Date.now() ? null : availability?.mode;
  const en = locale().startsWith('en');
  const states: Record<string, [string, string]> = { available: ['🟢', en ? 'Available' : 'Disponible'], busy: ['🔴', en ? 'Busy' : 'Ocupado'], focus: ['🎯', en ? 'Focus' : 'Concentración'], dnd: ['🌙', en ? 'Do not disturb' : 'No molestar'], rest: ['🛌', en ? 'Rest' : 'Descanso'] };
  // En una carita pequeña (las de un evento, el compositor) la marca tapaba las iniciales o la foto: ahí no va.
  const badge = mode && size >= 30 ? states[mode] : null;
  if (person?.alias) return <AliasFace a={person.alias} size={size} />;
  if (person?.id === GG_ID) return <span className="avatar gg-avatar" style={{ width: size, height: size }}><img src={asset('/gg-mark.svg')} alt="gg" draggable={false} /></span>;
  // Sin foto: iniciales sobre el color estable de la persona. Sin insignia de empresa: el nombre
  // de la empresa ya va escrito junto a la persona y la letra suelta («x») confundía.
  if (person?.kind === 'agent') return <AgentAvatar person={person} size={size} />;
  const bg = person ? personColor(person.id) : 'var(--paper-3)';
  const fg = person ? '#ffffff' : 'var(--ink-2)';
  return (
    <span className={person?.left ? 'avatar is-left' : 'avatar'} style={{ position: 'relative', overflow: 'visible', width: size, height: size, background: bg, color: fg, fontSize: size * 0.36 }}>
      {person?.avatarUrl
        ? <img src={apiUrl(person.avatarUrl)} alt="" loading="lazy" draggable={false} style={{ width: '100%', height: '100%', borderRadius: 'inherit', objectFit: 'cover' }} />
        : initials(person?.name ?? '?')}
      {badge && <span className="availability-badge" role="img" title={badge[1]} aria-label={badge[1]}>{badge[0]}</span>}
    </span>
  );
}

/** Robotcito de los agentes de IA (kind='agent'): mismo dibujo en todos los tamaños. */
export function RobotGlyph({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M12 3.2v2.6" /><circle cx="12" cy="2.6" r="1" fill="currentColor" stroke="none" />
      <rect x="4.5" y="6.5" width="15" height="11.5" rx="4" />
      <circle cx="9.3" cy="12" r="1.35" fill="currentColor" stroke="none" /><circle cx="14.7" cy="12" r="1.35" fill="currentColor" stroke="none" />
      <path d="M10 15.3h4" /><path d="M2.5 11v3M21.5 11v3" />
    </svg>
  );
}

/** Agente de IA: cuadro con degradado y robot; con foto propia, el robot va de insignia en la esquina. */
function AgentAvatar({ person, size }: { person: PersonDTO; size: number }) {
  const en = locale().startsWith('en');
  const label = en ? 'AI agent' : 'Agente de IA';
  return (
    <span className="avatar agent-avatar" title={`${person.name} · ${label}`} style={{ width: size, height: size, borderRadius: Math.round(size * 0.3) }}>
      {person.avatarUrl
        ? <img src={apiUrl(person.avatarUrl)} alt="" loading="lazy" draggable={false} style={{ width: '100%', height: '100%', borderRadius: 'inherit', objectFit: 'cover' }} />
        : <RobotGlyph size={Math.round(size * 0.62)} />}
      {person.avatarUrl && size >= 22 && <span className="agent-badge" role="img" aria-label={label}><RobotGlyph size={10} /></span>}
    </span>
  );
}

/** Foto de un grupo o chat; sin foto, el ícono de siempre (#, candado, ◆, 💬 lateral). */
export function ConvAvatar({ c, size = 22, fallback }: { c: ConversationDTO; size?: number; fallback?: ReactNode }) {
  if (c.avatarUrl) {
    return <img className="conv-avatar" src={apiUrl(c.avatarUrl)} alt="" width={size} height={size} loading="lazy" draggable={false}
      style={{ width: size, height: size, borderRadius: c.kind === 'multi' ? 99 : Math.round(size * 0.28), objectFit: 'cover', flex: 'none' }} />;
  }
  if (fallback) return <>{fallback}</>;
  if (c.deriveKind === 'side') return <SideIcon size={size} />;
  return <span className="hash">{c.parentId ? '⑂' : c.kind === 'internal' ? '◌' : c.level === 'directivo' ? '◆' : '#'}</span>;
}

/** Ícono de sidechat: globo de diálogo en el verde azulado de sidechats (tokens --side-ink / --side-bg, igual en iOS y Android). */
export function SideIcon({ size = 22 }: { size?: number }) {
  const g = Math.round(size * 0.6);
  return (
    <span className="side-ico" aria-hidden style={{ width: size, height: size, borderRadius: Math.round(size * 0.28) }}>
      <svg width={g} height={g} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M20 11.5a7.5 7.5 0 0 1-10.9 6.7L4 19.5l1.4-4.4A7.5 7.5 0 1 1 20 11.5z" />
      </svg>
    </span>
  );
}

/** «Volver» de una ficha a la que se llegó desde otra (actions.tsx). */
export const DialogBack = createContext<(() => void) | null>(null);
/** Los diálogos abiertos, el de encima al final: Esc cierra solo ese. `home`: quién tenía el foco antes de abrirlo y, si ya no está, quién antes. */
const openModals: { home: HTMLElement[]; leave: () => void }[] = [];
/** Lo mismo que tocar «‹» o «×» en el diálogo de encima. false: no hay ninguno. */
export const leaveTop = () => { const top = openModals.at(-1); top?.leave(); return !!top; };
const STOPS = 'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [contenteditable="true"], [tabindex="0"]';

export function Modal({ title, onClose, children, className = '', actions, ask }: { title: string; onClose: () => void; children: ReactNode; className?: string; /** Botones junto a la «×». */ actions?: ReactNode; /** Con algo sin guardar pregunta antes de cerrar (unsaved.ts). */ ask?: (go: () => void) => void }) {
  const parent = useContext(DialogBack), box = useRef<HTMLDivElement>(null);
  const [me] = useState(() => ({ home: [document.activeElement, ...(openModals.at(-1)?.home ?? [])].filter((x): x is HTMLElement => x instanceof HTMLElement && x !== document.body), leave: () => leave.current() }));
  const out = (go: () => void) => () => (ask ? ask(go) : go());
  const close = out(onClose), back = parent && out(parent), leave = useRef(close);
  leave.current = back ?? close;
  useEffect(() => {
    openModals.push(me);
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented && openModals.at(-1) === me) { e.preventDefault(); me.leave(); } };
    window.addEventListener('keydown', k);
    // Con teclado o lector de pantalla se entra a la ventana, y al cerrarla se vuelve a donde se estaba.
    if (!box.current?.contains(document.activeElement)) box.current?.focus({ preventScroll: true });
    return () => {
      window.removeEventListener('keydown', k); openModals.splice(openModals.indexOf(me), 1);
      if (!document.activeElement || document.activeElement === document.body) me.home.find((x) => x.isConnected)?.focus({ preventScroll: true });
    };
  }, [me]);
  /** Tab da la vuelta adentro: lo de atrás está tapado. */
  const tab = (e: ReactKeyboardEvent) => {
    const el = box.current;
    if (e.key !== 'Tab' || e.defaultPrevented || !el?.contains(e.target as Node)) return;
    const stops = [...el.querySelectorAll<HTMLElement>(STOPS)].filter((x) => x.getClientRects().length), at = document.activeElement;
    const to = e.shiftKey ? (at === stops[0] || at === el ? stops.at(-1) : null) : at === stops.at(-1) ? stops[0] : null;
    if (to) { e.preventDefault(); to.focus(); }
  };
  return <OverPage>
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div ref={box} tabIndex={-1} className={`modal ${className}`} role="dialog" aria-modal="true" aria-label={title} onKeyDown={tab}>
        <div className="row modal-head">{back && <button type="button" className="icon-btn modal-back" onClick={back} aria-label={t('common.back')} title={t('common.back')}><Icon name="back" size={19} /></button>}
          <h3 className="grow">{title}</h3>{actions}<button type="button" className="icon-btn" onClick={close} aria-label={t('common.close')}><Icon name="close" size={18} /></button></div>
        <DialogBack.Provider value={null}><InDialog.Provider value>{children}</InDialog.Provider></DialogBack.Provider>
      </div>
    </div>
  </OverPage>;
}

// ---------- Selectores sobre el snapshot ----------
// Índices por id cacheados por arreglo: el cliente reemplaza los arreglos al cambiar (nunca los muta), así que el
// índice vive lo mismo que el arreglo. Estas búsquedas se hacen varias veces por mensaje en cada pintada.
const idIndexes = new WeakMap<readonly { id: string }[], Map<string, { id: string }>>();
export function indexById<T extends { id: string }>(list: readonly T[]): Map<string, T> {
  let m = idIndexes.get(list);
  if (!m) { m = new Map(list.map((x) => [x.id, x])); idIndexes.set(list, m); }
  return m as Map<string, T>;
}
// Hijos por conversación padre, calculado una vez por arreglo de conversaciones (se llama por cada mensaje pintado).
const childIndexes = new WeakMap<readonly ConversationDTO[], Map<string, ConversationDTO[]>>();
export function childrenByParent(list: readonly ConversationDTO[]) {
  let m = childIndexes.get(list);
  if (!m) {
    m = new Map();
    for (const c of list) if (c.parentId) { const arr = m.get(c.parentId); if (arr) arr.push(c); else m.set(c.parentId, [c]); }
    childIndexes.set(list, m);
  }
  return m;
}
export const orgById = (d: BootstrapDTO, id: string | null | undefined) => (id == null ? null : indexById(d.organizations).get(id) ?? null);
/** La cuenta «Anónimo» firma lo que cada quien escribe con su alias. No es nadie: no va en listas de personas. */
export const isNobody = (id: string) => id === ANON_USER_ID;
export const personById = (d: BootstrapDTO, id: string | null | undefined) => (id == null ? null : indexById(d.people).get(id) ?? null);
/**
 * Para mostrar a alguien en lo que ya se habló: también a quien su empresa le cerró la cuenta (CH140), que sigue teniendo nombre y cara.
 * Para ofrecer a alguien (sumar, mencionar, asignar) es `personById`: a esa persona ya no se le puede escribir.
 */
export const faceById = (d: BootstrapDTO, id: string | null | undefined) => personById(d, id) ?? (id == null || !d.former ? null : indexById(d.former).get(id) ?? null);

// ---------- Quién firma un mensaje ----------
export interface Signed { authorId: string; anon?: AnonAliasDTO | null; historicalAuthor?: unknown }
/** Con `alias`, su cara es la del alias: `Avatar` la dibuja en cualquier pantalla. */
export type Author = PersonDTO & { alias?: AnonAliasDTO };
/** Su alias si lo escribió en anónimo (CH125), quien figuraba en lo importado, o la persona. */
export function authorOf(d: BootstrapDTO, m: Signed): Author | null {
  if (m.anon) return { id: m.authorId, name: aliasName(m.anon), kind: 'agent', orgId: null, title: null, area: null, guest: false, guestUntil: null, alias: m.anon };
  return historicalPerson(m.historicalAuthor, m.authorId) ?? faceById(d, m.authorId);
}
/** En corto: el primer nombre de una persona y el alias completo («Zorro Azul» no es «Zorro»). */
export const authorShort = (d: BootstrapDTO, m: Signed) => (m.anon ? aliasName(m.anon) : authorOf(d, m)?.name.split(' ')[0] ?? '');
/** Todos los anónimos comparten cuenta: dos alias seguidos no son la misma persona. */
export const sameAuthor = (a: Signed, b: Signed) => a.authorId === b.authorId && a.anon?.key === b.anon?.key;

export function conversationTitle(d: BootstrapDTO, c: ConversationDTO) {
  if (c.kind === 'direct') {
    if (isSelfChat(d, c)) return t('self.title');
    const other = c.memberIds.find((m) => m !== d.me.id);
    return faceById(d, other)?.name ?? t('chat.aDirect');
  }
  if (c.kind === 'multi' && !c.name) {
    const names = c.memberIds.filter((m) => m !== d.me.id).map((m) => faceById(d, m)?.name.split(' ')[0]).filter(Boolean) as string[];
    return names.length > 3 ? `${names.slice(0, 3).join(', ')} ${t('chat.andMore', { n: names.length - 3 })}` : names.join(', ') || t('chat.groupChat');
  }
  // Nombres que crea el sistema por defecto se muestran en el idioma de quien lee.
  if (c.kind === 'internal' && c.name === 'Equipo interno') return t('conv.defaultInternal');
  if ((c.name === 'Avisos' || c.name === 'Announcements') && d.workspaces.some((w) => w.community?.announcementsId === c.id)) return t('cm.announcements');
  // Sidechats creados con el nombre anterior («Consulta · …»).
  if (c.deriveKind === 'side' && c.name?.startsWith('Consulta · ')) return t('side.defaultName', { excerpt: c.name.slice('Consulta · '.length) });
  return c.name ?? t('chat.aConversation');
}

/** «Ya no está en Andina Legal». */
export const goneFrom = (org: string | null | undefined) => (org ? t('left.from', { org: briefCompany(org) }) : t('left.short'));

export function conversationSubtitle(d: BootstrapDTO, c: ConversationDTO) {
  if (c.kind === 'direct') {
    const other = faceById(d, directOtherId(d, c));
    if (other?.left) return goneFrom(orgById(d, other.orgId)?.name);
    return other ? [other.title, orgById(d, other.orgId)?.name ?? (other.guest ? t('common.guest') : null)].filter(Boolean).join(' · ') : '';
  }
  if (c.kind === 'multi') {
    const orgs = [...new Set(c.memberIds.map((m) => orgById(d, personById(d, m)?.orgId)?.name).filter(Boolean))];
    return [c.deriveKind === 'side' ? `💬 ${t('side.kind')}` : t('chat.groupChat'), orgs.slice(0, 3).join(', ')].filter(Boolean).join(' · ');
  }
  // Grupos: la empresa primero (bajo el nombre, en gris), luego el espacio si no es el mismo nombre.
  const ws = d.workspaces.find((w) => w.id === c.workspaceId);
  const company = companyLine(d, c, conversationTitle(d, c));
  const fold = (x: string) => x.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
  const co = fold(companyOf(d, c) ?? '');
  // El espacio solo si aporta: no el de la casa de la empresa ni uno cuyo nombre ya trae la empresa.
  const wsName = ws && !ws.isOrgHome && !(co && fold(ws.name).includes(co)) ? ws.name : null;
  return [company, wsName, c.kind === 'internal' ? t('kind.internalShort') : c.level === 'directivo' ? t('kind.directivo') : null].filter(Boolean).join(' · ');
}

/** Empresa "contraparte" de un espacio desde mi punto de vista (para agrupar la barra lateral). */
export function counterpartOrg(d: BootstrapDTO, workspaceId: string) {
  const ws = d.workspaces.find((w) => w.id === workspaceId);
  if (!ws) return null;
  const mine = new Set(d.organizations.filter((o) => o.myRole).map((o) => o.id));
  const other = ws.organizationIds.find((id) => !mine.has(id));
  return orgById(d, other ?? ws.owningOrgId);
}

// Un formateador por idioma: crear uno por mensaje costaba más que pintar la hora.
let clock: { lang: string; fmt: Intl.DateTimeFormat } | null = null;
/** «6:38 p. m.». */
export function clockLabel(iso: string) {
  const lang = locale();
  if (clock?.lang !== lang) clock = { lang, fmt: new Intl.DateTimeFormat(lang, { hour: 'numeric', minute: '2-digit' }) };
  return clock!.fmt.format(new Date(iso));
}

const DAY = 86_400_000;
const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
/** Cuándo fue, como lo diría una persona: la hora si es de hoy, «Ayer», el día de esta semana y luego la fecha. */
export function timeLabel(iso: string | null, now = new Date()) {
  if (!iso) return '';
  const d = new Date(iso);
  const days = Math.round((midnight(now) - midnight(d)) / DAY);
  // «5:55 pm» y no «5:55 p. m.»: en una lista angosta, ese ancho es del nombre.
  if (days === 0) return clockLabel(iso).replace(/\s([ap])\.\s?m\.$/i, ' $1m');
  if (days === 1) return t('day.yesterday');
  if (days > 1 && days < 7) return d.toLocaleDateString(locale(), { weekday: 'long' });
  return d.toLocaleDateString(locale(), { day: 'numeric', month: 'short', ...(d.getFullYear() === now.getFullYear() ? {} : { year: '2-digit' }) });
}

export function dayLabel(iso: string) {
  const d = new Date(iso);
  const now = new Date();
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (d.toDateString() === now.toDateString()) return t('day.today');
  if (d.toDateString() === y.toDateString()) return t('day.yesterday');
  return d.toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long' });
}

/** De una encuesta, solo la pregunta: las opciones que siguen son para las apps que aún no la pintan (pollText). */
export const oneLinePoll = (body: string) => (body.startsWith('📊 ') ? body.split('\n', 1)[0]! : body);
/** Vista previa de la barra lateral: los mensajes de sistema se traducen. */
export const previewText = (body: string | null) => (body === '①' ? t('once.message') : body ? stripChatFormat(systemText(oneLinePoll(body))) : null);

/** Vista previa de una conversación: prefiere el último mensaje de una persona (con sus adjuntos) sobre los avisos de sistema. */
export function conversationPreview(d: BootstrapDTO, c: ConversationDTO): string | null {
  const h = c.lastHumanPreview;
  if (h) {
    const who = h.authorId === d.me.id ? t('common.youShort') : c.kind !== 'direct' ? authorShort(d, h) : null;
    // Una sola vista: «① Foto», «① Mensaje» o «① Nota de voz», nunca el contenido.
    const text = h.viewOnce ? (h.attachments?.voices ? t('once.voice') : h.attachments?.images ? t('once.photo') : t('once.message'))
      : [h.attachments ? attachmentSummaryText(h.attachments) : '', stripChatFormat(oneLinePoll(h.body)).replace(/\s+/g, ' ').trim()].filter(Boolean).join(' · ');
    if (text) return who ? `${who}: ${text}` : text;
  }
  // Vacío y sin otro mensaje a la mano: el último se borró.
  return !h && c.lastMessagePreview === '' ? t('chat.deleted') : previewText(c.lastMessagePreview);
}
