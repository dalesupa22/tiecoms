/**
 * «Acta viva» (CH098, variante 4 del prototipo). El resumen de la reunión no tapa el chat: vive en él.
 * - Una tarjeta en la conversación (el mensaje de quien lleva el acta), con lo más urgente y checks ahí mismo.
 * - Una barra fija bajo el encabezado: avance, lo tuyo y la próxima sesión, a un toque.
 * - Una hoja que sube desde abajo en el teléfono (panel lateral en escritorio) con todo: pendientes, quién es quién, fechas.
 * - Cada cosa que alguien hace en el acta queda como una línea en el chat, para que el grupo lo vea sin preguntar.
 * Solo en desarrollo y en el grupo de ejemplo del arnés; nada se guarda.
 */
import { useEffect, useRef, useState, useSyncExternalStore, type PointerEvent as RPointerEvent } from 'react';
import { toast } from '../menu.tsx';
import {
  COVER, COVER_CONV_ID, COVER_ENABLED, COVER_VARIANT, DATES, PEOPLE, PHASES, ORGS, ROLE_OPTIONS,
  coverActions, daysTo, orgOf, useCoverState, type CoverPerson, type CoverState, type CoverTask,
} from './group-cover-demo.ts';
import { PublicPreview } from './GroupCover.tsx';
import './ActaViva.css';

export function useActa(convId: string, embedded: boolean): boolean {
  return COVER_ENABLED && COVER_VARIANT === 4 && convId === COVER_CONV_ID && !embedded;
}

/* La hoja se abre desde la barra, la tarjeta o una línea del chat: estado compartido del módulo. */
type Filter = 'mio' | 'todo' | 'nadie';
let sheet: Filter | null = null;
const sheetSubs = new Set<() => void>();
const openSheet = (f: Filter | null) => { sheet = f; sheetSubs.forEach((s) => s()); };
const useSheet = () => useSyncExternalStore((f) => { sheetSubs.add(f); return () => { sheetSubs.delete(f); }; }, () => sheet);

const narrowQuery = typeof matchMedia === 'function' ? matchMedia('(max-width: 860px)') : null;
const useNarrow = () => useSyncExternalStore((f) => { narrowQuery?.addEventListener('change', f); return () => narrowQuery?.removeEventListener('change', f); }, () => narrowQuery?.matches ?? false);

const personOf = (id: string | null | undefined) => PEOPLE.find((p) => p.id === id) ?? null;
const first = (id: string | null | undefined) => personOf(id)?.name.split(' ')[0] ?? '';
const initials = (name: string) => { const w = name.split(' '); return `${w[0]?.[0] ?? ''}${w[w.length - 1]?.[0] ?? ''}`.toUpperCase(); };
const short = (s: string, n = 46) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** Lo mío: lo que tengo yo, lo de mi empresa sin persona, y lo que espera a mi empresa. */
const isMine = (t: CoverTask, me: string) => {
  const myOrg = personOf(me)?.orgId;
  return !t.done && (t.ownerId === me || (!t.ownerId && !!t.orgId && t.orgId === myOrg) || t.waitingOrgId === myOrg);
};
const counts = (s: CoverState, me: string) => ({
  done: s.tasks.filter((t) => t.done).length,
  total: s.tasks.length,
  mine: s.tasks.filter((t) => isMine(t, me)).length,
  nobody: s.tasks.filter((t) => !t.done && !t.orgId).length,
});

/* Acciones que además dejan rastro en el chat. */
const act = {
  check: (t: CoverTask, me: string, s: CoverState) => {
    coverActions.toggleDone(t.id);
    const n = s.tasks.filter((x) => x.done).length + (t.done ? -1 : 1);
    coverActions.log(me, t.done ? `reabrió «${short(t.title)}»` : `marcó listo «${short(t.title)}» · ${n} de ${s.tasks.length}`, t.done ? '↺' : '✓');
  },
  take: (t: CoverTask, me: string) => { coverActions.take(t.id, me); coverActions.log(me, `tomó «${short(t.title)}»`, '✋'); toast('Quedó a tu nombre. El grupo lo ve en el chat.'); },
  give: (t: CoverTask, me: string, to: CoverPerson) => {
    coverActions.take(t.id, to.id);
    coverActions.log(me, `le pasó «${short(t.title, 36)}» a ${to.name.split(' ')[0]}`, '→');
    toast(`${to.name.split(' ')[0]} recibe un aviso en Chaggu.`);
  },
  unwait: (t: CoverTask, me: string) => {
    const org = orgOf(personOf(me)?.orgId)?.name ?? '';
    coverActions.unwait(t.id);
    coverActions.log(me, `avisó que ${org} ya hizo su parte en «${short(t.title, 36)}»`, '↗');
  },
  role: (me: string, role: string) => { coverActions.setRole(me, role); coverActions.log(me, `ahora es ${role} en este grupo`, '★'); },
  going: (s: CoverState, me: string) => { coverActions.setGoing(!s.going); if (!s.going) coverActions.log(me, 'va a la sesión del jue 10 dic', '📅'); },
};

function Av({ p, size = 22, one = false }: { p: CoverPerson | null; size?: number; one?: boolean }) {
  if (!p) return null;
  const o = orgOf(p.orgId);
  return <span className="acta-av" aria-hidden style={{ width: size, height: size, background: o?.bg, color: o?.fg, fontSize: Math.round(size * (one ? 0.5 : 0.42)) }}>{one ? p.name[0] : initials(p.name)}</span>;
}

function Ring({ done, total, size = 34 }: { done: number; total: number; size?: number }) {
  const r = size / 2 - 3, c = 2 * Math.PI * r;
  return (
    <svg className="acta-ring" width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden>
      <circle cx={size / 2} cy={size / 2} r={r} className="acta-ring-bg" />
      <circle cx={size / 2} cy={size / 2} r={r} className="acta-ring-fg" strokeDasharray={c} strokeDashoffset={c * (1 - done / total)} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      <text x="50%" y="53%" dominantBaseline="middle" textAnchor="middle">{done}/{total}</text>
    </svg>
  );
}

/* ───────── Barra fija bajo el encabezado ───────── */

export function ActaBar({ meId }: { meId: string }) {
  const s = useCoverState();
  const c = counts(s, meId);
  return (
    <button type="button" className="acta-bar" onClick={() => openSheet(c.mine ? 'mio' : 'todo')} aria-label="Abrir el acta del kickoff">
      <Ring done={c.done} total={c.total} />
      <span className="acta-bar-text">
        <b>Acta del kickoff</b>
        <span>
          {c.mine ? <em>{c.mine} {c.mine === 1 ? 'te toca' : 'te tocan'}</em> : <em className="is-ok">Nada pendiente tuyo</em>}
          {c.nobody > 0 && <> · <i>{c.nobody} sin dueño</i></>}
          {' · '}Jue 10 dic, 2:30
        </span>
      </span>
      <span className="acta-bar-go" aria-hidden>›</span>
    </button>
  );
}

/* ───────── Tarjeta en el chat (el mensaje de Juana) ───────── */

export function ActaCard({ meId }: { meId: string }) {
  const s = useCoverState();
  const c = counts(s, meId);
  // Primero lo mío, luego lo que no tiene dueño, luego el resto; solo tres en la tarjeta.
  const rank = (t: CoverTask) => (t.done ? 3 : isMine(t, meId) ? 0 : !t.orgId ? 1 : 2);
  const top = [...s.tasks].sort((a, b) => rank(a) - rank(b)).slice(0, 3);
  return (
    <div className="acta-card">
      <div className="acta-card-top">
        <span className="acta-eyebrow">Acta · Kickoff 1 dic</span>
        <span className="acta-orgs">{ORGS.map((o) => <i key={o.id} style={{ background: o.dot }} title={o.name} />)}</span>
      </div>
      <h3>{COVER.goal}</h3>
      <div className="acta-progress" aria-label={`${c.done} de ${c.total} listos`}><i style={{ width: `${(c.done / c.total) * 100}%` }} /></div>
      <div className="acta-progress-label"><b>{c.done} de {c.total} listos</b> · {daysTo(2027, 3, 1)} días para la meta</div>
      <ul className="acta-tasks is-compact">{top.map((t) => <TaskLine key={t.id} t={t} me={meId} />)}</ul>
      <button type="button" className="acta-more" onClick={() => openSheet('todo')}>Ver los {c.total} pendientes, fechas y quién es quién</button>
      <div className="acta-card-foot">
        <span className="acta-faces" aria-hidden>{['harold', 'santiago', 'fidel', 'juansebastian'].map((id) => <Av key={id} p={personOf(id)} size={22} one />)}</span>
        <span className="small muted grow">Visto por 7 de 10</span>
        {c.mine > 0 && <button type="button" className="btn small primary" onClick={() => openSheet('mio')}>Lo mío · {c.mine}</button>}
      </div>
    </div>
  );
}

/* Selector propio que sube como segunda hoja (el menú de la app queda detrás de la hoja en el teléfono). */
type ChoiceOpt = { key: string; label: string; aside?: string | null; person?: CoverPerson };
type Choice = { title: string; sub?: string; groups: { name: string; dot?: string; options: ChoiceOpt[] }[]; onPick: (key: string) => void };
let choice: Choice | null = null;
const choiceSubs = new Set<() => void>();
const openChoice = (c: Choice | null) => { choice = c; choiceSubs.forEach((f) => f()); };
const useChoice = () => useSyncExternalStore((f) => { choiceSubs.add(f); return () => { choiceSubs.delete(f); }; }, () => choice);

/** Pasarle el pendiente a alguien del grupo: por empresa, con su rol aquí. */
function giveChoice(t: CoverTask, me: string, s: CoverState) {
  openChoice({
    title: `Pasar «${short(t.title, 40)}»`,
    sub: 'Le llega un aviso en Chaggu y queda la línea en el chat. Si aún no usa Chaggu, le llega por WhatsApp o correo.',
    groups: ORGS.map((o) => ({
      name: o.name, dot: o.dot,
      options: PEOPLE.filter((p) => p.orgId === o.id && p.id !== t.ownerId).map((p) => ({ key: p.id, label: p.id === me ? `${p.name} (yo)` : p.name, aside: s.roles[p.id], person: p })),
    })),
    onPick: (id) => { const p = personOf(id)!; if (id === me) act.take(t, me); else act.give(t, me, p); },
  });
}

function roleChoice(me: string) {
  openChoice({
    title: 'Tu rol en este grupo',
    sub: 'Solo aplica aquí. En otro grupo puedes tener otro.',
    groups: [{ name: 'Roles', options: ROLE_OPTIONS.map((r) => ({ key: r, label: r })) }],
    onPick: (r) => act.role(me, r),
  });
}

function ActaChoice() {
  const c = useChoice();
  if (!c) return null;
  return (
    <div className="acta-scrim is-top" onClick={(e) => { if (e.target === e.currentTarget) openChoice(null); }}>
      <section className="acta-sheet acta-choice" role="dialog" aria-modal="true" aria-label={c.title}>
        <div className="acta-grab"><i /></div>
        <header className="acta-sheet-head">
          <div className="grow"><b className="acta-choice-title">{c.title}</b>{c.sub && <div className="small muted">{c.sub}</div>}</div>
          <button type="button" className="acta-close" aria-label="Cerrar" onClick={() => openChoice(null)}>×</button>
        </header>
        <div className="acta-sheet-body">
          {c.groups.map((g) => (
            <div key={g.name} className="acta-team-org">
              {c.groups.length > 1 && <div className="acta-team-name">{g.dot && <i style={{ background: g.dot }} />}{g.name}</div>}
              {g.options.map((o) => (
                <button key={o.key} type="button" className="acta-team-row acta-choice-row" onClick={() => { openChoice(null); c.onPick(o.key); }}>
                  {o.person && <Av p={o.person} size={26} />}
                  <span className="grow ellipsis">{o.label}</span>
                  {o.aside && <span className="acta-role">{o.aside}</span>}
                </button>
              ))}
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

function TaskLine({ t, me }: { t: CoverTask; me: string }) {
  const s = useCoverState();
  const owner = personOf(t.ownerId);
  const org = orgOf(t.orgId);
  const dep = t.dependsOn ? s.tasks.find((x) => x.id === t.dependsOn) : null;
  const waitsOnUs = !t.done && !!t.waitingOrgId && t.waitingOrgId === personOf(me)?.orgId;
  const who = owner ? <><Av p={owner} size={16} />{owner.id === me ? 'Tú' : first(owner.id)}</>
    : org ? <><i style={{ background: org.dot }} />{org.name} · sin persona</> : null;
  return (
    <li className={`acta-task ${t.done ? 'is-done' : ''} ${isMine(t, me) ? 'is-mine' : ''}`}>
      <button type="button" className="acta-check" aria-pressed={t.done} aria-label={t.done ? 'Reabrir' : 'Marcar listo'} onClick={() => act.check(t, me, s)}>{t.done ? '✓' : ''}</button>
      <div className="acta-task-main">
        <div className="acta-task-title">{t.title}</div>
        <div className="acta-task-meta">
          {/* El dueño es un botón: tocarlo deja pasarle el pendiente a otra persona del grupo. */}
          {t.done ? (who && <span className="acta-who">{who}</span>)
            : <button type="button" className={`acta-who is-btn ${who ? '' : 'acta-nobody'}`} title="Pasarlo a alguien" onClick={() => giveChoice(t, me, s)}>{who ?? 'Sin dueño'}<span className="acta-caret" aria-hidden>▾</span></button>}
          {t.due && !t.done && <span className="acta-due">{t.due}</span>}
          {t.waitingOrgId && !t.done && <span className="acta-wait">{waitsOnUs ? 'Te espera a ti' : `Espera a ${orgOf(t.waitingOrgId)?.name}`}</span>}
          {dep && !dep.done && !t.done && <span className="acta-wait">Después de «{short(dep.title, 28)}»</span>}
        </div>
      </div>
      {waitsOnUs ? <button type="button" className="acta-take" onClick={() => act.unwait(t, me)}>Ya va lo nuestro</button>
        : !t.ownerId && !t.done && <button type="button" className="acta-take" onClick={() => act.take(t, me)}>Tomarla</button>}
    </li>
  );
}

/* ───────── Rol por grupo, junto al nombre en cada mensaje ───────── */

export function ActaRoleChip({ personId, meId }: { personId: string; meId: string }) {
  const s = useCoverState();
  const role = s.roles[personId];
  if (role) return <span className="acta-role" title="Rol en este grupo">{role}</span>;
  if (personId !== meId) return null;
  return (
    <button type="button" className="acta-role is-empty" onClick={(e) => { e.stopPropagation(); roleChoice(meId); }}>+ tu rol aquí</button>
  );
}

/* ───────── Lo que pasa en el acta, en el chat ───────── */

export function ActaFeed() {
  const s = useCoverState();
  // Lo que acabas de hacer tiene que quedar a la vista: el chat baja hasta la línea nueva.
  useEffect(() => {
    if (!s.log.length) return;
    const el = document.querySelector<HTMLElement>('.conv-main .msgs');
    el?.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  }, [s.log.length]);
  if (!s.log.length) return null;
  return (
    <>
      {s.log.map((l) => (
        <div key={l.id} className="acta-line" role="status">
          <span className={`acta-line-dot ${l.icon === '✓' ? 'is-done' : ''}`} aria-hidden>{l.icon}</span>
          <span><b>{personOf(l.who)?.name.split(' ')[0]}</b> {l.text}</span>
          <button type="button" className="link-btn small" onClick={() => openSheet('todo')}>Ver acta</button>
        </div>
      ))}
    </>
  );
}

/* ───────── La hoja ───────── */

export function ActaSheet({ meId }: { meId: string }) {
  const filter = useSheet();
  const narrow = useNarrow();
  const s = useCoverState();
  const [full, setFull] = useState(false);
  const [dy, setDy] = useState<number | null>(null);
  const [pub, setPub] = useState(false);
  const start = useRef(0);
  useEffect(() => {
    if (!filter || pub) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); openSheet(null); setFull(false); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [filter, pub]);
  if (!filter) return <ActaChoice />;
  const c = counts(s, meId);
  const close = () => { openSheet(null); setFull(false); setDy(null); };
  const list = s.tasks.filter((t) => (filter === 'mio' ? isMine(t, meId) : filter === 'nadie' ? !t.done && !t.orgId : true));
  const sorted = [...list].sort((a, b) => Number(a.done) - Number(b.done));

  // Arrastrar el asa: hacia arriba la abre entera, hacia abajo la baja a media o la cierra (como en iOS).
  const down = (e: RPointerEvent) => { start.current = e.clientY; setDy(0); (e.target as HTMLElement).setPointerCapture(e.pointerId); };
  const move = (e: RPointerEvent) => { if (dy !== null) setDy(e.clientY - start.current); };
  const up = () => {
    const d = dy ?? 0; setDy(null);
    if (d < -50) setFull(true);
    else if (d > 110) { if (full) setFull(false); else close(); }
    else if (Math.abs(d) < 6) setFull(!full);
  };
  return (
    <div className="acta-scrim" onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <section className={`acta-sheet ${full ? 'is-full' : ''} ${dy !== null ? 'is-dragging' : ''}`} role="dialog" aria-modal="true" aria-label="Acta del kickoff"
        style={dy !== null && narrow ? { transform: `translateY(${Math.max(dy, -60)}px)` } : undefined}>
        <div className="acta-grab" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}><i /></div>
        <header className="acta-sheet-head">
          <div className="grow">
            <div className="acta-eyebrow">Acta · Kickoff ISO 27001</div>
            <div className="small muted">La lleva {COVER.keeper} · cualquiera del grupo la puede tocar</div>
          </div>
          <button type="button" className="acta-share" onClick={() => setPub(true)} title="Página de solo lectura para el cliente">Compartir</button>
          <button type="button" className="acta-close" aria-label="Cerrar" onClick={close}>×</button>
        </header>

        <div className="acta-sheet-body">
          {/* Lo accionable arriba: a media altura se ven los pendientes; la meta y el resto, bajando. */}
          <div className="acta-filter" role="tablist">
            {([['mio', `Lo mío · ${c.mine}`], ['todo', `Todo · ${c.total}`], ['nadie', `Sin dueño · ${c.nobody}`]] as [Filter, string][]).map(([k, label]) => (
              <button key={k} type="button" role="tab" aria-selected={filter === k} className={filter === k ? 'on' : ''} onClick={() => openSheet(k)}>{label}</button>
            ))}
          </div>
          {sorted.length ? <ul className="acta-tasks">{sorted.map((t) => <TaskLine key={t.id} t={t} me={meId} />)}</ul>
            : <div className="acta-empty">{filter === 'mio' ? 'Nada pendiente tuyo. 🙌' : 'Todo tiene dueño.'}</div>}

          <h4>La meta</h4>
          <h2 className="serif">{COVER.goal}</h2>
          <p className="acta-scope">{COVER.scope}</p>
          <div className="acta-stats">
            <div><b>{daysTo(2027, 3, 1)}</b><span>días para la meta</span></div>
            <div><b>{daysTo(2027, 2, 15)}</b><span>a la visita del certificador</span></div>
            <div><b>1<small>/{PHASES.length}</small></b><span>Fase: {PHASES[0]!.title}</span></div>
          </div>

          <h4>Quién es quién</h4>
          <div className="acta-team">
            {ORGS.map((o) => (
              <div key={o.id} className="acta-team-org">
                <div className="acta-team-name"><i style={{ background: o.dot }} />{o.name}</div>
                {PEOPLE.filter((p) => p.orgId === o.id).map((p) => (
                  <div key={p.id} className="acta-team-row">
                    <Av p={p} size={26} />
                    <span className="grow ellipsis">{p.id === meId ? `${p.name} (tú)` : p.name}</span>
                    <ActaRoleChip personId={p.id} meId={meId} />
                  </div>
                ))}
              </div>
            ))}
          </div>

          <h4>Fechas</h4>
          <ol className="acta-dates">
            {DATES.map((x) => <li key={x.when}><b>{x.when}</b><span>{x.what}</span></li>)}
          </ol>
        </div>

        <footer className="acta-sheet-foot">
          <div className="grow acta-next"><b>{COVER.nextSession.when}</b><span>{COVER.nextSession.what}</span></div>
          <button type="button" className={`btn small ${s.going ? '' : 'primary'}`} onClick={() => act.going(s, meId)}>{s.going ? '✓ Voy' : 'Voy'}</button>
        </footer>
      </section>
      {pub && <PublicPreview onClose={() => setPub(false)} />}
      <ActaChoice />
    </div>
  );
}
