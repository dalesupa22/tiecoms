import { createContext, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ANON_KEEP_DAYS, ANON_MIN_MEMBERS, type AnonAliasDTO, type AnonCommentDTO, type AnonFeedDTO, type AnonPostDTO, type AnonReportDTO, type AnonRoomDTO, type AnonSort, type AnonSpaceDTO, type AnonTag, type AnonThreadDTO, type PollDTO, type WorkspaceDTO } from '@tiecoms/contracts';
import { ApiRequestError, PollTurns, pollAfterVote } from '@tiecoms/client-core';
import { AliasFace, inkOfAlias } from '../alias-ui.tsx';
import { openCard, openDialog, openOver } from '../actions.tsx';
import { runsCommunity } from '../add-invite.ts';
import { TAGS, ago, aliasName, commentTree, leakIn, mergeFeed, moderated, nextVote, parentsOf, rankOf, startsFolded, withVote, type CommentNode } from '../anon.ts';
import { anonDraft, keepAnonDraft, sendOnce, unsent, useOutgoing } from '../anon-mode.ts';
import { client, onOtherAccount, useClient } from '../app-client.ts';
import { holding } from '../leaving.ts';
import { onYes } from '../asking.tsx';
import { arrows, tabStop } from '../arrows.ts';
import { CommunityFace } from '../companies-ui.tsx';
import { locale, t, tn } from '../i18n.ts';
import { Icon, type IconName } from '../icons.tsx';
import { copyText, menuProps, toast, type MenuItem } from '../menu.tsx';
import { BASE, navigate, queryParam } from '../router.ts';
import { Modal, dayLabel } from '../ui.tsx';
import { Linkify } from './Chats.tsx';
import { communityPath } from './CommunityBits.tsx';
import { IconPick, Waiting, fail, onlyChanged, under } from './CommunityUi.tsx';
import { PollCard } from './Poll.tsx';
import { OptionList, Toggle, focusOption, readOptions } from './SocialDialogs.tsx';
import '../saved.css';
import '../community.css';
import { pauseItems } from './AnonMode.tsx';

/**
 * Los grupos anónimos de una comunidad (CH125), como los de Reddit: en cada uno se publica, se comenta y se vota con un
 * alias distinto. Aquí nunca llega quién es quién; `mine` lo calcula el servidor solo para la persona que mira. Reglas y
 * límites en docs/CH125-COMUNIDADES-Y-RESPUESTAS.md.
 */
type Vote = -1 | 0 | 1;
type Target = 'posts' | 'comments';
type PostRef = Pick<AnonPostDTO, 'id' | 'communityId' | 'roomId'>;
const postPath = (p: PostRef, commentId?: string) => `${communityPath(p.communityId, 'anonimo', p.roomId, p.id)}${commentId ? `?c=${commentId}` : ''}`;
export const roomIcon = (r: Pick<AnonRoomDTO, 'icon'> | null | undefined) => r?.icon || '🎭';
const commentsLabel = (n: number) => (n === 1 ? t('anon.commentOne') : t('anon.comments', { n }));

export function AnonSpace({ ws, room, post, onInvite }: { ws: WorkspaceDTO; room: string | null; post: string | null; onInvite?: () => void }) {
  const rooms = ws.community!.anon?.rooms ?? [], manage = runsCommunity(ws);
  if (post) return <Thread ws={ws} id={post} room={room} />;
  if (!rooms.length) return (
    <div className="cm-empty"><span aria-hidden>🎭</span><b>{t(manage ? 'anon.off' : 'anon.offMember')}</b>
      {manage && <><p>{t('anon.offWhy')}</p><button type="button" className="btn accent" onClick={() => openRoomForm(ws.id)}>{t('anon.turnOn')}</button><button type="button" className="link-btn" onClick={openHow}>{t('anon.how')}</button></>}
    </div>
  );
  // Con uno solo no hay qué escoger. Si el del enlace ya no está, se ve lo de todos.
  const here = rooms.length === 1 ? rooms[0]! : rooms.find((r) => r.id === room) ?? null;
  return <>
    {(rooms.length > 1 || manage) && <RoomChips ws={ws} rooms={rooms} here={here} manage={manage} />}
    {here && <RoomHead ws={ws} room={here} manage={manage} />}
    <Feed key={here?.id ?? 'todo'} ws={ws} room={here} onInvite={onInvite} />
  </>;
}

// ---------- Los grupos anónimos ----------
function RoomChips({ ws, rooms, here, manage }: { ws: WorkspaceDTO; rooms: AnonRoomDTO[]; here: AnonRoomDTO | null; manage: boolean }) {
  const chip = (r: AnonRoomDTO | null) => {
    const on = r?.id === here?.id;
    return (
      <button key={r?.id ?? ''} type="button" className={on ? 'on' : ''} aria-current={on ? 'page' : undefined} onClick={() => navigate(communityPath(ws.id, 'anonimo', r?.id), true)}>
        <span aria-hidden>{r ? roomIcon(r) : '✨'}</span>{r?.name ?? t('anon.all')}{!!r?.unread && !on && <span className="count" role="img" aria-label={tn(r.unread, 'anon.newOne', 'anon.newMany')}>{r.unread > 99 ? '99+' : r.unread}</span>}
      </button>
    );
  };
  return (
    <nav className="anon-rooms" aria-label={t('anon.rooms')}>
      {rooms.length > 1 && chip(null)}{rooms.map(chip)}
      {manage && <button type="button" className="is-add" onClick={() => openRoomForm(ws.id)}><Icon name="plus" size={15} />{t('anon.addRoom')}</button>}
    </nav>
  );
}
function RoomHead({ ws, room, manage }: { ws: WorkspaceDTO; room: AnonRoomDTO; manage: boolean }) {
  const menu = (): MenuItem[] => [
    { label: t('anon.roomEdit'), icon: '✎', onSelect: () => openRoomForm(ws.id, room) },
    { label: t('anon.roomClose'), icon: '🗄', danger: true, onSelect: () => onYes(t('anon.roomCloseAsk', { name: room.name }), t('anon.roomClose'), () => client.updateAnonRoom(ws.id, room.id, { archived: true }).then(() => { toast(t('anon.roomClosed', { name: room.name })); navigate(communityPath(ws.id), true); }).catch(fail)) },
  ];
  return (
    <header className="anon-room">
      <span className="co-logo anon-room-face" aria-hidden>{roomIcon(room)}</span>
      <div className="grow"><h2>{room.name}</h2><p>{room.description || t('anon.promise')}</p></div>
      {manage && <button type="button" className="icon-btn" aria-label={`${t('common.more')}: ${room.name}`} title={t('common.more')} aria-haspopup="menu" onClick={(e) => under(e.currentTarget, menu())}><Icon name="more" size={19} /></button>}
    </header>
  );
}
const ROOM_ICONS = ['🎭', '💬', '❓', '💡', '💼', '💰', '❤️', '🔥', '🧠', '🎓', '🤫'];
function RoomForm({ id, room, onClose }: { id: string; room?: AnonRoomDTO; onClose: () => void }) {
  const [name, setName] = useState(room?.name ?? ''), [icon, setIcon] = useState(roomIcon(room)), [about, setAbout] = useState(room?.description ?? ''), [busy, setBusy] = useState(false);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const x = { name: name.trim(), icon, description: about.trim() }, patch = room && onlyChanged(x, { ...room, icon: roomIcon(room) });
    if (patch && !Object.keys(patch).length) return onClose();
    setBusy(true);
    (patch ? client.updateAnonRoom(id, room!.id, patch) : client.createAnonRoom(id, x).then((r) => navigate(communityPath(id, 'anonimo', r.roomId)))).then(onClose).catch((err) => { fail(err); setBusy(false); });
  };
  return (
    <Modal title={t(room ? 'anon.roomEdit' : 'anon.newRoom')} onClose={onClose} className="cm-modal">
      <form className="cm-form" onSubmit={submit}>
        <div className="cm-look"><span className="co-logo anon-room-face" aria-hidden>{icon}</span>
          <label className="field grow"><span>{t('cm.name')}</span><input className="input" autoFocus={!room} required minLength={2} maxLength={60} value={name} placeholder={t('anon.roomNameHint')} onChange={(e) => setName(e.target.value)} /></label></div>
        <IconPick label={t('cm.icon')} value={icon} options={ROOM_ICONS} onChange={(x) => setIcon(x ?? '🎭')} />
        <label className="field"><span>{t('anon.roomAbout')}</span><textarea className="input" rows={3} maxLength={300} value={about} placeholder={t('anon.roomAboutHint')} onChange={(e) => setAbout(e.target.value)} /></label>
        {!room && <div className="cm-note"><Icon name="shield" size={15} /><span>{t('anon.roomWhy', { n: ANON_MIN_MEMBERS })} <button type="button" className="link-btn" onClick={openHow}>{t('anon.how')}</button></span></div>}
        <button className="btn accent cm-go" disabled={busy || name.trim().length < 2}>{busy ? t('common.wait') : t(room ? 'cm.save' : 'anon.turnOn')}</button>
      </form>
    </Modal>
  );
}
export const openRoomForm = (id: string, room?: AnonRoomDTO) => openDialog((close) => <RoomForm id={id} room={room} onClose={close} />);

// ---------- Votar ----------
type Voted = { id: string; score: number; myVote: Vote };
/** El voto se ve al instante; si el servidor no lo acepta, vuelve a como estaba. Con varios toques seguidos manda el último. */
function useVote(target: Target, patch: (id: string, fn: <T extends Voted>(x: T) => T) => void) {
  const turns = useRef(new Map<string, number>()), put = useRef(patch);
  put.current = patch;
  const vote = useCallback((x: Voted, tap: -1 | 1) => {
    const value = nextVote(x.myVote, tap), turn = (turns.current.get(x.id) ?? 0) + 1;
    const last = () => turns.current.get(x.id) === turn && turns.current.delete(x.id);
    turns.current.set(x.id, turn);
    put.current(x.id, (y) => withVote(y, value));
    client.anonVote(target, x.id, value).then((r) => { if (last()) put.current(x.id, (y) => ({ ...y, ...r })); })
      .catch((e) => { if (last()) put.current(x.id, (y) => withVote(y, x.myVote)); fail(e); });
  }, [target]);
  return { vote, waiting: turns };
}
/**
 * La encuesta de una publicación. Con varias opciones, cada toque lleva la lista completa: manda el último, y lo que contesten o fallen
 * los anteriores no se pinta (PollTurns). `put` la pinta donde se está viendo.
 */
let polls = new PollTurns();
function votePoll(p: AnonPostDTO, ids: string[], put: (fn: (poll: PollDTO) => PollDTO) => void) {
  polls.vote(p.id, p.poll?.mine ?? [], ids, (mine) => put((x) => pollAfterVote(x, mine)), () => client.anonVotePoll(p.id, ids))
    .then((r) => { if (r?.poll) put(() => r.poll!); }).catch(fail);
}
/** Lo que llega de la red mientras mi voto va en camino: con lo que acabo de tocar. */
const withMine = (p: AnonPostDTO): AnonPostDTO => (p.poll && polls.want(p.id) ? { ...p, poll: polls.over(p.id, p.poll) } : p);
const Arrow = ({ down = false }: { down?: boolean }) => <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden style={down ? { transform: 'rotate(180deg)' } : undefined}><path d="M12 4.2 4.4 12.6h4.4v6.6h6.4v-6.6h4.4z" strokeWidth="1.7" strokeLinejoin="round" stroke="currentColor" /></svg>;
function Votes({ x, onVote }: { x: Voted & { mine: boolean; removed: unknown }; onVote: (x: Voted, tap: -1 | 1) => void }) {
  const arrow = (tap: -1 | 1) => (
    <button type="button" aria-pressed={x.myVote === tap} disabled={x.mine || !!x.removed} aria-label={t(tap > 0 ? 'anon.up' : 'anon.down')} title={t(x.mine ? 'anon.ownVote' : tap > 0 ? 'anon.up' : 'anon.down')} onClick={() => onVote(x, tap)}><Arrow down={tap < 0} /></button>
  );
  return <div className={`anon-votes ${x.myVote > 0 ? 'is-up' : x.myVote < 0 ? 'is-down' : ''}`} role="group" aria-label={t('anon.points', { n: x.score })}>{arrow(1)}<span aria-hidden>{x.score}</span>{arrow(-1)}</div>;
}

// ---------- Quién habla ----------
function By({ a, mine, at, edited, op = false }: { a: AnonAliasDTO | null; mine: boolean; at: string; edited: string | null; op?: boolean }) {
  return (
    <span className="anon-by">
      {a && <b className="co-ink ellipsis" style={inkOfAlias(a)}>{aliasName(a)}</b>}
      {mine ? <span className="anon-you" title={t('anon.youHint')}>{t('anon.you')}</span> : op && <span className="anon-op">{t('anon.op')}</span>}
      <time dateTime={at.slice(0, 10)} title={dayLabel(at)}>{ago(at)}{edited ? ` · ${t('anon.edited')}` : ''}</time>
    </span>
  );
}

// ---------- Menús ----------
function reportItem(target: Target, id: string): MenuItem { return { label: t('anon.report'), icon: '🚩', onSelect: () => openReport(target, id) }; }
function moderationItems(target: Target, x: AnonPostDTO | AnonCommentDTO, done: (r: { post?: AnonPostDTO; comment?: AnonCommentDTO | null }) => void): MenuItem[] {
  const run = (action: Parameters<typeof client.anonModerate>[2], days?: number) => () => void client.anonModerate(target, x.id, action, days).then((r) => {
    done(r);
    if (action === 'remove') toast(t('anon.mod.removed'), { label: t('common.undo'), run: run('restore') }, 6000, `mod:${x.id}`);
  }).catch(fail);
  const post = 'pinned' in x ? x : null;
  return [
    { divider: true },
    ...(post && !post.removed ? [{ label: t(post.pinned ? 'anon.mod.unpin' : 'anon.mod.pin'), icon: '📌', onSelect: run(post.pinned ? 'unpin' : 'pin') }, { label: t(post.locked ? 'anon.mod.unlock' : 'anon.mod.lock'), icon: '🔒', onSelect: run(post.locked ? 'unlock' : 'lock') }] : []),
    ...(x.mine ? [] : [{ label: t('anon.mod.mute'), icon: '⏸', items: pauseItems((action, days) => client.anonModerate(target, x.id, action, days)) }]),
    ...(x.removed === 'moderator' ? [{ label: t('anon.mod.restore'), icon: '⤺', onSelect: run('restore') }] : x.removed || x.mine ? [] : [{ label: t('anon.mod.remove'), icon: '🗑', danger: true, onSelect: run('remove') }]),
  ];
}
const copyPost = (p: AnonPostDTO) => void copyText(`${location.origin}${BASE}${postPath(p)}`).then((ok) => toast(t(ok ? 'cm.linkCopied' : 'sel.copyFailed')));

// ---------- Una publicación ----------
interface PostActions { vote: (x: Voted, tap: -1 | 1) => void; poll: (p: AnonPostDTO, ids: string[]) => void; menu: (p: AnonPostDTO) => MenuItem[]; open?: (p: AnonPostDTO) => void }
/** `room`: de cuál grupo es, cuando se ven todos juntos. */
const PostCard = memo(function PostCard({ p, on, flash, room, children }: { p: AnonPostDTO; on: PostActions; flash?: boolean; room?: AnonRoomDTO; children?: ReactNode }) {
  const full = !on.open, open = () => on.open?.(p), tag = TAGS.find((x) => x.tag === p.tag);
  const hidden = !!p.removed && !p.title;
  return (
    <article id={`p-${p.id}`} className={`anon-card ${full ? 'is-full' : ''} ${flash ? 'is-flash' : ''}`} {...(p.removed === 'author' ? {} : menuProps(() => on.menu(p)))}
      // Toda la tarjeta abre la conversación; los botones, los enlaces y seleccionar texto siguen siendo lo suyo.
      onClick={full ? undefined : (e) => { if (!(e.target as HTMLElement).closest('button, a, .poll') && !getSelection()?.toString()) open(); }}>
      <header>
        <AliasFace a={p.alias} size={full ? 38 : 30} gone={!!p.removed} />
        <By a={p.alias} mine={p.mine} at={p.createdAt} edited={p.editedAt} />
        {p.pinned && <span className="anon-flag"><Icon name="pin" size={13} />{t('anon.pinned')}</span>}
        {p.locked && <span className="anon-flag"><Icon name="lock" size={13} />{t('anon.locked')}</span>}
        {p.removed !== 'author' && <button type="button" className="icon-btn cm-more" aria-label={t('anon.options')} title={t('anon.options')} aria-haspopup="menu" onClick={(e) => under(e.currentTarget, on.menu(p))}><Icon name="more" size={18} /></button>}
      </header>
      {p.removed && <p className="anon-gone">{t(`anon.gone.${p.removed}`)}{p.removed === 'moderator' && !hidden && ` ${t('anon.onlyYouSee')}`}</p>}
      {!hidden && <>
        {(room || tag) && <div className="anon-tags">
          {room && <button type="button" className="anon-tag is-room" onClick={() => navigate(communityPath(p.communityId, 'anonimo', room.id), true)}><span aria-hidden>{roomIcon(room)}</span> {room.name}</button>}
          {tag && <span className={`anon-tag is-${tag.tag}`}>{tag.emoji} {t(`anon.tag.${tag.tag}`)}</span>}
        </div>}
        {full ? <h1>{p.title}</h1> : <h3><button type="button" onClick={open}>{p.title}</button></h3>}
        {children ?? (p.body && <div className="anon-body"><Linkify text={p.body} /></div>)}
        {p.poll && <PollCard poll={p.poll} anon canVote={!p.removed} onVote={(ids) => on.poll(p, ids)} />}
      </>}
      <footer>
        <Votes x={p} onVote={on.vote} />
        {full ? <span className="anon-pill is-still"><Icon name="thread" size={17} />{commentsLabel(p.comments)}</span>
          : <button type="button" className="anon-pill" onClick={open} aria-label={commentsLabel(p.comments)}><Icon name="thread" size={17} />{p.comments || t('anon.comment')}</button>}
      </footer>
    </article>
  );
});

// ---------- Muro ----------
interface Query { sort: AnonSort; tag: AnonTag | null; mine: boolean; q: string }
interface Kept { key: string; query: Query; feed: AnonFeedDTO; top: number }
const PLAIN: Query = { sort: 'hot', tag: null, mine: false, q: '' };
const SORTS: AnonSort[] = ['hot', 'new', 'top'];
const keyOf = (q: Query) => [q.sort, q.tag ?? '', q.mine ? 1 : '', q.q].join('|');
/** Cada muro como quedó (`comunidad/grupo`): al volver de una conversación está igual, en el mismo punto y sin esperar a la red. */
const kept = new Map<string, Kept>();
const keep = (communityId: string, fn: (posts: AnonPostDTO[]) => AnonPostDTO[]) => { for (const [at, k] of kept) if (at.startsWith(communityId)) kept.set(at, { ...k, feed: { ...k.feed, posts: fn(k.feed.posts) } }); };
let fromFeed = false;
const unreadOf = (id: string, roomId?: string) => { const a = client.getState().data?.workspaces.find((w) => w.id === id)?.community?.anon; return (roomId ? a?.rooms.find((r) => r.id === roomId)?.unread : a?.unread) ?? 0; };

/** Lo que pasa en vivo llega junto: se vuelve a pedir una vez, y no más de una vez cada pocos segundos. */
function useLive(rev: number, run: () => void) {
  const first = useRef(rev), at = useRef(0), fn = useRef(run);
  fn.current = run;
  useEffect(() => {
    if (rev === first.current) return;
    const timer = setTimeout(() => { first.current = rev; at.current = Date.now(); fn.current(); }, Math.max(500 + Math.random() * 500, at.current + 4000 - Date.now()));
    return () => clearTimeout(timer);
  }, [rev]);
}

/** Lo de un grupo anónimo, o lo de todos (`room` null). */
function Feed({ ws, room, onInvite }: { ws: WorkspaceDTO; room: AnonRoomDTO | null; onInvite?: () => void }) {
  const id = ws.id, roomId = room?.id, at = `${id}/${roomId ?? ''}`, rooms = ws.community!.anon!.rooms, rev = useClient((s) => s.anonRevision[roomId ?? id] ?? 0), people = ws.memberIds.length;
  const [query, setQuery] = useState<Query>(() => kept.get(at)?.query ?? PLAIN);
  const [state, setState] = useState<Kept | null>(() => kept.get(at) ?? null);
  const [fresh, setFresh] = useState(0), [flash, setFlash] = useState<string | null>(null), [text, setText] = useState(query.q), [finding, setFinding] = useState(!!query.q), [more, setMore] = useState(false);
  const box = useRef<HTMLDivElement>(null), now = useRef(state), key = keyOf(query);
  const put = useCallback((x: Kept) => { const next = { ...x, feed: { ...x.feed, posts: x.feed.posts.map(withMine) } }; now.current = next; kept.set(at, next); setState(next); }, [at]);
  const patch = useCallback((postId: string, fn: (x: AnonPostDTO) => AnonPostDTO) => { const s = now.current; if (s) put({ ...s, feed: { ...s.feed, posts: s.feed.posts.map((p) => (p.id === postId ? fn(p) : p)) } }); }, [put]);
  const { vote, waiting } = useVote('posts', patch);
  const args = { room: roomId, sort: query.sort, tag: query.tag ?? undefined, mine: query.mine, q: query.q };

  const load = (signal?: AbortSignal) => client.anonFeed(id, args, signal).then((feed) => {
    put({ key, query, feed, top: 0 }); setFresh(0);
    // Con todo a la vista ya quedó visto; con un filtro puesto pudo quedar algo por fuera.
    if (!query.tag && !query.mine && !query.q && unreadOf(id, roomId)) void client.anonSeen(id, roomId).catch(() => {});
  });
  const refresh = () => {
    const s = now.current;
    if (!s || s.key !== key) return;
    const limit = Math.min(50, Math.max(20, s.feed.posts.length));
    client.anonFeed(id, { ...args, limit }).then((got) => {
      const s2 = now.current;
      if (!s2 || s2.key !== key) return;
      const m = mergeFeed(s2.feed.posts, got.posts, !got.hasMore, s2.feed.asOf), mineNow = new Map(s2.feed.posts.map((p) => [p.id, p]));
      put({ ...s2, feed: { ...s2.feed, posts: m.posts.map((p) => (waiting.current.has(p.id) ? mineNow.get(p.id) ?? p : p)), space: got.space } });
      setFresh(m.fresh);
    }).catch(() => {});
  };
  useEffect(() => {
    const s = now.current, back = fromFeed;
    fromFeed = false;
    // Volver de una conversación deja todo donde estaba. Entrar de nuevo trae lo último.
    if (s?.key === key && (back || !unreadOf(id, roomId))) { refresh(); return; }
    const stop = new AbortController();
    load(stop.signal).catch((e) => { if (!stop.signal.aborted) fail(e); });
    return () => stop.abort();
  }, [id, key]);
  // Alguien entró o salió: puede que ya se pueda abrir (o que ahora falte gente).
  useLive(rev + people * 1e6, refresh);
  useEffect(() => { const timer = setTimeout(() => setQuery((x) => (x.q === text.trim() ? x : { ...x, q: text.trim() })), 300); return () => clearTimeout(timer); }, [text]);
  // La primera vez el muro aparece cuando llega de la red: hasta entonces no hay dónde escuchar.
  const shown = !!state && !state.feed.space.missing;
  useLayoutEffect(() => {
    const page = box.current?.closest<HTMLElement>('.page');
    if (!page) return;
    page.scrollTop = kept.get(at)?.top ?? 0;
    const save = () => { const k = kept.get(at); if (k) k.top = page.scrollTop; };
    page.addEventListener('scroll', save, { passive: true });
    return () => page.removeEventListener('scroll', save);
  }, [at, shown]);

  const next = () => {
    const s = now.current;
    if (!s || more || !s.feed.hasMore) return;
    setMore(true);
    client.anonFeed(id, { ...args, offset: s.feed.posts.length }).then((got) => {
      const s2 = now.current, had = new Set(s2?.feed.posts.map((p) => p.id));
      if (s2?.key === key) put({ ...s2, feed: { ...s2.feed, posts: [...s2.feed.posts, ...got.posts.filter((p) => !had.has(p.id))], hasMore: got.hasMore } });
    }).catch(fail).finally(() => setMore(false));
  };
  // Al acercarse al final, sigue solo.
  const end = useRef<HTMLButtonElement>(null), nextRef = useRef(next);
  nextRef.current = next;
  const hasMore = !!state?.feed.hasMore;
  useEffect(() => {
    if (!end.current) return;
    const seen = new IntersectionObserver((e) => { if (e.some((x) => x.isIntersecting)) nextRef.current(); }, { rootMargin: '600px' });
    seen.observe(end.current);
    return () => seen.disconnect();
  }, [hasMore, state?.feed.posts.length]);

  const canModerate = !!state?.feed.space.canModerate;
  const actions = useMemo<PostActions>(() => ({
    vote, open: (p) => { fromFeed = true; navigate(postPath(p)); },
    poll: (p, ids) => votePoll(p, ids, (fn) => patch(p.id, (x) => (x.poll ? { ...x, poll: fn(x.poll) } : x))),
    menu: (p) => {
      const place = now.current?.feed.posts.findIndex((x) => x.id === p.id) ?? 0;
      return [
      { label: t('anon.copyLink'), icon: '🔗', onSelect: () => copyPost(p) },
      ...(p.mine ? [{ label: t('anon.edit'), icon: '✎', onSelect: () => { fromFeed = true; navigate(`${postPath(p)}?corregir=1`); } }, { label: t('anon.delete'), icon: '🗑', danger: true, onSelect: () => onYes(t('anon.deletePost'), t('anon.delete'), () => client.anonDeletePost(p.id).then(() => { const s = now.current; if (s) put({ ...s, feed: { ...s.feed, posts: s.feed.posts.filter((x) => x.id !== p.id) } }); }).catch(fail)) }] : [reportItem('posts', p.id)]),
      ...(canModerate ? moderationItems('posts', p, ({ post }) => { const s = now.current; if (s && post) put({ ...s, feed: { ...s.feed, posts: moderated(s.feed.posts, post, s.query.sort, s.query.mine, place) } }); }) : []),
      ];
    },
  }), [vote, patch, put, canModerate]);

  if (!state) return <Waiting />;
  const { space, posts } = state.feed, stale = state.key !== key, filtered = !!(query.tag || query.mine || query.q);
  if (space.missing > 0) return (
    <div className="cm-empty"><span aria-hidden>🎭</span><b>{space.missing === 1 ? t('anon.missingOne') : t('anon.missing', { n: space.missing })}</b><p>{t('anon.missingWhy', { n: ANON_MIN_MEMBERS })}</p>
      {onInvite && <button type="button" className="btn accent" onClick={onInvite}>{t('cm.invite')}</button>}<button type="button" className="link-btn" onClick={openHow}>{t('anon.how')}</button></div>
  );
  // «Ver 1 publicación nueva» lleva a ella: con las fijadas y lo más movido arriba, puede no quedar de primera.
  const showFresh = () => {
    const had = new Set(posts.map((p) => p.id));
    load().then(() => {
      const first = now.current?.feed.posts.find((p) => !had.has(p.id) && !p.mine);
      setFlash(first?.id ?? null);
      setTimeout(() => {
        const el = first && document.getElementById(`p-${first.id}`);
        if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' }); else box.current?.closest('.page')?.scrollTo({ top: 0, behavior: 'smooth' });
      }, 30);
      setTimeout(() => setFlash(null), 2600);
    }).catch(fail);
  };
  const write = () => openNewPost(ws, room, space, (post) => {
    const s = now.current;
    fromFeed = false;
    if (s && !filtered) { put({ ...s, feed: { ...s.feed, posts: [post, ...s.feed.posts.filter((x) => x.id !== post.id)] } }); box.current?.closest('.page')?.scrollTo({ top: 0, behavior: 'smooth' }); } else { setText(''); setQuery({ ...PLAIN, sort: 'new' }); }
  });
  return (
    <div className="anon" ref={box}>
      {space.mutedUntil ? <Muted until={space.mutedUntil} /> : (
        <button type="button" className="anon-prompt" onClick={write}><AliasFace a={space.me} size={36} /><span className="grow">{t('anon.prompt')}</span><Icon name="edit" size={18} /></button>
      )}
      <p className="anon-promise"><Icon name="shield" size={14} /><span>{t(room && !room.description ? 'anon.promiseVotes' : 'anon.promise')} <button type="button" className="link-btn" onClick={openHow}>{t('anon.how')}</button></span></p>
      {!!space.reports && <button type="button" className="anon-reports" onClick={() => openReports(ws)}><span aria-hidden>🚩</span><span className="grow">{space.reports === 1 ? t('anon.reportsOne') : t('anon.reportsMany', { n: space.reports })}</span><Icon name="down" size={16} /></button>}
      <div className="anon-tools">
        <div className="seg" role="radiogroup" aria-label={t('anon.sort')} onKeyDown={arrows}>{SORTS.map((x) => <button key={x} type="button" role="radio" aria-checked={query.sort === x} tabIndex={tabStop(SORTS, query.sort, x)} className={query.sort === x ? 'on' : ''} onClick={() => setQuery({ ...query, sort: x })}>{t(`anon.sort.${x}`)}</button>)}</div>
        <button type="button" className={`icon-btn ${finding ? 'on' : ''}`} aria-pressed={finding} aria-label={t('anon.search')} title={t('anon.search')} onClick={() => { if (finding) setText(''); setFinding(!finding); }}><Icon name={finding ? 'close' : 'search'} size={19} /></button>
      </div>
      {finding && <div className="saved-find"><Icon name="search" size={17} /><input className="input" type="search" autoFocus value={text} placeholder={t('anon.search')} aria-label={t('anon.search')} onChange={(e) => setText(e.target.value)} /></div>}
      <div className="saved-kinds anon-kinds" role="group" aria-label={t('anon.tags')}>
        {TAGS.map((x) => <button key={x.tag} type="button" className={query.tag === x.tag ? 'on' : ''} aria-pressed={query.tag === x.tag} onClick={() => setQuery({ ...query, tag: query.tag === x.tag ? null : x.tag })}><span aria-hidden>{x.emoji}</span>{t(`anon.tag.${x.tag}`)}</button>)}
        <button type="button" className={query.mine ? 'on' : ''} aria-pressed={query.mine} onClick={() => setQuery({ ...query, mine: !query.mine })}><Icon name="person" size={15} />{t('anon.mine')}</button>
      </div>
      <div className="anon-fresh-at" role="status">{fresh > 0 && <button type="button" className="btn accent anon-fresh" onClick={showFresh}><Icon name="up" size={16} />{fresh === 1 ? t('anon.freshOne') : t('anon.fresh', { n: fresh })}</button>}</div>
      <div className={`anon-list ${stale ? 'is-stale' : ''}`} aria-busy={stale}>
        {posts.map((p) => <PostCard key={p.id} p={p} on={actions} flash={flash === p.id} room={room ? undefined : rooms.find((r) => r.id === p.roomId)} />)}
        {!posts.length && (filtered ? <div className="empty">{t('anon.emptyFilter')}</div> : <div className="cm-empty is-small"><span aria-hidden>🎭</span><b>{t('anon.empty')}</b><p>{t('anon.emptyHow')}</p>{!space.mutedUntil && <button type="button" className="btn accent" onClick={write}>{t('anon.new')}</button>}</div>)}
        {hasMore && <button ref={end} type="button" className="btn ghost" disabled={more} onClick={next}>{t('anon.loadMore')}</button>}
      </div>
    </div>
  );
}
const Muted = ({ until }: { until: string }) => <div className="cm-note is-warn" role="status"><Icon name="clock" size={16} /><span>{t('anon.mutedUntil', { when: new Date(until).toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long' }) })}</span></div>;

// ---------- Escribir ----------
/** Avisa antes de publicar lo que delataría a la persona. Un teléfono o un correo no se admiten; el nombre propio, sí, pero se advierte. */
function useLeak(text: string) {
  const name = useClient((s) => s.data?.me.name ?? ''), leak = useMemo(() => leakIn(text, name), [text, name]);
  return { blocked: leak === 'contact', note: leak && <div className={`cm-note ${leak === 'contact' ? 'is-bad' : 'is-warn'}`} role="alert"><Icon name="info" size={15} /><span>{t(leak === 'contact' ? 'anon.leakContact' : leak === 'link' ? 'anon.leakLink' : 'anon.leakName')}</span></div> };
}
/** Lo que se estaba escribiendo sobrevive a cerrar el cuadro. Solo en la memoria de esta pestaña: en un equipo compartido no queda rastro. */
interface Draft { room: string | null; title: string; body: string; tag: AnonTag | null; oneTime: boolean; options: string[] | null; multiple: boolean }
const drafts = new Map<string, Draft>();
holding.add(() => [...drafts.values()].some((x) => x.title.trim() || x.body.trim()));
// Lo que recuerda esta pantalla dice cuáles publicaciones son mías: quien entre después en este computador no puede heredarlo.
onOtherAccount(() => { kept.clear(); drafts.clear(); polls = new PollTurns(); });

function NewPost({ ws, room, space, onDone, onClose }: { ws: WorkspaceDTO; /** null: se escoge aquí. */ room: AnonRoomDTO | null; space: AnonSpaceDTO; onDone: (p: AnonPostDTO) => void; onClose: () => void }) {
  const rooms = ws.community!.anon?.rooms ?? [];
  const [x, setX] = useState<Draft>(() => { const old = drafts.get(ws.id) ?? { room: null, title: '', body: '', tag: null, oneTime: false, options: null, multiple: false }; return { ...old, room: room?.id ?? (rooms.some((r) => r.id === old.room) ? old.room : null) }; });
  // Sigue saliendo aunque se cierre esta ventana: al abrirla otra vez no se puede publicar de nuevo lo mismo.
  const going = `p:${ws.id}`, busy = !!useOutgoing(going, onClose)?.busy;
  // En cada grupo salgo con un alias distinto: al escoger uno se pide con cuál.
  const [seen, setSeen] = useState<Record<string, AnonSpaceDTO>>(() => (space.roomId ? { [space.roomId]: space } : {})), here = x.room ? seen[x.room] : undefined;
  useEffect(() => {
    const at = x.room;
    if (!at || seen[at]) return;
    const stop = new AbortController();
    client.anonFeed(ws.id, { room: at, limit: 1 }, stop.signal).then((f) => setSeen((m) => ({ ...m, [at]: f.space }))).catch((e) => { if (!stop.signal.aborted) fail(e); });
    return () => stop.abort();
  }, [x.room]);
  const box = useRef<HTMLDivElement>(null), set = (v: Partial<Draft>) => { if (!busy) setX((o) => { const n = { ...o, ...v }; drafts.set(ws.id, n); return n; }); };
  const { written, repeated } = readOptions(x.options ?? []), { blocked, note } = useLeak(`${x.title}\n${x.body}\n${written.join('\n')}`);
  const ready = !!x.room && !here?.mutedUntil && x.title.trim().length >= 3 && !blocked && (!x.options || (written.length >= 2 && !repeated));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!ready || busy) return;
    const input = { roomId: x.room!, title: x.title.trim(), body: x.body.trim(), tag: x.tag, oneTime: x.oneTime, ...(x.options ? { poll: { options: written, multiple: x.multiple } } : {}) };
    sendOnce(going, { what: JSON.stringify(input) }, (clientId) => client.anonPost(ws.id, { ...input, clientId }).then((p) => { drafts.delete(ws.id); return p; }))
      .then((p) => { if (p) { onDone(p); toast(t('anon.published')); } }).catch(fail);
  };
  return (
    <Modal title={t('anon.new')} onClose={onClose} className="cm-modal anon-modal">
      <form className="cm-form" onSubmit={submit}>
        {!room && <div className="field"><span>{t('anon.where')}</span>
          <div className="anon-rooms is-pick" role="radiogroup" aria-label={t('anon.where')} onKeyDown={arrows}>{rooms.map((r) => <button key={r.id} type="button" role="radio" aria-checked={x.room === r.id} tabIndex={tabStop(rooms.map((o) => o.id), x.room, r.id)} className={x.room === r.id ? 'on' : ''} onClick={() => set({ room: r.id })}><span aria-hidden>{roomIcon(r)}</span>{r.name}</button>)}</div></div>}
        <div className="anon-as">{x.oneTime || !here?.me ? <span className="co-logo anon-once" aria-hidden>🎭</span> : <AliasFace a={here.me} size={40} />}
          <span className="grow"><span className="info-value">{t('anon.as')}</span><b>{x.oneTime ? t('anon.once') : here?.me ? aliasName(here.me) : t(x.room ? 'common.loading' : 'anon.asEach')}</b></span>{room && <span className="anon-as-room"><span aria-hidden>{roomIcon(room)}</span> {room.name}</span>}</div>
        {here?.mutedUntil && <Muted until={here.mutedUntil} />}
        <textarea className="input anon-title" rows={2} autoFocus maxLength={200} value={x.title} placeholder={t('anon.titleHint')} aria-label={t('anon.titleLabel')} onChange={(e) => set({ title: e.target.value.replace(/\n/g, ' ') })} />
        <textarea className="input" rows={5} maxLength={8000} value={x.body} placeholder={t('anon.bodyHint')} aria-label={t('anon.bodyHint')} onChange={(e) => set({ body: e.target.value })} />
        <div className="saved-kinds anon-kinds" role="group" aria-label={t('anon.tags')}>
          {TAGS.map((g) => <button key={g.tag} type="button" className={x.tag === g.tag ? 'on' : ''} aria-pressed={x.tag === g.tag} onClick={() => set({ tag: x.tag === g.tag ? null : g.tag })}><span aria-hidden>{g.emoji}</span>{t(`anon.tag.${g.tag}`)}</button>)}
          <button type="button" className={x.options ? 'on' : ''} aria-pressed={!!x.options} onClick={() => { set({ options: x.options ? null : ['', ''] }); if (!x.options) requestAnimationFrame(() => focusOption(box, 0)); }}><Icon name="poll" size={15} />{t(x.options ? 'anon.dropPoll' : 'anon.addPoll')}</button>
        </div>
        {x.options && <>
          <OptionList box={box} options={x.options} onChange={(options) => set({ options })} label={t('poll.options')} hint={(n) => t('poll.option', { n })} multiple={x.multiple} />
          {repeated && <div className="error small" role="alert">{t('poll.repeated')}</div>}
        </>}
        <div className="info-box">
          {x.options && <Toggle label={t('poll.multiple')} on={x.multiple} set={(multiple) => set({ multiple })} />}
          <Toggle label={t('anon.oneTime')} hint={t('anon.oneTimeHint')} on={x.oneTime} set={(oneTime) => set({ oneTime })} />
        </div>
        {note || <div className="cm-note"><Icon name="shield" size={15} /><span>{t('anon.care')} <button type="button" className="link-btn" onClick={openHow}>{t('anon.how')}</button></span></div>}
        <button className="btn accent cm-go" disabled={!ready || busy}>{busy ? t('common.wait') : t('anon.publish')}</button>
      </form>
    </Modal>
  );
}
const openNewPost = (ws: WorkspaceDTO, room: AnonRoomDTO | null, space: AnonSpaceDTO, onDone: (p: AnonPostDTO) => void) => openCard((close) => <NewPost ws={ws} room={room} space={space} onDone={onDone} onClose={close} />);

/**
 * La caja de comentar, de responder y de corregir. Enter baja de renglón; ⌘/Ctrl + Enter envía. Mientras un comentario sale se puede ir
 * escribiendo el siguiente: al salir solo se va lo enviado. `send` recibe con qué id va, el mismo si se reintenta.
 */
function Write({ a, id, start, hint, send, action, onCancel, auto = false, max = 4000, empty = false }: {
  a?: AnonAliasDTO | null; /** Con qué nombre se guarda lo que va escrito. */ id: string; /** Lo que decía, si se está corrigiendo. */ start?: string; hint: string; send: (text: string, clientId: string) => Promise<unknown>; action: string; onCancel?: () => void; auto?: boolean; max?: number; empty?: boolean;
}) {
  const key = `c:${id}`, [text, setText] = useState(() => anonDraft(key) || (start ?? '')), [open, setOpen] = useState(auto || !!text), typed = useRef(text);
  typed.current = text;
  const busy = !!useOutgoing(key, (sent) => { const left = start === undefined ? unsent(typed.current, sent.text) : ''; setText(left); setOpen(!!left); if (!left) onCancel?.(); })?.busy;
  const area = useRef<HTMLTextAreaElement>(null), { blocked, note } = useLeak(text), ready = (empty || !!text.trim()) && !blocked && !busy;
  useLayoutEffect(() => { const el = area.current; if (el) { el.style.height = 'auto'; el.style.height = `${el.scrollHeight + 2}px`; } }, [text, open]);
  useEffect(() => { const el = area.current; if (auto && el) { el.focus({ preventScroll: true }); el.setSelectionRange(el.value.length, el.value.length); el.closest('.anon-write')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } }, []);
  const type = (v: string) => { setText(v); keepAnonDraft(key, v.trim() && v !== start ? v : ''); };
  const go = () => { if (ready) void sendOnce(key, { what: text.trim(), text }, (clientId) => send(text.trim(), clientId)).catch(fail); };
  return (
    <form className={`anon-write ${open ? 'is-open' : ''}`} onSubmit={(e) => { e.preventDefault(); go(); }}>
      {a !== undefined && <AliasFace a={a} size={30} />}
      <div className="grow">
        <textarea ref={area} className="input" rows={open ? 2 : 1} maxLength={max} readOnly={busy && start !== undefined} value={text} placeholder={hint} aria-label={hint} onFocus={() => setOpen(true)} onChange={(e) => { type(e.target.value); setOpen(true); }}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); go(); } if (e.key === 'Escape' && onCancel) { e.stopPropagation(); if (!busy) onCancel(); } }} />
        {note}
        {open && <div className="anon-write-go">
          {(onCancel || !!text) && <button type="button" className="btn small ghost" disabled={busy} onClick={() => { type(''); setOpen(false); onCancel?.(); }}>{t('common.cancel')}</button>}
          <button className="btn small accent" disabled={!ready}>{busy ? t('common.wait') : action}</button>
        </div>}
      </div>
    </form>
  );
}

// ---------- Una conversación ----------
interface Talk { th: AnonThreadDTO; sort: AnonSort; rank: Map<string, number>; fresh: Set<string> }
interface TalkActions {
  space: AnonSpaceDTO; post: AnonPostDTO; total: number; replying: string | null; editing: string | null; flash: string | null; open: ReadonlyMap<string, boolean>;
  vote: (x: Voted, tap: -1 | 1) => void; toggle: (id: string, folded: boolean) => void; reply: (id: string | null) => void; edit: (id: string | null) => void;
  send: (text: string, parentId: string | null, clientId: string) => Promise<unknown>; save: (id: string, text: string) => Promise<unknown>; menu: (c: AnonCommentDTO) => MenuItem[];
}
const TalkContext = createContext<TalkActions | null>(null);

function Thread({ ws, id, room }: { ws: WorkspaceDTO; id: string; room: string | null }) {
  const rev = useClient((s) => s.anonRevision[id] ?? 0), [talk, setTalk] = useState<Talk | null>(null), [gone, setGone] = useState(false);
  const [replying, setReplying] = useState<string | null>(null), [editing, setEditing] = useState<string | null>(null), [fixing, setFixing] = useState(() => queryParam('corregir') === '1');
  const [folds, setFolds] = useState<Map<string, boolean>>(() => new Map()), [flash, setFlash] = useState<string | null>(() => queryParam('c'));
  const box = useRef<HTMLDivElement>(null), now = useRef(talk);
  const put = useCallback((x: Talk) => { const next = { ...x, th: { ...x.th, post: withMine(x.th.post) } }; now.current = next; setTalk(next); keep(ws.id, (all) => all.map((p) => (p.id === id ? next.th.post : p))); }, [ws.id, id]);
  const change = useCallback((fn: (th: AnonThreadDTO) => AnonThreadDTO) => { const s = now.current; if (s) put({ ...s, th: fn(s.th) }); }, [put]);
  const patchPost = useCallback((_: string, fn: <T extends Voted>(x: T) => T) => change((th) => ({ ...th, post: fn(th.post) })), [change]);
  const patchComment = useCallback((cid: string, fn: <T extends Voted>(x: T) => T) => change((th) => ({ ...th, comments: th.comments.map((c) => (c.id === cid ? fn(c) : c)) })), [change]);
  const postVote = useVote('posts', patchPost), commentVote = useVote('comments', patchComment);

  const load = useCallback((signal?: AbortSignal) => client.anonThread(id, signal).then((th) => {
    const s = now.current;
    if (!s) return put({ th, sort: 'top', rank: rankOf(commentTree(th.comments, 'top')), fresh: new Set() });
    // Lo que acabo de votar y aún no confirma el servidor se queda como lo dejé.
    const mine = new Map(s.th.comments.map((c) => [c.id, c]));
    put({ ...s, th: { ...th, post: postVote.waiting.current.has(id) ? { ...th.post, score: s.th.post.score, myVote: s.th.post.myVote } : th.post, comments: th.comments.map((c) => { const m = commentVote.waiting.current.has(c.id) && mine.get(c.id); return m ? { ...c, score: m.score, myVote: m.myVote } : c; }) } });
  }).catch((e) => { if (signal?.aborted) return; if (e instanceof ApiRequestError && (e.status === 404 || e.status === 400)) setGone(true); else fail(e); }), [id, put]);
  useEffect(() => { const stop = new AbortController(); void load(stop.signal); return () => stop.abort(); }, [load]);
  useLive(rev, () => void load());
  useLayoutEffect(() => { box.current?.closest('.page')?.scrollTo({ top: 0 }); }, [id]);
  // «Corregir» desde el muro llega con ?corregir=1: ya se leyó, y recargar no debe abrirlo otra vez.
  useEffect(() => { if (queryParam('corregir')) navigate(location.pathname.slice(BASE.length), true); }, [id]);
  // Con el enlace de un comentario se llega a él, aunque esté dentro de una respuesta recogida.
  const has = !!talk;
  useEffect(() => {
    if (!has || !flash) return;
    setFolds((f) => new Map([...f, ...[...parentsOf(now.current!.th.comments, flash), flash].map((x) => [x, false] as const)]));
    const go = setTimeout(() => document.getElementById(`c-${flash}`)?.scrollIntoView({ block: 'center' }), 60), off = setTimeout(() => setFlash(null), 2600);
    return () => { clearTimeout(go); clearTimeout(off); };
  }, [has]);

  const place = ws.community!.anon?.rooms.find((r) => r.id === (talk?.th.post.roomId ?? room));
  const back = () => { if (fromFeed) history.back(); else navigate(communityPath(ws.id, 'anonimo', place?.id), true); };
  const top = <div className="anon-top"><button type="button" className="cm-back" onClick={back}><Icon name="back" size={17} />{place ? <span className="ellipsis"><span aria-hidden>{roomIcon(place)}</span> {place.name}</span> : t('anon.title')}</button>
    <button type="button" className="anon-home ellipsis" onClick={() => navigate(communityPath(ws.id))}><CommunityFace id={ws.id} name={ws.name} info={ws.community!} size={22} /><span className="ellipsis">{ws.name}</span></button></div>;
  const tree = useMemo(() => (talk ? commentTree(talk.th.comments, talk.sort, talk.rank, talk.fresh) : []), [talk]);
  if (gone) return <div ref={box}>{top}<div className="cm-empty"><span aria-hidden>🍃</span><b>{t('anon.gone.author')}</b><button type="button" className="btn" onClick={back}>{t('anon.back')}</button></div></div>;
  if (!talk) return <div ref={box}>{top}<Waiting /></div>;

  const { space, post, comments } = talk.th, canWrite = !space.mutedUntil && !post.locked && !post.removed && !space.missing;
  // En lo que publiqué sigo con el alias con el que lo publiqué.
  const as = post.mine && post.alias ? post.alias : space.me;
  const send = (text: string, parentId: string | null, clientId: string) => client.anonComment(post.id, text, parentId, clientId).then((c) => {
    // Pudo llegar antes por la conversación en vivo, o ser el reintento de uno que ya había salido: no se cuenta dos veces.
    const s = now.current, others = s?.th.comments.filter((x) => x.id !== c.id) ?? [];
    if (s) put({ ...s, fresh: new Set([...s.fresh, c.id]), th: { ...s.th, post: { ...s.th.post, comments: s.th.post.comments + Number(others.length === s.th.comments.length) }, comments: [...others, c] } });
    setTimeout(() => document.getElementById(`c-${c.id}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 60);
  });
  const putComment = (c?: AnonCommentDTO) => { if (c) change((th) => ({ ...th, comments: th.comments.map((x) => (x.id === c.id ? c : x)) })); void load(); };
  const actions: PostActions = {
    vote: postVote.vote,
    poll: (p, ids) => votePoll(p, ids, (fn) => change((th) => (th.post.poll ? { ...th, post: { ...th.post, poll: fn(th.post.poll) } } : th))),
    menu: (p) => [
      { label: t('anon.copyLink'), icon: '🔗', onSelect: () => copyPost(p) },
      ...(p.mine ? [...(p.removed ? [] : [{ label: t('anon.edit'), icon: '✎', onSelect: () => setFixing(true) }]), { label: t('anon.delete'), icon: '🗑', danger: true, onSelect: () => onYes(t('anon.deletePost'), t('anon.delete'), () => client.anonDeletePost(p.id).then(() => { keep(ws.id, (all) => all.filter((x) => x.id !== p.id)); back(); }).catch(fail)) }] : [reportItem('posts', p.id)]),
      ...(space.canModerate ? moderationItems('posts', p, (r) => { if (r.post) change((th) => ({ ...th, post: r.post! })); }) : []),
    ],
  };
  const talkActions: TalkActions = {
    space, post, total: comments.length, replying, editing, flash, open: folds, vote: commentVote.vote, reply: setReplying, edit: setEditing, send,
    toggle: (cid, folded) => setFolds((f) => new Map(f).set(cid, folded)),
    save: (cid, text) => client.anonEditComment(cid, text).then((c) => { putComment(c); setEditing(null); }),
    menu: (c) => [
      ...(c.mine ? [...(c.removed || !canWrite ? [] : [{ label: t('anon.edit'), icon: '✎', onSelect: () => setEditing(c.id) }]), { label: t('anon.delete'), icon: '🗑', danger: true, onSelect: () => onYes(t('anon.deleteComment'), t('anon.delete'), () => client.anonDeleteComment(c.id).then(() => load()).catch(fail)) }] : [reportItem('comments', c.id)]),
      ...(space.canModerate ? moderationItems('comments', c, (r) => putComment(r.comment ?? undefined)) : []),
    ],
  };
  return (
    <div className="anon is-thread" ref={box}>
      {top}
      <PostCard p={post} on={actions}>
        {fixing && post.mine ? <Write id={`fix:${post.id}`} start={post.body} hint={t('anon.bodyHint')} auto empty max={8000} action={t('anon.save')} onCancel={() => setFixing(false)} send={(body) => client.anonEditPost(post.id, body).then((p) => { change((th) => ({ ...th, post: p })); setFixing(false); })} /> : undefined}
      </PostCard>
      {canWrite ? <Write key={post.id} a={as} id={post.id} hint={t('anon.commentAs', { name: as ? aliasName(as) : t('anon.once') })} action={t('anon.send')} send={(text, clientId) => send(text, null, clientId)} />
        : space.mutedUntil ? <Muted until={space.mutedUntil} /> : post.locked && !post.removed && <div className="cm-note"><Icon name="lock" size={15} /><span>{t('anon.lockedHint')}</span></div>}
      {comments.length > 3 && <div className="seg anon-sort" role="radiogroup" aria-label={t('anon.sort')} onKeyDown={arrows}>{(['top', 'new'] as const).map((x) => <button key={x} type="button" role="radio" aria-checked={talk.sort === x} tabIndex={talk.sort === x ? 0 : -1} className={talk.sort === x ? 'on' : ''} onClick={() => put({ ...talk, sort: x, rank: rankOf(commentTree(comments, x)), fresh: new Set() })}>{t(`anon.sort.${x}`)}</button>)}</div>}
      {comments.length ? <TalkContext.Provider value={talkActions}><ul className="anon-talk">{tree.map((n) => <Comment key={n.c.id} n={n} depth={0} />)}</ul></TalkContext.Provider>
        : canWrite && <p className="anon-quiet">{t('anon.noComments')}</p>}
    </div>
  );
}

function Comment({ n, depth, to }: { n: CommentNode; depth: number; /** A quién contesta (en el celular, desde el tercer nivel ya no hay más sangría). */ to?: AnonAliasDTO | null }) {
  const x = useContext(TalkContext)!, { c } = n, folded = x.open.get(c.id) ?? startsFolded(n, depth, x.total);
  const canWrite = !x.space.mutedUntil && !x.post.locked && !x.post.removed && !c.removed, menu = c.removed === 'author' ? [] : x.menu(c), hidden = !!c.removed && !c.body;
  return (
    <li id={`c-${c.id}`} className={`anon-c ${folded ? 'is-folded' : ''} ${x.flash === c.id ? 'is-flash' : ''}`}>
      <div className="anon-c-head" {...(menu.length ? menuProps(() => x.menu(c)) : {})}>
        <button type="button" className="anon-c-by" aria-expanded={!folded} onClick={() => x.toggle(c.id, !folded)}>
          <AliasFace a={hidden ? null : c.alias} size={26} gone={hidden} />
          {hidden ? <span className="anon-by"><i>{t(`anon.goneC.${c.removed!}`)}</i></span> : <By a={c.alias} mine={c.mine} op={c.op} at={c.createdAt} edited={c.editedAt} />}
          {folded && n.under > 0 && <span className="anon-hidden">{n.under === 1 ? t('anon.moreOne') : t('anon.more', { n: n.under })}</span>}
        </button>
      </div>
      {!folded && <div className="anon-c-in">
        {to && <div className="anon-to"><Icon name="reply" size={12} />{aliasName(to)}</div>}
        {x.editing === c.id ? <Write id={`fix:${c.id}`} start={c.body} hint={t('anon.edit')} auto action={t('anon.save')} onCancel={() => x.edit(null)} send={(text) => x.save(c.id, text)} />
          : !hidden && <div className="anon-body">{c.removed && <i className="anon-gone">{t(`anon.goneC.${c.removed}`)}. {t('anon.onlyYouSee')}<br /></i>}<Linkify text={c.body} /></div>}
        {!hidden && <div className="anon-c-foot">
          <Votes x={c} onVote={x.vote} />
          {canWrite && <button type="button" className="anon-pill" onClick={() => x.reply(x.replying === c.id ? null : c.id)}><Icon name="reply" size={16} />{t('anon.reply')}</button>}
          {menu.length > 0 && <button type="button" className="icon-btn" aria-label={t('anon.options')} title={t('anon.options')} aria-haspopup="menu" onClick={(e) => under(e.currentTarget, x.menu(c))}><Icon name="more" size={17} /></button>}
        </div>}
        {x.replying === c.id && <Write a={x.post.mine && x.post.alias ? x.post.alias : x.space.me} id={c.id} auto hint={t('anon.replyTo', { name: c.alias ? aliasName(c.alias) : '' })} action={t('anon.reply')} onCancel={() => x.reply(null)} send={(text, clientId) => x.send(text, c.id, clientId)} />}
        {n.kids.length > 0 && <ul className={`anon-kids ${depth >= 2 ? 'is-deep' : ''} ${depth >= 5 ? 'is-flat' : ''}`}>
          {n.kids.map((k) => <Comment key={k.c.id} n={k} depth={depth + 1} to={depth >= 2 ? c.alias : undefined} />)}
        </ul>}
      </div>}
    </li>
  );
}

// ---------- Cuidar el espacio ----------
const REASONS = ['insult', 'person', 'false', 'other'] as const;
/** El motivo viaja como clave («expose: …») y cada quien lo lee en su idioma. */
const reasonText = (x: string) => { const [key, ...note] = x.split(': '), known = REASONS.find((r) => r === key); return known ? [t(`anon.r.${known}`), note.join(': ')].filter(Boolean).join(': ') : x; };
function ReportDialog({ target, id, onClose }: { target: Target; id: string; onClose: () => void }) {
  const [why, setWhy] = useState<(typeof REASONS)[number] | null>(null), [note, setNote] = useState(''), [busy, setBusy] = useState(false);
  const ready = !!why && (why !== 'other' || note.trim().length > 2);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    client.anonReport(target, id, [why, note.trim()].filter(Boolean).join(': ').slice(0, 500)).then(() => { toast(t('anon.reported')); onClose(); }).catch((err) => { fail(err); setBusy(false); });
  };
  return (
    <Modal title={t('anon.reportTitle')} onClose={onClose} className="cm-modal">
      <form className="cm-form" onSubmit={submit}>
        <div className="info-box" role="radiogroup" aria-label={t('anon.reportTitle')} onKeyDown={arrows}>
          {REASONS.map((r) => <button key={r} type="button" role="radio" aria-checked={why === r} tabIndex={tabStop(REASONS, why, r)} className="info-line" onClick={() => setWhy(r)}><span className="grow info-label">{t(`anon.r.${r}`)}</span><span className={`poll-mark ${why === r ? 'is-on' : ''}`} aria-hidden>{why === r && <Icon name="check" size={13} />}</span></button>)}
        </div>
        {why && <textarea className="input" rows={2} maxLength={440} value={note} placeholder={t('anon.reportNote')} aria-label={t('anon.reportNote')} onChange={(e) => setNote(e.target.value)} />}
        <button className="btn accent cm-go" disabled={!ready || busy}>{t('anon.reportSend')}</button>
      </form>
    </Modal>
  );
}
const openReport = (target: Target, id: string) => openDialog((close) => <ReportDialog target={target} id={id} onClose={close} />);

function ReportsDialog({ ws, onClose }: { ws: WorkspaceDTO; onClose: () => void }) {
  const rev = useClient((s) => s.anonRevision[ws.id] ?? 0), [list, setList] = useState<AnonReportDTO[] | null>(null), [paused, setPaused] = useState<Record<string, boolean>>({});
  useEffect(() => { let on = true; client.anonReports(ws.id).then((r) => { if (on) setList(r); }).catch(fail); return () => { on = false; }; }, [ws.id, rev]);
  // Varias personas pueden reportar lo mismo: una tarjeta con todos los motivos.
  const groups = [...(list ?? []).reduce((m, r) => m.set(r.targetId, [...(m.get(r.targetId) ?? []), r]), new Map<string, AnonReportDTO[]>()).values()];
  return (
    <Modal title={t('anon.reports')} onClose={onClose} className="card-modal">
      {!list ? <div className="info-wait"><i /><i /></div> : !groups.length ? <div className="cm-empty is-small"><span aria-hidden>✅</span><b>{t('anon.reportsNone')}</b></div> : <div className="info">{groups.map((g) => {
        const r = g[0]!, target: Target = r.target === 'post' ? 'posts' : 'comments', drop = () => setList((all) => all?.filter((x) => x.targetId !== r.targetId) ?? null);
        const act = (action: 'remove' | 'restore' | 'dismiss'): Promise<unknown> => client.anonModerate(target, r.targetId, action).then(() => {
          if (action !== 'restore') drop();
          if (action === 'remove') toast(t('anon.mod.removed'), { label: t('common.undo'), run: () => void act('restore') }, 6000, `mod:${r.targetId}`);
        }).catch(fail), place = ws.community!.anon?.rooms.find((y) => y.id === r.roomId);
        return (
          <section key={r.targetId} className="info-box anon-report">
            <div className="anon-report-top"><AliasFace a={r.alias} size={26} /><span className="grow">{r.alias && <b className="co-ink" style={inkOfAlias(r.alias)}>{aliasName(r.alias)}</b>} <time>{ago(r.createdAt)}</time></span>{place && <span className="anon-as-room"><span aria-hidden>{roomIcon(place)}</span> {place.name}</span>}</div>
            <p>{r.excerpt}</p>
            {r.gone && <p className="muted small">{t('anon.report.gone')}</p>}
            <ul>{g.map((x) => <li key={x.id}>🚩 {reasonText(x.reason)}</li>)}</ul>
            <div className="anon-report-go">
              {!r.gone && <button type="button" className="btn small" onClick={() => { onClose(); fromFeed = false; navigate(postPath({ id: r.postId, communityId: ws.id, roomId: r.roomId }, r.target === 'comment' ? r.targetId : undefined)); }}>{t('anon.see')}</button>}
              <button type="button" className="btn small" onClick={() => act('dismiss')}>{t('anon.mod.dismiss')}</button>
              <button type="button" className="btn small" aria-haspopup="menu" title={t('anon.mod.mute')} onClick={(e) => under(e.currentTarget, pauseItems((action, days) => client.anonModerate(target, r.targetId, action, days).then(() => setPaused((all) => ({ ...all, [r.targetId]: action === 'mute' })))), 180)}>{t(paused[r.targetId] ? 'anon.mod.paused' : 'anon.mod.pause')}</button>
              {!r.gone && <button type="button" className="btn small danger" onClick={() => act('remove')}>{t('anon.mod.remove')}</button>}
            </div>
          </section>
        );
      })}</div>}
    </Modal>
  );
}
const openReports = (ws: WorkspaceDTO) => openCard((close) => <ReportsDialog ws={ws} onClose={close} />);

const HOW: { icon: IconName; key: 'anon.how1' | 'anon.how2' | 'anon.how3' | 'anon.how4' | 'anon.how5' }[] = [{ icon: 'people', key: 'anon.how1' }, { icon: 'refresh', key: 'anon.how2' }, { icon: 'shield', key: 'anon.how3' }, { icon: 'info', key: 'anon.how4' }, { icon: 'edit', key: 'anon.how5' }];
/** `chat`: escribir en anónimo en un grupo normal, donde el alias cambia cada día. */
const CHAT_HOW = { 'anon.how1': 'am.how1', 'anon.how2': 'am.how2', 'anon.how3': 'am.how3', 'anon.how4': 'am.how4', 'anon.how5': 'anon.how5' } as const;
export const openHow = (chat?: unknown) => openOver((close) => (
  <Modal title={t('anon.how')} onClose={close} className="cm-modal">
    <ul className="anon-how">{HOW.map((x) => <li key={x.key}><span className="info-ico"><Icon name={x.icon} size={17} /></span><span>{t(chat === true ? CHAT_HOW[x.key] : x.key, { n: ANON_KEEP_DAYS })}</span></li>)}</ul>
    <button type="button" className="btn accent cm-go" onClick={close}>{t('anon.howOk')}</button>
  </Modal>
));
