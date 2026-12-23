import { useEffect, useReducer, type ReactNode } from 'react';
import { POLL_SECRET_MIN, pollClosed, type BootstrapDTO, type PersonDTO, type PollDTO } from '@tiecoms/contracts';
import { arrows, tabStop } from '../arrows.ts';
import { t } from '../i18n.ts';
import { Icon } from '../icons.tsx';
import { Avatar, personById } from '../ui.tsx';
import { whenLabel } from './Scheduled.tsx';
import '../social.css';

/** Se vuelve a pintar cuando llega esa hora (la encuesta se cierra sola). */
function useAt(iso: string | null) {
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const left = iso ? Date.parse(iso) - Date.now() : 0;
    if (left <= 0 || left > 86_400_000) return;
    const timer = setTimeout(tick, left + 200);
    return () => clearTimeout(timer);
  }, [iso]);
}

/** Lo que queda elegido al tocar una opción: en las de una sola, tocar la mía la quita. */
export function pickOption(poll: Pick<PollDTO, 'multiple' | 'mine'>, optionId: string): string[] {
  const mine = poll.mine ?? [], had = mine.includes(optionId);
  if (poll.multiple) return had ? mine.filter((x) => x !== optionId) : [...mine, optionId];
  return had ? [] : [optionId];
}

/**
 * Una encuesta en el chat o en una publicación anónima. Se vota de un toque y se cambia igual; las barras se mueven
 * solas cuando votan los demás. `anon`: ahí el voto siempre es secreto y no hace falta decirlo. Con `poll.hidden` (una
 * secreta sin resultado todavía) no hay barras ni cuentas: se dice cuándo sale.
 */
export function PollCard({ poll, d, canVote, onVote, anon = false, hint, foot }: {
  poll: PollDTO; d?: BootstrapDTO; canVote: boolean; onVote: (optionIds: string[]) => void; anon?: boolean;
  /** Un aviso arriba de las opciones («Vota para responder»). */ hint?: ReactNode; foot?: ReactNode;
}) {
  useAt(poll.closedAt ? null : poll.closesAt);
  const closed = pollClosed(poll), mine = poll.mine ?? [];
  const best = Math.max(0, ...poll.options.map((o) => o.votes));
  const secret = poll.secret && !anon ? t('poll.isSecret') : '';
  const how = closed ? (poll.hidden ? t(poll.voters < POLL_SECRET_MIN ? 'poll.tooFew' : 'poll.soon', { n: POLL_SECRET_MIN }) : secret)
    : [t(poll.multiple ? 'poll.many' : 'poll.one'), secret, poll.hidden ? t('poll.atClose') : ''].filter(Boolean).join(' · ');
  const count = !poll.voters ? t('poll.noVotes') : poll.voters === 1 ? t('poll.votedOne') : t('poll.voted', { n: poll.voters });
  const when = closed ? t('poll.closedAt', { when: whenLabel(poll.closedAt ?? poll.closesAt!) }) : poll.closesAt ? t('poll.closesAt', { when: whenLabel(poll.closesAt) }) : '';
  return (
    <div className={`poll ${closed ? 'is-closed' : ''}`} role="group" aria-label={`${t('poll.new')}: ${poll.question}`}>
      {!anon && <div className="poll-q">{poll.question}</div>}
      {how && <div className="poll-how">{secret && <Icon name="lock" size={12} />}<span>{how}</span></div>}
      {hint}
      {/* Con las flechas se recorre sin votar: aquí escoger una opción ya es votar por ella. */}
      <div className="poll-list" role={poll.multiple ? 'group' : 'radiogroup'} aria-label={poll.question} onKeyDown={poll.multiple ? undefined : (e) => arrows(e, false)}>
        {poll.options.map((o) => {
          const on = mine.includes(o.id), share = poll.voters ? o.votes / poll.voters : 0, top = closed && best > 0 && o.votes === best;
          const faces = (o.voterIds ?? []).slice(-3).map((id) => d && personById(d, id)).filter((p): p is PersonDTO => !!p);
          const votes = poll.hidden ? '' : `, ${t(o.votes === 1 ? 'poll.votesOne' : 'poll.votesMany', { n: o.votes })}`;
          return (
            <button key={o.id} type="button" role={poll.multiple ? 'checkbox' : 'radio'} aria-checked={on} tabIndex={poll.multiple ? 0 : tabStop(poll.options.map((x) => x.id), mine[0], o.id)} aria-label={`${o.text}${votes}${top ? `, ${t('poll.best')}` : ''}`}
              className={`poll-opt ${on ? 'is-on' : ''} ${top ? 'is-top' : ''} ${poll.multiple ? 'is-many' : ''}`} disabled={closed || !canVote} onClick={() => onVote(pickOption(poll, o.id))}>
              <span className="poll-fill" style={{ transform: `scaleX(${share})` }} aria-hidden />
              <span className="poll-mark" aria-hidden>{on && <Icon name="check" size={13} />}</span>
              <span className="poll-text">{o.text}</span>
              {faces.length > 0 && <span className="poll-faces" aria-hidden>{faces.map((p) => <Avatar key={p.id} person={p} org={null} size={20} />)}</span>}
              <span className="poll-n" aria-hidden>{o.votes || ''}</span>
            </button>
          );
        })}
      </div>
      <div className="poll-foot"><span className="grow">{[count, when].filter(Boolean).join(' · ')}</span>{foot}</div>
    </div>
  );
}
