import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { CreateStoreItemInput, Currency, FeePer, OrderDTO, PersonDTO, StoreDTO, StoreItemDTO, StoreKind, StorePeopleDTO, StorePersonDTO, WorkspaceDTO } from '@tiecoms/contracts';
import type { ApiRequestError } from '@tiecoms/client-core';
import { openDialog, openOver } from '../actions.tsx';
import { filterPeople, fold } from '../add-invite.ts';
import { client, useClient } from '../app-client.ts';
import { askYes, onYes } from '../asking.tsx';
import { CompanyLogo } from '../companies-ui.tsx';
import { errorText, getLang, t, tn } from '../i18n.ts';
import { Icon } from '../icons.tsx';
import { saveText, toast, type MenuItem } from '../menu.tsx';
import { navigate } from '../router.ts';
import { KIND_ICON, dayText, eventWhen, fileName, insideText, isoOf, localValue, money, moneyInput, momentText, parseMoney, peopleCsv, soldWord, stageOf, stageText } from '../store.ts';
import { Avatar, Modal, orgById, personById, timeLabel } from '../ui.tsx';
import { communityPath } from './CommunityBits.tsx';
import { IconPick, Radios, Waiting, fail, under } from './CommunityUi.tsx';
import { Toggle } from './SocialDialogs.tsx';
import { copyItem, openReceipt } from './Store.tsx';

/** Lo que ve quien administra la tienda de su comunidad (CH125): vender, saber quién pagó, recordar y validar entradas. */
/** Cuando el servidor dice que se puede igual (ya no hay cupos, pasa el tope, no está al día) se pregunta y se vuelve a intentar. null: dijo que no. */
const orForce = async <T,>(run: (force: boolean) => Promise<T>): Promise<T | null> => {
  try { return await run(false); } catch (e) {
    if (!((e as ApiRequestError).details as { canForce?: boolean } | undefined)?.canForce) throw e;
    return (await askYes(`${errorText(e).replace(/\.$/, '')}. ${t('st.forceAsk')}`, t('st.forceGo'), true)) ? run(true) : null;
  }
};
// ---------- En la tienda ----------
export function StoreAdmin({ ws, store }: { ws: WorkspaceDTO; store: StoreDTO }) {
  const waiting = store.items.filter((x) => x.stats?.waiting), n = waiting.reduce((a, x) => a + x.stats!.waiting, 0), charges = store.items.some((x) => x.price > 0);
  // Se venció la última cuota y no hay otra: quien no la pagó no tiene cómo quedar al día.
  const ends = store.items.filter((x) => x.kind === 'fee' && x.validUntil).map((x) => x.validUntil!).sort().at(-1), gap = ends && ends < localValue(new Date().toISOString()).slice(0, 10) ? ends : null;
  return (
    <div className="st-admin">
      <div className="st-admin-go">
        <button type="button" className="btn accent" onClick={() => openNewItem(ws.id)}><Icon name="plus" size={16} />{t('st.sell')}</button>
        {store.items.some((x) => x.kind === 'ticket' && x.stats?.sold) && <button type="button" className="btn" onClick={() => openCheckIn(ws.id)}><Icon name="check" size={16} />{t('st.checkIn')}</button>}
        {(store.seller || store.payWith === 'manual') && <button type="button" className="btn" onClick={() => openSeller(ws.id)}><Icon name="edit" size={16} />{t(store.payWith === 'manual' ? 'st.sellerPay' : 'st.seller')}</button>}
      </div>
      {store.payWith === 'test' && charges && <div className="cm-note"><span aria-hidden>🧪</span><span>{t('st.testAdmin')}</span></div>}
      {store.payWith === 'manual' && charges && !store.payNote && <button type="button" className="cm-note is-warn st-warn" onClick={() => openSeller(ws.id)}><Icon name="flag" size={15} /><span>{t('st.noteMissing')}</span></button>}
      {gap && <button type="button" className="cm-note is-warn st-warn" onClick={() => openItemForm(ws.id, 'fee')}><Icon name="flag" size={15} /><span>{t('st.gap', { day: dayText(gap) })}</span></button>}
      {n > 0 && <button type="button" className="anon-reports st-waiting" onClick={() => navigate(communityPath(ws.id, 'tienda', waiting[0]!.id))}><Icon name="clock" size={17} /><span className="grow">{tn(n, 'st.waitOne', 'st.waitMany')}</span><Icon name="down" size={16} /></button>}
    </div>
  );
}
/** Quién vende (lo pide la ley) y, si se paga por fuera, cómo se le paga. La primera vez sale al ponerle precio a algo. */
function SellerDialog({ id, onSaved, onClose }: { id: string; onSaved?: () => void; onClose: () => void }) {
  const d = useClient((s) => s.data)!, store = useClient((s) => s.stores[id]), ws = d.workspaces.find((w) => w.id === id), was = store?.seller, manual = store?.payWith === 'manual';
  const [x, setX] = useState(() => was ?? { name: orgById(d, ws?.owningOrgId ?? d.me.primaryOrgId)?.name ?? '', taxId: '', address: '', phone: '', email: d.me.email ?? '', returns: '' });
  const [note, setNote] = useState(store?.payNote ?? ''), [busy, setBusy] = useState(false);
  const field = (k: 'name' | 'taxId' | 'phone' | 'email' | 'address', min: number, max: number, more: { type?: string; autoComplete?: string; autoFocus?: boolean } = {}) => (
    <label className="field"><span>{t(`st.v.${k}`)}</span><input className="input" required minLength={min} maxLength={max} value={x[k]} onChange={(e) => setX({ ...x, [k]: e.target.value })} {...more} /></label>);
  const save = (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    const seller = { name: x.name.trim(), taxId: x.taxId.trim(), address: x.address.trim(), phone: x.phone.trim(), email: x.email.trim(), returns: x.returns.trim() };
    client.saveStore(id, { seller, ...(manual ? { payNote: note.trim() } : {}) }).then(() => { onClose(); if (onSaved) onSaved(); else toast(t('cm.saved')); }).catch((err) => { fail(err); setBusy(false); });
  };
  return (
    <Modal title={t(manual ? 'st.sellerPay' : 'st.seller')} onClose={onClose} className="cm-modal"><form className="cm-form" onSubmit={save}>
      <div className="cm-note"><Icon name="shield" size={15} /><span>{t('st.sellerWhy')}</span></div>
      {field('name', 2, 160, { autoComplete: 'organization', autoFocus: !x.name })}
      <div className="bd-row">{field('taxId', 4, 30, { autoFocus: !!x.name && !was })}{field('phone', 6, 40, { type: 'tel', autoComplete: 'tel' })}</div>
      {field('email', 5, 200, { type: 'email', autoComplete: 'email' })}
      {field('address', 5, 200, { autoComplete: 'street-address' })}
      <label className="field"><span>{t('st.v.returns')}</span><textarea className="input" rows={2} maxLength={600} value={x.returns} placeholder={t('st.v.returnsHint')} onChange={(e) => setX({ ...x, returns: e.target.value })} /></label>
      {manual && <><label className="field"><span>{t('st.payNoteWhat')}</span><textarea className="input" rows={4} maxLength={1000} value={note} placeholder={t('st.payNoteHint')} onChange={(e) => setNote(e.target.value)} /></label>
        <p className="st-hint">{t('st.payNoteWhy')}</p></>}
      <button className="btn accent cm-go" disabled={busy}>{busy ? t('common.wait') : t(onSaved ? 'st.sellerGo' : 'cm.save')}</button>
    </form></Modal>
  );
}
export const openSeller = (id: string) => openDialog((close) => <SellerDialog id={id} onClose={close} />);

/** En la puerta: se escribe el código y dice si puede entrar. Cada puerta es la de un evento: la entrada de otro no sirve ni se gasta. */
type Said = { tone: '' | 'is-ok' | 'is-warn' | 'is-bad'; title: string; text: string; /** Recién marcada: se puede completar o deshacer. */ just?: { order: OrderDTO; entered: number; who: string } };
function CheckInDialog({ id, itemId, onClose }: { id: string; itemId?: string; onClose: () => void }) {
  const d = useClient((s) => s.data)!, store = useClient((s) => s.stores[id]), box = useRef<HTMLInputElement>(null), [code, setCode] = useState(''), [busy, setBusy] = useState(false), [n, setN] = useState(0), [said, setSaid] = useState<Said | null>(null);
  // De entrada, el evento más cercano a este momento.
  const [events] = useState(() => { const far = (x: StoreItemDTO) => Math.abs(Date.parse(x.startsAt ?? x.createdAt) - Date.now()); return (store?.items ?? []).filter((x) => x.kind === 'ticket' && (x.stats?.sold || x.id === itemId)).sort((a, b) => far(a) - far(b)); });
  const [at, setAt] = useState(itemId ?? events[0]?.id), event = events.find((x) => x.id === at), clean = code.replace(/[^A-Z0-9]/g, '');
  const ready = () => { setBusy(false); requestAnimationFrame(() => { box.current?.focus(); box.current?.select(); }); };
  const ask = (what: string, all = false) => {
    if (busy) return;
    setBusy(true);
    client.checkIn(id, { code: what, itemId: at, all }).then(({ order: o, already, entered }) => {
      const who = personById(d, o.userId)?.name ?? t('st.orderN', { n: o.number }), inside = o.qty > 1 ? t('st.inNow', { a: o.arrived, n: o.qty }) : '';
      setSaid({ tone: already ? 'is-warn' : 'is-ok', title: already ? t('st.alreadyIn') : t('st.canEnter', { name: who }), text: [already ? `${who} · ${momentText(o.checkedInAt!)}` : o.org, inside].filter(Boolean).join(' · '), ...(already ? {} : { just: { order: o, entered, who } }) });
      setN((x) => x + entered);
      setCode('');
    }).catch((err) => setSaid({ tone: 'is-bad', title: t('st.notIn'), text: errorText(err) })).finally(ready);
  };
  const undo = ({ order: o, entered, who }: NonNullable<Said['just']>) => {
    setBusy(true);
    client.undoCheckIn(o.id, entered).then(() => { setN((x) => x - entered); setSaid({ tone: '', title: t('st.undone'), text: t('st.undoneWhy', { name: who }) }); }).catch(fail).finally(ready);
  };
  const just = said?.just, rest = just ? just.order.qty - just.order.arrived : 0;
  return (
    <Modal title={t('st.checkIn')} onClose={onClose} className="cm-modal"><form className="cm-form" onSubmit={(e) => { e.preventDefault(); if (clean.length >= 4) ask(code); }}>
      {itemId || events.length < 2 ? event && <p className="st-door"><b>{event.name}</b>{event.startsAt && <span>{eventWhen(event.startsAt, event.endsAt, true)}</span>}</p>
        : <label className="field"><span>{t('st.whichEvent')}</span><select className="input" value={at} onChange={(e) => { setAt(e.target.value); setSaid(null); setN(0); }}>{events.map((x) => <option key={x.id} value={x.id}>{x.name}{x.startsAt ? ` · ${eventWhen(x.startsAt, null, true)}` : ''}</option>)}</select></label>}
      <input ref={box} className="input st-code-in" autoFocus autoCapitalize="characters" autoComplete="off" autoCorrect="off" spellCheck={false} maxLength={40} value={code} placeholder="ABCD 2345" aria-label={t('st.code')} onChange={(e) => setCode(e.target.value.toUpperCase())} />
      <div className={`st-said ${said?.tone ?? ''}`} role="status">{said ? <><b>{said.title}</b><span>{said.text}</span></> : <span>{t('st.checkInHow')}</span>}</div>
      {just && <div className="cm-two">{rest > 0 && <button type="button" className="btn" disabled={busy} onClick={() => ask(just.order.code!, true)}>{rest === 1 ? t('st.restOne') : t('st.restMany', { n: rest })}</button>}<button type="button" className="btn" disabled={busy} onClick={() => undo(just)}>{t('common.undo')}</button></div>}
      <button className="btn accent cm-go" disabled={busy || clean.length < 4}>{busy ? t('common.wait') : t('st.check')}</button>
      {n > 0 && <p className="st-hint is-center">{tn(n, 'st.inOne', 'st.inMany')}</p>}
    </form></Modal>
  );
}
/** `itemId`: la puerta de ese evento; sin él se escoge. */
export const openCheckIn = (id: string, itemId?: string) => openDialog((close) => <CheckInDialog id={id} itemId={itemId} onClose={close} />);

// ---------- En cada cosa a la venta ----------
/** `owing`: debe la cuota. `held`: apartó algo y no lo ha pagado. `rest`: ya no cuenta (devuelta, o al día con otra). */
type Show = 'all' | 'waiting' | 'owing' | 'held' | 'paid' | 'rest';
const showOf = (x: StoreItemDTO, p: StorePersonDTO): Exclude<Show, 'all'> => {
  const s = p.order && stageOf(p.order);
  if (s === 'paid') return 'paid';
  if (s === 'sent') return 'waiting';
  return p.covered ? 'rest' : x.kind === 'fee' ? 'owing' : s === 'due' || s === 'expired' ? 'held' : 'rest';
};
export function ItemAdmin({ ws, store, x }: { ws: WorkspaceDTO; store: StoreDTO; x: StoreItemDTO }) {
  const d = useClient((s) => s.data)!, [list, setList] = useState<StorePeopleDTO | null>(null), [show, setShow] = useState<Show>('all'), [q, setQ] = useState(''), [n, setN] = useState(60);
  // Cada compra o pago cambia la tienda; con ella se vuelve a pedir la lista.
  useEffect(() => { const stop = new AbortController(); client.storePeople(x.id, stop.signal).then(setList).catch((e) => { if (!stop.signal.aborted) fail(e); }); return () => stop.abort(); }, [x.id, store]);
  const reload = () => client.storePeople(x.id).then(setList).catch(fail), fee = x.kind === 'fee', people = list?.people ?? [];
  // Dos colegas pagaron la misma cuota: cada compra en su fila, para confirmar una y devolver la otra.
  const lines = people.flatMap((p) => [{ p, id: p.key, twice: false }, ...(p.others ?? []).map((o) => ({ p: { ...p, order: o, others: undefined }, id: o.id, twice: true }))]).map((l) => ({ ...l, state: showOf(x, l.p) }));
  const count = (k: Show) => lines.filter((l) => l.state === k).length, words = fold(q.trim()), inside = lines.reduce((a, l) => a + (l.state === 'paid' ? l.p.order!.arrived : 0), 0);
  const rows = lines.filter(({ p, state }) => (show === 'all' || state === show) && (!words || fold(`${p.name} ${p.org ?? ''} ${p.order?.number ?? ''} ${(p.order && personById(d, p.order.userId)?.name) ?? ''}`).includes(words))).sort((a, b) => Number(b.state === 'waiting') - Number(a.state === 'waiting'));
  const remind = (keys?: string[]) => client.remindFee(x.id, keys).then((r) => { toast(r.length ? tn(r.length, 'st.remindedOne', 'st.remindedMany') : t('st.remindedNone')); void reload(); }).catch(fail);
  const archive = () => onYes(t(lines.some((l) => l.p.order && stageOf(l.p.order) === 'due') ? 'st.archiveHeld' : 'st.archiveAsk', { name: x.name }), t('st.archive'), () => client.updateStoreItem(ws.id, x.id, { archived: true }).then(() => navigate(communityPath(ws.id, 'tienda'), true)).catch(fail));
  const menu = (): MenuItem[] => [
    { label: t('st.edit'), icon: '✎', onSelect: () => openItemForm(ws.id, x.kind, x) },
    { label: t('anon.copyLink'), icon: '🔗', onSelect: () => copyItem(x) },
    { label: t(x.state === 'paused' ? 'st.resume' : 'st.pause'), icon: x.state === 'paused' ? '▶' : '⏸', onSelect: () => client.updateStoreItem(ws.id, x.id, { paused: x.state !== 'paused' }).then(() => toast(t(x.state === 'paused' ? 'st.resumed' : 'st.pausedDone'))).catch(fail) },
    // Lo que alguien ya pagó se pausa y no se quita: así no se pierde la lista de quién compró.
    ...(x.stats?.sold ? [] : [{ divider: true } as MenuItem, { label: t('st.archive'), icon: '🗄', danger: true, onSelect: archive } as MenuItem]),
  ];
  const download = () => saveText(peopleCsv(x, people, (id) => personById(d, id)?.name), `${fileName(x.name)}.csv`, 'text/csv;charset=utf-8');
  return (
    <section className="cm-sec st-people">
      <h2>{t(fee ? 'st.whoPaid' : x.kind === 'ticket' ? 'st.whoGoes' : 'st.whoBought')}<span className="grow" /><button type="button" className="btn small" onClick={() => openRegister(ws, x)}><Icon name="plus" size={14} />{t('st.register')}</button><button type="button" className="icon-btn" aria-label={t('common.more')} title={t('common.more')} aria-haspopup="menu" onClick={(e) => under(e.currentTarget, menu())}><Icon name="more" size={18} /></button></h2>
      {x.stats && <div className="st-sums"><div><b>{x.stats.sold}</b><span>{soldWord(x)}</span></div>{inside > 0 && <div><b>{inside}</b><span>{t('st.k.inside')}</span></div>}{fee && <div><b>{list ? list.owing : '…'}</b><span>{t(list?.owing === 1 ? 'st.k.owingOne' : 'st.k.owing')}</span></div>}{!fee && x.capacity !== null && <div><b>{x.left}</b><span>{t(x.left === 1 ? 'st.k.leftOne' : 'st.k.left')}</span></div>}{(x.price > 0 || x.stats.total > 0) && <div><b>{money(x.stats.total, x.currency)}</b><span>{t('st.k.total')}</span></div>}</div>}
      {!list ? <Waiting /> : !people.length ? <div className="cm-box info-none">{t('st.nobodyYet')}</div> : <>
        <div className="st-tools">
          <div className="saved-kinds bd-tags" role="group" aria-label={t('bd.filter')}>
            {([['all', lines.length], ['waiting', count('waiting')], ['owing', count('owing')], ['held', count('held')], ['paid', count('paid')]] as [Exclude<Show, 'rest'>, number][]).filter(([k, c]) => k === 'all' || c > 0).map(([k, c]) => <button key={k} type="button" className={show === k ? 'on' : ''} aria-pressed={show === k} onClick={() => { setShow(k); setN(60); }}>{t(`st.f.${k}`)}<i>{c}</i></button>)}
          </div>
          <button type="button" className="icon-btn" aria-label={t('st.download')} title={t('st.download')} onClick={download}><Icon name="download" size={18} /></button>
        </div>
        {lines.length > 12 && <input className="input bd-find" type="search" value={q} placeholder={t('cm.find')} aria-label={t('cm.find')} onChange={(e) => setQ(e.target.value)} />}
        {fee && x.state === 'open' && count('owing') > 0 && (show === 'all' || show === 'owing') && <button type="button" className="btn st-remind" onClick={() => void remind()}><Icon name="bell" size={16} />{t(count('owing') === 1 ? 'st.remindOne' : 'st.remindMany', { n: count('owing') })}</button>}
        {x.kind === 'ticket' && !!x.stats?.sold && <button type="button" className="btn st-remind" onClick={() => openCheckIn(ws.id, x.id)}><Icon name="check" size={16} />{t('st.checkIn')}</button>}
        <ul className="cm-box">{rows.slice(0, n).map(({ p, id, twice, state }) => <Row key={id} ws={ws} x={x} p={p} state={state} twice={twice} onRemind={() => void remind([p.key])} onChange={() => void reload()} />)}{!rows.length && <li className="info-none">{t('bd.nothing')}</li>}</ul>
        {rows.length > n && <button type="button" className="btn cm-next" onClick={() => setN(n + 60)}>{t('anon.loadMore')}</button>}
      </>}
    </section>
  );
}
function Row({ ws, x, p, state, twice, onRemind, onChange }: { ws: WorkspaceDTO; x: StoreItemDTO; p: StorePersonDTO; state: Show; twice: boolean; onRemind: () => void; onChange: () => void }) {
  const d = useClient((s) => s.data)!, person = p.userId ? personById(d, p.userId) : null, org = p.userId ? orgById(d, person?.orgId) : orgById(d, p.key), o = p.order, stage = o && stageOf(o), [busy, setBusy] = useState(false);
  const work = (job: Promise<unknown>) => { setBusy(true); job.then(onChange).catch(fail).finally(() => setBusy(false)); };
  const reminded = !!p.remindedAt && Date.now() - Date.parse(p.remindedAt) < 20 * 3_600_000, buyer = o && !p.userId ? personById(d, o.userId)?.name : null, name = buyer ?? person?.name ?? p.name;
  const many = !o || o.qty < 2 ? '' : x.kind === 'ticket' ? tn(o.qty, 'st.seatOne', 'st.seatMany') : tn(o.qty, 'st.unitOne', 'st.unitMany');
  const when = stage === 'paid' ? (o!.checkedInAt && !insideText(o!) ? t('st.enteredAt', { when: timeLabel(o!.checkedInAt) }) : timeLabel(o!.paidAt)) : stage === 'sent' ? t('st.saidAt', { when: timeLabel(o!.sentAt) }) : stage === 'due' ? (o!.expiresAt ? t('st.heldUntil', { when: momentText(o!.expiresAt) }) : '') : '';
  const about = [buyer, p.userId ? p.org : '', o ? `#${o.number}` : '', many, stage === 'paid' ? (o!.total ? money(o!.total, o!.currency) : t('st.free')) : '', when, stage !== 'paid' && stage !== 'sent' && p.remindedAt ? t('st.remindedAt', { when: timeLabel(p.remindedAt) }) : ''];
  const confirmIt = () => work(orForce((force) => client.confirmOrder(ws.id, o!.id, { force })).then((r) => { if (r) toast(t('st.confirmed', { name })); }));
  const cancel = (what: Parameters<typeof t>[0], ask: Parameters<typeof t>[0], done: Parameters<typeof t>[0]) => ({ label: t(what), icon: '✕', danger: true, onSelect: () => onYes(t(ask, { name, n: o!.number }), t(what), () => work(client.cancelOrder(ws.id, o!.id).then(() => toast(t(done))))) });
  const menu = (): MenuItem[] => [
    ...(o ? [{ label: t(stage === 'paid' || stage === 'refunded' ? 'st.receipt' : 'st.r.what'), icon: '🧾', onSelect: () => openReceipt(ws, o) }] : []),
    ...(stage === 'paid' && o!.invoice ? [{ label: t(o!.invoiceSentAt ? 'st.invoiceUndo' : 'st.invoiceDone'), icon: o!.invoiceSentAt ? '⤺' : '✓', onSelect: () => work(client.markInvoiceSent(o!.id, !o!.invoiceSentAt)) }] : []),
    // Pagó sin tocar «Ya pagué», o se le había vencido el tiempo.
    ...(stage === 'due' || stage === 'expired' ? [{ label: t('st.confirm'), icon: '💵', onSelect: confirmIt }]
      : state === 'owing' ? [{ label: t('st.register'), icon: '💵', onSelect: () => openRegister(ws, x, p.userId ?? undefined, p.userId ? undefined : p.key) }] : []),
    ...(stage === 'sent' ? [{ divider: true }, cancel('st.notCome', 'st.notComeAsk', 'st.notComeDone')] : []),
    ...(stage === 'due' || stage === 'expired' ? [{ divider: true }, cancel('st.cancelOrder', 'st.cancelAsk', 'st.dropped')] : []),
    ...(stage === 'paid' && o!.total ? [{ divider: true }, { label: t('st.refund'), icon: '↩', danger: true, onSelect: () => openRefund(ws, o!, name, onChange) }] : []),
    ...(stage === 'paid' && !o!.total && !o!.arrived ? [{ divider: true }, cancel('st.takeOff', 'st.takeOffAsk', 'st.dropped')] : []),
  ];
  const chip = stage === 'paid' ? (o!.arrived ? insideText(o!) || t('st.entered') : t('st.status.paid')) : p.covered ? t('st.covered') : stage ? stageText(stage, true) : '';
  return (
    <li className="st-row">
      {p.userId ? <Avatar person={person} org={org} size={34} /> : <CompanyLogo co={{ key: p.key, name: p.name, org: org ?? null, pending: false, people: 0 }} size={34} />}
      <span className="grow"><b className="ellipsis">{person?.name ?? p.name}</b><span className="ellipsis">{about.filter(Boolean).join(' · ')}</span></span>
      <span className="st-tags">
        {twice && <span className="st-chip is-due" title={t('st.twiceWhy')}>{t('st.twice')}</span>}
        {stage === 'paid' && o!.invoice && !o!.invoiceSentAt && <span className="st-chip is-due" title={t('st.needsInvoiceWhy')}>{t('st.needsInvoice')}</span>}
        {state === 'waiting' ? <button type="button" className="btn small accent" disabled={busy} onClick={confirmIt}>{t('st.confirm')}</button>
          : state === 'owing' && x.state === 'open' ? <button type="button" className="btn small" disabled={reminded} onClick={onRemind}>{t(reminded ? 'st.reminded' : 'ask.remindOne')}</button>
            : chip && <span className={`st-chip ${stage === 'paid' ? 'is-ok' : ''}`}>{stage === 'paid' && <Icon name="check" size={12} />}{chip}</span>}
      </span>
      {(o || state === 'owing') && <button type="button" className="icon-btn" aria-label={`${t('common.more')}: ${p.name}`} title={t('common.more')} aria-haspopup="menu" onClick={(e) => under(e.currentTarget, menu())}><Icon name="more" size={17} /></button>}
    </li>
  );
}
function RefundDialog({ ws, o, name, onDone, onClose }: { ws: WorkspaceDTO; o: OrderDTO; name: string; onDone: () => void; onClose: () => void }) {
  const [note, setNote] = useState(''), [busy, setBusy] = useState(false);
  const go = (e: FormEvent) => { e.preventDefault(); setBusy(true); client.refundOrder(ws.id, o.id, note.trim()).then(() => { toast(t('st.refunded')); onDone(); onClose(); }).catch((err) => { fail(err); setBusy(false); }); };
  return (
    <Modal title={t('st.refund')} onClose={onClose} className="cm-modal"><form className="cm-form" onSubmit={go}>
      <p className="st-ask">{t('st.refundWhat', { name, price: money(o.total, o.currency), n: o.number })}</p>
      <div className="cm-note is-warn"><Icon name="flag" size={15} /><span>{t('st.refundWhy')}</span></div>
      <label className="field"><span>{t('st.note')}</span><input className="input" maxLength={200} value={note} placeholder={t('st.refundNote')} onChange={(e) => setNote(e.target.value)} /></label>
      <button className="btn danger cm-go" disabled={busy}>{busy ? t('common.wait') : t('st.refundGo')}</button>
    </form></Modal>
  );
}
const openRefund = (ws: WorkspaceDTO, o: OrderDTO, name: string, onDone: () => void) => openDialog((close) => <RefundDialog ws={ws} o={o} name={name} onDone={onDone} onClose={close} />);

/** Pagó por fuera sin pedirlo en la app. */
function RegisterDialog({ ws, x, who, org, onClose }: { ws: WorkspaceDTO; x: StoreItemDTO; who?: string; org?: string; onClose: () => void }) {
  const d = useClient((s) => s.data)!, [picked, setPicked] = useState(who ?? null), [q, setQ] = useState(''), [qty, setQty] = useState(1), [note, setNote] = useState(''), [busy, setBusy] = useState(false);
  const people = ws.memberIds.map((id) => personById(d, id)).filter((p): p is PersonDTO => !!p && p.kind === 'human' && (!org || p.orgId === org)), p = picked ? personById(d, picked) : null;
  // Si se pasa del tope o de los cupos el servidor lo avisa y se pregunta: quien recibió la plata decide.
  const max = x.maxEach > 1 ? 50 : 1;
  const go = (e: FormEvent) => { e.preventDefault(); if (!picked) return; setBusy(true); orForce((force) => client.registerPayment(ws.id, x.id, { userId: picked, qty, note: note.trim(), force })).then((r) => { if (!r) return setBusy(false); toast(t('st.registered', { name: p?.name ?? '' })); onClose(); }).catch((err) => { fail(err); setBusy(false); }); };
  return (
    <Modal title={t('st.register')} onClose={onClose} className="cm-modal"><form className="cm-form" onSubmit={go}>
      {p ? <button type="button" className="info-line cm-solo" onClick={() => setPicked(null)}><Avatar person={p} org={orgById(d, p.orgId)} size={34} /><span className="grow"><span className="info-label ellipsis">{p.name}</span><span className="info-value ellipsis">{orgById(d, p.orgId)?.name}</span></span><Icon name="close" size={16} /></button>
        : <div className="field"><span>{t('st.whoPaidQ')}</span><div className="info-box cm-pick"><input className="input info-find" type="search" autoFocus value={q} placeholder={t('cm.find')} aria-label={t('cm.find')} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }} />
          <div className="cm-pick-list">{filterPeople(people, q, (id) => orgById(d, id)?.name).slice(0, 60).map((y) => <button key={y.id} type="button" className="info-line" onClick={() => setPicked(y.id)}><Avatar person={y} org={orgById(d, y.orgId)} size={32} /><span className="grow"><span className="info-label ellipsis">{y.name}</span><span className="info-value ellipsis">{orgById(d, y.orgId)?.name}</span></span></button>)}</div></div></div>}
      {max > 1 && <div className="st-qty"><span className="grow">{t('st.qty')}</span><button type="button" className="icon-btn" disabled={qty <= 1} aria-label={t('st.less')} onClick={() => setQty(qty - 1)}>−</button><b>{qty}</b><button type="button" className="icon-btn" disabled={qty >= max} aria-label={t('st.moreQty')} onClick={() => setQty(qty + 1)}><Icon name="plus" size={16} /></button></div>}
      <label className="field"><span>{t('st.note')}</span><input className="input" maxLength={200} value={note} placeholder={t('st.registerNote')} onChange={(e) => setNote(e.target.value)} /></label>
      {x.per === 'company' && <p className="st-hint">{t('st.registerCompany')}</p>}
      <button className="btn accent cm-go" disabled={!picked || busy}>{busy ? t('common.wait') : t('st.registerGo')}</button>
    </form></Modal>
  );
}
/** `org`: solo gente de esa empresa, que es la que falta por pagar. */
const openRegister = (ws: WorkspaceDTO, x: StoreItemDTO, who?: string, org?: string) => openDialog((close) => <RegisterDialog ws={ws} x={x} who={who} org={org} onClose={close} />);

// ---------- Vender algo o cambiarlo ----------
const ICONS: Record<StoreKind, string[]> = { fee: ['💳', '⭐', '🏅', '🤝', '🏛️', '🎓'], ticket: ['🎟️', '🎤', '🍽️', '🎓', '⚽', '🎉', '🧑‍💻'], product: ['🛍️', '📚', '👕', '☕', '🎁', '🧾', '📦'] };
/** La cuota se cobra casi siempre por año: a final de año ya es la del que viene. */
const feeYear = () => { const now = new Date(); return now.getFullYear() + (now.getMonth() >= 9 ? 1 : 0); };
function ItemForm({ id, kind, x, onClose }: { id: string; kind: StoreKind; x?: StoreItemDTO; onClose: () => void }) {
  const store = useClient((s) => s.stores[id]), year = feeYear(), hasFee = !!store?.items.some((i) => i.kind === 'fee' && i.id !== x?.id);
  useEffect(() => { if (!store) client.loadStore(id).catch(() => {}); }, [id, !store]);
  const [name, setName] = useState(x?.name ?? (kind === 'fee' ? t('st.feeName', { year }) : '')), [about, setAbout] = useState(x?.description ?? ''), [icon, setIcon] = useState(x?.icon ?? KIND_ICON[kind]);
  const [currency, setCurrency] = useState<Currency>(x?.currency ?? 'COP'), [price, setPrice] = useState(moneyInput(x?.price ?? null, x?.currency ?? 'COP')), [member, setMember] = useState(moneyInput(x?.memberPrice ?? null, x?.currency ?? 'COP'));
  const [only, setOnly] = useState(!!x?.onlyActive), [per, setPer] = useState<FeePer>(x?.per ?? 'person'), [until, setUntil] = useState(x?.validUntil ?? (kind === 'fee' ? `${year}-12-31` : ''));
  const [starts, setStarts] = useState(localValue(x?.startsAt ?? null)), [ends, setEnds] = useState(localValue(x?.endsAt ?? null)), [place, setPlace] = useState(x?.place ?? ''), [cap, setCap] = useState(x?.capacity ? String(x.capacity) : ''), [each, setEach] = useState(x?.maxEach ?? 1), [closes, setCloses] = useState(localValue(x?.closesAt ?? null));
  const [announce, setAnnounce] = useState(true), [busy, setBusy] = useState(false), [more, setMore] = useState(!!x && (x.memberPrice !== null || x.onlyActive || x.maxEach > 1 || !!x.closesAt));
  const amount = price.trim() ? parseMoney(price) : 0, special = member.trim() ? parseMoney(member) : null, tooMuch = special !== null && amount !== null && special > amount, backwards = !!starts && !!ends && ends <= starts;
  const ready = name.trim().length >= 2 && amount !== null && !tooMuch && !backwards && (kind !== 'fee' || (!!until && amount > 0)) && (kind !== 'ticket' || !!starts);
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (busy) return;
    // Lo que falta lo señala el navegador; si es un dato que no cuadra, se lleva a su aviso.
    if (!ready) return e.currentTarget.querySelector('.error')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    // Con precio por primera vez: encima se pide quién vende y, al guardarlo, esto sigue solo.
    if (amount! > 0 && store && !store.seller) openOver((close) => <SellerDialog id={id} onSaved={send} onClose={close} />);
    else send();
  };
  const send = () => {
    setBusy(true);
    const fields = {
      name: name.trim(), description: about.trim(), icon, currency, price: amount!, memberPrice: kind === 'fee' ? null : special, onlyActive: kind !== 'fee' && only, per: kind === 'fee' ? per : null, validUntil: kind === 'fee' ? until : null,
      startsAt: kind === 'ticket' ? isoOf(starts) : null, endsAt: kind === 'ticket' ? isoOf(ends) : null, place: kind === 'ticket' ? place.trim() || null : null, capacity: kind !== 'fee' && Number(cap) > 0 ? Math.floor(Number(cap)) : null, maxEach: kind === 'fee' ? 1 : each, closesAt: isoOf(closes),
    } satisfies Omit<CreateStoreItemInput, 'kind'>;
    (x ? client.updateStoreItem(id, x.id, fields).then(() => toast(t('cm.saved')))
      : client.createStoreItem(id, { kind, ...fields, announce }, getLang()).then((r) => { navigate(communityPath(id, 'tienda', r.itemId)); toast(t(announce ? 'st.madeTold' : 'st.made')); })).then(onClose).catch((err) => {
        setBusy(false);
        // Alguien abrió esto antes de que cargara la tienda: el servidor pide quién vende.
        if (((err as ApiRequestError).details as { reason?: string } | undefined)?.reason === 'need_seller') openOver((close) => <SellerDialog id={id} onSaved={send} onClose={close} />); else fail(err);
      });
  };
  const tidy = (text: string, set: (s: string) => void) => () => { const n = text.trim() ? parseMoney(text) : null; if (n !== null) set(moneyInput(n, currency)); };
  return (
    <Modal title={x ? t('st.edit') : t(`st.new.${kind}`)} onClose={onClose} className="cm-modal"><form className="cm-form" onSubmit={submit}>
      <div className="cm-look"><span className="cm-tile-ico" aria-hidden>{icon}</span><label className="field grow"><span>{t('cm.name')}</span><input className="input" autoFocus={!name} required minLength={2} maxLength={100} value={name} placeholder={t(`st.nameHint.${kind}`)} onChange={(e) => setName(e.target.value)} /></label></div>
      <IconPick label={t('cm.icon')} value={icon} options={ICONS[kind]} onChange={(v) => setIcon(v ?? KIND_ICON[kind])} />
      {kind === 'fee' && !x?.stats?.sold && <div className="field"><span>{t('st.whoPays')}</span><Radios label={t('st.whoPays')} value={per} onChange={setPer} options={[{ key: 'person', icon: 'person', label: t('st.perPerson1'), hint: t('st.perPersonLong') }, { key: 'company', icon: 'people', label: t('st.perCompany1'), hint: t('st.perCompanyLong') }]} /></div>}
      {kind === 'ticket' && <><div className="bd-row"><label className="field"><span>{t('st.starts')}</span><input className="input" type="datetime-local" required value={starts} onChange={(e) => setStarts(e.target.value)} /></label><label className="field"><span>{t('st.ends')}</span><input className="input" type="datetime-local" min={starts || undefined} value={ends} onChange={(e) => setEnds(e.target.value)} /></label></div>
        {backwards && <div className="error small" role="alert">{t('st.endsFirst')}</div>}
        <label className="field"><span>{t('st.place')}</span><input className="input" maxLength={200} value={place} placeholder={t('st.placeHint')} onChange={(e) => setPlace(e.target.value)} /></label></>}
      <div className="bd-row st-money"><label className="field"><span>{t('st.price')}</span><input className="input" inputMode="decimal" required={kind === 'fee'} value={price} placeholder={t(kind === 'fee' ? 'st.priceHint' : 'st.priceFree')} onChange={(e) => setPrice(e.target.value)} onBlur={tidy(price, setPrice)} /></label>
        <label className="field st-cur"><span>{t('st.currency')}</span><select className="input" value={currency} onChange={(e) => setCurrency(e.target.value as Currency)}><option value="COP">COP</option><option value="USD">USD</option></select></label></div>
      {(amount === null || (kind === 'fee' && !!price.trim() && !amount)) && <div className="error small" role="alert">{t('st.badPrice')}</div>}
      {kind === 'fee' && <label className="field"><span>{t('st.until')}</span><input className="input" type="date" required value={until} onChange={(e) => setUntil(e.target.value)} /></label>}
      {kind !== 'fee' && <label className="field"><span>{t(kind === 'ticket' ? 'st.capacity' : 'st.stock')}</span><input className="input" type="number" inputMode="numeric" min={1} max={100000} value={cap} placeholder={t('st.noLimit')} onChange={(e) => setCap(e.target.value)} /></label>}
      <label className="field"><span>{t('st.about')}</span><textarea className="input" rows={3} maxLength={2000} value={about} placeholder={t(`st.aboutHint.${kind}`)} onChange={(e) => setAbout(e.target.value)} /></label>
      <button type="button" className="st-more" aria-expanded={more || tooMuch} onClick={() => setMore(!more)}>{t('st.moreOptions')}<Icon name="down" size={16} /></button>
      {(more || tooMuch) && <>
        {kind !== 'fee' && hasFee && <label className="field"><span>{t('st.memberPrice')}</span><input className="input" inputMode="decimal" value={member} placeholder={t('st.memberPriceHint')} onChange={(e) => setMember(e.target.value)} onBlur={tidy(member, setMember)} />{tooMuch && <span className="error small" role="alert">{t('st.memberMore')}</span>}</label>}
        <div className={kind === 'fee' ? undefined : 'bd-row st-limits'}><label className="field"><span>{t('st.closesAt')}</span><input className="input" type="datetime-local" value={closes} onChange={(e) => setCloses(e.target.value)} /></label>
          {kind !== 'fee' && <label className="field"><span>{t('st.each')}</span><input className="input" type="number" inputMode="numeric" min={1} max={50} value={each} onChange={(e) => setEach(Math.min(50, Math.max(1, Math.floor(Number(e.target.value)) || 1)))} /></label>}</div>
        {kind !== 'fee' && hasFee && <div className="info-box"><Toggle label={t('st.only')} hint={t('st.onlyHint')} on={only} set={setOnly} /></div>}
      </>}
      {!x && <div className="info-box"><Toggle label={t('st.announce')} hint={t('st.announceHint')} on={announce} set={setAnnounce} /></div>}
      <button className="btn accent cm-go" disabled={busy}>{busy ? t('common.wait') : x ? t('cm.save') : t('st.publish')}</button>
    </form></Modal>
  );
}
const openItemForm = (id: string, kind: StoreKind, x?: StoreItemDTO) => openDialog((close) => <ItemForm id={id} kind={kind} x={x} onClose={close} />);
export const openNewItem = (id: string) => openDialog((close) => (
  <Modal title={t('st.sell')} onClose={close} className="cm-modal">
    <div className="info-box bd-templates">
      {(['fee', 'ticket', 'product'] as const).map((k) => <button key={k} type="button" className="info-line" onClick={() => { close(); openItemForm(id, k); }}><span className="cm-tile-ico" aria-hidden>{KIND_ICON[k]}</span><span className="grow"><span className="info-label">{t(`st.new.${k}`)}</span><span className="info-value">{t(`st.new.${k}Hint`)}</span></span><Icon name="down" size={16} /></button>)}
    </div>
  </Modal>
));
