import { useEffect, useMemo, useState, type FormEvent } from 'react';
import type { CalendarEventDTO, EventCommentDTO, Rsvp } from '@tiecoms/contracts';
import { groupColorIndex, isAllDayEvent } from '@tiecoms/client-core';
import { attendance, byStart, canJoin, clashes, countdown, momentOf, nextUp, rsvpOf } from '../agenda.ts';
import { client, useClient } from '../app-client.ts';
import { onYes } from '../asking.tsx';
import { openCard, openDialog } from '../actions.tsx';
import { addDays, startOfDay } from '../calendar-grid.ts';
import { prefill } from '../drafts.ts';
import { errorText, locale, t } from '../i18n.ts';
import { Icon } from '../icons.tsx';
import { openPersonProfile } from '../later.tsx';
import { memberTag } from '../member-tags.ts';
import { contextHandler, copyLink, openMenuAt, toast, type MenuItem } from '../menu.tsx';
import { useMinuteClock } from '../minute-clock.ts';
import { convLink } from '../app-links.ts';
import { navigate } from '../router.ts';
import { Avatar, Modal, conversationSubtitle, conversationTitle, personById, timeLabel } from '../ui.tsx';
import '../info.css';
import '../agenda.css';
import { NamedHere, asMyself } from './AnonMode.tsx';

// ---------- Zonas horarias sin librerías ----------
const BROWSER_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Bogota';
const COMMON_TZ = ['America/Bogota', 'America/Mexico_City', 'America/Lima', 'America/Santiago', 'America/Argentina/Buenos_Aires', 'America/Sao_Paulo', 'America/New_York', 'America/Los_Angeles', 'Europe/Madrid', 'UTC'];
const tzList = [...new Set([BROWSER_TZ, ...COMMON_TZ])];

function tzOffsetMs(tz: string, at: Date) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(at).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year!, +p.month! - 1, +p.day!, +p.hour!, +p.minute!, +p.second!) - at.getTime();
}
/** «2026-09-30» + «10:00» en la zona tz → instante UTC. */
function zonedToUtc(date: string, time: string, tz: string) {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const [h, mi] = time.split(':').map(Number) as [number, number];
  const guess = Date.UTC(y, m - 1, d, h, mi);
  let utc = guess - tzOffsetMs(tz, new Date(guess));
  utc = guess - tzOffsetMs(tz, new Date(utc));
  return new Date(utc);
}
function partsIn(tz: string, at: Date) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(at).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}
/** «8:45 pm» y no «08:45 p. m.»: en una lista, ese ancho es del título. */
const tidy = (x: string) => x.replace(/\s?([ap])\.\s?m\./gi, ' $1m');
const clockOf = (tz?: string) => new Intl.DateTimeFormat(locale(), { hour: 'numeric', minute: '2-digit', ...(tz ? { timeZone: tz } : {}) });
export const fmtTime = (iso: string | Date, tz?: string) => tidy(clockOf(tz).format(new Date(iso)));
/** «8:45 – 9:15 pm»: el am/pm se dice una sola vez cuando es el mismo. */
export function fmtRange(ev: Pick<CalendarEventDTO, 'startsAt' | 'endsAt'>, tz?: string) {
  const a = new Date(ev.startsAt), b = new Date(ev.endsAt);
  const half = (d: Date) => clockOf(tz).formatToParts(d).find((p) => p.type === 'dayPeriod')?.value;
  const from = fmtTime(a, tz), to = fmtTime(b, tz);
  return `${half(a) && half(a) === half(b) ? from.replace(/\s?[ap]m$/i, '') : from} – ${to}`;
}
const cap = (x: string) => x.charAt(0).toUpperCase() + x.slice(1);
/** «Hoy», «Mañana», «Jueves 24» o, en otro mes, «Lunes 4 de enero». */
export function dayName(d: Date, now = new Date()) {
  const n = Math.round((startOfDay(d).getTime() - startOfDay(now).getTime()) / 86400_000);
  if (n === 0) return t('day.today');
  if (n === 1) return t('issue.dTomorrow');
  if (n === -1) return t('day.yesterday');
  return cap(d.toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', ...(d.getMonth() === now.getMonth() ? {} : { month: 'long' }) }));
}
export const fmtWhen = (ev: CalendarEventDTO) => `${cap(new Date(ev.startsAt).toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long' }))} · ${allDay(ev) ? t('cal.allDay') : fmtRange(ev)}`;
/** Lo que falta, dicho como lo diría alguien: «En 35 min», «En curso · termina en 12 min». */
export function leftText(ev: CalendarEventDTO, now: number) {
  const left = countdown(ev, now);
  if (!left || (allDay(ev) && left.unit === 'now')) return null;
  if (left.unit === 'now') return left.n < 60 ? `${t('cal.now')} · ${t('cal.endsIn', { n: left.n })}` : t('cal.now');
  if (left.unit === 'day') return left.n === 1 ? t('issue.dTomorrow') : t('cal.inDays', { n: left.n });
  return t(left.unit === 'min' ? 'cal.inMin' : 'cal.inHour', { n: left.n });
}
const lasts = (ev: CalendarEventDTO) => { const n = Math.round((Date.parse(ev.endsAt) - Date.parse(ev.startsAt)) / 60_000); return n < 60 ? t('cal.min', { n }) : n % 60 ? `${t('cal.hours', { n: Math.floor(n / 60) })} ${n % 60}` : t('cal.hours', { n: n / 60 }); };

// ---------- Otras apps de calendario ----------
const gstamp = (iso: string) => new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
function details(ev: CalendarEventDTO) { return [ev.description, convLink(ev.conversationId)].filter(Boolean).join('\n\n'); }
export const googleLink = (ev: CalendarEventDTO) => `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${encodeURIComponent(ev.title)}&dates=${gstamp(ev.startsAt)}/${gstamp(ev.endsAt)}&details=${encodeURIComponent(details(ev))}&location=${encodeURIComponent(ev.location ?? '')}&ctz=${encodeURIComponent(ev.timezone)}`;
export const outlookLink = (ev: CalendarEventDTO) => `https://outlook.office.com/calendar/0/deeplink/compose?path=/calendar/action/compose&rru=addevent&subject=${encodeURIComponent(ev.title)}&startdt=${encodeURIComponent(ev.startsAt)}&enddt=${encodeURIComponent(ev.endsAt)}&body=${encodeURIComponent(details(ev))}&location=${encodeURIComponent(ev.location ?? '')}`;
export function downloadIcs(ev: CalendarEventDTO) {
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/[,;]/g, (c) => `\\${c}`);
  const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//chaggu//ES', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'BEGIN:VEVENT',
    `UID:${ev.id}@chaggu.com`, `DTSTAMP:${gstamp(new Date().toISOString())}`, `DTSTART:${gstamp(ev.startsAt)}`, `DTEND:${gstamp(ev.endsAt)}`,
    `SUMMARY:${esc(ev.title)}`, `DESCRIPTION:${esc(details(ev))}`, ...(ev.location ? [`LOCATION:${esc(ev.location)}`] : []),
    `URL:${convLink(ev.conversationId)}`, ev.cancelledAt ? 'STATUS:CANCELLED' : 'STATUS:CONFIRMED', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([ics], { type: 'text/calendar' }));
  a.download = `${ev.title.replace(/[^\p{L}\p{N}]+/gu, '-').slice(0, 40)}.ics`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
export const isUrl = (s: string | null) => !!s && /^https?:\/\//i.test(s.trim());

/**
 * Un color por grupo (el mismo en web, iOS y Android: docs/AGENDA-COLORES.md). Como variables de la hoja
 * (--gc-N-bg/fg): en tema claro son los de GROUP_COLORS y en oscuro un tono profundo con texto claro (AA).
 */
export const groupColor = (id: string) => { const i = groupColorIndex(id); return { bg: `var(--gc-${i}-bg)`, fg: `var(--gc-${i}-fg)` }; };
export const allDay = (e: CalendarEventDTO) => isAllDayEvent(e.startsAt, e.endsAt);

// ---------- Piezas ----------
const RSVPS = ['yes', 'maybe', 'no'] as const;
type Answer = (typeof RSVPS)[number];
const RSVP_ICON: Record<Rsvp, string> = { yes: '✓', no: '✕', maybe: '?', pending: '·' };
/** Lo que contesto se ve con mi nombre. `sent` lo marca en la pantalla mientras llega al servidor. */
const reply = (ev: CalendarEventDTO, r: Answer, sent?: (r: Answer | null) => void) => asMyself(ev.conversationId, 'do', () => {
  sent?.(r);
  void client.rsvp(ev.id, r).catch((e) => toast(errorText(e))).finally(() => sent?.(null));
});
const answerMenu = (ev: CalendarEventDTO): MenuItem[] => RSVPS.map((r) => ({ label: t(`cal.ans.${r}`), icon: RSVP_ICON[r], onSelect: () => reply(ev, r) }));
const under = (el: HTMLElement, items: MenuItem[]) => { const r = el.getBoundingClientRect(); openMenuAt(r.left, r.bottom + 4, items); };

/** El día en una hojita con el color del grupo. */
export function DateTile({ ev }: { ev: CalendarEventDTO }) {
  const c = groupColor(ev.conversationId), d = new Date(ev.startsAt);
  const today = d.toDateString() === new Date().toDateString();
  return <span className="ev-tile" style={{ background: c.bg, color: c.fg }} aria-hidden><span>{today ? t('day.today') : d.toLocaleDateString(locale(), { weekday: 'short' }).replace('.', '')}</span><b>{d.getDate()}</b></span>;
}
/** ¿Vas? Se responde de un toque y se ve de una, sin esperar al servidor. */
export function RsvpSwitch({ ev }: { ev: CalendarEventDTO }) {
  const me = useClient((s) => s.data)!.me.id;
  const [sent, setSent] = useState<Answer | null>(null);
  const now = sent ?? rsvpOf(ev, me);
  return (
    <div className="rsvp-switch" role="radiogroup" aria-label={t('cal.areYouGoing')}>
      {RSVPS.map((r) => <button key={r} type="button" role="radio" aria-checked={now === r} className={now === r ? `is-on is-${r}` : ''} onClick={() => reply(ev, r, setSent)}>{now === r && <Icon name={r === 'yes' ? 'check' : r === 'no' ? 'close' : 'clock'} size={14} />}{t(`cal.ans.${r}`)}</button>)}
    </div>
  );
}
/** Caritas de quienes van (y, si nadie ha dicho que sí, de los invitados). */
export function Faces({ ev, max = 4, size = 22 }: { ev: CalendarEventDTO; max?: number; size?: number }) {
  const d = useClient((s) => s.data)!;
  const going = attendance(ev), ids = [...going.yes, ...going.maybe, ...going.pending].slice(0, max), step = Math.round(size * .82);
  return <span className="ev-faces" style={{ width: size + Math.max(0, ids.length - 1) * step, height: size }}>{ids.map((id, i) => <span key={id} className={going.yes.includes(id) ? '' : 'is-off'} style={{ left: i * step, zIndex: max - i }}><Avatar person={personById(d, id)} org={null} size={size} /></span>)}</span>;
}
export const joinLink = (ev: CalendarEventDTO, label = t('cal.join')) => <a className="btn small primary ev-join" href={ev.location!.trim()} target="_blank" rel="noopener noreferrer"><Icon name="video" size={15} />{label}</a>;

/** Un renglón de agenda. Con `day` lleva la hojita del día; dentro de una lista por días, la hora. */
export function EventRow({ ev, showConv = true, day = true, people = false }: { ev: CalendarEventDTO; showConv?: boolean; day?: boolean; people?: boolean }) {
  const d = useClient((s) => s.data)!;
  useMinuteClock();
  const now = Date.now(), moment = momentOf(ev, now), mine = rsvpOf(ev, d.me.id), open = moment === 'live' || moment === 'soon' || moment === 'ahead';
  const conv = d.conversations.find((x) => x.id === ev.conversationId);
  const live = moment === 'live' && !allDay(ev);
  const soon = live ? t('cal.endsInCap', { n: countdown(ev, now)?.n ?? 0 }) : moment === 'soon' ? leftText(ev, now) : null;
  const joinable = canJoin(ev, now) && isUrl(ev.location);
  const meta = [!day || live ? null : allDay(ev) ? t('cal.allDay') : soon ? fmtTime(ev.startsAt) : fmtRange(ev), showConv && conv ? conversationTitle(d, conv) : null, !day && !showConv && ev.location && !isUrl(ev.location) ? ev.location : null,
    moment === 'cancelled' ? t('cal.cancelled') : null].filter(Boolean).join(' · ');
  return (
    <div className={`event-row is-${moment} rsvp-is-${mine ?? 'none'}`} onContextMenu={contextHandler(() => eventMenu(ev))}>
      {day ? <DateTile ev={ev} /> : <span className="event-hours" style={{ color: groupColor(ev.conversationId).fg }}>{allDay(ev) ? <b>{t('cal.allDay')}</b> : <><b>{fmtTime(ev.startsAt)}</b><span>{fmtTime(ev.endsAt)}</span></>}</span>}
      <span className="event-main">
        <button type="button" className="event-open" onClick={() => openEvent(ev.id)}>{ev.title}</button>
        <span className="event-meta">{soon && <span className={`event-soon ${live ? 'is-live' : ''}`}>{live && <i />}{soon}</span>}{meta && <span className="ellipsis">{meta}</span>}{open && !joinable && isUrl(ev.location) && <Icon name="video" size={13} />}</span>
      </span>
      {people && <Faces ev={ev} max={3} />}
      {joinable ? joinLink(ev) : open && mine ? <button type="button" className={`event-answer is-${mine}`} aria-label={`${t('cal.areYouGoing')} ${t(`cal.ans.${mine}`)}`} aria-haspopup="menu" onClick={(e) => under(e.currentTarget, answerMenu(ev))}>{t(`cal.ans.${mine}`)}</button> : null}
    </div>
  );
}

// ---------- Crear / editar ----------
const LASTS = [15, 30, 45, 60] as const;
interface NewEvent { conversationId?: string; originMessageId?: string; defaultTitle?: string; defaultStart?: Date; defaultEnd?: Date }
export function EventDialog({ conversationId, originMessageId, defaultTitle = '', event, defaultStart, defaultEnd, onClose }: NewEvent & { event?: CalendarEventDTO; onClose: () => void }) {
  const d = client.getState().data!;
  const all = useClient((s) => s.events);
  // También directos y chats grupales (SPEC v4 E).
  const groups = d.conversations.filter((c) => c.canPost);
  const tz0 = event?.timezone ?? BROWSER_TZ;
  const start0 = event ? new Date(event.startsAt) : defaultStart ? new Date(defaultStart) : (() => { const x = new Date(Date.now() + 86400_000); x.setMinutes(0, 0, 0); x.setHours(10); return x; })();
  const end0 = event ? new Date(event.endsAt) : defaultEnd ?? new Date(start0.getTime() + 30 * 60_000);
  const [conv, setConv] = useState(event?.conversationId ?? conversationId ?? groups[0]?.id ?? '');
  const [title, setTitle] = useState(event?.title ?? defaultTitle);
  const [tz, setTz] = useState(tz0);
  const [date, setDate] = useState(partsIn(tz0, start0).date);
  const [start, setStart] = useState(partsIn(tz0, start0).time);
  const [end, setEnd] = useState(partsIn(tz0, end0).time);
  const [loc, setLoc] = useState(event?.location ?? '');
  const [desc, setDesc] = useState(event?.description ?? '');
  const c = d.conversations.find((x) => x.id === conv);
  const humans = (c?.memberIds ?? []).map((id) => personById(d, id)).filter((p): p is NonNullable<typeof p> => !!p && p.kind === 'human');
  const [invitees, setInvitees] = useState<string[] | null>(event ? event.invitees.map((i) => i.userId) : null);
  const chosen = invitees ?? humans.map((p) => p.id);
  const [busy, setBusy] = useState(false);
  const [linking, setLinking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toggle = (id: string) => setInvitees(chosen.includes(id) ? chosen.filter((x) => x !== id) : [...chosen, id]);
  const mins = (x: string) => { const [h, m] = x.split(':').map(Number) as [number, number]; return h * 60 + m; };
  const clock = (n: number) => { const x = ((n % 1440) + 1440) % 1440; return `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`; };
  const long = ((mins(end) - mins(start)) + 1440) % 1440 || 1440;
  const [free, setFree] = useState(!LASTS.includes(long as 15));
  /** Mover el inicio mueve el fin: dura lo mismo. */
  const moveStart = (x: string) => { if (!x) return; setEnd(clock(mins(x) + long)); setStart(x); };
  const busyThen = useMemo(() => {
    if (!date || !start || !end) return [];
    const from = zonedToUtc(date, start, tz).getTime();
    return clashes(Object.values(all), chosen, from, from + long * 60_000, event?.id).slice(0, 2);
  }, [all, chosen.join(), date, start, end, tz]);
  // La agenda de ese día, para saber si alguien ya está ocupado.
  useEffect(() => { if (date) { const x = new Date(`${date}T00:00:00`); client.loadEvents(x, addDays(x, 1)).catch(() => {}); } }, [date]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const s = zonedToUtc(date, start, tz), en = zonedToUtc(date, end, tz);
      if (en <= s) en.setDate(en.getDate() + 1);
      const payload = { title, description: desc || null, location: loc || null, startsAt: s.toISOString(), endsAt: en.toISOString(), timezone: tz, inviteeIds: chosen };
      const ev = event ? await client.updateEvent(event.id, payload) : await client.createEvent(conv, { ...payload, originMessageId: originMessageId ?? null });
      toast(`${ev.title} · ${fmtWhen(ev)}`);
      onClose();
    } catch (err) { setError(errorText(err)); } finally { setBusy(false); }
  }
  const makeLink = () => { setLinking(true); client.createRoom(title.trim() || t('cal.newTitle')).then((r) => setLoc(r.url)).catch((e) => toast(errorText(e))).finally(() => setLinking(false)); };
  const names = (ids: string[]) => ids.map((id) => (id === d.me.id ? t('common.youShort') : personById(d, id)?.name.split(' ')[0])).join(', ');
  return (
    <Modal title={event ? t('cal.editTitle') : t('cal.newTitle')} onClose={onClose}>
      <NamedHere id={conv} />
      <form onSubmit={submit} className="event-form">
        <input className="input event-form-title" required minLength={2} maxLength={200} autoFocus value={title} placeholder={t('cal.titlePh')} aria-label={t('cal.title')} onChange={(e) => setTitle(e.target.value)} />
        {!event && (
          <label className="field"><span>{t('cal.conversation')}</span>
            <select className="input" value={conv} onChange={(e) => { setConv(e.target.value); setInvitees(null); }}>
              {groups.map((g) => <option key={g.id} value={g.id}>{conversationTitle(d, g)} · {d.workspaces.find((w) => w.id === g.workspaceId)?.name ?? t('issue.chatsSection')}</option>)}
            </select>
          </label>
        )}
        <div className="event-form-when">
          <label className="field"><span>{t('cal.date')}</span><input className="input" type="date" required value={date} onChange={(e) => setDate(e.target.value)} /></label>
          <label className="field"><span>{t('cal.start')}</span><input className="input" type="time" required value={start} onChange={(e) => moveStart(e.target.value)} /></label>
          {free && <label className="field"><span>{t('cal.end')}</span><input className="input" type="time" required value={end} onChange={(e) => setEnd(e.target.value)} /></label>}
        </div>
        <div className="event-form-lasts" role="radiogroup" aria-label={t('cal.lasts')}>
          {LASTS.map((n) => <button key={n} type="button" role="radio" aria-checked={!free && long === n} className={!free && long === n ? 'is-on' : ''} onClick={() => { setFree(false); setEnd(clock(mins(start) + n)); }}>{n === 60 ? t('cal.hours', { n: 1 }) : t('cal.min', { n })}</button>)}
          <button type="button" role="radio" aria-checked={free} className={free ? 'is-on' : ''} onClick={() => setFree(true)}>{t('cal.other')}</button>
        </div>
        {busyThen.map(({ event: e, who }) => <p key={e.id} className="event-form-clash"><Icon name="clock" size={15} /> {t(who.length === 1 && who[0] === d.me.id ? 'cal.clashMe' : who.length === 1 ? 'cal.clashOne' : 'cal.clashMany', { who: names(who), title: e.title, when: fmtRange(e) })}</p>)}
        <div className="field"><span>{t('cal.invitees')} · {chosen.length}</span>
          <div className="chips">{humans.map((p) => (
            <button key={p.id} type="button" className={`chip-person ${chosen.includes(p.id) ? 'on' : ''}`} aria-pressed={chosen.includes(p.id)} disabled={p.id === d.me.id} onClick={() => toggle(p.id)}><Avatar person={p} org={null} size={20} />{p.id === d.me.id ? t('common.youShort') : p.name.split(' ').slice(0, 2).join(' ')}</button>
          ))}</div>
        </div>
        <div className="field"><span>{t('cal.location')}</span>
          <div className="event-form-place"><input className="input" placeholder={t('cal.locationPh')} aria-label={t('cal.location')} value={loc} onChange={(e) => setLoc(e.target.value)} />
            {!loc && <button type="button" className="btn small" disabled={linking} onClick={makeLink}><Icon name="video" size={15} />{linking ? t('common.wait') : t('cal.makeLink')}</button>}</div>
        </div>
        <details className="event-form-more" open={!!desc || tz !== BROWSER_TZ}><summary>{t('cal.moreOptions')}</summary>
          <label className="field"><span>{t('cal.description')}</span><textarea className="input" rows={3} value={desc} onChange={(e) => setDesc(e.target.value)} /></label>
          <label className="field"><span>{t('cal.tz')}</span>
            <select className="input" value={tz} onChange={(e) => setTz(e.target.value)}>{tzList.map((z) => <option key={z} value={z}>{z.replace(/_/g, ' ')}</option>)}</select>
          </label>
        </details>
        {error && <div className="error">{error}</div>}
        <div className="modal-actions"><button type="button" className="btn ghost" onClick={onClose}>{t('common.cancel')}</button><button className="btn primary" disabled={busy || !conv}>{event ? t('cal.save') : t('cal.create')}</button></div>
      </form>
    </Modal>
  );
}

// ---------- Ficha de la reunión ----------
const inCalendars = (ev: CalendarEventDTO): MenuItem[] => [
  { label: t('cal.addGoogle'), icon: '📅', onSelect: () => window.open(googleLink(ev), '_blank', 'noopener') },
  { label: t('cal.addOutlook'), icon: '✉', onSelect: () => window.open(outlookLink(ev), '_blank', 'noopener') },
  { label: t('cal.ics'), icon: '⤓', onSelect: () => downloadIcs(ev) },
];
/** Quién va, quién no ha dicho y quién no puede. Cada persona lleva a su ficha. */
function Guests({ ev, canRemind, onRemind }: { ev: CalendarEventDTO; canRemind: boolean; onRemind: () => void }) {
  const d = useClient((s) => s.data)!;
  const conv = d.conversations.find((c) => c.id === ev.conversationId), by = attendance(ev), waiting = by.pending.filter((x) => x !== d.me.id).length;
  return (
    <section className="info-sec">
      <div className="info-sec-head"><h4>{t('cal.invitees')}<span>{ev.invitees.length}</span></h4>{canRemind && waiting > 0 && <button type="button" className="link-btn" onClick={onRemind}>{t(waiting === 1 ? 'cal.remindOne' : 'cal.remind')}</button>}</div>
      <div className="info-box">
        {(['yes', 'maybe', 'pending', 'no'] as const).map((r) => by[r].length > 0 && (
          <div key={r} role="group" aria-label={t(`cal.att.${r}`)}>
            <div className={`guest-head is-${r}`}><i />{t(`cal.att.${r}`)}<span>{by[r].length}</span></div>
            {by[r].map((id) => { const p = personById(d, id), role = memberTag(conv, id) ?? p?.title; return (
              <button key={id} type="button" className="info-line guest" disabled={!p} onClick={() => p && openPersonProfile(p, ev.conversationId)}>
                <Avatar person={p} org={null} size={32} /><span className="grow"><span className="info-label ellipsis">{p?.name ?? t('common.participant')}{id === d.me.id ? <span className="muted"> {t('common.you')}</span> : null}</span>{role && <span className="info-value ellipsis">{role}</span>}</span>
                {ev.organizerId === id && <span className="member-admin">{t('cal.organizes')}</span>}
              </button>
            ); })}
          </div>
        ))}
      </div>
    </section>
  );
}

export function EventDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const d = useClient((s) => s.data)!;
  const ev = useClient((s) => s.events[id]);
  useMinuteClock();
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { client.loadEvent(id).catch((e) => setError(errorText(e))); }, [id]);
  if (!ev) return <Modal title={t('cal.event')} onClose={onClose} className="card-modal"><div className="info"><div className={error ? 'error' : 'info-wait'}>{error ?? <><i /><i /></>}</div></div></Modal>;
  const now = Date.now(), moment = momentOf(ev, now), open = moment !== 'cancelled' && moment !== 'past';
  const conv = d.conversations.find((c) => c.id === ev.conversationId);
  const mine = rsvpOf(ev, d.me.id), canEdit = ev.organizerId === d.me.id || !!conv?.canManage;
  const otherTz = ev.timezone !== BROWSER_TZ && fmtTime(ev.startsAt, ev.timezone) !== fmtTime(ev.startsAt);
  const url = isUrl(ev.location) ? ev.location!.trim() : null;
  const left = leftText(ev, now), c = groupColor(ev.conversationId);
  const chat = () => { onClose(); navigate(`/c/${ev.conversationId}`); };
  const remind = () => {
    const people = attendance(ev).pending.filter((x) => x !== d.me.id).map((x) => personById(d, x)).filter((p): p is NonNullable<typeof p> => !!p);
    const when = `${dayName(new Date(ev.startsAt)).toLowerCase()}${allDay(ev) ? '' : `, ${fmtRange(ev)}`}`;
    prefill(ev.conversationId, t(people.length === 1 ? 'cal.remindOneText' : 'cal.remindText', { names: people.map((p) => `@${p.name}`).join(' '), title: ev.title, when }), people.map((p) => ({ userId: p.id, label: p.name })));
    chat();
  };
  return (
    <Modal title={t('cal.event')} onClose={onClose} className="card-modal event-modal">
      <div className="info" style={{ '--ev-bg': c.bg, '--ev-fg': c.fg } as React.CSSProperties}>
        <NamedHere id={ev.conversationId} />
        <div className={`event-hero is-${moment}`}>
          <DateTile ev={ev} />
          <div className="event-hero-text">
            <h2>{ev.title}</h2>
            <div className="event-hero-when">{fmtWhen(ev)}{!allDay(ev) && <span className="muted"> · {lasts(ev)}</span>}</div>
            {otherTz && <div className="info-value">{t('cal.eventTz')}: {fmtRange(ev, ev.timezone)} ({ev.timezone.replace(/_/g, ' ')})</div>}
            <span className={`event-pill is-${moment}`}>{moment === 'cancelled' ? t('cal.cancelled') : moment === 'past' ? t('cal.past') : left}</span>
          </div>
        </div>
        <div className="info-actions">
          {url && open && <a className={`info-action ${canJoin(ev, now) || moment === 'soon' ? 'is-main' : ''}`} href={url} target="_blank" rel="noopener noreferrer"><Icon name="video" size={20} /><span>{t('cal.join')}</span></a>}
          {url && <button type="button" className="info-action" onClick={() => void copyLink(url)}><Icon name="link" size={20} /><span>{t('cal.copyLink')}</span></button>}
          <button type="button" className="info-action" onClick={chat}><Icon name="thread" size={20} /><span>{t('cal.toChat')}</span></button>
          {open && <button type="button" className="info-action" aria-haspopup="menu" onClick={(e) => under(e.currentTarget, inCalendars(ev))}><Icon name="calendar" size={20} /><span>{t('cal.toCalendar')}</span></button>}
          {canEdit && open && <button type="button" className="info-action" onClick={() => openDialog((close) => <EventDialog event={ev} onClose={close} />)}><Icon name="edit" size={20} /><span>{t('cal.edit')}</span></button>}
        </div>
        {mine && open && <div className="event-ask"><b>{t('cal.areYouGoing')}</b><RsvpSwitch ev={ev} /></div>}
        <section className="info-sec"><div className="info-box">
          {conv && <button type="button" className="info-line" onClick={chat}><span className="event-dot" style={{ background: c.fg }} /><span className="grow"><span className="info-label ellipsis">{conversationTitle(d, conv)}</span><span className="info-value ellipsis">{conversationSubtitle(d, conv)}</span></span><Icon name="down" size={16} /></button>}
          {ev.location && !url && <div className="info-line"><span className="info-ico" aria-hidden><Icon name="globe" size={18} /></span><span className="grow"><span className="info-label">{ev.location}</span></span></div>}
          {ev.description && <div className="info-line"><span className="info-ico" aria-hidden><Icon name="note" size={18} /></span><span className="grow"><span className="event-notes">{ev.description}</span></span></div>}
        </div></section>
        <Guests ev={ev} canRemind={open && !!conv?.canPost} onRemind={remind} />
        <section className="info-sec"><div className="info-sec-head"><h4>{t('comments.title')}{ev.commentCount ? <span>{ev.commentCount}</span> : null}</h4></div><div className="info-box"><EventComments ev={ev} canPost={!!conv?.canPost} bare /></div></section>
        {error && <div className="error">{error}</div>}
        {canEdit && open && <section className="info-sec"><div className="info-box"><button type="button" className="info-line is-danger" onClick={() => onYes(t('cal.cancelConfirm'), t('cal.cancel'), () => client.cancelEvent(ev.id).catch((e) => setError(errorText(e))))}><span className="info-ico" aria-hidden><Icon name="close" size={18} /></span><span className="grow"><span className="info-label">{t('cal.cancel')}</span></span></button></div></section>}
      </div>
    </Modal>
  );
}

export const openEvent = (id: string) => openCard((close) => <EventDrawer id={id} onClose={close} />);
export const newEvent = (opts: NewEvent = {}) => openDialog((close) => <EventDialog {...opts} onClose={close} />);

export function eventMenu(ev: CalendarEventDTO): MenuItem[] {
  const d = client.getState().data!, open = !['past', 'cancelled'].includes(momentOf(ev, Date.now()));
  return [
    { label: t('menu.open'), icon: '↗', onSelect: () => openEvent(ev.id) },
    { label: t('cal.openChat'), icon: '◍', onSelect: () => navigate(`/c/${ev.conversationId}`) },
    ...(isUrl(ev.location) && open ? [{ label: t('cal.join'), icon: '▶', onSelect: () => window.open(ev.location!, '_blank', 'noopener') }] : []),
    ...(rsvpOf(ev, d.me.id) && open ? [{ label: t('cal.areYouGoing'), icon: '✓', items: answerMenu(ev) }] : []),
    { divider: true },
    ...inCalendars(ev),
    { label: t('menu.copyLink'), icon: '⛓', onSelect: () => copyLink(convLink(ev.conversationId)) },
  ];
}

// ---------- Dentro del chat ----------
/** Reuniones de hoy (pantalla Hoy). */
export function TodayAgenda() {
  const all = useClient((s) => s.events);
  const d = useClient((s) => s.data)!;
  useMinuteClock();
  useEffect(() => { const s = startOfDay(new Date()); client.loadEvents(s, addDays(s, 1)).catch(() => {}); }, []);
  const visible = new Set(d.conversations.map((c) => c.id));
  const from = startOfDay(new Date()).getTime(), to = from + 86400_000;
  const list = Object.values(all).filter((e) => visible.has(e.conversationId) && Date.parse(e.startsAt) < to && Date.parse(e.endsAt) > from && !e.cancelledAt).sort(byStart);
  return (
    <section className="today-agenda">
      <div className="row"><span className="eyebrow grow">{t('cal.todayList')}</span><button className="btn ghost small" onClick={() => navigate('/agenda')}>{t('nav.agenda')} ›</button></div>
      <div className="agenda-box">{list.length ? list.map((e) => <EventRow key={e.id} ev={e} day={false} />) : <div className="info-none">{t('cal.todayEmpty')}</div>}</div>
    </section>
  );
}

/** Bajo el encabezado del chat, solo cuando su reunión está por empezar o en curso: entrar queda a un toque. */
export function MeetingStrip({ conversationId }: { conversationId: string }) {
  const events = useClient((s) => s.events), me = useClient((s) => s.data)!.me.id;
  useMinuteClock();
  const [gone, setGone] = useState<string | null>(null);
  const now = Date.now();
  const ev = nextUp(Object.values(events).filter((e) => e.conversationId === conversationId), me, now, 0);
  if (!ev || ev.id === gone || (momentOf(ev, now) === 'soon' && Date.parse(ev.startsAt) - now > 45 * 60_000)) return null;
  return (
    <div className={`meet-strip is-${momentOf(ev, now)}`}>
      <span className="event-dot" style={{ background: groupColor(ev.conversationId).fg }} />
      <button type="button" className="meet-strip-main" onClick={() => openEvent(ev.id)}><b className="ellipsis">{ev.title}</b><span>{leftText(ev, now)}</span></button>
      {isUrl(ev.location) && joinLink(ev)}
      <button type="button" className="icon-btn" aria-label={t('common.close')} onClick={() => setGone(ev.id)}><Icon name="close" size={15} /></button>
    </div>
  );
}

/** La reunión como tarjeta del chat: cuándo es, quién va, y responder o entrar ahí mismo. */
export function EventChatCard({ eventId, creatorId, banner, tone, footer }: {
  eventId: string; creatorId: string;
  /** Tanda 1.7: «📅 ES HOY · 3:00 p. m.» o «💬 2 comentarios nuevos». */
  banner?: React.ReactNode; tone?: 'today' | 'comments'; footer?: React.ReactNode;
}) {
  const d = useClient((s) => s.data)!;
  const ev = useClient((s) => s.events[eventId]);
  useMinuteClock();
  const [missing, setMissing] = useState(false);
  const [changing, setChanging] = useState(false);
  useEffect(() => {
    if (ev) return;
    // Compartido: las tarjetas del mismo evento (creado, es hoy, comentarios) piden una sola vez.
    client.loadEvent(eventId).catch(() => setMissing(true));
  }, [eventId, !!ev]);
  const mine = ev ? rsvpOf(ev, d.me.id) : null;
  useEffect(() => setChanging(false), [mine]);
  if (!ev) return missing ? null : <div className="event-card is-loading" aria-busy><i /><i /></div>;
  const now = Date.now(), moment = momentOf(ev, now), open = moment !== 'cancelled' && moment !== 'past';
  const by = attendance(ev), left = leftText(ev, now), start = new Date(ev.startsAt);
  const count = [by.yes.length ? t(by.yes.length === 1 ? 'cal.goingOne' : 'cal.goingN', { n: by.yes.length }) : null, by.maybe.length ? t('cal.maybeN', { n: by.maybe.length }) : null, by.pending.length && open ? t('cal.pendingN', { n: by.pending.length }) : null].filter(Boolean).join(' · ');
  return (
    <div className={`event-card is-${moment} ${tone ? `tone-${tone}` : ''}`} onContextMenu={contextHandler(() => eventMenu(ev))}>
      {banner && <div className={`event-card-banner ${tone ? `is-${tone}` : ''}`}>{banner}</div>}
      <div className="event-card-main">
        <DateTile ev={ev} />
        <span className="event-main">
          <button type="button" className="event-open" onClick={() => openEvent(ev.id)}>{ev.title}</button>
          <span className="event-meta"><span>{dayName(start)} · {allDay(ev) ? t('cal.allDay') : fmtRange(ev)}</span></span>
        </span>
        {(moment === 'live' || moment === 'soon' || !open) && <span className={`event-pill is-${moment}`}>{moment === 'cancelled' ? t('cal.cancelled') : moment === 'past' ? t('cal.past') : moment === 'live' ? t('cal.now') : left}</span>}
      </div>
      {ev.location && !isUrl(ev.location) && <div className="event-card-place">{ev.location}</div>}
      <button type="button" className="event-card-people" onClick={() => openEvent(ev.id)}><Faces ev={ev} max={5} /><span>{count || t('cal.card', { name: personById(d, creatorId)?.name.split(' ')[0] ?? '' })}</span></button>
      {open && (mine || isUrl(ev.location)) && (
        <div className="event-card-foot">
          {mine && (mine === 'pending' || changing ? <RsvpSwitch ev={ev} /> : <span className={`event-said is-${mine}`}><Icon name={mine === 'yes' ? 'check' : mine === 'no' ? 'close' : 'clock'} size={15} />{t(`cal.said.${mine}`)}<button type="button" className="link-btn" onClick={() => setChanging(true)}>{t('cal.change')}</button></span>)}
          {isUrl(ev.location) && !changing && <a className={`btn small ev-join ${canJoin(ev, now) || moment === 'soon' ? 'primary' : ''}`} href={ev.location!.trim()} target="_blank" rel="noopener noreferrer"><Icon name="video" size={15} />{t('cal.join')}</a>}
        </div>
      )}
      {footer}
    </div>
  );
}

/** Comentarios del evento (tanda 1.7): lista y campo para comentar; el chat recibe el aviso agrupado. */
export function EventComments({ ev, canPost, autoFocus, bare }: { ev: CalendarEventDTO; canPost: boolean; autoFocus?: boolean; /** Sin título: ya lo pone la ficha. */ bare?: boolean }) {
  const d = useClient((s) => s.data)!;
  const [list, setList] = useState<EventCommentDTO[] | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    client.eventComments(ev.id).then((c) => { if (live) setList(c); }).catch(() => { if (live) setList(ev.lastComments ?? []); });
    return () => { live = false; };
  }, [ev.id, ev.commentCount ?? 0]);
  const send = async () => {
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true);
    try { const r = await client.commentEvent(ev.id, body); setText(''); setList((x) => [...(x ?? []).filter((k) => k.id !== r.comment.id), r.comment]); }
    catch (e) { toast(errorText(e)); } finally { setBusy(false); }
  };
  return (
    <div className={`event-comments ${bare ? 'is-bare' : ''}`}>
      {!bare && <div className="eyebrow">{t('comments.title')}{list?.length ? ` · ${list.length}` : ''}</div>}
      {list === null && <div className="info-wait"><i /><i /></div>}
      {list?.length === 0 && <div className="hint">{t('comments.empty')}</div>}
      {list?.map((c) => { const p = personById(d, c.authorId); return (
        <div key={c.id} className="event-comment"><Avatar person={p} org={null} size={26} /><div><span className="event-comment-who"><b>{c.authorId === d.me.id ? t('common.youShort') : p?.name.split(' ')[0]}</b> <span className="muted">{timeLabel(c.createdAt)}</span></span><div>{c.body}</div></div></div>
      ); })}
      {canPost && !bare && !!text && <NamedHere id={ev.conversationId} />}
      {canPost && (
        <div className="event-comment-new">
          <input className="input" value={text} autoFocus={autoFocus} placeholder={t('comments.placeholder')} aria-label={t('comments.placeholder')} onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }} />
          <button type="button" className="icon-btn event-comment-send" aria-label={t('comments.send')} title={t('comments.send')} disabled={!text.trim() || busy} onClick={() => void send()}><Icon name="send" size={17} /></button>
        </div>
      )}
    </div>
  );
}
