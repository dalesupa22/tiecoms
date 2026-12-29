import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { CommunityCompanyDTO, CommunityDTO, OrgOfferDTO, ShowPhotoDTO, WorkspaceDTO } from '@tiecoms/contracts';
import { openCard } from '../actions.tsx';
import { client, useClient } from '../app-client.ts';
import { CompanyLogo, communityColor } from '../companies-ui.tsx';
import type { Company } from '../companies.ts';
import { prefill } from '../drafts.ts';
import { errorText, t, tn } from '../i18n.ts';
import { Icon } from '../icons.tsx';
import { openCompany } from '../later.tsx';
import { toast } from '../menu.tsx';
import { navigate } from '../router.ts';
import { addLinks, addOffers, findFirms, lacking, mergeForm, same, showOf, showPatch, type Show } from '../showcase.ts';
import { openOffer, photoSrc } from '../showcase-ui.tsx';
import { Modal, orgById } from '../ui.tsx';
import { useUnsaved } from '../unsaved.ts';
import { Waiting, fail } from './CommunityUi.tsx';
import { withDirect } from '../direct.ts';
import { first } from './Info.tsx';
import { CoverField, GalleryField, OffersField, SiteField, SiteImport, showLack, type Brought } from './ShowForm.tsx';

/** Con qué se presenta una comunidad y las empresas que la hacen (CH125 · docs/GRUPOS.md). */

/** Lo que ofrece, en una tira de un renglón: se ve al entrar y no empuja los grupos. Tocar algo lo abre completo. */
export function Benefits({ ws, com }: { ws: WorkspaceDTO; com: CommunityDTO }) {
  const me = useClient((s) => s.data!.me.id), people = useClient((s) => s.data!.people), list = com.show?.offers ?? [];
  if (!list.length) return null;
  const color = communityColor(ws.id, ws.community!.color), admin = people.find((p) => p.id !== me && com.adminIds.includes(p.id));
  const see = (o: OrgOfferDTO) => openOffer(o, { name: ws.name, color, ...(admin ? { ask: () => withDirect(admin.id, (id) => { prefill(id, t('sw.askText', { who: first(admin.name), offer: o.name })); navigate(`/c/${id}`); }) } : {}) });
  return (
    <section className="cm-sec"><h2>{t('sw.offers')}</h2>
      <div className="cm-offers">{list.map((o) => (
        <button key={o.name} type="button" onClick={() => see(o)}>
          <span className="cm-offer-ico" style={{ background: `color-mix(in srgb, ${color} 16%, var(--card))` }}>{o.photo ? <img src={photoSrc(o.photo.url)} alt="" loading="lazy" draggable={false} /> : <span aria-hidden>{o.icon}</span>}</span>
          <span className="grow"><b className="ellipsis">{o.name}</b>{(o.desc || o.tag) && <span className="ellipsis">{o.desc || o.tag}</span>}</span>
        </button>
      ))}</div>
    </section>
  );
}

const companyOf = (x: CommunityCompanyDTO): Company => ({ key: `org:${x.id}`, name: x.name, org: x, pending: false, people: x.people });
/** El directorio: qué empresas hay y qué ofrece cada una. Buscar «impresión» encuentra a quien imprime, no solo a quien se llama así. */
export function Firms({ ws }: { ws: WorkspaceDTO }) {
  const d = useClient((s) => s.data)!, [all, setAll] = useState<CommunityCompanyDTO[] | null>(null), [q, setQ] = useState(''), [shown, setShown] = useState(40), [failed, setFailed] = useState(false), [turn, setTurn] = useState(0);
  useEffect(() => { let live = true; setFailed(false); client.communityCompanies(ws.id).then((x) => { if (live) setAll(x); }, () => { if (live) setFailed(true); }); return () => { live = false; }; }, [ws.id, ws.memberIds.length, turn]);
  const list = useMemo(() => findFirms(all ?? [], q), [all, q]);
  if (failed && !all) return <div className="cm-empty is-small" role="alert"><span aria-hidden>📡</span><b>{t('sw.firmsFail')}</b><button type="button" className="btn small" onClick={() => setTurn(turn + 1)}>{t('sw.again')}</button></div>;
  if (!all) return <Waiting />;
  return (
    <>
      <div className="saved-find grow"><Icon name="search" size={17} /><input className="input" type="search" value={q} placeholder={t('sw.findFirm')} aria-label={t('sw.findFirm')} onChange={(e) => { setQ(e.target.value); setShown(40); }} /></div>
      <ul className="cm-firms">
        {list.slice(0, shown).map(({ company: x, hits }) => {
          const org = orgById(d, x.id), offers = hits.length ? hits : x.offers, meta = [x.industry, x.city, tn(x.people, 'cm.person', 'cm.persons')].filter(Boolean).join(' · ');
          return (
            <li key={x.id}><button type="button" onClick={() => openCompany(`org:${x.id}`)}>
              <CompanyLogo co={companyOf(x)} size={46} />
              <span className="grow">
                <span className="cm-firm-name"><b>{x.name}</b>{org?.verification && org.verification !== 'none' && <span className="cm-firm-ok" role="img" aria-label={t('co.verified')} title={[t('co.verified'), org.verifiedDomain].filter(Boolean).join(' · ')}><Icon name="check" size={11} /></span>}</span>
                {x.tagline && <span className="cm-firm-line">{x.tagline}</span>}
                <span className="cm-firm-meta">{meta}</span>
                {offers.length > 0 && <span className="cm-firm-offers" aria-label={t('sw.firmOffers')}>{offers.slice(0, 3).map((o) => <span key={o.name} className={hits.length ? 'is-hit' : ''}><i aria-hidden>{o.icon}</i>{o.name}</span>)}{offers.length > 3 && <span className="is-more">+{offers.length - 3}</span>}</span>}
              </span>
              <Icon name="down" size={16} />
            </button></li>
          );
        })}
      </ul>
      {!list.length && <div className="cm-empty is-small"><span aria-hidden>🔎</span><b>{q.trim() ? t('sw.noFirm', { q: q.trim() }) : t('cm.nobody')}</b>{q.trim() && <p>{t('sw.noFirmHow')}</p>}</div>}
      {list.length > shown && <button type="button" className="btn ghost cm-next" onClick={() => setShown(shown + 80)}>{t('anon.loadMore')}</button>}
    </>
  );
}

const FROM_SITE = ['cover', 'logo', 'description', 'color', 'links', 'offers'] as const;
/** Portada, página web, lo que ofrece y fotos de una comunidad. */
function ShowDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const ws = useClient((s) => s.data!.workspaces.find((w) => w.id === id)), com = useClient((s) => s.communities[id]);
  const [edit, setEdit] = useState<{ base: Show; now: Show } | null>(null), [busy, setBusy] = useState(false), [about, setAbout] = useState<string | null>(null), [color, setColor] = useState<string | null>(null), [face, setFace] = useState<ShowPhotoDTO | null>(null);
  const box = useRef<HTMLFormElement>(null), saved = showOf(com?.show), latest = useRef(saved);
  latest.current = saved;
  const dirty = (!!edit && !same(edit.now, edit.base)) || about !== null || color !== null || !!face;
  const [up, setUp] = useState(0), hold = (d: 1 | -1) => setUp((n) => n + d), ask = useUnsaved(dirty || up > 0);
  useEffect(() => { if (!com) client.loadCommunity(id).catch(fail); }, [id, com]);
  if (!ws?.community || !com) return <Modal title={t('sw.community')} onClose={onClose} className="cm-modal"><Waiting /></Modal>;
  const set = (p: Partial<Show> | ((now: Show) => Partial<Show>)) => setEdit((x) => { const from = x ?? { base: latest.current, now: latest.current }; return { base: from.base, now: { ...from.now, ...(typeof p === 'function' ? p(from.now) : p) } }; });
  const info = ws.community, show = edit?.now ?? saved, owner = { kind: 'community' as const, id }, common = { owner, show, set, hold }, tint = color ?? communityColor(id, info.color);
  const bring = (x: Brought) => {
    set((now) => ({ ...(x.cover ? { cover: x.cover } : {}), ...(x.links ? { links: addLinks(now.links, x.links) } : {}), ...(now.website.trim() ? {} : { website: x.website }), ...(x.offers ? { offers: addOffers(now.offers, x.offers) } : {}) }));
    if (x.description) setAbout(x.description.slice(0, 500));
    if (x.color) setColor(x.color);
    if (x.logo) setFace(x.logo);
  };
  const save = async () => {
    // La cara va primero: si no entra, no se guarda nada a medias y todo sigue escrito.
    if (face) { await client.setCommunityPhoto(id, await fetch(photoSrc(face.url)).then((r) => r.blob())); setFace(null); }
    // Otra persona pudo guardar mientras tanto: se parte de lo que hay ahora, y solo viaja lo que cambió.
    const now = edit && showOf((await client.loadCommunity(id)).show), changes = edit && now ? showPatch(mergeForm(edit.base, edit.now, now), now) : {};
    const patch = { ...(Object.keys(changes).length ? { show: changes } : {}), ...(about !== null ? { description: about } : {}), ...(color !== null ? { color } : {}) };
    if (Object.keys(patch).length) await client.updateCommunity(id, patch);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    // Con el recorte de la portada abierto, Enter es de él.
    if (busy || up || box.current?.querySelector('[role="dialog"]')) return;
    if (!dirty) return onClose();
    const lack = lacking(show);
    if (lack) return showLack(box.current, lack);
    setBusy(true);
    save().then(() => { toast(t('cm.saved')); onClose(); }, (err) => { toast(errorText(err)); setBusy(false); });
  };
  return (
    <Modal title={t('sw.community')} onClose={onClose} ask={ask} className="cm-modal sf-modal">
      <form ref={box} className="cm-form" onSubmit={submit}><fieldset className="sf-all" disabled={busy}>
        <SiteImport owner={owner} website={show.website} only={FROM_SITE} onUse={bring} has={{ cover: !!show.cover, logo: !!(info.photoUrl || info.icon), description: !!info.description, color: !!info.color, links: show.links.length > 0, offers: show.offers.length > 0 }} />
        <CoverField {...common} logo={face ? photoSrc(face.url) : info.photoUrl} mark={info.icon || ws.name.slice(0, 1).toUpperCase()} color={tint} />
        {about !== null && <label className="field"><span>{t('cm.about')}</span><textarea className="input" rows={2} maxLength={500} value={about} onChange={(e) => setAbout(e.target.value)} /></label>}
        <SiteField {...common} />
        <OffersField {...common} title={t('sw.offers')} />
        <GalleryField {...common} />
        <button className="btn accent cm-go" disabled={busy || up > 0}>{busy ? t('common.wait') : up ? t('sw.uploading') : t('cm.save')}</button>
      </fieldset></form>
    </Modal>
  );
}
export const openShowForm = (id: string) => openCard((close) => <ShowDialog id={id} onClose={close} />);
