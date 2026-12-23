import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { BootstrapDTO, Currency, InvoiceData, OrderDTO, PersonDTO, SellerDTO, StoreDTO, StoreItemDTO, WorkspaceDTO } from '@tiecoms/contracts';
import { ApiRequestError } from '@tiecoms/client-core';
import { openCard, openDialog, openOver } from '../actions.tsx';
import { client, useClient } from '../app-client.ts';
import { askYes } from '../asking.tsx';
import { prefill } from '../drafts.ts';
import { t, tn } from '../i18n.ts';
import { Icon } from '../icons.tsx';
import { copyText, saveText, toast, type MenuItem } from '../menu.tsx';
import { BASE, navigate } from '../router.ts';
import { codeText, dayText, eventWhen, fileName, firstName, googleOf, icsOf, itemIcon, money, momentText, receiptHtml, receiptOf, receiptText, returnsText, soldWord, stageOf, stageText, stageTone } from '../store.ts';
import { Modal, orgById, personById } from '../ui.tsx';
import { Linkify } from './Chats.tsx';
import { communityPath } from './CommunityBits.tsx';
import { Waiting, fail, under } from './CommunityUi.tsx';
import { Toggle } from './SocialDialogs.tsx';
import { ItemAdmin, StoreAdmin, openNewItem } from './StoreAdmin.tsx';
import { FeeStrip, useHosts } from './StoreBits.tsx';
import '../saved.css';
import '../community.css';
import '../store.css';
export { openNewItem } from './StoreAdmin.tsx';

/**
 * La tienda de una comunidad (CH125): la cuota que deja al día, entradas a eventos con cupos y lo demás que venda. Chaggu no
 * mueve la plata: se paga por fuera y lo confirma quien administra, o con un pago de prueba en local.
 */
/** La tienda se vuelve a pedir al entrar; de ahí en adelante se mantiene al día sola. */
function useFresh(id: string) {
  const store = useClient((s) => s.stores[id]), [gone, setGone] = useState(false);
  useEffect(() => { client.loadStore(id).then(() => setGone(false), (e) => { if (e instanceof ApiRequestError && (e.status === 404 || e.status === 403)) setGone(true); else fail(e); }); }, [id]);
  return { store, gone };
}
const itemUrl = (x: StoreItemDTO) => `${location.origin}${BASE}${communityPath(x.communityId, 'tienda', x.id)}`;
export const copyItem = (x: StoreItemDTO) => void copyText(itemUrl(x)).then((ok) => { if (ok) toast(t('toast.linkCopied')); });
const done = (x: StoreItemDTO) => x.mine >= (x.kind === 'fee' ? 1 : x.maxEach);
/** Una compra que todavía se puede mover: por pagar, por confirmar, o que se venció sin que dijera si ya había pagado. */
const alive = (o: OrderDTO) => o.status === 'pending' || o.status === 'expired';

function State({ x, host }: { x: StoreItemDTO; host: boolean }) {
  if (host && x.kind === 'fee' && x.mine) return null;
  const mine = x.pending && stageOf(x.pending);
  const [kind, text] = mine ? [stageTone(mine), stageText(mine)] : x.payer ? ['', t('st.s.payer', { name: firstName(x.payer.name) })] : x.mine ? ['is-ok', t(x.kind === 'fee' ? 'st.s.active' : x.kind === 'ticket' ? 'st.s.going' : 'st.s.have')]
    : x.state === 'sold_out' ? ['', t('st.s.soldOut')] : x.state === 'need_fee' ? ['', t('st.s.needFee')] : x.state === 'paused' ? ['', t('st.s.paused')] : x.state === 'closed' ? ['', t('st.s.closed')] : ['', ''];
  return text ? <span className={`st-chip ${kind}`}>{kind === 'is-ok' && <Icon name="check" size={12} />}{text}</span> : null;
}
/** Lo que me cuesta a mí; el precio normal va tachado si el mío es menor. */
function Price({ x, big = false }: { x: StoreItemDTO; big?: boolean }) {
  return <span className={`st-price ${big ? 'is-big' : ''}`}><b>{x.myPrice ? money(x.myPrice, x.currency) : t('st.free')}</b>{x.myPrice < x.price && <s>{money(x.price, x.currency)}</s>}</span>;
}
/** Cuándo, dónde y cuántos quedan, en una línea. */
const brief = (x: StoreItemDTO) => [
  x.kind === 'fee' ? [t(x.per === 'company' ? 'st.perCompany1' : 'st.perPerson1'), x.validUntil && t('st.untilDay', { day: dayText(x.validUntil) })].filter(Boolean).join(' · ') : x.startsAt ? eventWhen(x.startsAt, x.endsAt, true) : '',
  x.place, x.left !== null && x.left > 0 && (x.left <= 20 || x.kind === 'ticket') ? tn(x.left, 'st.leftOne', 'st.leftMany') : '', x.kind === 'product' ? x.description : '',
].filter(Boolean).join(' · ');

function ItemLine({ ws, x, host }: { ws: WorkspaceDTO; x: StoreItemDTO; host: boolean }) {
  return (
    <li><button type="button" className="st-line" onClick={() => navigate(communityPath(ws.id, 'tienda', x.id))}>
      <span className="cm-tile-ico" aria-hidden>{itemIcon(x)}</span>
      <span className="grow"><b>{x.name}</b><span className="st-brief">{brief(x)}</span>
        {x.stats && <span className="st-stats">{[`${x.stats.sold} ${soldWord(x)}`, x.stats.total ? money(x.stats.total, x.currency) : '', x.stats.waiting ? tn(x.stats.waiting, 'st.waitOne', 'st.waitMany') : ''].filter(Boolean).join(' · ')}</span>}</span>
      <span className="st-side"><Price x={x} /><State x={x} host={host} /></span>
    </button></li>
  );
}

// ---------- La tienda ----------
export function StoreTab({ ws }: { ws: WorkspaceDTO }) {
  const { store, gone } = useFresh(ws.id), manage = !!store?.canManage, host = useHosts(ws, store);
  if (gone) return <div className="cm-empty is-small"><b>{t('cm.notFound')}</b></div>;
  if (!store) return <Waiting />;
  const live = store.items.filter((x) => x.state !== 'closed' && x.state !== 'paused'), off = store.items.filter((x) => x.state === 'closed' || x.state === 'paused');
  const of = (kind: StoreItemDTO['kind']) => live.filter((x) => x.kind === kind), fee = store.items.find((x) => x.id === store.standing?.itemId);
  const group = (title: string, list: StoreItemDTO[]) => list.length > 0 && <section className="cm-sec"><h2>{title}</h2><ul className="cm-box">{list.map((x) => <ItemLine key={x.id} ws={ws} x={x} host={host} />)}</ul></section>;
  return (
    <div className="cm-groups">
      {store.standing && !(host && store.standing.active) && <FeeStrip store={store} onPay={() => fee && openBuy(ws, fee)} onSee={() => fee && navigate(communityPath(ws.id, 'tienda', fee.id))} />}
      {manage && <StoreAdmin ws={ws} store={store} />}
      {group(t('st.fees'), of('fee'))}{group(t('st.tickets'), of('ticket'))}{group(t('st.products'), of('product'))}
      {!live.length && (manage || !store.orders.length) && <div className="cm-empty is-small"><span aria-hidden>🛍️</span><b>{t(manage ? 'st.none' : 'st.noneMember')}</b>{manage && <><p>{t('st.noneWhy')}</p><button type="button" className="btn accent" onClick={() => openNewItem(ws.id)}>{t('st.sell')}</button></>}</div>}
      {store.orders.length > 0 && <section className="cm-sec"><h2>{t('st.mine')}</h2><ul className="cm-box">{store.orders.map((o) => <OrderLine key={o.id} ws={ws} store={store} o={o} />)}</ul></section>}
      {manage && off.length > 0 && <section className="cm-sec"><h2>{t('st.off')}</h2><ul className="cm-box is-off">{off.map((x) => <ItemLine key={x.id} ws={ws} x={x} host={host} />)}</ul></section>}
    </div>
  );
}
function OrderLine({ ws, store, o }: { ws: WorkspaceDTO; store: StoreDTO; o: OrderDTO }) {
  const item = store.items.find((x) => x.id === o.itemId), stage = stageOf(o), open = () => (alive(o) && item ? openBuy(ws, item, o) : openReceipt(ws, o));
  return (
    <li><button type="button" className="st-line" onClick={open}>
      <span className="cm-tile-ico" aria-hidden>{item ? itemIcon(item) : itemIcon({ icon: null, kind: o.kind })}</span>
      <span className="grow"><b>{o.itemName}{o.qty > 1 && ` × ${o.qty}`}</b><span className="ellipsis">{[`#${o.number}`, momentText(o.paidAt ?? o.createdAt)].join(' · ')}</span></span>
      <span className="st-side"><span className="st-price"><b>{o.total ? money(o.total, o.currency) : t('st.free')}</b></span><span className={`st-chip ${stageTone(stage)}`}>{stageText(stage)}</span></span>
    </button></li>
  );
}

// ---------- Una cosa a la venta ----------
export function StoreItemPage({ ws, id }: { ws: WorkspaceDTO; id: string }) {
  const { store, gone } = useFresh(ws.id), x = store?.items.find((i) => i.id === id), mine = store?.orders.filter((o) => o.itemId === id) ?? [], host = useHosts(ws, store);
  const back = () => navigate(communityPath(ws.id, 'tienda'), true), top = <button type="button" className="cm-back" onClick={back}><Icon name="back" size={17} />{t('cm.tabStore')}</button>;
  if (!store && !gone) return <>{top}<Waiting /></>;
  if (!store || !x) return <>{top}
    {mine.length > 0 ? <section className="cm-sec"><h2>{t('st.mine')}</h2><ul className="cm-box">{mine.map((o) => <OrderLine key={o.id} ws={ws} store={store!} o={o} />)}</ul></section>
      : <div className="cm-empty"><span aria-hidden>🛍️</span><b>{t('st.gone')}</b><button type="button" className="btn" onClick={back}>{t('st.seeStore')}</button></div>}</>;
  const pending = x.pending, stage = pending && stageOf(pending), fee = store.items.find((i) => i.id === store.standing?.itemId), paid = mine.filter((o) => o.status === 'paid');
  // La que se venció sin decir si ya la había pagado; las canceladas y devueltas van como líneas, al final.
  const late = !pending && !done(x) ? mine.find((o) => o.status === 'expired') : undefined, past = mine.filter((o) => o.status !== 'paid' && o.id !== pending?.id && o.id !== late?.id);
  const facts: { icon: Parameters<typeof Icon>[0]['name']; label: string; value: string }[] = [
    ...(x.startsAt ? [{ icon: 'calendar' as const, label: t('st.when'), value: eventWhen(x.startsAt, x.endsAt) }] : []),
    ...(x.place ? [{ icon: 'globe' as const, label: t('st.where'), value: x.place }] : []),
    ...(x.validUntil ? [{ icon: 'calendar' as const, label: t('st.valid'), value: t('st.untilDay', { day: dayText(x.validUntil) }) }] : []),
    ...(x.per ? [{ icon: 'people' as const, label: t('st.whoPays'), value: t(x.per === 'company' ? 'st.perCompanyLong' : 'st.perPersonLong') }] : []),
    ...(x.left !== null ? [{ icon: 'hash' as const, label: t(x.kind === 'ticket' ? 'st.seats' : 'st.units'), value: x.left ? `${tn(x.left, 'st.leftOne', 'st.leftMany')} ${t('st.of', { n: x.capacity! })}` : t('st.s.soldOut') }] : []),
    ...(x.closesAt && x.state !== 'closed' ? [{ icon: 'clock' as const, label: t('st.closes'), value: momentText(x.closesAt) }] : []),
  ];
  const go = x.kind === 'fee' ? t('st.payFee') : !x.myPrice ? t(x.kind === 'ticket' ? 'st.signUp' : 'st.getIt') : t(x.kind === 'ticket' ? 'st.buyTicket' : 'st.buy');
  return <>
    {top}
    <header className="st-head">
      <span className="cm-tile-ico" aria-hidden>{itemIcon(x)}</span>
      <div className="grow"><h1>{x.name}</h1><div className="st-head-price"><Price x={x} big /><State x={x} host={host} /></div>
        {x.memberPrice !== null && x.memberPrice < x.price && x.myPrice === x.price && <p className="st-hint">{t('st.memberPays', { price: x.memberPrice ? money(x.memberPrice, x.currency) : t('st.free') })}</p>}</div>
    </header>
    <div className="cm-groups">
      {(facts.length > 0 || (x.price > 0 && store.seller)) && <div className="info-box">{facts.map((f) => <div key={f.label} className="info-line"><span className="info-ico"><Icon name={f.icon} size={17} /></span><span className="grow"><span className="info-value">{f.label}</span><span className="info-label">{f.value}</span></span></div>)}
        {x.price > 0 && store.seller && <button type="button" className="info-line" onClick={() => openSold(store.seller!, x.currency)}><span className="info-ico"><Icon name="shield" size={17} /></span><span className="grow"><span className="info-value">{t('st.sells')}</span><span className="info-label">{store.seller.name}</span></span><Icon name="down" size={16} /></button>}</div>}
      {x.description && <div className="bd-text st-about"><Linkify text={x.description} /></div>}
      {paid.map((o) => <Ticket key={o.id} ws={ws} x={x} o={o} />)}
      {stage === 'sent' ? <Due sent icon="⏳" title={t('st.waitingPay')} text={t('st.saidPaid', { when: momentText(pending!.sentAt!) })} go={t('anon.see')} act={() => openBuy(ws, x, pending!)} />
        : pending ? <Due icon="💳" title={t(pending.payWith === 'manual' ? 'st.unpaid' : 'st.unfinished')} text={t('st.held', { when: momentText(pending.expiresAt!) })} go={t(pending.payWith === 'manual' ? 'st.howPay' : 'st.finishPay')} act={() => openBuy(ws, x, pending)} />
        : late ? <Due icon="⌛" title={t('st.late')} text={t(x.state === 'open' ? 'st.lateWhy' : 'st.lateGone')} go={t('anon.see')} act={() => openBuy(ws, x, late)} />
        : x.payer ? <Due sent icon="⏳" title={t(x.payer.sent ? 'st.payerSent' : 'st.payerPaying', { name: firstName(x.payer.name) })} text={t(x.payer.sent ? 'st.payerSentWhy' : 'st.payerPayingWhy')} go={t('st.takeOver')} act={x.payer.sent || x.state !== 'open' ? null : () => openBuy(ws, x)} />
        : x.state === 'need_fee' ? <div className="cm-due"><span className="cm-tile-ico" aria-hidden>💳</span><span className="grow"><b>{t('st.onlyActive')}</b><span>{t('st.onlyActiveWhy')}</span></span>{fee && <button type="button" className="btn accent" onClick={() => openBuy(ws, fee)}>{t('st.payFee')}</button>}</div>
          : x.state === 'open' && !done(x) ? <button type="button" className={`btn cm-go ${paid.length ? '' : 'accent'}`} onClick={() => openBuy(ws, x)}>{paid.length ? t(x.myPrice ? 'st.oneMore' : 'st.oneMoreFree') : go}</button>
            : x.state === 'sold_out' && !x.mine ? <button type="button" className="btn cm-go" disabled>{t('st.s.soldOut')}</button> : null}
      {past.length > 0 && <section className="cm-sec"><h2>{t('st.mine')}</h2><ul className="cm-box">{past.map((o) => <OrderLine key={o.id} ws={ws} store={store} o={o} />)}</ul></section>}
      {store.canManage && <ItemAdmin ws={ws} store={store} x={x} />}
    </div>
  </>;
}
/** Lo que me toca hacer con esto, o lo que está en manos de otro (`sent`, en gris). */
const Due = ({ sent = false, icon, title, text, go, act }: { sent?: boolean; icon: string; title: string; text: string; go: string; act: (() => void) | null }) => (
  <div className={`cm-due ${sent ? 'is-sent' : ''}`}><span className="cm-tile-ico" aria-hidden>{icon}</span><span className="grow"><b>{title}</b><span>{text}</span></span>{act && <button type="button" className={`btn ${sent ? '' : 'accent'}`} onClick={act}>{go}</button>}</div>
);
/** Lo que ya pagué: el código para entrar si es un evento, y el comprobante. */
function Ticket({ ws, x, o, onGone }: { ws: WorkspaceDTO; x: StoreItemDTO; o: OrderDTO; onGone?: () => void }) {
  const [busy, setBusy] = useState(false), all = o.arrived >= o.qty, event = x.kind === 'ticket';
  // Lo que no costó se suelta con un toque mientras no haya pasado; lo pagado lo devuelve quien administra.
  const free = !o.total && !o.arrived && (!x.startsAt || Date.parse(x.endsAt ?? x.startsAt) > Date.now());
  const release = async () => {
    if (!(await askYes(t(event ? 'st.cantGoAsk' : 'st.dontWantAsk', { name: x.name }), t(event ? 'st.cantGoYes' : 'common.remove')))) return;
    setBusy(true);
    client.cancelOrder(ws.id, o.id).then(() => { toast(t(event ? 'st.cantGoDone' : 'st.dontWantDone')); onGone?.(); }).catch((e) => { fail(e); setBusy(false); });
  };
  const calendar = (): MenuItem[] => {
    const e = { id: o.id, name: x.name, startsAt: x.startsAt!, endsAt: x.endsAt, place: x.place, url: itemUrl(x) };
    return [{ label: t('st.googleCal'), icon: '📅', onSelect: () => { window.open(googleOf(e), '_blank', 'noopener'); } }, { label: t('st.fileCal'), icon: '⬇', onSelect: () => saveText(icsOf(e), `${fileName(x.name)}.ics`, 'text/calendar') }];
  };
  return (
    <section className={`st-ticket ${o.code ? 'has-code' : ''}`} aria-label={t('st.receiptN', { n: o.number })}>
      <div className="st-ticket-top"><Icon name="check" size={16} /><b>{o.arrived ? (all ? t('st.arrived') : t('st.someIn', { a: o.arrived, n: o.qty })) : t(x.kind === 'fee' ? 'st.feePaid' : o.total ? 'st.paid' : event ? 'st.signed' : 'st.yours')}</b><span className="grow" />{o.qty > 1 && <span>{x.kind === 'ticket' ? tn(o.qty, 'st.seatOne', 'st.seatMany') : tn(o.qty, 'st.unitOne', 'st.unitMany')}</span>}</div>
      {o.code && <><button type="button" className="st-code" title={t('common.copy')} onClick={() => void copyText(o.code!).then((ok) => { if (ok) toast(t('common.copied')); })}>{codeText(o.code)}</button><p>{all && o.checkedInAt ? momentText(o.checkedInAt) : t('st.showCode')}</p></>}
      <div className="st-ticket-go">
        {x.startsAt && <button type="button" className="btn small" aria-haspopup="menu" onClick={(e) => under(e.currentTarget, calendar(), 230)}><Icon name="calendar" size={15} />{t('st.addCal')}</button>}
        <button type="button" className="btn small" onClick={() => openReceipt(ws, o)}><Icon name="check" size={15} />{t('st.receipt')}</button>
        {free && <button type="button" className="btn small" disabled={busy} onClick={release}>{t(event ? 'st.cantGo' : 'st.dontWant')}</button>}
      </div>
    </section>
  );
}

// ---------- Quién vende ----------
function SoldBy({ s, currency, onClose }: { s: SellerDTO; currency: Currency; onClose: () => void }) {
  return (
    <Modal title={t('st.seller')} onClose={onClose} className="cm-modal">
      <dl className="st-receipt">
        <div><dt>{t('st.v.name')}</dt><dd className="is-strong">{s.name}</dd></div><div><dt>{t('st.v.taxId')}</dt><dd>{s.taxId}</dd></div>
        <div><dt>{t('st.v.phone')}</dt><dd><a href={`tel:${s.phone.replace(/[^\d+]/g, '')}`}>{s.phone}</a></dd></div><div><dt>{t('st.v.email')}</dt><dd><a href={`mailto:${s.email}`}>{s.email}</a></dd></div>
        <div><dt>{t('st.v.address')}</dt><dd>{s.address}</dd></div>
      </dl>
      <section className="st-note"><h4>{t('st.returns')}</h4><div className="bd-text"><Linkify text={returnsText(s, currency)} /></div>
        {currency === 'COP' && <a className="link-btn" href="https://www.sic.gov.co" target="_blank" rel="noopener noreferrer">{t('st.sic')}</a>}</section>
    </Modal>
  );
}
/** Encima de lo que haya: al cerrarla, la compra sigue donde iba. */
const openSold = (s: SellerDTO, currency: Currency) => openOver((close) => <SoldBy s={s} currency={currency} onClose={close} />);
const SoldLine = ({ s, currency }: { s: SellerDTO; currency: Currency }) => <p className="st-hint is-center">{t('st.sells')} {s.name} · <button type="button" className="link-btn" onClick={() => openSold(s, currency)}>{t('st.sellerMore')}</button></p>;

// ---------- Comprar ----------
const invoiceKey = (d: BootstrapDTO) => `chaggu:factura:${d.me.id}`;
/** Los datos de la última factura en este equipo; la primera vez, mi empresa y mi correo. */
const lastInvoice = (d: BootstrapDTO): InvoiceData => {
  const blank = { name: orgById(d, d.me.primaryOrgId)?.name ?? '', taxId: '', email: d.me.email ?? '' };
  try { const x = JSON.parse(localStorage.getItem(invoiceKey(d)) ?? 'null'); return x ? { name: String(x.name ?? ''), taxId: String(x.taxId ?? ''), email: String(x.email ?? '') } : blank; } catch { return blank; }
};
/**
 * Comprar, y lo que sigue: apartarla, pagar por fuera, decir que ya pagué, esperar a que lo confirmen, o que se venza o la cancelen.
 * Arranca en la compra que se tocó; sin ninguna, en el formulario.
 */
function BuyDialog({ ws, id, first, onClose }: { ws: WorkspaceDTO; id: string; first: OrderDTO | null; onClose: () => void }) {
  const d = useClient((s) => s.data)!, store = useClient((s) => s.stores[ws.id])!, admins = useClient((s) => s.communities[ws.id]?.adminIds), x = store.items.find((i) => i.id === id);
  const [mine, setMine] = useState<OrderDTO | null>(() => first ?? x?.pending ?? null), [again, setAgain] = useState(false), [wanted, setQty] = useState(mine?.qty ?? 1), [busy, setBusy] = useState(false), [declined, setDeclined] = useState(false);
  const [bill, setBill] = useState(!!mine?.invoice), [invoice, setInvoice] = useState<InvoiceData>(() => mine?.invoice ?? lastInvoice(d)), [tried, setTried] = useState(false);
  // Quien administra puede confirmarla o cancelarla mientras esto está abierto: se ve al instante.
  const order = mine ? store.orders.find((o) => o.id === mine.id) ?? mine : null, stage = order && stageOf(order), box = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.closest('.modal')?.scrollTo({ top: 0 }); }, [stage, again]);
  if (!x && !order) return <Modal title={t('cm.tabStore')} onClose={onClose} className="cm-modal"><div className="cm-empty is-small"><b>{t('st.gone')}</b></div></Modal>;

  // Si no se pudo, es porque algo cambió mientras tanto (se agotó, la confirmaron, la está pagando alguien más): se vuelve a mirar.
  const run = (job: Promise<OrderDTO>) => { setBusy(true); job.then((o) => { setMine(o); setAgain(false); setDeclined(false); }).catch((e) => { fail(e); void client.loadStore(ws.id).catch(() => {}); }).finally(() => setBusy(false)); };
  const max = x ? Math.max(1, Math.min(x.maxEach - (x.kind === 'fee' ? 0 : x.mine), x.left === null ? 50 : x.left + (order?.status === 'pending' ? order.qty : 0))) : 1, qty = Math.min(wanted, max), total = (x?.myPrice ?? 0) * qty;
  // El botón de pagar siempre está prendido: si falta un dato de la factura, se dice cuál en vez de dejarlo apagado sin explicar.
  const bad = { name: bill && invoice.name.trim().length < 2, taxId: bill && invoice.taxId.trim().length < 4, email: bill && !/^\S+@\S+\.\S{2,}$/.test(invoice.email.trim()) };
  const missing = (Object.keys(bad) as (keyof typeof bad)[]).find((k) => bad[k]);
  const buy = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (busy || !x) return;
    if (missing) { setTried(true); e.currentTarget.querySelector<HTMLInputElement>(`[name="${missing}"]`)?.focus(); return; }
    const data = bill ? { name: invoice.name.trim(), taxId: invoice.taxId.trim(), email: invoice.email.trim() } : null;
    if (data) try { localStorage.setItem(invoiceKey(d), JSON.stringify(data)); } catch { /* sin espacio: se vuelve a escribir la próxima vez */ }
    run(client.buy(ws.id, x.id, { qty, ...(data ? { invoice: data } : {}), ...(x.payer ? { takeOver: true } : {}) }));
  };
  const test = (approve: boolean) => { setBusy(true); client.payTest(ws.id, order!.id, approve).then((r) => { setMine(r.order); setDeclined(r.declined); }).catch(fail).finally(() => setBusy(false)); };
  const drop = () => { setBusy(true); client.cancelOrder(ws.id, order!.id).then(() => { toast(t('st.dropped')); onClose(); }).catch((e) => { fail(e); setBusy(false); }); };
  const sent = (yes: boolean) => run(client.markSent(ws.id, order!.id, yes));
  const admin = (admins ?? []).filter((a) => a !== d.me.id).map((a) => personById(d, a)).find((p): p is PersonDTO => !!p);
  const write = (text: string) => admin && <button type="button" className="btn small" onClick={() => void client.openDirect(admin.id).then((r) => { prefill(r.id, text); onClose(); navigate(`/c/${r.id}`); }).catch(fail)}><Icon name="send" size={15} />{t('bd.write', { name: firstName(admin.name) })}</button>;
  const summary = order && <Summary icon={itemIcon(x ?? { icon: null, kind: order.kind })} name={order.itemName} qty={order.qty} total={order.total ? money(order.total, order.currency) : t('st.free')} />;

  if (order && !again) {
    if (stage === 'paid') return (
      <Modal title={t(order.total ? 'st.done' : 'st.doneFree')} onClose={onClose} className="cm-modal"><div className="st-buy" ref={box}>
        <div className="cm-empty is-small st-yes"><span aria-hidden><Icon name="check" size={34} /></span><b>{order.itemName}</b><p>{x?.kind === 'fee' && x.validUntil ? t('st.activeUntil', { day: dayText(x.validUntil) }) : order.total ? money(order.total, order.currency) : t(x?.kind === 'product' ? 'st.yours' : 'st.signed')}</p></div>
        {x && <Ticket ws={ws} x={x} o={order} onGone={onClose} />}
        <button type="button" className="btn accent cm-go" onClick={onClose}>{t('common.done')}</button>
      </div></Modal>
    );
    if (stage === 'sent') return (
      <Modal title={t('st.waitingPay')} onClose={onClose} className="cm-modal"><div className="st-buy" ref={box}>
        {summary}
        <div className="cm-note"><Icon name="clock" size={15} /><span>{t('st.saidPaid', { when: momentText(order.sentAt!) })}</span></div>
        <button type="button" className="btn accent cm-go" onClick={onClose}>{t('st.understood')}</button>
        <div className="st-links"><button type="button" className="link-btn" disabled={busy} onClick={() => sent(false)}>{t('st.notYet')}</button></div>
      </div></Modal>
    );
    if (stage === 'expired' && x) return (
      <Modal title={t('st.late')} onClose={onClose} className="cm-modal"><div className="st-buy" ref={box}>
        {summary}
        <p className="st-hint">{t(x.state === 'open' ? 'st.lateWhy' : 'st.lateGone')}</p>
        <div className="cm-two"><button type="button" className="btn accent" disabled={busy} onClick={() => sent(true)}>{t('st.paidIt')}</button>
          {x.state === 'open' && <button type="button" className="btn" disabled={busy} onClick={() => (max > 1 || x.myPrice !== order.unitPrice || x.payer ? setAgain(true) : run(client.buy(ws.id, x.id, { qty: order.qty })))}>{t('st.holdAgain')}</button>}</div>
      </div></Modal>
    );
    if (stage !== 'due') return (
      <Modal title={t(stage === 'refunded' ? 'st.status.refunded' : stage === 'expired' ? 'st.late' : 'st.cancelledTitle')} onClose={onClose} className="cm-modal"><div className="st-buy" ref={box}>
        {summary}
        <p className="st-hint">{stage === 'refunded' ? t('st.receiptBack') : t('st.cancelledWhy', { n: order.number })}</p>
        <div className="cm-two">{stage !== 'refunded' && write(t('st.askPaid', { item: order.itemName, n: order.number }))}{x?.state === 'open' && !done(x) ? <button type="button" className="btn" onClick={() => setMine(null)}>{t('st.buyAgain')}</button> : <button type="button" className="btn" onClick={onClose}>{t('st.understood')}</button>}</div>
      </div></Modal>
    );
    const manual = order.payWith === 'manual', cheaper = x && x.myPrice < order.unitPrice;
    return (
      <Modal title={t('st.payTitle')} onClose={onClose} className="cm-modal"><div className="st-buy" ref={box}>
        {summary}
        {cheaper && <div className="cm-note"><Icon name="tag" size={15} /><span>{t('st.repriced', { price: x.myPrice ? money(x.myPrice * order.qty, x.currency) : t('st.free') })} <button type="button" className="link-btn" onClick={() => setAgain(true)}>{t('st.repricedGo')}</button></span></div>}
        {manual ? <>
          <section className="st-note">{store.payNote ? <><h4>{t('st.howPay')}</h4><div className="bd-text"><Linkify text={store.payNote} /></div><button type="button" className="btn small" onClick={() => void copyText(store.payNote).then((ok) => { if (ok) toast(t('common.copied')); })}><Icon name="copy" size={15} />{t('common.copy')}</button></>
            : <><h4>{t('st.noNote')}</h4>{write(t('st.askHow', { item: order.itemName, n: order.number }))}</>}</section>
          <p className="st-hint">{t('st.manualHow', { n: order.number })} {t('st.held', { when: momentText(order.expiresAt!) })}</p>
          <div className="cm-two"><button type="button" className="btn accent" disabled={busy} onClick={() => sent(true)}>{t('st.paidIt')}</button><button type="button" className="btn" onClick={onClose}>{t('st.payLater')}</button></div>
        </> : <>
          {declined && <div className="cm-note is-bad" role="alert"><Icon name="close" size={15} /><span>{t('st.declined')}</span></div>}
          <section className="st-test"><h4>🧪 {t('st.testTitle')}</h4><p>{t('st.testWhy')}</p>
            <div className="cm-two"><button type="button" className="btn accent" disabled={busy} onClick={() => test(true)}>{t('st.testYes')}</button><button type="button" className="btn" disabled={busy} onClick={() => test(false)}>{t('st.testNo')}</button></div></section>
          <p className="st-hint">{t('st.held', { when: momentText(order.expiresAt!) })}</p>
        </>}
        <div className="st-links">{x && (max > 1 || !order.invoice) && <button type="button" className="link-btn" onClick={() => setAgain(true)}>{t('st.change')}</button>}<button type="button" className="link-btn" disabled={busy} onClick={drop}>{t('st.drop')}</button></div>
        {order.seller && <SoldLine s={order.seller} currency={order.currency} />}
      </div></Modal>
    );
  }
  if (!x) return null;
  const title = t(x.kind === 'fee' ? 'st.payFee' : x.myPrice ? 'st.buy' : x.kind === 'ticket' ? 'st.signUp' : 'st.getIt'), about = <Summary icon={itemIcon(x)} name={x.name} about={brief(x)} total={x.myPrice ? money(x.myPrice, x.currency) : t('st.free')} />;
  // Alguien de mi empresa ya dijo que la pagó: pagarla otra vez sería doble.
  if (x.payer?.sent) return (
    <Modal title={title} onClose={onClose} className="cm-modal"><div className="st-buy" ref={box}>
      {about}
      <div className="cm-note"><Icon name="clock" size={15} /><span><b>{t('st.payerSent', { name: firstName(x.payer.name) })}.</b> {t('st.payerSentWhy')}</span></div>
      <button type="button" className="btn accent cm-go" onClick={onClose}>{t('st.understood')}</button>
    </div></Modal>
  );
  return (
    <Modal title={title} onClose={onClose} className="cm-modal"><form className="st-buy" onSubmit={buy} noValidate>
      <div ref={box} hidden />
      {about}
      {x.payer && <div className="cm-note is-warn"><Icon name="people" size={15} /><span>{t('st.takeOverWhy', { name: firstName(x.payer.name), n: x.payer.number })}</span></div>}
      {max > 1 && <div className="st-qty"><span className="grow">{t('st.qty')}</span><button type="button" className="icon-btn" disabled={qty <= 1} aria-label={t('st.less')} onClick={() => setQty(qty - 1)}>−</button><b aria-live="polite">{qty}</b><button type="button" className="icon-btn" disabled={qty >= max} aria-label={t('st.moreQty')} onClick={() => setQty(qty + 1)}><Icon name="plus" size={16} /></button></div>}
      {max > 1 && qty >= max && <p className="st-hint">{x.left !== null && max >= x.left ? t('st.lastMany', { n: x.left }) : t('st.eachMax', { n: x.maxEach })}</p>}
      {x.myPrice > 0 && <div className="info-box"><Toggle label={t('st.wantInvoice')} hint={t('st.wantInvoiceHint')} on={bill} set={setBill} /></div>}
      {bill && x.myPrice > 0 && <div className="cm-form">
        <label className="field"><span>{t('st.i.name')}</span><input className="input" name="name" required aria-invalid={tried && bad.name} maxLength={160} value={invoice.name} autoComplete="organization" onChange={(e) => setInvoice({ ...invoice, name: e.target.value })} /></label>
        <div className="bd-row"><label className="field"><span>{t('st.i.taxId')}</span><input className="input" name="taxId" required aria-invalid={tried && bad.taxId} maxLength={30} value={invoice.taxId} onChange={(e) => setInvoice({ ...invoice, taxId: e.target.value })} /></label>
          <label className="field"><span>{t('st.i.email')}</span><input className="input" type="email" name="email" required aria-invalid={tried && bad.email} maxLength={200} value={invoice.email} autoComplete="email" onChange={(e) => setInvoice({ ...invoice, email: e.target.value })} /></label></div>
        {tried && missing && <p className="st-hint is-bad" role="alert">{t(`st.i.bad.${missing}`)}</p>}
      </div>}
      {x.myPrice > 0 && <div className="st-total"><span className="grow">{t('st.r.total')}</span><b>{money(total, x.currency)}</b></div>}
      <button className="btn accent cm-go" disabled={busy}>{busy ? t('common.wait') : !x.myPrice ? t('st.confirmFree') : store.payWith === 'manual' ? t('st.goHold') : t('st.goPay', { price: money(total, x.currency) })}</button>
      {x.myPrice > 0 && <p className="st-hint is-center">{t(store.payWith === 'test' ? 'st.testWhy' : 'st.outside')}</p>}
      {x.myPrice > 0 && store.seller && <SoldLine s={store.seller} currency={x.currency} />}
    </form></Modal>
  );
}
const Summary = ({ icon, name, about, qty = 1, total }: { icon: ReactNode; name: string; about?: string; qty?: number; total: string }) => <div className="st-sum"><span className="cm-tile-ico" aria-hidden>{icon}</span><span className="grow"><b>{name}{qty > 1 && ` × ${qty}`}</b>{about && <span>{about}</span>}</span><b className="st-sum-price">{total}</b></div>;
/** `order`: la compra que se tocó, en lo que vaya; sin ella, la que tenga abierta o el formulario. */
export const openBuy = (ws: WorkspaceDTO, x: StoreItemDTO, order?: OrderDTO) => openDialog((close) => <BuyDialog ws={ws} id={x.id} first={order ?? null} onClose={close} />);

// ---------- Comprobante ----------
function ReceiptDialog({ ws, order, onClose }: { ws: WorkspaceDTO; order: OrderDTO; onClose: () => void }) {
  const d = useClient((s) => s.data)!, live = useClient((s) => s.stores[ws.id]?.orders.find((o) => o.id === order.id)), o = live ? { ...order, ...live } : order;
  const r = useMemo(() => receiptOf(o, { community: ws.name, buyer: personById(d, o.userId)?.name ?? '', confirmedBy: o.confirmedBy ? personById(d, o.confirmedBy)?.name : null }), [o, ws.name, d]);
  return (
    <Modal title={r.title} onClose={onClose} className="cm-modal">
      <dl className="st-receipt">{r.lines.map((l) => <div key={l.label}><dt>{l.label}</dt><dd className={l.strong ? 'is-strong' : ''}>{l.value}</dd></div>)}</dl>
      <p className="st-hint">{r.note}</p>
      <div className="cm-two"><button type="button" className="btn" onClick={() => void copyText(receiptText(r)).then((ok) => { if (ok) toast(t('common.copied')); })}><Icon name="copy" size={16} />{t('common.copy')}</button><button type="button" className="btn primary" onClick={() => saveText(receiptHtml(r), `${fileName(`${t('st.receipt')} ${o.number} ${o.itemName}`)}.html`, 'text/html')}><Icon name="download" size={16} />{t('proof.save')}</button></div>
    </Modal>
  );
}
export const openReceipt = (ws: WorkspaceDTO, order: OrderDTO) => openCard((close) => <ReceiptDialog ws={ws} order={order} onClose={close} />);
