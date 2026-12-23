import { describe, expect, it } from 'vitest';
import type { BootstrapDTO, CalendarEventDTO, IssueDTO, Rsvp } from '@tiecoms/contracts';
import { attendance, byDay, canJoin, clashes, countdown, groupsWith, meetingsAt, meetingsWith, momentOf, nextUp, tasksAt, tasksWith, unanswered } from '../src/agenda.ts';

// Lunes 21-dic-2026, 9:00 de la noche, hora local.
const NOW = new Date(2026, 11, 21, 21, 0).getTime(), MIN = 60_000, HOUR = 60 * MIN;
/** `at`: minutos desde ahora. */
const ev = (id: string, at: number, mins = 30, rsvps: Record<string, Rsvp> = { yo: 'yes' }, x: Partial<CalendarEventDTO> = {}) => ({
  id, conversationId: 'g', title: id, organizerId: 'org', startsAt: new Date(NOW + at * MIN).toISOString(), endsAt: new Date(NOW + (at + mins) * MIN).toISOString(), cancelledAt: null,
  invitees: Object.entries(rsvps).map(([userId, rsvp]) => ({ userId, rsvp })), ...x,
}) as unknown as CalendarEventDTO;
const ids = (list: { id: string }[]) => list.map((e) => e.id);

describe('en qué va una reunión', () => {
  it('pasa de «más tarde» a «pronto», a «en curso» y a «ya pasó»', () => {
    expect(momentOf(ev('a', 61), NOW)).toBe('ahead');
    expect(momentOf(ev('a', 60), NOW)).toBe('soon');
    expect(momentOf(ev('a', 0), NOW)).toBe('live');
    expect(momentOf(ev('a', -29), NOW)).toBe('live');
    expect(momentOf(ev('a', -30), NOW)).toBe('past');
    expect(momentOf(ev('a', 5, 30, {}, { cancelledAt: new Date(NOW).toISOString() }), NOW)).toBe('cancelled');
  });
  it('deja entrar desde 10 minutos antes y hasta que termina', () => {
    expect(canJoin(ev('a', 11), NOW)).toBe(false);
    expect(canJoin(ev('a', 10), NOW)).toBe(true);
    expect(canJoin(ev('a', -29), NOW)).toBe(true);
    expect(canJoin(ev('a', -30), NOW)).toBe(false);
    expect(canJoin(ev('a', 5, 30, {}, { cancelledAt: new Date(NOW).toISOString() }), NOW)).toBe(false);
  });
  it('dice cuánto falta en minutos, en horas si es hoy, y en días de calendario', () => {
    expect(countdown(ev('a', 33), NOW)).toEqual({ unit: 'min', n: 33 });
    expect(countdown(ev('a', 0.2), NOW)).toEqual({ unit: 'min', n: 1 });
    expect(countdown(ev('a', 120), NOW)).toEqual({ unit: 'hour', n: 2 });
    // Son 11 horas, pero ya es mañana.
    expect(countdown(ev('a', 11 * 60), NOW)).toEqual({ unit: 'day', n: 1 });
    expect(countdown(ev('a', -10), NOW)).toEqual({ unit: 'now', n: 20 });
    expect(countdown(ev('a', -60), NOW)).toBeNull();
  });
});

describe('qué sigue', () => {
  it('primero la que está pasando y después la más cercana', () => {
    expect(nextUp([ev('luego', 90), ev('ya', -10), ev('pronto', 15)], 'yo', NOW)?.id).toBe('ya');
    expect(nextUp([ev('luego', 90), ev('pronto', 15)], 'yo', NOW)?.id).toBe('pronto');
  });
  it('no cuenta las que rechacé, las de todo el día ni las de dentro de más de un día', () => {
    expect(nextUp([ev('no', 15, 30, { yo: 'no' }), ev('festivo', -60, 24 * 60), ev('lejos', 25 * 60)], 'yo', NOW)).toBeNull();
  });
  it('lo que espera mi respuesta, de la más próxima a la más lejana', () => {
    const list = [ev('b', 300, 30, { yo: 'pending' }), ev('a', 30, 30, { yo: 'pending' }), ev('vieja', -90, 30, { yo: 'pending' }), ev('dicha', 40), ev('ajena', 50, 30, { otra: 'pending' })];
    expect(ids(unanswered(list, 'yo', NOW))).toEqual(['a', 'b']);
  });
});

describe('la lista por días', () => {
  const from = new Date(2026, 11, 21);
  it('muestra hoy aunque esté libre y se salta los demás días vacíos', () => {
    const days = byDay([ev('jueves', 3 * 24 * 60)], from, 7, NOW);
    expect(days.map((x) => [x.day.getDate(), ids(x.list)])).toEqual([[21, []], [24, ['jueves']]]);
  });
  it('una de varios días sale en cada uno, y la que termina a medianoche no pasa al siguiente', () => {
    const days = byDay([ev('viaje', 0, 30 * 60), ev('cena', 60, 120)], from, 7, NOW);
    expect(days.map((x) => [x.day.getDate(), ids(x.list)])).toEqual([[21, ['viaje', 'cena']], [22, ['viaje']], [23, ['viaje']]]);
  });
});

it('separa a los invitados por respuesta', () => {
  expect(attendance(ev('a', 0, 30, { a: 'yes', b: 'pending', c: 'no', d: 'maybe', e: 'yes' }))).toEqual({ yes: ['a', 'e'], maybe: ['d'], pending: ['b'], no: ['c'] });
});

describe('lo que tengo en común con una persona', () => {
  it('las reuniones donde estamos los dos, lo que viene y lo que pasó', () => {
    const both = { yo: 'yes', lore: 'yes' } as const;
    const list = [ev('luego', 200, 30, both), ev('pronto', 20, 30, both), ev('ayer', -1440, 30, both), ev('sin-lore', 30), ev('la-organiza', 40, 30, { yo: 'yes' }, { organizerId: 'lore' }),
      ev('cancelada', 10, 30, both, { cancelledAt: new Date(NOW).toISOString() })];
    const r = meetingsWith(list, 'yo', 'lore', NOW);
    expect(ids(r.next)).toEqual(['pronto', 'la-organiza', 'luego']);
    expect(ids(r.past)).toEqual(['ayer']);
  });
  it('sus tareas abiertas y las mías que me pidió, con lo que vence antes de primero', () => {
    const issue = (id: string, x: Partial<IssueDTO>) => ({ id, status: 'open', conversationId: 'g', assigneeIds: [], ownerId: null, dueDate: null, createdBy: 'otra', requestedBy: null, updatedAt: '2026-12-01', ...x }) as unknown as IssueDTO;
    const r = tasksWith([issue('sin-fecha', { assigneeIds: ['lore'] }), issue('vence', { assigneeIds: ['lore'], dueDate: '2026-12-22' }), issue('hecha', { assigneeIds: ['lore'], status: 'done' }),
      issue('me-pidio', { assigneeIds: ['yo'], requestedBy: 'lore' }), issue('ajena', { assigneeIds: ['yo'] }), issue('juntos', { assigneeIds: ['yo', 'lore'], createdBy: 'lore', dueDate: '2026-12-30' })], 'yo', 'lore');
    expect(ids(r.theirs)).toEqual(['vence', 'juntos', 'sin-fecha']);
    expect(ids(r.mine)).toEqual(['me-pidio']);
  });
  it('los grupos donde estamos los dos, sin hilos ni directos', () => {
    const c = (id: string, memberIds: string[], x = {}) => ({ id, kind: 'group', parentId: null, memberIds, lastMessageAt: '2026-12-01', ...x });
    const d = { me: { id: 'yo' }, conversations: [c('viejo', ['yo', 'lore']), c('activo', ['yo', 'lore'], { lastMessageAt: '2026-12-20' }), c('hilo', ['yo', 'lore'], { parentId: 'viejo' }), c('dm', ['yo', 'lore'], { kind: 'direct' }), c('solo', ['yo'])] } as unknown as BootstrapDTO;
    expect(ids(groupsWith(d, 'lore'))).toEqual(['activo', 'viejo']);
  });
});

it('avisa de cruces al agendar, sin contar la misma reunión, lo rechazado, lo de todo el día ni lo que solo se toca', () => {
  const list = [ev('cruza', 60, 60, { lore: 'yes', ana: 'no' }), ev('rechazada', 60, 60, { lore: 'no' }), ev('pegada', 120, 30, { lore: 'yes' }), ev('festivo', -600, 24 * 60, { lore: 'yes' }), ev('esta', 60, 60, { lore: 'yes' })];
  const r = clashes(list, ['lore', 'ana'], NOW + 90 * MIN, NOW + 120 * MIN, 'esta');
  expect(r.map((x) => [x.event.id, x.who])).toEqual([['cruza', ['lore']]]);
  expect(clashes(list, ['lore'], NOW + 2 * HOUR, NOW + 2.5 * HOUR).map((x) => x.event.id)).toEqual(['pegada']);
});

describe('lo que tengo en común con una empresa', () => {
  const reach = { people: new Set(['james', 'vale']), groups: new Set(['finanzas']) };
  it('las reuniones de sus grupos y las que tienen a alguien de allá, salvo quien dijo que no', () => {
    const list = [
      ev('en su grupo', 60, 30, { yo: 'yes' }, { conversationId: 'finanzas' }), ev('va James', 30, 30, { yo: 'yes', james: 'pending' }), ev('James no va', 40, 30, { yo: 'yes', james: 'no' }),
      ev('la organiza Vale', 90, 30, { yo: 'yes' }, { organizerId: 'vale' }), ev('de otra', 20), ev('cancelada', 25, 30, { james: 'yes' }, { cancelledAt: new Date(NOW).toISOString() }),
      ev('ayer', -1440, 30, { yo: 'yes', vale: 'yes' }), ev('hace dos días', -2880, 30, { yo: 'yes' }, { conversationId: 'finanzas' }),
    ];
    const { next, past } = meetingsAt(list, reach, NOW);
    expect([ids(next), ids(past)]).toEqual([['va James', 'en su grupo', 'la organiza Vale'], ['ayer', 'hace dos días']]);
  });
  it('sus tareas abiertas: lo mío, lo de su gente y lo demás, con lo que vence antes de primero', () => {
    const task = (id: string, x: Partial<IssueDTO> = {}) => ({ id, title: id, status: 'open', conversationId: 'finanzas', assigneeIds: [], ownerId: null, createdBy: 'yo', requestedBy: null, dueDate: null, parentIssueId: null, updatedAt: '2026-12-01T00:00:00Z', ...x }) as unknown as IssueDTO;
    const x = tasksAt([
      task('mía', { assigneeIds: ['yo'] }), task('mía y vence', { assigneeIds: ['yo', 'james'], dueDate: '2026-12-23' }), task('de Vale', { assigneeIds: ['vale'], conversationId: 'otro' }), task('de nadie'),
      task('hecha', { status: 'done', assigneeIds: ['james'] }), task('la pidió James en otro grupo', { conversationId: 'otro', requestedBy: 'james', assigneeIds: ['ana'] }), task('ajena', { conversationId: 'otro' }),
      task('subtarea', { parentIssueId: 'de nadie' }), task('subtarea suelta', { parentIssueId: 'ajena' }),
    ], 'yo', reach);
    expect([ids(x.mine), ids(x.theirs), ids(x.rest)]).toEqual([['mía y vence', 'mía'], ['de Vale'], ['de nadie', 'la pidió James en otro grupo', 'subtarea suelta']]);
  });
});
