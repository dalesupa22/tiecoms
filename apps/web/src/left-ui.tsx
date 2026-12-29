/**
 * Quien ya no trabaja en su empresa (CH140, docs/GRUPOS.md › Quien ya no está): se ve en gris y al final, con todo lo que se habló. Lo
 * sabe chaggu cuando su empresa le cierra la cuenta; si no, lo marca cada quien para sí. Un correo que rebota o un «ya no trabajo aquí»
 * solo preguntan: nunca lo marcan solos.
 */
import type { BootstrapDTO, LeftDTO, LeftMarkDTO, LeftWho, MailBookDTO } from '@tiecoms/contracts';
import { briefCompany, markOf } from '@tiecoms/contracts';
import { useClient } from './app-client.ts';
import { personOf, setLeft, useCanales } from './canales.ts';
import type { Hint } from './gente.ts';
import { errorText, locale, t } from './i18n.ts';
import { Icon } from './icons.tsx';
import { toast, type MenuItem } from './menu.tsx';
import { faceById, goneFrom } from './ui.tsx';

/** De quién se trata. Alguien de chaggu va por su id; quien no está, por sus correos y sus números. */
export interface One { who: LeftWho; name: string; firm: string | null; left: LeftDTO | null }
const first = (name: string) => name.split(' ')[0]!, oops = (e: unknown) => toast(errorText(e));

export function markGone({ who, name }: One, at?: string) {
  const run = setLeft(who, 'gone', at);
  toast(t('left.done', { name: first(name) }), { label: t('ch.undo'), run: () => void run.catch(() => {}).then(() => setLeft(who, 'none')).catch(oops) }, 6000);
  run.catch(oops);
}
export function markHere({ who, name }: One) { toast(t('left.stays', { name: first(name) })); setLeft(who, 'here').catch(oops); }
/** Para el menú y la ficha. Si su empresa le cerró la cuenta no hay nada que marcar. */
export const leftItem = (x: One): MenuItem[] => (x.left?.by === 'company' ? [] : x.left ? [{ label: t('left.back'), icon: '↩', onSelect: () => markHere(x) }] : [{ label: x.firm ? t('left.mark', { org: briefCompany(x.firm) }) : t('left.markShort'), icon: '⎋', onSelect: () => markGone(x) }]);

/** El día, sin la hora: «hoy», «el 23 de diciembre». `bare`: sin la preposición. */
function dayLeft(iso: string) {
  const d = new Date(iso), now = new Date(), bare = d.toDateString() === now.toDateString() ? t('left.today') : d.toLocaleDateString(locale(), { day: 'numeric', month: 'long', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' as const } : {}) });
  return { bare, when: d.toDateString() === now.toDateString() ? bare : t('left.onDay', { day: bare }) };
}
/** Desde cuándo y cómo se sabe. */
export const sinceLeft = ({ left, firm }: One) => (!left ? '' : left.by === 'company' ? t(firm ? 'left.closed' : 'left.closedShort', { org: briefCompany(firm ?? ''), when: dayLeft(left.at).when }) : t('left.byMe', { when: dayLeft(left.at).when, day: dayLeft(left.at).bare }));
/** Lo que lo hace pensar, con sus palabras. */
export const hintText = (h: Hint) => (h.why === 'bounced' ? t('left.bounced', { email: h.text }) : h.why === 'told' ? t('left.told', { by: h.by ?? '', text: h.text }) : `«${h.text}»`);
export const Answer = ({ x, hint }: { x: One; hint: Hint }) => <span className="left-ask"><button type="button" className="btn small" onClick={() => markGone(x, hint.at)}>{t('left.yes')}</button><button type="button" className="btn small ghost" onClick={() => markHere(x)}>{t('left.no')}</button></span>;
/** En su ficha: ya no está, o parece que ya no. */
export function LeftNote({ x, hint }: { x: One; hint: Hint | null }) {
  if (x.left) return <div className="left-note"><Icon name="leave" size={17} /><span className="grow"><b>{goneFrom(x.firm)}</b><span>{sinceLeft(x)}</span></span>{x.left.by === 'me' && <button type="button" className="link-btn" onClick={() => markHere(x)}>{t('left.back')}</button>}</div>;
  if (!hint) return null;
  return <div className="left-note is-ask" role="status"><span className="grow"><b>{t('left.ask', { name: first(x.name) })}</b><span className="left-why">{hintText(hint)}</span></span><Answer x={x} hint={hint} /></div>;
}

/** ¿Quien usa esta dirección ya no trabaja ahí? */
export const goneAt = (d: BootstrapDTO, book: MailBookDTO | null, marks: ReadonlyMap<string, LeftMarkDTO> | null, email: string): boolean => { const p = faceById(d, personOf(book, email)); return p ? !!p.left : !!marks && markOf(marks, { emails: [email] })?.state === 'gone'; };
/** De estas direcciones, quiénes ya no trabajan ahí: por si uno les está escribiendo sin darse cuenta. */
export function useGoneAmong(list: readonly { email: string; name: string | null }[]): string[] {
  const d = useClient((s) => s.data)!, book = useCanales((s) => s.book), marks = useCanales((s) => s.marks);
  return list.flatMap((x) => (goneAt(d, book, marks, x.email) ? [first(faceById(d, personOf(book, x.email))?.name ?? x.name ?? x.email)] : []));
}
/** El aviso, con pocos nombres. */
export const goneSays = (gone: readonly string[], one: 'left.inReply' | 'left.inNew', many: 'left.inReplyMany' | 'left.inNewMany') => t(gone.length === 1 ? one : many, { names: gone.length > 3 ? `${gone.slice(0, 2).join(', ')} +${gone.length - 2}` : gone.join(', ') });
