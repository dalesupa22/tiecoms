import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { CommunityInfoDTO, WorkspaceDTO } from '@tiecoms/contracts';
import { openCard, openDialog } from '../actions.tsx';
import { fold } from '../add-invite.ts';
import { client, onOtherAccount, useClient } from '../app-client.ts';
import { arrows, tabStop } from '../arrows.ts';
import { myCompany } from '../companies.ts';
import { COMMUNITY_COLORS, CommunityFace, communityColor } from '../companies-ui.tsx';
import { errorText, getLang, locale, t } from '../i18n.ts';
import { Icon } from '../icons.tsx';
import { copyText, toast } from '../menu.tsx';
import { navigate } from '../router.ts';
import { Modal, orgById } from '../ui.tsx';
import { communityPath } from './CommunityBits.tsx';
import { PeoplePick } from './CommunityGroups.tsx';
import { IconPick, fail, onlyChanged, useGone } from './CommunityUi.tsx';
import { PhotoCropDialog, pickImage } from './PhotoCrop.tsx';
import { OptionList, Toggle, readOptions } from './SocialDialogs.tsx';
import '../community.css';

// ---------- Agregar gente de mi empresa ----------
function AddPeople({ id, onClose }: { id: string; onClose: () => void }) {
  const d = useClient((s) => s.data)!, ws = d.workspaces.find((w) => w.id === id), org = myCompany(d);
  const [picked, setPicked] = useState<string[]>([]), [busy, setBusy] = useState(false);
  useGone(!ws, onClose);
  if (!ws) return null;
  const here = new Set(ws.memberIds), people = d.people.filter((p) => p.kind === 'human' && p.orgId === d.me.primaryOrgId && !p.guest && !here.has(p.id)).sort((a, b) => a.name.localeCompare(b.name));
  const add = () => { setBusy(true); client.addCommunityMembers(id, picked).then(onClose).catch((e) => { fail(e); setBusy(false); }); };
  return (
    <Modal title={t('cm.addPeople', { org: org?.name ?? '' })} onClose={onClose} className="cm-modal">
      {people.length ? <PeoplePick d={d} people={people} picked={picked} onChange={setPicked} /> : <div className="empty">{t('cm.addNone', { org: org?.name ?? '' })}</div>}
      <div className="cm-note"><Icon name="link" size={15} /><span>{t('cm.addOthers')} <button type="button" className="link-btn" onClick={() => openInvite(ws)}>{t('cm.copyLink')}</button></span></div>
      {people.length > 0 && <button type="button" className="btn accent cm-go" disabled={busy || !picked.length} onClick={add}>{t('cm.addN')}{picked.length ? ` (${picked.length})` : ''}</button>}
    </Modal>
  );
}
export const openAddPeople = (id: string) => openCard((close) => <AddPeople id={id} onClose={close} />);

// ---------- Invitar ----------
/** El enlace de esta sesión: abrir el diálogo otra vez no crea uno nuevo. */
const links = new Map<string, { url: string; expiresAt: string | null }>();
onOtherAccount(() => links.clear());
function InviteDialog({ ws, onClose }: { ws: WorkspaceDTO; onClose: () => void }) {
  const d = useClient((s) => s.data)!, org = myCompany(d);
  const [link, setLink] = useState(() => { const l = links.get(ws.id); return l && (!l.expiresAt || Date.parse(l.expiresAt) > Date.now() + 86_400_000) ? l : null; });
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (!link) client.communityInvite(ws.id).then((l) => { links.set(ws.id, l); setLink(l); }).catch((e) => setError(errorText(e))); }, [ws.id, link]);
  const copy = async () => { if (link) toast(t(await copyText(link.url) ? 'cm.linkCopied' : 'sel.copyFailed')); };
  const when = link?.expiresAt && new Date(link.expiresAt).toLocaleDateString(locale(), { day: 'numeric', month: 'long' });
  return (
    <Modal title={t('cm.inviteTitle', { name: ws.name })} onClose={onClose} className="cm-modal">
      <div className="cm-invite"><CommunityFace id={ws.id} name={ws.name} info={ws.community!} size={56} />
        <p>{!org ? `${t('share.workOnly')}${when ? ` ${t('share.expires', { date: when })}` : ''}` : when ? t('cm.inviteHow', { when }) : t('cm.inviteForever')}</p></div>
      {error ? <div className="error" role="alert">{error}</div> : <input className="input cm-link" readOnly value={link?.url ?? ''} placeholder={t('common.loading')} aria-label={t('cm.copyLink')} onFocus={(e) => e.currentTarget.select()} />}
      <div className="cm-two">
        <button type="button" className="btn accent" disabled={!link} onClick={copy}><Icon name="copy" size={16} />{t('cm.copyLink')}</button>
        {'share' in navigator && <button type="button" className="btn" disabled={!link} onClick={() => void navigator.share({ title: ws.name, url: link!.url }).catch(() => {})}><Icon name="share" size={16} />{t('cm.shareLink')}</button>}
      </div>
      {org && <button type="button" className="info-line cm-solo" onClick={() => openAddPeople(ws.id)}><span className="info-ico"><Icon name="people" size={17} /></span><span className="grow info-label">{t('cm.addPeople', { org: org.name })}</span><Icon name="down" size={16} /></button>}
    </Modal>
  );
}
export const openInvite = (ws: WorkspaceDTO) => openCard((close) => <InviteDialog ws={ws} onClose={close} />);

// ---------- Crear y ajustar ----------
const EMOJIS = ['👋', '🎓', '💼', '🚀', '💡', '🛠️', '📣', '🎨', '🧪', '📚', '🌎', '🤝', '⚽', '🎉', '💚', '🔐'];
type Look = Pick<CommunityInfoDTO, 'icon' | 'color' | 'photoUrl'>;

/** Cómo se ve: la cara en grande mientras se escribe el nombre, y debajo el ícono y el color. */
function LookFields({ id, name, setName, look, setLook, photo }: { id: string; name: string; setName: (v: string) => void; look: Look; setLook: (v: Look) => void; photo?: ReactNode }) {
  const color = communityColor(id, look.color), names = t('cm.colorNames').split(', ');
  return <>
    <div className="cm-look">
      <CommunityFace id={id} name={name || '·'} info={look} size={64} />
      <label className="field grow"><span>{t('cm.name')}</span><input className="input" autoFocus={!name} required minLength={2} maxLength={80} value={name} placeholder={t('cm.nameHint')} onChange={(e) => setName(e.target.value)} /></label>
    </div>
    {photo}
    {!look.photoUrl && <div className="field"><span>{t('cm.icon')}</span>
      <IconPick label={t('cm.icon')} value={look.icon} options={EMOJIS} none={{ face: (name.trim() || 'A').slice(0, 1).toUpperCase(), label: t('cm.iconLetter') }} onChange={(icon) => setLook({ ...look, icon })} />
      <div className="cm-colors" role="radiogroup" aria-label={t('cm.color')} onKeyDown={arrows}>
        {COMMUNITY_COLORS.map((x, i) => <button key={x} type="button" role="radio" aria-checked={color === x} tabIndex={tabStop<string>(COMMUNITY_COLORS, color, x)} aria-label={names[i]} title={names[i]} style={{ background: x }} onClick={() => setLook({ ...look, color: x })}>{color === x && <Icon name="check" size={15} />}</button>)}
      </div>
    </div>}
  </>;
}

function CreateDialog({ onClose }: { onClose: () => void }) {
  const d = useClient((s) => s.data)!, org = myCompany(d)?.name ?? '';
  const [name, setName] = useState(''), [about, setAbout] = useState('');
  const [look, setLook] = useState<Look>(() => ({ icon: '👋', color: COMMUNITY_COLORS[d.workspaces.length % COMMUNITY_COLORS.length]!, photoUrl: null }));
  const [groups, setGroups] = useState(['']), [byOrg, setByOrg] = useState(false), [anon, setAnon] = useState(false), [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null), { written, repeated } = readOptions(groups), short = written.some((x) => x.length < 2);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    client.createCommunity({ name: name.trim(), description: about.trim(), icon: look.icon, color: look.color, joinPolicy: byOrg ? 'org' : 'invite', anonRooms: anon ? [{ name: t('anon.firstRoom'), icon: '🎭', description: '' }] : [], lang: getLang(), groups: written.map((x) => ({ name: x, access: 'everyone' as const })) })
      .then((r) => {
        onClose(); navigate(communityPath(r.id)); toast(t('cm.created'));
        const ws = client.getState().data?.workspaces.find((w) => w.id === r.id);
        if (ws) openInvite(ws);
      }).catch((err) => { fail(err); setBusy(false); });
  };
  return (
    <Modal title={t('cm.new')} onClose={onClose} className="cm-modal">
      <form className="cm-form" onSubmit={submit}>
        <LookFields id="nueva" name={name} setName={setName} look={look} setLook={setLook} />
        <label className="field"><span>{t('cm.about')}</span><textarea className="input" rows={2} maxLength={500} value={about} placeholder={t('cm.aboutHint')} onChange={(e) => setAbout(e.target.value)} /></label>
        <div className="field"><span>{t('cm.firstGroups')}</span>
          <OptionList box={box} options={groups} onChange={setGroups} label={t('cm.firstGroups')} hint={(n) => t(n === 1 ? 'cm.groupNameHint' : 'cm.groupN')} mark={<span className="co-logo co-own cm-hash" aria-hidden>#</span>} min={1} max={12} length={120} />
          <span className="hint">{t('cm.firstGroupsHint')}</span>
          {repeated && <span className="error small" role="alert">{t('poll.repeated')}</span>}
        </div>
        <div className="info-box">
          <Toggle label={t('cm.withAnon')} hint={t('cm.withAnonHint')} on={anon} set={setAnon} />
          {org && <Toggle label={t('cm.policy', { org })} hint={t('cm.policyHint')} on={byOrg} set={setByOrg} />}
        </div>
        <div className="cm-note"><Icon name="info" size={15} /><span>{t('cm.visible')}</span></div>
        <button className="btn accent cm-go" disabled={busy || name.trim().length < 2 || repeated || short}>{busy ? t('common.wait') : t('cm.create')}</button>
      </form>
    </Modal>
  );
}
export const openNewCommunity = () => openDialog((close) => <CreateDialog onClose={close} />);

/** Las palabras que no se admiten, como se escriben: separadas por comas, por renglones o por punto y coma. Con y sin tilde es la misma. */
export const wordsOf = (text: string) => [...new Map(text.split(/[,\n;]+/).map((x) => x.trim()).filter(Boolean).map((x) => [fold(x), x])).values()];
const sameWords = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.some((y) => fold(x) === fold(y)));
/** Las que hay ahora, con lo que esta persona puso y quitó desde que empezó a escribir (`from` → `mine`). */
export function mergeWords(now: string[], from: string[], mine: string[]) {
  const has = (list: string[], x: string) => list.some((y) => fold(y) === fold(x));
  return [...now.filter((x) => has(mine, x) || !has(from, x)), ...mine.filter((x) => !has(now, x) && !has(from, x))];
}

export function SettingsDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const d = useClient((s) => s.data)!, ws = d.workspaces.find((w) => w.id === id), com = useClient((s) => s.communities[id]);
  useEffect(() => { if (!com) client.loadCommunity(id).catch(fail); }, [id, com]);
  const info = ws?.community;
  const [name, setName] = useState(ws?.name ?? ''), [about, setAbout] = useState(info?.description ?? '');
  const [look, setLook] = useState<Look>({ icon: info?.icon ?? null, color: info?.color ?? null, photoUrl: info?.photoUrl ?? null });
  const [byOrg, setByOrg] = useState(info?.joinPolicy === 'org'), [create, setCreate] = useState(!!info?.membersCreate);
  const [was] = useState({ name: ws?.name, description: info?.description, icon: info?.icon ?? null, color: info?.color ?? null, joinPolicy: info?.joinPolicy, membersCreate: !!info?.membersCreate });
  /** Lo que escribí en las palabras que no se admiten, y cuáles había cuando empecé. */
  const [words, setWords] = useState<{ text: string; from: string[] } | null>(null), [busy, setBusy] = useState(false), [crop, setCrop] = useState<File | null>(null);
  // La foto se guarda apenas se escoge: la cara de arriba tiene que mostrar la que quedó.
  useEffect(() => setLook((x) => ({ ...x, photoUrl: info?.photoUrl ?? null })), [info?.photoUrl]);
  useGone(!info, onClose);
  if (!ws || !info) return null;
  const org = orgById(d, ws.owningOrgId)?.name ?? '';
  const choose = () => void pickImage().then((f) => { if (f?.type.startsWith('image/')) setCrop(f); else if (f) toast(t('photo.invalid')); });
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const patch: Parameters<typeof client.updateCommunity>[1] = onlyChanged({ name: name.trim(), description: about.trim(), icon: look.icon, color: look.color, joinPolicy: byOrg ? 'org' as const : 'invite' as const, membersCreate: create }, was);
    const mine = words && wordsOf(words.text), changed = !!mine && !sameWords(mine, words.from);
    if (!changed && !Object.keys(patch).length) return onClose();
    setBusy(true);
    try {
      // Se guardan todas juntas: lo que puse y quité va sobre las que haya ahora, no sobre las que vi al abrir.
      if (changed) patch.anonWords = mergeWords((await client.loadCommunity(id)).anonWords ?? [], words.from, mine);
      await client.updateCommunity(id, patch);
      toast(t('cm.saved')); onClose();
    } catch (err) { fail(err); setBusy(false); }
  };
  return (
    <>
      <Modal title={t('cm.settings')} onClose={onClose} className="cm-modal">
        <form className="cm-form" onSubmit={submit}>
          <LookFields id={id} name={name} setName={setName} look={look} setLook={setLook} photo={
            <div className="cm-two is-left"><button type="button" className="btn small" onClick={choose}><Icon name="photo" size={15} />{t(look.photoUrl ? 'cm.photo' : 'cm.addPhoto')}</button>
              {look.photoUrl && <button type="button" className="btn small ghost" onClick={() => void client.removeCommunityPhoto(id).catch(fail)}>{t('cm.photoOff')}</button>}</div>} />
          <label className="field"><span>{t('cm.about')}</span><textarea className="input" rows={2} maxLength={500} value={about} placeholder={t('cm.aboutHint')} onChange={(e) => setAbout(e.target.value)} /></label>
          <div className="info-box">
            <Toggle label={t('cm.policy', { org })} hint={t('cm.policyHint')} on={byOrg} set={setByOrg} />
            <Toggle label={t('cm.membersCreate')} hint={t('cm.membersCreateHint')} on={create} set={setCreate} />
          </div>
          {info.anon && com && <label className="field"><span>{t('cm.words')}</span><textarea className="input" rows={2} value={words?.text ?? (com.anonWords ?? []).join(', ')} onChange={(e) => { const text = e.target.value; setWords((w) => ({ text, from: w?.from ?? com.anonWords ?? [] })); }} /><span className="hint">{t('cm.wordsHint')}</span></label>}
          <button className="btn accent cm-go" disabled={busy || name.trim().length < 2}>{busy ? t('common.wait') : t('cm.save')}</button>
        </form>
      </Modal>
      {crop && <PhotoCropDialog group file={crop} title={t('cm.photoFit')} onSave={async (image) => { await client.setCommunityPhoto(id, image); }} onClose={() => setCrop(null)} />}
    </>
  );
}
export const openSettings = (ws: WorkspaceDTO) => openDialog((close) => <SettingsDialog id={ws.id} onClose={close} />);
