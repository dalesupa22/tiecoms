import type { BootstrapDTO, CalendarEventDTO, ConversationDTO, IssueDTO, Rsvp } from '@tiecoms/contracts';

/** Reglas de la agenda (CH125): qué sigue, cuánto falta, qué espera respuesta y qué tengo en común con alguien. Puro, con pruebas. */
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const start = (e: CalendarEventDTO) => Date.parse(e.startsAt), end = (e: CalendarEventDTO) => Date.parse(e.endsAt);
export const byStart = (a: CalendarEventDTO, b: CalendarEventDTO) => a.startsAt.localeCompare(b.startsAt) || a.title.localeCompare(b.title);
export const rsvpOf = (e: CalendarEventDTO, userId: string): Rsvp | null => e.invitees.find((i) => i.userId === userId)?.rsvp ?? null;

export type Moment = 'cancelled' | 'past' | 'live' | 'soon' | 'ahead';
/** `soon`: empieza en la próxima hora. */
export function momentOf(e: CalendarEventDTO, now: number): Moment {
  if (e.cancelledAt) return 'cancelled';
  if (end(e) <= now) return 'past';
  if (start(e) <= now) return 'live';
  return start(e) - now <= HOUR ? 'soon' : 'ahead';
}
/** Desde 10 minutos antes y hasta que termina se ofrece entrar. */
export const canJoin = (e: CalendarEventDTO, now: number) => !e.cancelledAt && start(e) - now <= 10 * MIN && end(e) > now;

/** Lo que falta, en la medida que sirve: minutos, horas o días de calendario. `null` si ya pasó o se canceló. */
export function countdown(e: CalendarEventDTO, now: number): { unit: 'now' | 'min' | 'hour' | 'day'; n: number } | null {
  const m = momentOf(e, now);
  if (m === 'past' || m === 'cancelled') return null;
  if (m === 'live') return { unit: 'now', n: Math.max(1, Math.ceil((end(e) - now) / MIN)) };
  const left = start(e) - now;
  if (left < HOUR) return { unit: 'min', n: Math.max(1, Math.round(left / MIN)) };
  const day0 = (t: number) => new Date(t).setHours(0, 0, 0, 0);
  const days = Math.round((day0(start(e)) - day0(now)) / DAY);
  return days < 1 ? { unit: 'hour', n: Math.round(left / HOUR) } : { unit: 'day', n: days };
}

/** La reunión que sigue: la que está pasando y, si no, la más cercana de aquí a 24 horas. No cuentan las que dije que no. */
export function nextUp(events: CalendarEventDTO[], me: string, now: number, within = DAY): CalendarEventDTO | null {
  return events.filter((e) => { const m = momentOf(e, now); return (m === 'live' || m === 'soon' || (m === 'ahead' && start(e) - now <= within)) && rsvpOf(e, me) !== 'no' && end(e) - start(e) < DAY; })
    .sort((a, b) => Number(momentOf(b, now) === 'live') - Number(momentOf(a, now) === 'live') || byStart(a, b))[0] ?? null;
}
/** Invitaciones que siguen sin mi respuesta, la más próxima primero. */
export const unanswered = (events: CalendarEventDTO[], me: string, now: number) =>
  events.filter((e) => rsvpOf(e, me) === 'pending' && ['live', 'soon', 'ahead'].includes(momentOf(e, now))).sort(byStart);

/** Reuniones por día (una de varios días sale en cada uno). Solo días con algo, salvo hoy y el primero, que salen aunque estén libres. */
export function byDay(events: CalendarEventDTO[], from: Date, days: number, now: number): { day: Date; list: CalendarEventDTO[] }[] {
  const out: { day: Date; list: CalendarEventDTO[] }[] = [];
  const today = new Date(now).toDateString();
  for (let i = 0; i < days; i++) {
    const day = new Date(from.getFullYear(), from.getMonth(), from.getDate() + i);
    const next = new Date(from.getFullYear(), from.getMonth(), from.getDate() + i + 1);
    const list = events.filter((e) => start(e) < next.getTime() && end(e) > day.getTime()).sort(byStart);
    if (list.length || i === 0 || day.toDateString() === today) out.push({ day, list });
  }
  return out;
}
/** Quiénes van: primero los que dijeron que sí. */
export function attendance(e: CalendarEventDTO) {
  const of = (r: Rsvp) => e.invitees.filter((i) => i.rsvp === r).map((i) => i.userId);
  return { yes: of('yes'), maybe: of('maybe'), pending: of('pending'), no: of('no') };
}

// ---------- En común con una persona ----------
const isOpen = (i: IssueDTO) => i.status !== 'done' && i.status !== 'cancelled';
const assignees = (i: IssueDTO) => i.assigneeIds ?? (i.ownerId ? [i.ownerId] : []);
/** Reuniones donde estamos los dos: las que vienen, de la más próxima a la más lejana, y las últimas que pasaron. */
export function meetingsWith(events: CalendarEventDTO[], me: string, other: string, now: number) {
  const both = events.filter((e) => !e.cancelledAt && [me, other].every((id) => e.organizerId === id || e.invitees.some((i) => i.userId === id && (i.rsvp !== 'no' || end(e) > now))));
  return { next: both.filter((e) => end(e) > now).sort(byStart), past: both.filter((e) => end(e) <= now).sort((a, b) => byStart(b, a)) };
}
const due = (a: IssueDTO, b: IssueDTO) => (a.dueDate ?? '9').localeCompare(b.dueDate ?? '9') || b.updatedAt.localeCompare(a.updatedAt);
/** Tareas abiertas entre los dos: lo que tiene la persona, y lo que me toca a mí y me lo pidió o lo creó ella. */
export function tasksWith(issues: IssueDTO[], me: string, other: string) {
  const open = issues.filter((i) => isOpen(i) && i.conversationId);
  return {
    theirs: open.filter((i) => assignees(i).includes(other)).sort(due),
    mine: open.filter((i) => assignees(i).includes(me) && !assignees(i).includes(other) && (i.createdBy === other || i.requestedBy === other)).sort(due),
  };
}
/** Grupos donde estamos los dos (sin hilos ni sidechats), el más activo primero. */
export const groupsWith = (d: BootstrapDTO, other: string): ConversationDTO[] =>
  d.conversations.filter((c) => c.kind !== 'direct' && !c.parentId && c.memberIds.includes(other) && c.memberIds.includes(d.me.id))
    .sort((a, b) => (b.lastMessageAt ?? '').localeCompare(a.lastMessageAt ?? ''));

// ---------- En común con una empresa ----------
/** Su gente y los grupos que son de ella. En uno de varias empresas cuenta solo aquello donde está su gente. */
export interface Reach { people: ReadonlySet<string>; groups: ReadonlySet<string> }
/** Reuniones con una empresa: las de sus grupos y las que organiza o a las que va alguien de allá. Las que vienen y las que ya pasaron. */
export function meetingsAt(events: CalendarEventDTO[], { people, groups }: Reach, now: number) {
  const list = events.filter((e) => !e.cancelledAt && (groups.has(e.conversationId) || people.has(e.organizerId) || e.invitees.some((i) => i.rsvp !== 'no' && people.has(i.userId))));
  return { next: list.filter((e) => end(e) > now).sort(byStart), past: list.filter((e) => end(e) <= now).sort((a, b) => byStart(b, a)) };
}
/** Tareas abiertas con una empresa: lo que me toca, lo que le toca a su gente y lo demás. Una subtarea sale solo si la principal no está. */
export function tasksAt(issues: IssueDTO[], me: string, { people, groups }: Reach) {
  const open = issues.filter((i) => isOpen(i) && i.conversationId && (groups.has(i.conversationId) || [...assignees(i), i.createdBy, i.requestedBy].some((id) => !!id && people.has(id))));
  const here = new Set(open.map((i) => i.id)), list = open.filter((i) => !i.parentIssueId || !here.has(i.parentIssueId)).sort(due);
  const whose = (i: IssueDTO) => (assignees(i).includes(me) ? 'mine' : assignees(i).some((id) => people.has(id)) ? 'theirs' : 'rest');
  const of = (k: ReturnType<typeof whose>) => list.filter((i) => whose(i) === k);
  return { mine: of('mine'), theirs: of('theirs'), rest: of('rest') };
}

// ---------- Al agendar ----------
/** Quiénes de los invitados ya tienen algo a esa hora (de lo que yo alcanzo a ver), sin contar lo que rechazaron ni lo de todo el día. */
export function clashes(events: CalendarEventDTO[], ids: string[], from: number, to: number, except?: string): { event: CalendarEventDTO; who: string[] }[] {
  return events.filter((e) => e.id !== except && !e.cancelledAt && start(e) < to && end(e) > from && end(e) - start(e) < DAY).sort(byStart)
    .map((event) => ({ event, who: ids.filter((id) => event.invitees.some((i) => i.userId === id && i.rsvp !== 'no')) })).filter((x) => x.who.length > 0);
}
