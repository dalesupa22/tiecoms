/**
 * Escribir por otro canal (CH140): lo que comparten la caja de contestar (Canales.tsx) y la ventana de un correo nuevo (CanalesFicha.tsx).
 * - <AddressRow>: «Para», «Cc» y «Cco» con las personas como fichas; se escribe un nombre o se pega una lista.
 * - useFiles y <FileTray>: adjuntar, soltar o pegar archivos y ver cuáles van.
 * - <FilesIn>: los archivos de un mensaje de otro canal, con la misma cara que los de chaggu.
 * - openPreview: «Así le llega», antes de enviar.
 */
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { MAX_MAIL_FILES, MAX_MAIL_FILES_BYTES, type AttachmentDTO, type MailAddressDTO, type MailThreadDTO } from '@tiecoms/contracts';
import { openOver } from '../actions.tsx';
import { client, useClient } from '../app-client.ts';
import { loadBook, loadMarks, useCanales, type Item, type Staged } from '../canales.ts';
import { isMail, knownMails, mailsIn, matching, type Addr } from '../correo-nuevo.ts';
import { claimFileDrag, clipboardFiles, isFileDrag, nameClipboardFile } from '../file-drop.ts';
import { locale, t } from '../i18n.ts';
import { Icon } from '../icons.tsx';
import { goneAt } from '../left-ui.tsx';
import { ProviderIcon, TeamsIcon, WaIcon } from '../mail-bits.tsx';
import { openMenuAt } from '../menu.tsx';
import { Modal } from '../ui.tsx';
import { AttachmentsView, FileChip, fileSize, isImage, pickFiles } from './Attachments.tsx';
import { RichText } from './RichText.tsx';

const nameOf = (p: MailAddressDTO) => p.name || p.email;
const first = (s: string) => s.split(/[\s@]/)[0]!;

// ---------- Archivos ----------
let fileNo = 0;
const asFile = (f: Staged) => ({ name: f.name, contentType: f.type, sizeBytes: f.size });
/** Los que van con lo que escribo. Lo que no cabe se dice con su nombre, y lo demás sí queda. */
export function useFiles(files: readonly Staged[], set: (l: Staged[]) => void) {
  const [bad, setBad] = useState<string | null>(null), now = useRef(files);
  now.current = files;
  const add = (list: Iterable<File>) => {
    const next = [...now.current]; let no: string | null = null;
    for (const raw of list) {
      const f = nameClipboardFile(raw), name = f.name || t('mail.f.attachments');
      if (next.some((x) => x.name === name && x.size === f.size)) continue;
      if (!f.size) no = t('ch.fileEmpty', { name });
      else if (next.length >= MAX_MAIL_FILES) no = t('ch.filesMax', { n: MAX_MAIL_FILES });
      else if (next.reduce((n, x) => n + x.size, f.size) > MAX_MAIL_FILES_BYTES) no = t('ch.filesBig', { name, size: fileSize(f.size) });
      else next.push({ key: `f${++fileNo}`, name, type: f.type || 'application/octet-stream', size: f.size, blob: f });
    }
    now.current = next; setBad(no); set(next);
  };
  return { bad, add, pick: () => pickFiles('any', add), remove: (key: string) => { setBad(null); set(now.current.filter((f) => f.key !== key)); } };
}
/** Soltar archivos encima, o pegarlos, es adjuntarlos. */
export const takesFiles = (add: (l: File[]) => void, setOver?: (on: boolean) => void) => ({
  onDragOver: (e: React.DragEvent) => { if (claimFileDrag(e)) setOver?.(true); },
  onDragLeave: (e: React.DragEvent) => { if (!e.relatedTarget || !e.currentTarget.contains(e.relatedTarget as Node)) setOver?.(false); },
  onDrop: (e: React.DragEvent) => { if (!isFileDrag(e.dataTransfer)) return; e.preventDefault(); e.stopPropagation(); setOver?.(false); add([...e.dataTransfer.files]); },
  onPaste: (e: React.ClipboardEvent) => { const files = clipboardFiles(e.clipboardData); if (files.length) { e.preventDefault(); add(files); } },
});
function usePicture(blob: Blob | undefined, type: string): string | null {
  const [url, setUrl] = useState<string | null>(null), on = !!blob && isImage({ contentType: type }) && blob.size < 15 * 1024 * 1024;
  useEffect(() => { if (!on) return setUrl(null); const x = URL.createObjectURL(blob!); setUrl(x); return () => URL.revokeObjectURL(x); }, [blob, on]);
  return url;
}
export function FileTray({ files, onRemove }: { files: readonly Staged[]; onRemove?: (key: string) => void }) {
  return files.length ? <div className="att-tray ch-tray" role="group" aria-label={t('ch.attached')}>{files.map((f) => <Tray key={f.key} f={f} onRemove={onRemove && (() => onRemove(f.key))} />)}</div> : null;
}
function Tray({ f, onRemove }: { f: Staged; onRemove?: () => void }) {
  const url = usePicture(f.blob, f.type);
  return url ? <div className="att-draft img" title={`${f.name} · ${fileSize(f.size)}`}><img src={url} alt={f.name} />{onRemove && <button type="button" className="att-x" aria-label={`${t('att.remove')}: ${f.name}`} onClick={onRemove}>×</button>}</div>
    : <div className="att-draft file" title={f.name}><FileChip a={asFile(f)} onRemove={onRemove} /></div>;
}
type Got = Item['files'][number];
/** Uno que acabo de mandar: se abre el que tengo aquí. */
function Mine({ f }: { f: Got }) {
  const url = usePicture(f.blob, f.type);
  const open = () => { const x = URL.createObjectURL(f.blob!), l = document.createElement('a'); l.href = x; if (url || f.type === 'application/pdf') { l.target = '_blank'; l.rel = 'noopener'; } else l.download = f.name; l.click(); setTimeout(() => URL.revokeObjectURL(x), 60_000); };
  return url ? <button type="button" className="ch-pic" aria-label={f.name} onClick={open}><img src={url} alt="" /></button>
    : <button type="button" className="att-file-btn" title={f.name} onClick={open}><FileChip a={{ name: f.name, contentType: f.type, sizeBytes: f.size ?? f.blob!.size }} /></button>;
}
/** Uno que vive en otra parte (los de Teams, en SharePoint): se abre allá, con la cuenta de cada quien. */
export const FileThere = ({ f }: { f: Pick<Got, 'name' | 'url'> }) => <a className="ch-file" href={f.url} target="_blank" rel="noopener noreferrer" title={f.name}><Icon name="clip" size={15} /><span className="ellipsis">{f.name}</span></a>;
/** Una foto muy pesada no se trae sola: se ve como archivo hasta que la abran. */
const HEAVY = 6 * 1024 * 1024;
/** Los de un mensaje de otro canal. Los de mi buzón se bajan al verlos; no se guardan en chaggu. */
export function FilesIn({ id, files }: { id: string; files: readonly Got[] }) {
  const there = useMemo(() => files.flatMap((f, n): AttachmentDTO[] => (f.path ? [{ id: `${id}/${n}`, name: f.name, contentType: isImage({ contentType: f.type }) && (f.size ?? 0) > HEAVY ? 'application/octet-stream' : f.type, sizeBytes: f.size ?? 0, width: null, height: null, url: f.path, thumbUrl: null }] : [])), [id, files]);
  const mine = files.filter((f) => f.blob), rest = files.filter((f) => !f.path && !f.blob);
  return (
    <>
      {there.length > 0 && <AttachmentsView list={there} plain />}
      {mine.length > 0 && <div className="att-wrap">{mine.map((f, n) => <Mine key={n} f={f} />)}</div>}
      {rest.map((f, n) => (f.url ? <FileThere key={n} f={f} /> : <span key={n} className="ch-file"><Icon name="clip" size={15} /><span className="ellipsis">{f.name}</span></span>))}
    </>
  );
}

// ---------- A quién ----------
/** Todos los correos que ya conozco, para proponerlos al escribir. */
export function useKnownMails(): Addr[] {
  const d = useClient((s) => s.data), book = useCanales((s) => s.book), lists = useCanales((s) => s.lists), around = useCanales((s) => s.mailAround), marks = useCanales((s) => s.marks);
  useEffect(() => { void loadBook(); void loadMarks(); }, []);
  return useMemo(() => { const threads: MailThreadDTO[] = [...Object.values(lists), ...Object.values(around)].flatMap((x) => x.data?.threads ?? []); return d ? knownMails(d, book, threads, threads.map((x) => x.accountEmail), (p) => goneAt(d, book, marks, p.email)) : []; }, [d?.people, d?.former, book, lists, around, marks]);
}
/** Un renglón de personas. `onText`: lo que quedó escrito y todavía no es un correo; con eso no se puede enviar. */
export function AddressRow({ label, list, onChange, known, taken, auto, hint, onText, children }: { label: string; list: readonly Addr[]; onChange: (l: Addr[]) => void; known: readonly Addr[]; /** Ya están en algún renglón. */ taken: ReadonlySet<string>; auto?: boolean; hint?: string; onText?: (s: string) => void; children?: ReactNode }) {
  const [text, setText] = useState(''), [at, setAt] = useState(0), [on, setOn] = useState(false), input = useRef<HTMLInputElement>(null), id = useId();
  const write = (v: string) => { setText(v); setAt(0); onText?.(v.trim()); };
  const more = (l: readonly Addr[]) => { const has = new Set(list.map((p) => p.email)), next = l.filter((p) => !has.has(p.email) && has.add(p.email)).map((p) => { const k = known.find((x) => x.email === p.email); return k ? { ...k, name: k.name ?? p.name } : p; }); if (next.length) onChange([...list, ...next]); };
  const fits = on ? matching(known, text, taken) : [], typed = text.trim().toLowerCase(), own = on && isMail(typed) && !taken.has(typed) && !fits.some((p) => p.email === typed), options: Addr[] = own ? [{ email: typed, name: null }, ...fits] : fits, open = options.length > 0;
  const take = (p: Addr) => { more([p]); write(''); input.current?.focus(); };
  /** Lo escrito, si ya es un correo. Dice si no quedó nada a medias. */
  const settle = () => { const { list: got, rest } = mailsIn(text); if (got.length) more(got); if (got.length || !rest) write(rest); return !rest; };
  const key = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); setAt((n) => (n + (e.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length); }
    else if (open && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setOn(false); }
    else if (e.key === 'Enter' || (e.key === 'Tab' && !e.shiftKey && text.trim())) { if (open) { e.preventDefault(); take(options[at] ?? options[0]!); } else if (text.trim()) { e.preventDefault(); settle(); } else if (e.key === 'Enter') e.preventDefault(); }
    else if (e.key === ',' || e.key === ';' || (e.key === ' ' && isMail(text.trim()))) { if (text.trim() && mailsIn(text).list.length) { e.preventDefault(); settle(); } }
    else if (e.key === 'Backspace' && !text && list.length) { e.preventDefault(); onChange(list.slice(0, -1)); }
  };
  const swap = (el: HTMLElement, p: Addr, all: readonly Addr[]) => { const r = el.getBoundingClientRect(); openMenuAt(r.left, r.bottom + 4, all.map((x) => ({ label: x.email, icon: x.email === p.email ? '✓' : undefined, onSelect: () => onChange(list.map((y) => (y.email === p.email ? x : y))) }))); };
  const bad = !!text.trim() && !on;
  return (
    <div className={`ch-addr ${bad ? 'is-bad' : ''}`} onMouseDown={(e) => { if (e.target === e.currentTarget || (e.target as HTMLElement).classList.contains('ch-addr-in')) { e.preventDefault(); input.current?.focus(); } }}>
      <label className="ch-addr-l" htmlFor={id}>{label}</label>
      <div className="ch-addr-in">
        {list.map((p) => {
          const also = p.personId ? known.filter((x) => x.personId === p.personId) : [], gone = known.some((x) => x.gone && x.email === p.email);
          return (
            <span key={p.email} className={`ch-person ${gone ? 'is-gone' : ''}`} title={gone ? `${p.email} · ${t('left.short')}` : p.email}>
              {also.length > 1 ? <button type="button" className="ch-person-n" aria-haspopup="menu" title={t('ch.otherMail')} onClick={(e) => swap(e.currentTarget, p, also)}><span className="ellipsis">{nameOf(p)}</span><small className="ellipsis">{p.email}</small><Icon name="down" size={13} /></button>
                : <span className="ch-person-n"><span className="ellipsis">{nameOf(p)}</span>{p.name && list.length < 3 && <small className="ellipsis">{p.email}</small>}</span>}
              <button type="button" className="ch-person-x" aria-label={t('ch.takeOff', { name: nameOf(p) })} onClick={() => { onChange(list.filter((x) => x.email !== p.email)); input.current?.focus(); }}>×</button>
            </span>
          );
        })}
        <input ref={input} id={id} value={text} autoFocus={auto} autoComplete="off" autoCapitalize="none" spellCheck={false} inputMode="email" role="combobox" aria-expanded={open} aria-controls={`${id}l`} aria-autocomplete="list" aria-activedescendant={open ? `${id}-${at}` : undefined} aria-invalid={bad || undefined}
          placeholder={list.length ? ' ' : hint ?? t('ch.addrPh')} onChange={(e) => { setOn(true); write(e.target.value); }} onKeyDown={key} onFocus={() => setOn(true)} onBlur={() => { settle(); setOn(false); }}
          onPaste={(e) => { const got = mailsIn(e.clipboardData.getData('text')); if (got.list.length) { e.preventDefault(); more(got.list); write(got.rest); } }} />
      </div>
      {children}
      {open && <div className="ch-addr-list" role="listbox" id={`${id}l`}>{options.map((p, n) => (
        <button key={p.email} type="button" id={`${id}-${n}`} role="option" aria-selected={n === at} tabIndex={-1} className={`ch-opt ${n === at ? 'is-at' : ''} ${p.gone ? 'is-gone' : ''}`} onMouseDown={(e) => e.preventDefault()} onMouseEnter={() => setAt(n)} onClick={() => take(p)}>
          <span className="grow"><b className="ellipsis">{nameOf(p)}</b>{(p.name || p.gone) && <small className="ellipsis">{[p.gone && t('left.short'), p.name && p.email].filter(Boolean).join(' · ')}</small>}</span>
        </button>))}</div>}
    </div>
  );
}

// ---------- Así le llega ----------
export type Via = 'mail' | 'whatsapp' | 'teams';
export interface Look {
  via: Via; /** Con qué nombre y desde qué dirección o número le llega. */ from: { name: string; sub?: string | null }; provider?: MailThreadDTO['provider'];
  to: readonly MailAddressDTO[]; cc?: readonly MailAddressDTO[]; bcc?: readonly MailAddressDTO[]; subject?: string; text: string; files?: readonly Staged[];
  /** Es una respuesta: le llega en el mismo hilo. */ reply?: boolean; /** Es un grupo: lo ven todos los que están. */ group?: boolean; /** Lo que conviene saber antes de enviarlo. */ warn?: readonly string[];
}
const listed = (l: readonly MailAddressDTO[]) => l.map((p) => (p.name ? `${p.name} <${p.email}>` : p.email)).join(', ');
/** Lo mismo que ve quien lo recibe. `then`: lo que se puede hacer desde ahí; «sent», ya salió y solo se mira. */
export const openPreview = (x: Look, then?: { label: string; run: () => void } | 'sent') => openOver((close) => <Preview x={x} then={then} onClose={close} />);
function Preview({ x, then, onClose }: { x: Look; then?: { label: string; run: () => void } | 'sent'; onClose: () => void }) {
  const send = then === 'sent' ? undefined : then;
  const all = [...x.to, ...(x.cc ?? [])], hour = new Date().toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' }), files = x.files ?? [], secret = x.bcc ?? [];
  const title = x.group ? t('ch.lookIn', { name: nameOf(x.to[0]!) }) : all.length + secret.length === 1 ? t('ch.lookOne', { name: first(nameOf(all[0] ?? secret[0]!)) }) : t('ch.look', { n: all.length + secret.length });
  return (
    <Modal title={title} onClose={onClose} className="ch-look">
      {x.via === 'mail' ? (
        <div className="ch-paper">
          <div className="ch-paper-top">{x.provider && <ProviderIcon provider={x.provider} size={18} />}<b>{x.subject || t('mail.noSubject')}</b></div>
          <dl>
            <dt>{t('mail.meta.from')}</dt><dd>{x.from.sub && x.from.sub !== x.from.name ? `${x.from.name} <${x.from.sub}>` : x.from.name}</dd>
            {x.to.length > 0 && <><dt>{t('ch.mailTo')}</dt><dd>{listed(x.to)}</dd></>}
            {!!x.cc?.length && <><dt>{t('ch.cc')}</dt><dd>{listed(x.cc)}</dd></>}
          </dl>
          {x.text && <div className="ch-paper-text">{x.text}</div>}
          <FileTray files={files} />
          {x.reply && <p className="ch-paper-end">{t('ch.lookThread')}</p>}
        </div>
      ) : (
        <div className={`ch-phone is-${x.via}`}>
          <div className="ch-phone-top">{x.via === 'whatsapp' ? <WaIcon size={20} /> : <TeamsIcon size={20} />}<span className="grow"><b className="ellipsis">{x.from.name}</b>{x.from.sub && <small className="ellipsis">{x.from.sub}</small>}</span></div>
          <div className="ch-phone-in"><div className="ch-phone-msg"><RichText text={x.text} /><time>{hour}</time></div></div>
        </div>
      )}
      {secret.length > 0 && <p className="ch-secret"><Icon name="lock" size={13} /> {t('ch.lookBcc', { who: listed(secret) })}</p>}
      {x.warn?.map((w) => <p key={w} className="ch-secret">{w}</p>)}
      {send ? <div className="modal-actions"><button type="button" className="btn ghost" onClick={onClose}>{t('ch.keepWriting')}</button><button type="button" className="btn primary" autoFocus onKeyDown={(e) => { if (e.repeat) e.preventDefault(); }} onClick={() => { onClose(); send.run(); }}><Icon name="send" size={16} /> {send.label}</button></div>
        : <div className="modal-actions"><button type="button" className="btn primary" autoFocus onClick={onClose}>{t(then === 'sent' ? 'common.close' : 'ch.keepWriting')}</button></div>}
    </Modal>
  );
}
