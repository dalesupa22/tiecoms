import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { siteLabel, socialNet, type OrgOfferDTO, type ShowPhotoDTO, type SocialNet } from '@tiecoms/contracts';
import { openCard } from './actions.tsx';
import { apiUrl } from './app-client.ts';
import { t } from './i18n.ts';
import { Icon } from './icons.tsx';
import { InOverlayHost } from './overlay-host.tsx';
import { ImageViewer } from './screens/ImageViewer.tsx';
import { webUrl } from './showcase.ts';
import { Modal } from './ui.tsx';
import './showcase.css';

/** La vitrina de una empresa o de una comunidad (CH125 · docs/GRUPOS.md). La pintan igual su ficha, su página y la vista previa del formulario. */
export const photoSrc = (url: string) => (url.startsWith('/api/') ? apiUrl(url) : url);

/** Las fotos en grande, con las flechas para pasar de una a otra. */
function PhotoViewer({ photos, start, onClose }: { photos: readonly ShowPhotoDTO[]; start: number; onClose: () => void }) {
  // Si quien administra quita fotos mientras alguien las mira, queda la última que haya; sin ninguna, se cierra.
  const [want, setI] = useState(start), [failed, setFailed] = useState(false), i = Math.min(want, photos.length - 1), p = photos[i], url = p ? photoSrc(p.url) : '';
  useEffect(() => { if (!p) onClose(); }, [!p]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!p) return null;
  const go = (to: number) => () => { setFailed(false); setI(to); };
  const save = () => void fetch(url).then((r) => r.blob()).then((b) => { const a = document.createElement('a'), href = URL.createObjectURL(b); a.href = href; a.download = p.caption || 'foto'; a.click(); setTimeout(() => URL.revokeObjectURL(href), 30_000); }).catch(() => setFailed(true));
  return createPortal(<InOverlayHost><ImageViewer key={p.id} name={p.caption ?? ''} url={url} failed={failed} count={photos.length > 1 ? t('att.count', { i: i + 1, n: photos.length }) : ''} onClose={onClose} onDownload={save}
    onPrevious={i > 0 ? go(i - 1) : undefined} onNext={i < photos.length - 1 ? go(i + 1) : undefined} imageMenu={() => []} /></InOverlayHost>, document.body);
}

/** La portada. Sin foto se arma una con su color y su logo: nunca queda un hueco gris. */
export function Banner({ photo, logo, mark, color, children }: { photo?: ShowPhotoDTO | null; logo?: string | null; mark: string; color: string; children?: ReactNode }) {
  const [open, setOpen] = useState(false), see = useRef<HTMLButtonElement>(null);
  return (
    <div className={`sw-banner ${photo ? '' : 'is-made'}`} style={{ '--c': color } as CSSProperties}>
      {photo ? <button ref={see} type="button" className="sw-banner-open" aria-label={t('sw.seeCover')} onClick={() => setOpen(true)}><img src={photoSrc(photo.url)} alt="" draggable={false} /></button>
        : <span className="sw-made" aria-hidden>{logo ? <img src={photoSrc(logo)} alt="" draggable={false} /> : <b>{mark}</b>}</span>}
      {children && <div className="sw-banner-tools">{children}</div>}
      {open && photo && <PhotoViewer photos={[photo]} start={0} onClose={() => { setOpen(false); see.current?.focus({ preventScroll: true }); }} />}
    </div>
  );
}

const NET_NAME: Record<Exclude<SocialNet, 'web'>, string> = { linkedin: 'LinkedIn', instagram: 'Instagram', facebook: 'Facebook', x: 'X', youtube: 'YouTube', tiktok: 'TikTok', whatsapp: 'WhatsApp' };
/** Cada red con un trazo propio y sencillo: se reconoce sin depender de su logo. */
export function NetIcon({ net, size = 17 }: { net: SocialNet; size?: number }) {
  if (net === 'whatsapp') return <Icon name="whatsapp" size={size} />;
  if (net === 'web') return <Icon name="link" size={size} />;
  const line = { fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden focusable="false">
      {net === 'linkedin' ? <><path {...line} strokeWidth={2.6} d="M6 10v8M11 18v-8M11 13.5c0-2 1.4-3.6 3.5-3.6S18 11.3 18 13.5V18" /><circle cx="6" cy="6" r="1.7" fill="currentColor" /></>
        : net === 'instagram' ? <><rect {...line} x="4" y="4" width="16" height="16" rx="5" /><circle {...line} cx="12" cy="12" r="3.6" /><circle cx="16.7" cy="7.3" r="1.2" fill="currentColor" /></>
        : net === 'facebook' ? <path {...line} strokeWidth={2.8} d="M15.5 5H14a3 3 0 0 0-3 3v12M8 12.5h6.5" />
        : net === 'x' ? <path {...line} strokeWidth={2.4} d="M5 5l14 14M19 5L5 19" />
        : net === 'youtube' ? <><rect {...line} x="3" y="6" width="18" height="12" rx="4" /><path d="M10.5 9.5v5l4-2.5z" fill="currentColor" /></>
        : <path {...line} strokeWidth={2.4} d="M13 4v11.2a3.4 3.4 0 1 1-3.4-3.4M13 4c.3 2.7 2.2 4.5 5 4.7" />}
    </svg>
  );
}
/** Su página y sus redes: siempre de internet, siempre en otra pestaña. */
export function Sites({ website, links = [], name }: { website?: string | null; links?: readonly string[]; name: string }) {
  const site = website ? webUrl(website) : null, rest = links.map(webUrl).filter((x): x is string => !!x);
  if (!site && !rest.length) return null;
  const out = { target: '_blank', rel: 'noreferrer noopener' };
  return (
    <div className="sw-sites">
      {site && <a className="sw-site" href={site} title={site} {...out}><Icon name="globe" size={16} /><span className="ellipsis">{siteLabel(site)}</span><Icon name="open" size={13} /></a>}
      {rest.map((l) => { const net = socialNet(l), label = net === 'web' ? siteLabel(l) : t('sw.netOf', { net: NET_NAME[net], name }); return <a key={l} className="sw-net" href={l} aria-label={label} title={label} {...out}><NetIcon net={net} /></a>; })}
    </div>
  );
}

/** Un texto largo se corta a cuatro renglones, con «Leer más» solo si de verdad queda algo escondido. */
export function LongText({ text, className = '' }: { text: string; className?: string }) {
  const [all, setAll] = useState(false), [long, setLong] = useState(false), id = useId();
  return <><p id={id} className={`sw-text ${all ? '' : 'is-cut'} ${className}`} ref={(el) => { if (el && !all) { const more = el.scrollHeight > el.clientHeight + 2; if (more !== long) setLong(more); } }}>{text}</p>
    {(long || all) && <button type="button" className="info-more sw-more" aria-expanded={all} aria-controls={id} onClick={() => setAll(!all)}>{t(all ? 'sw.readLess' : 'sw.readMore')}</button>}</>;
}

/** Lo que ofrece, en tarjetas: con su foto o, si no hay, con su emoji sobre el color de la empresa. */
export function Offers({ list, color, n = 4, onOpen }: { list: readonly OrgOfferDTO[]; color: string; n?: number; onOpen?: (o: OrgOfferDTO) => void }) {
  const [all, setAll] = useState(false), shown = all || list.length <= n ? list : list.slice(0, n), Card = onOpen ? 'button' : 'div';
  return (
    <>
      <div className={`sw-offers ${list.length === 1 ? 'is-one' : ''}`} style={{ '--c': color } as CSSProperties}>
        {shown.map((o, i) => (
          <Card key={`${o.name}${i}`} {...(onOpen ? { type: 'button' as const, onClick: () => onOpen(o) } : {})} className="sw-offer">
            <span className="sw-offer-pic">{o.photo ? <img src={photoSrc(o.photo.url)} alt="" loading="lazy" draggable={false} /> : <span aria-hidden>{o.icon}</span>}{o.tag && <span className="sw-tag">{o.tag}</span>}</span>
            <span className="sw-offer-text"><b>{o.name}</b>{o.desc && <span>{o.desc}</span>}</span>
          </Card>
        ))}
      </div>
      {list.length > n && <button type="button" className="info-more sw-more" aria-expanded={all} onClick={() => setAll(!all)}>{all ? t('info.less') : t('info.more', { n: list.length - n })}</button>}
    </>
  );
}
/** Una tarjeta abierta: todo el texto, el enlace y qué hacer si me interesa. `ask`: no va en la mía. */
export const openOffer = (o: OrgOfferDTO, about: { name: string; color: string; ask?: (el: HTMLElement) => void; schedule?: (el: HTMLElement) => void }) => openCard((close) => {
  const link = o.url ? webUrl(o.url) : null;
  return (
    <Modal title={about.name} onClose={close} className="card-modal sw-offer-modal">
      <div className="info" style={{ '--c': about.color } as CSSProperties}>
        <div className={`sw-offer-big ${o.photo ? '' : 'is-icon'}`}>{o.photo ? <img src={photoSrc(o.photo.url)} alt="" /> : <span aria-hidden>{o.icon}</span>}</div>
        <div><h4 className="sw-offer-name">{o.name}{o.tag && <span className="tag">{o.tag}</span>}</h4>{o.desc && <p className="sw-text">{o.desc}</p>}</div>
        <div className="sw-offer-go">
          {about.ask && <button type="button" className="btn accent" onClick={(e) => about.ask!(e.currentTarget)}><Icon name="mail" size={17} />{t('sw.interested')}</button>}
          {about.schedule && <button type="button" className="btn" onClick={(e) => about.schedule!(e.currentTarget)}><Icon name="calendar" size={17} />{t('sw.schedule')}</button>}
          {link && <a className="btn" href={link} target="_blank" rel="noreferrer noopener"><Icon name="open" size={16} />{t('sw.visit')}</a>}
        </div>
        {about.ask && <p className="sw-fine">{t('sw.askHow')}</p>}
      </div>
    </Modal>
  );
});

/** Fotos y casos: la primera en grande; las que no caben, detrás del «+N». */
export function Gallery({ photos }: { photos: readonly ShowPhotoDTO[] }) {
  const [at, setAt] = useState<number | null>(null), back = useRef<HTMLElement | null>(null), shown = photos.slice(0, 5), more = photos.length - shown.length;
  useEffect(() => { if (!photos.length) setAt(null); }, [photos.length]);
  if (!photos.length) return null;
  return (
    <>
      <div className={`sw-photos n-${shown.length}`}>
        {shown.map((p, i) => {
          const last = more > 0 && i === shown.length - 1;
          return (
            <button key={p.id} type="button" aria-label={last ? t('sw.morePhotos', { n: more + 1 }) : p.caption || t('sw.photoN', { i: i + 1, n: photos.length })} onClick={(e) => { back.current = e.currentTarget; setAt(i); }}>
              <img src={photoSrc(p.url)} alt="" loading="lazy" draggable={false} />
              {last ? <b>+{more + 1}</b> : p.caption && <span>{p.caption}</span>}
            </button>
          );
        })}
      </div>
      {at !== null && <PhotoViewer photos={photos} start={at} onClose={() => { setAt(null); back.current?.focus({ preventScroll: true }); }} />}
    </>
  );
}
