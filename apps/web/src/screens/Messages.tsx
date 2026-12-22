import { memo, useEffect, useMemo, useRef, useState } from 'react';
import type { BootstrapDTO, IssueDTO, LinkPreviewMode, MessageDTO, TopicDTO } from '@tiecoms/contracts';
import type { PendingMessage } from '@tiecoms/client-core';
import { client } from '../app-client.ts';
import { locale, systemText, t } from '../i18n.ts';
import { menuProps, openMenuAt, type MenuItem } from '../menu.tsx';
import { personMenu } from '../actions.tsx';
import { navigate } from '../router.ts';
import { Avatar, GG_ID, clockLabel, conversationTitle, orgById, personById, personInk } from '../ui.tsx';
import { historicalPerson } from '../historical-author.ts';
import { HistoricalAuthorBadge } from '../historical-author-badge.tsx';
import type { Kids } from '../steady.ts';
import { AttachmentsView } from './Attachments.tsx';
import { EventChatCard, IssueChatCard, MailSharedRow, WaSharedRow, openEvent, openMailDrawer } from '../later.tsx';
import { openTranscript } from './Call.tsx';
import { Notice17Row, ViewOnceBubble, parseNotice } from './Chat17.tsx';
import { ThreadChip } from './ChatBar.tsx';
import { GgActionsRow } from './Assistant.tsx';
import { MergedCard } from './Lineage.tsx';
import { LinkGroup, MessageLinks, isLinkOnly } from './Links.tsx';
import { CommentsNoticeLine, WaIcon, cardQuote, type CardActions, type WaShared } from '../mail-bits.tsx';
import { MessageText, mentionsMe } from './Mentions.tsx';
import { ReactionBar, isJumbo } from './Reactions.tsx';
import { SideChip } from './Side.tsx';
import { TopicTag } from './Topics.tsx';
import { CompanyWelcomeCard, GroupWelcomeCard } from './Welcome.tsx';
import { Icon } from '../icons.tsx';

/**
 * Los mensajes de un chat, separados de la pantalla (Conversation.tsx) y con memoria: escribir, leer, pasar el mouse o
 * recibir algo en otro chat no vuelve a pintar los que no cambiaron (CH125). Reglas para que siga siendo cierto:
 * - `d` es el de `useDirectory` (no cambia con los contadores) y `api` el de `useSteadyApi` (no cambia nunca).
 * - A la fila solo le llega lo suyo: su cita, su tema, su tarea, sus hilos. Nada de «todo el chat».
 */
export type Row =
  | { kind: 'day'; key: string; label: string }
  /** `pending`: aún no lo confirma el servidor. Es la misma fila antes y después: al confirmarse no salta. */
  | { kind: 'msg'; key: string; m: MessageDTO; cont: boolean; pending?: PendingMessage }
  /** Varios mensajes seguidos de la misma persona que son solo enlaces: «Laura compartió 5 enlaces». */
  | { kind: 'links'; key: string; msgs: MessageDTO[] }
  /** Línea «N mensajes nuevos» sobre el primer no leído (queda hasta salir del chat). */
  | { kind: 'new'; key: string };

/** Lo que una fila le pide al chat. */
export interface MessageApi {
  menu: (m: MessageDTO) => MenuItem[];
  jump: (seq: number) => void;
  select: (m: MessageDTO) => void;
  react: (m: MessageDTO, emoji: string) => void;
  pickReaction: (m: MessageDTO, x: number, y: number) => void;
  reply: (m: MessageDTO) => void;
  thread: (m: MessageDTO) => void;
  copy: (m: MessageDTO) => void;
  openChat: (id: string) => void;
  openIssue: (id: string) => void;
  newIssue: (m: MessageDTO, title?: string) => void;
  tag: (el: HTMLElement, m: MessageDTO) => void;
  cancelEdit: () => void;
  saveEdit: (m: MessageDTO, text: string) => void;
  expandLinks: (key: string) => void;
  cards: (m: MessageDTO, emailId: string | undefined) => CardActions;
  /** La ficha de quien escribió, al tocar su foto. */
  person: (id: string) => void;
}

/** Lo que vale para todo el chat. */
export interface MessageSetup {
  conversationId: string;
  direct: boolean;
  embedded: boolean;
  canPost: boolean;
  canThread: boolean;
  canOpenIssues: boolean;
  /** Se pueden elegir varios (no en el chat de gg ni en un panel lateral). */
  canSelect: boolean;
  linkPreviews: LinkPreviewMode;
  reactionActions: boolean;
  /** El rol de cada quien en este grupo (member-tags.ts). */
  tags?: Record<string, string>;
}

const NO_KIDS: Kids = { threads: [], sides: [] };
const excerpt = (s: string, n: number) => s.replace(/\s+/g, ' ').trim().slice(0, n);

interface RowProps {
  d: BootstrapDTO; setup: MessageSetup; api: MessageApi;
  m: MessageDTO; cont: boolean; pending: PendingMessage | undefined;
  selected: boolean; selecting: boolean; highlight: boolean; pinned: boolean; anchor: boolean; editing: boolean; live: boolean;
  quoted: MessageDTO | null; topic: TopicDTO | undefined; topicStart: boolean;
  issue: IssueDTO | undefined; kids: Kids;
}

const MessageRow = memo(function MessageRow({ d, setup, api, m, cont, pending, selected, selecting, highlight, pinned, anchor, editing, live, quoted, topic, topicStart, issue, kids }: RowProps) {
  const { embedded, canPost } = setup;
  const mine = m.authorId === d.me.id;
  const historical = (m as MessageDTO & { historicalAuthor?: unknown }).historicalAuthor;
  const archivedAuthor = historicalPerson(historical, m.authorId);
  const author = archivedAuthor ?? personById(d, m.authorId);
  const org = orgById(d, author?.orgId);
  const face = <Avatar person={author} org={org} size={34} />, role = archivedAuthor ? undefined : setup.tags?.[m.authorId];
  const selectable = setup.canSelect && !pending && m.kind === 'text' && !m.deletedAt;
  const menu = useMemo(() => (m.deletedAt || pending ? null : menuProps(() => api.menu(m))), [m, pending, api]);
  const [hover, hoverProps] = useHover();
  const actions = hover && !m.deletedAt && !editing && !pending;
  return (
    <div {...(pending ? {} : { id: `msg-${m.conversationId}-${m.seq}`, 'data-mid': m.id })}
      className={`msg ${cont ? 'cont' : ''} ${mine ? 'is-mine' : ''} ${selected ? 'is-selected' : ''} ${highlight ? 'is-highlight' : ''} ${pinned ? 'is-pinned' : ''} ${anchor ? 'is-anchor' : ''} ${live ? 'is-live' : ''} ${pending ? (pending.status === 'failed' ? 'failed' : 'pending') : ''} ${mentionsMe(d, m) ? 'mentions-me' : ''}`}
      {...(menu ?? {})} {...hoverProps}
      // Shift+clic marca varios mensajes para «✨ Pedir a gg (N)».
      {...(selectable ? {
        onMouseDown: (e: React.MouseEvent) => { if (e.shiftKey) e.preventDefault(); },
        onClickCapture: (e: React.MouseEvent) => { if (e.shiftKey || (selecting && (e.target as HTMLElement).closest('.msg-sel'))) { e.preventDefault(); e.stopPropagation(); api.select(m); } },
      } : {})}>
      <div className="msg-gutter">{cont ? <span className="msg-hour" aria-hidden>{hover ? clockLabel(m.createdAt).replace(/\s?[ap]\.?\s?m\.?$/i, '') : ''}</span> : author && !archivedAuthor && author.id !== GG_ID ? <button type="button" className="msg-face" tabIndex={-1} aria-label={`${author.name} · ${t('person.view')}`} onClick={() => api.person(author.id)}>{face}</button> : face}
        {selectable && (hover || selected || selecting) && <button className={`msg-sel ${selected ? 'on' : ''}`} aria-pressed={selected} aria-label={t('ggs.select')} title={t('ggs.selectHint')}
          onClick={(e) => { e.stopPropagation(); if (!selecting) api.select(m); }}>{selected ? '✓' : ''}</button>}
      </div>
      <div className="msg-main">
        {!cont && (
          <div className="msg-meta">
            {!setup.direct && author && !mine && !archivedAuthor
              // En un grupo, clic en el nombre: escribirle directo sin buscarlo (pedido de Lorena 7-oct).
              ? <button type="button" className="msg-author msg-author-btn" style={{ color: personInk(author.id) }} title={t('people.sendMessage')}
                  onClick={(e) => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); openMenuAt(r.left, r.bottom + 4, personMenu(author, m.conversationId)); }}>{author.name}</button>
              : <span className="msg-author" style={!setup.direct && author ? { color: personInk(author.id) } : undefined}>{author?.name ?? t('chat.formerParticipant')}</span>}
            {role && <span className="role-chip">{role}</span>}
            <HistoricalAuthorBadge value={historical} authorId={m.authorId} language={locale()} />
            <span className={`msg-org ${role ? 'has-role' : ''}`}>{org?.name ?? (author?.guest ? t('common.guest') : '')}</span>
            <span className="msg-time">{clockLabel(m.createdAt)}</span>
            {pinned && <span className="msg-time">📌</span>}
            {!embedded && m.topicId && !m.deletedAt && <TopicTag topic={topic} onClick={canPost && !pending ? (e) => api.tag(e.currentTarget, m) : undefined}
              by={m.topicBy && m.topicBy !== m.authorId ? t('topic.by', { name: m.topicBy === d.me.id ? t('common.youShort') : personById(d, m.topicBy)?.name.split(' ')[0] ?? '' }) : null} />}
          </div>
        )}
        {cont && !embedded && topicStart && !m.deletedAt && <div className="msg-meta is-topic-only"><TopicTag topic={topic} /></div>}
        {m.replyTo && (
          <button className="msg-quote" onClick={() => quoted && api.jump(quoted.seq)}>
            {quoted ? <><b>{personById(d, quoted.authorId)?.name}</b> {quoted.deletedAt ? t('chat.deleted') : excerpt(cardQuote(quoted) ?? quoted.displayBody ?? quoted.body, 120)}</> : t('reply.quoteMissing')}
          </button>
        )}
        {m.forwarded && <ForwardedTag d={d} m={m} />}
        {m.mergedFrom && <MergedCard childId={m.mergedFrom} kind={m.mergedKind} />}
        {editing ? <MessageEdit m={m} api={api} />
          : m.viewOnce && !m.deletedAt && !pending ? <ViewOnceBubble m={m} /> : (
            ((m.displayBody ?? m.body) || m.deletedAt || !m.attachments?.length) && <div className={`msg-body ${!m.deletedAt && isJumbo(m.body) ? 'is-jumbo' : ''}`}>{m.deletedAt ? <i className="muted">{t('chat.deleted')}</i> : m.kind === 'text' ? <MessageText d={d} body={m.displayBody ?? m.body} mentions={m.mentions} refs={m.refs} /> : m.body}{m.editedAt && !m.deletedAt && <span className="msg-edited"> {t('msg.edited')}</span>}</div>
          )}
        {!m.deletedAt && !m.viewOnce && !!m.attachments?.length && <AttachmentsView list={m.attachments} conversationId={canPost && !pending ? setup.conversationId : undefined} onCreateIssue={setup.canOpenIssues && !pending ? (title) => api.newIssue(m, title) : undefined} />}
        {pending && <PendingState p={pending} />}
        {!m.deletedAt && !editing && !m.viewOnce && !pending && <MessageLinks m={m} mode={setup.linkPreviews} onIssue={setup.canOpenIssues ? (title) => api.newIssue(m, title) : undefined} />}
        {!m.deletedAt && !pending && <ReactionBar d={d} m={m} canReact={canPost} actions={setup.reactionActions} onIssue={api.openIssue} />}
        {!embedded && <ThreadChip d={d} threads={kids.threads} onOpen={api.openChat} />}
        {!embedded && <SideChip d={d} sides={kids.sides} onOpen={api.openChat} />}
        {issue && <button className="msg-issue" onClick={() => api.openIssue(issue.id)}>◆ {issue.title}</button>}
        {actions && <MessageActions m={m} setup={setup} api={api} />}
      </div>
    </div>
  );
});

/**
 * Lo de todos los días en un toque; lo demás en «···» (el mismo menú del clic derecho). Antes eran 11 botones por
 * mensaje, montados aunque nadie los mirara. Copiar se queda siempre a la vista (pedido de Danny, 2-oct-2026).
 */
function MessageActions({ m, setup, api }: { m: MessageDTO; setup: MessageSetup; api: MessageApi }) {
  const at = (e: React.MouseEvent) => { const r = e.currentTarget.getBoundingClientRect(); return { x: r.left, y: r.bottom + 6 }; };
  return (
    <div className="msg-actions" role="toolbar" aria-label={t('msg.actions')}>
      {setup.canPost && <button className="is-mid" aria-label={t('react.add')} title={t('react.add')} onClick={(e) => { const p = at(e); api.pickReaction(m, p.x, p.y); }}><Icon name="smile" /></button>}
      {setup.canPost && <button className="is-mid" aria-label={t('menu.reply')} title={t('menu.reply')} onClick={() => api.reply(m)}><Icon name="reply" /></button>}
      {setup.canThread && !m.viewOnce && <button className="is-wide" aria-label={t('menu.derive')} title={t('menu.derive')} onClick={() => api.thread(m)}><Icon name="thread" /></button>}
      {!m.viewOnce && <button className="is-wide" aria-label={t('common.copy')} title={t('common.copy')} onClick={() => api.copy(m)}><Icon name="copy" /></button>}
      <button aria-label={t('common.more')} title={t('common.more')} aria-haspopup="menu" onClick={(e) => { const p = at(e); openMenuAt(p.x, p.y, api.menu(m)); }}><Icon name="more" /></button>
    </div>
  );
}

/**
 * ¿El mouse (o el foco del teclado) está sobre esta fila? Con un respiro: al desplazar el chat o cruzarlo con el mouse
 * no aparece nada; en táctil no hay «encima» (ahí se mantiene pulsado o se desliza).
 */
function useHover() {
  const [on, setOn] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clear = () => { if (timer.current) clearTimeout(timer.current); timer.current = null; };
  useEffect(() => clear, []);
  const [props] = useState(() => ({
    onPointerEnter: (e: React.PointerEvent) => { if (e.pointerType !== 'mouse') return; clear(); timer.current = setTimeout(() => setOn(true), 70); },
    onPointerLeave: () => { clear(); setOn(false); },
    onFocus: (e: React.FocusEvent) => { if (e.target.matches(':focus-visible')) setOn(true); },
    onBlur: (e: React.FocusEvent) => { if (!e.currentTarget.contains(e.relatedTarget)) setOn(false); },
  }));
  return [on, props] as const;
}

/** Corregir un mensaje: el texto vive aquí, así escribir no vuelve a pintar el chat. */
function MessageEdit({ m, api }: { m: MessageDTO; api: MessageApi }) {
  const [text, setText] = useState(m.displayBody ?? m.body);
  return (
    <div className="msg-edit">
      <textarea className="input" autoFocus rows={2} value={text} onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Escape') api.cancelEdit(); if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); api.saveEdit(m, text); } }} />
      <div className="row small"><span className="muted grow">{t('edit.hint')}</span><button className="btn ghost small" onClick={api.cancelEdit}>{t('common.cancel')}</button><button className="btn primary small" onClick={() => api.saveEdit(m, text)}>{t('edit.save')}</button></div>
    </div>
  );
}

/** Enviando: si sale rápido no se ve nada (aparece a los 0,7 s, chat.css). Si falla, se dice y se puede reintentar. */
function PendingState({ p }: { p: PendingMessage }) {
  if (p.status === 'failed') return (
    <div className="row small" style={{ marginTop: 4 }}>
      <span className="error">{t('chat.notSent')}{p.error ? ` · ${p.error}` : ''}</span>
      <button className="btn small" onClick={() => client.retry(p.clientMessageId)}>{t('chat.retry')}</button>
      <button className="btn ghost small" onClick={() => client.discard(p.clientMessageId)}>{t('chat.discard')}</button>
    </div>
  );
  return <div className={`msg-sending ${p.attempts > 0 ? 'is-late' : ''}`} role="status">{p.attempts > 0 ? t('chat.retrying') : t('chat.sending')}</div>;
}

/** Un mensaje por enviar, con la forma de uno enviado. El mismo objeto por cada `p`, para no repintar la fila. */
const asMessage = new WeakMap<PendingMessage, MessageDTO>();
export function pendingMessage(p: PendingMessage, meId: string): MessageDTO {
  let m = asMessage.get(p);
  if (!m) {
    m = {
      id: p.clientMessageId, clientMessageId: p.clientMessageId, conversationId: p.conversationId, seq: 0, authorId: meId, kind: 'text', body: p.body,
      replyTo: p.replyTo, forwarded: p.forwarded ?? null, mergedFrom: null, createdAt: p.createdAt, editedAt: null, deletedAt: null,
      attachments: p.attachments, mentions: p.mentions, topicId: p.topicId ?? null, viewOnce: p.viewOnce,
    } as unknown as MessageDTO;
    asMessage.set(p, m);
  }
  return m;
}

export interface MessageListProps {
  rows: Row[]; d: BootstrapDTO; setup: MessageSetup; api: MessageApi;
  selected: ReadonlySet<string>; highlight: number | null; pinned: ReadonlySet<string>; anchorId: string | null; editingId: string | null;
  byId: ReadonlyMap<string, MessageDTO>; bySeq: ReadonlyMap<number, MessageDTO>; topics: ReadonlyMap<string, TopicDTO>;
  issues: ReadonlyMap<string, IssueDTO>; kids: ReadonlyMap<string, Kids>;
  newLabel: string; liveFrom: number | null;
}

export const MessageList = memo(function MessageList({ rows, d, setup, api, selected, highlight, pinned, anchorId, editingId, byId, bySeq, topics, issues, kids, newLabel, liveFrom }: MessageListProps) {
  return <>{rows.map((r) => {
    if (r.kind === 'day') return <div key={r.key} className="day"><span>{r.label}</span></div>;
    if (r.kind === 'new') return <div key={r.key} id={`new-${setup.conversationId}`} className="new-line" role="separator">{newLabel}</div>;
    if (r.kind === 'links') return <LinkGroup key={r.key} d={d} msgs={r.msgs} role={setup.tags?.[r.msgs[0]!.authorId]} menuFor={api.menu} onExpand={() => api.expandLinks(r.key)} />;
    const m = r.m;
    const live = !!r.pending || (liveFrom != null && m.seq > liveFrom);
    if (m.kind === 'system') return <SystemRow key={r.key} m={m} api={api} canPost={setup.canPost} live={live} />;
    return <MessageRow key={r.key} d={d} setup={setup} api={api} m={m} cont={r.cont} pending={r.pending} live={live}
      selected={selected.has(m.id)} selecting={selected.size > 0} highlight={!r.pending && highlight === m.seq} pinned={pinned.has(m.id)} anchor={anchorId === m.id} editing={editingId === m.id}
      quoted={(m.replyTo && byId.get(m.replyTo)) || null} topic={m.topicId ? topics.get(m.topicId) : undefined}
      topicStart={!!m.topicId && !r.pending && bySeq.get(m.seq - 1)?.topicId !== m.topicId} issue={issues.get(m.id)} kids={kids.get(m.id) ?? NO_KIDS} />;
  })}</>;
});

function ForwardedTag({ d, m }: { d: BootstrapDTO; m: MessageDTO }) {
  const f = m.forwarded!;
  const from = f.fromConversationId ? d.conversations.find((c) => c.id === f.fromConversationId) : null;
  if (f.messageId) {
    // «Responder en privado»: cita del original, con enlace si quien lee puede abrir el origen.
    const mine = m.authorId === d.me.id;
    const text = mine ? t('preply.you', { excerpt: f.excerpt ?? '' }) : t('preply.other', { name: personById(d, m.authorId)?.name ?? '', excerpt: f.excerpt ?? '' });
    return (
      <div className="fwd-tag src-private">
        ✉ {text}
        {from && <> <span className="muted">{t('preply.in', { name: conversationTitle(d, from) })}</span> · <button className="link-btn" onClick={() => navigate(`/c/${from.id}${f.messageSeq ? `?m=${f.messageSeq}` : ''}`)}>{t('preply.open')}</button></>}
      </div>
    );
  }
  const label = from ? t('fwd.fromConv', { name: conversationTitle(d, from) })
    : f.author ? t('fwd.fromBy', { source: t(`src.${f.source}`), author: f.author }) : t('fwd.from', { source: t(`src.${f.source}`) });
  return <div className={`fwd-tag src-${f.source}`}>↪ {label}{f.sentAt ? <span className="muted"> · {f.sentAt.includes('T') ? new Date(f.sentAt).toLocaleString(locale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : f.sentAt}</span> : null}</div>;
}

/** Mensajes de sistema: algunos enlazan a un asunto, una reunión o la conversación derivada (si la puedes ver). */
const SystemRow = memo(function SystemRow({ m, api, canPost, live }: { m: MessageDTO; api: MessageApi; canPost: boolean; live: boolean }) {
  const onIssue = api.openIssue;
  // gg: lo que dejó listo (tarjetas para confirmar) y respuestas rápidas (docs/GG-CHAT.md).
  if (m.body.startsWith('{"k":"gg.actions"')) {
    try { const g = JSON.parse(m.body); return <GgActionsRow key={m.id} seq={m.seq} messageId={m.id} conversationId={m.conversationId} p={g} />; } catch { return null; }
  }
  // Correo y WhatsApp traídos al chat (docs/CORREO.md): mensaje de quien lo trajo + tarjeta.
  let px: any = null;
  try { px = m.body.startsWith('{"k":"mail.') || m.body.startsWith('{"k":"wa.') ? JSON.parse(m.body) : null; } catch {}
  if (px?.k === 'mail.shared' && px.emailId) return <MailSharedRow m={m} p={px} onIssue={onIssue} actions={api.cards(m, px.emailId)} />;
  if (px?.k === 'wa.shared' && px.text != null) return <WaSharedRow m={m} p={px as WaShared} onIssue={onIssue} actions={api.cards(m, px.emailId)} />;
  if (px?.k === 'mail.comments' && px.emailId) return (
    <div id={`msg-${m.conversationId}-${m.seq}`} className="msg-card-row">
      {/* Una línea, no otra tarjeta: la tarjeta original ya muestra los comentarios. */}
      <CommentsNoticeLine count={px.count} title={px.title} lastByName={px.lastByName} lastExcerpt={px.lastExcerpt}
        icon={px.provider === 'whatsapp' ? <WaIcon size={14} /> : <span aria-hidden>✉</span>} onOpen={() => openMailDrawer(px.emailId, 'comments')} />
    </div>
  );
  if ((px?.k === 'mail.replied' || px?.k === 'mail.reply_failed') && px.emailId) return (
    <div id={`msg-${m.conversationId}-${m.seq}`} className="msg-sys">{systemText(m.body)} · <button className="link-btn" onClick={() => openMailDrawer(px.emailId)}>{t('lin.open')}</button></div>
  );
  // Tanda 1.7: es hoy, tarea hecha, tarea vencida y comentarios agrupados, como tarjetas.
  const notice = parseNotice(m.body);
  if (notice) return <Notice17Row m={m} p={notice} canPost={canPost} live={live} onIssue={onIssue} />;
  let p: any = null;
  try { p = m.body.startsWith('{') ? JSON.parse(m.body) : null; } catch {}
  // Una tarea nueva se ve como tarjeta completa, con sus comentarios y para comentar ahí mismo.
  // Igual con un evento nuevo: tarjeta con fecha, enlace para unirse y respuesta ahí mismo.
  if (p?.k === 'event.created' && p.eventId) return (
    <div id={`msg-${m.conversationId}-${m.seq}`} className="msg-card-row"><EventChatCard eventId={p.eventId} creatorId={m.authorId} /></div>
  );
  if (p?.k === 'issue.created' && p.issueId && !p.parentIssueId) return (
    <div id={`msg-${m.conversationId}-${m.seq}`} className="msg-card-row"><IssueChatCard issueId={p.issueId} creatorId={m.authorId} canPost={canPost} onOpen={onIssue} /></div>
  );
  // CH102: bienvenida entre empresas (los clientes viejos ven la línea de siempre).
  if (p?.k === 'member.joined' && typeof p.company === 'string' && p.company) return <CompanyWelcomeCard m={m} p={p} canPost={canPost} />;
  if (p?.k === 'group.created' && typeof p.with === 'string' && p.with) return <GroupWelcomeCard m={m} p={p} />;
  // Los hilos no ensucian el chat: el aviso «se abrió un hilo» lo reemplaza el chip bajo su mensaje.
  if (p?.k === 'derived.from') return null;
  return (
    <div id={`msg-${m.conversationId}-${m.seq}`} className="msg-sys">
      {systemText(m.body)}
      {p?.issueId && <> · <button className="link-btn" onClick={() => onIssue(p.issueId)}>{t('lin.open')}</button></>}
      {p?.eventId && <> · <button className="link-btn" onClick={() => openEvent(p.eventId)}>{t('lin.open')}</button></>}
      {p?.k === 'call.transcript' && p.callId && <> · <button className="link-btn" onClick={() => openTranscript(p.callId)}>{t('call.transcriptOpen')}</button></>}
    </div>
  );
});

/**
 * Tres o más mensajes seguidos de la misma persona (en 10 minutos) que son solo enlaces se muestran como un
 * grupo compacto. No se agrupan los que tienen reacciones o el mensaje al que se está saltando.
 */
export function groupLinkRuns(rows: Row[], expanded: ReadonlySet<string>, highlight: number | null, readFrom: number): Row[] {
  const out: Row[] = [];
  let run: Extract<Row, { kind: 'msg' }>[] = [];
  const flush = () => {
    const key = run.length ? `lg${run[0]!.m.id}` : '';
    if (run.length >= 3 && !expanded.has(key) && !run.some((r) => r.m.seq === highlight || r.m.seq > readFrom)) out.push({ kind: 'links', key, msgs: run.map((r) => r.m) });
    else out.push(...run);
    run = [];
  };
  for (const r of rows) {
    const ok = r.kind === 'msg' && !r.pending && isLinkOnly(r.m) && !r.m.reactions?.length;
    const prev = run[run.length - 1];
    if (ok && prev && (prev.m.authorId !== r.m.authorId || Date.parse(r.m.createdAt) - Date.parse(prev.m.createdAt) > 10 * 60_000)) flush();
    if (ok) { run.push(r); continue; }
    flush();
    out.push(r);
  }
  flush();
  return out;
}
