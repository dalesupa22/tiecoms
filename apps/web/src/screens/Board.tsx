import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type FormEvent } from 'react';
import { BOARD_COLUMNS_MAX, type BoardCardDTO, type BoardCardDetailDTO, type BoardColumnDTO, type BoardDTO, type BoardPosting, type BootstrapDTO, type PersonDTO, type WorkspaceDTO } from '@tiecoms/contracts';
import { ApiRequestError } from '@tiecoms/client-core';
import { openCard, openDialog } from '../actions.tsx';
import { fold, runsCommunity } from '../add-invite.ts';
import { client, useClient } from '../app-client.ts';
import { onYes } from '../asking.tsx';
import { arrows, tabStop } from '../arrows.ts';
import { prefill } from '../drafts.ts';
import { locale, t, tn, type Key } from '../i18n.ts';
import { Icon } from '../icons.tsx';
import { copyText, menuProps, toast, type MenuItem } from '../menu.tsx';
import { BASE, navigate, onRoute, queryParam } from '../router.ts';
import { Avatar, Modal, orgById, personById, timeLabel } from '../ui.tsx';
import { Linkify } from './Chats.tsx';
import { communityPath } from './CommunityBits.tsx';
import { IconPick, Waiting, fail, onlyChanged, under } from './CommunityUi.tsx';
import { openPerson } from './Info.tsx';
import { Toggle } from './SocialDialogs.tsx';
import '../saved.css';
import '../community.css';
import '../board.css';

/**
 * Tableros de una comunidad (CH125): «Busco y ofrezco», convocatorias, beneficios o los pendientes de un comité. Cada cosa es
 * una tarjeta que se termina o se vence, en vez de un mensaje que se pierde entre otros cien.
 */
const DRAG = 'application/x-chaggu-card';
const SHOWN = 60;
const DAY = 86_400_000;
const boardPath = (b: Pick<BoardDTO, 'communityId' | 'id'>, cardId?: string) => `${communityPath(b.communityId, 'tablero', b.id)}${cardId ? `?c=${cardId}` : ''}`;
const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? name;
const host = (url: string) => { try { return new URL(url).host.replace(/^www\./, ''); } catch { return url; } };
/** Cuántos días faltan para una fecha AAAA-MM-DD, en el día de quien mira. */
const daysTo = (day: string) => { const now = new Date(); return Math.round((Date.parse(`${day}T00:00:00`) - new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) / DAY); };
function dueText(day: string) {
  const n = daysTo(day);
  if (n === 0) return t('bd.dueToday');
  if (n === 1) return t('bd.dueTomorrow');
  return t(n < 0 ? 'bd.duePast' : 'bd.dueOn', { day: new Date(`${day}T00:00:00`).toLocaleDateString(locale(), { day: 'numeric', month: 'short', ...(Math.abs(n) > 300 ? { year: 'numeric' } : {}) }) });
}
const dueTone = (card: BoardCardDTO) => { if (!card.dueOn || card.doneAt) return ''; const n = daysTo(card.dueOn); return n < 0 ? 'is-late' : n <= 3 ? 'is-soon' : ''; };
const canMove = (b: BoardDTO, c: BoardCardDTO, me: string) => b.canManage || b.shared || c.authorId === me;
const canRemove = (b: BoardDTO, c: BoardCardDTO, me: string) => b.canManage || c.authorId === me;

const move = (card: BoardCardDTO, to: BoardColumnDTO, beforeId: string | null = null) => client.moveCard(card, to.id, beforeId).then(() => { if (to.id !== card.columnId) toast(t('bd.moved', { name: to.name }), undefined, 2600, 'board'); }).catch(fail);
const removeCard = (card: BoardCardDTO) => client.removeCard(card).then(() => toast(t('bd.removed'), { label: t('common.undo'), run: () => void client.restoreCard(card).catch(fail) }, 6000, 'board')).catch(fail);
/** Deja el mensaje listo en el chat directo: la persona lo revisa y lo envía. */
const writeTo = (p: PersonDTO, card: BoardCardDTO, b: BoardDTO) => void client.openDirect(p.id).then((r) => { prefill(r.id, t(p.id === card.authorId ? 'bd.hello' : 'bd.helloBack', { name: firstName(p.name), title: card.title, board: b.name })); navigate(`/c/${r.id}`); }).catch(fail);
const copyCard = (b: BoardDTO, card: BoardCardDTO) => void copyText(`${location.origin}${BASE}${boardPath(b, card.id)}`).then((ok) => { if (ok) toast(t('toast.linkCopied')); });
function cardMenu(b: BoardDTO, card: BoardCardDTO, me: string): MenuItem[] {
  const mine = canMove(b, card, me);
  return [
    ...(mine ? b.columns.filter((c) => c.id !== card.columnId).map((c) => ({ label: t('bd.moveTo', { name: c.name }), icon: c.done ? '✓' : '→', onSelect: () => void move(card, c) })) : []),
    { divider: true },
    { label: t('anon.copyLink'), icon: '🔗', onSelect: () => copyCard(b, card) },
    ...(mine ? [{ label: t('bd.edit'), icon: '✎', onSelect: () => openCardForm(b, card) }] : []),
    ...(canRemove(b, card, me) ? [{ label: t('bd.remove'), icon: '🗑', danger: true, onSelect: () => void removeCard(card) }] : []),
  ];
}

// ---------- Todos los tableros ----------
export function BoardsTab({ ws }: { ws: WorkspaceDTO }) {
  const boards = ws.community!.boards ?? [], manage = runsCommunity(ws), only = boards.length === 1 ? boards[0]!.id : null;
  useEffect(() => { if (only) navigate(communityPath(ws.id, 'tablero', only), true); }, [ws.id, only]);
  if (only) return <Waiting />;
  if (!boards.length) return (
    <div className="cm-empty"><span aria-hidden>📌</span><b>{t(manage ? 'bd.none' : 'bd.noneMember')}</b>
      {manage && <><p>{t('bd.noneWhy')}</p><button type="button" className="btn accent" onClick={() => openNewBoard(ws.id)}>{t('bd.new')}</button></>}
    </div>
  );
  return (
    <div className="cm-tiles">
      {boards.map((b) => (
        <button key={b.id} type="button" className="cm-tile" onClick={() => navigate(communityPath(ws.id, 'tablero', b.id))}>
          <span className="cm-tile-ico" aria-hidden>{b.icon || '📌'}</span>
          <span className="grow"><b className="ellipsis">{b.name}</b><span className="ellipsis">{tn(b.open, 'bd.openOne', 'bd.openMany')}</span></span>
          {b.fresh > 0 && <span className="count" role="img" aria-label={tn(b.fresh, 'bd.newOne', 'bd.newMany')}>{b.fresh > 99 ? '99+' : b.fresh}</span>}
        </button>
      ))}
      {manage && <button type="button" className="cm-tile is-new" onClick={() => openNewBoard(ws.id)}><span className="cm-tile-ico" aria-hidden>📌</span><span className="grow"><b>{t('bd.new')}</b><span>{t('cm.add.boardHint')}</span></span><Icon name="plus" size={18} /></button>}
    </div>
  );
}

// ---------- Un tablero ----------
export function BoardPage({ ws, id }: { ws: WorkspaceDTO; id: string }) {
  const d = useClient((s) => s.data)!, board = useClient((s) => s.boards[id]), info = ws.community!.boards?.find((b) => b.id === id), me = d.me.id;
  const [gone, setGone] = useState(false), had = useRef(false), [q, setQ] = useState(''), [find, setFind] = useState(false), [tag, setTag] = useState<string | null>(null), [mine, setMine] = useState(false), [at, setAt] = useState<string | null>(null);
  const [drag, setDrag] = useState<string | null>(null), [over, setOver] = useState<{ col: string; before: string | null } | null>(null);
  // Lo tenía a la vista y ya no: lo cerraron. No hay nada que esperar.
  if (board) had.current = true;
  useEffect(() => { client.loadBoard(id).then(() => setGone(false), (e) => { if (e instanceof ApiRequestError && (e.status === 404 || e.status === 400 || e.status === 403)) setGone(true); else fail(e); }); }, [id]);
  // Las que llegaron desde la última visita llevan su marca mientras siga aquí, aunque ya no cuenten como nuevas.
  const [fresh, setFresh] = useState<ReadonlySet<string>>(() => new Set()), news = info?.fresh ?? 0, loaded = !!board;
  useEffect(() => {
    if (!board || !news) return;
    const newest = board.cards.filter((c) => c.authorId !== me).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, news).map((c) => c.id);
    setFresh((s) => new Set([...s, ...newest]));
    void client.boardSeen(id, ws.id).catch(() => {});
  }, [loaded, news, id]);
  // Un enlace a una tarjeta (?c=…) la abre encima; al cerrarla queda la dirección del tablero.
  useEffect(() => {
    if (!loaded) return;
    const visit = () => { const c = queryParam('c'); if (c) openCardDialog(ws, id, c, () => navigate(communityPath(ws.id, 'tablero', id), true)); };
    visit();
    return onRoute(communityPath(ws.id, 'tablero', id), visit);
  }, [ws.id, id, loaded]);

  const tags = useMemo(() => { const n = new Map<string, number>(); for (const c of board?.cards ?? []) if (c.tag) n.set(c.tag, (n.get(c.tag) ?? 0) + 1); return [...n].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 12).map(([x]) => x); }, [board?.cards]);
  const shown = useMemo(() => {
    const words = fold(q.trim()).split(/\s+/).filter(Boolean);
    return (board?.cards ?? []).filter((c) => (!tag || c.tag === tag) && (!mine || c.authorId === me || c.assigneeId === me || c.iAmIn)
      && (!words.length || words.every((w) => fold([c.title, c.body, c.tag, personById(d, c.authorId)?.name, c.org].filter(Boolean).join(' ')).includes(w))));
  }, [board?.cards, q, tag, mine, me, d]);
  const open = useCallback((c: BoardCardDTO) => openCardDialog(ws, id, c.id), [ws, id]);
  const start = useCallback((c: BoardCardDTO | null) => { setDrag(c?.id ?? null); if (!c) setOver(null); }, []);

  if (!board) return (
    <div className="page cm-page"><div className="page-narrow cm">
      <button type="button" className="cm-back" onClick={() => navigate(communityPath(ws.id), true)}><Icon name="back" size={17} />{ws.name}</button>
      {gone || had.current ? <div className="cm-empty" role="alert"><span aria-hidden>📌</span><b>{t('bd.gone')}</b><button type="button" className="btn" onClick={() => navigate(communityPath(ws.id), true)}>{t('cm.goTo', { name: ws.name })}</button></div> : <Waiting />}
    </div></div>
  );
  const here = board.columns.find((c) => c.id === at) ?? board.columns[0]!, card = drag ? board.cards.find((c) => c.id === drag) : undefined;
  const hover = (e: DragEvent, col: BoardColumnDTO, before: string | null) => {
    if (!card || !e.dataTransfer.types.includes(DRAG)) return;
    e.preventDefault(); e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    if (over?.col !== col.id || over.before !== before) setOver({ col: col.id, before });
  };
  const drop = (e: DragEvent, col: BoardColumnDTO, before: string | null) => {
    if (!card) return;
    e.preventDefault(); e.stopPropagation();
    start(null);
    if (before !== card.id) void move(card, col, before);
  };
  const filtered = !!tag || mine || !!q.trim();
  return (
    <div className="page cm-page bd-page"><div className="bd">
      <button type="button" className="cm-back" onClick={() => navigate(communityPath(ws.id), true)}><Icon name="back" size={17} />{ws.name}</button>
      <header className="bd-head">
        <span className="cm-tile-ico" aria-hidden>{board.icon || '📌'}</span>
        <div className="grow"><h1>{board.name}</h1>{board.description && <p>{board.description}</p>}</div>
        <div className="bd-go">
          {board.canPost && <button type="button" className="btn accent" onClick={() => openCardForm(board)}><Icon name="plus" size={16} />{t(board.shared ? 'bd.addTask' : 'bd.post')}</button>}
          {board.canManage && <button type="button" className="icon-btn" aria-label={t('bd.options')} title={t('bd.options')} aria-haspopup="menu" onClick={(e) => under(e.currentTarget, boardMenu(ws, board))}><Icon name="more" size={20} /></button>}
        </div>
      </header>
      {board.cards.length > 0 && <div className="bd-bar">
        <div className="saved-kinds bd-tags" role="group" aria-label={t('bd.filter')}>
          <button type="button" className={mine ? 'on' : ''} aria-pressed={mine} onClick={() => setMine(!mine)}>{t('bd.mine')}</button>
          {tags.map((x) => <button key={x} type="button" className={tag === x ? 'on' : ''} aria-pressed={tag === x} onClick={() => setTag(tag === x ? null : x)}>{x}</button>)}
        </div>
        {(board.cards.length > 6 || find) && <button type="button" className={`icon-btn ${find ? 'on' : ''}`} aria-label={t('bd.search')} title={t('bd.search')} aria-pressed={find} onClick={() => { setFind(!find); setQ(''); }}><Icon name="search" size={18} /></button>}
      </div>}
      {find && <input className="input bd-find" type="search" autoFocus value={q} placeholder={t('bd.search')} aria-label={t('bd.search')} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') { setFind(false); setQ(''); } }} />}
      {!board.cards.length ? (
        <div className="cm-empty"><span aria-hidden>{board.icon || '📌'}</span><b>{t('bd.empty')}</b>{board.canPost ? <><p>{t(board.shared ? 'bd.emptyTask' : 'bd.emptyHow')}</p><button type="button" className="btn accent" onClick={() => openCardForm(board)}>{t(board.shared ? 'bd.addTask' : 'bd.post')}</button></> : <p>{t('bd.emptyWait')}</p>}</div>
      ) : <>
        {board.columns.length > 1 && <div className="seg bd-seg" role="tablist" aria-label={board.name} onKeyDown={arrows}>{board.columns.map((c) => <button key={c.id} type="button" role="tab" aria-selected={c.id === here.id} aria-controls={`bd-${c.id}`} tabIndex={c.id === here.id ? 0 : -1} className={c.id === here.id ? 'on' : ''} onClick={() => setAt(c.id)}>{c.name} <i>{shown.filter((x) => x.columnId === c.id).length}</i></button>)}</div>}
        <div className="bd-cols" style={{ '--cols': board.columns.length } as CSSProperties}>
          {board.columns.map((c) => (
            <Column key={c.id} d={d} board={board} col={c} cards={shown.filter((x) => x.columnId === c.id)} me={me} fresh={fresh} here={c.id === here.id} drag={drag} over={over?.col === c.id ? over : null} filtered={filtered}
              onOpen={open} onDrag={start} onOver={hover} onDrop={drop} />
          ))}
        </div>
      </>}
    </div></div>
  );
}

function Column({ d, board, col, cards, me, fresh, here, drag, over, filtered, onOpen, onDrag, onOver, onDrop }: {
  d: BootstrapDTO; board: BoardDTO; col: BoardColumnDTO; cards: BoardCardDTO[]; me: string; fresh: ReadonlySet<string>; here: boolean; drag: string | null; over: { before: string | null } | null; filtered: boolean;
  onOpen: (c: BoardCardDTO) => void; onDrag: (c: BoardCardDTO | null) => void; onOver: (e: DragEvent, col: BoardColumnDTO, before: string | null) => void; onDrop: (e: DragEvent, col: BoardColumnDTO, before: string | null) => void;
}) {
  const [n, setN] = useState(SHOWN);
  return (
    <section id={`bd-${col.id}`} className={`bd-col ${here ? 'is-here' : ''} ${over ? 'is-over' : ''} ${col.done ? 'is-done' : ''}`} aria-label={col.name} onDragOver={(e) => onOver(e, col, null)} onDrop={(e) => onDrop(e, col, null)}>
      <h2><span className="bd-dot" style={col.color ? { background: col.color } : undefined} aria-hidden>{col.done && <Icon name="check" size={11} />}</span><span className="ellipsis">{col.name}</span><i>{cards.length}</i>
        {board.canPost && !col.done && board.columns.length > 1 && <button type="button" className="icon-btn" aria-label={t('bd.addTo', { name: col.name })} title={t('bd.addTo', { name: col.name })} onClick={() => openCardForm(board, undefined, col.id)}><Icon name="plus" size={17} /></button>}</h2>
      <ul>
        {cards.slice(0, n).map((c) => (
          <li key={c.id} className={over?.before === c.id && drag !== c.id ? 'is-before' : ''} onDragOver={(e) => onOver(e, col, c.id)} onDrop={(e) => onDrop(e, col, c.id)}>
            <Card d={d} board={board} card={c} me={me} isNew={fresh.has(c.id)} dragging={drag === c.id} onOpen={onOpen} onDrag={onDrag} />
          </li>
        ))}
        {over && !over.before && drag && <li className="bd-drop" aria-hidden />}
      </ul>
      {cards.length > n && <button type="button" className="link-btn bd-more" onClick={() => setN(n + SHOWN)}>{t('anon.loadMore')}</button>}
      {!cards.length && !over && <p className="bd-none">{t(filtered ? 'bd.nothing' : col.done ? 'bd.noDone' : 'bd.noCards')}</p>}
    </section>
  );
}

const Card = memo(function Card({ d, board, card, me, isNew, dragging, onOpen, onDrag }: { d: BootstrapDTO; board: BoardDTO; card: BoardCardDTO; me: string; isNew: boolean; dragging: boolean; onOpen: (c: BoardCardDTO) => void; onDrag: (c: BoardCardDTO | null) => void }) {
  const author = personById(d, card.authorId), who = board.shared ? personById(d, card.assigneeId ?? '') : author, mine = canMove(board, card, me);
  return (
    <article className={`bd-card ${card.doneAt ? 'is-done' : ''} ${dragging ? 'is-dragging' : ''}`} draggable={mine} {...menuProps(() => cardMenu(board, card, me))}
      onDragStart={(e) => { e.dataTransfer.setData(DRAG, card.id); e.dataTransfer.effectAllowed = 'move'; onDrag(card); }} onDragEnd={() => onDrag(null)} onClick={(e) => { if (!(e.target as HTMLElement).closest('button')) onOpen(card); }}>
      {(isNew || card.tag || card.dueOn) && <div className="bd-marks">
        {isNew && <span className="bd-new">{t('bd.new1')}</span>}
        {card.tag && <span className="bd-tag">{card.tag}</span>}
        {card.dueOn && !card.doneAt && <span className={`bd-due ${dueTone(card)}`}><Icon name="clock" size={12} />{dueText(card.dueOn)}</span>}
      </div>}
      <h3><button type="button" onClick={() => onOpen(card)}>{card.title}</button></h3>
      {card.body && <p>{card.body}</p>}
      <footer>
        {who ? <><Avatar person={who} org={orgById(d, who.orgId)} size={24} /><span className="grow ellipsis"><b>{who.id === me ? t('anon.you') : who.name}</b>{card.org && !board.shared && who.id !== me ? ` · ${card.org}` : ''}</span></> : <span className="grow ellipsis muted">{t(board.shared ? 'bd.nobody' : 'bd.someone')}</span>}
        {card.comments > 0 && <span className="bd-n" title={t('bd.comments')}><Icon name="thread" size={14} />{card.comments}</span>}
        {!board.shared && (card.interested > 0 || (card.authorId !== me && !card.doneAt)) && (
          <button type="button" className={`bd-like ${card.iAmIn ? 'is-on' : ''}`} disabled={card.authorId === me || !!card.doneAt} aria-pressed={card.iAmIn} aria-label={card.interested ? tn(card.interested, 'bd.likesOne', 'bd.likesMany') : t('bd.like')} title={t(card.iAmIn ? 'bd.liked' : 'bd.like')} onClick={() => void client.cardInterest(card, !card.iAmIn).catch(fail)}><span aria-hidden>🙋</span>{card.interested > 0 && card.interested}</button>
        )}
      </footer>
    </article>
  );
});

function boardMenu(ws: WorkspaceDTO, b: BoardDTO): MenuItem[] {
  return [
    { label: t('bd.settings'), icon: '⚙', onSelect: () => openBoardForm(ws.id, b) },
    { label: t('bd.new'), icon: '📌', onSelect: () => openNewBoard(ws.id) },
    { label: t('bd.close'), icon: '🗄', danger: true, onSelect: () => onYes(t('bd.closeAsk', { name: b.name }), t('bd.close'), () => client.updateBoard(b.id, ws.id, { archived: true }).then(() => { toast(t('bd.closed', { name: b.name })); navigate(communityPath(ws.id), true); }).catch(fail)) },
  ];
}

// ---------- Una tarjeta ----------
let openNow: string | null = null;
function openCardDialog(ws: WorkspaceDTO, boardId: string, cardId: string, onGone?: () => void) {
  if (openNow === cardId) return;
  openNow = cardId;
  openCard((close) => <CardDialog ws={ws} boardId={boardId} cardId={cardId} onClose={() => { openNow = null; close(); if (queryParam('c')) (onGone ?? (() => navigate(communityPath(ws.id, 'tablero', boardId), true)))(); }} />);
}
function CardDialog({ ws, boardId, cardId, onClose }: { ws: WorkspaceDTO; boardId: string; cardId: string; onClose: () => void }) {
  const d = useClient((s) => s.data)!, board = useClient((s) => s.boards[boardId]), card = board?.cards.find((c) => c.id === cardId), me = d.me.id;
  const [detail, setDetail] = useState<BoardCardDetailDTO | null>(null), [text, setText] = useState(''), [busy, setBusy] = useState(false);
  useEffect(() => () => { openNow = null; }, []);
  // El tablero avisa que algo cambió en esta tarjeta: se vuelven a pedir sus comentarios y a quiénes les interesa.
  const version = card ? `${card.updatedAt}·${card.comments}·${card.interested}` : '';
  useEffect(() => {
    const stop = new AbortController();
    client.cardDetail(cardId, stop.signal).then(setDetail).catch((e) => { if (!stop.signal.aborted) { fail(e); if (e instanceof ApiRequestError && e.status === 404) onClose(); } });
    return () => stop.abort();
  }, [cardId, version]);
  if (!board || !card) return <Modal title={board?.name ?? ws.name} onClose={onClose} className="cm-modal bd-modal">{detail || !board ? <div className="cm-empty is-small"><span aria-hidden>📌</span><b>{t('bd.cardGone')}</b></div> : <Waiting />}</Modal>;
  // En un tablero de equipo cualquiera cambia una tarjeta: se dice quién, si no fue quien la publicó.
  const author = personById(d, card.authorId), editor = card.editedBy && card.editedBy !== card.authorId ? personById(d, card.editedBy) : null, col = board.columns.find((c) => c.id === card.columnId), mine = card.authorId === me, moves = canMove(board, card, me), end = board.columns.find((c) => c.done);
  const who = (detail?.interestedIds ?? []).map((x) => personById(d, x)).filter((p): p is PersonDTO => !!p);
  const send = (e: FormEvent) => {
    e.preventDefault();
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true);
    client.commentCard(card, body).then((c) => { setText(''); setDetail((x) => (x && !x.comments.some((y) => y.id === c.id) ? { ...x, comments: [...x.comments, c] } : x)); }).catch(fail).finally(() => setBusy(false));
  };
  const dropComment = (id: string) => client.removeCardComment(id).then(() => setDetail((x) => (x ? { ...x, comments: x.comments.filter((c) => c.id !== id) } : x))).catch(fail);
  return (
    <Modal title={board.name} onClose={onClose} className="cm-modal bd-modal" actions={<button type="button" className="icon-btn" aria-label={t('common.more')} title={t('common.more')} aria-haspopup="menu" onClick={(e) => under(e.currentTarget, cardMenu(board, card, me))}><Icon name="more" size={19} /></button>}>
      <div className="bd-full">
        <div className="bd-marks">
          {moves ? <button type="button" className="bd-state" aria-haspopup="menu" onClick={(e) => { const r = e.currentTarget; under(r, board.columns.map((c) => ({ label: c.name, icon: c.id === card.columnId ? '●' : c.done ? '✓' : '○', onSelect: () => { if (c.id !== card.columnId) void move(card, c); } })), 220); }}><span className="bd-dot" style={col?.color ? { background: col.color } : undefined} aria-hidden>{col?.done && <Icon name="check" size={11} />}</span>{col?.name}<Icon name="down" size={14} /></button>
            : <span className="bd-state"><span className="bd-dot" style={col?.color ? { background: col.color } : undefined} aria-hidden>{col?.done && <Icon name="check" size={11} />}</span>{col?.name}</span>}
          {card.tag && <span className="bd-tag">{card.tag}</span>}
          {card.dueOn && <span className={`bd-due ${dueTone(card)}`}><Icon name="clock" size={12} />{dueText(card.dueOn)}</span>}
        </div>
        <h2>{card.title}</h2>
        {author && <button type="button" className="bd-author" onClick={() => openPerson(author)}><Avatar person={author} org={orgById(d, author.orgId)} size={38} /><span className="grow"><b className="ellipsis">{author.name}</b><span className="ellipsis">{[author.title, card.org, timeLabel(card.createdAt)].filter(Boolean).join(' · ')}</span></span></button>}
        {editor && <p className="bd-hint">{t('bd.editedBy', { name: editor.name, when: timeLabel(card.updatedAt) })}</p>}
        {card.body && <div className="bd-text"><Linkify text={card.body} /></div>}
        {card.link && <a className="bd-link" href={card.link} target="_blank" rel="noopener noreferrer nofollow"><Icon name="link" size={16} /><span className="grow ellipsis">{host(card.link)}</span><Icon name="open" size={15} /></a>}
        {board.shared && <Assignee d={d} id={card.assigneeId} label disabled={!moves} onClick={() => openAssign(ws, card.assigneeId, (id) => void client.updateCard(card.id, { assigneeId: id }).catch(fail))} />}
        {(!mine || (moves && end)) && <div className="bd-acts">
          {!mine && author && !card.doneAt && !board.shared && <button type="button" className="btn accent" onClick={() => { onClose(); writeTo(author, card, board); }}><Icon name="send" size={16} />{t('bd.write', { name: firstName(author.name) })}</button>}
          {!mine && !card.doneAt && !board.shared && <button type="button" className={`btn ${card.iAmIn ? 'is-on' : ''}`} aria-pressed={card.iAmIn} onClick={() => void client.cardInterest(card, !card.iAmIn).catch(fail)}><span aria-hidden>🙋</span>{t(card.iAmIn ? 'bd.liked' : 'bd.like')}{card.interested > 0 && ` · ${card.interested}`}</button>}
          {moves && end && !card.doneAt && (mine || board.shared || board.canManage) && <button type="button" className={`btn ${mine || board.shared ? 'accent' : ''}`} onClick={() => void move(card, end)}><Icon name="check" size={16} />{t('bd.finish', { name: end.name })}</button>}
        </div>}
        {!board.shared && (who.length > 0 ? <section className="bd-who"><h4>{tn(who.length, 'bd.likesOne', 'bd.likesMany')}</h4>
          <div className="info-box">{who.map((p) => <div key={p.id} className="info-line"><button type="button" className="info-line-main" onClick={() => openPerson(p)}><Avatar person={p} org={orgById(d, p.orgId)} size={32} /><span className="grow"><span className="info-label ellipsis">{p.name}</span><span className="info-value ellipsis">{[p.title, orgById(d, p.orgId)?.name].filter(Boolean).join(' · ')}</span></span></button>{p.id !== me && <button type="button" className="btn small" onClick={() => { onClose(); writeTo(p, card, board); }}>{t('bd.write1')}</button>}</div>)}</div></section>
          : mine && !card.doneAt && <p className="bd-hint">{t('bd.waitLikes')}</p>)}
        <section className="bd-talk"><h4>{t('bd.comments')}{card.comments > 0 && <span>{card.comments}</span>}</h4>
          {!detail ? <Waiting /> : detail.comments.length > 0 && <ul>{detail.comments.map((c) => {
            const p = personById(d, c.authorId), own = c.authorId === me;
            return (
              <li key={c.id}><Avatar person={p} org={orgById(d, p?.orgId)} size={30} />
                <div className="grow"><div className="bd-by"><b className="ellipsis">{p?.name ?? t('bd.someone')}</b><time>{timeLabel(c.createdAt)}</time>{(own || board.canManage) && <button type="button" className="icon-btn" aria-label={t('bd.dropComment')} title={t('bd.dropComment')} onClick={() => void dropComment(c.id)}><Icon name="close" size={14} /></button>}</div><div className="bd-text"><Linkify text={c.body} /></div></div>
              </li>
            );
          })}</ul>}
          <form className="bd-write" onSubmit={send}><textarea className="input" rows={1} maxLength={2000} value={text} placeholder={t('bd.commentHint')} aria-label={t('bd.commentHint')} onChange={(e) => { setText(e.target.value); e.target.style.height = 'auto'; e.target.style.height = `${e.target.scrollHeight}px`; }} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && matchMedia('(hover: hover)').matches) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); } }} />
            <button className="icon-btn bd-send" disabled={!text.trim() || busy} aria-label={t('anon.send')} title={t('anon.send')}><Icon name="send" size={18} /></button></form>
        </section>
      </div>
    </Modal>
  );
}

/** Quién se encarga, con su cara; al tocarlo se escoge a otra persona. */
function Assignee({ d, id, label = false, disabled, onClick }: { d: BootstrapDTO; id: string | null; label?: boolean; disabled?: boolean; onClick: () => void }) {
  const p = personById(d, id ?? ''), name = p?.name ?? t('bd.nobody');
  return (
    <div className="info-box"><button type="button" className="info-line" aria-label={`${t('bd.assignee')}: ${name}`} disabled={disabled} onClick={onClick}>
      {p ? <Avatar person={p} org={orgById(d, p.orgId)} size={30} /> : <span className="info-ico"><Icon name="person" size={16} /></span>}
      <span className="grow">{label && <span className="info-value">{t('bd.assignee')}</span>}<span className="info-label">{name}</span></span><Icon name="down" size={16} />
    </button></div>
  );
}
/** Quién se encarga de una tarea: cualquiera de la comunidad. */
function PersonList({ ws, current, onPick }: { ws: WorkspaceDTO; current: string | null; onPick: (id: string | null) => void }) {
  const d = useClient((s) => s.data)!, [q, setQ] = useState('');
  const words = fold(q.trim()), people = ws.memberIds.map((x) => personById(d, x)).filter((p): p is PersonDTO => !!p && p.kind === 'human' && (!words || fold(`${p.name} ${orgById(d, p.orgId)?.name ?? ''}`).includes(words))).sort((a, b) => Number(b.id === d.me.id) - Number(a.id === d.me.id) || a.name.localeCompare(b.name));
  return (
    <div className="info-box cm-pick">
      <input className="input info-find" type="search" autoFocus value={q} placeholder={t('cm.find')} aria-label={t('cm.find')} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }} />
      <div className="cm-pick-list">
        {current && !q && <button type="button" className="info-line" onClick={() => onPick(null)}><span className="info-ico"><Icon name="close" size={16} /></span><span className="info-label">{t('bd.unassign')}</span></button>}
        {people.slice(0, 80).map((p) => <button key={p.id} type="button" className="info-line" onClick={() => onPick(p.id)}><Avatar person={p} org={orgById(d, p.orgId)} size={32} /><span className="grow"><span className="info-label ellipsis">{p.id === d.me.id ? `${p.name} (${t('anon.you')})` : p.name}</span><span className="info-value ellipsis">{[p.title, orgById(d, p.orgId)?.name].filter(Boolean).join(' · ')}</span></span>{p.id === current && <Icon name="check" size={16} />}</button>)}
        {!people.length && <div className="info-none">{t('cm.nobody')}</div>}
      </div>
    </div>
  );
}
const openAssign = (ws: WorkspaceDTO, current: string | null, onPick: (id: string | null) => void) => openDialog((close) => (
  <Modal title={t('bd.assignee')} onClose={close} className="cm-modal"><PersonList ws={ws} current={current} onPick={(id) => { onPick(id); close(); }} /></Modal>
));

// ---------- Publicar o cambiar una tarjeta ----------
function CardForm({ board, card, columnId, onClose }: { board: BoardDTO; card?: BoardCardDTO; columnId?: string; onClose: () => void }) {
  const d = useClient((s) => s.data)!, ws = d.workspaces.find((w) => w.id === board.communityId), places = board.columns.filter((c) => !c.done), pick = !card && places.length > 1;
  const [col, setCol] = useState<string | null>(columnId ?? (pick && !board.shared ? null : places[0]?.id ?? board.columns[0]!.id));
  const [title, setTitle] = useState(card?.title ?? ''), [body, setBody] = useState(card?.body ?? ''), [tag, setTag] = useState(card?.tag ?? ''), [link, setLink] = useState(card?.link ?? ''), [due, setDue] = useState(card?.dueOn ?? ''), [who, setWho] = useState(card?.assigneeId ?? null), [picking, setPicking] = useState(false), [busy, setBusy] = useState(false);
  const known = useMemo(() => [...new Set(board.cards.map((c) => c.tag).filter((x): x is string => !!x))].slice(0, 30), [board.cards]);
  const url = link.trim() && !/^https?:\/\//i.test(link.trim()) ? `https://${link.trim()}` : link.trim(), badLink = !!url && !/^https?:\/\/[^\s.]+\.[^\s]{2,}/i.test(url);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (busy || badLink || !col) return;
    setBusy(true);
    const x = { title: title.trim(), body: body.trim(), tag: tag.trim() || null, link: url || null, dueOn: due || null, ...(board.shared ? { assigneeId: who } : {}) };
    (card ? client.updateCard(card.id, x) : client.createCard(board.id, { ...x, columnId: col })).then(() => { onClose(); toast(t(card ? 'cm.saved' : 'bd.posted'), undefined, 2600, 'board'); }).catch((err) => { fail(err); setBusy(false); });
  };
  // Escoger a la persona es un paso del mismo formulario: otra ventana lo cerraría con lo escrito.
  if (picking && ws) return <Modal title={t('bd.assignee')} onClose={() => setPicking(false)} className="cm-modal"><PersonList ws={ws} current={who} onPick={(id) => { setWho(id); setPicking(false); }} /></Modal>;
  return (
    <Modal title={t(card ? 'bd.edit' : board.shared ? 'bd.addTask' : 'bd.post')} onClose={onClose} className="cm-modal">
      <form className="cm-form" onSubmit={submit}>
        {pick && <div className="field"><span>{t('bd.where')}</span><div className="bd-pick" role="radiogroup" aria-label={t('bd.where')} onKeyDown={arrows}>{places.map((c) => <button key={c.id} type="button" role="radio" aria-checked={col === c.id} tabIndex={tabStop(places.map((o) => o.id), col, c.id)} className={col === c.id ? 'on' : ''} onClick={() => setCol(c.id)}><span className="bd-dot" style={c.color ? { background: c.color } : undefined} aria-hidden />{c.name}</button>)}</div></div>}
        <label className="field"><span>{t('bd.title')}</span><input className="input" autoFocus={!pick || !!col} required minLength={2} maxLength={140} value={title} placeholder={t(board.shared ? 'bd.titleTask' : 'bd.titleHint')} onChange={(e) => setTitle(e.target.value)} /></label>
        <label className="field"><span>{t('bd.body')}</span><textarea className="input" rows={4} maxLength={4000} value={body} placeholder={t(board.shared ? 'bd.bodyTask' : 'bd.bodyHint')} onChange={(e) => setBody(e.target.value)} /></label>
        {board.shared && ws && <div className="field"><span>{t('bd.assignee')}</span><Assignee d={d} id={who} onClick={() => setPicking(true)} /></div>}
        <div className="bd-row">
          <label className="field"><span>{t('bd.tag')}</span><input className="input" maxLength={30} value={tag} list="bd-tags" placeholder={t('bd.tagHint')} onChange={(e) => setTag(e.target.value)} /><datalist id="bd-tags">{known.map((x) => <option key={x} value={x} />)}</datalist></label>
          <label className="field"><span>{t(board.shared ? 'bd.dueTask' : 'bd.due')}</span><input className="input" type="date" value={due} onChange={(e) => setDue(e.target.value)} /></label>
        </div>
        <label className="field"><span>{t('bd.link')}</span><input className="input" inputMode="url" maxLength={2000} value={link} placeholder="https://" onChange={(e) => setLink(e.target.value)} />{badLink && <span className="error small" role="alert">{t('bd.badLink')}</span>}</label>
        <button className="btn accent cm-go" disabled={busy || title.trim().length < 2 || !col || badLink}>{busy ? t('common.wait') : t(card ? 'cm.save' : board.shared ? 'bd.createTask' : 'bd.post')}</button>
      </form>
    </Modal>
  );
}
const openCardForm = (board: BoardDTO, card?: BoardCardDTO, columnId?: string) => openDialog((close) => <CardForm board={board} card={card} columnId={columnId} onClose={close} />);

// ---------- Crear un tablero o cambiarlo ----------
interface Col { id?: string; name: string; color: string | null; done: boolean }
interface Template { key: string; icon: string; name: Key; about: Key; posting: BoardPosting; shared: boolean; columns: [Key, string | null, boolean?][] }
const TEMPLATES: Template[] = [
  { key: 'market', icon: '🤝', name: 'bd.t.market', about: 'bd.t.marketAbout', posting: 'members', shared: false, columns: [['bd.c.want', '#2F6FDB'], ['bd.c.give', '#1A7F51'], ['bd.c.solved', null, true]] },
  { key: 'calls', icon: '📣', name: 'bd.t.calls', about: 'bd.t.callsAbout', posting: 'admins', shared: false, columns: [['bd.c.open', '#C2410C'], ['bd.c.closed', null, true]] },
  { key: 'perks', icon: '🎁', name: 'bd.t.perks', about: 'bd.t.perksAbout', posting: 'members', shared: false, columns: [['bd.c.valid', '#7C4DDB'], ['bd.c.expired', null, true]] },
  { key: 'tasks', icon: '✅', name: 'bd.t.tasks', about: 'bd.t.tasksAbout', posting: 'members', shared: true, columns: [['bd.c.todo', '#8A8F98'], ['bd.c.doing', '#2F6FDB'], ['bd.c.done', null, true]] },
  { key: 'blank', icon: '📌', name: 'bd.t.blank', about: 'bd.t.blankAbout', posting: 'members', shared: false, columns: [['bd.c.one', '#2F6FDB'], ['bd.c.done', null, true]] },
];
const BOARD_ICONS = ['📌', '🤝', '📣', '🎁', '✅', '💼', '🎓', '🛠️', '🏠', '💡', '🚀'];
const NEW_COLORS = ['#2F6FDB', '#1A7F51', '#C2410C', '#7C4DDB', '#0A7C87', '#B83280'];
function BoardForm({ communityId, board, from, onClose }: { communityId: string; board?: BoardDTO; from?: Template; onClose: () => void }) {
  const [name, setName] = useState(board?.name ?? (from && from.key !== 'blank' ? t(from.name) : '')), [icon, setIcon] = useState(board?.icon ?? from?.icon ?? '📌'), [about, setAbout] = useState(board?.description ?? ''), [busy, setBusy] = useState(false);
  const [posting, setPosting] = useState<BoardPosting>(board?.posting ?? from?.posting ?? 'members'), [shared, setShared] = useState(board?.shared ?? from?.shared ?? false);
  const [cols, setCols] = useState<Col[]>(() => board?.columns.map((c) => ({ ...c })) ?? from!.columns.map(([k, color, done]) => ({ name: t(k), color, done: !!done })));
  const list = useRef<HTMLDivElement>(null), names = cols.map((c) => c.name.trim()), ready = name.trim().length >= 2 && names.every(Boolean) && new Set(names.map((x) => x.toLowerCase())).size === names.length;
  // Quitar una columna no borra sus tarjetas: pasan a la primera, y se dice antes de guardar.
  const moved = board?.cards.filter((k) => !cols.some((c) => c.id === k.columnId)).length ?? 0;
  const set = (i: number, x: Partial<Col>) => setCols(cols.map((c, n) => (n === i ? { ...c, ...x } : c)));
  const add = () => { const at = cols.findIndex((c) => c.done), next = { name: '', color: NEW_COLORS[cols.length % NEW_COLORS.length]!, done: false }; setCols(at < 0 ? [...cols, next] : [...cols.slice(0, at), next, ...cols.slice(at)]); requestAnimationFrame(() => list.current?.querySelectorAll<HTMLInputElement>('input')[at < 0 ? cols.length : at]?.focus()); };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!ready || busy) return;
    const x = { name: name.trim(), icon, description: about.trim(), posting, shared };
    const list = (all: Col[]) => all.map((c) => ({ ...(c.id ? { id: c.id } : {}), name: c.name.trim(), color: c.color, done: c.done })), columns = list(cols);
    // Las columnas viajan todas juntas: si no toqué ninguna, no van, y se queda la que otra persona haya puesto mientras tanto.
    const patch = board && { ...onlyChanged(x, board), ...(JSON.stringify(columns) === JSON.stringify(list(board.columns)) ? {} : { columns }) };
    if (patch && !Object.keys(patch).length) return onClose();
    setBusy(true);
    (patch ? client.updateBoard(board!.id, communityId, patch).then(() => toast(t('cm.saved')))
      : client.createBoard(communityId, { ...x, columns: cols.map((c) => ({ name: c.name.trim(), color: c.color, done: c.done })) }).then((r) => navigate(communityPath(communityId, 'tablero', r.boardId)))).then(onClose).catch((err) => { fail(err); setBusy(false); });
  };
  return (
    <Modal title={t(board ? 'bd.settings' : 'bd.new')} onClose={onClose} className="cm-modal">
      <form className="cm-form" onSubmit={submit}>
        <div className="cm-look"><span className="cm-tile-ico" aria-hidden>{icon}</span><label className="field grow"><span>{t('cm.name')}</span><input className="input" autoFocus={!name} required minLength={2} maxLength={60} value={name} placeholder={t('bd.nameHint')} onChange={(e) => setName(e.target.value)} /></label></div>
        <IconPick label={t('cm.icon')} value={icon} options={BOARD_ICONS} onChange={(x) => setIcon(x ?? '📌')} />
        <label className="field"><span>{t('bd.about')}</span><input className="input" maxLength={300} value={about} placeholder={t('bd.aboutHint')} onChange={(e) => setAbout(e.target.value)} /></label>
        <div className="field"><span>{t('bd.columns')}</span>
          <div className="bd-cols-edit" ref={list}>
            {cols.map((c, i) => (
              <div key={c.id ?? i}><span className="bd-dot" style={c.color ? { background: c.color } : undefined} aria-hidden>{c.done && <Icon name="check" size={11} />}</span>
                <input className="input" maxLength={40} value={c.name} aria-label={t('bd.columnN', { n: i + 1 })} placeholder={t('bd.columnN', { n: i + 1 })} onChange={(e) => set(i, { name: e.target.value })} />
                <button type="button" className={`icon-btn ${c.done ? 'on' : ''}`} aria-pressed={c.done} aria-label={t('bd.isDone', { name: c.name })} title={t('bd.isDone', { name: c.name })} onClick={() => set(i, { done: !c.done, color: c.done ? NEW_COLORS[i % NEW_COLORS.length]! : null })}><Icon name="check" size={17} /></button>
                {cols.length > 1 && <button type="button" className="icon-btn" aria-label={t('bd.dropColumn')} title={t('bd.dropColumn')} onClick={() => setCols(cols.filter((_, n) => n !== i))}><Icon name="close" size={16} /></button>}</div>
            ))}
          </div>
          <span className="hint small">{t('bd.columnsHint')}</span>
          {moved > 0 && <span className="bd-moved" role="status">{t(moved === 1 ? 'bd.moveOne' : 'bd.moveMany', { n: moved, name: names[0] || t('bd.columnN', { n: 1 }) })}</span>}
          {cols.length < BOARD_COLUMNS_MAX && <button type="button" className="btn small bd-add-col" onClick={add}><Icon name="plus" size={14} />{t('bd.addColumn')}</button>}
        </div>
        <div className="info-box">
          <Toggle label={t('bd.anyone')} hint={t('bd.anyoneHint')} on={posting === 'members'} set={(on) => setPosting(on ? 'members' : 'admins')} />
          <Toggle label={t('bd.shared')} hint={t('bd.sharedHint')} on={shared} set={setShared} />
        </div>
        <button className="btn accent cm-go" disabled={!ready || busy}>{busy ? t('common.wait') : t(board ? 'cm.save' : 'bd.create')}</button>
      </form>
    </Modal>
  );
}
const openBoardForm = (communityId: string, board?: BoardDTO, from?: Template) => openDialog((close) => <BoardForm communityId={communityId} board={board} from={from} onClose={close} />);
/** Primero para qué es: cada plantilla trae sus columnas y todo se puede cambiar. */
export const openNewBoard = (communityId: string) => openDialog((close) => (
  <Modal title={t('bd.new')} onClose={close} className="cm-modal">
    <div className="info-box bd-templates">
      {TEMPLATES.map((x) => <button key={x.key} type="button" className="info-line" onClick={() => { close(); openBoardForm(communityId, undefined, x); }}><span className="cm-tile-ico" aria-hidden>{x.icon}</span><span className="grow"><span className="info-label">{t(x.name)}</span><span className="info-value">{t(x.about)}</span></span><Icon name="down" size={16} /></button>)}
    </div>
  </Modal>
));
