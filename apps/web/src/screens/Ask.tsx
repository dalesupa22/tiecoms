import { useEffect, useRef, useState } from 'react';
import { askMine, type AskInput, type AskKind, type BootstrapDTO, type ConversationDTO, type MessageDTO, type PendingAskDTO } from '@tiecoms/contracts';
import { client } from '../app-client.ts';
import { askStatus, owedIn } from '../asks.ts';
import { errorText, t, type Key } from '../i18n.ts';
import { Icon } from '../icons.tsx';
import { openAsk, openAskPeople, openCannot } from '../later.tsx';
import { openMenuAbove, toast } from '../menu.tsx';
import { oneLinePoll, personById, timeLabel } from '../ui.tsx';
import { sleepingNow } from './Sleep.tsx';
import '../social.css';

const first = (d: BootstrapDTO, id: string | null) => personById(d, id)?.name.split(' ')[0] ?? t('chat.formerParticipant');
const fail = (e: unknown) => toast(errorText(e));

/** Un anillo que se llena con lo que ya confirmaron o contestaron. */
const Ring = ({ part }: { part: number }) => <span className="ask-ring" style={{ '--p': `${Math.round(part * 100)}%` } as React.CSSProperties} aria-hidden />;

/**
 * Bajo un mensaje que pide algo. A quien se lo piden, los botones para cumplir; a los demás, cómo va («2 de 5»), y al
 * tocarlo, quién falta. Mientras el mensaje se envía ya ocupa su renglón: al llegar no se mueve nada.
 */
export function AskLine({ d, m, group, onReply, sending }: { d: BootstrapDTO; m: MessageDTO; group: boolean; onReply: (m: MessageDTO) => void; sending?: AskKind }) {
  const [busy, setBusy] = useState(false);
  if (sending) return <div className="ask-line"><span className="ask-chip"><Ring part={0} />{t(`ask.asks.${sending}`)}</span></div>;
  const ask = m.ask;
  if (!ask) return null;
  const mine = m.authorId === d.me.id ? null : ask.mine !== undefined ? ask.mine : askMine(ask, m.authorId, d.me.id);
  const direct = ask.total === 1, person = direct ? ask.people?.[0] : undefined;
  // En un grupo hay que decir a quién se le pidió; entre dos personas sobra.
  const s = askStatus(ask, group && person ? first(d, person.userId) : undefined);
  const detail = () => openAsk(m);
  const confirm = () => { setBusy(true); navigator.vibrate?.(10); client.confirmAsk(m).catch(fail).finally(() => setBusy(false)); };
  if (mine === 'pending' && !ask.withdrawnAt) return (
    <div className="ask-line is-owed">
      {ask.kind === 'receipt'
        ? <button type="button" className="btn accent small" disabled={busy} onClick={confirm}><Icon name="check" size={16} />{t('ask.confirm')}</button>
        : <>
          {!m.poll && <button type="button" className="btn accent small" onClick={() => onReply(m)}><Icon name="reply" size={16} />{t('ask.reply')}</button>}
          <button type="button" className="btn ghost small" onClick={() => openCannot(m, first(d, m.authorId))}>{t('ask.cannot')}</button>
        </>}
      {!direct && <button type="button" className="ask-chip" onClick={detail}><Ring part={ask.done / ask.total} />{t(s.key, s.params)}</button>}
    </div>
  );
  // Lo que hice yo pesa más que la cuenta del grupo.
  const own: Key | null = mine === 'done' ? `ask.you.${ask.kind}` : mine === 'declined' ? 'ask.you.declined' : null;
  const done = own ? mine === 'done' : s.mood === 'done';
  return (
    <div className="ask-line">
      <button type="button" className={`ask-chip ${done ? 'is-done' : ''} ${!own && s.mood === 'off' ? 'is-off' : ''}`} onClick={detail} title={t(`ask.title.${ask.kind}`)}>
        {done ? <Icon name="checks" size={15} /> : <Ring part={ask.done / ask.total} />}
        {own ? t(own) : t(s.key, s.params)}
        {!own && person?.doneAt && <span className="ask-when">{timeLabel(person.doneAt)}</span>}
        {!own && s.more && <span className="ask-when">· {t(s.more.key, s.more.params)}</span>}
        {own && !direct && <span className="ask-when">· {t('ask.bar.of', { i: ask.done, n: ask.total })}</span>}
      </button>
    </div>
  );
}

/**
 * Lo que debo en este chat, justo encima de donde escribo. Con una pregunta pendiente, lo que escriba sale como la
 * respuesta; con un «Recibido» pendiente, un toque. `nudge` cambia cuando intenté enviar sin confirmar.
 */
export function OwedBar({ d, conv, to, nudge, onJump }: { d: BootstrapDTO; conv: ConversationDTO; to: PendingAskDTO | null; nudge: number; onJump: (seq: number) => void }) {
  const asks = owedIn(conv), box = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!nudge || !box.current || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    box.current.animate([0, -7, 6, -4, 2, 0].map((x) => ({ transform: `translateX(${x}px)` })), { duration: 340, easing: 'ease-out' });
  }, [nudge]);
  if (!asks.length) return null;
  const receipts = asks.filter((a) => a.kind === 'receipt'), answers = asks.filter((a) => a.kind === 'answer');
  const answer = to?.kind === 'answer' ? to : answers[0], receipt = receipts[0];
  const confirm = () => {
    setBusy(true); navigator.vibrate?.(10);
    (receipts.length > 1 ? client.confirmAsks(conv.id) : client.confirmAsk({ id: receipt!.messageId, conversationId: conv.id })).then(() => toast(t('ask.confirmed'))).catch(fail).finally(() => setBusy(false));
  };
  return (
    <div className="owed" ref={box} role="status">
      {receipt && (
        <div className="owed-row">
          <span className="owed-ico" aria-hidden><Icon name="checks" size={17} /></span>
          <button type="button" className="owed-text" title={t('ask.see')} onClick={() => onJump(receipt.seq)}>
            <b>{receipts.length > 1 ? t('ask.bar.receipts', { n: receipts.length }) : t('ask.bar.receipt', { name: first(d, receipt.authorId) })}</b>
            <span>{receipt.excerpt}</span>
          </button>
          <button type="button" className="btn accent small" disabled={busy} onClick={confirm}><Icon name="check" size={16} />{receipts.length > 1 ? t('ask.receivedAll', { n: receipts.length }) : t('ask.received')}</button>
        </div>
      )}
      {answer && (
        <div className="owed-row">
          <span className="owed-ico" aria-hidden><Icon name={answer.poll ? 'poll' : 'reply'} size={17} /></span>
          <button type="button" className="owed-text" title={t('ask.see')} onClick={() => onJump(answer.seq)}>
            <b>{t(answer.poll ? 'ask.bar.vote' : 'ask.bar.answer', { name: first(d, answer.authorId) })}{answers.length > 1 && <i>{t('ask.bar.of', { i: answers.indexOf(answer) + 1, n: answers.length })}</i>}</b>
            <span>{oneLinePoll(answer.excerpt).replace(/^📊 /, '')}</span>
          </button>
          {answer.poll
            ? <button type="button" className="btn accent small" onClick={() => onJump(answer.seq)}>{t('ask.toVote')}</button>
            : <button type="button" className="btn ghost small" onClick={() => openCannot({ id: answer.messageId, conversationId: conv.id }, first(d, answer.authorId))}>{t('ask.cannot')}</button>}
        </div>
      )}
    </div>
  );
}

/** Qué estoy pidiendo con lo que voy a enviar, y a quién. Se cambia o se quita aquí mismo. */
export function AskBar({ d, conv, ask, always, kinds, onChange }: { d: BootstrapDTO; conv: ConversationDTO; ask: AskInput; always: boolean; kinds: AskKind[]; onChange: (ask: AskInput | null) => void }) {
  const group = conv.kind !== 'direct', other = group ? null : personById(d, conv.memberIds.find((id) => id !== d.me.id) ?? null);
  const who = !group ? '' : !ask.userIds ? t('ask.toAll') : ask.userIds.length === 1 ? t('ask.toOne', { name: first(d, ask.userIds[0]!) }) : t('ask.toMany', { n: ask.userIds.length });
  const kindsMenu = (el: HTMLElement) => {
    openMenuAbove(el, [
      ...kinds.map((k) => ({ label: t(k === 'receipt' ? (group ? 'ask.receipt' : 'ask.receiptOne') : 'ask.answer'), icon: k === 'receipt' ? '✔✔' : '↩', hint: ask.kind === k ? '✓' : undefined, onSelect: () => onChange({ kind: k, userIds: ask.userIds }) })),
      { divider: true },
      ...alwaysItems(conv, ask.kind),
      { label: t('ask.off'), icon: '✕', onSelect: () => onChange(null) },
    ]);
  };
  return (
    <div className={`ask-bar is-${ask.kind}`} role="status">
      <button type="button" className="ask-pill" title={t('ask.change')} aria-haspopup="menu" onClick={(e) => kindsMenu(e.currentTarget)}>
        <Icon name={ask.kind === 'receipt' ? 'checks' : 'reply'} size={15} />{t(ask.kind === 'receipt' ? 'ask.onReceipt' : 'ask.onAnswer')}{always && <i>· {t('ask.always')}</i>}<Icon name="down" size={13} />
      </button>
      {group && <button type="button" className="ask-pill is-who" aria-haspopup="dialog" onClick={() => openAskPeople(conv.id, ask.userIds ?? null, (userIds) => onChange({ kind: ask.kind, userIds: userIds ?? undefined }))}>{who}<Icon name="down" size={13} /></button>}
      <span className="ask-why">{sleepingNow(other?.sleep) ? t('ask.sleeping', { name: other!.name.split(' ')[0]! }) : t(ask.kind === 'receipt' ? 'ask.receiptHint' : 'ask.answerHint')}</span>
      <button type="button" className="icon-btn" aria-label={t('ask.off')} title={t('ask.off')} onClick={() => onChange(null)}><Icon name="close" size={16} /></button>
    </div>
  );
}

/** «Pedirlo siempre»: en este chat, cada mensaje mío sale pidiendo lo mismo. */
export function alwaysItems(conv: ConversationDTO, kind: AskKind) {
  const on = conv.alwaysAsk === kind;
  return [{ label: t(on ? 'ask.alwaysStop' : 'ask.alwaysStart'), icon: on ? '⤺' : '⟳', onSelect: () => void client.setConversationPrefs(conv.id, { alwaysAsk: on ? null : kind }).catch(fail) }];
}
