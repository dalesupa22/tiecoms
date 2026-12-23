import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { BootstrapDTO, SavedItemDTO, SavedKind } from '@tiecoms/contracts';
import { client, useClient } from '../app-client.ts';
import { onYes } from '../asking.tsx';
import { arrows, keepFocus } from '../arrows.ts';
import { groupCards, type GroupCard } from '../places.ts';
import { errorText, t, type Key } from '../i18n.ts';
import { Icon, type IconName } from '../icons.tsx';
import { contextHandler, copyText, openMenuAt, toast, type MenuItem } from '../menu.tsx';
import { navigate } from '../router.ts';
import { folderItems, openFolderName, toggleSaved } from '../saved-ui.tsx';
import { Avatar, authorOf, conversationTitle, orgById, personInk, timeLabel } from '../ui.tsx';
import { inkOfAlias } from '../alias-ui.tsx';
import { AttachmentsView } from './Attachments.tsx';
import { RowAvatar } from './InboxList.tsx';
import { MessageLinks, SavedLinks } from './Links.tsx';
import { MessageText } from './Mentions.tsx';
import { PollCard } from './Poll.tsx';
import '../saved.css';

const KINDS: { kind: SavedKind; label: Key; icon: IconName }[] = [
  { kind: 'link', label: 'sv.links', icon: 'link' }, { kind: 'media', label: 'sv.media', icon: 'photo' },
  { kind: 'file', label: 'sv.files', icon: 'clip' }, { kind: 'voice', label: 'sv.voice', icon: 'mic' },
];
const fail = (e: unknown) => toast(errorText(e));

/** Guardados (CH125): lo que te importa de todos tus chats, en un solo sitio y a un toque del mensaje original. */
export function SavedScreen({ tab }: { tab: 'messages' | 'links' }) {
  const ready = useClient((s) => !!s.saved);
  const at = ready ? tab : 'links';
  return (
    <div className="page"><div className="page-narrow saved">
      <header className="saved-head">
        <h1>{t('sv.title')}</h1>
        <p className="muted">{t('sv.intro')}</p>
        {ready && <div className="seg" role="tablist" aria-label={t('sv.title')} onKeyDown={(e) => arrows(e, false)}>
          {([['messages', 'sv.messages', '/guardados'], ['links', 'sv.later', '/ver-despues']] as const).map(([k, label, to]) => <button key={k} type="button" role="tab" aria-selected={at === k} tabIndex={at === k ? 0 : -1} className={at === k ? 'on' : ''} onClick={(e) => keepFocus(e.currentTarget, () => navigate(to))}>{t(label)}</button>)}
        </div>}
      </header>
      <div role={ready ? 'tabpanel' : undefined} aria-label={ready ? t(at === 'links' ? 'sv.later' : 'sv.messages') : undefined}>{at === 'links' ? <SavedLinks /> : <SavedMessages />}</div>
    </div></div>
  );
}

function SavedMessages() {
  const d = useClient((s) => s.data)!;
  const saved = useClient((s) => s.saved)!;
  const [folder, setFolder] = useState<string | null>(null);
  const [kind, setKind] = useState<SavedKind>('all');
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState<{ key: string; items: SavedItemDTO[]; hasMore: boolean } | null>(null);
  const [more, setMore] = useState(false);
  const cards = useMemo(() => groupCards(d), [d]);
  useEffect(() => { const timer = setTimeout(() => setQuery(q.trim()), 250); return () => clearTimeout(timer); }, [q]);
  // La carpeta se pudo borrar desde otro dispositivo.
  const open = folder && folder !== 'none' ? saved.folders.find((f) => f.id === folder) ?? null : null;
  useEffect(() => { if (folder && folder !== 'none' && !open) setFolder(null); }, [folder, open]);

  const key = `${folder ?? ''}|${kind}|${query}`;
  useEffect(() => {
    const stop = new AbortController();
    client.listSaved({ folder: folder ?? undefined, kind, q: query }, stop.signal).then((r) => setPage({ key, ...r })).catch((e) => { if (!stop.signal.aborted) fail(e); });
    return () => stop.abort();
    // `saved.total`: guardé o quité algo (aquí o en otro dispositivo).
  }, [key, saved.total]);
  const loadMore = () => {
    const last = page?.items.at(-1);
    if (!last || more) return;
    setMore(true);
    client.listSaved({ folder: folder ?? undefined, kind, q: query, before: last.savedAt }).then((r) => setPage((p) => (p && p.key === key ? { key, items: [...p.items, ...r.items], hasMore: r.hasMore } : p))).catch(fail).finally(() => setMore(false));
  };
  // Lo que quito o muevo se va de una, sin esperar al servidor.
  const items = page?.items.filter(({ message: m }) => m.id in saved.messages && (!folder || (folder === 'none' ? !saved.messages[m.id] : saved.messages[m.id] === folder))) ?? null;
  const loose = Object.values(saved.messages).filter((f) => !f).length;
  const folderMenu = (id: string): MenuItem[] => {
    const f = saved.folders.find((x) => x.id === id)!;
    return [
      { label: t('sv.renameFolder'), icon: '✎', onSelect: () => openFolderName(f) },
      { label: t('sv.deleteFolder'), icon: '🗑', danger: true, onSelect: () => onYes(t('sv.deleteFolderConfirm', { name: f.name }), t('sv.deleteFolder'), () => client.deleteSavedFolder(id).catch(fail)) },
    ];
  };
  if (!saved.total && !q) return (
    <div className="saved-empty"><span aria-hidden><Icon name="bookmark" size={34} /></span><b>{t('sv.empty')}</b><p>{t(matchMedia('(hover: none)').matches || innerWidth <= 860 ? 'sv.emptyHowTouch' : 'sv.emptyHow')}</p></div>
  );
  return (
    <>
      <div className="saved-find"><Icon name="search" size={17} /><input className="input" type="search" value={q} placeholder={t('sv.search')} aria-label={t('sv.search')} onChange={(e) => setQ(e.target.value)} /></div>
      <div className="saved-folders" role="group" aria-label={t('sv.folders')}>
        <button type="button" className={`saved-folder ${folder === null ? 'on' : ''}`} aria-pressed={folder === null} onClick={() => setFolder(null)}>{t('sv.all')}<span>{saved.total}</span></button>
        {saved.folders.map((f) => (
          <button key={f.id} type="button" className={`saved-folder ${folder === f.id ? 'on' : ''}`} aria-pressed={folder === f.id} onClick={() => setFolder(f.id)} onContextMenu={contextHandler(() => folderMenu(f.id))}><Icon name="folder" size={15} />{f.name}<span>{f.count}</span></button>
        ))}
        {saved.folders.length > 0 && loose > 0 && <button type="button" className={`saved-folder ${folder === 'none' ? 'on' : ''}`} aria-pressed={folder === 'none'} onClick={() => setFolder('none')}>{t('sv.noFolder')}<span>{loose}</span></button>}
        <button type="button" className="saved-folder is-new" onClick={() => openFolderName(null, (f) => setFolder(f.id))}><Icon name="plus" size={15} />{t('sv.newFolder')}</button>
        {open && <button type="button" className="icon-btn" aria-label={t('common.more')} title={t('common.more')} aria-haspopup="menu" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); openMenuAt(r.left, r.bottom + 4, folderMenu(open.id)); }}><Icon name="more" /></button>}
      </div>
      <div className="saved-kinds" role="group" aria-label={t('sv.kinds')}>
        {KINDS.map((k) => <button key={k.kind} type="button" className={kind === k.kind ? 'on' : ''} aria-pressed={kind === k.kind} onClick={() => setKind(kind === k.kind ? 'all' : k.kind)}><Icon name={k.icon} size={15} />{t(k.label)}{kind === k.kind && <Icon name="close" size={13} />}</button>)}
      </div>
      <div className={`saved-list ${page && page.key !== key ? 'is-stale' : ''}`} aria-busy={!page || page.key !== key}>
        {items === null ? <div className="info-wait" role="status" aria-label={t('common.loading')}><i /><i /></div>
          : items.length ? items.map((x) => <SavedCard key={x.message.id} d={d} item={x} folderId={saved.messages[x.message.id] ?? null} card={cards.get(x.message.conversationId)} />)
          : <div className="empty">{t('sv.emptyFilter')}</div>}
        {page?.hasMore && <button type="button" className="btn ghost" disabled={more} onClick={loadMore}>{t('sv.more')}</button>}
      </div>
    </>
  );
}

function SavedCard({ d, item, folderId, card }: { d: BootstrapDTO; item: SavedItemDTO; folderId: string | null; card?: GroupCard }) {
  const m = item.message, conv = d.conversations.find((c) => c.id === m.conversationId);
  const author = authorOf(d, m), anon = m.anon ?? null, folder = useClient((s) => s.saved?.folders.find((f) => f.id === folderId) ?? null);
  const jump = () => navigate(`/c/${m.conversationId}?m=${m.seq}`);
  const text = m.poll ? '' : m.displayBody ?? m.body;
  const body = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false), [all, setAll] = useState(false);
  useLayoutEffect(() => { const el = body.current; if (el && !all) setLong(el.scrollHeight > el.clientHeight + 4); }, [text, all]);
  return (
    <article className="saved-card">
      <header>
        <Avatar person={author} org={orgById(d, author?.orgId)} size={36} />
        <div className="grow">
          <div className="saved-who"><b className={anon ? 'co-ink' : undefined} style={anon ? inkOfAlias(anon) : author ? { color: personInk(author.id) } : undefined}>{m.authorId === d.me.id ? t('common.youShort') : author?.name ?? t('chat.formerParticipant')}</b><time dateTime={m.createdAt} title={t('sv.savedOn', { when: timeLabel(item.savedAt) })}>{timeLabel(m.createdAt)}</time></div>
          {conv && <button type="button" className="saved-where" onClick={jump} title={t('sv.open')}>{conv.kind !== 'direct' && <RowAvatar c={conv} dir={d} group={card} size={16} />}<span className="ellipsis">{conversationTitle(d, conv)}</span></button>}
        </div>
        <button type="button" className="icon-btn saved-off" aria-label={t('sv.unsave')} title={t('sv.unsave')} onClick={() => toggleSaved(m.id)}><Icon name="bookmark" size={19} /></button>
      </header>
      {m.poll && <PollCard poll={m.poll} d={d} canVote={false} onVote={() => {}} />}
      {text && <div className={`saved-text ${all ? 'is-all' : ''}`} ref={body}>{m.kind === 'text' ? <MessageText d={d} body={text} mentions={m.mentions} refs={m.refs} /> : text}</div>}
      {long && <button type="button" className="link-btn small saved-toggle" onClick={() => setAll(!all)}>{t(all ? 'sv.readLess' : 'sv.readAll')}</button>}
      {!!m.attachments?.length && <AttachmentsView list={m.attachments} />}
      <MessageLinks m={m} mode="compact" />
      <footer>
        <button type="button" className="btn ghost small" onClick={jump}><Icon name="open" size={16} />{t('sv.open')}</button>
        <button type="button" className="btn ghost small" aria-haspopup="menu" title={t('sv.move')} onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); openMenuAt(r.left, r.bottom + 4, folderItems(m.id)); }}><Icon name="folder" size={16} /><span className="ellipsis">{folder?.name ?? t('sv.folder')}</span></button>
        {text && <button type="button" className="btn ghost small" onClick={() => void copyText(text).then((ok) => toast(t(ok ? 'toast.copied' : 'sel.copyFailed')))}><Icon name="copy" size={16} />{t('common.copy')}</button>}
      </footer>
    </article>
  );
}
