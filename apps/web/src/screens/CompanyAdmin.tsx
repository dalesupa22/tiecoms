/**
 * CH102 «Administrar empresa» en /empresa/:orgId.
 * - Personas: quién está, su rol (Dueño, Administrador, Miembro), invitaciones pendientes y acciones por persona.
 * - Perfil: logo, nombre, lema, web, descripción y productos/servicios (lo que ven las otras empresas en los grupos).
 * - Permisos: qué puede hacer cada rol. Solo dueños y administradores editan; los miembros ven todo en lectura.
 * Datos: GET /organizations/:id/admin. Las reglas reales (quién puede qué) las aplica el API (modules/company.ts).
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { OrgAdminDTO, OrgOfferDTO, OrgProfileDTO, OrgRole } from '@tiecoms/contracts';
import { client, useClient } from '../app-client.ts';
import { errorText, locale } from '../i18n.ts';
import { toast } from '../menu.tsx';
import { navigate } from '../router.ts';
import { CompanyLogo, asCompany } from './WaCompanies.tsx';

type Role = OrgRole;
type Status = 'active' | 'suspended' | 'invited';
interface Row { key: string; userId: string | null; inviteId: string | null; name: string; email: string; title: string | null; role: Role; status: Status; lastSeenAt: string | null }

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
const ago = (iso?: string | null) => {
  if (!iso) return '';
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (m < 5) return tx('en línea', 'online');
  if (m < 60) return tx(`hace ${m} min`, `${m} min ago`);
  if (m < 1440) return tx(`hace ${Math.round(m / 60)} h`, `${Math.round(m / 60)} h ago`);
  return tx(`hace ${Math.round(m / 1440)} d`, `${Math.round(m / 1440)} d ago`);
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

export function CompanyAdminScreen({ orgId }: { orgId: string }) {
  const [data, setData] = useState<OrgAdminDTO | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tab, setTab] = useState<'people' | 'profile' | 'perms'>(() => {
    const q = new URLSearchParams(location.search).get('tab');
    return q === 'profile' || q === 'perms' ? q : 'people';
  });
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
            <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>
          ))}
        </div>

        {tab === 'people' && <People orgId={orgId} data={data} reload={load} canEdit={canEdit} myRole={myRole} />}
        {tab === 'profile' && <ProfileEditor orgId={orgId} org={data.org} canEdit={canEdit} onSaved={(org) => setData({ ...data, org })} />}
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
    ...data.members.map((m): Row => ({ key: m.userId, userId: m.userId, inviteId: null, name: m.name, email: m.email ?? '', title: m.title, role: m.role, status: m.status, lastSeenAt: m.lastActiveAt })),
    ...data.invitations.map((i): Row => ({ key: i.id, userId: null, inviteId: i.id, name: i.email.split('@')[0]!, email: i.email, title: null, role: i.role, status: 'invited', lastSeenAt: null })),
  ], [data]);
  const match = (m: Row, f: typeof filter) => (f === 'all' ? m.status !== 'suspended' : f === 'invited' || f === 'suspended' ? m.status === f : m.role === f && m.status === 'active');
  const list = rows.filter((m) => (!q || `${m.name} ${m.email} ${m.title ?? ''}`.toLowerCase().includes(q.toLowerCase())) && match(m, filter));
  const owners = rows.filter((m) => m.role === 'owner' && m.status === 'active').length;
  const act = async (fn: () => Promise<unknown>, msg: string) => {
    setMenu(null); setBusy(true);
    try { await fn(); await reload(); toast(msg); } catch (e) { toast(errorText(e)); } finally { setBusy(false); }
  };
  const base = `/organizations/${orgId}`;
  return (
    <div className="ca-section">
      {canEdit && (
        <form className="ca-invite" onSubmit={(e) => {
          e.preventDefault();
          const email = invite.trim();
          if (!email) return;
          void act(() => client.request(`${base}/invitations`, { method: 'POST', json: { email, role: inviteRole, lang: en() ? 'en' : 'es' } }),
            tx(`Invitación enviada a ${email} como ${roleLabel(inviteRole)}`, `Invite sent to ${email} as ${roleLabel(inviteRole)}`)).then(() => setInvite(''));
        }}>
          <span className="ca-invite-ic">✉️</span>
          <input className="input" type="email" required placeholder={tx('Invitar por correo: nombre@empresa.com', 'Invite by email: name@company.com')} value={invite} onChange={(e) => setInvite(e.target.value)} />
          <select className="input" value={inviteRole} onChange={(e) => setInviteRole(e.target.value as 'member' | 'admin')}>
            {(['member', 'admin'] as const).map((r) => <option key={r} value={r}>{roleLabel(r)}</option>)}
          </select>
          <button className="btn primary" disabled={busy}>{tx('Invitar', 'Invite')}</button>
        </form>
      )}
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
          const seen = m.status === 'active' ? ago(m.lastSeenAt) : '';
          return (
            <div key={m.key} className={`ca-row ${m.status === 'suspended' ? 'deactivated' : m.status}`}>
              <span className="ca-av" style={{ background: m.role === 'owner' ? '#b7791f' : m.role === 'admin' ? 'var(--c)' : '#8b95a1' }}>{initials(m.name)}
                {seen === tx('en línea', 'online') && <i className="ca-online" />}
              </span>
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
                      {m.status === 'invited' && <button onClick={() => void act(() => client.request(`${base}/invitations/${m.inviteId}/resend`, { method: 'POST' }), tx('Invitación reenviada', 'Invite resent'))}>↻ {tx('Reenviar invitación', 'Resend invite')}</button>}
                      {m.status === 'active' && lower && <button onClick={() => void act(() => client.request(`${base}/members/${m.userId}/sign-out`, { method: 'POST', json: {} }), tx(`Se cerraron las sesiones de ${m.name}`, `${m.name} was signed out`))}>⎋ {tx('Cerrar sus sesiones', 'Sign out everywhere')}</button>}
                      {m.status === 'active' && lower && <button className="danger" onClick={() => {
                        if (!confirm(tx(`¿Desactivar a ${m.name}? Se le cierran las sesiones y no podrá entrar hasta que lo reactives. No se borra nada de lo que escribió.`, `Deactivate ${m.name}? They are signed out and can't get in until reactivated. Nothing they wrote is deleted.`))) return;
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

interface Form { name: string; tagline: string; website: string; industry: string; city: string; size: string; description: string; color: string; offers: OrgOfferDTO[] }
const toForm = (o: OrgProfileDTO): Form => ({
  name: o.name, tagline: o.tagline ?? '', website: o.website ?? '', industry: o.industry ?? '', city: o.city ?? '', size: o.size ?? '',
  description: o.description ?? '', color: o.color ?? o.colorBg, offers: o.offers,
});
const SIZES = ['1–10 personas', '11–50 personas', '51–200 personas', '201–1.000 personas', 'Más de 1.000'];

function ProfileEditor({ orgId, org, canEdit, onSaved }: { orgId: string; org: OrgProfileDTO; canEdit: boolean; onSaved: (o: OrgProfileDTO) => void }) {
  const [f, setF] = useState<Form>(() => toForm(org));
  const [saving, setSaving] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  useEffect(() => setF(toForm(org)), [org]);
  const set = (p: Partial<Form>) => setF({ ...f, ...p });
  const setOffer = (i: number, p: Partial<OrgOfferDTO>) => set({ offers: f.offers.map((o, j) => (j === i ? { ...o, ...p } : o)) });
  const dirty = JSON.stringify(f) !== JSON.stringify(toForm(org));
  const ro = !canEdit;
  const preview = asCompany({ ...org, name: f.name, tagline: f.tagline || null, color: f.color, industry: f.industry || null, city: f.city || null, size: f.size || null, description: f.description || null, offers: f.offers });
  async function save() {
    setSaving(true);
    try {
      const o = await client.request<OrgProfileDTO>(`/organizations/${orgId}/profile`, { method: 'PUT', json: {
        ...(f.name.trim() !== org.name ? { name: f.name.trim() } : {}),
        tagline: f.tagline, website: f.website, industry: f.industry, city: f.city, size: f.size, description: f.description, color: f.color,
        offers: f.offers.filter((x) => x.name.trim()).map((x) => ({ icon: x.icon || '•', name: x.name.trim(), desc: x.desc.trim(), tag: x.tag ?? null })),
      } });
      onSaved(o); toast(tx('Perfil guardado', 'Profile saved'));
    } catch (e) { toast(errorText(e)); } finally { setSaving(false); }
  }
  async function upload(img: File) {
    if (img.size > 3 * 1024 * 1024) { toast(tx('La imagen pesa más de 3 MB', 'The image is over 3 MB')); return; }
    setSaving(true);
    try { onSaved(await client.request<OrgProfileDTO>(`/organizations/${orgId}/logo`, { method: 'POST', body: img, headers: { 'content-type': img.type || 'image/png' } })); toast(tx('Logo actualizado', 'Logo updated')); }
    catch (e) { toast(errorText(e)); } finally { setSaving(false); }
  }
  return (
    <div className="ca-section ca-profile">
      {ro && <div className="ca-ro">🔒 {tx('Solo dueños y administradores pueden editar el perfil. Pídeselo a uno de ellos.', 'Only owners and admins can edit the profile. Ask one of them.')}</div>}
      <div className="ca-grid">
        <div className="ca-form">
          <div className="ca-logo-row">
            <CompanyLogo c={preview} size={72} />
            <div className="ca-logo-acts">
              <b>{tx('Logo', 'Logo')}</b>
              <span className="small muted">{tx('PNG, JPG o WebP cuadrado, mínimo 256 px y hasta 3 MB. Se ve en grupos, mensajes y el perfil.', 'Square PNG, JPG or WebP, at least 256 px and up to 3 MB. Shown in groups, messages and the profile.')}</span>
              {!ro && <span className="row">
                <button className="btn small" disabled={saving} onClick={() => file.current?.click()}>{org.logoUrl ? tx('Cambiar logo', 'Change logo') : tx('Subir logo', 'Upload logo')}</button>
                {org.logoUrl && <button className="btn small ghost" disabled={saving} onClick={() => void client.request<OrgProfileDTO>(`/organizations/${orgId}/logo`, { method: 'DELETE' }).then(onSaved, (e) => toast(errorText(e)))}>{tx('Quitar', 'Remove')}</button>}
                <label className="ca-color">{tx('Color', 'Color')} <input type="color" value={f.color} onChange={(e) => set({ color: e.target.value })} /></label>
                <input ref={file} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => { const x = e.target.files?.[0]; e.target.value = ''; if (x) void upload(x); }} />
              </span>}
            </div>
          </div>
          <label>{tx('Nombre', 'Name')}<input className="input" disabled={ro} maxLength={120} value={f.name} onChange={(e) => set({ name: e.target.value })} /></label>
          <label>{tx('Lema (una línea)', 'Tagline (one line)')}<input className="input" disabled={ro} maxLength={140} value={f.tagline} onChange={(e) => set({ tagline: e.target.value })} /></label>
          <div className="ca-2">
            <label>{tx('Página web', 'Website')}<input className="input" disabled={ro} maxLength={200} placeholder="empresa.com" value={f.website} onChange={(e) => set({ website: e.target.value })} /></label>
            <label>{tx('Sector', 'Industry')}<input className="input" disabled={ro} maxLength={60} value={f.industry} onChange={(e) => set({ industry: e.target.value })} /></label>
          </div>
          <div className="ca-2">
            <label>{tx('Ciudad', 'City')}<input className="input" disabled={ro} maxLength={60} value={f.city} onChange={(e) => set({ city: e.target.value })} /></label>
            <label>{tx('Tamaño', 'Size')}<select className="input" disabled={ro} value={f.size} onChange={(e) => set({ size: e.target.value })}><option value="">—</option>{SIZES.map((s) => <option key={s}>{s}</option>)}</select></label>
          </div>
          <label>{tx('Descripción', 'Description')}<textarea className="input" disabled={ro} rows={4} maxLength={600} value={f.description} onChange={(e) => set({ description: e.target.value })} /><span className="small muted">{f.description.length}/600</span></label>
          <div className="ca-k">{tx('PRODUCTOS Y SERVICIOS', 'PRODUCTS & SERVICES')}</div>
          {f.offers.map((o, i) => (
            <div key={i} className="ca-offer">
              <input className="input ca-emoji" disabled={ro} value={o.icon} maxLength={4} onChange={(e) => setOffer(i, { icon: e.target.value })} />
              <div className="grow">
                <input className="input" disabled={ro} maxLength={60} value={o.name} placeholder={tx('Nombre', 'Name')} onChange={(e) => setOffer(i, { name: e.target.value })} />
                <input className="input" disabled={ro} maxLength={200} value={o.desc} placeholder={tx('Descripción corta', 'Short description')} onChange={(e) => setOffer(i, { desc: e.target.value })} />
              </div>
              {!ro && <button className="icon-btn" aria-label={tx('Quitar', 'Remove')} onClick={() => set({ offers: f.offers.filter((_, j) => j !== i) })}>×</button>}
            </div>
          ))}
          {!ro && f.offers.length < 12 && <button className="btn small" onClick={() => set({ offers: [...f.offers, { icon: '✨', name: '', desc: '' }] })}>＋ {tx('Agregar producto o servicio', 'Add product or service')}</button>}
          {!ro && dirty && <div className="ca-save"><span className="grow small muted">{tx('Tienes cambios sin guardar', 'You have unsaved changes')}</span><button className="btn" disabled={saving} onClick={() => setF(toForm(org))}>{tx('Descartar', 'Discard')}</button><button className="btn primary" disabled={saving || f.name.trim().length < 2} onClick={() => void save()}>{tx('Guardar cambios', 'Save changes')}</button></div>}
        </div>
        <div className="ca-preview-card" style={{ '--c': preview.color } as CSSProperties}>
          <div className="ca-k">{tx('ASÍ LO VEN LAS OTRAS EMPRESAS', 'HOW OTHER COMPANIES SEE IT')}</div>
          <div className="ca-pv">
            <div className="ca-pv-cover" />
            <div className="ca-pv-id"><span className="ca-pv-logo"><CompanyLogo c={preview} size={56} /></span><b>{f.name || '—'}</b><span className="small muted">{f.tagline}</span>
              <span className="small muted">{[f.industry, f.city, f.size].filter(Boolean).join(' · ')}</span></div>
            {f.description && <p className="small">{f.description}</p>}
            <div className="ca-pv-offers">{f.offers.filter((o) => o.name).map((o, i) => <span key={i}><i>{o.icon}</i>{o.name}</span>)}</div>
          </div>
        </div>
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
