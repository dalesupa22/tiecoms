/**
 * CH102 «Administrar empresa» en /empresa/:orgId.
 * - Personas: quién está, su rol (Dueño, Administrador, Miembro), invitaciones pendientes y acciones por persona.
 * - Perfil: logo, nombre, lema, web, descripción y productos/servicios (lo que ven las otras empresas en los grupos).
 * - Permisos: qué puede hacer cada rol. Solo dueños y administradores editan; los miembros ven todo en lectura.
 * Datos: GET /organizations/:id/admin. Las reglas reales (quién puede qué) las aplica el API (modules/company.ts).
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { type OrgAdminDTO, type OrgDocumentDTO, type OrgJoinRequestDTO, type OrgProfileDTO, type OrgRole, type ShowPhotoDTO } from '@tiecoms/contracts';
import type { ShowOwner } from '@tiecoms/client-core';
import { apiUrl, client, onOtherAccount, useClient } from '../app-client.ts';
import { askYes } from '../asking.tsx';
import { companyPatch, toForm, type CompanyForm as Form } from '../company-form.ts';
import { errorText, locale, t } from '../i18n.ts';
import { useKept } from '../kept.ts';
import { toast } from '../menu.tsx';
import { navigate, queryParam } from '../router.ts';
import { ORG_SIZES, addLinks, addOffers, lacking, mergeForm, same, sizeText } from '../showcase.ts';
import { Banner, Gallery, LongText, Offers, Sites, photoSrc } from '../showcase-ui.tsx';
import { useStay } from '../unsaved.ts';
import { holding } from '../leaving.ts';
import { UnsentInvites } from './Invitations.tsx';
import { Block, ContactsField, CoverField, GalleryField, OffersField, PapersField, SiteField, SiteImport, showLack, type Brought } from './ShowForm.tsx';
import { CompanyLogo, asCompany } from './WaCompanies.tsx';

type Role = OrgRole;
type Status = 'active' | 'suspended' | 'invited';
interface Row { key: string; userId: string | null; inviteId: string | null; name: string; email: string; title: string | null; role: Role; status: Status; lastDay: string | null }

const en = () => locale().startsWith('en');
const tx = (es: string, e: string) => (en() ? e : es);
const ROLE: Record<Role, { es: string; en: string; icon: string; hint: [string, string] }> = {
  owner: { es: 'Dueño', en: 'Owner', icon: '👑', hint: ['Todo, incluido nombrar otros dueños y pasar la empresa a alguien más.', 'Everything, including naming other owners and handing the company over.'] },
  admin: { es: 'Administrador', en: 'Admin', icon: '🛡️', hint: ['Edita el perfil de la empresa, invita y desactiva personas, cambia roles y cierra sesiones.', 'Edits the company profile, invites and deactivates people, changes roles and signs people out.'] },
  member: { es: 'Miembro', en: 'Member', icon: '👤', hint: ['Chatea, crea grupos y ve el perfil de la empresa, pero no lo edita.', 'Chats, creates groups and sees the company profile, but cannot edit it.'] },
};
const RANK: Record<Role, number> = { owner: 3, admin: 2, member: 1 };
const roleLabel = (r: Role) => (en() ? ROLE[r].en : ROLE[r].es);
const initials = (n: string) => n.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('');
/** De la última actividad solo llega el día («2026-12-22»): la hora diría quién acababa de entrar cuando sale un mensaje anónimo. */
export const ago = (day?: string | null) => {
  if (!day) return '';
  // De medianoche a medianoche, aquí: redondeado, porque el día en que cambia la hora no tiene 24.
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(`${day}T00:00:00`).getTime()) / 86_400_000);
  if (days < 1) return tx('activo hoy', 'active today');
  return days === 1 ? tx('ayer', 'yesterday') : tx(`hace ${days} d`, `${days} d ago`);
};

const PERMS: [string, string, Role[]][] = [
  ['Chatear, crear grupos e invitar a otras empresas a un grupo', 'Chat, create groups and invite other companies to a group', ['owner', 'admin', 'member']],
  ['Ver el perfil de la empresa y quién está en ella', 'See the company profile and who is in it', ['owner', 'admin', 'member']],
  ['Editar logo, nombre, descripción y productos', 'Edit logo, name, description and products', ['owner', 'admin']],
  ['Invitar personas a la empresa', 'Invite people to the company', ['owner', 'admin']],
  ['Cambiar roles (hasta Administrador)', 'Change roles (up to Admin)', ['owner', 'admin']],
  ['Desactivar personas y cerrar sus sesiones', 'Deactivate people and sign them out', ['owner', 'admin']],
  ['Supervisión, dominios y ajustes de la empresa', 'Oversight, domains and company settings', ['owner', 'admin']],
  ['Nombrar o quitar dueños', 'Name or remove owners', ['owner']],
];

const TABS = ['people', 'profile', 'perms'] as const;
type Tab = typeof TABS[number];
const tabHere = (): Tab => TABS.find((x) => x === queryParam('tab')) ?? 'people';

export function CompanyAdminScreen({ orgId }: { orgId: string }) {
  const [data, setData] = useState<OrgAdminDTO | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>(tabHere), [field, setField] = useState(() => queryParam('campo'));
  // «Editar perfil» desde la ficha sirve aunque ya se esté en esta pantalla: la pestaña y el campo van en la dirección.
  useEffect(() => {
    const read = () => { if (location.pathname.includes(orgId)) { setTab(tabHere()); setField(queryParam('campo')); } };
    window.addEventListener('chaggu:navigate', read); window.addEventListener('popstate', read);
    return () => { window.removeEventListener('chaggu:navigate', read); window.removeEventListener('popstate', read); };
  }, [orgId]);
  const go = (k: Tab) => { setTab(k); setField(null); history.replaceState(history.state, '', `${location.pathname}?tab=${k}`); };
  const [asMember, setAsMember] = useState(false);
  const load = () => client.request<OrgAdminDTO>(`/organizations/${orgId}/admin`).then((d) => { setData(d); setErr(null); }).catch((e) => setErr(errorText(e)));
  useEffect(() => { setData(null); void load(); }, [orgId]); // eslint-disable-line react-hooks/exhaustive-deps
  if (err && !data) return <div className="page"><div className="hint">{err}</div></div>;
  if (!data) return <div className="page"><div className="hint">{tx('Cargando…', 'Loading…')}</div></div>;
  const myRole: Role = asMember ? 'member' : data.myRole;
  const canEdit = myRole !== 'member';
  const c = asCompany(data.org);
  const active = data.members.filter((m) => m.status === 'active');
  return (
    <div className="page ca-page" style={{ '--c': c.color } as CSSProperties}>
      <div className="ca-wrap">
        <div className="ca-hero">
          <span className="ca-orb a" /><span className="ca-orb b" />
          <button className="ca-back" onClick={() => (history.length > 1 ? history.back() : navigate('/ajustes'))}>‹ {tx('Volver', 'Back')}</button>
          <div className="ca-hero-id">
            <span className="ca-hero-logo"><CompanyLogo c={c} size={64} /></span>
            <div>
              <div className="ca-kicker">{canEdit ? tx('ADMINISTRAR EMPRESA', 'MANAGE COMPANY') : tx('TU EMPRESA', 'YOUR COMPANY')}</div>
              <h1>{c.name}</h1>
              {c.tagline && <div className="ca-hero-sub">{c.tagline}</div>}
            </div>
          </div>
          <div className="ca-stats">
            <span><b>{active.length}</b>{tx('activos', 'active')}</span>
            <span><b>{active.filter((m) => m.role !== 'member').length}</b>{tx('administran', 'admins')}</span>
            {canEdit && <span><b>{data.invitations.length}</b>{tx('invitados', 'invited')}</span>}
          </div>
        </div>

        <div className={`ca-myrole ${canEdit ? 'is-admin' : ''}`}>
          <span>{ROLE[myRole].icon}</span>
          <span className="grow">{tx('Tu rol', 'Your role')}: <b>{roleLabel(myRole)}</b> · <span className="muted">{en() ? ROLE[myRole].hint[1] : ROLE[myRole].hint[0]}</span></span>
          {data.myRole !== 'member' && <label className="ca-preview"><input type="checkbox" checked={asMember} onChange={(e) => setAsMember(e.target.checked)} /> {tx('Ver como miembro', 'Preview as member')}</label>}
        </div>

        <div className="ca-tabs" role="tablist">
          {([['people', tx('Personas', 'People')], ['profile', tx('Perfil de la empresa', 'Company profile')], ['perms', tx('Roles y permisos', 'Roles & permissions')]] as const).map(([k, l]) => (
            <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => go(k)}>{l}</button>
          ))}
        </div>

        {tab === 'people' && <People orgId={orgId} data={data} reload={load} canEdit={canEdit} myRole={myRole} />}
        {tab === 'profile' && <ProfileEditor orgId={orgId} org={data.org} canEdit={canEdit} field={field} onField={() => go('profile')} onSaved={(org) => setData((was) => (was ? { ...was, org } : was))} />}
        {tab === 'perms' && <Perms />}
      </div>
    </div>
  );
}

function People({ orgId, data, reload, canEdit, myRole }: { orgId: string; data: OrgAdminDTO; reload: () => Promise<void>; canEdit: boolean; myRole: Role }) {
  const meId = useClient((s) => s.data?.me.id);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<'all' | Role | 'invited' | 'suspended'>('all');
  const [menu, setMenu] = useState<string | null>(null);
  const [invite, setInvite] = useState('');
  const [inviteRole, setInviteRole] = useState<'member' | 'admin'>('member');
  const [busy, setBusy] = useState(false);
  const rows: Row[] = useMemo(() => [
    ...data.members.map((m): Row => ({ key: m.userId, userId: m.userId, inviteId: null, name: m.name, email: m.email ?? '', title: m.title, role: m.role, status: m.status, lastDay: m.lastActiveDay ?? null })),
    ...data.invitations.map((i): Row => ({ key: i.id, userId: null, inviteId: i.id, name: i.email.split('@')[0]!, email: i.email, title: null, role: i.role, status: 'invited', lastDay: null })),
  ], [data]);
  const match = (m: Row, f: typeof filter) => (f === 'all' ? m.status !== 'suspended' : f === 'invited' || f === 'suspended' ? m.status === f : m.role === f && m.status === 'active');
  const list = rows.filter((m) => (!q || `${m.name} ${m.email} ${m.title ?? ''}`.toLowerCase().includes(q.toLowerCase())) && match(m, filter));
  const owners = rows.filter((m) => m.role === 'owner' && m.status === 'active').length;
  /** `msg`: qué decir cuando sale bien. true: quedó hecho. */
  const act = async <T,>(fn: () => Promise<T>, msg: string | ((r: T) => string | null)) => {
    setMenu(null); setBusy(true);
    try {
      const r = await fn(), text = typeof msg === 'string' ? msg : msg(r);
      await reload();
      if (text) toast(text);
      return true;
    } catch (e: any) {
      toast(errorText(e));
      // Lo que se veía ya no es así: otra persona se adelantó.
      if (e?.status === 409) await reload();
      return false;
    } finally { setBusy(false); }
  };
  const [unsent, setUnsent] = useState<{ email: string; url: string }[]>([]);
  /** Si el correo no salió no se dice que se envió: la invitación sirve igual y queda su enlace a mano. */
  const mailed = (email: string, r: { emailSent: boolean; url?: string }, sent: string) => {
    setUnsent(!r.emailSent && r.url ? [{ email, url: r.url }] : []);
    return r.emailSent ? sent : r.url ? null : t('dlg.emailFailed', { email });
  };
  // Alguien pidió entrar, o ya le contestó otra persona que administra: con cada cambio en mis empresas se vuelve a pedir.
  const orgs = useClient((s) => s.data?.organizations), seenOrgs = useRef(orgs);
  useEffect(() => { if (seenOrgs.current !== orgs) { seenOrgs.current = orgs; void reload(); } }, [orgs]); // eslint-disable-line react-hooks/exhaustive-deps
  const base = `/organizations/${orgId}`;
  return (
    <div className="ca-section">
      {canEdit && !!data.requests?.length && <JoinRequests list={data.requests} busy={busy} answer={(r, accept) => void act(() => client.answerJoinRequest(orgId, r.userId, accept),
        accept ? tx(`${r.name} ya está en la empresa`, `${r.name} is now in the company`) : tx(`${r.name} no entra. Se lo decimos en su inicio.`, `${r.name} stays out. We tell them on their home page.`))} />}
      {canEdit && (
        <form className="ca-invite" onSubmit={(e) => {
          e.preventDefault();
          const email = invite.trim();
          if (!email) return;
          void act(() => client.createOrgInvitation(orgId, { email, role: inviteRole, lang: en() ? 'en' : 'es' }),
            (r) => mailed(email, r, tx(`Invitación enviada a ${email} como ${roleLabel(inviteRole)}`, `Invite sent to ${email} as ${roleLabel(inviteRole)}`))).then((ok) => { if (ok) setInvite(''); });
        }}>
          <span className="ca-invite-ic">✉️</span>
          <input className="input" type="email" required placeholder={tx('Invitar por correo: nombre@empresa.com', 'Invite by email: name@company.com')} value={invite} onChange={(e) => setInvite(e.target.value)} />
          <select className="input" value={inviteRole} onChange={(e) => setInviteRole(e.target.value as 'member' | 'admin')}>
            {(['member', 'admin'] as const).map((r) => <option key={r} value={r}>{roleLabel(r)}</option>)}
          </select>
          <button className="btn primary" disabled={busy}>{tx('Invitar', 'Invite')}</button>
        </form>
      )}
      <UnsentInvites list={unsent} />
      <div className="ca-tools">
        <input className="input" type="search" placeholder={tx('Buscar persona, correo o cargo…', 'Search person, email or title…')} value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="ca-chips">
          {(['all', 'owner', 'admin', 'member', ...(canEdit ? ['invited', 'suspended'] as const : [])] as const).map((f) => (
            <button key={f} className={filter === f ? 'on' : ''} onClick={() => setFilter(f)}>
              {f === 'all' ? tx('Todos', 'All') : f === 'invited' ? tx('Invitados', 'Invited') : f === 'suspended' ? tx('Desactivados', 'Deactivated') : `${ROLE[f].icon} ${roleLabel(f)}`}<span>{rows.filter((m) => match(m, f)).length}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="ca-list">
        {list.map((m) => {
          const isMe = m.userId === meId;
          // Lo mismo que valida el API: los dueños solo los toca otro dueño; nadie se desactiva a sí mismo.
          const canTouch = canEdit && !isMe && (myRole === 'owner' || m.role !== 'owner');
          const lower = myRole === 'owner' || RANK[m.role] < RANK[myRole];
          const seen = m.status === 'active' ? ago(m.lastDay) : '';
          return (
            <div key={m.key} className={`ca-row ${m.status === 'suspended' ? 'deactivated' : m.status}`}>
              <span className="ca-av" style={{ background: m.role === 'owner' ? '#b7791f' : m.role === 'admin' ? 'var(--c)' : '#8b95a1' }}>{initials(m.name)}</span>
              <span className="ca-who">
                <b>{m.name}{isMe ? tx(' (tú)', ' (you)') : ''}</b>
                <span className="small muted ellipsis">{[m.title, m.email].filter(Boolean).join(' · ')}</span>
              </span>
              <span className="ca-seen small muted">{m.status === 'invited' ? tx('Invitación pendiente', 'Invite pending') : m.status === 'suspended' ? tx('Desactivado', 'Deactivated') : seen}</span>
              <span className={`ca-role r-${m.role}`} title={en() ? ROLE[m.role].hint[1] : ROLE[m.role].hint[0]}>{ROLE[m.role].icon} {roleLabel(m.role)}</span>
              {canTouch ? (
                <span className="ca-menu-wrap">
                  <button className="icon-btn" disabled={busy} aria-label={tx('Acciones', 'Actions')} onClick={() => setMenu(menu === m.key ? null : m.key)}>⋯</button>
                  {menu === m.key && (
                    <div className="ca-menu" onMouseLeave={() => setMenu(null)}>
                      {m.status !== 'invited' && <>
                        <div className="ca-menu-k">{tx('Cambiar rol', 'Change role')}</div>
                        {(['owner', 'admin', 'member'] as Role[]).filter((r) => r !== 'owner' || myRole === 'owner').map((r) => (
                          <button key={r} className={m.role === r ? 'on' : ''} disabled={m.role === r || (m.role === 'owner' && owners <= 1)}
                            onClick={() => void act(() => client.request(`${base}/members/${m.userId}/role`, { method: 'PUT', json: { role: r } }), tx(`${m.name} ahora es ${roleLabel(r)}`, `${m.name} is now ${roleLabel(r)}`))}>
                            <span>{ROLE[r].icon}</span><span className="grow">{roleLabel(r)}<small>{en() ? ROLE[r].hint[1] : ROLE[r].hint[0]}</small></span>{m.role === r && '✓'}
                          </button>
                        ))}
                        <hr />
                      </>}
                      {m.status === 'invited' && <button onClick={() => void act(() => client.resendInvitation('organizations', orgId, m.inviteId!), (r) => mailed(m.email, r, tx('Invitación reenviada', 'Invite resent')))}>↻ {tx('Reenviar invitación', 'Resend invite')}</button>}
                      {m.status === 'active' && lower && <button onClick={() => void act(() => client.request(`${base}/members/${m.userId}/sign-out`, { method: 'POST', json: {} }), tx(`Se cerraron las sesiones de ${m.name}`, `${m.name} was signed out`))}>⎋ {tx('Cerrar sus sesiones', 'Sign out everywhere')}</button>}
                      {m.status === 'active' && lower && <button className="danger" onClick={async () => {
                        if (!(await askYes(tx(`¿Desactivar a ${m.name}? Se le cierran las sesiones y no podrá entrar hasta que se reactive su cuenta. No se borra nada de lo que escribió.`, `Deactivate ${m.name}? They are signed out and can't get in until reactivated. Nothing they wrote is deleted.`), tx('Desactivar', 'Deactivate')))) return;
                        void act(() => client.request(`${base}/members/${m.userId}/suspend`, { method: 'POST', json: {} }), tx(`${m.name} quedó desactivado`, `${m.name} was deactivated`));
                      }}>⊘ {tx('Desactivar', 'Deactivate')}</button>}
                      {m.status === 'suspended' && <button onClick={() => void act(() => client.request(`${base}/members/${m.userId}/reactivate`, { method: 'POST' }), tx(`${m.name} volvió a estar activo`, `${m.name} is active again`))}>↺ {tx('Reactivar', 'Reactivate')}</button>}
                      {m.status === 'invited' && <button className="danger" onClick={() => void act(() => client.request(`${base}/invitations/${m.inviteId}`, { method: 'DELETE' }), tx('Invitación cancelada', 'Invite canceled'))}>✕ {tx('Cancelar invitación', 'Cancel invite')}</button>}
                    </div>
                  )}
                </span>
              ) : <span className="ca-menu-wrap" />}
            </div>
          );
        })}
        {!list.length && <div className="hint">{tx('Nadie con ese filtro.', 'Nobody matches.')}</div>}
      </div>
      {owners <= 1 && canEdit && <p className="small muted">🔒 {tx('Siempre debe quedar al menos un dueño.', 'There must always be at least one owner.')}</p>}
    </div>
  );
}

/**
 * Quienes comprobaron un correo del dominio que la empresa dice tener y piden entrar (docs/REGISTRO.md). Vienen de afuera: el correo se lee completo,
 * que es con lo que se decide.
 */
export function JoinRequests({ list, busy, answer }: { list: OrgJoinRequestDTO[]; busy: boolean; answer: (r: OrgJoinRequestDTO, accept: boolean) => void }) {
  return (
    <section className="ca-asks" aria-label={tx('Piden entrar a la empresa', 'Asking to join the company')}>
      <div className="ca-asks-head"><b>{list.length === 1 ? tx('Una persona pide entrar', 'One person asks to join') : tx(`${list.length} personas piden entrar`, `${list.length} people ask to join`)}</b>
        <span className="small muted">{list.length === 1 ? tx('Ya comprobó que ese correo es suyo.', 'They already proved that email is theirs.') : tx('Ya comprobaron que esos correos son suyos.', 'They already proved those emails are theirs.')} {tx('Quien agregues entra como Miembro.', 'Whoever you add joins as a Member.')}</span></div>
      {list.map((r) => (
        <div key={r.userId} className="ca-ask">
          {r.avatarUrl ? <img className="ca-av" src={apiUrl(r.avatarUrl)} alt="" /> : <span className="ca-av" style={{ background: '#8b95a1' }} aria-hidden>{initials(r.name)}</span>}
          <span className="ca-who"><b>{r.name}</b><span className="small ca-ask-mail">{r.email}</span></span>
          <span className="ca-ask-acts">
            <button className="btn small primary" disabled={busy} onClick={() => answer(r, true)}>{tx('Agregar', 'Add')}</button>
            <button className="btn small" disabled={busy} onClick={() => answer(r, false)}>{tx('No la conozco', 'I don’t know them')}</button>
          </span>
        </div>
      ))}
    </section>
  );
}

/** Lo que se puede traer de la página de la empresa. */
const FROM_SITE = ['cover', 'logo', 'tagline', 'description', 'industry', 'city', 'founded', 'color', 'links', 'offers'] as const;

/**
 * El perfil que ven las otras empresas (docs/GRUPOS.md). Se llena leyendo la página web o por partes; a la derecha se ve tal como queda,
 * pintado con las mismas piezas de la ficha. El logo y los papeles se guardan al subirlos; lo demás, con «Guardar cambios».
 */
interface Editing { f: Form; /** Lo guardado de lo que se partió. */ base: OrgProfileDTO; /** El logo que trajo la página espera, como lo demás, a que se guarde. */ face: ShowPhotoDTO | null }
/** Lo escrito sigue en memoria aunque se pase a otra pantalla: también cuenta. */
const unsavedOf = new Set<string>();
holding.add(() => unsavedOf.size > 0);
onOtherAccount(() => unsavedOf.clear());
function ProfileEditor({ orgId, org, canEdit, field, onField, onSaved }: { orgId: string; org: OrgProfileDTO; canEdit: boolean; /** A qué campo llegó. */ field: string | null; onField: () => void; onSaved: (o: OrgProfileDTO) => void }) {
  // Lo escrito sigue aquí al pasar a «Personas» o a otra pantalla y volver.
  const [{ f, base, face }, put] = useKept<Editing>(`profile:${orgId}`, () => ({ f: toForm(org), base: org, face: null }));
  const [saving, setSaving] = useState(false), [up, setUp] = useState(0), [papers, setPapers] = useState<OrgDocumentDTO[]>([]), logo = face ? photoSrc(face.url) : org.logoUrl, setFace = (x: ShowPhotoDTO | null) => put((was) => ({ ...was, face: x }));
  const file = useRef<HTMLInputElement>(null), box = useRef<HTMLDivElement>(null), owner: ShowOwner = { kind: 'company', id: orgId };
  // Lo que llega del servidor (se subió el logo, se volvió a esta pantalla) entra en lo que nadie ha tocado aquí.
  useEffect(() => { put((x) => (x.base === org ? x : { ...x, f: mergeForm(toForm(x.base), x.f, toForm(org)), base: org })); }, [org, put]);
  useEffect(() => { let live = true; client.loadCompany(orgId).then((p) => { if (live) setPapers(p.documents ?? []); }, () => {}); return () => { live = false; }; }, [orgId]);
  // «＋ Página web» en la ficha llega con ?campo=website.
  useEffect(() => { if (field) requestAnimationFrame(() => { box.current?.querySelector(`[data-field="${CSS.escape(field)}"]`)?.scrollIntoView({ block: 'start' }); onField(); }); }, [field]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (p: Partial<Form> | ((now: Form) => Partial<Form>)) => { put((x) => ({ ...x, f: { ...x.f, ...(typeof p === 'function' ? p(x.f) : p) } })); }, dirty = !!face || !same(f, toForm(base));
  useStay(dirty || up > 0);
  useEffect(() => { if (dirty) unsavedOf.add(orgId); else unsavedOf.delete(orgId); }, [dirty, orgId]);
  const preview = asCompany({ ...org, logoUrl: logo, name: f.name, tagline: f.tagline || null, color: f.color, industry: f.industry || null, city: f.city || null, size: f.size || null, founded: Number(f.founded) || null, description: f.description || null, offers: f.offers });
  async function save() {
    const lack = lacking(f), year = Number(f.founded);
    if (lack) return showLack(box.current, lack);
    if (year && (year < 1000 || year > new Date().getFullYear())) { toast(tx('Revisa el año de fundación: va con cuatro cifras, como 1998', 'Check the founding year: four digits, like 1998')); return; }
    setSaving(true);
    try {
      // Otra persona pudo guardar mientras tanto: se parte de lo que hay ahora, y solo viaja lo que cambió.
      const sent = put((x) => x), o = await client.saveCompany(orgId, companyPatch(sent.base, sent.f, await client.loadCompany(orgId, true)));
      // Lo que se siguió escribiendo mientras respondía se queda, como cambio sin guardar.
      put((x) => ({ ...x, f: mergeForm(sent.f, x.f, toForm(o)), base: o })); onSaved(o);
      // El logo que trajo la página va de último: si lo demás no se pudo guardar, no cambia solo.
      if (face) { await fetch(photoSrc(face.url)).then((x) => x.blob()).then(putLogo); put((x) => (x.face === face ? { ...x, face: null } : x)); }
      toast(tx('Perfil guardado', 'Profile saved'));
    } catch (e) { toast(errorText(e)); } finally { setSaving(false); }
  }
  const putLogo = (img: Blob) => client.request<OrgProfileDTO>(`/organizations/${orgId}/logo`, { method: 'POST', body: img, headers: { 'content-type': img.type || 'image/png' } }).then(onSaved);
  async function upload(img: File) {
    if (img.size > 3 * 1024 * 1024) { toast(tx('La imagen pesa más de 3 MB', 'The image is over 3 MB')); return; }
    setSaving(true);
    try { await putLogo(img); setFace(null); toast(tx('Logo actualizado', 'Logo updated')); } catch (e) { toast(errorText(e)); } finally { setSaving(false); }
  }
  // Lo que ofrecen se suma a lo que ya había; lo demás reemplaza el campo que se marcó.
  const bring = ({ logo: found, founded, offers, links, website, ...rest }: Brought) => {
    set((now) => ({ ...(Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== null && v !== undefined)) as Partial<Form>), ...(founded ? { founded: String(founded) } : {}),
      ...(now.website.trim() ? {} : { website }), ...(links ? { links: addLinks(now.links, links) } : {}), ...(offers ? { offers: addOffers(now.offers, offers) } : {}) }));
    if (found) setFace(found);
  };
  const facts = [f.industry, f.city, f.size && sizeText(f.size, locale()), f.founded && t('co.since', { year: f.founded })].filter(Boolean), common = { owner, show: f, set, hold: (d: 1 | -1) => setUp((n) => n + d) }, offers = f.offers.filter((o) => o.name.trim());
  const seen = (
    <div className="ca-preview-card">
      <div className="ca-k">{t('sw.preview')}</div>
      <div className="ca-pv">
        <div className="sw-head">
          <Banner photo={f.cover} logo={logo} mark={org.mark} color={f.color} />
          <div className="sw-face"><CompanyLogo c={preview} size={72} /></div>
          <div className="sw-name">{f.name || '—'}</div>
          {f.tagline && <p className="sw-tagline">{f.tagline}</p>}
          {facts.length > 0 && <div className="sw-facts">{facts.map((x) => <span key={x}>{x}</span>)}</div>}
          <Sites website={f.website} links={f.links.filter(Boolean)} name={f.name} />
        </div>
        {f.description && <LongText text={f.description} />}
        {offers.length > 0 && <Offers list={offers} color={f.color} n={canEdit ? 2 : 4} />}
        <Gallery photos={f.gallery} />
      </div>
    </div>
  );
  if (!canEdit) return <div className="ca-section ca-profile"><div className="ca-ro">🔒 {tx('Solo dueños y administradores pueden editar el perfil. Pídeselo a uno de ellos.', 'Only owners and admins can edit the profile. Ask one of them.')}</div><div className="ca-only">{seen}</div></div>;
  return (
    <div className="ca-section ca-profile" ref={box}>
      <div className="ca-grid">
        <div className="ca-form">
          <SiteImport owner={owner} website={f.website} only={FROM_SITE} onUse={bring}
            has={{ cover: !!f.cover, logo: !!org.logoUrl, tagline: !!f.tagline, description: !!f.description, industry: !!f.industry, city: !!f.city, founded: !!f.founded, color: !!org.color, links: f.links.length > 0, offers: f.offers.length > 0 }} />
          <CoverField {...common} logo={logo} mark={org.mark} color={f.color} />
          <Block id="logo" title="Logo">
            <div className="ca-logo-row">
              <CompanyLogo c={preview} size={72} />
              <div className="ca-logo-acts">
                <span className="small muted">{tx('PNG, JPG o WebP cuadrado, mínimo 256 px y hasta 3 MB. Se ve en grupos, mensajes y el perfil.', 'Square PNG, JPG or WebP, at least 256 px and up to 3 MB. Shown in groups, messages and the profile.')}</span>
                <span className="row">
                  <button type="button" className="btn small" disabled={saving} onClick={() => file.current?.click()}>{org.logoUrl ? tx('Cambiar logo', 'Change logo') : tx('Subir logo', 'Upload logo')}</button>
                  {(org.logoUrl || face) && <button type="button" className="btn small ghost" disabled={saving} onClick={() => face ? setFace(null) : void client.request<OrgProfileDTO>(`/organizations/${orgId}/logo`, { method: 'DELETE' }).then(onSaved, (e) => toast(errorText(e)))}>{tx('Quitar', 'Remove')}</button>}
                  <label className="ca-color">{tx('Color', 'Color')} <input type="color" value={f.color} onChange={(e) => set({ color: e.target.value })} /></label>
                  <input ref={file} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => { const x = e.target.files?.[0]; e.target.value = ''; if (x) void upload(x); }} />
                </span>
              </div>
            </div>
          </Block>
          <Block id="about" title={tx('Quiénes son', 'Who you are')}>
            <label>{tx('Nombre', 'Name')}<input className="input" maxLength={120} value={f.name} onChange={(e) => set({ name: e.target.value })} /></label>
            <label>{tx('Lema (una línea)', 'Tagline (one line)')}<input className="input" maxLength={140} value={f.tagline} onChange={(e) => set({ tagline: e.target.value })} /></label>
            <label>{tx('Descripción', 'Description')}<textarea className="input" rows={4} maxLength={600} value={f.description} onChange={(e) => set({ description: e.target.value })} /><span className="small muted">{f.description.length}/600</span></label>
            <div className="ca-2">
              <label>{tx('Sector', 'Industry')}<input className="input" maxLength={60} value={f.industry} onChange={(e) => set({ industry: e.target.value })} /></label>
              <label>{tx('Ciudad', 'City')}<input className="input" maxLength={60} value={f.city} onChange={(e) => set({ city: e.target.value })} /></label>
            </div>
            <div className="ca-2">
              <label>{tx('Tamaño', 'Size')}<select className="input" value={f.size} onChange={(e) => set({ size: e.target.value })}><option value="">—</option>{ORG_SIZES.map((x) => <option key={x} value={x}>{sizeText(x, locale())}</option>)}</select></label>
              <label>{tx('Año de fundación', 'Founded in')}<input className="input" inputMode="numeric" maxLength={4} placeholder="1998" value={f.founded} onChange={(e) => set({ founded: e.target.value.replace(/\D/g, '') })} /></label>
            </div>
          </Block>
          <SiteField {...common} />
          <OffersField {...common} title={t('sw.gap.offers')} />
          <GalleryField {...common} />
          <ContactsField orgId={orgId} list={f.contacts} set={(contacts) => set({ contacts })} />
          <PapersField orgId={orgId} list={papers} set={setPapers} />
          {dirty && <div className="ca-save"><span className="grow small muted">{tx('Tienes cambios sin guardar', 'You have unsaved changes')}</span><button type="button" className="btn" disabled={saving} onClick={() => put((x) => ({ ...x, f: toForm(x.base), face: null }))}>{tx('Descartar', 'Discard')}</button><button type="button" className="btn primary" disabled={saving || up > 0 || f.name.trim().length < 2} onClick={() => void save()}>{up ? t('sw.uploading') : tx('Guardar cambios', 'Save changes')}</button></div>}
        </div>
        {seen}
      </div>
    </div>
  );
}

function Perms() {
  const roles: Role[] = ['owner', 'admin', 'member'];
  return (
    <div className="ca-section">
      <div className="ca-role-cards">
        {roles.map((r) => <div key={r} className={`ca-role-card r-${r}`}><span className="ca-role-ic">{ROLE[r].icon}</span><b>{roleLabel(r)}</b><span className="small muted">{en() ? ROLE[r].hint[1] : ROLE[r].hint[0]}</span></div>)}
      </div>
      <table className="ca-perms">
        <thead><tr><th>{tx('Qué puede hacer', 'What they can do')}</th>{roles.map((r) => <th key={r}>{ROLE[r].icon}<br />{roleLabel(r)}</th>)}</tr></thead>
        <tbody>{PERMS.map(([es, e, who]) => <tr key={es}><td>{en() ? e : es}</td>{roles.map((r) => <td key={r} className={who.includes(r) ? 'yes' : 'no'}>{who.includes(r) ? '✓' : '—'}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}
