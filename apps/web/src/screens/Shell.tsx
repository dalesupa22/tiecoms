import { useEffect, useRef, useState, type ReactNode, type CSSProperties } from 'react';
import type { BootstrapDTO } from '@tiecoms/contracts';
import { client, platform, useClient } from '../app-client.ts';
import { navigate, usePath, type Route } from '../router.ts';
import { DRAG_TYPE, useGridSide, useWide } from '../split.ts';
import { GridArea } from './Split.tsx';
import { Avatar, counterpartOrg, orgById, personById } from '../ui.tsx';
import { MentionsInbox } from './Mentions.tsx';
import { t } from '../i18n.ts';
import { Icon } from '../icons.tsx';
import { GroupsBody, GroupsTools } from './GroupsHome.tsx';
import { InboxFilters, InboxList, MarkAllButton } from './InboxList.tsx';
import { useInbox, useInboxFilter } from '../use-inbox.ts';
import { goNextUnread } from '../read-actions.ts';
import { isEmptyResults } from '../quick-search.ts';
import { QuickSearchField, QuickSearchSections, isMac, openCreateMenu, openNewMessage, quickKey, MessageSearchSection, useQuickResults } from './Quick.tsx';
import { DndStrip, MeAvatar } from './Silence.tsx';
import { AssistantBubble } from './Assistant.tsx';
import { Rail, useSideMode, setSideMode } from './Rail.tsx';
import { NotifyAsk, OsAlertsBlocked } from '../bubbles.tsx';
import { Contain, Failed } from '../contain.tsx';
import type { PaneFrame } from './Panes.tsx';
import { warmBooks } from '../canales-base.ts';
import { InboxPane, WaListPane, warmUp } from '../later.tsx';
import { useSleepTzSync } from './Sleep.tsx';
import { SidebarResize } from './SidebarResize.tsx';

export function groupWorkspaces(d: BootstrapDTO) {
  const groups = new Map<string, { org: ReturnType<typeof orgById>; workspaces: BootstrapDTO['workspaces'] }>();
  for (const w of d.workspaces) {
    if (w.community) continue; // tienen su propia pantalla
    const org = counterpartOrg(d, w.id);
    const key = org?.id ?? 'none';
    if (!groups.has(key)) groups.set(key, { org, workspaces: [] });
    groups.get(key)!.workspaces.push(w);
  }
  return [...groups.values()];
}

/**
 * Arriba de la barra: ✎ Mensaje nuevo (también ⌘K / Ctrl+K desde cualquier pantalla) y «＋ Crear»
 * (grupo, asunto, reunión o unirme con código). Los mismos dos botones que en Grupos, DMs, Asuntos y Calendario.
 */
function QuickChat() {
  return (
    <div className="quick-bar">
      <button className="quick-chat" onClick={openNewMessage} title={t('chat.quickHint', { key: quickKey })} aria-keyshortcuts={isMac ? 'Meta+K' : 'Control+K'}>
        <Icon name="edit" size={17} /><span className="grow">{t('chat.quick')}</span><kbd>{quickKey}</kbd>
      </button>
      <button className="quick-create-side" aria-haspopup="menu" title={t('quick.create')} aria-label={t('quick.create')} onClick={(e) => openCreateMenu(e.currentTarget)}><Icon name="plus" size={19} /></button>
    </div>
  );
}

/**
 * ⌘F / Ctrl+F: en un chat busca texto en la conversación; si ya estás ahí (o fuera de un chat), chats, grupos y personas.
 * ⌘⇧F / Ctrl+Shift+F: siempre chats, grupos y personas.
 */
function useFindKeys(inConv: boolean, mode: ReturnType<typeof useSideMode>) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.key.toLowerCase() !== 'f') return;
      if (document.querySelector('.modal')) return;
      e.preventDefault();
      if (mode === 'whatsapp' || mode === 'mail') { const field = document.querySelector<HTMLInputElement>('.provider-sidebar:not([hidden]) input[type=search], .provider-sidebar:not([hidden]) .pane-search input'); field?.focus(); return; }
      const inChatSearch = !!(document.activeElement as HTMLElement | null)?.closest('.chat-search');
      if (!e.shiftKey && inConv && !inChatSearch) { dispatchEvent(new Event('chaggu:chat-search')); return; }
      const side = document.querySelector<HTMLInputElement>('.side-search input');
      side?.focus(); side?.select();
    };
    addEventListener('keydown', k);
    return () => removeEventListener('keydown', k);
  }, [inConv, mode]);
}

function Sidebar({ route }: { route: Route }) {
  const filter = useInboxFilter();
  // Todo, Grupos o DMs lo elige el riel (Rail.tsx).
  const sideTab = useSideMode();
  // Buscar un chat desde la barra (pedido de Danny, 29-sep-2026): chats, grupos y personas; se limpia al abrir uno.
  const [sq, setSq] = useState('');
  const sideSearching = !!sq.trim();
  const quickR = useQuickResults(sq);
  const quickHas = !isEmptyResults(quickR);
  const routeKey = route.name === 'conversation' ? route.id : route.name;
  useEffect(() => { setSq(''); }, [routeKey]);
  const place = sideTab === 'groups' || sideTab === 'dms' ? sideTab : 'all';
  const activeConv = route.name === 'conversation' ? route.id : route.name === 'waChat' ? `wa:${route.accountId}:${route.jid}` : null;
  return (
    <aside className="side">
      <QuickChat />
      <DndStrip />
      <div className="side-search"><QuickSearchField value={sq} onChange={setSq} placeholder={t('side.searchChats')} order={['chats', 'groups', 'people']} hint={isMac ? '⌘F' : 'Ctrl+F'} /></div>
      {platform !== 'web' && <NotifyAsk />}
      <OsAlertsBlocked />
      {!sideSearching && <div className="side-tools">
        {place === 'groups' ? <GroupsTools compact /> : <InboxFilters place={place} slim />}
        <span className="grow" />
        <MarkAllButton place={place} />
      </div>}
      <div className="side-scroll">
        {sideSearching ? <><QuickSearchSections query={sq} order={['chats', 'groups', 'people']} withMessages /><MessageSearchSection query={sq} hasQuick={quickHas} /></>
          : filter === 'mentions' ? <MentionsInbox />
          : place === 'groups' ? <GroupsBody tab={filter} activeConv={activeConv} />
          : <InboxList place={place} tab={filter} activeConv={activeConv} />}
      </div>
    </aside>
  );
}

/** Íconos de línea de la barra inferior (mismos dibujos que iOS y Android). */
const TAB_ICONS: Record<string, ReactNode> = {
  groups: <><circle cx="8" cy="8" r="3" /><circle cx="16" cy="8" r="3" /><path d="M2.5 19c.6-3.2 2.8-5 5.5-5s4.9 1.8 5.5 5M12.5 15.2c.9-.8 2.1-1.2 3.5-1.2 2.7 0 4.9 1.8 5.5 5" /></>,
  dms: <><path d="M3.5 6.5A2.5 2.5 0 0 1 6 4h8a2.5 2.5 0 0 1 2.5 2.5v5A2.5 2.5 0 0 1 14 14H8.5L5 17v-3.1A2.5 2.5 0 0 1 3.5 11.5z" /><path d="M16.5 8.5H18a2.5 2.5 0 0 1 2.5 2.5v5a2.5 2.5 0 0 1-1.5 2.3V21l-3.2-2.5H12a2.5 2.5 0 0 1-2.3-1.5" /></>,
  tasks: <><path d="M4 6.5l1.8 1.8L9 5M4 16.5l1.8 1.8L9 15" /><path d="M12 7h8M12 17h8" /></>,
  agenda: <><rect x="3.5" y="5" width="17" height="15" rx="2.5" /><path d="M3.5 10h17M8 3v4M16 3v4" /><circle cx="8.5" cy="14.5" r=".6" /><circle cx="12" cy="14.5" r=".6" /><circle cx="15.5" cy="14.5" r=".6" /></>,
  calls: <path d="M6.6 3.5h2.3l1.4 4-2 1.3a11 11 0 0 0 6.9 6.9l1.3-2 4 1.4v2.3a2 2 0 0 1-2.2 2A16.5 16.5 0 0 1 4.6 5.7a2 2 0 0 1 2-2.2z" />,
};
function TabIcon({ name }: { name: string }) {
  return <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>{TAB_ICONS[name]}</svg>;
}

/** Barra inferior móvil: 5 pestañas fijas (docs/GRUPOS.md), 6 con las llamadas prendidas. Solo íconos, sin texto. */
function MobileTabs({ route }: { route: Route }) {
  const d = useClient((s) => s.data);
  const taskInbox = useClient((s) => s.taskInbox.length);
  const { unread } = useInbox();
  const me = d ? personById(d, d.me.id) : null;
  const tabs = [
    { name: 'groups', label: t('nav.groups'), ico: 'groups', to: '/grupos', badge: unread.groups, at: unread.at.groups },
    { name: 'dms', label: t('nav.dms'), ico: 'dms', to: '/dms', badge: unread.dms, at: unread.at.dms },
    { name: 'issues', label: t('nav.issues'), ico: 'tasks', to: '/asuntos', badge: taskInbox, at: 0 },
    { name: 'agenda', label: t('nav.calendar'), ico: 'agenda', to: '/agenda', badge: 0, at: 0 },
    ...(d?.features?.calls ? [{ name: 'calls', label: t('nav.calls'), ico: 'calls', to: '/llamadas', badge: d.missedCalls ?? 0, at: 0 }] : []),
    { name: 'settings', label: t('nav.you'), ico: null, to: '/ajustes', badge: 0, at: 0 },
  ];
  const on = tabs.findIndex((x) => route.name === x.name || (x.name === 'groups' && route.name === 'today'));
  // El lente se queda donde estaba mientras se desvanece, en vez de correrse a la primera pestaña.
  const at = useRef(0);
  if (on >= 0) at.current = on;
  return (
    <nav className={`tabs ${tabs.length === 6 ? 'n6' : ''}`} aria-label={t('nav.mainNav')} style={{ '--tab': at.current, '--tabs': tabs.length } as CSSProperties}>
      <span className={`tabs-lens ${on < 0 ? 'is-off' : ''}`} aria-hidden />
      {tabs.map((x, i) => (
        <button key={x.name} className={i === on ? 'on' : ''} aria-current={i === on ? 'page' : undefined} onClick={() => navigate(x.to)}
          aria-label={x.badge > 0 ? `${x.label}, ${x.badge}` : x.label} title={x.label}>
          {x.ico ? <span className="ico"><TabIcon name={x.ico} /></span> : <span className="ico">{d ? <MeAvatar size={24} /> : <Avatar person={me} org={null} size={24} />}</span>}
          {/* Solo íconos, sin texto (pedido de Danny, 29-sep-2026); el nombre va en aria-label y title. */}
          {x.badge > 0 && <span className={`pill ${x.name === 'calls' ? 'is-missed' : x.at ? 'is-at' : ''}`}>{x.badge > 99 ? '99+' : x.badge}</span>}
        </button>
      ))}
    </nav>
  );
}

/** «Sin conexión», solo si dura: al abrir la app y en un corte de un instante, el aviso empujaba la pantalla y la devolvía. */
function ConnBar() {
  const connection = useClient((s) => s.connection), off = connection !== 'online', [late, setLate] = useState(false);
  useEffect(() => {
    if (!off) { setLate(false); return; }
    // Si el equipo mismo dice que se quedó sin red, no hay nada que esperar.
    const now = () => setLate(true), timer = setTimeout(now, navigator.onLine ? 2500 : 0);
    addEventListener('offline', now);
    return () => { clearTimeout(timer); removeEventListener('offline', now); };
  }, [off]);
  return off && late ? <div className="conn" role="status">{connection === 'connecting' ? t('conn.connecting') : t('conn.offline')}</div> : null;
}

export function Shell({ route, children }: { route: Route; children: ReactNode }) {
  useSleepTzSync();
  // Con la lista y el chat ya en pantalla, lo demás se va trayendo en los ratos libres.
  useEffect(warmUp, []); useEffect(warmBooks, []);
  // ⌘K / Ctrl+K: mensaje nuevo desde cualquier pantalla.
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'k' || document.querySelector('.modal')) return;
      e.preventDefault(); openNewMessage();
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);
  // ⌥⇧↓ / Alt+Mayús+↓: el siguiente chat por leer, desde cualquier pantalla (y con la caja de escribir vacía).
  const here = route.name === 'conversation' ? route.id : route.name === 'waChat' ? `wa:${route.accountId}:${route.jid}` : null;
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (!e.altKey || !e.shiftKey || e.metaKey || e.ctrlKey || e.key !== 'ArrowDown') return;
      const el = e.target as HTMLElement | null;
      if ((el as HTMLInputElement | null)?.value || (el?.isContentEditable && el.textContent) || document.querySelector('.modal, .ctx-menu')) return;
      e.preventDefault(); goNextUnread(here);
    };
    addEventListener('keydown', k);
    return () => removeEventListener('keydown', k);
  }, [here]);
  const inConv = route.name === 'conversation';
  // Abrir la app directo en un chat no lleva animación; pasar de la lista al chat, sí (chat.css).
  const [moved, setMoved] = useState(false);
  useEffect(() => {
    const go = () => setMoved(true);
    addEventListener('chaggu:navigate', go, { once: true });
    return () => removeEventListener('chaggu:navigate', go);
  }, []);
  // WhatsApp y Correo con la cuadrícula al lado (botón «Cuadrícula al lado»): arrastras directo a un cuadrito o a un chat.
  const wide = useWide();
  const mode = useSideMode();
  const provider = mode === 'whatsapp' || mode === 'mail' ? mode : null;
  useFindKeys(inConv, mode);
  const shellRef = useRef<HTMLDivElement>(null), path = usePath();
  const [visited, setVisited] = useState<Set<string>>(() => new Set(provider ? [provider] : []));
  const [expandedProvider, setExpandedProvider] = useState<string | null>(() => new URLSearchParams(location.search).get('provider'));
  useEffect(() => { if (provider) setVisited((v) => v.has(provider) ? v : new Set([...v, provider])); }, [provider]);
  useEffect(() => {
    const sync = () => { const value = new URLSearchParams(location.search).get('provider'); setExpandedProvider(value); };
    addEventListener('popstate', sync); addEventListener('chaggu:provider', sync); addEventListener('chaggu:navigate', sync);
    return () => { removeEventListener('popstate', sync); removeEventListener('chaggu:provider', sync); removeEventListener('chaggu:navigate', sync); };
  }, []);
  const providerFrame = (name: 'whatsapp' | 'mail'): PaneFrame => ({
    active: provider === name, count: 1, pinned: false, presentation: 'sidebar', expanded: expandedProvider === name,
    onClose: () => setSideMode('all'), onPin: () => {}, onTint: () => {},
    onOnly: () => { const url = new URL(location.href); if (expandedProvider === name) url.searchParams.delete('provider'); else url.searchParams.set('provider', name); history.pushState(null, '', url); setExpandedProvider(expandedProvider === name ? null : name); window.dispatchEvent(new Event('chaggu:provider')); },
  });
  const sideGrid = useGridSide() && wide && (route.name === 'whatsapp' || route.name === 'mail');
  return (
    <div ref={shellRef} className={`shell ${inConv || route.name === 'waChat' ? 'in-conv' : ''} ${moved ? 'has-moved' : ''} ${provider ? 'has-provider' : ''} ${provider && expandedProvider !== provider && wide ? 'provider-resizable' : ''}`}>
      <Rail route={route} />
      <div className="sidebar-host">
        {/* En el celular la barra no se ve: tampoco se calcula. */}
        {wide && <div className="sidebar-chats" hidden={!!provider}><Sidebar route={route} /></div>}
        {(['whatsapp', 'mail'] as const).filter((p) => visited.has(p) || p === provider).map((p) => <aside key={p} id={`provider-sidebar-${p}`} hidden={provider !== p} className={`provider-sidebar ${expandedProvider === p ? 'is-expanded' : ''}`} aria-label={p === 'mail' ? t('nav.mail') : 'WhatsApp'}>
          {p === 'whatsapp' ? <WaListPane frame={providerFrame(p)} /> : <InboxPane frame={providerFrame(p)} />}
        </aside>)}
        {provider && wide && expandedProvider !== provider && <SidebarResize key={provider} shellRef={shellRef} provider={provider} />}
      </div>
      {/* Fuera de un chat, soltar una conversación arrastrada la abre (dentro, Split.tsx la pone al lado). */}
      <main className={`main ${sideGrid ? 'has-grid-side' : ''}`} onDragOver={inConv ? undefined : (e) => { if (Array.from(e.dataTransfer.types).includes(DRAG_TYPE)) e.preventDefault(); }}
        onDrop={inConv ? undefined : (e) => { const id = e.dataTransfer.getData(DRAG_TYPE); if (id) { e.preventDefault(); navigate(`/c/${id}`); } }}>
        <ConnBar />
        <Contain at={path} fallback={(again) => <Failed onAgain={again} />}>{children}</Contain>
        {sideGrid && <aside className="grid-side" aria-label={t('nav.grid')}><GridArea id={null} side /></aside>}
      </main>
      <MobileTabs route={route} />
      {/* gg siempre a mano (Danny, 29-sep-2026): también dentro de un chat, por encima del campo de escribir. */}
      <AssistantBubble hidden={false} inConv={inConv || route.name === 'grid' || route.name === 'waChat' || sideGrid || !!provider} inWa={route.name === 'waChat' && !sideGrid} />
    </div>
  );
}

export function SignOutButton() {
  return <button className="btn" onClick={() => client.logout().then(() => navigate('/login', true))}>{t('settings.logout')}</button>;
}
