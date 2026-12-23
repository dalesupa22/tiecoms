import type { AskProofDTO } from '@tiecoms/contracts';
import { locale, t } from './i18n.ts';

/**
 * La constancia de un mensaje con acuse o respuesta (CH125): las mismas líneas se ven en pantalla, se copian como
 * texto y se descargan como una página lista para imprimir o guardar en PDF. Dice qué demuestra y qué no.
 */
/** `quote`: lo escribió una persona, y puede traer varios renglones. */
export interface ProofLine { label: string; value: string; mono?: boolean; quote?: boolean }
export interface ProofPerson { name: string; org: string; status: string; ok: boolean; lines: ProofLine[] }
export interface ProofView {
  title: string; lines: { label: string; value: string }[]; text: string; hash: string; files: string[]; people: ProofPerson[];
  withdrawn: string | null; made: string;
}

/** Con segundos y la zona horaria dicha aparte: una constancia no puede dejar dudas de la hora. */
export const proofTime = (iso: string) => new Date(iso).toLocaleString(locale(), { day: 'numeric', month: 'long', year: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' })
  // «a. m.» no se parte entre dos renglones.
  .replace(/\s([ap])\.\s?m\./i, '\u00a0$1.\u00a0m.');
const zoneName = () => {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const offset = new Intl.DateTimeFormat('en', { timeZone: zone, timeZoneName: 'shortOffset' }).formatToParts(new Date()).find((p) => p.type === 'timeZoneName')?.value;
  return offset ? `${zone.replace(/_/g, ' ')} (${offset})` : zone;
};
const size = (n: number) => (n >= 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** Un nombre (de una persona, un chat o un archivo) va siempre en un solo renglón. */
const flat = (s: string) => s.replace(/[\s\u0085]+/g, ' ').trim();

export function proofView(p: AskProofDTO): ProofView {
  const by = (x: { name: string; org: string | null }) => flat([x.name, x.org].filter(Boolean).join(' · '));
  return {
    title: t(`proof.title.${p.kind}`),
    lines: [
      { label: t('proof.from'), value: by(p.author) },
      { label: t('proof.chat'), value: p.conversationName === null ? t('proof.direct') : flat(p.conversationName) },
      { label: t('proof.sent'), value: proofTime(p.sentAt) },
    ],
    text: p.text, hash: p.textSha256, files: p.attachments.map((a) => `${flat(a.name)} · ${size(a.sizeBytes)}`),
    people: p.people.map((x) => ({
      name: flat(x.name), org: flat(x.org ?? ''), ok: !!x.doneAt && x.how !== 'declined',
      status: x.how === 'declined' ? t('ask.how.declined') : x.doneAt ? `${t(`proof.done.${p.kind}`)}: ${proofTime(x.doneAt)}` : t(p.kind === 'receipt' ? 'proof.pending' : 'proof.pendingAnswer'),
      lines: [
        { label: t('proof.seen'), value: x.seenAt ? proofTime(x.seenAt) : t('proof.notSeen') },
        ...(x.how ? [{ label: t('proof.how'), value: x.how === 'declined' && x.doneAt ? proofTime(x.doneAt) : t(`ask.how.${x.how}`) }] : []),
        ...(x.note ? [{ label: t('ask.cannotTitle'), value: x.note, quote: true }] : []),
        ...(x.replySha256 ? [
          x.reply ? { label: t('proof.reply'), value: x.reply, quote: true } : { label: t('proof.reply'), value: x.reply === null ? t('proof.replyGone') : '—' },
          ...(x.replyChanged && x.reply !== null ? [{ label: '', value: t('proof.replyChanged') }] : []),
          { label: t('proof.hash'), value: x.replySha256, mono: true },
        ] : []),
      ],
    })),
    withdrawn: p.withdrawnAt ? `${t('proof.withdrawn')}: ${proofTime(p.withdrawnAt)}` : null,
    made: `${t('proof.made', { when: proofTime(p.generatedAt) }).replace(/\.$/, '')}. ${t('proof.zone', { zone: zoneName() })}.`,
  };
}

/** Lo que escribió alguien lleva «>» en cada renglón: así, nada de lo que ponga pasa por un renglón de la constancia ni por lo que dijo otra persona. */
const quoted = (s: string, pad = '') => s.split(/\r\n|[\n\r\v\f\u0085\u2028\u2029]/).map((x) => `${pad}>${x && ` ${x}`}`);
export function proofText(v: ProofView): string {
  return [
    v.title.toUpperCase(), '', ...v.lines.map((l) => `${l.label}: ${l.value}`), '', `${t('proof.message')}:`, ...(v.text ? quoted(v.text) : ['—']),
    ...(v.files.length ? ['', `${t('proof.files')}:`, ...v.files.map((f) => `- ${f}`)] : []), '', `${t('proof.hash')}: ${v.hash}`,
    ...(v.withdrawn ? [v.withdrawn] : []), '', `${t('proof.people')}:`,
    ...v.people.flatMap((x) => [`- ${[x.name, x.org].filter(Boolean).join(' · ')}: ${x.status}`, ...x.lines.flatMap((l) => (l.quote ? [`    ${l.label}:`, ...quoted(l.value, '    ')] : [`    ${l.label ? `${l.label}: ` : ''}${l.value}`]))]),
    '', v.made, '', t('proof.legal'),
  ].join('\n');
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
/** Una página que se abre en cualquier navegador, sin conexión. Todo lo que escribieron las personas va escapado. */
export function proofHtml(v: ProofView): string {
  const row = (l: ProofLine) => `<tr><th>${esc(l.label)}</th><td${l.mono ? ' class="mono"' : ''}>${esc(l.value)}</td></tr>`;
  return `<!doctype html><html lang="${locale().slice(0, 2)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(v.title)}</title><style>
@page{size:A4;margin:18mm}*{box-sizing:border-box}body{max-width:760px;margin:32px auto;padding:0 20px;font:14px/1.55 system-ui,sans-serif;color:#1b1917;background:#fff}
header{display:flex;justify-content:space-between;align-items:baseline;gap:16px;border-bottom:2px solid #1b1917;padding-bottom:10px}h1{margin:0;font-size:24px}h2{margin:26px 0 8px;font-size:14px}
table{width:100%;border-collapse:collapse}th{width:34%;padding:5px 12px 5px 0;text-align:left;vertical-align:top;font-weight:500;color:#6d665c}td{padding:5px 0;overflow-wrap:anywhere;white-space:pre-wrap}
blockquote{margin:0;padding:14px 16px;border-left:3px solid #c73a1a;background:#f7f3ec;white-space:pre-wrap;overflow-wrap:anywhere}.mono{font:12px/1.5 ui-monospace,Menlo,monospace}
section{break-inside:avoid;margin:0 0 12px;padding:12px 14px;border:1px solid #ddd6ca;border-radius:10px}section b{font-size:15px}.ok{color:#2f7a45}.no{color:#a14f0e}
footer{margin-top:26px;padding-top:12px;border-top:1px solid #ddd6ca;font-size:12px;color:#6d665c}button{font:inherit;padding:8px 14px;border:0;border-radius:8px;background:#1b1917;color:#fff;cursor:pointer}@media print{.print{display:none}}
</style></head><body><header><h1>${esc(v.title)}</h1><strong>chaggu</strong></header><table>${v.lines.map(row).join('')}</table>
<h2>${esc(t('proof.message'))}</h2><blockquote>${esc(v.text)}</blockquote>${v.files.length ? `<h2>${esc(t('proof.files'))}</h2><ul>${v.files.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>` : ''}
<table>${row({ label: t('proof.hash'), value: v.hash, mono: true })}</table>${v.withdrawn ? `<p>${esc(v.withdrawn)}</p>` : ''}
<h2>${esc(t('proof.people'))}</h2>${v.people.map((x) => `<section><b>${esc(x.name)}</b>${x.org ? ` · ${esc(x.org)}` : ''}<div class="${x.ok ? 'ok' : 'no'}">${esc(x.status)}</div><table>${x.lines.map(row).join('')}</table></section>`).join('')}
<footer><p>${esc(v.made)}</p><p>${esc(t('proof.legal'))}</p></footer><p class="print"><button onclick="window.print()">${esc(t('proof.print'))}</button></p></body></html>`;
}
