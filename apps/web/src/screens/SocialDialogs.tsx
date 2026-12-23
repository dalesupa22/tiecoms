import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode, type RefObject } from 'react';
import { ASK_PEOPLE_MAX, MENTIONS_MAX, POLL_MAX_OPTIONS, POLL_SECRET_MIN, askMine, type AskDTO, type AskInput, type AskPersonDTO, type AskProofDTO, type MessageDTO, type PersonDTO, type PollDTO, type PollInput } from '@tiecoms/contracts';
import { client, useClient } from '../app-client.ts';
import { onYes } from '../asking.tsx';
import { openCard, openDialog } from '../actions.tsx';
import { prefill } from '../drafts.ts';
import { errorText, t, type Key } from '../i18n.ts';
import { Icon } from '../icons.tsx';
import { copyText, openMenuAt, saveText, toast } from '../menu.tsx';
import { proofHtml, proofText, proofView } from '../proof.ts';
import { navigate } from '../router.ts';
import { Avatar, Modal, orgById, personById, timeLabel } from '../ui.tsx';
import { openPerson } from './Info.tsx';
import { scheduleMenu, whenLabel } from './Scheduled.tsx';
import '../social.css';

const fail = (e: unknown) => toast(errorText(e));
type MsgRef = Pick<MessageDTO, 'id' | 'conversationId'>;
/** El mensaje como está ahora mismo en este dispositivo: el diálogo se mueve solo cuando alguien contesta. */
const useMessage = (m: MsgRef) => useClient((s) => s.conversations[m.conversationId]?.messages.find((x) => x.id === m.id));

// ---------- Nueva encuesta ----------
/** Lo escrito en la lista, sin vacías, y si hay dos iguales. */
export function readOptions(options: readonly string[]) {
  const written = options.map((o) => o.trim()).filter(Boolean);
  return { written, repeated: new Set(written.map((o) => o.toLowerCase())).size !== written.length };
}
type OptionBox = RefObject<HTMLDivElement | null>;
/** Al instante, dentro de la misma tecla: si espera, el celular esconde el teclado y se pierden letras. */
export const focusOption = (box: OptionBox, i: number) => box.current?.querySelectorAll('input')[i]?.focus();
/** Renglones que crecen solos: al escribir en el último aparece otro, así que no hay que buscar «Agregar». */
export function OptionList({ box, options, onChange, label, hint, mark, multiple = false, min = 2, max = POLL_MAX_OPTIONS, length = 120 }: {
  box: OptionBox; options: string[]; onChange: (options: string[]) => void; label: string; hint: (n: number) => string; mark?: ReactNode; multiple?: boolean; min?: number; max?: number; length?: number;
}) {
  const set = (i: number, text: string) => {
    const next = options.map((o, n) => (n === i ? text : o));
    onChange(next.length < max && next.at(-1)!.trim() ? [...next, ''] : next);
  };
  const drop = (i: number) => onChange(options.filter((_, n) => n !== i));
  return (
    <div className="poll-edit" ref={box} role="group" aria-label={label}>
      {options.map((o, i) => (
        <div key={i} className="poll-edit-row">
          {mark ?? <span className={`poll-mark ${multiple ? 'is-many' : ''}`} aria-hidden />}
          <input className="input" maxLength={length} value={o} placeholder={hint(i + 1)} aria-label={hint(i + 1)} onChange={(e) => set(i, e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && i < options.length - 1) { e.preventDefault(); focusOption(box, i + 1); }
              if (e.key === 'Backspace' && !o && options.length > min) { e.preventDefault(); focusOption(box, Math.max(0, i - 1)); drop(i); }
            }} />
          {options.length > min && !!o && <button type="button" className="icon-btn" aria-label={t('poll.removeOption')} title={t('poll.removeOption')} onClick={() => drop(i)}><Icon name="close" size={16} /></button>}
        </div>
      ))}
    </div>
  );
}

/** `people`: cuántas personas hay en el chat. Con menos de POLL_SECRET_MIN una secreta nunca mostraría su resultado. */
function PollDialog({ canAsk, people, onSend, onClose }: { canAsk: boolean; people: number; onSend: (poll: PollInput, ask?: AskInput) => void; onClose: () => void }) {
  const [question, setQuestion] = useState('');
  const [options, setOptions] = useState(['', '']);
  const [multiple, setMultiple] = useState(false);
  const [secret, setSecret] = useState(false);
  const [must, setMust] = useState(false);
  const [closesAt, setClosesAt] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const { written, repeated } = readOptions(options);
  const past = !!closesAt && Date.parse(closesAt) < Date.now() + 60_000;
  const ready = !!question.trim() && written.length >= 2 && !repeated && !past;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    onSend({ question: question.trim(), options: written, multiple, secret, closesAt }, must ? { kind: 'answer' } : undefined);
    onClose();
  };
  return (
    <Modal title={t('poll.newTitle')} onClose={onClose} className="poll-modal">
      <form className="poll-form" onSubmit={submit}>
        <textarea className="input poll-question" rows={2} autoFocus maxLength={300} value={question} placeholder={t('poll.questionHint')} aria-label={t('poll.question')}
          onChange={(e) => setQuestion(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); focusOption(list, 0); } }} />
        <OptionList box={list} options={options} onChange={setOptions} label={t('poll.options')} hint={(n) => t('poll.option', { n })} multiple={multiple} />
        {repeated && <div className="error small" role="alert">{t('poll.repeated')}</div>}
        <div className="info-box">
          <Toggle label={t('poll.multiple')} on={multiple} set={setMultiple} />
          <Toggle label={t('poll.secret')} hint={t(people < POLL_SECRET_MIN ? 'poll.secretFew' : 'poll.secretHint', { n: POLL_SECRET_MIN })} on={secret} set={setSecret} disabled={people < POLL_SECRET_MIN} />
          {canAsk && <Toggle label={t('poll.must')} hint={t('poll.mustHint')} on={must} set={setMust} />}
          <button type="button" className="info-line" aria-haspopup="menu" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); openMenuAt(r.right - 260, r.top - 8, [{ label: t('poll.never'), icon: '○', onSelect: () => setClosesAt(null) }, ...scheduleMenu((at) => setClosesAt(at.toISOString()))]); }}>
            <span className="grow"><span className="info-label">{t('poll.closes')}</span><span className="info-value">{past ? t('poll.closesPast') : closesAt ? whenLabel(closesAt) : t('poll.never')}</span></span><Icon name="down" size={16} />
          </button>
        </div>
        <button className="btn accent poll-send" disabled={!ready}>{t('poll.send')}</button>
      </form>
    </Modal>
  );
}
export function Toggle({ label, hint, on, set, disabled }: { label: string; hint?: string; on: boolean; set: (on: boolean) => void; disabled?: boolean }) {
  return (
    <label className={`info-line toggle-line ${disabled ? 'is-off' : ''}`}>
      <span className="grow"><span className="info-label">{label}</span>{hint && <span className="info-value">{hint}</span>}</span>
      <button type="button" className="switch" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => set(!on)} />
    </label>
  );
}
export const openNewPoll = (o: { canAsk: boolean; people: number; onSend: (poll: PollInput, ask?: AskInput) => void }) => openDialog((close) => <PollDialog {...o} onClose={close} />);

// ---------- Quién votó qué ----------
function VotesDialog({ m, onClose }: { m: MessageDTO; onClose: () => void }) {
  const d = useClient((s) => s.data)!;
  const live = useMessage(m)?.poll ?? m.poll!;
  // Con más de 60 votos el mensaje no trae los nombres: se piden aparte.
  const [full, setFull] = useState<PollDTO | null>(null);
  const named = live.options.some((o) => o.voterIds);
  useEffect(() => { if (!named && live.voters) client.pollVotes(m.id).then(setFull).catch(fail); }, [m.id, named, live.voters]);
  const poll = named ? live : full ?? live;
  return (
    <Modal title={t('poll.votes')} onClose={onClose} className="card-modal">
      <div className="ask-quote">{poll.question}</div>
      <div className="info">
        {poll.options.map((o) => (
          <section key={o.id} className="info-sec">
            <div className="info-sec-head"><h4>{o.text} <span>{o.votes}</span></h4></div>
            <div className="info-box">{o.voterIds?.length ? o.voterIds.map((id) => <PersonLine key={id} p={personById(d, id)} conversationId={m.conversationId} />) : <div className="info-none">{o.votes ? '…' : t('poll.nobody')}</div>}</div>
          </section>
        ))}
      </div>
    </Modal>
  );
}
export const openPollVotes = (m: MessageDTO) => openCard((close) => <VotesDialog m={m} onClose={close} />);

function PersonLine({ p, conversationId, note, when, onClick }: { p: PersonDTO | null; conversationId: string; note?: string; when?: string | null; onClick?: () => void }) {
  const d = useClient((s) => s.data)!;
  const org = orgById(d, p?.orgId);
  return (
    <button type="button" className="info-line ask-person" onClick={onClick ?? (() => p && openPerson(p, conversationId))}>
      <Avatar person={p} org={org} size={34} />
      <span className="grow"><span className="info-label ellipsis">{p ? p.id === d.me.id ? `${p.name} ${t('common.you')}` : p.name : t('chat.formerParticipant')}</span><span className="info-value">{[note, note ? '' : org?.name].filter(Boolean).join('')}</span></span>
      {when && <span className="ask-time">{timeLabel(when)}</span>}
    </button>
  );
}

// ---------- Quién confirmó o contestó ----------
function AskDialog({ m, onClose }: { m: MessageDTO; onClose: () => void }) {
  const d = useClient((s) => s.data)!;
  const now = useMessage(m) ?? m, live = now.ask;
  const conv = d.conversations.find((c) => c.id === m.conversationId);
  const [full, setFull] = useState<AskDTO | null>(null);
  // Cada vez que alguien lo ve o contesta cambia el resumen del mensaje: se vuelve a pedir el detalle.
  useEffect(() => { let on = true; client.askDetail(m.id).then((a) => { if (on) setFull(a); }).catch(() => {}); return () => { on = false; }; }, [m.id, live?.done, live?.declined, live?.seen, live?.withdrawnAt]);
  const ask = full ?? live;
  if (!ask) return null;
  const owner = m.authorId === d.me.id, manage = owner || !!conv?.canManage, people = ask.people ?? [];
  const mine = owner ? null : askMine(ask, m.authorId, d.me.id);
  // Quién lo vio solo lo sabe quien lo pidió o administra, y donde se escribe en anónimo no lo sabe nadie.
  const left = people.filter((p) => !p.doneAt), seen = manage && !ask.seenHidden;
  const groups: { key: Key; list: AskPersonDTO[] }[] = [
    { key: `ask.g.done.${ask.kind}`, list: people.filter((p) => p.doneAt && p.how !== 'declined') },
    { key: 'ask.g.declined', list: people.filter((p) => p.how === 'declined') },
    { key: 'ask.g.seen', list: seen ? left.filter((p) => p.seenAt) : [] },
    { key: 'ask.g.unseen', list: seen ? left.filter((p) => !p.seenAt) : [] },
    { key: ask.kind === 'receipt' ? 'proof.pending' : 'proof.pendingAnswer', list: seen ? [] : left },
  ];
  const jump = (p: AskPersonDTO) => {
    const reply = p.replyId && client.getState().conversations[m.conversationId]?.messages.find((x) => x.id === p.replyId);
    if (!reply) return undefined;
    return () => { onClose(); navigate(`/c/${m.conversationId}?m=${reply.seq}`); };
  };
  // Un mensaje no puede nombrar a todos si son muchos: se dice cuántos quedan por fuera antes de tocar el botón.
  const late = left.map((p) => personById(d, p.userId)).filter((p): p is PersonDTO => !!p), out = conv?.kind === 'direct' ? 0 : Math.max(0, late.length - MENTIONS_MAX), canRemind = owner && late.length > 0 && !ask.withdrawnAt;
  const remind = () => {
    const ids = late.slice(0, MENTIONS_MAX), group = conv?.kind !== 'direct';
    onClose(); navigate(`/c/${m.conversationId}`);
    prefill(m.conversationId, `${group ? `${ids.map((p) => `@${p.name}`).join(' ')} ` : ''}${t(`ask.remindText.${ask.kind}`)}`, group ? ids.map((p) => ({ userId: p.id, label: p.name })) : [], m);
  };
  return (
    <Modal title={t(`ask.title.${ask.kind}`)} onClose={onClose} className="card-modal">
      <div className="ask-quote">{(m.displayBody ?? m.body) || m.attachments?.[0]?.name}<span>{t('ask.sentAt', { when: whenLabel(m.createdAt) })}</span></div>
      <div className="info">
        {(manage || mine) && <div className="info-actions">
          <button type="button" className="info-action" onClick={() => openCard((close) => <ProofDialog id={m.id} onClose={close} />)}><Icon name="shield" size={20} /><span>{t('proof.open')}</span></button>
          {canRemind && <button type="button" className="info-action" onClick={remind}><Icon name="bell" size={20} /><span>{t(late.length === 1 ? 'ask.remindOne' : 'ask.remind')}</span></button>}
          {manage && left.length > 0 && !ask.withdrawnAt && <button type="button" className="info-action" onClick={() => onYes(t('ask.withdrawConfirm'), t('ask.withdraw'), () => client.withdrawAsk(m).then(() => toast(t('ask.withdrawnDone'))).catch(fail))}><Icon name="undo" size={20} /><span>{t('ask.withdraw')}</span></button>}
        </div>}
        {canRemind && out > 0 && <p className="hint ask-out">{t(out === 1 ? 'ask.remindOutOne' : 'ask.remindOut', { max: MENTIONS_MAX, n: out })}</p>}
        {groups.filter((g) => g.list.length).map((g) => (
          <section key={g.key} className="info-sec">
            <div className="info-sec-head"><h4>{t(g.key)} <span>{g.list.length}</span></h4></div>
            <div className="info-box">{g.list.map((p) => (
              <PersonLine key={p.userId} p={personById(d, p.userId)} conversationId={m.conversationId} when={p.doneAt} onClick={jump(p)}
                note={p.how === 'declined' ? p.note ? `«${p.note}»` : t('ask.how.declined') : p.how ? t(`ask.how.${p.how}`) : p.seenAt ? t('ask.seenAt', { when: whenLabel(p.seenAt) }) : undefined} />
            ))}</div>
          </section>
        ))}
      </div>
    </Modal>
  );
}
export const openAsk = (m: MessageDTO) => openCard((close) => <AskDialog m={m} onClose={close} />);

// ---------- Constancia ----------
function ProofDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const [proof, setProof] = useState<AskProofDTO | null>(null);
  useEffect(() => { client.askProof(id).then(setProof).catch((e) => { fail(e); onClose(); }); }, [id]);
  const v = useMemo(() => proof && proofView(proof), [proof]);
  return (
    <Modal title={v?.title ?? t('proof.open')} onClose={onClose} className="card-modal proof-modal">
      {!v || !proof ? <div className="info-wait" role="status" aria-label={t('common.loading')}><i /><i /></div> : <>
        <article className="proof">
          <dl>{v.lines.map((l) => <div key={l.label}><dt>{l.label}</dt><dd>{l.value}</dd></div>)}</dl>
          <blockquote>{v.text || '—'}</blockquote>
          {v.files.length > 0 && <ul>{v.files.map((f) => <li key={f}>{f}</li>)}</ul>}
          <p className="proof-hash">{t('proof.hash')}<code>{v.hash}</code></p>
          {v.withdrawn && <p>{v.withdrawn}</p>}
          <h4>{t('proof.people')}</h4>
          {v.people.map((p, i) => (
            <section key={i}><b>{p.name}</b>{p.org && <span className="muted"> · {p.org}</span>}<div className={p.ok ? 'is-ok' : 'is-no'}>{p.status}</div>
              <dl>{p.lines.map((l, n) => <div key={n}><dt>{l.label}</dt><dd>{l.mono ? <code>{l.value}</code> : l.value}</dd></div>)}</dl></section>
          ))}
          <footer><p>{v.made}</p><p>{t('proof.legal')}</p></footer>
        </article>
        <div className="modal-actions">
          <button type="button" className="btn ghost" onClick={() => void copyText(proofText(v)).then((ok) => toast(t(ok ? 'proof.copied' : 'sel.copyFailed')))}><Icon name="copy" size={16} />{t('proof.copy')}</button>
          <button type="button" className="btn primary" onClick={() => saveText(proofHtml(v), `constancia-${proof.sentAt.slice(0, 10)}-${id.slice(0, 8)}.html`, 'text/html;charset=utf-8')}><Icon name="download" size={16} />{t('proof.save')}</button>
        </div>
      </>}
    </Modal>
  );
}

// ---------- A quién se lo pido ----------
function AskPeopleDialog({ conversationId, initial, onPick, onClose }: { conversationId: string; initial: string[] | null; onPick: (ids: string[] | null) => void; onClose: () => void }) {
  const d = useClient((s) => s.data)!;
  const conv = d.conversations.find((c) => c.id === conversationId);
  const [picked, setPicked] = useState<string[] | null>(initial);
  const people = (conv?.memberIds ?? []).filter((id) => id !== d.me.id).map((id) => personById(d, id)).filter((p): p is PersonDTO => !!p && p.kind === 'human').sort((a, b) => a.name.localeCompare(b.name));
  const [q, setQ] = useState('');
  const shown = people.filter((p) => p.name.toLowerCase().includes(q.trim().toLowerCase()));
  const toggle = (id: string) => setPicked((l) => { const now = l ?? []; return now.includes(id) ? now.filter((x) => x !== id) : [...now, id]; });
  const many = (picked?.length ?? 0) > ASK_PEOPLE_MAX;
  return (
    <Modal title={t('ask.who')} onClose={onClose} className="card-modal">
      <div className="info">
        <div className="info-box">
          <button type="button" className="info-line" aria-pressed={!picked?.length} onClick={() => { onPick(null); onClose(); }}>
            <span className="info-ico" aria-hidden><Icon name="people" size={18} /></span><span className="grow"><span className="info-label">{t('ask.whoAll')}</span><span className="info-value">{t('ask.whoNow', { n: people.length })}</span></span>{!picked?.length && <span className="ask-tick"><Icon name="check" size={18} /></span>}
          </button>
        </div>
        <div className="info-box">
          {people.length > 8 && <input className="input info-find" value={q} placeholder={t('common.search')} aria-label={t('common.search')} onChange={(e) => setQ(e.target.value)} />}
          {shown.map((p) => {
            const on = !!picked?.includes(p.id);
            return <button key={p.id} type="button" className="info-line ask-person" role="checkbox" aria-checked={on} onClick={() => toggle(p.id)}>
              <Avatar person={p} org={null} size={34} /><span className="grow"><span className="info-label ellipsis">{p.name}</span><span className="info-value ellipsis">{orgById(d, p.orgId)?.name ?? ''}</span></span>
              <span className={`poll-mark is-many ${on ? 'is-on' : ''}`} aria-hidden>{on && <Icon name="check" size={13} />}</span>
            </button>;
          })}
        </div>
        {many && <div className="error small" role="alert">{t('ask.tooMany', { n: ASK_PEOPLE_MAX })}</div>}
        <button type="button" className="btn accent" disabled={many} onClick={() => { onPick(picked?.length ? picked : null); onClose(); }}>{t('ask.done')}{picked?.length ? ` · ${picked.length}` : ''}</button>
      </div>
    </Modal>
  );
}
export const openAskPeople = (conversationId: string, initial: string[] | null, onPick: (ids: string[] | null) => void) =>
  openCard((close) => <AskPeopleDialog conversationId={conversationId} initial={initial} onPick={onPick} onClose={close} />);

// ---------- No puedo responder ahora ----------
function CannotDialog({ m, name, onClose }: { m: MsgRef; name: string; onClose: () => void }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = (e: FormEvent) => { e.preventDefault(); setBusy(true); client.declineAsk(m, note).then(onClose).catch(fail).finally(() => setBusy(false)); };
  return (
    <Modal title={t('ask.cannotTitle')} onClose={onClose} className="role-modal">
      <form className="role-form" onSubmit={submit}>
        <p className="hint">{t('ask.cannotBody', { name })}</p>
        <label className="field"><span>{t('ask.cannotNote')}</span><textarea className="input" rows={2} autoFocus maxLength={300} value={note} placeholder={t('ask.cannotEx')} onChange={(e) => setNote(e.target.value)} /></label>
        <div className="modal-actions"><button type="button" className="btn ghost" onClick={onClose}>{t('common.cancel')}</button><button className="btn primary" disabled={busy}>{t('ask.cannotSend')}</button></div>
      </form>
    </Modal>
  );
}
export const openCannot = (m: MsgRef, name: string) => openDialog((close) => <CannotDialog m={m} name={name} onClose={close} />);
