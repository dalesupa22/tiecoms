/**
 * Quiénes están en un hilo de correo (CH140, docs/CORREO.md › Quiénes están): por empresa, qué hace cada quien y si lleva la conversación
 * o solo va en copia. Y a quiénes les llegó uno de sus correos.
 * - Un toque en alguien abre su ficha, esté o no en chaggu; «Toda su gente», a todos con los que se habla de esa empresa.
 * - Sale del hilo que ya se leyó: aquí no se le pide nada más al correo, y solo lo ve quien mira.
 */
import { useEffect, useMemo, type ReactNode } from 'react';
import { isDesk, isRobot, type BootstrapDTO, type MailAddressDTO, type MailThreadFullDTO } from '@tiecoms/contracts';
import { openCard } from '../actions.tsx';
import { useClient } from '../app-client.ts';
import { loadBook, loadThread, partOf, personOf, sidesOf, threadKey, useCanales, useReal, type Attendee, type Part, type ThreadRef } from '../canales.ts';
import { t } from '../i18n.ts';
import { Icon } from '../icons.tsx';
import { openMailPerson } from '../later.tsx';
import { ChagguIcon } from '../mail-bits.tsx';
import { Avatar, Modal, faceById } from '../ui.tsx';
import { Oops, factsOf, iWrote, movedText, openTheirPeople, stranger } from './Canales.tsx';
import { Section, Some } from './Info.tsx';

/** Cuántos salen de una vez por empresa: en un correo masivo van cien. */
const MANY = 12;
const isAuto = (p: Attendee) => p.emails.every(isRobot);
/** Primero quien lleva la conversación; después, quien solo ha estado en copia, y de últimos los que solo están en un aparte. */
const byPart = (a: Part, b: Part) => Number(a.apart) - Number(b.apart) || (b.last ?? '').localeCompare(a.last ?? '') || Number(a.copied) - Number(b.copied);
/** Qué hace: lo que dice en chaggu o, si no está, su firma. El buzón de una empresa no es de nadie en particular. */
const roleOf = (d: BootstrapDTO, p: Attendee, sign: Part['sign']) => { const x = faceById(d, p.personId); return x?.title ?? x?.area ?? sign?.role ?? (!x && p.emails.every((email) => isDesk({ email, name: p.name })) ? t('ch.desk') : null); };

function Someone({ face, name, here, lines, warn, onOpen }: { face: ReactNode; name: string; /** Está en chaggu. */ here?: boolean; lines: readonly (string | null | undefined)[]; /** Algo para mirar dos veces. */ warn?: string | null; onOpen?: () => void }) {
  const body = <>{face}<span className="grow"><span className="ch-one"><b className="ellipsis">{name}</b>{here && <span title={t('pp.known')}><ChagguIcon size={14} /></span>}</span>{lines.filter(Boolean).map((x) => <span key={x} className="info-value">{x}</span>)}{warn && <span className="ch-moved">{warn}</span>}</span></>;
  return onOpen ? <button type="button" className="info-line" title={t('pp.profile', { name })} onClick={onOpen}>{body}<Icon name="down" size={16} /></button> : <div className="info-line">{body}</div>;
}
const faceOf = (d: BootstrapDTO, p: Pick<Attendee, 'name' | 'emails' | 'personId'>) => <Avatar person={faceById(d, p.personId) ?? stranger(p.name, p.emails.at(-1)!)} org={null} size={38} />;

export const openAttendees = (r: ThreadRef) => openCard((close) => <Modal title={t('ch.whoHere')} onClose={close} className="card-modal"><Attendees r={r} /></Modal>);
export function Attendees({ r: given }: { r: ThreadRef }) {
  const r = useReal(given), one = useCanales((s) => s.threads[threadKey(r)]), th = one?.data, book = useCanales((s) => s.book), d = useClient((s) => s.data)!;
  useEffect(() => { void loadBook(); void loadThread(r); }, [threadKey(r)]);
  const sides = useMemo(() => (th ? sidesOf(d, book, th).map((s) => ({ ...s, list: s.list.filter((p) => !isAuto(p)).map((p) => ({ p, part: partOf(th, p.emails) })).sort((a, b) => byPart(a.part, b.part)) })) : []), [d.people, d.organizations, book, th]);
  if (!th) return one?.error ? <Oops error={one.error} retry={() => void loadThread(r, true)} /> : <p className="ch-sys" role="status">{t('ch.load')}</p>;
  const robots = sidesOf(d, book, th).flatMap((s) => s.list.filter(isAuto));
  return (
    <div className="info ch-people">
      {sides.filter((s) => s.mine || s.list.length).map((s) => (
        <Section key={s.key ?? (s.mine ? 'me' : 'none')} title={[s.name || t(s.mine ? 'pp.ours' : 'pp.noFirm'), ...(s.ends.length > 1 ? s.ends : [])].join(' ')} n={s.list.length + Number(s.mine) > 1 ? s.list.length + Number(s.mine) : undefined} action={s.key && <button type="button" className="link-btn" title={t('pp.title', { name: s.name })} onClick={() => openTheirPeople(s.key!)}>{t('ch.allTheirs')}</button>}>
          {s.mine && <Someone face={<Avatar person={faceById(d, d.me.id)} org={null} size={38} />} name={t('ch.youSaid')} lines={[iWrote(th)]} />}
          <Some list={s.list} n={MANY}>{({ p, part }) => <Someone key={p.key} face={faceOf(d, p)} name={p.name} here={!!p.personId} lines={[roleOf(d, p, part.sign), factsOf(th, part).join(' · ')]} warn={s.mine ? null : movedText(part)} onOpen={() => openMailPerson({ email: p.emails.at(-1)!, name: p.name }, r)} />}</Some>
        </Section>
      ))}
      {robots.length > 0 && <Section title={t('ch.robots')} n={robots.length > 1 ? robots.length : undefined}><Some list={robots} n={MANY}>{(p) => <Someone key={p.key} face={<span className="ch-group-ico is-big"><Icon name="mail" size={18} /></span>} name={p.name} lines={[p.name === p.emails[0] ? null : p.emails.join(', ')]} />}</Some></Section>}
    </div>
  );
}

/** A quiénes les llegó uno de los correos: antes de contestar algo delicado, uno quiere saber quién lo leyó. */
export const openRecipients = (r: ThreadRef, id: string) => openCard((close) => <Modal title={t('ch.whoGot')} onClose={close} className="card-modal"><Recipients r={r} id={id} /></Modal>);
export function Recipients({ r, id }: { r: ThreadRef; id: string }) {
  const d = useClient((s) => s.data)!, th = useCanales((s) => s.threads[threadKey(r)]?.data), book = useCanales((s) => s.book), i = th?.items.find((x) => x.id === id);
  if (!th || !i) return <p className="ch-sys">{t('ch.whoGotNone')}</p>;
  return (
    <div className="info ch-people">
      <Got d={d} th={th} book={book} r={r} title={t('mail.meta.from')} list={[i.from]} me={i.mine ? [i.from.email] : []} />
      <Got d={d} th={th} book={book} r={r} title={t('ch.mailTo')} list={i.to} />
      <Got d={d} th={th} book={book} r={r} title={t('ch.gotCc')} list={i.cc} />
      {/* Lo sé solo de los míos. Nadie más ve a quién va oculto. */}
      {!!i.bcc?.length && <Got d={d} th={th} book={book} r={r} title={t('ch.gotBcc')} list={i.bcc} me={[]} />}
    </div>
  );
}
function Got({ d, th, book, r, title, list, me }: { d: BootstrapDTO; th: MailThreadFullDTO; book: Parameters<typeof personOf>[0]; r: ThreadRef; title: string; list: readonly MailAddressDTO[]; /** Cuáles son mías. Sin decirlo, las que el hilo no cuenta como de alguien más. */ me?: readonly string[] }) {
  if (!list.length) return null;
  const others = new Set(th.people.map((p) => p.email)), mine = (p: MailAddressDTO) => (me ? me.includes(p.email) : !others.has(p.email));
  return (
    <Section title={title} n={list.length > 1 ? list.length : undefined}>
      <Some list={list} n={MANY}>{(p) => { const x = faceById(d, personOf(book, p.email)), name = mine(p) ? t('ch.youSaid') : x?.name ?? (p.name || p.email); return (
        <Someone key={p.email} face={mine(p) ? <Avatar person={faceById(d, d.me.id)} org={null} size={38} /> : faceOf(d, { name, emails: [p.email], personId: x?.id })} name={name} here={!!x && !mine(p)} lines={[name === p.email ? null : p.email]} onOpen={mine(p) || isRobot(p.email) ? undefined : () => openMailPerson(p, r)} />); }}</Some>
    </Section>
  );
}
