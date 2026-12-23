/**
 * CH102: empresas en un grupo de WhatsApp. Quien participa se cruza con el directorio de
 * chaggu (por teléfono) y con eso se sabe de qué empresa es; cada empresa muestra su logo (el que sube en
 * «Configura tu empresa») o, si no tiene, un monograma con su color.
 * - Cabecera: los logos apilados y «Kiggu · Xertify · Normas Andinas», que abre el panel.
 * - Mensajes: logo pequeño y empresa junto al nombre de quien escribe; tocar el nombre abre su ficha en el panel.
 * - Panel: participantes agrupados por empresa. Al pasar el mouse, acciones rápidas (WhatsApp privado, llamar,
 *   ver sus mensajes); al tocar, la ficha con todo lo demás. Tocar una empresa resalta en el chat solo lo suyo.
 * Datos: GET /whatsapp/chats/:acc/:jid/companies (modules/wa-companies.ts); rol y empresa: PUT …/people; agentes: POST /agents/waitlist.
 */
import { createContext, useContext, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { client, useClient } from '../app-client.ts';
import { askText } from '../asking.tsx';
import { AttachmentsView } from './Attachments.tsx';
import { EventRow, newEvent } from './Calendar.tsx';
import type { AttachmentDTO, OrgProfileDTO, WaGroupCompaniesDTO } from '@tiecoms/contracts';
import { errorText, locale, t } from '../i18n.ts';
import { myCompany } from '../companies.ts';
import { copyText, toast } from '../menu.tsx';
import { navigate } from '../router.ts';
import { CompanyLogo } from '../company-logo.tsx';
import { sizeText } from '../showcase.ts';
import { asMyself } from './AnonMode.tsx';
export { CompanyLogo };

export interface WaOffer { icon: string; name: string; desc: string; tag?: string }
export interface WaCompany {
  id: string; name: string; mark?: string; logoUrl: string | null; color: string; domain?: string; mine?: boolean; onChaggu?: boolean;
  /** Perfil público de la empresa en chaggu (lo llena la empresa en «Configura tu empresa»). */
  tagline?: string; website?: string; description?: string; industry?: string; city?: string; size?: string; founded?: number;
  offers?: WaOffer[]; groupsInCommon?: number; commonGroups?: { name: string; kind: 'wa' | 'chaggu'; members: number; lastAt?: string; people: number; accountId?: string; jid?: string; conversationId?: string; iAmMember?: boolean }[]; verified?: boolean; socials?: { kind: 'linkedin' | 'instagram' | 'x'; url: string }[];
}
export interface WaPerson {
  name: string; phone: string; title?: string; me?: boolean; admin?: boolean; companyId: string | null;
  /** Está en chaggu (y en qué empresa de chaggu); si no, se le puede invitar. */
  onChaggu?: boolean; messages?: number; lastAt?: string; groupsInCommon?: number; email?: string; userId?: string | null; avatarUrl?: string | null;
  /** Rol en ESTE grupo (cada grupo de trabajo le da a la persona un papel distinto). */
  groupRole?: string;
  commonGroups?: { name: string; kind: 'wa' | 'chaggu'; members: number; lastAt?: string; accountId?: string; jid?: string; conversationId?: string; iAmMember?: boolean }[];
  commonTasks?: { id?: string; title: string; status: WaTaskStatus; due?: string; who: 'me' | 'them' | 'both' }[];
}
export type WaTaskStatus = 'open' | 'doing' | 'done';
export interface WaTask { id: string; title: string; status: WaTaskStatus; owner: string; ownerPhone?: string; due?: string; fromMsg?: boolean }
export interface WaAgent { id: string; icon: string; name: string; desc: string; eta: string; hot?: boolean; joined?: boolean }
export interface WaCompanies { companies: WaCompany[]; people: WaPerson[]; roles?: string[]; tasks?: WaTask[]; agents?: WaAgent[]; waitlist?: number }
export type WaFocus = { kind: 'person'; name: string } | { kind: 'company'; id: string } | null;

const en = () => locale().startsWith('en');
const tx = (es: string, e: string) => (en() ? e : es);

/** El perfil público que da el API, en la forma que pinta la UI (color de marca o el del monograma). */
export const asCompany = (o: OrgProfileDTO & { mine?: boolean; onChaggu?: boolean; groupsInCommon?: number; commonGroups?: { name: string; kind: 'wa' | 'chaggu'; members: number; lastAt: string | null; people: number; accountId?: string; jid?: string; conversationId?: string; iAmMember?: boolean }[] }): WaCompany => ({
  id: o.id, name: o.name, mark: o.mark, logoUrl: o.logoUrl, color: o.color ?? o.colorBg, tagline: o.tagline ?? undefined, website: o.website ?? undefined,
  description: o.description ?? undefined, industry: o.industry ?? undefined, city: o.city ?? undefined, size: o.size ?? undefined, founded: o.founded ?? undefined,
  offers: o.offers.map((x) => ({ icon: x.icon, name: x.name, desc: x.desc, ...(x.tag ? { tag: x.tag } : {}) })), verified: o.verified, domain: o.domain ?? undefined,
  ...(o.mine !== undefined ? { mine: o.mine } : {}), ...(o.onChaggu !== undefined ? { onChaggu: o.onChaggu } : {}), ...(o.groupsInCommon !== undefined ? { groupsInCommon: o.groupsInCommon } : {}), ...(o.commonGroups ? { commonGroups: o.commonGroups.map((g) => ({ ...g, lastAt: g.lastAt ?? undefined })) } : {}),
});
const u = <T,>(v: T | null | undefined) => (v == null ? undefined : v);
function fromDTO(r: WaGroupCompaniesDTO): WaCompanies {
  return {
    companies: r.companies.map(asCompany),
    people: r.people.map((p) => ({
      name: p.name, phone: p.phone, title: u(p.title), me: p.me, admin: p.admin, companyId: p.companyId, onChaggu: p.onChaggu, userId: p.userId, avatarUrl: p.avatarUrl,
      messages: p.messages, lastAt: u(p.lastAt), groupsInCommon: p.groupsInCommon, email: u(p.email), groupRole: u(p.groupRole),
      commonGroups: p.commonGroups.map((g) => ({ ...g, lastAt: u(g.lastAt) })), commonTasks: p.commonTasks.map((t) => ({ ...t, due: u(t.due) })),
    })),
    roles: r.roles, tasks: r.tasks.map((t) => ({ id: t.id, title: t.title, status: t.status, owner: t.owner ?? '', ownerPhone: u(t.ownerPhone), due: u(t.due), fromMsg: t.fromMsg })),
    agents: r.agents, waitlist: r.waitlist,
  };
}

/** Empresas y participantes de un grupo de WhatsApp (solo grupos). `reload` vuelve a pedirlos tras un cambio. */
export function useWaCompanies(accountId: string, jid: string) {
  const [data, setData] = useState<WaCompanies | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!jid.endsWith('@g.us')) { setData(null); return; }
    let live = true;
    client.request<WaGroupCompaniesDTO>(`/whatsapp/chats/${accountId}/${encodeURIComponent(jid)}/companies`)
      .then((r) => { if (live) setData(r?.people?.length > 1 ? fromDTO(r) : null); }).catch(() => { if (live) setData(null); });
    return () => { live = false; };
  }, [accountId, jid, tick]);
  useEffect(() => setData(null), [accountId, jid]);
  return { data, reload: () => setTick((n) => n + 1) };
}

interface Host { accountId: string; jid: string; reload: () => void; newTask: (assigneeName?: string) => void }
interface Ctx extends Host { d: WaCompanies; focus: WaFocus; setFocus: (f: WaFocus) => void; open: string | null; openPerson: (name: string | null) => void; company: string | null; openCompany: (id: string | null) => void }
export const WaCompaniesContext = createContext<Ctx | null>(null);

/** Estado compartido entre cabecera, mensajes y panel. */
export function useWaCompaniesState(d: WaCompanies | null, showPanel: () => void, hidePanel: () => void, host: Host): Ctx | null {
  const [focus, setFocusRaw] = useState<WaFocus>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [company, setCompany] = useState<string | null>(null);
  if (!d) return null;
  // En el teléfono el panel tapa el chat: al resaltar, se cierra para ver los mensajes.
  const setFocus = (f: WaFocus) => { setFocusRaw(f); if (f && typeof matchMedia === 'function' && matchMedia('(max-width: 820px)').matches) hidePanel(); };
  return { ...host, d, focus, setFocus, open, openPerson: (name) => { setOpen(name); if (name) { setCompany(null); showPanel(); } }, company, openCompany: (id) => { setCompany(id); if (id) showPanel(); } };
}

const companyOf = (d: WaCompanies, p?: WaPerson | null) => (p?.companyId ? d.companies.find((c) => c.id === p.companyId) ?? null : null);
const personByAuthor = (d: WaCompanies, author: string | null, fromMe: boolean) => d.people.find((p) => (fromMe ? p.me : p.name === author)) ?? null;

/** ¿Este mensaje queda atenuado por el foco actual (una persona o una empresa)? */
export function useWaDim() {
  const ctx = useContext(WaCompaniesContext);
  return (author: string | null, fromMe: boolean) => {
    if (!ctx?.focus) return false;
    const p = personByAuthor(ctx.d, author, fromMe);
    return ctx.focus.kind === 'person' ? p?.name !== ctx.focus.name : p?.companyId !== ctx.focus.id;
  };
}

/** Nombre de quien escribió + su empresa; con datos de empresas, el nombre abre su ficha en el panel. */
export function AuthorName({ author, fallback }: { author: string | null; fallback: string }) {
  const ctx = useContext(WaCompaniesContext);
  const p = ctx && author ? ctx.d.people.find((x) => x.name === author) : null;
  const c = ctx ? companyOf(ctx.d, p) : null;
  if (!ctx || !p) return <>{author ?? fallback}</>;
  return (
    <>
      <button className="co-author-name" onClick={(e) => { e.stopPropagation(); ctx.openPerson(p.name); }} title={tx('Ver ficha', 'Open card')}>{p.name}</button>
      {c && <button className="co-author" onClick={(e) => { e.stopPropagation(); ctx.openCompany(c.id); }} title={tx(`Ver perfil de ${c.name}`, `View ${c.name}'s profile`)}><CompanyLogo c={c} size={14} /><span style={{ color: c.color }}>{c.name}</span></button>}
    </>
  );
}

/** Barra encima de los mensajes cuando hay un foco: «Viendo solo a Mónica · Quitar». */
export function FocusBar() {
  const ctx = useContext(WaCompaniesContext);
  if (!ctx?.focus) return null;
  const f = ctx.focus;
  const c = f.kind === 'company' ? ctx.d.companies.find((x) => x.id === f.id) : companyOf(ctx.d, ctx.d.people.find((p) => p.name === f.name));
  const label = f.kind === 'person' ? f.name : c?.name ?? '';
  return (
    <div className="co-focusbar" style={{ '--c': c?.color ?? 'var(--accent)' } as CSSProperties}>
      {c && <CompanyLogo c={c} size={16} />}
      <span className="grow ellipsis">{tx('Resaltando los mensajes de', 'Highlighting messages from')} <b>{label}</b></span>
      <button className="link-btn" onClick={() => ctx.setFocus(null)}>{tx('Ver todos', 'Show all')}</button>
    </div>
  );
}

/** Fila de la cabecera: logos apilados y nombres; abre el panel. */
export function CompanyStrip({ d, onOpen }: { d: WaCompanies; onOpen: () => void }) {
  const unknown = d.people.filter((p) => !p.companyId).length;
  return (
    <button className="co-strip" onClick={onOpen} title={tx('Ver empresas y participantes', 'See companies and participants')}>
      <span className="co-stack">{d.companies.map((c) => <CompanyLogo key={c.id} c={c} size={18} />)}</span>
      <span className="ellipsis">{d.companies.map((c) => c.name).join(' · ')} · {d.people.length} {tx('personas', 'people')}{unknown ? ` (${unknown} ${tx('sin empresa', 'unknown')})` : ''}</span>
    </button>
  );
}

const initials = (n: string) => n.replace(/^\+[\d\s]+$/, '#').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('');
const ago = (iso?: string) => {
  if (!iso) return null;
  const m = Math.max(1, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
  return m < 60 ? tx(`hace ${m} min`, `${m} min ago`) : tx(`hace ${Math.round(m / 60)} h`, `${Math.round(m / 60)} h ago`);
};
const dueLabel = (iso?: string) => {
  if (!iso) return '';
  const days = Math.round((new Date(iso).getTime() - Date.now()) / 86_400_000);
  if (days < 0) return tx(`venció hace ${-days} d`, `${-days}d overdue`);
  if (days === 0) return tx('hoy', 'today');
  if (days === 1) return tx('mañana', 'tomorrow');
  return new Date(iso).toLocaleDateString(locale(), { day: 'numeric', month: 'short' });
};
const STATUS: Record<WaTaskStatus, { es: string; en: string; icon: string }> = {
  open: { es: 'Por hacer', en: 'To do', icon: '○' }, doing: { es: 'En curso', en: 'In progress', icon: '◐' }, done: { es: 'Hecha', en: 'Done', icon: '●' },
};
function TaskRow({ title, status, due, right, onToggle }: { title: string; status: WaTaskStatus; due?: string; right?: ReactNode; onToggle?: () => void }) {
  const late = status !== 'done' && due && new Date(due).getTime() < Date.now();
  return (
    <div className={`co-task is-${status}`}>
      <button className="co-task-check" title={tx(STATUS[status].es, STATUS[status].en)} onClick={(e) => { e.stopPropagation(); onToggle?.(); }}>{status === 'done' ? '✓' : ''}</button>
      <span className="co-task-txt"><span className="ellipsis">{title}</span>
        <span className="small muted">{tx(STATUS[status].es, STATUS[status].en)}{due && status !== 'done' ? <> · <span className={late ? 'co-late' : ''}>{dueLabel(due)}</span></> : null}</span></span>
      {right}
    </div>
  );
}
const digits = (phone: string) => phone.replace(/\D/g, '');
const openUrl = (url: string) => { window.open(url, '_blank', 'noopener'); };
/** Cambia el rol en el grupo o la empresa de un participante (solo para quien mira) y recarga el panel. */
async function savePerson(ctx: Ctx, p: WaPerson, patch: { role?: string | null; companyId?: string | null; companyName?: string | null }, msg: string) {
  try {
    await client.request(`/whatsapp/chats/${ctx.accountId}/${encodeURIComponent(ctx.jid)}/people`, { method: 'PUT', json: { phone: p.phone, ...patch } });
    ctx.reload(); toast(msg);
  } catch (e) { toast(errorText(e)); }
}
function toggleTask(ctx: Ctx, id: string | undefined, done: boolean) {
  if (id) asMyself(client.getState().issues[id]?.conversationId ?? null, 'do', () => void client.updateIssue(id, { status: done ? 'open' : 'done' }).then(() => ctx.reload()).catch((e) => toast(errorText(e))));
}
async function messageOnChaggu(userId: string) {
  try { const c = await client.openDirect(userId); navigate(`/c/${(c as { id: string }).id}`); } catch (e) { toast(errorText(e)); }
}
/** CH102e Enlace para invitar a todo el grupo (uno por grupo mientras la página esté abierta). */
type GroupLink = { url: string; code: string | null; expiresAt: string; groupName?: string | null; company?: string | null };
const groupLinks = new Map<string, Promise<GroupLink>>();
/** La otra empresa del grupo (la que más gente tiene, sin contar la mía): de su relación cuelga el grupo de chaggu. */
const otherCompany = (d: WaCompanies) => d.companies.find((c) => !c.mine)?.name;
function groupLink(ctx: Ctx): Promise<GroupLink> {
  const k = `${ctx.accountId}:${ctx.jid}`;
  let p = groupLinks.get(k);
  if (!p) {
    p = client.request<GroupLink>(`/whatsapp/chats/${ctx.accountId}/${encodeURIComponent(ctx.jid)}/invite-link`, { method: 'POST', json: { lang: locale().startsWith('en') ? 'en' : 'es', companyName: otherCompany(ctx.d) } })
      .then((r) => { ctx.reload(); return r; });
    p.catch(() => groupLinks.delete(k));
    groupLinks.set(k, p);
  }
  return p;
}
const groupInviteText = (url: string) => tx(
  `Los invito a seguir este grupo en chaggu (tareas, documentos y el chat en un solo lugar). Entren con el correo de su empresa y quedan con su empresa dentro del grupo: ${url}`,
  `Join this group on chaggu (tasks, files and chat in one place). Sign in with your work email and you'll join with your company: ${url}`);
const INVITE_TEXT = () => tx('Te escribo por chaggu, donde tenemos los grupos, las tareas y WhatsApp en un solo lugar: https://chaggu.com', 'Let’s talk on chaggu, where groups, tasks and WhatsApp live together: https://chaggu.com');

function Avatar({ p, c, size = 32 }: { p: WaPerson; c: WaCompany | null; size?: number }) {
  return (
    <span className="co-avatar" style={{ background: c?.color ?? '#9aa3ad', width: size, height: size, fontSize: Math.round(size * 0.36) }}>{initials(p.name)}
      {c && <span className="co-avatar-badge"><CompanyLogo c={c} size={Math.round(size * 0.42)} /></span>}
      {p.onChaggu && <span className="co-on-chaggu" title={tx('Está en chaggu', 'On chaggu')} />}
    </span>
  );
}

function Act({ icon, label, onClick, primary }: { icon: ReactNode; label: string; onClick: () => void; primary?: boolean }) {
  return <button className={`co-act${primary ? ' primary' : ''}`} onClick={(e) => { e.stopPropagation(); onClick(); }}><span aria-hidden>{icon}</span>{label}</button>;
}

/** La ficha de una persona, abierta dentro del panel. */
function PersonCard({ p, ctx }: { p: WaPerson; ctx: Ctx }) {
  const c = companyOf(ctx.d, p);
  const [picking, setPicking] = useState(false);
  const [roleOpen, setRoleOpen] = useState(false);
  const [allGroups, setAllGroups] = useState(false);
  const focused = ctx.focus?.kind === 'person' && ctx.focus.name === p.name;
  return (
    <div className="co-card-person" style={{ '--c': c?.color ?? '#9aa3ad' } as CSSProperties} onClick={(e) => e.stopPropagation()}>
      <div className="co-cp-top">
        <Avatar p={p} c={c} size={52} />
        <div className="co-cp-id">
          <b>{p.name}{p.me ? tx(' (tú)', ' (you)') : ''}</b>
          {p.title && <span className="small">{p.title}</span>}
          <span className="co-role-line">
            <button className={`co-role${p.groupRole ? '' : ' is-empty'}`} onClick={() => setRoleOpen((v) => !v)} title={tx('Su papel en este grupo', 'Their role in this group')}>
              🎭 {p.groupRole ?? tx('Asignar rol en el grupo', 'Set role in group')} <span aria-hidden>▾</span>
            </button>
          </span>
          <span className="co-cp-co">{c ? <button className="co-linkish" onClick={() => ctx.openCompany(c.id)}><CompanyLogo c={c} size={14} /> {c.name} ›</button> : <span className="muted">{tx('Sin empresa identificada', 'No company identified')}</span>}</span>
        </div>
      </div>
      <div className="co-cp-facts">
        <span>📱 {p.phone}</span>
        {p.email && <span>✉️ {p.email}</span>}
        <span>{p.onChaggu ? <span className="co-tag ok">● {tx('En chaggu', 'On chaggu')}</span> : <span className="co-tag">{tx('Aún no está en chaggu', 'Not on chaggu yet')}</span>}
          {p.admin && <span className="co-tag">{tx('Admin del grupo', 'Group admin')}</span>}</span>
        <span className="muted small">{p.messages ?? 0} {tx('mensajes aquí', 'messages here')}{p.lastAt ? ` · ${tx('último', 'last')} ${ago(p.lastAt)}` : ''}{p.groupsInCommon ? ` · ${p.groupsInCommon} ${tx('grupos en común', 'groups in common')}` : ''}</span>
      </div>
      {roleOpen && (
        <div className="co-pick co-role-pick">
          <span className="small muted">{tx('Rol en «este grupo» (no cambia su cargo ni su rol en la empresa):', 'Role in this group (doesn’t change their title or company role):')}</span>
          {(ctx.d.roles ?? []).map((r) => <button key={r} className={r === p.groupRole ? 'on' : ''} onClick={() => { setRoleOpen(false); void savePerson(ctx, p, { role: r }, tx(`${p.name}: ${r} en este grupo`, `${p.name}: ${r} in this group`)); }}>{r}</button>)}
          <button onClick={async () => { const r = await askText(tx(`Rol de ${p.name} en este grupo`, `${p.name}'s role in this group`), tx('Guardar', 'Save'), p.groupRole ?? '', 40); if (r) { setRoleOpen(false); void savePerson(ctx, p, { role: r }, tx(`${p.name}: ${r} en este grupo`, `${p.name}: ${r} in this group`)); } }}>＋ {tx('Otro rol…', 'Other role…')}</button>
          {p.groupRole && <button onClick={() => { setRoleOpen(false); void savePerson(ctx, p, { role: null }, tx('Rol quitado', 'Role removed')); }}>✕ {tx('Quitar rol', 'Remove role')}</button>}
        </div>
      )}
      {!p.me && (p.commonTasks?.length || p.commonGroups?.length) ? (
        <div className="co-common">
          {p.commonTasks?.length ? <section>
            <div className="co-common-head"><span>✓ {tx('Tareas en común', 'Tasks in common')}</span><span className="muted">{p.commonTasks.filter((t) => t.status !== 'done').length} {tx('abiertas', 'open')}</span></div>
            {p.commonTasks.map((t, i) => <TaskRow key={t.id ?? i} title={t.title} status={t.status} due={t.due}
              onToggle={() => toggleTask(ctx, t.id, t.status === 'done')}
              right={<span className={`co-who is-${t.who}`}>{t.who === 'me' ? tx('Tuya', 'Yours') : t.who === 'both' ? tx('De ambos', 'Both') : tx('Suya', 'Theirs')}</span>} />)}
          </section> : null}
          {p.commonGroups?.length ? <section>
            <div className="co-common-head"><span>👥 {tx('Grupos en común', 'Groups in common')}</span><span className="muted">{p.commonGroups.length}</span></div>
            <div className="co-groups-list">
              {p.commonGroups.slice(0, allGroups ? undefined : 3).map((g) => (
                <button key={g.conversationId ?? `${g.accountId}:${g.jid}`} className="co-gchip" onClick={() => navigate(g.conversationId ? (g.iAmMember === false ? `/ver/${g.conversationId}?n=${encodeURIComponent(g.name)}` : `/c/${g.conversationId}`) : `/whatsapp/${g.accountId}/${encodeURIComponent(g.jid ?? '')}`)}>
                  <span className={`co-gico is-${g.kind}`}>{g.kind === 'wa' ? <WaGlyph /> : '#'}</span>
                  <span className="co-gtxt"><b className="ellipsis">{g.name}</b><span className="small muted">{g.members} {tx('personas', 'people')}{g.lastAt ? ` · ${ago(g.lastAt)}` : ''}</span></span>
            {g.iAmMember === false && <span className="tag" title={tx('Lo ves porque administras tu empresa', 'You see it because you manage your company')}>{tx('No estás', 'Not a member')}</span>}
                </button>
              ))}
            </div>
            {p.commonGroups.length > 3 && <button className="link-btn small" onClick={() => setAllGroups((v) => !v)}>{allGroups ? tx('Ver menos', 'Show less') : tx(`Ver los ${p.commonGroups.length}`, `See all ${p.commonGroups.length}`)}</button>}
          </section> : null}
        </div>
      ) : null}
      {!p.me && <div className="co-acts">
        {p.onChaggu
          ? <Act primary icon="💬" label={tx('Escribir en chaggu', 'Message on chaggu')} onClick={() => { if (p.userId) void messageOnChaggu(p.userId); }} />
          : <Act primary icon="✨" label={tx('Invitar a chaggu', 'Invite to chaggu')} onClick={() => {
              // Con el enlace del grupo entra directo aquí y con su empresa; si falla, la invitación general.
              const w = window.open('about:blank', '_blank');
              groupLink(ctx).then((l) => groupInviteText(l.url), () => INVITE_TEXT()).then((text) => {
                const url = `https://wa.me/${digits(p.phone)}?text=${encodeURIComponent(text)}`;
                if (w) w.location.href = url; else openUrl(url);
              });
            }} />}
        {p.phone && <Act icon={<WaGlyph />} label={tx('WhatsApp privado', 'Private WhatsApp')} onClick={() => openUrl(`https://wa.me/${digits(p.phone)}`)} />}
        {p.phone && <Act icon="📞" label={tx('Llamar', 'Call')} onClick={() => { location.href = `tel:+${digits(p.phone)}`; }} />}
      </div>}
      <div className="co-acts secondary">
        <Act icon="🔦" label={focused ? tx('Ver todos los mensajes', 'Show all messages') : tx('Resaltar sus mensajes', 'Highlight their messages')} onClick={() => ctx.setFocus(focused ? null : { kind: 'person', name: p.name })} />
        <Act icon="⧉" label={tx('Copiar número', 'Copy number')} onClick={() => void copyText(p.phone).then(() => toast(tx('Número copiado', 'Number copied')))} />
        {!p.me && <Act icon="✓" label={tx('Crear una tarea', 'Create a task')} onClick={() => ctx.newTask(p.onChaggu ? p.name : undefined)} />}
        <Act icon="🏢" label={c ? tx('Cambiar empresa', 'Change company') : tx('Asignar empresa', 'Set company')} onClick={() => setPicking((v) => !v)} />
      </div>
      {picking && (
        <div className="co-pick">
          {ctx.d.companies.map((x) => <button key={x.id} className={x.id === p.companyId ? 'on' : ''} onClick={() => { setPicking(false); void savePerson(ctx, p, x.id.startsWith('name:') ? { companyName: x.name } : { companyId: x.id }, tx(`${p.name} ahora es de ${x.name}`, `${p.name} is now with ${x.name}`)); }}><CompanyLogo c={x} size={16} />{x.name}</button>)}
          <button onClick={async () => { const n = await askText(tx(`¿De qué empresa es ${p.name}?`, `Which company is ${p.name} with?`), tx('Guardar', 'Save'), '', 80); if (n && n.length >= 2) { setPicking(false); void savePerson(ctx, p, { companyName: n }, tx(`${p.name} ahora es de ${n}`, `${p.name} is now with ${n}`)); } }}>＋ {tx('Otra empresa…', 'Another company…')}</button>
          {p.companyId && <button onClick={() => { setPicking(false); void savePerson(ctx, p, { companyId: null }, tx('Empresa quitada', 'Company removed')); }}>✕ {tx('Quitar empresa', 'Remove company')}</button>}
        </div>
      )}
    </div>
  );
}

function WaGlyph() {
  return <svg width="13" height="13" viewBox="0 0 24 24" aria-hidden><path fill="#25d366" d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2z" /><path fill="#fff" d="M9 7.5c.2-.4.4-.4.7-.4h.5c.2 0 .4 0 .6.5l.8 1.9c.1.2.1.4 0 .6l-.4.6-.4.4c-.1.1-.2.3 0 .5.5.9 1.2 1.7 2 2.3.6.4 1.2.7 1.6.9.2.1.4.1.5-.1l.7-.9c.2-.2.4-.2.6-.1l1.8.9c.3.1.4.2.4.4 0 .3 0 1.2-.7 1.8-.6.6-1.6.8-2.6.5a10 10 0 0 1-5.5-4.6C9 10.6 8.7 9.4 9 7.5z" /></svg>;
}

export function CompanyPanel({ onClose }: { onClose: () => void }) {
  const ctx = useContext(WaCompaniesContext)!;
  const { d } = ctx;
  const openRef = useRef<HTMLDivElement>(null);
  useEffect(() => { openRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }, [ctx.open]);
  const groups = [...d.companies.map((c) => ({ c, people: d.people.filter((p) => p.companyId === c.id) })),
    { c: null as WaCompany | null, people: d.people.filter((p) => !p.companyId) }].filter((g) => g.people.length);
  const profile = ctx.company ? d.companies.find((c) => c.id === ctx.company) : null;
  const [tab, setTab] = useState<'people' | 'tasks' | 'links' | 'files' | 'calendar' | 'agents'>('people');
  useEffect(() => { if (ctx.open) setTab('people'); }, [ctx.open]);
  const openTasks = (d.tasks ?? []).filter((t) => t.status !== 'done').length;
  if (profile) return <aside className="co-panel is-profile" aria-label={profile.name}><CompanyProfile c={profile} ctx={ctx} onClose={onClose} /></aside>;
  return (
    <aside className="co-panel" aria-label={tx('Empresas en este grupo', 'Companies in this group')}>
      <div className="co-panel-head">
        <span className="co-kicker">{tx('EMPRESAS EN ESTE GRUPO', 'COMPANIES IN THIS GROUP')} · {d.companies.length}</span>
        <button className="icon-btn" onClick={onClose} aria-label={tx('Cerrar', 'Close')}>×</button>
      </div>
      <div className="co-tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'people'} className={tab === 'people' ? 'on' : ''} onClick={() => setTab('people')}>{tx('Personas', 'People')} <span>{d.people.length}</span></button>
        <button role="tab" aria-selected={tab === 'tasks'} className={tab === 'tasks' ? 'on' : ''} onClick={() => setTab('tasks')}>{tx('Tareas', 'Tasks')} {openTasks ? <span>{openTasks}</span> : null}</button>
        <button role="tab" aria-selected={tab === 'links'} className={tab === 'links' ? 'on' : ''} onClick={() => setTab('links')}>🔗 {tx('Enlaces', 'Links')}</button>
        <button role="tab" aria-selected={tab === 'files'} className={tab === 'files' ? 'on' : ''} onClick={() => setTab('files')}>📎 {tx('Archivos', 'Files')}</button>
        <button role="tab" aria-selected={tab === 'calendar'} className={tab === 'calendar' ? 'on' : ''} onClick={() => setTab('calendar')}>📅 {tx('Calendario', 'Calendar')}</button>
        <button role="tab" aria-selected={tab === 'agents'} className={`is-agents${tab === 'agents' ? ' on' : ''}`} onClick={() => setTab('agents')}>✨ {tx('Agentes', 'Agents')} <em>{tx('Pronto', 'Soon')}</em></button>
      </div>
      {tab === 'tasks' && <GroupTasks />}
      {tab === 'agents' && <GroupAgents />}
      {tab === 'links' && <GroupLinks />}
      {tab === 'files' && <GroupFiles />}
      {tab === 'calendar' && <GroupCalendar />}
      {tab === 'people' && <>
      <div className="co-cards">
        {d.companies.map((c) => {
          const on = ctx.focus?.kind === 'company' && ctx.focus.id === c.id;
          return (
            <button key={c.id} className={`co-card${on ? ' is-on' : ''}`} style={{ '--c': c.color } as CSSProperties}
              onClick={() => ctx.openCompany(c.id)} title={tx(`Ver perfil de ${c.name}`, `View ${c.name}'s profile`)}>
              <CompanyLogo c={c} size={40} />
              <b className="ellipsis">{c.name}</b>
              <span className="small muted">{d.people.filter((p) => p.companyId === c.id).length} {tx('personas', 'people')}{c.mine ? tx(' · la tuya', ' · yours') : ''}</span>
              <span className="co-card-hint">{on ? tx('Resaltado ✓', 'Highlighted ✓') : tx('Ver perfil →', 'View profile →')}</span>
            </button>
          );
        })}
      </div>
      <GroupInvite />
      <div className="co-kicker">{tx('PARTICIPANTES', 'PARTICIPANTS')} · {d.people.length}</div>
      {groups.map(({ c, people }) => (
        <section key={c?.id ?? 'none'} className="co-group">
          <div className={`co-group-head${c ? ' is-link' : ''}`} {...(c ? { role: 'button', tabIndex: 0, onClick: () => ctx.openCompany(c.id), title: tx(`Ver perfil de ${c.name}`, `View ${c.name}'s profile`) } : {})}>
            {c ? <CompanyLogo c={c} size={16} /> : <span className="co-logo mono none" style={{ width: 16, height: 16, fontSize: 9 } as CSSProperties}>?</span>}
            <span>{c?.name ?? tx('Sin empresa identificada', 'No company identified')}</span>
            <span className="muted">{people.length}</span>
          </div>
          {people.map((p) => {
            const open = ctx.open === p.name;
            return (
              <div key={p.phone} ref={open ? openRef : undefined} className={`co-person-wrap${open ? ' is-open' : ''}`}>
                <div className="co-person" role="button" tabIndex={0} aria-expanded={open}
                  onClick={() => ctx.openPerson(open ? null : p.name)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); ctx.openPerson(open ? null : p.name); } }}>
                  <Avatar p={p} c={c} />
                  <span className="co-person-txt">
                    <b className="ellipsis">{p.name}{p.me ? tx(' (tú)', ' (you)') : ''}{p.admin && <span className="co-pill">{tx('Admin del grupo', 'Group admin')}</span>}</b>
                    <span className="small muted ellipsis">{p.groupRole ? <span className="co-role-mini">{p.groupRole}</span> : null}{p.title ? `${p.title} · ` : ''}{p.phone}</span>
                  </span>
                  {!p.me && <span className="co-quick">
                    {p.phone && <button title={tx('WhatsApp privado', 'Private WhatsApp')} onClick={(e) => { e.stopPropagation(); openUrl(`https://wa.me/${digits(p.phone)}`); }}><WaGlyph /></button>}
                    {p.onChaggu && p.userId && <button title={tx('Escribir en chaggu', 'Message on chaggu')} onClick={(e) => { e.stopPropagation(); void messageOnChaggu(p.userId!); }}>💬</button>}
                    <button title={tx('Resaltar sus mensajes', 'Highlight their messages')} onClick={(e) => { e.stopPropagation(); ctx.setFocus({ kind: 'person', name: p.name }); }}>🔦</button>
                  </span>}
                  {!c && !open && <span className="co-set">{tx('Asignar', 'Set')}</span>}
                  <span className="co-chev" aria-hidden>›</span>
                </div>
                {open && <PersonCard p={p} ctx={ctx} />}
              </div>
            );
          })}
        </section>
      ))}
      </>}
      <p className="small muted co-note">{tx('chaggu cruza cada número con tus contactos y empresas. Solo lo ves tú; no se envía nada a WhatsApp.',
        'chaggu matches each number with your contacts and companies. Only you see this; nothing is sent to WhatsApp.')}</p>
    </aside>
  );
}

/** CH102e Invitar a todo el grupo de WhatsApp a su grupo en chaggu con un solo enlace. */
export function GroupInvite() {
  const ctx = useContext(WaCompaniesContext)!;
  const [link, setLink] = useState<GroupLink | null>(null);
  const [busy, setBusy] = useState(false);
  // Quien está a su nombre no le abre cuenta a un correo personal (docs/REGISTRO.md).
  const ownName = useClient((s) => !!s.data && !myCompany(s.data));
  const missing = ctx.d.people.filter((p) => !p.me && !p.onChaggu).length;
  const others = ctx.d.people.filter((p) => !p.me).length;
  const make = async () => {
    setBusy(true);
    try { setLink(await groupLink(ctx)); } catch (e) { toast(errorText(e)); } finally { setBusy(false); }
  };
  const copy = async () => { if (link && await copyText(groupInviteText(link.url))) toast(tx('Mensaje copiado: pégalo en el grupo', 'Message copied: paste it in the group')); };
  return (
    <section className="co-invite">
      <div className="co-invite-head">
        <span className="co-invite-ico">✨</span>
        <span><b>{tx('Invita a todo el grupo a chaggu', 'Invite the whole group to chaggu')}</b>
          <span className="small muted">{missing
            ? tx(`${missing} de ${others} aún no están en chaggu. Con un enlace entran a este grupo y quedan con su empresa.`, `${missing} of ${others} aren't on chaggu yet. One link brings them into this group with their company.`)
            : tx('Con un enlace entran a este grupo y quedan con su empresa.', 'One link brings them into this group with their company.')}</span></span>
      </div>
      {!link
        ? <button className="btn primary co-invite-btn" disabled={busy} onClick={() => void make()}>{busy ? tx('Creando enlace…', 'Creating link…') : tx('Crear enlace del grupo', 'Create group link')}</button>
        : <>
          {link.company && <span className="small muted">{tx(`Grupo «${link.groupName ?? ''}» · Relaciones → ${link.company}`, `Group “${link.groupName ?? ''}” · Relationships → ${link.company}`)}</span>}
          <div className="co-invite-link"><code className="ellipsis">{link.url}</code>{link.code && <span className="small muted">{tx('Código', 'Code')} {link.code}</span>}</div>
          <div className="co-invite-acts">
            <button className="btn primary" onClick={() => openUrl(`https://wa.me/?text=${encodeURIComponent(groupInviteText(link.url))}`)}>{tx('Enviar al grupo por WhatsApp', 'Send to the group on WhatsApp')}</button>
            <button className="btn" onClick={() => void copy()}>{tx('Copiar mensaje', 'Copy message')}</button>
          </div>
          <p className="small muted" style={{ margin: 0 }}>{tx('Un solo enlace para todos, 14 días.', 'One link for everyone, 14 days.')} {ownName ? t('share.workOnly') : tx('chaggu reconoce a cada quien por su correo: con el de su empresa entra con su empresa; con uno personal (gmail, hotmail…) entra como invitado.',
            'chaggu recognizes each person by their email: work email joins with their company; personal email (gmail, hotmail…) joins as a guest.')}</p>
        </>}
    </section>
  );
}

function GroupTasks() {
  const ctx = useContext(WaCompaniesContext)!;
  const { d } = ctx;
  const [mine, setMine] = useState(false);
  const all = d.tasks ?? [];
  const me = d.people.find((p) => p.me)?.name;
  const list = mine ? all.filter((t) => t.owner === me) : all;
  const done = all.filter((t) => t.status === 'done').length;
  const pct = all.length ? Math.round((done / all.length) * 100) : 0;
  const cols: WaTaskStatus[] = ['doing', 'open', 'done'];
  return (
    <div className="co-tasks">
      <div className="co-progress"><div><b>{pct}%</b> <span className="small muted">{tx(`${done} de ${all.length} tareas hechas`, `${done} of ${all.length} tasks done`)}</span></div>
        <div className="co-bar"><i style={{ width: `${pct}%` }} /></div></div>
      <div className="co-tasks-tools">
        <button className="btn small primary" onClick={() => ctx.newTask()}>＋ {tx('Nueva tarea', 'New task')}</button>
        <label className="small"><input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} /> {tx('Solo las mías', 'Only mine')}</label>
      </div>
      {cols.map((st) => {
        const ts = list.filter((t) => t.status === st);
        if (!ts.length) return null;
        return (
          <section key={st} className="co-task-col">
            <div className="co-common-head"><span>{STATUS[st].icon} {tx(STATUS[st].es, STATUS[st].en)}</span><span className="muted">{ts.length}</span></div>
            {ts.map((t) => {
              const p = d.people.find((x) => (t.ownerPhone && x.phone === t.ownerPhone) || x.name === t.owner);
              const c = companyOf(d, p);
              return <TaskRow key={t.id} title={t.title} status={t.status} due={t.due}
                onToggle={() => toggleTask(ctx, t.id, t.status === 'done')}
                right={<button className="co-task-owner" title={t.owner} onClick={() => p && ctx.openPerson(p.name)}>
                  {t.fromMsg && <span title={tx('Salió de un mensaje del grupo', 'Came from a group message')}>💬</span>}
                  {p ? <Avatar p={p} c={c} size={22} /> : t.owner ? <span className="co-avatar" style={{ background: '#9aa3ad', width: 22, height: 22, fontSize: 8 }}>{initials(t.owner)}</span> : null}
                </button>} />;
            })}
          </section>
        );
      })}
      {!all.length && <div className="co-empty small muted">{tx('Aún no hay tareas de este grupo. Las que crees aquí (o con «gg de este chat») quedan atadas al grupo.', 'No tasks for this group yet. The ones you create here (or with “gg for this chat”) stay tied to the group.')}</div>}
      <p className="small muted co-note">💡 {tx('Las tareas quedan aquí y en Tareas de chaggu, aunque los demás sigan en WhatsApp.',
        'Tasks show here and in chaggu Tasks, even if others stay on WhatsApp.')}</p>
    </div>
  );
}

/** CH102g Lo compartido en el grupo de WhatsApp (enlaces y archivos) y su grupo de chaggu (para el calendario). */
type WaLibrary = {
  links: { url: string; host: string; author: string | null; at: string }[];
  files: { attachment: AttachmentDTO; image: boolean; author: string | null; at: string }[];
  group: { conversationId: string; name: string | null } | null;
};
function useLibrary(ctx: Ctx) {
  const [lib, setLib] = useState<WaLibrary | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    client.request<WaLibrary>(`/whatsapp/chats/${ctx.accountId}/${encodeURIComponent(ctx.jid)}/library`).then((r) => { if (live) setLib(r); }, (e) => toast(errorText(e)));
    return () => { live = false; };
  }, [ctx.accountId, ctx.jid, n]);
  return { lib, reload: () => setN((x) => x + 1) };
}
const dayLabel = (iso: string) => new Date(iso).toLocaleDateString(locale(), { day: 'numeric', month: 'short' });

function GroupLinks() {
  const ctx = useContext(WaCompaniesContext)!;
  const { lib } = useLibrary(ctx);
  const [q, setQ] = useState('');
  if (!lib) return <p className="small muted">{tx('Cargando…', 'Loading…')}</p>;
  const list = lib.links.filter((l) => !q || `${l.url} ${l.author ?? ''}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <section className="co-lib">
      {lib.links.length > 6 && <input className="input" placeholder={tx('Buscar enlace o persona', 'Search link or person')} value={q} onChange={(e) => setQ(e.target.value)} />}
      {!list.length && <p className="small muted">{tx('Aún no se han compartido enlaces en este grupo.', 'No links shared in this group yet.')}</p>}
      {list.map((l) => (
        <a key={l.url} className="co-lib-row" href={l.url} target="_blank" rel="noopener noreferrer">
          <span className="co-lib-ico" aria-hidden>{l.host.charAt(0).toUpperCase()}</span>
          <span className="co-lib-txt"><b className="ellipsis">{l.host}</b><span className="small muted ellipsis">{l.url.replace(/^https?:\/\/(www\.)?/, '')}</span></span>
          <span className="small muted co-lib-meta">{l.author ? `${l.author.split(' ')[0]} · ` : ''}{dayLabel(l.at)}</span>
        </a>
      ))}
    </section>
  );
}

function GroupFiles() {
  const ctx = useContext(WaCompaniesContext)!;
  const { lib } = useLibrary(ctx);
  if (!lib) return <p className="small muted">{tx('Cargando…', 'Loading…')}</p>;
  const photos = lib.files.filter((f) => f.image);
  const docs = lib.files.filter((f) => !f.image);
  return (
    <section className="co-lib">
      {!lib.files.length && <p className="small muted">{tx('Aún no hay archivos ni fotos descargados de este grupo.', 'No files or photos downloaded from this group yet.')}</p>}
      {docs.length > 0 && <span className="co-kicker">{tx('DOCUMENTOS', 'DOCUMENTS')} · {docs.length}</span>}
      {docs.map((f) => (
        <div key={f.attachment.id} className="co-lib-file">
          <AttachmentsView list={[f.attachment]} />
          <span className="small muted">{f.author ? `${f.author} · ` : ''}{dayLabel(f.at)}</span>
        </div>
      ))}
      {photos.length > 0 && <span className="co-kicker">{tx('FOTOS Y VIDEOS', 'PHOTOS AND VIDEOS')} · {photos.length}</span>}
      {photos.length > 0 && <AttachmentsView list={photos.map((f) => f.attachment)} />}
    </section>
  );
}

/** Solo las reuniones de este grupo (el calendario general muestra todo). */
function GroupCalendar() {
  const ctx = useContext(WaCompaniesContext)!;
  const { lib, reload } = useLibrary(ctx);
  const all = useClient((s) => s.events);
  const [busy, setBusy] = useState(false);
  const conv = lib?.group?.conversationId;
  useEffect(() => {
    if (!conv) return;
    const from = new Date(Date.now() - 30 * 864e5), to = new Date(Date.now() + 180 * 864e5);
    client.loadEvents(from, to, conv).catch(() => {});
  }, [conv]);
  if (!lib) return <p className="small muted">{tx('Cargando…', 'Loading…')}</p>;
  if (!conv) {
    return (
      <section className="co-lib">
        <p className="small muted">{tx('El calendario vive en el grupo de chaggu de este grupo de WhatsApp (dentro de la relación con la otra empresa). Créalo para agendar reuniones solo de este grupo.',
          'The calendar lives in this WhatsApp group’s chaggu group (inside the relationship with the other company). Create it to schedule meetings for this group only.')}</p>
        <button className="btn primary" disabled={busy} onClick={() => { setBusy(true); groupLink(ctx).then(reload, (e) => toast(errorText(e))).finally(() => setBusy(false)); }}>
          {busy ? tx('Creando…', 'Creating…') : tx('Crear el grupo en chaggu', 'Create the group on chaggu')}</button>
      </section>
    );
  }
  const now = Date.now();
  const evs = Object.values(all).filter((e) => e.conversationId === conv && !e.cancelledAt).sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  const next = evs.filter((e) => Date.parse(e.endsAt) > now);
  const past = evs.filter((e) => Date.parse(e.endsAt) <= now).reverse().slice(0, 5);
  return (
    <section className="co-lib">
      <div className="co-invite-acts">
        <button className="btn primary" onClick={() => newEvent({ conversationId: conv })}>＋ {tx('Agendar reunión', 'Schedule meeting')}</button>
        <button className="btn" onClick={() => navigate(`/agenda?grupo=${conv}`)}>{tx('Ver en el calendario', 'Open in calendar')}</button>
      </div>
      <span className="co-kicker">{tx('PRÓXIMAS', 'UPCOMING')} · {next.length}</span>
      {!next.length && <p className="small muted">{tx('No hay reuniones agendadas en este grupo.', 'No meetings scheduled in this group.')}</p>}
      <div className="list" style={{ gap: 6 }}>{next.map((e) => <EventRow key={e.id} ev={e} showConv={false} />)}</div>
      {past.length > 0 && <><span className="co-kicker">{tx('PASADAS', 'PAST')}</span>
        <div className="list" style={{ gap: 6 }}>{past.map((e) => <EventRow key={e.id} ev={e} showConv={false} />)}</div></>}
      <p className="small muted" style={{ margin: 0 }}>{tx(`Solo las reuniones de «${lib.group?.name ?? ''}». Tu calendario general muestra todas.`, `Only meetings of “${lib.group?.name ?? ''}”. Your main calendar shows everything.`)}</p>
    </section>
  );
}

function GroupAgents() {
  const { d } = useContext(WaCompaniesContext)!;
  const [joined, setJoined] = useState<Record<string, boolean>>(() => Object.fromEntries((d.agents ?? []).map((a) => [a.id, !!a.joined])));
  const [n, setN] = useState(d.waitlist ?? 0);
  const join = async (a: WaAgent) => {
    const want = !joined[a.id];
    setJoined((j) => ({ ...j, [a.id]: want }));
    try {
      const r = await client.request<{ waitlist: number }>('/agents/waitlist', { method: 'POST', json: { agent: a.id, join: want } });
      setN(r.waitlist);
      if (want) toast(tx(`Listo: te avisamos apenas «${a.name}» esté disponible`, `Done: we’ll tell you when “${a.name}” is ready`));
    } catch (e) { setJoined((j) => ({ ...j, [a.id]: !want })); toast(errorText(e)); }
  };
  return (
    <div className="co-agents">
      <div className="co-agents-hero">
        <span className="co-agents-spark" aria-hidden>✨</span>
        <b>{tx('Agentes en tus grupos', 'Agents in your groups')}</b>
        <span className="small">{tx('Compañeros de IA que trabajan dentro del grupo: toman actas, persiguen tareas y te resumen el día. Ni siquiera los demás necesitan chaggu.',
          'AI teammates that work inside the group: they take minutes, chase tasks and sum up your day. Others don’t even need chaggu.')}</span>
        <span className="co-agents-wait">{n >= 20 ? <>🔥 {n.toLocaleString(locale())} {tx('empresas en lista de espera', 'companies on the waitlist')}</> : <>🚀 {tx('Acceso anticipado abierto: sé de las primeras empresas', 'Early access is open: be one of the first companies')}</>}</span>
      </div>
      {(d.agents ?? []).map((a) => (
        <div key={a.id} className={`co-agent${joined[a.id] ? ' is-joined' : ''}`}>
          <span className="co-agent-ico">{a.icon}</span>
          <span className="co-agent-txt">
            <b>{a.name} {a.hot && <span className="co-hot">{tx('El más pedido', 'Most requested')}</span>}</b>
            <span className="small muted">{a.desc}</span>
            <span className="co-agent-eta">🔒 {tx('Llega en', 'Arrives in')} {a.eta}</span>
          </span>
          <button className={`btn small${joined[a.id] ? '' : ' primary'}`} onClick={() => void join(a)}>
            {joined[a.id] ? tx('En lista ✓', 'On the list ✓') : tx('Quiero acceso anticipado', 'Get early access')}
          </button>
        </div>
      ))}
    </div>
  );
}

/** Todos los grupos (WhatsApp y chaggu) que compartes con gente de esta empresa. */
function CompanyGroups({ c }: { c: WaCompany }) {
  const [all, setAll] = useState(false);
  const gs = c.commonGroups ?? [];
  return (
    <section className="co-prof-sec">
      <div className="co-kicker">{tx(`GRUPOS CON ${c.name.toUpperCase()}`, `GROUPS WITH ${c.name.toUpperCase()}`)} · {gs.length + 1}</div>
      <div className="co-groups-list">
        <div className="co-gchip is-here"><span className="co-gico is-wa"><WaGlyph /></span><span className="co-gtxt"><b className="ellipsis">{tx('Este grupo', 'This group')}</b><span className="small muted">{tx('Aquí estás', 'You are here')}</span></span></div>
        {gs.slice(0, all ? undefined : 6).map((g) => (
          <button key={g.conversationId ?? `${g.accountId}:${g.jid}`} className="co-gchip" onClick={() => navigate(g.conversationId ? (g.iAmMember === false ? `/ver/${g.conversationId}?n=${encodeURIComponent(g.name)}` : `/c/${g.conversationId}`) : `/whatsapp/${g.accountId}/${encodeURIComponent(g.jid ?? '')}`)}>
            <span className={`co-gico is-${g.kind}`}>{g.kind === 'wa' ? <WaGlyph /> : '#'}</span>
            <span className="co-gtxt"><b className="ellipsis">{g.name}</b>
              <span className="small muted">{g.people} {g.people === 1 ? tx('persona de', 'person from') : tx('personas de', 'people from')} {c.name} · {g.members} {tx('en total', 'total')}{g.lastAt ? ` · ${ago(g.lastAt)}` : ''}</span></span>
            {g.iAmMember === false && <span className="tag" title={tx('Lo ves porque administras tu empresa', 'You see it because you manage your company')}>{tx('No estás', 'Not a member')}</span>}
          </button>
        ))}
      </div>
      {gs.length > 6 && <button className="link-btn small" onClick={() => setAll((v) => !v)}>{all ? tx('Ver menos', 'Show less') : tx(`Ver los ${gs.length}`, `See all ${gs.length}`)}</button>}
      {!gs.length && <p className="small muted">{tx(`Por ahora este es el único grupo que compartes con ${c.name}.`, `For now this is the only group you share with ${c.name}.`)}</p>}
    </section>
  );
}

const SOCIAL: Record<string, string> = { linkedin: 'in', instagram: '◎', x: '𝕏' };

/** Perfil de una empresa: portada con su color, logo, descripción, lo que ofrece y su gente en este grupo. */
function CompanyProfile({ c, ctx, onClose }: { c: WaCompany; ctx: Ctx; onClose: () => void }) {
  const people = ctx.d.people.filter((p) => p.companyId === c.id);
  const on = ctx.focus?.kind === 'company' && ctx.focus.id === c.id;
  const host = c.website?.replace(/^https?:\/\//, '').replace(/\/$/, '');
  return (
    <div className="co-prof" style={{ '--c': c.color } as CSSProperties}>
      <div className="co-prof-cover">
        <button className="co-prof-back" onClick={() => ctx.openCompany(null)} aria-label={tx('Volver', 'Back')}>‹ {tx('Empresas', 'Companies')}</button>
        <button className="co-prof-x" onClick={onClose} aria-label={tx('Cerrar', 'Close')}>×</button>
        <span className="co-prof-orb a" /><span className="co-prof-orb b" />
      </div>
      <div className="co-prof-id">
        <span className="co-prof-logo"><CompanyLogo c={c} size={72} /></span>
        <h3>{c.name}{c.verified && <span className="co-verified" title={tx('Empresa verificada en chaggu', 'Verified company on chaggu')}>✓</span>}</h3>
        {c.tagline && <p className="co-prof-tag">{c.tagline}</p>}
        <div className="co-prof-meta">
          {c.industry && <span>🏷️ {c.industry}</span>}
          {c.city && <span>📍 {c.city}</span>}
          {c.size && <span>👥 {sizeText(c.size, locale())}</span>}
          {c.founded && <span>📅 {tx('Desde', 'Since')} {c.founded}</span>}
        </div>
        <div className="co-prof-cta">
          {host && <a className="co-act primary" href={c.website} target="_blank" rel="noreferrer">🌐 {host}</a>}
          {c.mine && <Act icon="✏️" label={tx('Editar el perfil', 'Edit profile')} onClick={() => navigate(`/empresa/${c.id}?tab=profile`)} />}
          <Act icon="🔦" label={on ? tx('Ver todos los mensajes', 'Show all messages') : tx('Resaltar sus mensajes', 'Highlight their messages')} onClick={() => ctx.setFocus(on ? null : { kind: 'company', id: c.id })} />
        </div>
        {c.socials?.length ? <div className="co-socials">{c.socials.map((x) => <a key={x.kind} href={x.url} target="_blank" rel="noreferrer" title={x.kind}>{SOCIAL[x.kind]}</a>)}</div> : null}
      </div>
      {c.description && <section className="co-prof-sec"><div className="co-kicker">{tx('SOBRE LA EMPRESA', 'ABOUT')}</div><p className="co-prof-desc">{c.description}</p></section>}
      {c.offers?.length ? (
        <section className="co-prof-sec">
          <div className="co-kicker">{tx('PRODUCTOS Y SERVICIOS', 'PRODUCTS & SERVICES')} · {c.offers.length}</div>
          <div className="co-offers">
            {c.offers.map((o) => (
              <button key={o.name} className="co-offer" onClick={() => { if (c.website) openUrl(c.website); }}>
                <span className="co-offer-ic">{o.icon}</span>
                <span className="co-offer-txt"><b>{o.name}{o.tag && <span className="co-offer-tag">{o.tag}</span>}</b><span className="small muted">{o.desc}</span></span>
              </button>
            ))}
          </div>
        </section>
      ) : (
        <section className="co-prof-sec co-empty small muted">{tx(`${c.name} todavía no ha publicado sus productos y servicios.`, `${c.name} hasn't published its products and services yet.`)}
          {c.mine && <button className="link-btn" onClick={() => navigate(`/empresa/${c.id}?tab=profile`)}>{tx('Completar el perfil', 'Complete the profile')}</button>}
        </section>
      )}
      <section className="co-prof-sec">
        <div className="co-kicker">{tx('SU GENTE EN ESTE GRUPO', 'THEIR PEOPLE IN THIS GROUP')} · {people.length}</div>
        <div className="co-prof-people">
          {people.map((p) => (
            <button key={p.phone} className="co-prof-person" onClick={() => ctx.openPerson(p.name)}>
              <Avatar p={p} c={c} size={40} />
              <b className="ellipsis">{p.name.split(' ')[0]}{p.me ? tx(' (tú)', ' (you)') : ''}</b>
              <span className="small muted ellipsis">{p.title ?? ''}</span>
            </button>
          ))}
        </div>
      </section>
      {!c.mine && <CompanyGroups c={c} />}
    </div>
  );
}
