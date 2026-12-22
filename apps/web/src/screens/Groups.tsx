import { useEffect, useMemo, useState, useSyncExternalStore, type FormEvent } from 'react';
import type { BootstrapDTO, ConversationDTO, CreateGroupRequest, InvitationPreviewDTO, IssueDTO, MessageDTO, OversightDTO, WorkspaceDTO } from '@tiecoms/contracts';
import { client, useClient } from '../app-client.ts';
import { errorText, getLang, locale, t, tn } from '../i18n.ts';
import { navigate, queryParam } from '../router.ts';
import { Avatar, Modal, OrgMark, conversationTitle, orgById, personById, timeLabel, isGgChat, isSelfChat } from '../ui.tsx';
import { openGgChat, openSelfChat } from './Assistant.tsx';
import { asset } from '../router.ts';
import { openDialog } from '../actions.tsx';
import { DndStrip } from './Silence.tsx';
import { copyText, menuProps, openMenuAt, toast, type MenuItem } from '../menu.tsx';
import { InviteDialog, NewIssueDialog } from '../later.tsx';
import { IssueCheck, issueQuickMenu, localIso } from '../issue-bits.tsx';
import { MentionsInbox, MessageText } from './Mentions.tsx';
import { QuickActions, QuickSearchField, QuickSearchSections } from './Quick.tsx';
import { inboxNow, useInbox, useInboxFilter, type HomeTab } from '../use-inbox.ts';
import { arrange, isPending, type InboxRow } from '../inbox.ts';
import { groupTree, type TreeCompany, type TreeSection } from '../group-tree.ts';
import { placeWorkspace } from '../places.ts';
import { ChatRow, Count, InboxFilters, InboxList, MarkAllButton, WaChatRow, openIssuesBy, useListSurface, useRowData, useSteadyPhotos } from './InboxList.tsx';
import { companySetups } from '../company-setup.ts';
import { Icon } from '../icons.tsx';
import { PhotoCropDialog, pickImage } from './PhotoCrop.tsx';
import { CompanySetupList } from './Welcome.tsx';

// ---------- Plegado (por dispositivo) ----------
// Un solo estado para la barra lateral, la pantalla Grupos y su botón de vista (se guardan en este dispositivo).
function persisted(key: string) {
  let value: Set<string> = (() => { try { return new Set<string>(JSON.parse(localStorage.getItem(key) ?? '[]')); } catch { return new Set<string>(); } })();
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set: (next: Set<string>) => { value = next; try { localStorage.setItem(key, JSON.stringify([...next])); } catch {} listeners.forEach((l) => l()); },
    subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; },
  };
}
const foldStore = persisted('tiecoms:folded');
// Asuntos bajo cada grupo: contraídos por defecto; se recuerdan los que la persona abre (por dispositivo).
const issuesStore = persisted('tiecoms:issuesOpen');
const useStore = (st: ReturnType<typeof persisted>) => useSyncExternalStore(st.subscribe, st.get);

function useFolded() {
  const folded = useStore(foldStore);
  return {
    folded,
    toggle: (k: string) => { const n = new Set(folded); if (n.has(k)) n.delete(k); else n.add(k); foldStore.set(n); },
  };
}
const toggleIssues = (id: string) => { const n = new Set(issuesStore.get()); if (n.has(id)) n.delete(id); else n.add(id); issuesStore.set(n); };
/** Los chats con sus tareas a la vista. `toggle` es siempre la misma función: las filas no se vuelven a pintar por ella. */
export const useIssuesOpen = () => ({ open: useStore(issuesStore), toggle: toggleIssues });

/** Plegar y desplegar todo el árbol (botón de vista, cabeceras de sección y empresas). */
function treeControls(sections: TreeSection[]): TreeMenu {
  const companies = sections.flatMap((x) => x.companies);
  const withIssues = () => { const by = openIssuesBy(client.getState().issues); return companies.flatMap((c) => c.rows.map((r) => r.id)).filter((id) => by.has(id)); };
  return {
    // Contraer todo deja visibles las secciones (solo pliega empresas).
    foldAll: () => { foldStore.set(new Set([...foldStore.get(), ...companies.map((c) => c.key)])); issuesStore.set(new Set()); },
    unfoldAll: () => { foldStore.set(new Set()); issuesStore.set(new Set(withIssues())); },
    showIssues: () => issuesStore.set(new Set(withIssues())),
    hideIssues: () => issuesStore.set(new Set()),
  };
}

/** Botón de vista (plegar y desplegar), aparte de ✎ y «＋», que son para escribir y crear. */
export function GroupsViewButton({ tab = 'all', withView = false }: { tab?: HomeTab; withView?: boolean }) {
  const label = withView ? t('inbox.view') : t('grp.foldMenu');
  return (
    <button className="icon-btn view-btn" title={label} aria-label={label} aria-haspopup="menu"
      onClick={(e) => {
        const s = client.getState();
        const r = e.currentTarget.getBoundingClientRect();
        const tree = viewStore.get() === 'tree';
        // En la barra de la web: Lista | Árbol arriba y, en Árbol, plegar y desplegar debajo.
        const view: MenuItem[] = withView ? [
          ...(['list', 'tree'] as const).map((v) => ({ label: t(v === 'list' ? 'inbox.list' : 'inbox.tree'), icon: viewStore.get() === v ? '✓' : '', onSelect: () => viewStore.set(v) })),
          ...(tree ? [{ divider: true } as MenuItem] : []),
        ] : [];
        openMenuAt(r.left, r.bottom + 4, [...view, ...(tree || !withView ? treeMenuItems(treeControls(groupTree(s.data!, inboxNow().rows, undefined, tab === 'unread'))) : [])]);
      }}>☰</button>
  );
}

// ---------- Vista del árbol ----------
export function GroupsTree({ tab = 'all', activeConv = null }: { tab?: HomeTab; activeConv?: string | null }) {
  const d = useClient((s) => s.data)!;
  const { rows } = useInbox();
  const { dir, groups, day, issues } = useRowData();
  const { folded, toggle } = useFolded();
  const issuesOpen = useIssuesOpen();
  const { still, surface } = useListSurface();
  const photos = useSteadyPhotos(rows, activeConv, still);
  const unreadOnly = tab === 'unread';
  const sections = useMemo(() => groupTree(d, rows, (r) => photos.get(r.id) ?? r.sum, unreadOnly), [d, rows, photos, unreadOnly]);
  // Los chats de WhatsApp movidos a Grupos van en su propio bloque arriba (no son de ninguna empresa).
  const wa = useMemo(() => arrange(rows.filter((r) => r.wa), photos, { place: 'groups', unreadOnly }).flatMap((b) => b.rows), [rows, photos, unreadOnly]);
  const treeMenu = treeControls(sections);
  const row = (r: InboxRow) => (
    <ChatRow key={r.id} slim row={r} dir={dir} group={groups.get(r.id)} day={day} active={activeConv === r.id || (!!activeConv && r.kids.some((k) => k.id === activeConv))}
      issues={issues.get(r.id)} issuesOpen={issuesOpen.open.has(r.id)} onIssues={issuesOpen.toggle} />
  );

  return (
    <div className="groups-tree inbox" {...surface}>
      {wa.length > 0 && (
        <section className="groups-section">
          <div className="row groups-section-head"><span className="eyebrow grow">WhatsApp</span></div>
          {wa.map((r) => <WaChatRow key={r.id} slim row={r} day={day} active={activeConv === r.id} />)}
        </section>
      )}
      {sections.map((s) => {
        const title = s.kind === 'org' ? t('groups.yourOrg', { org: s.org?.name ?? '' }) : s.kind === 'relations' ? t('groups.relations') : t('groups.guestIn');
        const plus = s.kind === 'org' ? () => openCreateGroup({ kind: 'org', orgId: s.org?.id }) : s.kind === 'relations' ? () => openCreateGroup({ kind: 'company' }) : null;
        const empty = s.companies.every((c) => !c.rows.length);
        const sKey = `sec:${s.key}`;
        const sFold = folded.has(sKey);
        return (
          <section key={s.key} className="groups-section">
            <div className="row groups-section-head">
              <button className="groups-section-toggle grow" aria-expanded={!sFold} onClick={() => toggle(sKey)} {...menuProps(() => treeMenuItems(treeMenu))}>
                <span className="eyebrow">{title}</span>
                <span className="muted small" aria-hidden>{sFold ? '›' : '⌄'}</span>
                {sFold && <ChatsPending rows={s.companies.flatMap((c) => c.rows)} />}
              </button>
              {plus && <button className="btn ghost small" onClick={plus} title={t('groups.new')} aria-label={`${t('groups.new')} · ${title}`}>＋</button>}
            </div>
            {!sFold && empty && tab === 'all' && <div className="hint" style={{ padding: '2px 10px 8px' }}>{s.kind === 'org' ? t('groups.emptyOrg') : t('groups.emptyRelations')}</div>}
            {!sFold && s.companies.map((c) => {
              // Tu organización: los grupos van directo, sin cabecera de empresa.
              if (s.kind === 'org') return <div key={c.key}>{c.rows.map(row)}</div>;
              const fold = folded.has(c.key);
              return (
                <div key={c.key} className="groups-company">
                  <button className="side-org groups-company-head" aria-expanded={!fold} onClick={() => toggle(c.key)}
                    {...menuProps(() => companyMenu(c, treeMenu))}>
                    <OrgMark org={c.org} /><span className="grow ellipsis">{c.name}</span>
                    {c.pending && <span className="tag">{t('groups.pending')}</span>}
                    {fold && <ChatsPending rows={c.rows} />}
                    <span className="muted small" aria-hidden>{fold ? '›' : '⌄'}</span>
                  </button>
                  {!fold && <div className="side-ws">{c.rows.map(row)}</div>}
                </div>
              );
            })}
          </section>
        );
      })}
    </div>
  );
}
/** En una cabecera plegada: cuántos chats hay por leer adentro (la misma cuenta del riel y de los filtros). */
function ChatsPending({ rows }: { rows: InboxRow[] }) {
  return <Count chats n={rows.filter(isPending).length} at={rows.reduce((n, r) => n + (r.sum.unreadMentions ?? 0), 0)} />;
}

/**
 * Asuntos activos bajo el grupo, cuando la persona los abre con el chip ◆ de la fila: hasta 3 y «+N asuntos».
 * Clic derecho o pulsación larga en un asunto: completarlo o cambiar su estado.
 */
export function IssueLines({ conv, issues }: { conv: ConversationDTO; issues: IssueDTO[] }) {
  const d = useClient((s) => s.data)!;
  const today = localIso();
  const shown = issues.slice(0, 3);
  return (
    <div className="group-issues">
      {shown.map((i) => (
        <div role="button" tabIndex={0} key={i.id} className="group-issue" onClick={() => navigate(`/c/${conv.id}?issue=${i.id}`)} onKeyDown={(e) => { if (e.key === 'Enter') navigate(`/c/${conv.id}?issue=${i.id}`); }} {...menuProps(() => issueQuickMenu(i))}>
          <IssueCheck i={i} size={16} />
          <span className="grow ellipsis">{i.title}</span>
          {(i.status === 'in_progress' || i.status === 'waiting') && <span className="tag">{t(`issue.st.${i.status}`)}</span>}
          {i.ownerId && i.ownerId !== d.me.id && <span className="small muted issue-owner-mini">{personById(d, i.ownerId)?.name.split(' ')[0]}</span>}
          {i.dueDate && <span className={`small ${i.dueDate < today ? 'overdue' : 'muted'}`}>{new Date(`${i.dueDate}T12:00:00`).toLocaleDateString(locale(), { day: 'numeric', month: 'short' })}</span>}
        </div>
      ))}
      {issues.length > 3 && (
        <button className="group-issue more" onClick={() => navigate(`/c/${conv.id}`)}>{t('groups.moreIssues', { n: issues.length - 3 })}</button>
      )}
    </div>
  );
}

export function groupMenuExtra(c: ConversationDTO, ws: WorkspaceDTO): MenuItem[] {
  return [
    { divider: true },
    ...(ws.myRole !== 'guest' && c.canPost ? [{ label: t('issue.new'), icon: '◆', onSelect: () => openDialog((close) => <NewIssueDialog conversationId={c.id} onClose={close} onCreated={(i) => navigate(`/c/${c.id}?issue=${i.id}`)} />) }] : []),
    ...(ws.myRole !== 'guest' && c.kind === 'group' ? [{ label: t('groups.inviteToGroup'), icon: '＋', onSelect: () => openDialog((close) => <InviteToGroupDialog conversationId={c.id} onClose={close} />) }] : []),
    ...(c.canManage ? [{ divider: true }, { label: t('groups.archive'), icon: '🗄', danger: true, onSelect: () => {
      if (!confirm(t('groups.archiveConfirm', { name: conversationTitle(client.getState().data!, c) }))) return;
      client.archiveGroup(c.id).then(() => toast(t('groups.archived'))).catch((e) => toast(errorText(e)));
    } }] : []),
  ];
}

interface TreeMenu { foldAll: () => void; unfoldAll: () => void; showIssues: () => void; hideIssues: () => void }
function treeMenuItems(m: TreeMenu): MenuItem[] {
  return [
    { label: t('groups.showAllIssues'), icon: '◆', onSelect: m.showIssues },
    { label: t('groups.hideAllIssues'), icon: '◇', onSelect: m.hideIssues },
    { divider: true },
    { label: t('groups.foldAll'), icon: '⌃', onSelect: m.foldAll },
    { label: t('groups.unfoldAll'), icon: '⌄', onSelect: m.unfoldAll },
  ];
}

function companyMenu(c: TreeCompany, m: TreeMenu): MenuItem[] {
  const { first } = c, canCreate = first.myRole !== 'guest';
  return [
    ...(canCreate ? [{ label: t('groups.newWith', { name: c.name }), icon: '#', onSelect: () => openCreateGroup({ kind: 'workspace', workspaceId: first.id }) }] : []),
    ...(canCreate ? [{ label: t('groups.inviteCompany', { name: c.name }), icon: '＋', onSelect: () => openDialog((close) => <InviteDialog workspaceId={first.id} onClose={close} />) }] : []),
    { divider: true },
    ...treeMenuItems(m),
  ];
}

/** Siempre a mano: tu chat con gg y «Tú» (notas para ti). Se crean al tocarlos. */
export function AssistantRows({ activeConv = null }: { activeConv?: string | null }) {
  const d = useClient((s) => s.data)!;
  const ggConv = d.conversations.find((c) => isGgChat(c));
  const selfConv = d.conversations.find((c) => isSelfChat(d, c));
  const me = personById(d, d.me.id);
  return (
    <div className="assistant-rows">
      <button className={`nav-item conv-row ${ggConv && activeConv === ggConv.id ? 'active' : ''}`} onClick={() => void openGgChat()}>
        <img src={asset('/gg-mark.svg')} alt="" width={22} height={22} />
        <span className="grow ellipsis"><b>gg</b> <span className="muted small">{t('gg.rowHint')}</span></span>
        {!!ggConv && <Count n={ggConv.unread} />}
      </button>
      <button className={`nav-item conv-row ${selfConv && activeConv === selfConv.id ? 'active' : ''}`} onClick={() => void openSelfChat()}>
        <Avatar person={me} org={null} size={22} />
        <span className="grow ellipsis"><b>{t('self.title')}</b> <span className="muted small">{t('self.rowHint')}</span></span>
      </button>
    </div>
  );
}

// ---------- Selector de vista «Lista | Árbol» (por dispositivo) ----------
export type GroupsView = 'list' | 'tree';
const VIEW_KEY = 'chaggu:groupsView';
const viewStore = (() => {
  let value: GroupsView = (() => { try { return localStorage.getItem(VIEW_KEY) === 'tree' ? 'tree' : 'list'; } catch { return 'list'; } })();
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set: (v: GroupsView) => { value = v; try { localStorage.setItem(VIEW_KEY, v); } catch {} listeners.forEach((l) => l()); },
    subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; },
  };
})();
export const useGroupsView = () => useSyncExternalStore(viewStore.subscribe, viewStore.get);

/** Grupos en la vista elegida. */
export function GroupsBody({ tab = 'all', activeConv = null, roomy }: { tab?: HomeTab; activeConv?: string | null; roomy?: boolean }) {
  const view = useGroupsView();
  return view === 'tree' ? <GroupsTree tab={tab} activeConv={activeConv} /> : <InboxList place="groups" tab={tab} activeConv={activeConv} roomy={roomy} />;
}

// ---------- Pantallas Grupos y DMs (pestañas en móvil) ----------
// Arriba siempre ✎ Mensaje nuevo y «＋ Crear»; al buscar también salen personas, grupos y chats (docs/GRUPOS.md).
export function GroupsScreen() {
  const [q, setQ] = useState('');
  const filter = useInboxFilter();
  const searching = !!q.trim();
  const d = useClient((s) => s.data);
  const setups = useMemo(() => (d ? companySetups(d) : []), [d]);
  return (
    <div className="page"><div className="page-narrow" style={{ maxWidth: 760 }}>
      <div className="row page-head"><h1 className="grow">{t('nav.groups')}</h1><MarkAllButton place="groups" /><GroupsViewButton tab={filter} withView /><QuickActions /></div>
      <DndStrip />
      <QuickSearchField value={q} onChange={setQ} placeholder={t('grp.search')} order={['groups', 'people', 'chats']} />
      {!searching && <CompanySetupList setups={setups} />}
      {!searching && <InboxFilters place="groups" />}
      <div className="inbox-page">
        {searching ? <QuickSearchSections query={q} order={['groups', 'people', 'chats']} /> : filter === 'mentions' ? <MentionsInbox /> : <GroupsBody tab={filter} roomy />}
      </div>
    </div></div>
  );
}

export function DmsScreen() {
  const [q, setQ] = useState('');
  const filter = useInboxFilter(), searching = !!q.trim();
  return (
    <div className="page"><div className="page-narrow" style={{ maxWidth: 760 }}>
      <div className="row page-head"><h1 className="grow">{t('nav.dms')}</h1><MarkAllButton place="dms" /><QuickActions /></div>
      <DndStrip />
      <QuickSearchField value={q} onChange={setQ} placeholder={t('dm.search')} order={['chats', 'people', 'groups']} />
      {!searching && <InboxFilters place="dms" />}
      <div className="inbox-page">
        {searching ? <QuickSearchSections query={q} order={['chats', 'people', 'groups']} /> : filter === 'mentions' ? <MentionsInbox /> : <InboxList place="dms" tab={filter} roomy />}
      </div>
    </div></div>
  );
}

// ---------- Nuevo grupo ----------
type Preset = { kind: 'org'; orgId?: string } | { kind: 'company' } | { kind: 'workspace'; workspaceId: string };
export function openCreateGroup(preset?: Preset) { openDialog((close) => <CreateGroupDialog preset={preset} onClose={close} />); }

/** Relaciones donde puedo crear grupos: espacios que no son casa, donde no soy tercero. */
function relationOptions(d: BootstrapDTO) {
  return d.workspaces.filter((w) => !w.isOrgHome && w.myRole !== 'guest')
    .map((w) => ({ w, p: placeWorkspace(d, w) }))
    .filter((x) => x.p.section === 'relations')
    .map(({ w, p }) => ({ id: w.id, label: w.name.toLowerCase() === p.name.toLowerCase() ? p.name : `${p.name} · ${w.name}`, pending: p.pending }))
    .sort((a, b) => a.label.localeCompare(b.label));
}
const splitEmails = (s: string) => [...new Set(s.split(/[\s,;]+/).map((x) => x.trim().toLowerCase()).filter(Boolean))];
const looksEmail = (s: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s);

export function CreateGroupDialog({ preset, onClose }: { preset?: Preset; onClose: () => void }) {
  const d = useClient((s) => s.data)!;
  const myOrgs = d.organizations.filter((o) => o.myRole);
  const relations = relationOptions(d);
  const [forWhom, setForWhom] = useState<'org' | 'other'>(preset && preset.kind !== 'org' ? 'other' : 'org');
  const [orgId, setOrgId] = useState((preset?.kind === 'org' && preset.orgId) || d.me.primaryOrgId || myOrgs[0]?.id || '');
  const [relation, setRelation] = useState<string>(preset?.kind === 'workspace' ? preset.workspaceId : preset?.kind === 'company' || !relations[0] ? 'new' : relations[0].id);
  const [company, setCompany] = useState('');
  const [name, setName] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [emails, setEmails] = useState('');
  const [role, setRole] = useState<'member' | 'guest'>('member');
  const [share, setShare] = useState(preset ? preset.kind !== 'org' : false);
  // Canal propio: un grupo solo de mi empresa dentro de la relación (la otra empresa no lo ve).
  const [ownOnly, setOwnOnly] = useState(false);
  // La foto se recorta aquí y se sube cuando el grupo ya existe.
  const [crop, setCrop] = useState<File | null>(null);
  const [photo, setPhoto] = useState<{ image: Blob; url: string } | null>(null);
  useEffect(() => () => { if (photo) URL.revokeObjectURL(photo.url); }, [photo]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ conversationId: string; url: string; code: string | null } | null>(null);

  const orgName = orgById(d, orgId)?.name ?? '';
  const target: CreateGroupRequest['target'] = forWhom === 'org' ? { kind: 'org', orgId }
    : relation === 'new' ? { kind: 'company', companyName: company.trim(), orgId } : { kind: 'workspace', workspaceId: relation };
  const internal = forWhom === 'other' && ownOnly;
  const wsMembers = target.kind === 'workspace' ? new Set(d.workspaces.find((w) => w.id === target.workspaceId)?.memberIds ?? []) : null;
  // En una relación existente: su gente; si es canal propio, solo mis colegas que ya están en ella. Si no, mis colegas.
  const candidates = d.people.filter((p) => p.id !== d.me.id && p.kind === 'human'
    && (wsMembers ? wsMembers.has(p.id) && (!internal || p.orgId === orgId) : p.orgId === orgId));
  const list = splitEmails(emails);
  const bad = list.filter((e) => !looksEmail(e));
  const inviteRole = forWhom === 'org' ? 'guest' : role;
  const toggle = (id: string) => setPicked((x) => (x.includes(id) ? x.filter((y) => y !== id) : [...x, id]));
  const choosePhoto = () => void pickImage().then((f) => { if (f?.type.startsWith('image/')) setCrop(f); else if (f) toast(t('photo.invalid')); });
  const onPhoto = (el: HTMLElement) => {
    if (!photo) return choosePhoto();
    const r = el.getBoundingClientRect();
    openMenuAt(r.left, r.bottom + 4, [{ label: t('group.changePhoto'), icon: '📷', onSelect: choosePhoto }, { label: t('group.removePhoto'), icon: '🗑', danger: true, onSelect: () => setPhoto(null) }]);
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    client.createGroup({ name: name.trim(), target, internal, memberIds: picked.filter((p) => candidates.some((c) => c.id === p)), inviteEmails: internal ? [] : list, inviteRole, shareLink: share && !internal, lang: getLang() })
      .then(async (r) => {
        // El grupo ya quedó: si la foto no sube, se avisa y se puede poner desde su info.
        if (photo) await client.setConversationAvatar(r.conversationId, photo.image).catch(() => toast(t('group.photoLater')));
        if (r.inviteUrl) setDone({ conversationId: r.conversationId, url: r.inviteUrl, code: r.inviteCode ?? null }); else { onClose(); navigate(`/c/${r.conversationId}`); }
      })
      .catch((err) => setError(errorText(err)))
      .finally(() => setBusy(false));
  };

  if (done) {
    return (
      <Modal title={t('share.inviteTitle', { name: name.trim() })} onClose={() => { onClose(); navigate(`/c/${done.conversationId}`); }}>
        <ShareInvite url={done.url} code={done.code} groupName={name.trim()} />
        <div className="modal-actions"><button className="btn primary" onClick={() => { onClose(); navigate(`/c/${done.conversationId}`); }}>{t('share.openGroup')}</button></div>
      </Modal>
    );
  }
  return (
    <>
    <Modal title={t('groups.new')} onClose={onClose}>
      <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div className="field"><span>{t('groups.forWhom')}</span>
          <div className="seg">
            <button type="button" className={forWhom === 'org' ? 'on' : ''} onClick={() => { setForWhom('org'); setShare(false); }}>{t('groups.onlyOrg', { org: orgName })}</button>
            <button type="button" className={forWhom === 'other' ? 'on' : ''} onClick={() => { setForWhom('other'); setShare(true); }}>{t('groups.withCompany')}</button>
          </div>
          <span className="hint">{forWhom === 'org' ? t('groups.onlyOrgHint') : t('groups.withCompanyHint')}</span>
        </div>
        {myOrgs.length > 1 && (
          <label className="field"><span>{t('groups.asOrg')}</span>
            <select className="input" value={orgId} onChange={(e) => setOrgId(e.target.value)}>{myOrgs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select>
          </label>
        )}
        {forWhom === 'other' && (
          <>
            <label className="field"><span>{t('groups.company')}</span>
              <select className="input" value={relation} onChange={(e) => setRelation(e.target.value)}>
                {relations.map((r) => <option key={r.id} value={r.id}>{r.label}{r.pending ? ` (${t('groups.pending')})` : ''}</option>)}
                <option value="new">{t('groups.newCompany')}</option>
              </select>
            </label>
            {relation === 'new' && (
              <label className="field"><span>{t('groups.companyName')}</span>
                <input className="input" required minLength={2} value={company} onChange={(e) => setCompany(e.target.value)} placeholder={t('groups.companyNamePh')} />
              </label>
            )}
          </>
        )}
        {forWhom === 'other' && (
          <label className="check"><input type="checkbox" checked={ownOnly} onChange={(e) => setOwnOnly(e.target.checked)} />
            <span className="grow">{t('groups.ownOnly', { org: orgName })}<span className="small muted" style={{ display: 'block' }}>{t('groups.ownOnlyHint')}</span></span>
          </label>
        )}
        <div className="field"><span>{t('groups.name')}</span>
          <div className="row new-group-name">
            <button type="button" className={`new-group-photo ${photo ? 'has-photo' : ''}`} aria-label={t(photo ? 'group.changePhoto' : 'group.addPhoto')} title={t(photo ? 'group.changePhoto' : 'group.addPhoto')} onClick={(e) => onPhoto(e.currentTarget)}>
              {photo ? <img src={photo.url} alt="" /> : <><Icon name="photo" size={19} /><span>{t('group.photoShort')}</span></>}
            </button>
            <input className="input grow" required minLength={2} autoFocus value={name} aria-label={t('groups.name')} onChange={(e) => setName(e.target.value)} placeholder={t('groups.namePh')} />
          </div>
        </div>
        <div className="field"><span>{target.kind === 'workspace' ? t('groups.peopleHere') : t('groups.peopleOf', { org: orgName })}</span>
          {candidates.length === 0 && <span className="hint">{t('dlg.noCandidates')}</span>}
          <div className="list" style={{ maxHeight: 200, overflow: 'auto' }}>
            {candidates.map((p) => (
              <label key={p.id} className="check">
                <input type="checkbox" checked={picked.includes(p.id)} onChange={() => toggle(p.id)} />
                <Avatar person={p} org={orgById(d, p.orgId)} size={26} />
                <span className="grow"><b>{p.name}</b><span className="small muted"> · {[p.title, orgById(d, p.orgId)?.name ?? t('common.guest')].filter(Boolean).join(' · ')}</span></span>
              </label>
            ))}
          </div>
        </div>
        {!internal && <>
        <label className="field"><span>{t('groups.inviteOutside')}</span>
          <textarea className="input" rows={2} value={emails} onChange={(e) => setEmails(e.target.value)} placeholder={t('groups.emailsPh')} />
          {bad.length > 0 && <span className="error">{t('groups.badEmails', { list: bad.join(', ') })}</span>}
        </label>
        {forWhom === 'other'
          ? <RolePicker role={role} setRole={setRole} company={relation === 'new' ? company.trim() : relations.find((r) => r.id === relation)?.label ?? ''} />
          : <span className="hint">{t('groups.guestOnlyHint')}</span>}
        <label className="check"><input type="checkbox" checked={share} onChange={(e) => setShare(e.target.checked)} /><span className="grow">{t('groups.shareLink')}<span className="small muted" style={{ display: 'block' }}>{t('groups.shareLinkHint')}</span></span></label>
        </>}
        {error && <div className="error">{error}</div>}
        <div className="modal-actions"><button type="button" className="btn ghost" onClick={onClose}>{t('common.cancel')}</button><button className="btn primary" disabled={busy || bad.length > 0}>{busy ? t('common.wait') : t('groups.create')}</button></div>
      </form>
    </Modal>
    {crop && <PhotoCropDialog group quiet file={crop} title={t('photo.cropGroupTitle')} onSave={async (image) => setPhoto({ image, url: URL.createObjectURL(image) })} onClose={() => setCrop(null)} />}
    </>
  );
}

function RolePicker({ role, setRole, company }: { role: 'member' | 'guest'; setRole: (r: 'member' | 'guest') => void; company: string }) {
  return (
    <div className="field"><span>{t('invite.roleQ')}</span>
      <div className="seg">
        <button type="button" className={role === 'member' ? 'on' : ''} onClick={() => setRole('member')}>{company ? t('invite.fromCompanyNamed', { name: company }) : t('invite.fromCompany')}</button>
        <button type="button" className={role === 'guest' ? 'on' : ''} onClick={() => setRole('guest')}>{t('invite.thirdParty')}</button>
      </div>
      <span className="hint">{role === 'member' ? t('invite.memberHint') : t('invite.guestHint')}</span>
    </div>
  );
}

// ---------- Invitar a un grupo: correo, enlace o código ----------
export function InviteToGroupDialog({ conversationId, onClose }: { conversationId: string; onClose: () => void }) {
  const d = useClient((s) => s.data)!;
  const conv = d.conversations.find((c) => c.id === conversationId);
  const ws = d.workspaces.find((w) => w.id === conv?.workspaceId);
  const home = !!ws?.isOrgHome;
  const [role, setRole] = useState<'member' | 'guest'>(home ? 'guest' : 'member');
  const [mode, setMode] = useState<'link' | 'email'>('link');
  const [emails, setEmails] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState<{ url: string; code: string | null; expiresAt: string } | null>(null);
  const [sent, setSent] = useState<number | null>(null);
  if (!conv || !ws) return null;
  const groupName = conversationTitle(d, conv);
  const company = placeWorkspace(d, ws).name;
  const list = splitEmails(emails);
  const bad = list.filter((e) => !looksEmail(e));
  const base = { role, conversationIds: [conv.id], history: 'all' as const, lang: getLang() };

  async function run(fn: () => Promise<void>) {
    setBusy(true); setError(null);
    try { await fn(); } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }
  const makeLink = () => run(async () => {
    // Un solo enlace: quién es quién lo decide su correo al entrar (ver acceptInvitation).
    const r = await client.createInvitation(ws.id, { ...base, role: home ? 'guest' : 'member', multiUse: true, expiresInDays: 14 });
    setLink({ url: r.url, code: r.code, expiresAt: r.expiresAt });
  });
  const sendEmails = () => run(async () => {
    let n = 0;
    for (const email of list) { await client.createInvitation(ws.id, { ...base, email }); n++; }
    setSent(n);
  });

  return (
    <Modal title={t('groups.inviteTo', { name: groupName })} onClose={onClose}>
      {home ? <span className="hint">{t('groups.guestOnlyHint')}</span>
        : mode === 'email' ? <RolePicker role={role} setRole={(r) => { setRole(r); setLink(null); }} company={company} />
        : <span className="hint">{t('invite.autoHint', { name: company })}</span>}
      <div className="seg">
        <button type="button" className={mode === 'link' ? 'on' : ''} onClick={() => setMode('link')}>{t('invite.byLink')}</button>
        <button type="button" className={mode === 'email' ? 'on' : ''} onClick={() => setMode('email')}>{t('invite.byEmail')}</button>
      </div>
      {mode === 'link' && (link
        ? <ShareInvite url={link.url} code={link.code} groupName={groupName} expiresAt={link.expiresAt} />
        : <button className="btn primary" disabled={busy} onClick={makeLink}>{busy ? t('common.wait') : t('invite.makeLink')}</button>)}
      {mode === 'email' && (
        <>
          <label className="field"><span>{t('invite.emails')}</span>
            <textarea className="input" rows={3} value={emails} onChange={(e) => { setEmails(e.target.value); setSent(null); }} placeholder={t('groups.emailsPh')} />
            {bad.length > 0 && <span className="error">{t('groups.badEmails', { list: bad.join(', ') })}</span>}
          </label>
          {sent !== null && <div className="hint">{t('invite.sentN', { n: sent })}</div>}
          <button className="btn primary" disabled={busy || !list.length || bad.length > 0} onClick={sendEmails}>{busy ? t('common.wait') : t('dlg.sendInvite')}</button>
        </>
      )}
      {error && <div className="error">{error}</div>}
      <div className="modal-actions"><button className="btn" onClick={onClose}>{t('common.done')}</button></div>
    </Modal>
  );
}

/** El código en grande, el enlace y compartir. */
export function ShareInvite({ url, code, groupName, expiresAt }: { url: string; code: string | null; groupName: string; expiresAt?: string }) {
  const text = code ? t('share.text', { name: groupName, url, code }) : t('share.textNoCode', { name: groupName, url });
  return (
    <div className="share-invite">
      {code && (
        <div className="code-box">
          <span className="eyebrow">{t('share.code')}</span>
          <span className="code-big" aria-label={code.split('').join(' ')}>{code}</span>
          <button className="btn small" onClick={async () => { await copyText(code); toast(t('share.codeCopied')); }}>{t('share.copyCode')}</button>
        </div>
      )}
      <div className="linkbox"><input className="input" readOnly value={url} onFocus={(e) => e.currentTarget.select()} />
        <button className="btn small" onClick={async () => { await copyText(url); toast(t('toast.linkCopied')); }}>{t('common.copy')}</button>
      </div>
      {'share' in navigator && <button className="btn" onClick={() => navigator.share({ title: 'chaggu', text }).catch(() => {})}>{t('share.share')}</button>}
      <span className="hint">{expiresAt ? t('share.expires', { date: new Date(expiresAt).toLocaleDateString(locale(), { day: 'numeric', month: 'long' }) }) : t('share.expires14')}</span>
    </div>
  );
}

// ---------- Unirme con código ----------
export function JoinWithCodeDialog({ onClose }: { onClose: () => void }) {
  const [code, setCode] = useState('');
  const [inv, setInv] = useState<InvitationPreviewDTO | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const clean = code.trim();
  const look = (e: FormEvent) => { e.preventDefault(); setBusy(true); setError(null); client.previewInvitation(clean).then(setInv).catch((err) => setError(errorText(err))).finally(() => setBusy(false)); };
  const accept = () => {
    setBusy(true); setError(null);
    client.acceptInvitation(clean).then((r) => { onClose(); navigate(r.conversationIds[0] ? `/c/${r.conversationIds[0]}` : r.workspaceId ? `/w/${r.workspaceId}` : '/'); })
      .catch((err) => setError(errorText(err))).finally(() => setBusy(false));
  };
  return (
    <Modal title={t('join.title')} onClose={onClose}>
      {!inv && (
        <form onSubmit={look} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <label className="field"><span>{t('join.label')}</span>
            <input className="input code-input" autoFocus autoCapitalize="characters" autoComplete="off" spellCheck={false} value={code} onChange={(e) => setCode(e.target.value)} placeholder="K7QM-4XPA" />
          </label>
          <span className="hint">{t('join.hint')}</span>
          {error && <div className="error">{error}</div>}
          <div className="modal-actions"><button type="button" className="btn ghost" onClick={onClose}>{t('common.cancel')}</button><button className="btn primary" disabled={busy || clean.replace(/[^a-z0-9]/gi, '').length < 8}>{busy ? t('common.wait') : t('join.look')}</button></div>
        </form>
      )}
      {inv && (
        <>
          <InvitePreviewText inv={inv} />
          {!inv.valid && <div className="error">{t('invite.invalid')}</div>}
          {error && <div className="error">{error}</div>}
          <div className="modal-actions">
            <button className="btn ghost" onClick={() => { setInv(null); setError(null); }}>{t('common.back')}</button>
            {inv.valid && <button className="btn primary" disabled={busy} onClick={accept}>{busy ? t('invite.accepting') : t('join.accept')}</button>}
          </div>
        </>
      )}
    </Modal>
  );
}

/** «Ana de Xertify te invita a Pagos en Nestlé» (también en /invite/:token). */
export function InvitePreviewText({ inv }: { inv: InvitationPreviewDTO }) {
  const groups = inv.groupNames?.length ? inv.groupNames.join(', ') : null;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div className="serif" style={{ fontSize: 26, lineHeight: 1.15 }}>{groups ?? inv.workspaceName}</div>
      <div className="muted">{inv.kind === 'org'
        ? t('join.org', { name: inv.invitedByName, org: inv.orgName ?? inv.invitedByOrg })
        : groups
        ? t('join.byGroups', { name: inv.invitedByName, org: inv.invitedByOrg ? ` · ${inv.invitedByOrg}` : '', where: inv.workspaceName })
        : t('invite.by', { name: inv.invitedByName, org: inv.invitedByOrg ? ` · ${inv.invitedByOrg}` : '', role: t(`role.${inv.role}` as 'role.member') })}</div>
      {inv.role === 'guest' && <span className="tag" style={{ alignSelf: 'flex-start' }}>{t('join.asGuest')}</span>}
      {inv.multiUse && <span className="hint">{t('join.multi')}</span>}
    </div>
  );
}

// ---------- Supervisión ----------
export function OversightScreen({ orgId }: { orgId: string }) {
  const d = useClient((s) => s.data)!;
  const org = orgById(d, orgId);
  const [data, setData] = useState<OversightDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { client.loadOversight(orgId).then(setData).catch((e) => setError(errorText(e))); }, [orgId]);
  const byWs = new Map<string, OversightDTO['groups']>();
  for (const g of data?.groups ?? []) { if (!byWs.has(g.workspaceId)) byWs.set(g.workspaceId, []); byWs.get(g.workspaceId)!.push(g); }
  return (
    <div className="page"><div className="page-narrow" style={{ maxWidth: 760 }}>
      <h1>{t('over.title', { org: org?.name ?? '' })}</h1>
      <p className="muted">{t('over.body')}</p>
      {error && <div className="error">{error}</div>}
      {!data && !error && <div className="muted">{t('common.loading')}</div>}
      {data && !data.groups.length && <div className="empty">{t('over.empty')}</div>}
      {[...byWs.values()].map((gs) => {
        const head = gs[0]!;
        const other = head.organizationIds.filter((o) => o !== orgId).map((o) => orgById(d, o)?.name).filter(Boolean).join(', ');
        return (
          <section key={head.workspaceId} style={{ marginTop: 18 }}>
            <div className="eyebrow" style={{ marginBottom: 8 }}>{head.workspaceName}{other && other.toLowerCase() !== head.workspaceName.toLowerCase() ? ` · ${other}` : ''}</div>
            <div className="list">
              {gs.map((g) => (
                <button key={g.conversationId} className="card conv-card" onClick={() => navigate(g.iAmMember ? `/c/${g.conversationId}` : `/ver/${g.conversationId}?n=${encodeURIComponent(g.name ?? '')}`)}>
                  <span className="hash" aria-hidden>{g.kind === 'internal' ? '🔒' : '#'}</span>
                  <span className="grow"><b>{g.name ?? t('chat.aConversation')}</b>
                    <span className="small muted" style={{ display: 'block' }}>{[g.myOrgMemberIds.map((id) => personById(d, id)?.name.split(' ')[0]).filter(Boolean).join(', '), tn(g.memberCount, 'over.member', 'over.members'), g.lastMessageAt ? timeLabel(g.lastMessageAt) : null].filter(Boolean).join(' · ')}</span>
                  </span>
                  {!g.iAmMember && <span className="tag">{t('over.readOnly')}</span>}
                  <span className="muted">›</span>
                </button>
              ))}
            </div>
          </section>
        );
      })}
    </div></div>
  );
}

/** Visor de solo lectura (supervisión): mensajes sin compositor. */
export function ReadOnlyConversationScreen({ id }: { id: string }) {
  const d = useClient((s) => s.data)!;
  const [msgs, setMsgs] = useState<MessageDTO[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = (before?: number) => client.readOnlyMessages(id, before)
    .then((r) => { setMsgs((m) => [...r.messages, ...m]); setHasMore(r.hasMore); })
    .catch((e) => setError(errorText(e)));
  useEffect(() => { setMsgs([]); void load(); }, [id]);
  return (
    <div className="page"><div className="page-narrow" style={{ maxWidth: 820 }}>
      <div className="row"><button className="btn ghost small" onClick={() => history.back()}>‹ {t('common.back')}</button></div>
      {queryParam('n') && <h1 style={{ marginTop: 8 }}>{queryParam('n')}</h1>}
      <div className="readonly-banner" role="note">{t('over.banner')}</div>
      {!error && msgs.length > 0 && msgs.every((m) => m.kind === 'system') && <div className="empty">{t('over.noMessages')}</div>}
      {error && <div className="error">{error}</div>}
      {hasMore && <button className="btn small" onClick={() => load(msgs[0]?.seq)}>{t('over.older')}</button>}
      <div className="list" style={{ gap: 8, marginTop: 10 }}>
        {msgs.map((m) => {
          const p = personById(d, m.authorId);
          if (m.kind === 'system') return null;
          return (
            <div key={m.id} className="card" style={{ padding: '8px 12px' }}>
              <div className="small muted">{p?.name ?? t('common.participant')} · {new Date(m.createdAt).toLocaleString(locale())}</div>
              {m.deletedAt ? <i className="muted">{t('chat.deleted')}</i> : m.viewOnce ? t('once.message') : <MessageText d={d} body={m.body} mentions={m.mentions} />}
              {!!m.attachments?.length && <div className="small muted">📎 {m.attachments.map((a) => a.name).join(', ')}</div>}
            </div>
          );
        })}
      </div>
    </div></div>
  );
}
