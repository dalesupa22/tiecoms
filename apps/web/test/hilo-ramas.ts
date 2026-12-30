import { answerTo, asksFor, readThread, type MailPerson, type MailThreadFullDTO, type RawMail } from '@tiecoms/contracts';

/** Hilos inventados que se abren en varios, armados como los manda el servidor y con sus mismas reglas (apps/api/src/modules/mail-threads.ts). */
export const p = (email: string, name: string): MailPerson => ({ email, name });
export const yo = p('yo@mia.example', 'Yo Mismo'), eva = p('eva@mia.example', 'Eva Paz'), ana = p('ana@norte.example', 'Ana Torres'), leo = p('leo@norte.example', 'Leo Rey'), luz = p('luz@sur.example', 'Luz Sáenz');
export const T = (n: number) => `2026-12-${String(n).padStart(2, '0')}T15:00:00.000Z`;
/** id · día · de · para · cc · texto · a cuál contesta */
export type Row = [string, number, MailPerson, MailPerson[], MailPerson[], string, string?];
export function thread(rows: Row[], more: Partial<MailThreadFullDTO> = {}): MailThreadFullDTO {
  const raw = rows.map(([id, day, from, to, cc, body, parent]): RawMail => ({ id, at: T(day), from, to, cc, subject: body.includes('---------- Forwarded') ? 'Fwd: Cobro' : 'Cobro', body, parent: parent ?? null, ...(parent === 'fuera' ? { parent: null, orphan: true } : {}) }));
  const { items: read, tree } = readThread(raw, (e) => e === yo.email), items = read.map((b) => ({ ...b, files: [], mine: b.from.email === yo.email, ours: b.from.email.endsWith('@mia.example') }));
  const circles = [tree.main, ...tree.asides].map((c) => {
    const who = answerTo(tree, c, (e) => e.endsWith('@mia.example')), end = items.find((i) => i.id === c.last!.id)!, owed = !end.ours && asksFor(end.text);
    return { id: c.id, people: c.people, of: c.of, ...(c.fwd ? { fwd: true as const } : {}), reply: who && { ...who, subject: 'Re: Cobro' }, owed, ...(owed ? { ask: end.id } : {}), lastId: c.mails.at(-1)!.id };
  });
  const front = circles.find((c) => c.id === tree.front)!, people = new Map(raw.flatMap((m) => [m.from, ...m.to, ...m.cc]).filter((x) => x.email !== yo.email).map((x) => [x.email, x]));
  return { provider: 'google', id: 't1', accountEmail: yo.email, subject: 'Cobro', mails: raw.length, people: [...people.values()], items, cut: false, reply: front.reply, lastId: circles[0]!.lastId, owed: circles.some((c) => c.owed),
    ...(circles.length > 1 ? { circles } : front.ask ? { ask: front.ask } : {}), ...(front.id ? { front: front.id } : {}), ...more };
}
export const all = (id: string, day: number, text = 'Va para todos.', re?: string): Row => [id, day, ana, [yo], [leo], text, re];
/** Todos hablan, Ana me escribe solo a mí, y después sigue lo de todos. */
export const once = () => thread([all('1', 1), ['2', 2, ana, [yo], [], '¿Entre nos, lo aprueban?', '1'], ['3', 3, leo, [yo], [ana], 'Quedo pendiente.', '1']]);
/** Ana y yo seguimos solos. */
export const alone = () => thread([all('1', 1), ['2', 2, yo, [ana], [leo], 'Recibido.', '1'], ['3', 3, ana, [yo], [], '¿Entre nos, lo aprueban?', '2'], ['4', 4, yo, [ana], [], 'Creo que sí.', '3'], ['5', 5, ana, [yo], [], 'Buenísimo.', '4']]);
/** Le pregunto algo a Eva mientras los demás siguen. */
export const mixed = () => thread([all('1', 1), ['2', 2, yo, [eva], [], 'Eva, ¿cómo lo ves?', '1'], ['3', 3, leo, [yo], [ana], 'Sumo un dato.', '1'], ['4', 4, eva, [yo], [], 'Lo veo bien.', '2'], ['5', 5, yo, [ana], [leo], 'Vamos con eso.', '3']]);
/** Como queda un reenvío de Gmail: lo de antes debajo, sin sangría. */
export const forwarded = (from: MailPerson, day: number, text: string) => `---------- Forwarded message ---------\nDe: ${from.name} <${from.email}>\nDate: mar, ${day} de dic de 2026 a la(s) 10:00 a.m.\nSubject: Cobro\nTo: Yo Mismo <${yo.email}>\n\n\n${text}`;
