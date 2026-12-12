/**
 * Portada del grupo (CH098, prototipo): tres diseños de «lo que ves al entrar a un grupo».
 * 1 Portada viva · 2 La pelota · 3 Historias. Datos fijos y estado en group-cover-demo.ts; textos solo en español.
 */
import { useState, useSyncExternalStore, type ReactNode } from 'react';
import { toast } from '../menu.tsx';
import {
  COVER, COVER_CONV_ID, COVER_ENABLED, COVER_VARIANT, DATES, ORGS, PEOPLE, PHASES, ROLE_OPTIONS, coverActions, daysTo, orgOf, useCoverState,
  type CoverPerson, type CoverState, type CoverTask, type CoverVariant,
} from './group-cover-demo.ts';
import './GroupCover.css';

export type GroupCoverCtl = { variant: CoverVariant; open: boolean; setOpen: (open: boolean) => void; tab: string; setTab: (tab: string) => void; narrow: boolean };

// El mismo corte con el que la app pasa a una sola columna (styles.css).
const NARROW = '(max-width: 860px)';
const useNarrow = () => useSyncExternalStore(
  (f) => { const m = matchMedia(NARROW); m.addEventListener('change', f); return () => m.removeEventListener('change', f); },
  () => matchMedia(NARROW).matches,
);

/** Null fuera del grupo de ejemplo (y siempre en producción): el chat queda igual que antes. */
export function useGroupCover(convId: string, embedded: boolean): GroupCoverCtl | null {
  const [open, setOpen] = useState(true);
  const [tab, setTab] = useState('');
  const narrow = useNarrow();
  return COVER_ENABLED && COVER_VARIANT !== 4 && convId === COVER_CONV_ID && !embedded ? { variant: COVER_VARIANT, open, setOpen, tab, setTab, narrow } : null;
}

const NAMES = ['Portada', 'La pelota', 'Historias'] as const;

/** En el teléfono cada sección es una pestaña (y el chat, la última). En escritorio se ve todo a la vez. */
type Tab = { id: string; label: string; count?: number };
function coverTabs(variant: CoverVariant, s: CoverState): Tab[] {
  const open = s.tasks.filter((t) => !t.done);
  if (variant === 1) return [{ id: 'resumen', label: 'Resumen' }, { id: 'pendientes', label: 'Pendientes', count: open.length }, { id: 'equipo', label: 'Equipo' }, { id: 'fases', label: 'Fases' }, { id: 'fechas', label: 'Fechas' }];
  if (variant === 2) return [...ORGS.map((o) => ({ id: o.id, label: o.name, count: open.filter((t) => t.orgId === o.id).length })), { id: 'nadie', label: 'Sin dueño', count: open.filter((t) => !t.orgId).length }];
  return [];
}
const activeTab = (cover: GroupCoverCtl, tabs: Tab[]) => (tabs.some((t) => t.id === cover.tab) ? cover.tab : tabs[0]?.id ?? '');

export function GroupCoverTabs({ cover }: { cover: GroupCoverCtl }) {
  const s = useCoverState();
  const tabs = cover.narrow ? coverTabs(cover.variant, s) : [];
  if (tabs.length) {
    const active = activeTab(cover, tabs);
    return (
      <div className="cover-strip" role="tablist">
        {tabs.map((t) => {
          const on = cover.open && t.id === active;
          return <button key={t.id} role="tab" aria-selected={on} className={`gcv-chip ${on ? 'is-on' : ''}`} onClick={() => { cover.setTab(t.id); cover.setOpen(true); }}>{t.label}{t.count != null && <b>{t.count}</b>}</button>;
        })}
        <button role="tab" aria-selected={!cover.open} className={`gcv-chip ${cover.open ? '' : 'is-on'}`} onClick={() => cover.setOpen(false)}>Chat</button>
      </div>
    );
  }
  return (
    <div className="cover-tabs">
      <div className="seg" role="tablist">
        <button role="tab" aria-selected={cover.open} className={cover.open ? 'on' : ''} onClick={() => cover.setOpen(true)}>{NAMES[cover.variant - 1]}</button>
        <button role="tab" aria-selected={!cover.open} className={cover.open ? '' : 'on'} onClick={() => cover.setOpen(false)}>Chat</button>
      </div>
      <span className="cover-proto small muted">Prototipo · diseño {cover.variant} de 3</span>
    </div>
  );
}

export function GroupCover({ cover, meId }: { cover: GroupCoverCtl; meId: string }) {
  const s = useCoverState();
  const me = PEOPLE.find((p) => p.id === meId) ?? PEOPLE[3]!;
  const toChat = () => cover.setOpen(false);
  const tabs = cover.narrow ? coverTabs(cover.variant, s) : [];
  // null = escritorio: todo a la vez, sin pestañas.
  const tab = tabs.length ? activeTab(cover, tabs) : null;
  return (
    <div className={`group-cover gcv-${cover.variant}`}>
      {cover.variant === 1 ? <Portada s={s} me={me} tab={tab} toChat={toChat} /> : cover.variant === 2 ? <Pelota s={s} me={me} tab={tab} /> : <Historias s={s} me={me} toChat={toChat} />}
    </div>
  );
}

type P = { s: CoverState; me: CoverPerson };
const person = (id: string | null) => PEOPLE.find((p) => p.id === id) ?? null;
const first = (name: string) => name.split(' ')[0] ?? name;
const initials = (name: string) => { const w = name.split(' '); return `${w[0]?.[0] ?? ''}${w[w.length - 1]?.[0] ?? ''}`.toUpperCase(); };
const copyText = (text: string) => void (navigator.clipboard?.writeText(text) ?? Promise.reject(new Error('sin portapapeles'))).then(() => toast('Mensaje copiado'), () => toast('No se pudo copiar'));

/** Quién la tiene: la persona con su rol en este grupo, el equipo de una empresa o nadie. */
function who(t: CoverTask, s: CoverState) {
  const p = person(t.ownerId), o = orgOf(t.orgId);
  if (p) return `${p.name}${s.roles[p.id] ? ` · ${s.roles[p.id]}` : ''}`;
  return o ? `Equipo ${o.name}` : 'Sin dueño';
}

function Av({ p, size = 26 }: { p: CoverPerson; size?: number }) {
  const o = orgOf(p.orgId);
  return <span className="gcv-av" aria-hidden style={{ width: size, height: size, background: o?.bg, color: o?.fg, fontSize: Math.round(size * 0.4) }}>{initials(p.name)}</span>;
}

function OrgTag({ id, children }: { id: string; children?: ReactNode }) {
  const o = orgOf(id);
  return o ? <span className="gcv-org" style={{ color: o.fg }}><i style={{ background: o.dot }} />{children ?? o.name}</span> : null;
}

/** Rol por grupo: cualquiera lo pone o lo cambia con un toque. */
function RoleTag({ p, s, me }: P & { p: CoverPerson }) {
  const [picking, setPicking] = useState(false);
  const o = orgOf(p.orgId), role = s.roles[p.id];
  if (picking) return (
    <span className="gcv-roles">
      {ROLE_OPTIONS.map((r) => <button key={r} className={`gcv-chip ${r === role ? 'is-on' : ''}`} onClick={() => { coverActions.setRole(p.id, r); setPicking(false); }}>{r}</button>)}
    </span>
  );
  return role
    ? <button className="gcv-role" style={{ background: o?.bg, color: o?.fg }} title="Cambiar rol" onClick={() => setPicking(true)}>{role}</button>
    : <button className="gcv-role is-empty" onClick={() => setPicking(true)}>{p.id === me.id ? 'Elegir mi rol' : 'Dar rol'}</button>;
}

function Team({ s, me }: P) {
  return <>{ORGS.map((o) => {
    const list = PEOPLE.filter((p) => p.orgId === o.id);
    return (
      <div key={o.id} className="gcv-team">
        <OrgTag id={o.id}>{o.name} · {list.length}</OrgTag>
        {list.map((p) => <div key={p.id} className="gcv-person"><Av p={p} /><span className="grow ellipsis">{p.name}{p.id === me.id ? ' (tú)' : ''}</span><RoleTag p={p} s={s} me={me} /></div>)}
      </div>
    );
  })}</>;
}

function Card({ title, aside, warn, children }: { title: string; aside?: string; warn?: boolean; children: ReactNode }) {
  return (
    <section className="gcv-card">
      <div className="gcv-card-head"><span className="gcv-eyebrow">{title}</span>{aside && <span className={warn ? 'gcv-warn' : 'small muted'}>{aside}</span>}</div>
      {children}
    </section>
  );
}

function Phases() {
  return (
    <ol className="gcv-phases">
      {PHASES.map((p, i) => (
        <li key={p.title} className={i === 0 ? 'is-on' : ''}>
          <span className="gcv-num" aria-hidden>{i + 1}</span>
          <div className="grow"><b>{p.title}</b>{p.note && <div className="gcv-sub">{p.note}</div>}</div>
          {i === 0 && <span className="gcv-now">Ahora</span>}
        </li>
      ))}
    </ol>
  );
}

function Dates({ pubOnly }: { pubOnly?: boolean }) {
  return <dl className="gcv-dates">{DATES.filter((d) => !pubOnly || d.pub).map((d) => <div key={d.when}><dt>{d.when}</dt><dd>{d.what}</dd></div>)}</dl>;
}

function TaskRow({ t, s, me }: P & { t: CoverTask }) {
  const orphan = !t.orgId && !t.done;
  return (
    <div className={`gcv-task ${t.done ? 'is-done' : ''}`}>
      <input type="checkbox" checked={t.done} onChange={() => coverActions.toggleDone(t.id)} aria-label={t.title} />
      <div className="grow">
        <div className="gcv-task-title">{t.title}</div>
        <div className={`gcv-sub ${orphan ? 'gcv-warn-text' : ''}`}>{[t.due, who(t, s)].filter(Boolean).join(' · ')}</div>
      </div>
      {orphan && <button className="btn small" onClick={() => coverActions.take(t.id, me.id)}>Tomarla</button>}
    </div>
  );
}

function NextSession({ s }: { s: CoverState }) {
  return (
    <section className="gcv-next">
      <div className="grow"><div className="gcv-eyebrow">Próxima sesión</div><b>{COVER.nextSession.when}</b><div className="gcv-sub">{COVER.nextSession.what}</div></div>
      <button className={`gcv-go ${s.going ? 'is-on' : ''}`} aria-pressed={s.going} onClick={() => coverActions.setGoing(!s.going)}>{s.going ? 'Voy ✓' : 'Voy'}</button>
    </section>
  );
}

/* ───────── 1 · Portada viva ───────── */

function Portada({ s, me, tab, toChat }: P & { tab: string | null; toChat: () => void }) {
  const [pub, setPub] = useState(false);
  const open = s.tasks.filter((t) => !t.done);
  const orphan = open.filter((t) => !t.orgId).length;
  const summary = (
    <>
      <section className="gcv-hero">
        <div className="gcv-hero-top"><span className="gcv-live">En marcha</span><span className="gcv-dim">{COVER.kickoff}</span></div>
        <h1>{COVER.goal}</h1>
        <p>{COVER.scope}</p>
        <div className="gcv-stats">
          <div className="gcv-stat is-hot"><b>{daysTo(2027, 3, 1)}</b><span>días para la meta</span></div>
          <div className="gcv-stat"><b>{daysTo(2027, 2, 15)}</b><span>días para la visita del ente certificador</span></div>
          <div className="gcv-stat"><b>{open.length}</b><span>pendientes abiertos</span></div>
        </div>
        <div>
          <div className="gcv-phasebar" aria-hidden>{PHASES.map((p, i) => <i key={p.title} className={i === 0 ? 'is-on' : ''} />)}</div>
          <div className="gcv-dim" style={{ marginTop: 8 }}>Fase 1 de {PHASES.length} · {PHASES[0]!.title}</div>
        </div>
        <div><button className="gcv-btn-light" onClick={() => setPub(true)}>Compartir el avance hacia afuera</button></div>
      </section>
      <NextSession s={s} />
      <p className="gcv-by">Chaggu la armó con el kickoff de hoy. La cuida <b>{COVER.keeper}</b>, de Kiggu. <button className="link-btn" onClick={toChat}>Sugerir un cambio en el chat</button></p>
    </>
  );
  const cards: Record<string, ReactNode> = {
    pendientes: (
      <Card key="pendientes" title={`Pendientes · ${open.length}`} aside={orphan ? `${orphan} sin dueño` : undefined} warn>
        {s.tasks.map((t) => <TaskRow key={t.id} t={t} s={s} me={me} />)}
      </Card>
    ),
    equipo: <Card key="equipo" title="Equipo" aside="Rol en este grupo"><Team s={s} me={me} /></Card>,
    fases: <Card key="fases" title="Fases" aside="Las mueve: Líder del proceso"><Phases /></Card>,
    fechas: <Card key="fechas" title="Fechas clave"><Dates /></Card>,
  };
  return (
    <div className={`gcv-col ${tab === null ? 'gcv-wide' : ''}`}>
      {tab === null ? (
        // Escritorio: tablero de un vistazo. La meta a la izquierda y el trabajo a la derecha.
        <div className="gcv-desk">
          <div className="gcv-desk-side">{summary}</div>
          <div className="gcv-grid">{Object.values(cards)}</div>
        </div>
      ) : tab === 'resumen' ? summary : cards[tab]}
      {pub && <PublicPreview onClose={() => setPub(false)} />}
    </div>
  );
}

/** Lo que ve quien recibe el enlace (el cliente): solo lo público, y la invitación a crear su grupo. */
export function PublicPreview({ onClose }: { onClose: () => void }) {
  return (
    <div className="gcv-scrim" role="dialog" aria-modal="true" aria-label="Así se ve hacia afuera" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="gcv-public">
        <div className="gcv-public-bar"><span className="serif">chaggu</span><span className="gcv-tag">Solo lectura</span><span className="grow" /><button className="icon-btn" aria-label="Cerrar" onClick={onClose}>×</button></div>
        <div className="gcv-public-body">
          <div className="gcv-eyebrow">Xertify · avance para Los Andes</div>
          <h2>{COVER.outside}</h2>
          <div className="gcv-sub">Se actualiza sola cuando el grupo avanza. Solo muestra lo que el grupo marcó como público.</div>
          <Card title="Fases" aside={`Fase 1 de ${PHASES.length}`}><Phases /></Card>
          <Card title="Lo que viene"><Dates pubOnly /></Card>
          <div className="gcv-public-cta">
            <b className="serif">¿Llevas proyectos con clientes y proveedores?</b>
            <span>Arma una portada así para tu grupo.</span>
            <span className="gcv-btn-accent" aria-hidden>Crear mi grupo en Chaggu</span>
          </div>
        </div>
        <div className="gcv-public-foot"><span className="small muted grow">Así lo ve quien recibe el enlace.</span><button className="btn small" onClick={() => copyText(COVER.outside)}>Copiar mensaje</button></div>
      </div>
    </div>
  );
}

/* ───────── 2 · La pelota ───────── */

function Pelota({ s, me, tab }: P & { tab: string | null }) {
  const [passing, setPassing] = useState<string | null>(null);
  const open = s.tasks.filter((t) => !t.done);
  const lanes: { id: string | null; name: string }[] = [...ORGS.map((o) => ({ id: o.id as string | null, name: o.name })), { id: null, name: 'Nadie' }];
  // Teléfono: una empresa por pestaña (el marcador ya va en las pestañas). Escritorio: las cuatro columnas.
  const shown = tab === null ? lanes : lanes.filter((l) => (l.id ?? 'nadie') === tab);
  const passTask = s.tasks.find((t) => t.id === passing);
  return (
    <div className="gcv-col gcv-wide">
      <header className="gcv-ball-head">
        <h1>¿Quién tiene la pelota?</h1>
        <p>{open.length} pendientes del kickoff. Cada uno lo tiene una empresa, o nadie.</p>
      </header>
      {tab === null && (
        <div className="gcv-score">
          {lanes.map((l) => {
            const o = orgOf(l.id), n = open.filter((t) => t.orgId === l.id).length;
            return <div key={l.name} className={`gcv-score-cell ${o ? '' : 'is-nobody'}`} style={o ? { background: o.bg, color: o.fg } : undefined}><b>{n}</b><span>{o ? l.name : 'Sin dueño'}</span></div>;
          })}
        </div>
      )}
      <div className="gcv-lanes">
        {shown.map((l) => {
          const list = s.tasks.filter((t) => t.orgId === l.id), n = list.filter((t) => !t.done).length;
          return (
            <section key={l.name} className="gcv-lane">
              <h2>{l.id ? <OrgTag id={l.id}>{l.name} tiene {n}</OrgTag> : <span className="gcv-org is-nobody"><i />Nadie la tiene · {n}</span>}</h2>
              {list.length === 0 && <div className="gcv-empty">Nada por ahora.</div>}
              {list.map((t) => <BallCard key={t.id} t={t} s={s} me={me} onPass={() => setPassing(t.id)} />)}
            </section>
          );
        })}
      </div>
      {passTask && <PassSheet t={passTask} s={s} onClose={() => setPassing(null)} />}
    </div>
  );
}

function BallCard({ t, s, me, onPass }: P & { t: CoverTask; onPass: () => void }) {
  const owner = person(t.ownerId), dep = s.tasks.find((x) => x.id === t.dependsOn);
  return (
    <article className={`gcv-ball ${t.done ? 'is-done' : ''} ${t.orgId ? '' : 'is-nobody'}`}>
      <div className="gcv-task-title">{t.title}</div>
      {t.note && <div className="gcv-sub">{t.note}</div>}
      <div className="gcv-tags">
        {t.due && <span className="gcv-tag">{t.due}</span>}
        {t.waitingOrgId && <span className="gcv-tag is-wait">Esperando a {orgOf(t.waitingOrgId)?.name}</span>}
        {t.withOrgId && <span className="gcv-tag">Con {orgOf(t.withOrgId)?.name}</span>}
        {dep && !dep.done && <span className="gcv-tag" title={dep.title}>Depende de: {dep.title}</span>}
      </div>
      <div className="gcv-ball-foot">
        {owner && <Av p={owner} size={22} />}
        <span className="grow ellipsis gcv-sub">{who(t, s)}</span>
        {t.done ? <button className="btn small ghost" onClick={() => coverActions.toggleDone(t.id)}>Deshacer</button>
          : !t.orgId ? <button className="btn small primary" onClick={() => coverActions.take(t.id, me.id)}>Tomarla</button>
          : <><button className="btn small" onClick={onPass}>Pasar</button><button className="btn small primary" onClick={() => coverActions.toggleDone(t.id)}>Listo</button></>}
      </div>
    </article>
  );
}

function PassSheet({ t, s, onClose }: { t: CoverTask; s: CoverState; onClose: () => void }) {
  const others = ORGS.filter((o) => o.id !== t.orgId);
  const [orgId, setOrgId] = useState(others[0]!.id);
  const [ownerId, setOwnerId] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const org = orgOf(orgId)!;
  const send = () => { coverActions.pass(t.id, orgId, ownerId); toast(`La pelota pasó a ${person(ownerId)?.name ?? org.name}`); onClose(); };
  return (
    <div className="gcv-scrim" role="dialog" aria-modal="true" aria-label="Pasar la pelota" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="gcv-sheet">
        <h3 className="serif">Pasar la pelota</h3>
        <div className="gcv-quote">{t.title}</div>
        <div className="gcv-eyebrow">¿A qué empresa?</div>
        <div className="gcv-pick">
          {others.map((o) => <button key={o.id} className={`gcv-chip ${o.id === orgId ? 'is-on' : ''}`} aria-pressed={o.id === orgId} onClick={() => { setOrgId(o.id); setOwnerId(null); }}>{o.name}</button>)}
        </div>
        <div className="gcv-eyebrow">¿A quién? Por su rol en este grupo</div>
        <div className="gcv-options">
          <label className="gcv-option"><input type="radio" name="gcv-to" checked={ownerId === null} onChange={() => setOwnerId(null)} /><span className="grow">Todo {org.name}</span></label>
          {PEOPLE.filter((p) => p.orgId === orgId).map((p) => (
            <label key={p.id} className="gcv-option"><input type="radio" name="gcv-to" checked={ownerId === p.id} onChange={() => setOwnerId(p.id)} /><Av p={p} size={24} /><span className="grow ellipsis">{p.name}</span><span className="gcv-sub">{s.roles[p.id] ?? 'Sin rol'}</span></label>
          ))}
        </div>
        <textarea className="gcv-note" rows={2} aria-label="Nota para quien la recibe" placeholder="Una nota para quien la recibe (opcional)" value={note} onChange={(e) => setNote(e.target.value)} />
        <div className="gcv-hint">Quien todavía no usa Chaggu la recibe por WhatsApp o correo, con un enlace para responder sin instalar nada.</div>
        <div className="gcv-sheet-foot"><button className="btn" onClick={onClose}>Cancelar</button><button className="btn primary" onClick={send}>Pasar a {org.name}</button></div>
      </div>
    </div>
  );
}

/* ───────── 3 · Historias ───────── */

const CHAPTERS = ['Arrancamos', 'El camino', 'Quién es quién', 'Agenda', 'Tu rol', 'Cuéntalo'];
const STORIES = CHAPTERS.length;

function Historias({ s, me, toChat }: P & { toChat: () => void }) {
  const [i, setI] = useState(0);
  const go = (n: number) => setI(Math.max(0, Math.min(STORIES - 1, n)));
  const myRole = s.roles[me.id];
  const open = s.tasks.filter((t) => !t.done);
  const mine = open.filter((t) => t.ownerId === me.id || (t.orgId === me.orgId && !t.ownerId));
  const noRole = PEOPLE.filter((p) => !s.roles[p.id]).length;
  const slides: ReactNode[] = [
    <>
      <div className="gcv-kicker">1 de diciembre · kickoff</div>
      <h1 className="gcv-huge">Arrancamos.</h1>
      <p className="gcv-lead">{COVER.goal}.</p>
      <div className="gcv-trio">{ORGS.map((o, k) => <span key={o.id}>{k > 0 && <em aria-hidden>×</em>}<b style={{ background: o.bg, color: o.fg }}>{o.name}</b></span>)}</div>
      <div className="gcv-story-stats">
        <div><b>{daysTo(2027, 3, 1)}</b><span>días para la meta</span></div>
        <div><b>{PEOPLE.length}</b><span>personas</span></div>
        <div><b>{open.length}</b><span>pendientes</span></div>
      </div>
    </>,
    <>
      <div className="gcv-kicker">El camino</div>
      <h1 className="gcv-big">Cuatro fases hasta el certificado.</h1>
      <Phases />
    </>,
    <>
      <div className="gcv-kicker">Quién es quién</div>
      <h1 className="gcv-big">Tres empresas, diez personas.</h1>
      {noRole > 0 && <p className="gcv-sub">{noRole} todavía no tienen rol en este grupo.</p>}
      {ORGS.map((o) => (
        <div key={o.id} className="gcv-team">
          <OrgTag id={o.id} />
          {PEOPLE.filter((p) => p.orgId === o.id).map((p) => <div key={p.id} className="gcv-person"><Av p={p} size={22} /><span className="grow ellipsis">{p.name}</span><span className="gcv-sub">{s.roles[p.id] ?? 'Sin rol'}</span></div>)}
        </div>
      ))}
    </>,
    <>
      <div className="gcv-kicker">Agenda</div>
      <h1 className="gcv-big">Seis fechas para tener a la vista.</h1>
      <Dates />
    </>,
    <>
      <div className="gcv-kicker">Tu rol en este grupo</div>
      <h1 className="gcv-big">{myRole ? `${first(me.name)}, aquí tu rol es ${myRole}.` : `${first(me.name)}, todavía no tienes rol aquí.`}</h1>
      <div className="gcv-pick">
        {ROLE_OPTIONS.map((r) => <button key={r} className={`gcv-chip ${r === myRole ? 'is-on' : ''}`} aria-pressed={r === myRole} onClick={() => coverActions.setRole(me.id, r)}>{r}</button>)}
      </div>
      <div className="gcv-eyebrow">Lo tuyo esta semana</div>
      {mine.length === 0 && <div className="gcv-empty">Nada pendiente de tu lado.</div>}
      {mine.map((t) => (
        <div key={t.id} className="gcv-mine">
          <div className="grow"><div className="gcv-task-title">{t.title}</div><div className="gcv-sub">{[t.due, t.ownerId === me.id ? 'Es tuya' : who(t, s)].filter(Boolean).join(' · ')}</div></div>
          {t.ownerId === me.id ? <button className="gcv-chip" onClick={() => coverActions.toggleDone(t.id)}>Listo</button> : <button className="gcv-chip is-on" onClick={() => coverActions.take(t.id, me.id)}>Tomarla</button>}
        </div>
      ))}
      <div className="gcv-mine">
        <div className="grow"><div className="gcv-task-title">{COVER.nextSession.when}</div><div className="gcv-sub">{COVER.nextSession.what}</div></div>
        <button className={`gcv-chip ${s.going ? 'is-on' : ''}`} aria-pressed={s.going} onClick={() => coverActions.setGoing(!s.going)}>{s.going ? 'Voy ✓' : 'Voy'}</button>
      </div>
    </>,
    <>
      <div className="gcv-kicker">Cuéntalo</div>
      <h1 className="gcv-big">Una tarjeta lista para mandar.</h1>
      <div className="gcv-share-card">
        <div className="gcv-eyebrow">ISO 27001 · en marcha</div>
        <p className="serif">{COVER.outside}</p>
        <div className="gcv-share-foot"><span>Xertify × Kiggu × Cloudseguro</span><span>Hecho en Chaggu</span></div>
      </div>
      <div className="gcv-story-actions">
        <button className="gcv-btn-accent" onClick={() => copyText(COVER.outside)}>Copiar para WhatsApp</button>
        <button className="gcv-btn-ghost" onClick={toChat}>Ir al chat</button>
      </div>
    </>,
  ];
  return (
    <div className="gcv-stage">
      {/* Las dos últimas (tu rol y compartir) esperan a la persona: no avanzan solas. */}
      <div className={`gcv-story ${i >= 4 ? 'is-hold' : ''}`}>
        <div className="gcv-bars" aria-hidden>
          {slides.map((_, k) => <span key={k} className={k < i ? 'is-done' : k === i ? 'is-on' : ''}><i key={`${k}:${i}`} onAnimationEnd={k === i ? () => go(i + 1) : undefined} /></span>)}
        </div>
        <div className="gcv-story-head"><span className="gcv-story-mark" aria-hidden>ISO</span><b>ISO 27001</b><span className="gcv-dim">Kickoff · {i + 1} de {STORIES}</span></div>
        <div className={`gcv-slide gcv-slide-${i + 1}`} key={i}>{slides[i]}</div>
        <div className="gcv-story-nav">
          <button aria-label="Anterior" disabled={i === 0} onClick={() => go(i - 1)}>‹</button>
          <button aria-label="Siguiente" disabled={i === STORIES - 1} onClick={() => go(i + 1)}>›</button>
        </div>
      </div>
      {/* Solo en escritorio: el índice de capítulos al lado, para saltar sin esperar. */}
      <nav className="gcv-chapters" aria-label="Capítulos del resumen">
        <div className="gcv-eyebrow">Resumen del kickoff</div>
        {CHAPTERS.map((c, k) => <button key={c} className={k === i ? 'is-on' : ''} aria-current={k === i} onClick={() => go(k)}><span>{k + 1}</span>{c}</button>)}
        <button className="gcv-btn-ghost" onClick={toChat}>Ir al chat</button>
      </nav>
    </div>
  );
}
