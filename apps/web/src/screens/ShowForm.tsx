import { useState, type ReactNode } from 'react';
import { ORG_CONTACTS_MAX, ORG_DOCUMENTS_MAX, ORG_DOCUMENT_BYTES, ORG_DOCUMENT_KINDS, SHOW_GALLERY_MAX, SHOW_LINKS_MAX, SHOW_OFFERS_MAX, siteLabel, socialNet, type OrgContactDTO, type OrgDocumentDTO, type OrgDocumentKind, type OrgOfferDTO, type PersonDTO, type ShowSuggestDTO } from '@tiecoms/contracts';
import type { ShowOwner } from '@tiecoms/client-core';
import { client, useClient } from '../app-client.ts';
import { onYes } from '../asking.tsx';
import { errorText, getLang, t } from '../i18n.ts';
import { Icon } from '../icons.tsx';
import { toast } from '../menu.tsx';
import { paperDays, paperOld, PAPER_FRESH_DAYS, type Lack, type Show } from '../showcase.ts';
import { Banner, NetIcon, photoSrc } from '../showcase-ui.tsx';
import { Avatar, Modal } from '../ui.tsx';
import { GgConsentBanner } from './Assistant.tsx';
import { paperAge } from './Company.tsx';
import { PhotoCropDialog, pickImage, pickImages, shrinkPhoto } from './PhotoCrop.tsx';
import { openEmojiPicker } from './Reactions.tsx';

/** Los campos de la vitrina (CH125 · docs/GRUPOS.md). Los usan el perfil de una empresa y los ajustes de una comunidad. */
const fail = (e: unknown) => { toast(errorText(e)); };
/** Lo que llega tarde (una foto que subía) manda una función: se pone sobre lo que hay, no sobre lo que había al empezar. */
interface Common { owner: ShowOwner; show: Show; set: (p: Partial<Show> | ((now: Show) => Partial<Show>)) => void; /** Empezó (1) o terminó (−1) de subir una foto: mientras tanto no se guarda, o quedaría por fuera. */ hold: (d: 1 | -1) => void }

const WHERE: Record<Lack['field'], string> = { website: '[data-field="website"] > input', links: '.sf-link', offers: '.sf-offer', contacts: '.sf-contact' };
/** Dice qué falta para guardar y lleva a ese campo. */
export function showLack(box: HTMLElement | null, x: Lack) {
  toast(t(`sw.lack.${x.why}`, { what: x.text }));
  const el = box?.querySelectorAll<HTMLElement>(WHERE[x.field])[x.i], input = el?.matches('input') ? el : el?.querySelector<HTMLElement>(x.field === 'offers' && x.why === 'address' ? 'input[inputmode="url"]' : 'input');
  input?.scrollIntoView({ block: 'center' }); input?.focus({ preventScroll: true });
}

/** Un bloque del formulario. `id`: al que llega «Agrega tu…» desde la ficha. */
export const Block = ({ id, title, hint, children }: { id?: string; title: string; hint?: string; children: ReactNode }) => <section className="sf-block" data-field={id}><h4>{title}</h4>{hint && <p className="sf-hint">{hint}</p>}{children}</section>;

/** La portada se cambia sobre ella misma. */
export function CoverField({ owner, show, set, logo, mark, color }: Common & { logo?: string | null; mark: string; color: string }) {
  const [crop, setCrop] = useState<File | null>(null);
  const choose = () => void pickImage().then((f) => { if (f?.type.startsWith('image/')) setCrop(f); else if (f) toast(t('photo.invalid')); });
  return (
    <Block id="cover" title={t('sw.cover')} hint={t(owner.kind === 'community' ? 'sw.coverHowCm' : 'sw.coverHow')}>
      <Banner photo={show.cover} logo={logo} mark={mark} color={color}>
        <button type="button" onClick={choose}><Icon name="photo" size={15} />{t(show.cover ? 'sw.changeCover' : 'sw.addCover')}</button>
        {show.cover && <button type="button" aria-label={t('sw.dropCover')} title={t('sw.dropCover')} onClick={() => set({ cover: null })}><Icon name="trash" size={15} /></button>}
      </Banner>
      {crop && <PhotoCropDialog wide quiet file={crop} title={t('sw.coverFit')} onSave={async (image) => { const cover = await client.addShowPhoto(owner, image); set({ cover }); }} onClose={() => setCrop(null)} />}
    </Block>
  );
}

export function SiteField({ show, set }: Common) {
  const links = show.links, put = (i: number, v: string) => set({ links: links.map((x, j) => (j === i ? v : x)) });
  return (
    <Block id="website" title={t('sw.site')}>
      <input className="input" inputMode="url" autoCapitalize="none" autoCorrect="off" maxLength={300} aria-label={t('sw.site')} placeholder={t('sw.siteHint')} value={show.website} onChange={(e) => set({ website: e.target.value })} />
      <span className="sf-label">{t('sw.links')}</span>
      {links.map((x, i) => (
        <div key={i} className="sf-link">
          <span aria-hidden><NetIcon net={socialNet(/^https?:/i.test(x) ? x : `https://${x}`)} /></span>
          <input className="input grow" inputMode="url" autoCapitalize="none" autoCorrect="off" maxLength={300} aria-label={t('sw.links')} placeholder={t('sw.linkHint')} value={x} autoFocus={!x} onChange={(e) => put(i, e.target.value)} />
          <button type="button" className="icon-btn" aria-label={t('sw.dropLink')} title={t('sw.dropLink')} onClick={() => set({ links: links.filter((_, j) => j !== i) })}><Icon name="close" size={16} /></button>
        </div>
      ))}
      {links.length < SHOW_LINKS_MAX && !links.includes('') && <button type="button" className="btn small sf-add" onClick={() => set({ links: [...links, ''] })}><Icon name="plus" size={15} />{t('sw.addLink')}</button>}
    </Block>
  );
}

/** Cada tarjeta conserva su clave aunque se edite o cambie de lugar: la foto que estaba subiendo cae en la suya. */
const keys = new WeakMap<OrgOfferDTO, number>();
let lastKey = 0;
const keyOf = (o: OrgOfferDTO) => { const k = keys.get(o) ?? ++lastKey; keys.set(o, k); return k; };
const edited = (o: OrgOfferDTO, p: Partial<OrgOfferDTO>) => { const n = { ...o, ...p }; keys.set(n, keyOf(o)); return n; };
export function OffersField({ owner, show, set, hold, title }: Common & { title: string }) {
  const [busy, setBusy] = useState<number | null>(null), list = show.offers;
  const put = (k: number, p: Partial<OrgOfferDTO>) => set((now) => ({ offers: now.offers.map((x) => (keyOf(x) === k ? edited(x, p) : x)) }));
  const photo = async (k: number) => {
    const f = await pickImage(); if (!f) return;
    setBusy(k); hold(1);
    try { const got = await client.addShowPhoto(owner, await shrinkPhoto(f)); put(k, { photo: got }); } catch (e) { fail(e); } finally { setBusy(null); hold(-1); }
  };
  const up = (k: number) => set((now) => { const n = [...now.offers], at = n.findIndex((x) => keyOf(x) === k); if (at > 0) [n[at - 1], n[at]] = [n[at]!, n[at - 1]!]; return { offers: n }; });
  return (
    <Block id="offers" title={title} hint={t('sw.offersHow')}>
      {list.map((o, i) => { const k = keyOf(o); return (
        <div key={k} className="sf-offer">
          <div className="sf-offer-pic">
            <button type="button" className="sf-pic" disabled={busy !== null} aria-label={t('sw.offerPhoto')} title={t('sw.offerPhoto')} onClick={() => void photo(k)}>{busy === k ? <span className="spin" aria-hidden>◌</span> : o.photo ? <img src={photoSrc(o.photo.url)} alt="" /> : <><Icon name="photo" size={19} /><span>{t('sw.offerPhoto')}</span></>}</button>
            {o.photo ? <button type="button" className="link-btn" onClick={() => put(k, { photo: null })}>{t('common.remove')}</button>
              : <button type="button" className="sf-emoji" aria-label="Emoji" title="Emoji" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); openEmojiPicker(r.left, r.bottom + 4, (icon) => put(k, { icon })); }}>{o.icon}</button>}
          </div>
          <div className="grow">
            <input className="input" maxLength={60} value={o.name} placeholder={t('sw.offerName')} aria-label={t('sw.offerName')} autoFocus={!o.name && !o.desc} onChange={(e) => put(k, { name: e.target.value })} />
            <textarea className="input" rows={2} maxLength={200} value={o.desc} placeholder={t('sw.offerDesc')} aria-label={t('sw.offerDesc')} onChange={(e) => put(k, { desc: e.target.value })} />
            <input className="input" inputMode="url" autoCapitalize="none" autoCorrect="off" maxLength={300} value={o.url ?? ''} placeholder={t('sw.offerUrl')} aria-label={t('sw.offerUrl')} onChange={(e) => put(k, { url: e.target.value })} />
          </div>
          <div className="sf-side">
            <button type="button" className="icon-btn" aria-label={t('sw.dropOffer', { name: o.name || String(i + 1) })} title={t('common.remove')} onClick={() => set((now) => ({ offers: now.offers.filter((x) => keyOf(x) !== k) }))}><Icon name="close" size={16} /></button>
            {i > 0 && <button type="button" className="icon-btn sf-up" aria-label={`${t('sw.offerUp')}: ${o.name || i + 1}`} title={t('sw.offerUp')} onClick={() => up(k)}><Icon name="down" size={16} /></button>}
          </div>
        </div>
      ); })}
      {list.length < SHOW_OFFERS_MAX && <button type="button" className="btn small sf-add" onClick={() => set((now) => ({ offers: [...now.offers, { icon: '✨', name: '', desc: '', url: null, photo: null }] }))}><Icon name="plus" size={15} />{t('sw.addOffer')}</button>}
    </Block>
  );
}

export function GalleryField({ owner, show, set, hold }: Common) {
  const [busy, setBusy] = useState(0), list = show.gallery;
  const add = async () => {
    const files = (await pickImages()).filter((f) => f.type.startsWith('image/')).slice(0, SHOW_GALLERY_MAX - list.length);
    if (!files.length) return;
    setBusy(files.length); hold(1);
    for (const f of files) { try { const got = await client.addShowPhoto(owner, await shrinkPhoto(f)); set((now) => ({ gallery: [...now.gallery, got].slice(0, SHOW_GALLERY_MAX) })); } catch (e) { fail(e); } setBusy((n) => n - 1); }
    setBusy(0); hold(-1);
  };
  return (
    <Block id="photos" title={t('sw.photos')} hint={t(owner.kind === 'community' ? 'sw.photosHowCm' : 'sw.photosHow')}>
      {list.length > 0 && <div className="sf-photos">{list.map((p, i) => (
        <figure key={p.id}><img src={photoSrc(p.url)} alt="" /><button type="button" className="icon-btn" aria-label={t('sw.dropPhoto')} title={t('sw.dropPhoto')} onClick={() => set((now) => ({ gallery: now.gallery.filter((x) => x.id !== p.id) }))}><Icon name="close" size={14} /></button>
          <input className="input" maxLength={120} value={p.caption ?? ''} placeholder={t('sw.caption')} aria-label={`${t('sw.caption')} ${i + 1}`} onChange={(e) => { const caption = e.target.value; set((now) => ({ gallery: now.gallery.map((x) => (x.id === p.id ? { ...x, caption } : x)) })); }} /></figure>
      ))}</div>}
      {list.length < SHOW_GALLERY_MAX ? <button type="button" className="btn small sf-add" disabled={busy > 0} onClick={() => void add()}><Icon name="plus" size={15} />{busy ? t('sw.uploading') : t('sw.addPhotos')}</button> : <p className="sf-hint">{t('sw.photoFull', { n: SHOW_GALLERY_MAX })}</p>}
    </Block>
  );
}

// ---------- Solo de una empresa ----------
export function ContactsField({ orgId, list, set }: { orgId: string; list: OrgContactDTO[]; set: (list: OrgContactDTO[]) => void }) {
  const people = useClient((s) => s.data!.people), mine = people.filter((p) => p.orgId === orgId && p.kind === 'human').sort((a, b) => a.name.localeCompare(b.name)), topics = t('sw.topics').split('|');
  const rest = mine.filter((p) => !list.some((c) => c.userId === p.id)), of = (p: PersonDTO, topic: string): OrgContactDTO => ({ userId: p.id, name: p.name, avatarUrl: p.avatarUrl ?? null, title: p.title ?? null, topic });
  const add = () => { const p = rest[0]; if (p) set([...list, of(p, topics.find((x) => !list.some((c) => c.topic === x)) ?? '')]); };
  return (
    <Block id="contacts" title={t('sw.contacts')} hint={t('sw.contactsHow')}>
      <datalist id="sf-topics">{topics.map((x) => <option key={x} value={x} />)}</datalist>
      {list.map((c, i) => {
        const put = (n: OrgContactDTO) => set(list.map((x, j) => (j === i ? n : x))), who = mine.find((p) => p.id === c.userId);
        return (
          <div key={i} className="sf-contact">
            <Avatar person={who ?? ({ id: c.userId, name: c.name, avatarUrl: c.avatarUrl } as PersonDTO)} org={null} size={36} />
            <input className="input" list="sf-topics" maxLength={40} value={c.topic} placeholder={t('sw.topic')} aria-label={`${t('sw.topic')}: ${c.name}`} onChange={(e) => put({ ...c, topic: e.target.value })} />
            <select className="input" value={c.userId} aria-label={t('sw.addContact')} onChange={(e) => { const p = mine.find((x) => x.id === e.target.value); if (p) put(of(p, c.topic)); }}>{!who && <option value={c.userId}>{c.name}</option>}{mine.filter((p) => p.id === c.userId || rest.includes(p)).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
            <button type="button" className="icon-btn" aria-label={t('sw.dropContact', { name: c.name })} title={t('common.remove')} onClick={() => set(list.filter((_, j) => j !== i))}><Icon name="close" size={16} /></button>
          </div>
        );
      })}
      {rest.length > 0 && list.length < ORG_CONTACTS_MAX && <button type="button" className="btn small sf-add" onClick={add}><Icon name="plus" size={15} />{t('sw.addContact')}</button>}
    </Block>
  );
}

/** Los papeles se guardan al subirlos: no esperan al botón de guardar. */
export function PapersField({ orgId, list, set }: { orgId: string; list: OrgDocumentDTO[]; set: (list: OrgDocumentDTO[]) => void }) {
  const [adding, setAdding] = useState(false);
  const drop = (x: OrgDocumentDTO) => onYes(t('sw.paperDropAsk', { name: x.name }), t('common.remove'), () => client.removeCompanyDocument(orgId, x.id).then(set, fail));
  return (
    <Block id="papers" title={t('sw.papers')} hint={t('sw.papersOpen')}>
      {list.map((x) => (
        <div key={x.id} className="sf-paper"><Icon name="clip" size={17} /><span className="grow"><b className="ellipsis">{x.name}</b><span>{[t(`sw.paper.${x.kind}`), paperAge(paperDays(x))].filter(Boolean).join(' · ')}{paperOld(x) && <em> · {t('sw.paperOldHow', { n: PAPER_FRESH_DAYS })}</em>}</span></span>
          <button type="button" className="icon-btn" aria-label={`${t('common.remove')}: ${x.name}`} title={t('common.remove')} onClick={() => drop(x)}><Icon name="trash" size={16} /></button></div>
      ))}
      {adding ? <PaperForm orgId={orgId} have={list} onDone={(l) => { if (l) set(l); setAdding(false); }} /> : list.length < ORG_DOCUMENTS_MAX && <button type="button" className="btn small sf-add" onClick={() => setAdding(true)}><Icon name="plus" size={15} />{t('sw.addPaper')}</button>}
    </Block>
  );
}
function PaperForm({ orgId, have, onDone }: { orgId: string; have: OrgDocumentDTO[]; onDone: (list: OrgDocumentDTO[] | null) => void }) {
  const [kind, setKind] = useState<OrgDocumentKind>(() => ORG_DOCUMENT_KINDS.find((k) => !have.some((x) => x.kind === k)) ?? 'other'), [file, setFile] = useState<File | null>(null), [date, setDate] = useState(''), [busy, setBusy] = useState(false);
  const one = kind !== 'brochure' && kind !== 'other', today = new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
  const save = () => {
    if (!file) return;
    if (file.size > ORG_DOCUMENT_BYTES) return toast(t('sw.paperTypes'));
    setBusy(true);
    const name = one ? t(`sw.paper.${kind}`) : file.name.replace(/\.[a-z0-9]{2,5}$/i, '').slice(0, 120) || t(`sw.paper.${kind}`);
    client.addCompanyDocument(orgId, file, { kind, name, ...(date ? { issuedOn: date } : {}) }).then(onDone, (e) => { fail(e); setBusy(false); });
  };
  return (
    <div className="sf-paper-form">
      <label className="field"><span>{t('sw.paperKind')}</span><select className="input" value={kind} onChange={(e) => setKind(e.target.value as OrgDocumentKind)}>{ORG_DOCUMENT_KINDS.map((k) => <option key={k} value={k}>{t(`sw.paper.${k}`)}</option>)}</select></label>
      <label className="field"><span>{t('sw.paperDate')}</span><input className="input" type="date" max={today} value={date} onChange={(e) => setDate(e.target.value)} /></label>
      <input className="sf-file" type="file" accept="application/pdf,image/png,image/jpeg,image/webp" aria-label={t('sw.addPaper')} onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
      <span className="sf-hint">{t('sw.paperTypes')}{one && have.some((x) => x.kind === kind) ? ` ${t('sw.paperSame')}` : ''}</span>
      <div className="row"><button type="button" className="btn small ghost" disabled={busy} onClick={() => onDone(null)}>{t('common.cancel')}</button><button type="button" className="btn small primary" disabled={busy || !file} onClick={save}>{busy ? t('sw.uploading') : t('sw.paperUp')}</button></div>
    </div>
  );
}

// ---------- «Tráelo de tu página web» ----------
export type Brought = Partial<Pick<ShowSuggestDTO, 'tagline' | 'description' | 'industry' | 'city' | 'founded' | 'color' | 'cover' | 'logo' | 'links' | 'offers'>> & { website: string };
type Part = Exclude<keyof Brought, 'website'>;
/** `has`: lo que ya estaba escrito; eso viene sin marcar, para no pisarlo. `only`: lo que tiene dónde ponerse. */
export function SiteImport({ owner, website, has, only, onUse }: { owner: ShowOwner; website: string; has: Partial<Record<Part, boolean>>; only: readonly Part[]; onUse: (x: Brought) => void | Promise<void> }) {
  const [url, setUrl] = useState<string | null>(null), [busy, setBusy] = useState(false), [got, setGot] = useState<ShowSuggestDTO | null>(null), typed = url ?? website, ai = useClient((s) => s.data?.me.aiConsent === true);
  const read = () => {
    if (!typed.trim() || busy) return;
    setBusy(true);
    client.suggestShow(owner, typed.trim(), getLang() === 'en' ? 'en' : 'es').then(setGot, fail).finally(() => setBusy(false));
  };
  return (
    <section className="sf-from">
      <b><Icon name="spark" size={17} />{t('sw.from')}</b>
      <p>{t('sw.fromHow')}</p>
      <div className="sf-from-go"><input className="input grow" inputMode="url" autoCapitalize="none" autoCorrect="off" value={typed} placeholder={t('sw.siteHint')} aria-label={t('sw.site')} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); read(); } }} />
        <button type="button" className="btn primary" disabled={busy || typed.trim().length < 4} onClick={read}>{t(busy ? 'sw.fromBusy' : 'sw.fromGo')}</button></div>
      {!ai && <GgConsentBanner />}
      {got && <Found got={got} has={has} only={only} onClose={() => setGot(null)} onUse={onUse} />}
    </section>
  );
}
function Found({ got, has, only, onClose, onUse }: { got: ShowSuggestDTO; has: Partial<Record<Part, boolean>>; only: readonly Part[]; onClose: () => void; onUse: (x: Brought) => void | Promise<void> }) {
  const view: Record<Part, { label: string; body: ReactNode } | null> = {
    cover: got.cover && { label: t('sw.cover'), body: <img className="sf-got-cover" src={photoSrc(got.cover.url)} alt="" /> },
    logo: got.logo && { label: t('sw.f.logo'), body: <img className="sf-got-logo" src={photoSrc(got.logo.url)} alt="" /> },
    tagline: got.tagline ? { label: t('sw.f.tagline'), body: got.tagline } : null, description: got.description ? { label: t('sw.f.description'), body: got.description } : null,
    industry: got.industry ? { label: t('sw.f.industry'), body: got.industry } : null, city: got.city ? { label: t('sw.f.city'), body: got.city } : null, founded: got.founded ? { label: t('sw.f.founded'), body: got.founded } : null,
    color: got.color ? { label: t('sw.f.color'), body: <span className="sf-got-color" style={{ background: got.color }}>{got.color}</span> } : null,
    links: got.links.length ? { label: t('sw.links'), body: got.links.map(siteLabel).join(' · ') } : null,
    offers: got.offers.length ? { label: t('sw.offers'), body: <ul>{got.offers.map((o) => <li key={o.name}>{o.icon} <b>{o.name}</b>{o.desc && ` — ${o.desc}`}</li>)}</ul> } : null,
  };
  const all = only.filter((k) => view[k]), [on, setOn] = useState<ReadonlySet<Part>>(() => new Set(all.filter((k) => !has[k]))), [busy, setBusy] = useState(false);
  const flip = (k: Part) => setOn((s) => { const n = new Set(s); if (!n.delete(k)) n.add(k); return n; });
  const use = async () => {
    setBusy(true);
    try { await onUse({ website: got.website, ...Object.fromEntries(all.filter((k) => on.has(k)).map((k) => [k, got[k]])) }); toast(t('sw.fromUsed')); onClose(); } catch (e) { fail(e); setBusy(false); }
  };
  return (
    <Modal title={t('sw.fromTitle', { site: siteLabel(got.website) })} onClose={onClose} className="sf-found">
      <p className="sf-hint">{t(all.length ? 'sw.fromPick' : 'sw.fromNone')}</p>
      <div className="sf-got">{all.map((k) => <label key={k} className={on.has(k) ? 'is-on' : ''}><input type="checkbox" checked={on.has(k)} onChange={() => flip(k)} /><span className="grow"><b>{view[k]!.label}</b><span className="sf-got-body">{view[k]!.body}</span></span></label>)}</div>
      <div className="modal-actions"><button type="button" className="btn ghost" disabled={busy} onClick={onClose}>{t(all.length ? 'common.cancel' : 'common.close')}</button>{all.length > 0 && <button type="button" className="btn primary" disabled={busy || !on.size} onClick={() => void use()}>{t(busy ? 'common.wait' : 'sw.fromUse')}</button>}</div>
    </Modal>
  );
}
