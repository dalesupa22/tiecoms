import { moneyText, type Currency, type OrderDTO, type SellerDTO, type StoreItemDTO, type StorePersonDTO } from '@tiecoms/contracts';
import { getLang, locale, t } from './i18n.ts';

/** Cuentas y textos de la tienda de una comunidad (CH125). Aquí no se toca la red. */
export const money = (amount: number, currency: Currency) => moneyText(amount, currency, getLang());
export const KIND_ICON = { fee: '💳', ticket: '🎟️', product: '🛍️' } as const;
export const itemIcon = (x: Pick<StoreItemDTO, 'icon' | 'kind'>) => x.icon || KIND_ICON[x.kind];
/** La palabra que va después de cuántos van: pagó, vendidos, inscritos (si la entrada no cuesta). */
export const soldWord = (x: Pick<StoreItemDTO, 'kind' | 'price' | 'stats'>) => {
  const one = x.stats?.sold === 1;
  return x.kind === 'fee' ? t(one ? 'st.paidOne' : 'st.paidMany') : x.kind === 'ticket' && !x.price ? t(one ? 'st.joinOne' : 'st.joinMany') : t(one ? 'st.soldOne' : 'st.soldMany');
};

// ---------- En qué va una compra ----------
/** `sent`: se paga por fuera y dice que ya pagó; falta que lo confirmen. `due`: apartada y sin pagar. */
export type Stage = 'paid' | 'sent' | 'due' | 'expired' | 'cancelled' | 'refunded';
export const stageOf = (o: Pick<OrderDTO, 'status' | 'sentAt'>): Stage => (o.status === 'pending' ? (o.sentAt ? 'sent' : 'due') : o.status);
/** Verde es «ya está», naranja «te toca» y gris «en camino» o «ya no». */
export const stageTone = (s: Stage) => (s === 'paid' ? 'is-ok' : s === 'due' ? 'is-due' : '');
/** Para quien compró. Quien administra lee «Sin pagar» en vez de «Por pagar». */
export const stageText = (s: Stage, admin = false) => t(s === 'sent' ? 'st.s.waiting' : s === 'due' ? (admin ? 'st.status.pending' : 'st.s.toPay') : `st.status.${s}`);
export const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? name;
/** «2 de 3» si la entrada es para varias personas y ya entró alguna. */
export const insideText = (o: Pick<OrderDTO, 'arrived' | 'qty'>) => (o.qty > 1 && o.arrived ? t('st.inOf', { a: o.arrived, n: o.qty }) : '');

/** «150.000», «$ 1.250.000» o «25.50», en centavos. null si no hay ningún número. */
export function parseMoney(text: string): number | null {
  const s = text.replace(/[^\d.,]/g, '');
  if (!/\d/.test(s)) return null;
  // El último punto o coma separa decimales solo si después van una o dos cifras: «25.50» sí, «150.000» no.
  const m = /^(.*)[.,](\d{1,2})$/.exec(s), n = Number((m ? m[1]! : s).replace(/\D/g, '') || '0') * 100 + Number(m ? m[2]!.padEnd(2, '0') : 0);
  return Number.isSafeInteger(n) ? n : null;
}
/** El valor como se escribe en la casilla, sin el signo. */
export const moneyInput = (amount: number | null, currency: Currency) => (amount === null ? '' : money(amount, currency).replace(/^\D+/, ''));

const clock = (d: Date) => d.toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' });
export const dayText = (day: string) => new Date(`${day}T00:00:00`).toLocaleDateString(locale(), { day: 'numeric', month: 'long', year: 'numeric' });
/** «jueves, 8 de enero · 6:30 p. m. a 9:00 p. m.» */
export function eventWhen(startsAt: string, endsAt: string | null, short = false): string {
  const a = new Date(startsAt), b = endsAt ? new Date(endsAt) : null, far = Math.abs(a.getTime() - Date.now()) > 300 * 86_400_000;
  const day = (d: Date) => d.toLocaleDateString(locale(), { weekday: short ? 'short' : 'long', day: 'numeric', month: short ? 'short' : 'long', ...(far ? { year: 'numeric' } : {}) });
  if (short || !b) return `${day(a)} · ${clock(a)}`;
  return a.toDateString() === b.toDateString() ? `${day(a)} · ${t('st.fromTo', { a: clock(a), b: clock(b) })}` : `${day(a)} ${clock(a)} – ${day(b)} ${clock(b)}`;
}
export const momentText = (iso: string) => new Date(iso).toLocaleString(locale(), { day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit', ...(new Date(iso).getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) });
/** Para una casilla de fecha y hora, y de vuelta. */
export const localValue = (iso: string | null) => { if (!iso) return ''; const d = new Date(iso); return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); };
export const isoOf = (value: string) => (value && !Number.isNaN(Date.parse(value)) ? new Date(value).toISOString() : null);
/** «7KQP3XZA» se lee mejor «7KQP 3XZA». */
export const codeText = (code: string) => code.replace(/(.{4})(?=.)/g, '$1 ');

// ---------- Quién vende ----------
/** Cambios y devoluciones: lo que escribió quien vende o, si no escribió nada, lo que dice la ley en Colombia. */
export const returnsText = (s: SellerDTO, currency: Currency) => s.returns || t(currency === 'COP' ? 'st.returnsLaw' : 'st.returnsAsk');
export const sellerLine = (s: SellerDTO) => `${s.name} · ${s.taxId}`;

// ---------- Comprobante ----------
export interface Receipt { title: string; lines: { label: string; value: string; strong?: boolean }[]; note: string }
export function receiptOf(o: OrderDTO, x: { community: string; buyer: string; confirmedBy?: string | null }): Receipt {
  const line = (label: string, value: string | null | undefined, strong = false) => (value ? [{ label, value, strong }] : []), stage = stageOf(o);
  return {
    // Solo es un comprobante si hubo pago.
    title: t(stage === 'paid' || stage === 'refunded' ? 'st.receiptN' : 'st.orderN', { n: o.number }),
    lines: [
      ...line(t('st.r.what'), o.qty > 1 ? `${o.itemName} × ${o.qty}` : o.itemName, true), ...line(t('st.r.community'), x.community), ...line(t('st.r.buyer'), [x.buyer, o.org].filter(Boolean).join(' · ')),
      ...(o.qty > 1 ? line(t('st.r.unit'), money(o.unitPrice, o.currency)) : []), ...line(t('st.r.total'), o.total ? money(o.total, o.currency) : t('st.free'), true),
      ...line(t('st.r.status'), stageText(stage)), ...line(t('st.r.sentAt'), o.sentAt && momentText(o.sentAt)), ...line(t('st.r.paidAt'), o.paidAt && momentText(o.paidAt)), ...line(t('st.r.how'), t(`st.how.${o.payWith}`)), ...line(t('st.r.confirmedBy'), x.confirmedBy), ...(o.seller ? [...line(t('st.sells'), sellerLine(o.seller)), ...line(t('st.r.claims'), [o.seller.phone, o.seller.email, o.seller.address].join(' · '))] : []),
      ...line(t('st.r.code'), o.code && codeText(o.code)), ...line(t('st.r.arrived'), insideText(o)), ...(o.invoice ? line(t('st.r.invoice'), `${o.invoice.name} · ${o.invoice.taxId} · ${o.invoice.email}`) : []), ...line(t('st.r.note'), o.note),
    ],
    note: t(stage === 'paid' ? (o.payWith === 'test' ? 'st.receiptTest' : 'st.receiptNote') : stage === 'refunded' ? 'st.receiptBack' : stage === 'sent' ? 'st.receiptSent' : stage === 'due' ? 'st.receiptUnpaid' : 'st.receiptOff'),
  };
}
export const receiptText = (r: Receipt) => [r.title, '', ...r.lines.map((l) => `${l.label}: ${l.value}`), '', r.note].join('\n');
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export const receiptHtml = (r: Receipt) => `<!doctype html><html lang="${locale().slice(0, 2)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(r.title)}</title><style>
@page{size:A5;margin:14mm}*{box-sizing:border-box}body{max-width:520px;margin:32px auto;padding:0 20px;font:14px/1.55 system-ui,sans-serif;color:#1b1917;background:#fff}header{display:flex;justify-content:space-between;align-items:baseline;gap:16px;border-bottom:2px solid #1b1917;padding-bottom:10px}h1{margin:0;font-size:22px}
table{width:100%;margin-top:12px;border-collapse:collapse}th{width:38%;padding:7px 12px 7px 0;text-align:left;vertical-align:top;font-weight:500;color:#6d665c}td{padding:7px 0;overflow-wrap:anywhere}tr+tr>*{border-top:1px solid #ece6db}.b{font-weight:700;font-size:15px}footer{margin-top:20px;font-size:12px;color:#6d665c}button{font:inherit;padding:8px 14px;border:0;border-radius:8px;background:#1b1917;color:#fff;cursor:pointer}@media print{.print{display:none}body{margin:0 auto}}
</style></head><body><header><h1>${esc(r.title)}</h1><strong>chaggu</strong></header><table>${r.lines.map((l) => `<tr><th>${esc(l.label)}</th><td${l.strong ? ' class="b"' : ''}>${esc(l.value)}</td></tr>`).join('')}</table><footer>${esc(r.note)}</footer><p class="print"><button onclick="window.print()">${esc(t('proof.print'))}</button></p></body></html>`;

// ---------- Lista para contabilidad ----------
/** Un texto que empieza como fórmula se guarda como texto: la hoja de cálculo no lo ejecuta. */
const cell = (v: string | number | null | undefined, sep: string) => { const raw = v === null || v === undefined ? '' : String(v), s = typeof v === 'string' && /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw; return new RegExp(`["\\n\\r${sep}]`).test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
/** Con «;» en español y el aviso de codificación: así Excel la abre en columnas y con tildes. */
export function peopleCsv(item: Pick<StoreItemDTO, 'currency'>, people: readonly StorePersonDTO[], nameOf: (id: string) => string | undefined): string {
  // El día de quien la baja: un pago de las 8 de la noche no puede salir con la fecha de mañana.
  const sep = getLang() === 'en' ? ',' : ';', day = (iso: string | null | undefined) => localValue(iso ?? null).slice(0, 10);
  const head = [t('st.r.buyer'), t('st.csv.company'), t('st.r.status'), t('st.csv.number'), t('st.csv.qty'), `${t('st.r.total')} (${item.currency})`, t('st.r.paidAt'), t('st.r.how'), t('st.r.code'), t('st.csv.arrived'), t('st.csv.invoiceName'), t('st.csv.invoiceId'), t('st.csv.invoiceEmail'), t('st.csv.invoiceSent'), t('st.r.note')];
  // Si dos colegas pagaron la misma cuota van las dos, cada una en su fila.
  const rows = people.flatMap((p) => [p.order, ...(p.others ?? [])].map((o, i) => ({ p, o, twice: i > 0 }))).map(({ p, o, twice }) => {
    const state = twice ? `${stageText(stageOf(o!), true)} (${t('st.twice').toLowerCase()})` : p.covered ? t('st.covered') : o ? stageText(stageOf(o), true) : t('st.owes');
    return [o ? nameOf(o.userId) ?? p.name : p.name, p.org, state, o?.number, o?.qty, o ? o.total / 100 : null, day(o?.paidAt), o ? t(`st.how.${o.payWith}`) : null, o?.code, [o ? insideText(o) : '', localValue(o?.checkedInAt ?? null).replace('T', ' ')].filter(Boolean).join(' · '), o?.invoice?.name, o?.invoice?.taxId, o?.invoice?.email, day(o?.invoiceSentAt), o?.note];
  });
  return `\uFEFF${[head, ...rows].map((r) => r.map((v) => cell(v, sep)).join(sep)).join('\r\n')}\r\n`;
}

// ---------- Agregar al calendario ----------
const stamp = (iso: string) => new Date(iso).toISOString().replace(/[-:]|\.\d{3}/g, '');
const endOf = (x: { startsAt: string; endsAt: string | null }) => x.endsAt ?? new Date(Date.parse(x.startsAt) + 2 * 3_600_000).toISOString();
export interface Outing { id: string; name: string; startsAt: string; endsAt: string | null; place: string | null; url: string }
export const googleOf = (x: Outing) => `https://calendar.google.com/calendar/render?${new URLSearchParams({ action: 'TEMPLATE', text: x.name, dates: `${stamp(x.startsAt)}/${stamp(endOf(x))}`, details: x.url, location: x.place ?? '' })}`;
export function icsOf(x: Outing): string {
  const text = (s: string) => s.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/[,;]/g, (c) => `\\${c}`);
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//chaggu//comunidades//ES', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'BEGIN:VEVENT', `UID:${x.id}@chaggu.com`, `DTSTAMP:${stamp(new Date().toISOString())}`, `DTSTART:${stamp(x.startsAt)}`, `DTEND:${stamp(endOf(x))}`,
    `SUMMARY:${text(x.name)}`, `DESCRIPTION:${text(x.url)}`, ...(x.place ? [`LOCATION:${text(x.place)}`] : []), 'STATUS:CONFIRMED', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
}
export const fileName = (s: string) => s.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 50).toLowerCase() || 'chaggu';
