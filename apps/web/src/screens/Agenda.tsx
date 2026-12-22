import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { BootstrapDTO, CalendarEventDTO } from '@tiecoms/contracts';
import { client, useClient } from '../app-client.ts';
import { byDay, canJoin, momentOf, nextUp, rsvpOf, unanswered } from '../agenda.ts';
import { addDays, startOfDay, startOfWeek, storedView, viewRange, VIEW_KEY, type CalView } from '../calendar-grid.ts';
import { CAL_EVENT_MIN_HEIGHT, layoutTimedDay, timedHourRange } from '../calendar-event-layout.ts';
import { errorText, locale, t } from '../i18n.ts';
import { Icon } from '../icons.tsx';
import { contextHandler } from '../menu.tsx';
import { useMinuteClock } from '../minute-clock.ts';
import { conversationTitle } from '../ui.tsx';
import { EventRow, Faces, RsvpSwitch, allDay, dayName, eventMenu, fmtRange, fmtTime, groupColor, isUrl, joinLink, leftText, newEvent, openEvent } from './Calendar.tsx';
import { MyLinks } from './MyLinks.tsx';
import { QuickActions } from './Quick.tsx';

/** La agenda (CH125): qué sigue, qué espera tu respuesta y los días, en lista, día, semana o mes. */
const DAY = 86400_000, LIST_DAYS = 21;
const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();
const cap = (x: string) => x.charAt(0).toUpperCase() + x.slice(1);
const on = (e: CalendarEventDTO, day: Date) => Date.parse(e.startsAt) < addDays(day, 1).getTime() && Date.parse(e.endsAt) > day.getTime();
const at = (day: Date, minutes: number) => { const x = new Date(day); x.setHours(0, minutes, 0, 0); return x; };
/** Al tocar un día cualquiera se propone las 10; hoy, la próxima hora en punto. */
const suggested = (day: Date) => (sameDay(day, new Date()) ? at(day, (new Date().getHours() + 1) * 60) : at(day, 600));
const hourLabel = (h: number) => fmtTime(at(new Date(), h * 60)).replace(':00', '');

/** «21 – 27 de diciembre», «28 de diciembre – 3 de enero de 2027»: el año solo cuando no es el de hoy. */
function weekName(a: Date, b: Date) {
  const here = new Date().getFullYear(), year = (y: number) => (y === here ? {} : { year: 'numeric' as const });
  const parts = { day: 'numeric', month: 'long' } as const;
  if (a.getMonth() === b.getMonth()) return new Intl.DateTimeFormat(locale(), { ...parts, ...year(b.getFullYear()) }).formatRange(a, b).replace(/\s?[–-]\s?/, ' – ');
  return `${a.toLocaleDateString(locale(), { ...parts, ...(a.getFullYear() === b.getFullYear() ? {} : year(a.getFullYear())) })} – ${b.toLocaleDateString(locale(), { ...parts, ...year(b.getFullYear()) })}`;
}

// Grupos ocultos en la Agenda (preferencia de este navegador).
const HIDDEN_KEY = 'chaggu.agenda.hidden';
function readHidden(): string[] { try { return JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? '[]'); } catch { return []; } }

/** Según el espacio que le toca (pantalla o panel de la cuadrícula), no según el aparato. */
type Room = 'narrow' | 'mid' | 'wide';
const roomFor = (px: number): Room => (px < 660 ? 'narrow' : px < 1180 ? 'mid' : 'wide');
function useRoom(): [(el: HTMLElement | null) => void, Room] {
  const [room, setRoom] = useState<Room>(() => roomFor(window.innerWidth));
  const ro = useRef<ResizeObserver | null>(null);
  const ref = useCallback((el: HTMLElement | null) => {
    ro.current?.disconnect();
    if (!el) return;
    setRoom(roomFor(el.clientWidth));
    ro.current = new ResizeObserver(([x]) => setRoom(roomFor(x!.contentRect.width)));
    ro.current.observe(el);
  }, []);
  return [ref, room];
}

export function AgendaScreen() {
  const d = useClient((s) => s.data)!;
  const all = useClient((s) => s.events);
  useMinuteClock();
  const [ref, room] = useRoom();
  const [chosen, setChosen] = useState<CalView | null>(storedView);
  const [anchor, setAnchor] = useState(() => startOfDay(new Date()));
  const [reach, setReach] = useState(LIST_DAYS);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [hiddenList, setHiddenList] = useState<string[]>(readHidden);
  const [picking, setPicking] = useState(false);
  // Con poco ancho caben la lista y el mes; la semana por horas necesita más.
  const view: CalView = room === 'narrow' ? (chosen === 'month' ? 'month' : 'list') : chosen ?? 'week';
  const setView = (v: CalView) => { setChosen(v); try { localStorage.setItem(VIEW_KEY, v); } catch { /* sin almacenamiento */ } };
  const go = (day: Date) => { setAnchor(startOfDay(day)); setReach(LIST_DAYS); };
  // «Hoy» también devuelve las horas a la de ahora.
  const [home, setHome] = useState(0);
  const { from, to, days } = useMemo(() => (view === 'list' ? { from: anchor, to: addDays(anchor, reach), days: [] as Date[] } : viewRange(view, anchor)), [view, anchor, reach]);
  useEffect(() => {
    let live = true;
    client.loadEvents(from, to).then(() => { if (live) { setReady(true); setError(null); } }, (e) => { if (live) { setReady(true); setError(errorText(e)); } });
    return () => { live = false; };
  }, [from.getTime(), to.getTime()]);

  const now = Date.now(), today = startOfDay(new Date());
  // Lo que falta responder y los puntos de la tira salen de las próximas semanas, aunque se mire otra fecha.
  useEffect(() => { client.loadEvents(addDays(startOfWeek(today), -7), addDays(startOfWeek(today), 49)).catch(() => {}); }, [today.getTime()]);

  const hidden = new Set(hiddenList);
  const saveHidden = (next: string[]) => { setHiddenList(next); try { localStorage.setItem(HIDDEN_KEY, JSON.stringify(next)); } catch { /* sin almacenamiento */ } };
  const visible = useMemo(() => new Set(d.conversations.map((c) => c.id)), [d.conversations]);
  // CH102g Calendario de un grupo (?grupo=<id>): solo sus reuniones; el general muestra todo.
  const [only, setOnly] = useState<string | null>(() => { const g = new URLSearchParams(location.search).get('grupo'); return g && visible.has(g) ? g : null; });
  const onlyConv = only ? d.conversations.find((c) => c.id === only) : undefined;
  const showAll = () => { setOnly(null); history.replaceState(history.state, '', location.pathname); };
  const mine = useMemo(() => Object.values(all).filter((e) => visible.has(e.conversationId) && (!only || e.conversationId === only)), [all, visible, only]);
  const inRange = mine.filter((e) => Date.parse(e.startsAt) < to.getTime() && Date.parse(e.endsAt) > from.getTime());
  const events = only ? inRange : inRange.filter((e) => !hidden.has(e.conversationId));
  const next = nextUp(mine, d.me.id, now), waiting = unanswered(mine, d.me.id, now);
  const groups = [...new Set(inRange.map((e) => e.conversationId))];
  const create = (start?: Date, end?: Date) => newEvent({ conversationId: only ?? undefined, defaultStart: start, defaultEnd: end });
  const shift = (n: number) => go(view === 'month' ? new Date(anchor.getFullYear(), anchor.getMonth() + n, 1) : addDays(anchor, n * (view === 'day' ? 1 : 7)));
  const step = view === 'day' ? ['cal.prevDay', 'cal.nextDay'] as const : view === 'month' ? ['cal.prevMonth', 'cal.nextMonth'] as const : ['cal.prev', 'cal.next'] as const;
  const otherYear = anchor.getFullYear() === today.getFullYear() ? {} : { year: 'numeric' as const };
  const heading = view === 'day' ? cap(anchor.toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long', ...otherYear }))
    : view === 'week' ? weekName(from, addDays(to, -1))
    : cap(anchor.toLocaleDateString(locale(), room !== 'narrow' ? { month: 'long', year: 'numeric' } : anchor.getFullYear() === today.getFullYear() ? { month: 'long' } : { month: 'short', year: 'numeric' }));
  const away = view === 'month' ? anchor.getMonth() !== today.getMonth() || anchor.getFullYear() !== today.getFullYear() : view === 'week' ? !(from <= today && today < to) : !sameDay(anchor, today);
  const dots = useMemo(() => dotsOf(only ? mine : mine.filter((e) => !hidden.has(e.conversationId))), [mine, hiddenList, only]);
  const views: CalView[] = room === 'narrow' ? ['list', 'month'] : ['list', 'day', 'week', 'month'];
  const showCards = view !== 'month' || room === 'wide', hours = view === 'week' || view === 'day';

  return (
    <div className="page agenda-page"><div className={`page-narrow agenda is-${room} ${hours ? 'is-hours' : ''}`} ref={ref}>
      <div className="row page-head agenda-head"><h1 className="grow">{t('nav.agenda')}</h1><MyLinks /><QuickActions /></div>
      <div className="agenda-bar">
        <div className="agenda-when">
          <button type="button" className="agenda-title" aria-haspopup="dialog" aria-expanded={picking} title={t('cal.pickDay')} onClick={() => setPicking(!picking)}><span className="ellipsis">{heading}</span><Icon name="down" size={16} /></button>
          {picking && <Popover onClose={() => setPicking(false)}><MonthGrid anchor={anchor} dots={dots} onPick={(x) => { go(x); setPicking(false); }} /></Popover>}
        </div>
        {away && <button type="button" className="btn small agenda-today" onClick={() => { go(new Date()); setHome(home + 1); }}>{t('cal.today')}</button>}
        {(room !== 'narrow' || view === 'month') && <span className="agenda-step"><button type="button" className="icon-btn" aria-label={t(step[0])} title={t(step[0])} onClick={() => shift(-1)}><Icon name="back" size={18} /></button><button type="button" className="icon-btn is-next" aria-label={t(step[1])} title={t(step[1])} onClick={() => shift(1)}><Icon name="back" size={18} /></button></span>}
        <div className="seg agenda-views" role="radiogroup" aria-label={t('cal.view')}>
          {views.map((v) => <button key={v} type="button" role="radio" aria-checked={view === v} className={view === v ? 'on' : ''} onClick={() => setView(v)}>{t(`cal.v.${v}`)}</button>)}
        </div>
        <button type="button" className="btn small primary agenda-new" aria-label={t('cal.newTitle')} onClick={() => create(view === 'week' || sameDay(anchor, today) ? undefined : suggested(anchor))}><Icon name="plus" size={16} /><span>{t('cal.newTitle')}</span></button>
      </div>
      {error && <div className="error" role="alert">{error}</div>}
      {onlyConv ? (
        <div className="agenda-only"><span className="event-dot" style={{ background: groupColor(onlyConv.id).fg }} /><span className="grow ellipsis">{t('cal.onlyGroup', { name: conversationTitle(d, onlyConv) })}</span><button type="button" className="link-btn" onClick={showAll}>{t('cal.seeAllCal')}</button></div>
      ) : null}
      {room === 'narrow' && view === 'list' && <WeekStrip anchor={anchor} dots={dots} onPick={go} />}
      {!onlyConv && room !== 'wide' && groups.length > 1 && <GroupFilter d={d} ids={groups} hidden={hidden} onSave={saveHidden} />}

      <div className="agenda-cols">
        {showCards && (next || waiting.length > 0 || room === 'wide') && (
          <div className="agenda-side">
            {room === 'wide' && <MonthGrid anchor={anchor} dots={dots} onPick={go} />}
            {next && <NextCard ev={next} now={now} />}
            {waiting.length > 0 && <Waiting events={waiting} />}
            {room === 'wide' && !onlyConv && groups.length > 1 && <GroupFilter d={d} ids={groups} hidden={hidden} onSave={saveHidden} />}
          </div>
        )}
        <div className="agenda-main">
          {view === 'list' ? <DayList events={events} from={anchor} days={reach} now={now} ready={ready} showConv={!only} onNew={create} onMore={() => setReach(reach + LIST_DAYS)} />
            : view === 'month' ? (room === 'narrow'
              ? <><div className="agenda-month-box"><MonthGrid anchor={anchor} dots={dots} onPick={go} big /></div><DayBlock day={anchor} list={events.filter((e) => on(e, anchor)).sort(inOrder)} now={now} showConv={!only} onNew={create} /></>
              : <MonthBoard anchor={anchor} days={days} events={events} onDay={(x) => { go(x); setView('day'); }} onNew={create} />)
            : <TimeGrid days={days} events={events} now={now} home={home} onDay={(x) => { go(x); setView('day'); }} onNew={create} />}
          {hours && ready && !events.length && <p className="agenda-none">{t(view === 'day' ? 'cal.dayEmpty' : 'cal.empty')} {t('cal.clickToAdd')}</p>}
        </div>
      </div>
    </div></div>
  );
}

const inOrder = (a: CalendarEventDTO, b: CalendarEventDTO) => Number(allDay(b)) - Number(allDay(a)) || a.startsAt.localeCompare(b.startsAt);

/** Días con algo y de qué grupos (hasta tres colores). */
function dotsOf(events: CalendarEventDTO[]) {
  const out = new Map<string, string[]>();
  for (const e of events) {
    if (e.cancelledAt) continue;
    const color = groupColor(e.conversationId).fg, end = Date.parse(e.endsAt);
    for (let x = startOfDay(new Date(e.startsAt)), n = 0; x.getTime() < end && n < 62; x = addDays(x, 1), n++) {
      const key = x.toDateString(), list = out.get(key);
      if (!list) out.set(key, [color]); else if (list.length < 3 && !list.includes(color)) list.push(color);
    }
  }
  return out;
}
const Dots = ({ colors }: { colors?: string[] }) => <span className="day-dots" aria-hidden>{colors?.map((c) => <i key={c} style={{ background: c }} />)}</span>;

function Popover({ onClose, children }: { onClose: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus();
    const out = (e: PointerEvent) => { if (!ref.current?.parentElement?.contains(e.target as Node)) onClose(); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); } };
    window.addEventListener('pointerdown', out); window.addEventListener('keydown', esc, true);
    return () => { window.removeEventListener('pointerdown', out); window.removeEventListener('keydown', esc, true); };
  }, []);
  return <div ref={ref} className="agenda-pop" role="dialog" aria-label={t('cal.pickDay')} tabIndex={-1}>{children}</div>;
}

/** Un mes para saltar a un día: con puntos donde hay algo. */
function MonthGrid({ anchor, dots, onPick, big }: { anchor: Date; dots: Map<string, string[]>; onPick: (d: Date) => void; big?: boolean }) {
  const first = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
  const [month, setMonth] = useState(first);
  useEffect(() => setMonth(first), [first.getTime()]);
  const { from, to, days } = useMemo(() => viewRange('month', month), [month]);
  useEffect(() => { client.loadEvents(from, to).catch(() => {}); }, [from.getTime()]);
  const move = (n: number) => setMonth(new Date(month.getFullYear(), month.getMonth() + n, 1));
  const today = new Date();
  // La sexta semana sobra casi siempre: solo sale si tiene días del mes.
  const shown = days[35]!.getMonth() === month.getMonth() ? days : days.slice(0, 35);
  return (
    <div className={`mini-month ${big ? 'is-big' : ''}`}>
      {!big && <div className="mini-month-head"><b>{cap(month.toLocaleDateString(locale(), { month: 'long', year: 'numeric' }))}</b><button type="button" className="icon-btn" aria-label={t('cal.prevMonth')} onClick={() => move(-1)}><Icon name="back" size={16} /></button><button type="button" className="icon-btn is-next" aria-label={t('cal.nextMonth')} onClick={() => move(1)}><Icon name="back" size={16} /></button></div>}
      <div className="mini-month-days">
        {days.slice(0, 7).map((x) => <span key={x.getDay()} aria-hidden>{x.toLocaleDateString(locale(), { weekday: 'narrow' })}</span>)}
        {shown.map((x) => (
          <button key={x.getTime()} type="button" className={`${x.getMonth() === month.getMonth() ? '' : 'is-out'} ${sameDay(x, today) ? 'is-today' : ''} ${sameDay(x, anchor) ? 'is-on' : ''}`} aria-pressed={sameDay(x, anchor)}
            aria-label={x.toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long' })} onClick={() => onPick(x)}><b>{x.getDate()}</b><Dots colors={dots.get(x.toDateString())} /></button>
        ))}
      </div>
    </div>
  );
}

/** La semana a la mano en el celular: se desliza a los lados y cada día dice si tiene algo. */
function WeekStrip({ anchor, dots, onPick }: { anchor: Date; dots: Map<string, string[]>; onPick: (d: Date) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const today = new Date(), here = startOfWeek(anchor);
  const [base, setBase] = useState(() => addDays(startOfWeek(today), -7));
  const page = Math.round((here.getTime() - base.getTime()) / (7 * DAY));
  const out = page < 0 || page > 8;
  useLayoutEffect(() => { if (out) setBase(addDays(here, -7)); }, [out]);
  const moved = useRef(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || out) return;
    el.scrollTo({ left: page * el.clientWidth, behavior: moved.current ? 'smooth' : 'instant' });
    moved.current = true;
  }, [page, out]);
  return (
    <div className="week-strip" ref={ref}>
      {Array.from({ length: 9 }, (_, w) => <div key={w}>{Array.from({ length: 7 }, (_, i) => {
        const x = addDays(base, w * 7 + i);
        return (
          <button key={i} type="button" className={`${sameDay(x, today) ? 'is-today' : ''} ${sameDay(x, anchor) ? 'is-on' : ''}`} aria-pressed={sameDay(x, anchor)} aria-label={x.toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long' })} onClick={() => onPick(x)}>
            <span>{x.getDate() === 1 ? x.toLocaleDateString(locale(), { month: 'short' }).replace('.', '') : x.toLocaleDateString(locale(), { weekday: 'short' }).replace('.', '')}</span><b>{x.getDate()}</b><Dots colors={dots.get(x.toDateString())} />
          </button>
        );
      })}</div>)}
    </div>
  );
}

function NextCard({ ev, now }: { ev: CalendarEventDTO; now: number }) {
  const d = useClient((s) => s.data)!;
  const conv = d.conversations.find((c) => c.id === ev.conversationId), c = groupColor(ev.conversationId);
  const live = momentOf(ev, now) === 'live', start = Date.parse(ev.startsAt);
  return (
    <section className={`next-card ${live ? 'is-live' : ''}`} style={{ '--ev-bg': c.bg, '--ev-fg': c.fg } as React.CSSProperties} aria-label={t('cal.nextUp')} onContextMenu={contextHandler(() => eventMenu(ev))}>
      <span className="next-card-when">{live && <i />}{leftText(ev, now)}</span>
      <button type="button" className="event-open" onClick={() => openEvent(ev.id)}>{ev.title}</button>
      <span className="event-meta"><span className="ellipsis">{sameDay(new Date(start), new Date(now)) ? '' : `${dayName(new Date(start))} · `}{fmtRange(ev)}{conv ? ` · ${conversationTitle(d, conv)}` : ''}</span></span>
      <span className="next-card-foot"><Faces ev={ev} max={5} size={24} /><span className="grow" />{isUrl(ev.location) && (canJoin(ev, now) || momentOf(ev, now) === 'soon') && joinLink(ev)}</span>
      {live && <span className="next-card-bar" aria-hidden><i style={{ width: `${Math.min(100, ((now - start) / (Date.parse(ev.endsAt) - start)) * 100)}%` }} /></span>}
    </section>
  );
}

/** Invitaciones sin contestar: se responden aquí mismo, sin abrir cada una. */
function Waiting({ events }: { events: CalendarEventDTO[] }) {
  const d = useClient((s) => s.data)!;
  const [every, setEvery] = useState(false);
  const shown = every ? events : events.slice(0, 2);
  return (
    <section className="agenda-wait" aria-label={t('cal.toAnswer')}>
      <h2>{t('cal.toAnswer')}<span>{events.length}</span>{events.length > 2 && <button type="button" className="link-btn" aria-expanded={every} onClick={() => setEvery(!every)}>{every ? t('info.less') : t('cal.seeAllCal')}</button>}</h2>
      {shown.map((ev) => { const conv = d.conversations.find((c) => c.id === ev.conversationId); return (
        <div key={ev.id} className="agenda-wait-one">
          <span className="event-dot" style={{ background: groupColor(ev.conversationId).fg }} />
          <span className="event-main"><button type="button" className="event-open" onClick={() => openEvent(ev.id)}>{ev.title}</button><span className="event-meta"><span className="ellipsis">{dayName(new Date(ev.startsAt))}, {allDay(ev) ? t('cal.allDay').toLowerCase() : fmtTime(ev.startsAt)}{conv ? ` · ${conversationTitle(d, conv)}` : ''}</span></span></span>
          <RsvpSwitch ev={ev} />
        </div>
      ); })}
    </section>
  );
}

/** Los grupos con reuniones en lo que se ve, con su color; tocar uno lo oculta o lo muestra. */
function GroupFilter({ d, ids, hidden, onSave }: { d: BootstrapDTO; ids: string[]; hidden: Set<string>; onSave: (hidden: string[]) => void }) {
  return (
    <div className="agenda-groups" role="group" aria-label={t('cal.groups')}>
      {ids.some((id) => hidden.has(id)) && <button type="button" className="agenda-group is-all" onClick={() => onSave([])}>{t('cal.showAll')}</button>}
      {ids.map((id) => {
        const conv = d.conversations.find((c) => c.id === id);
        if (!conv) return null;
        const off = hidden.has(id);
        return (
          <button key={id} type="button" className={`agenda-group ${off ? 'is-off' : ''}`} style={{ '--ev-fg': groupColor(id).fg } as React.CSSProperties} aria-pressed={!off} title={off ? t('cal.showGroup') : t('cal.hideGroup')} onClick={() => onSave(off ? [...hidden].filter((x) => x !== id) : [...hidden, id])}>
            <i>{!off && <Icon name="check" size={11} />}</i><span className="ellipsis">{conversationTitle(d, conv)}</span>
          </button>
        );
      })}
    </div>
  );
}

// ---------- Lista ----------
function DayList({ events, from, days, now, ready, showConv, onNew, onMore }: { events: CalendarEventDTO[]; from: Date; days: number; now: number; ready: boolean; showConv: boolean; onNew: (at?: Date) => void; onMore: () => void }) {
  const list = byDay(events, from, days, now);
  if (!ready && !events.length) return <div className="later later-card" role="status" aria-label={t('common.loading')}><i /><i /><i /></div>;
  return (
    <>
      {list.map((x) => <DayBlock key={x.day.getTime()} day={x.day} list={[...x.list].sort(inOrder)} now={now} showConv={showConv} onNew={onNew} />)}
      <button type="button" className="info-more agenda-more" onClick={onMore}>{t('cal.seeMore', { date: addDays(from, days).toLocaleDateString(locale(), { day: 'numeric', month: 'long' }) })}</button>
    </>
  );
}
function DayBlock({ day, list, now, showConv, onNew }: { day: Date; list: CalendarEventDTO[]; now: number; showConv: boolean; onNew: (at?: Date) => void }) {
  const name = dayName(day), full = day.toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long' });
  const today = sameDay(day, new Date(now)), near = Math.abs(startOfDay(day).getTime() - startOfDay(new Date(now)).getTime()) < 1.5 * DAY;
  // Hoy, una línea separa lo que ya empezó de lo que falta.
  const ahead = today ? list.findIndex((e) => !allDay(e) && Date.parse(e.startsAt) > now) : -1;
  return (
    <section className={`agenda-day ${today ? 'is-today' : ''}`}>
      <div className="agenda-day-head"><h2>{near ? <>{name}<span>{full}</span></> : cap(full)}</h2><button type="button" className="icon-btn" aria-label={t('cal.newOn', { day: full })} title={t('cal.newTitle')} onClick={() => onNew(suggested(day))}><Icon name="plus" size={17} /></button></div>
      <div className="agenda-box">
        {list.length ? list.map((e, i) => <div key={e.id} className="agenda-item">{i === ahead && i > 0 && <span className="agenda-now" aria-hidden><b>{fmtTime(new Date(now))}</b></span>}<EventRow ev={e} day={false} showConv={showConv} people /></div>) : <div className="info-none">{t('cal.freeDay')}</div>}
      </div>
    </section>
  );
}

// ---------- Día y semana, por horas ----------
const PX = 48;
const answered = (ev: CalendarEventDTO, me: string) => `rsvp-is-${rsvpOf(ev, me) ?? 'none'}`;
function TimeGrid({ days, events, now, home, onDay, onNew }: { days: Date[]; events: CalendarEventDTO[]; now: number; home: number; onDay: (d: Date) => void; onNew: (start?: Date, end?: Date) => void }) {
  const d = useClient((s) => s.data)!;
  const timed = events.filter((e) => !allDay(e)), whole = events.filter(allDay), one = days.length === 1;
  const nowDate = new Date(now), nowIn = days.some((x) => sameDay(x, nowDate)), range = timedHourRange(days, timed);
  // La hora de ahora siempre cabe, aunque sea tarde y no haya nada agendado.
  const H0 = Math.min(range.startHour, nowIn ? nowDate.getHours() : 24), H1 = Math.max(range.endHour, nowIn ? nowDate.getHours() + 1 : 0);
  const layouts = days.map((day) => layoutTimedDay(timed, day, H0, PX));
  const widths = layouts.map((list) => { const n = list.reduce((max, p) => Math.max(max, p.columns), 1); return n > 1 ? n * 124 : 96; });
  const columns = `52px ${widths.map((w) => `minmax(${w}px, 1fr)`).join(' ')}`;
  const nowAt = (nowDate.getHours() * 60 + nowDate.getMinutes() - H0 * 60) * PX / 60;
  const box = useRef<HTMLDivElement>(null), first = useRef(H0), untouched = useRef(true), aim = useRef(0);
  const firstTop = Math.min(...layouts.map((l) => l[0]?.top ?? Infinity));
  aim.current = nowIn ? nowAt - 200 : Number.isFinite(firstTop) ? firstTop - 60 : (8 - H0) * PX;
  // Abre en la hora de ahora (o en lo primero de esos días). Al cambiar de semana se queda en las horas que mirabas.
  useLayoutEffect(() => {
    const el = box.current!, place = () => { if (untouched.current) el.scrollTop = aim.current; };
    untouched.current = true;
    place();
    const ro = new ResizeObserver(place);
    ro.observe(el);
    return () => ro.disconnect();
  }, [home]);
  useLayoutEffect(() => { box.current!.scrollTop += (first.current - H0) * PX; first.current = H0; }, [H0]);
  const touched = () => { untouched.current = false; };
  return (
    <div className="cal-time-scroll" ref={box} onWheel={touched} onPointerDown={touched} onKeyDown={touched}><div className={`week cal-time-grid ${one ? 'is-day' : ''}`} style={{ minWidth: 52 + widths.reduce((a, b) => a + b, 0) }}>
      {(!one || whole.length > 0) && <div className="week-top">
        {!one && <div className="week-head" style={{ gridTemplateColumns: columns }}><span />{days.map((x) => (
          <button key={x.getTime()} type="button" className={sameDay(x, nowDate) ? 'is-today' : ''} aria-label={x.toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long' })} onClick={() => onDay(x)}><span>{x.toLocaleDateString(locale(), { weekday: 'short' }).replace('.', '')}</span><b>{x.getDate()}</b></button>
        ))}</div>}
        {whole.length > 0 && (
          <div className="week-allday" style={{ gridTemplateColumns: columns }}><span>{t('cal.allDayShort')}</span>{days.map((x) => (
            <div key={x.getTime()}>{whole.filter((e) => on(e, x)).map((e) => { const c = groupColor(e.conversationId); return <button key={e.id} type="button" className={`month-ev is-solid ${e.cancelledAt ? 'is-cancelled' : ''}`} style={{ background: c.bg, color: c.fg }} onClick={() => openEvent(e.id)} onContextMenu={contextHandler(() => eventMenu(e))}><span>{e.title}</span></button>; })}</div>
          ))}</div>
        )}
      </div>}
      <div className="week-body" style={{ height: (H1 - H0) * PX + 14, gridTemplateColumns: columns }}>
        <div className="week-hours">
          {Array.from({ length: H1 - H0 }, (_, i) => i > 0 && (!nowIn || Math.abs(nowAt - i * PX) > 13) && <span key={i} style={{ top: i * PX }}>{hourLabel(H0 + i)}</span>)}
          {nowIn && <span className="is-now" style={{ top: nowAt }}>{fmtTime(nowDate).replace(/ [ap]m$/i, '')}</span>}
        </div>
        {days.map((x, i) => (
          <DayColumn key={x.getTime()} day={x} from={H0} to={H1} onNew={onNew} today={sameDay(x, nowDate)} now={nowIn && sameDay(x, nowDate) ? nowAt : null}>
            {layouts[i]!.map((p) => {
              const e = p.event, c = groupColor(e.conversationId), m = momentOf(e, now);
              const conv = d.conversations.find((k) => k.id === e.conversationId), where = conv ? conversationTitle(d, conv) : '';
              const full = `${e.title} · ${cap(new Date(e.startsAt).toLocaleDateString(locale(), { weekday: 'long', day: 'numeric' }))}, ${fmtRange(e)} · ${where}`;
              // En la semana, la hora ya la dice el lugar: con poco alto manda el título.
              const share = 100 / p.columns, compact = p.height < 40, clock = one || p.height >= 60;
              return (
                <button key={e.id} type="button" className={`week-ev is-${m} ${answered(e, d.me.id)} ${compact ? 'is-compact' : ''}`} title={full} aria-label={full} onClick={() => openEvent(e.id)} onContextMenu={contextHandler(() => eventMenu(e))}
                  style={{ top: p.top, height: Math.max(CAL_EVENT_MIN_HEIGHT - 4, p.height), left: `${p.column * share}%`, width: `calc(${share}% - ${p.column === p.columns - 1 ? 6 : 3}px)`, '--ev-bg': c.bg, '--ev-fg': c.fg } as React.CSSProperties}>
                  <b>{p.continuesBefore ? '↥ ' : ''}{e.title}{p.continuesAfter ? ' ↧' : ''}</b>
                  {clock && <span>{fmtRange(e)}{one && where ? ` · ${where}` : ''}</span>}
                </button>
              );
            })}
          </DayColumn>
        ))}
      </div>
    </div></div>
  );
}
/** La columna de un día. Un clic en un espacio libre agenda a esa hora; arrastrar elige hasta cuándo. */
function DayColumn({ day, from, to, today, now, onNew, children }: { day: Date; from: number; to: number; today: boolean; now: number | null; onNew: (start?: Date, end?: Date) => void; children: React.ReactNode }) {
  const ghost = useRef<HTMLSpanElement>(null), drag = useRef<number | null>(null), last = useRef<[number, number]>([0, 0]);
  const minuteAt = (e: React.PointerEvent<HTMLElement>, snap: number) => { const y = e.clientY - e.currentTarget.getBoundingClientRect().top; return Math.min((to - from) * 60 - snap, Math.max(0, Math.floor((y / PX) * 60 / snap) * snap)); };
  const free = (e: React.PointerEvent<HTMLElement>) => !(e.target as Element).closest('.week-ev');
  const draw = (a: number, b: number) => {
    const el = ghost.current;
    last.current = [a, b];
    if (!el) return;
    el.style.top = `${(a / 60) * PX}px`; el.style.height = `${((b - a) / 60) * PX - 2}px`; el.style.opacity = '1';
    el.textContent = b - a > 30 || drag.current !== null ? fmtRange({ startsAt: at(day, from * 60 + a).toISOString(), endsAt: at(day, from * 60 + b).toISOString() }) : `+ ${fmtTime(at(day, from * 60 + a))}`;
  };
  const hide = () => { drag.current = null; if (ghost.current) ghost.current.style.opacity = '0'; };
  return (
    <div className={`week-day ${today ? 'is-today' : ''}`}
      onPointerMove={(e) => {
        if (e.pointerType === 'touch') return;
        if (drag.current !== null) { const m = minuteAt(e, 15), a = drag.current; draw(Math.min(a, m), Math.max(a + 30, m + 15)); return; }
        if (free(e)) { const m = minuteAt(e, 30); draw(m, m + 30); } else hide();
      }}
      onPointerDown={(e) => { if (e.pointerType === 'touch' || e.button !== 0 || !free(e)) return; drag.current = minuteAt(e, 30); e.currentTarget.setPointerCapture(e.pointerId); draw(drag.current, drag.current + 30); }}
      onPointerUp={(e) => { if (drag.current === null) return; const [a, b] = last.current; hide(); e.currentTarget.releasePointerCapture(e.pointerId); onNew(at(day, from * 60 + a), at(day, from * 60 + b)); }}
      onPointerCancel={hide} onPointerLeave={() => { if (drag.current === null) hide(); }}
      onClick={(e) => { if ((e.nativeEvent as PointerEvent).pointerType !== 'touch' || (e.target as Element).closest('.week-ev')) return; const y = e.clientY - e.currentTarget.getBoundingClientRect().top, m = from * 60 + Math.floor((y / PX) * 2) * 30; onNew(at(day, m), at(day, m + 30)); }}>
      {Array.from({ length: to - from }, (_, i) => i > 0 && <i key={i} style={{ top: i * PX }} />)}
      <span className="week-ghost" ref={ghost} aria-hidden />
      {children}
      {now !== null && <span className="week-now" style={{ top: now }} aria-hidden />}
    </div>
  );
}

// ---------- Mes ----------
function MonthBoard({ anchor, days, events, onDay, onNew }: { anchor: Date; days: Date[]; events: CalendarEventDTO[]; onDay: (d: Date) => void; onNew: (at?: Date) => void }) {
  const me = useClient((s) => s.data)!.me.id;
  const today = new Date(), now = Date.now(), shown = days[35]!.getMonth() === anchor.getMonth() ? days : days.slice(0, 35);
  return (
    <div className="month">
      <div className="month-head">{days.slice(0, 7).map((x) => <span key={x.getTime()}>{x.toLocaleDateString(locale(), { weekday: 'short' }).replace('.', '')}</span>)}</div>
      <div className="month-body">
        {shown.map((x) => {
          const list = events.filter((e) => on(e, x)).sort(inOrder), full = x.toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long' });
          const room = list.length > 3 ? 2 : 3;
          return (
            <div key={x.getTime()} className={`month-day ${x.getMonth() !== anchor.getMonth() ? 'is-out' : ''} ${sameDay(x, today) ? 'is-today' : ''}`} onDoubleClick={(e) => { if (!(e.target as Element).closest('button')) onNew(suggested(x)); }}>
              <span className="month-top"><button type="button" className="month-num" aria-label={full} onClick={() => onDay(x)}>{x.getDate()}</button><button type="button" className="month-add" aria-label={t('cal.newOn', { day: full })} title={t('cal.newTitle')} onClick={() => onNew(suggested(x))}><Icon name="plus" size={14} /></button></span>
              {list.slice(0, room).map((e) => { const c = groupColor(e.conversationId), solid = allDay(e); return (
                <button key={e.id} type="button" className={`month-ev is-${momentOf(e, now)} ${solid ? 'is-solid' : ''} ${answered(e, me)}`} style={solid ? { background: c.bg, color: c.fg } : undefined} title={`${e.title} · ${solid ? t('cal.allDay') : fmtRange(e)}`} onClick={() => openEvent(e.id)} onContextMenu={contextHandler(() => eventMenu(e))}>
                  {!solid && <><i style={{ background: c.fg }} /><time>{fmtTime(e.startsAt).replace(':00', '')}</time></>}<span>{e.title}</span></button>
              ); })}
              {list.length > room && <button type="button" className="month-more" onClick={() => onDay(x)}>{t('cal.more', { n: list.length - room })}</button>}
            </div>
          );
        })}
      </div>
    </div>
  );
}
