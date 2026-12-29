import './TopicActive.css';
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { TOPIC_COLORS, TOPIC_LIMIT, type ConversationDTO, type MessageDTO, type TopicColor, type TopicDTO } from '@tiecoms/contracts';
import { client, useClient } from '../app-client.ts';
import { askYes } from '../asking.tsx';
import { openDialog } from '../actions.tsx';
import { errorText, t } from '../i18n.ts';
import { menuProps, openMenuAt, toast, type MenuItem } from '../menu.tsx';
import { Modal, personById } from '../ui.tsx';
import { NamedHere } from './AnonMode.tsx';
import { TOPIC_ALL, orderTopicsForDock } from '../topic-order.ts';
import { Icon } from '../icons.tsx';

/**
 * Temas del chat (docs/TEMAS.md): banderitas arriba del chat, con scroll horizontal.
 * Tocar una filtra el chat y lo que escribas sale con ese tema. «Todo» es el chat entero, y «General» es el tema de lo que no se
 * puso en ninguno: los dos van siempre con su nombre. El número de cada banderita es lo que tiene sin leer.
 * Mantener presionada (o clic derecho) abre renombrar, color, archivar y quitar. Sin límite práctico (TOPIC_LIMIT es un tope técnico).
 */
const ICONS = ['🌐', '🌱', '💰', '📣', '📈', '🤝', '🎯', '🧾', '⚙️', '📦', '🎓', '⚖️'];
const EMPTY: TopicDTO[] = [];

export function useTopics(conversationId: string) {
  const list = useClient((s) => s.topics[conversationId]) ?? EMPTY;
  const known = useClient((s) => !!s.topics[conversationId]);
  // `ready`: ya se sabe qué temas tiene el chat (o no se pudieron pedir). Hasta entonces no se decide en qué tema abrir.
  const [failed, setFailed] = useState(false);
  useEffect(() => { setFailed(false); client.loadTopics(conversationId).catch(() => setFailed(true)); }, [conversationId]);
  return { list, ready: known || failed };
}
/** Temas activos del chat ya cargados (los pide si aún no están); vacío si no se pudieron pedir. */
export async function activeTopicIdsNow(conversationId: string, targetId?: string | null): Promise<Set<string>> {
  const cached = client.getState().topics[conversationId];
  // Un mensaje de otra página puede pertenecer a un tema recién creado que aún falta en caché.
  const list = cached && (!targetId || cached.some((t) => t.id === targetId))
    ? cached : await client.loadTopics(conversationId).catch(() => cached ?? EMPTY);
  return new Set(activeTopics(list).map((x) => x.id));
}
export const activeTopics = (list: TopicDTO[]) => list.filter((x) => !x.archivedAt);

/** Temas de un chat que no está abierto (p. ej. tareas en /asuntos): se piden una vez por chat. */
const asked = new Set<string>();
export function useTopicsOf(conversationId: string | null) {
  const list = useClient((s) => (conversationId ? s.topics[conversationId] : undefined));
  useEffect(() => {
    if (!conversationId || list || asked.has(conversationId)) return;
    asked.add(conversationId);
    client.loadTopics(conversationId).catch(() => asked.delete(conversationId));
  }, [conversationId, list]);
  return list ?? EMPTY;
}

/** Etiqueta de tema de una tarea: la ✕ la deja sin tema (con Deshacer). */
export function IssueTopicTag({ issueId, conversationId, topicId, canEdit }: { issueId: string; conversationId: string | null; topicId?: string | null; canEdit: boolean }) {
  const list = useTopicsOf(topicId ? conversationId : null);
  const topic = topicId ? list.find((x) => x.id === topicId) : undefined;
  if (!topic) return null;
  return (
    <span className={`topic-tag c-${topic.archivedAt ? 'gray' : topic.color} issue-topic`}>
      {topic.archivedAt ? '🗄' : topic.icon} {topic.name}
      {canEdit && <button className="topic-x" aria-label={t('topic.none')} title={t('topic.none')} onClick={(e) => {
        e.stopPropagation();
        void client.updateIssue(issueId, { topicId: null })
          .then(() => toast(t('topic.untaggedTask'), { label: t('issue.undo'), run: () => void client.updateIssue(issueId, { topicId: topic.id }).catch((er) => toast(errorText(er))) }, 4500))
          .catch((er) => toast(errorText(er)));
      }}>×</button>}
    </span>
  );
}

/** Submenú «Tema» de una tarea. */
export function issueTopicMenu(issueId: string, current: string | null | undefined, list: TopicDTO[]): MenuItem | null {
  const act = activeTopics(list);
  if (!act.length) return null;
  const set = (topicId: string | null) => void client.updateIssue(issueId, { topicId }).catch((e) => toast(errorText(e)));
  return {
    label: t('topic.set'), icon: '🏷',
    items: [
      ...act.map((x) => ({ label: `${x.icon} ${x.name}${current === x.id ? '  ✓' : ''}`, onSelect: () => set(x.id) })),
      ...(current ? [{ divider: true }, { label: t('topic.none'), icon: '⌫', onSelect: () => set(null) }] : []),
    ],
  };
}

export function TopicTag({ topic, onClick, by }: { topic: TopicDTO | undefined; onClick?: (e: React.MouseEvent<HTMLButtonElement>) => void; by?: string | null }) {
  if (!topic) return null;
  const cls = `topic-tag c-${topic.archivedAt ? 'gray' : topic.color}`;
  const body = <>{topic.archivedAt ? '🗄' : topic.icon} {topic.name}</>;
  return (
    <>
      {onClick ? <button className={cls} onClick={onClick} title={t('topic.set')}>{body}</button> : <span className={cls}>{body}</span>}
      {by && <span className="topic-by">· {by}</span>}
    </>
  );
}

/** Submenú «Tema» de un mensaje: cualquiera del chat lo etiqueta con un tema activo o lo deja sin tema. */
export function topicMenu(m: MessageDTO, list: TopicDTO[]): MenuItem | null {
  const act = activeTopics(list);
  if (!act.length) return null;
  const set = (topicId: string | null) => {
    const prev = m.topicId ?? null;
    void client.setMessageTopic(m, topicId).then(() => {
      const name = list.find((x) => x.id === topicId)?.name;
      toast(t('topic.tagged', { name: name ?? t('topic.general') }), { label: t('issue.undo'), run: () => void client.setMessageTopic(m, prev).catch(() => {}) }, 4500);
    }).catch((e) => toast(errorText(e)));
  };
  return {
    label: t('topic.set'), icon: '🏷',
    items: [
      { label: `💬 ${t('topic.general')}${act.some((x) => x.id === m.topicId) ? '' : '  ✓'}`, onSelect: () => set(null) },
      ...act.map((x) => ({ label: `${x.icon} ${x.name}${m.topicId === x.id ? '  ✓' : ''}`, onSelect: () => set(x.id) })),
    ],
  };
}
export function openTopicMenu(el: HTMLElement, m: MessageDTO, list: TopicDTO[]) {
  const item = topicMenu(m, list);
  if (!item?.items) { newTopicDialog(m.conversationId, list, (tp) => void client.setMessageTopic(m, tp.id).catch((e) => toast(errorText(e)))); return; }
  const r = el.getBoundingClientRect();
  openMenuAt(r.left, r.bottom + 4, [...item.items, { divider: true }, { label: t('topic.newTitle'), icon: '＋', onSelect: () => newTopicDialog(m.conversationId, list, (tp) => void client.setMessageTopic(m, tp.id).catch((e) => toast(errorText(e)))) }]);
}

export function newTopicDialog(conversationId: string, list: TopicDTO[], onCreated?: (tp: TopicDTO) => void) {
  openDialog((close) => <NewTopicDialog conversationId={conversationId} list={list} onClose={close} onCreated={onCreated} />);
}

function NewTopicDialog({ conversationId, list, onClose, onCreated, edit }: { conversationId: string; list: TopicDTO[]; onClose: () => void; onCreated?: (tp: TopicDTO) => void; edit?: TopicDTO }) {
  const act = activeTopics(list);
  const used = new Set(list.map((x) => x.icon));
  const [name, setName] = useState(edit?.name ?? '');
  const [icon, setIcon] = useState(edit?.icon ?? ICONS.find((i) => !used.has(i)) ?? ICONS[0]!);
  const [color, setColor] = useState<TopicColor>(edit?.color ?? TOPIC_COLORS.find((c) => !list.some((x) => x.color === c)) ?? 'blue');
  const [busy, setBusy] = useState(false);
  const full = !edit && act.length >= TOPIC_LIMIT;
  const save = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    try {
      if (edit) await client.updateTopic(edit, { name: name.trim(), icon, color });
      else { const tp = await client.createTopic(conversationId, { name: name.trim(), icon, color }); onCreated?.(tp); }
      onClose();
    } catch (e) { toast(errorText(e)); setBusy(false); }
  };
  if (full) return (
    <Modal title={t('topic.full', { max: TOPIC_LIMIT })} onClose={onClose}>
      <div className="hint">{t('topic.fullHint')}</div>
      <div className="modal-actions"><button className="btn primary" onClick={onClose}>{t('common.done')}</button></div>
    </Modal>
  );
  return (
    <Modal title={edit ? t('topic.renameTitle') : t('topic.newTitle')} onClose={onClose}>
      <NamedHere id={conversationId} />
      <input className="input" autoFocus value={name} maxLength={40} placeholder={t('topic.namePh')} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void save(); }} />
      <div className="topic-pick">{ICONS.map((i) => <button key={i} className={`topic-pick-icon ${i === icon ? 'is-on' : ''}`} onClick={() => setIcon(i)} aria-label={i}>{i}</button>)}</div>
      <div className="topic-pick">{TOPIC_COLORS.map((c) => <button key={c} className={`topic-swatch c-${c} ${c === color ? 'is-on' : ''}`} onClick={() => setColor(c)} aria-label={t(`topic.colors.${c}` as any)} title={t(`topic.colors.${c}` as any)} />)}</div>
      <div className="topic-preview"><span className={`topic-flag c-${color} is-on`}>{icon} {name.trim() || t('topic.namePh')}</span></div>
      <div className="modal-actions">
        <button className="btn ghost" onClick={onClose}>{t('common.cancel')}</button>
        <button className="btn primary" disabled={!name.trim() || busy} onClick={() => void save()}>{edit ? t('common.save') : t('topic.create')}</button>
      </div>
    </Modal>
  );
}

function ArchivedDialog({ list, onClose }: { list: TopicDTO[]; onClose: () => void }) {
  const live = useClient((s) => s.topics[list[0]?.conversationId ?? '']) ?? list;
  const archived = live.filter((x) => x.archivedAt);
  const full = activeTopics(live).length >= TOPIC_LIMIT;
  return (
    <Modal title={t('topic.archivedTitle')} onClose={onClose}>
      <div className="small muted">{t('topic.archiveHint')}</div>
      <div className="list" style={{ gap: 6 }}>
        {archived.map((x) => (
          <div key={x.id} className="card conv-card">
            <span aria-hidden>{x.icon}</span><b className="grow">{x.name}</b>
            <button className="btn small" disabled={full} title={full ? t('topic.fullHint') : undefined}
              onClick={() => void client.updateTopic(x, { archived: false }).then(() => toast(t('topic.restored', { name: x.name }))).catch((e) => toast(errorText(e)))}>{t('topic.restore')}</button>
          </div>
        ))}
      </div>
      {full && <div className="hint">{t('topic.fullHint')}</div>}
    </Modal>
  );
}

export { TOPIC_ALL };

/**
 * «＋ Tema»: siempre al final de la fila y a la vista, como la pestaña nueva de un navegador. También en un chat con otros canales que
 * todavía no tiene temas: ahí solo estaba dentro de ⋯ y no se encontraba (28-dic-2026).
 */
export const AddTopic = ({ conv, list, onAdd }: { conv: ConversationDTO; list: TopicDTO[]; onAdd: (id: string) => void }) => (
  <button type="button" className="topic-add" title={t('topic.newTitle')} aria-label={t('topic.newTitle')} onClick={() => newTopicDialog(conv.id, list, (tp) => onAdd(tp.id))}><Icon name="plus" size={14} /><span>{t('topic.add')}</span></button>
);
/** «Archivados» va después de los temas y se mide igual que ellos. */
const OLD = 'old';
export function TopicDock({ conv, list, filter, onFilter, counts, unread = {} }: {
  conv: ConversationDTO; list: TopicDTO[]; filter: string | null; onFilter: (id: string | null) => void; counts: Record<string, number>;
  /** Sin leer por tema; '' = sin tema (va en «General»). */
  unread?: Record<string, number>;
}) {
  const d = useClient((s) => s.data)!;
  // Orden guardado: de llegada por defecto; quien puede escribir lo cambia arrastrando las banderitas (Danny, 30-sep-2026).
  // En la fila van primero los que tienen algo sin leer para mí (en ese mismo orden) y luego el resto (topic-order.ts).
  const act = activeTopics(list);
  const saved = orderTopicsForDock(act, {});
  // El tema en el que estás siempre se ve. Si se abrió por tener algo sin leer, no se va de su puesto al leerlo; y si no cabe en la fila
  // (angosta, o escogido en «+N»), pasa de primero mientras sigas en él.
  const at = useRef({ filter, hot: false, first: false });
  if (at.current.filter !== filter) at.current = { filter, hot: false, first: false };
  if (filter && unread[filter]) at.current.hot = true;
  const byPlace = orderTopicsForDock(act, unread, at.current.hot ? filter : null), here = at.current.first ? byPlace.find((x) => x.id === filter) : undefined;
  const shown = here ? [here, ...byPlace.filter((x) => x !== here)] : byPlace;
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const dropOn = (targetId: string) => {
    const from = dragging;
    setDragging(null); setOver(null);
    if (!from || from === targetId) return;
    // Se mueve dentro del orden guardado (el bloque de no leídos es solo presentación).
    const ids = saved.map((x) => x.id).filter((id) => id !== from);
    ids.splice(ids.indexOf(targetId) + (saved.findIndex((x) => x.id === from) < saved.findIndex((x) => x.id === targetId) ? 1 : 0), 0, from);
    void client.reorderTopics(conv.id, list, ids).catch((e) => toast(errorText(e)));
  };
  const archived = list.filter((x) => x.archivedAt);
  const canEdit = conv.canPost;
  const flagMenu = (x: TopicDTO): MenuItem[] => [
    { label: t('topic.rename'), icon: '✎', onSelect: () => openDialog((close) => <NewTopicDialog conversationId={conv.id} list={list} edit={x} onClose={close} />) },
    { label: t('topic.color'), icon: '🎨', items: TOPIC_COLORS.map((c) => ({ label: `${c === x.color ? '● ' : ''}${t(`topic.colors.${c}` as any)}`, onSelect: () => void client.updateTopic(x, { color: c }).catch((e) => toast(errorText(e))) })) },
    { divider: true },
    { label: t('topic.archive'), icon: '🗄', onSelect: () => {
      if (filter === x.id) onFilter(null);
      void client.updateTopic(x, { archived: true })
        .then(() => toast(t('topic.archived', { name: x.name }), { label: t('issue.undo'), run: () => void client.updateTopic(x, { archived: false }).catch((e) => toast(errorText(e))) }, 5000))
        .catch((e) => toast(errorText(e)));
    } },
    { label: t('topic.remove'), icon: '⌫', danger: true, onSelect: async () => {
      if (!(await askYes(t('topic.removeConfirm', { name: x.name, n: counts[x.id] ?? 0 }), t('topic.remove')))) return;
      if (filter === x.id) onFilter(null);
      void client.deleteTopic(x).then(() => toast(t('topic.removed', { name: x.name }))).catch((e) => toast(errorText(e)));
    } },
  ];
  const dock = useRef<HTMLDivElement>(null);
  const unseen = useUnseen(dock, [...shown.map((x) => `${x.name}${unread[x.id] ? 1 : ''}`), archived.length].join('|')), more = unseen.filter((id) => id !== OLD);
  const cut = (id: string) => (!dragging && unseen.includes(id) ? 'is-cut' : '');
  const [, moved] = useState(0), hides = !!filter && unseen.includes(filter);
  useLayoutEffect(() => { if (hides && !at.current.first) { at.current.first = true; dock.current?.scrollTo({ left: 0 }); moved((n) => n + 1); } }, [hides]);
  if (!act.length && !archived.length && !canEdit) return null;
  const add = () => newTopicDialog(conv.id, list, (tp) => onFilter(tp.id)), seeOld = () => openDialog((close) => <ArchivedDialog list={list} onClose={close} />);
  // Los que no caben en la fila no quedan escondidos: están todos, con lo que falta por leer, a un toque.
  const seeAll = (el: HTMLElement) => { const r = el.getBoundingClientRect(), hint = (id: string | null, key: string, what?: string) => (filter === id ? '✓' : unread[key] ? t('topic.unreadN', { n: unread[key]! }) : what); openMenuAt(r.right - 230, r.bottom + 6, [
    { label: t('topic.all'), face: <Icon name="layers" size={16} />, hint: hint(TOPIC_ALL, TOPIC_ALL, t('topic.allShort')), onSelect: () => onFilter(TOPIC_ALL) }, { label: t('topic.general'), face: '💬', hint: hint(null, '', t('topic.generalShort')), onSelect: () => onFilter(null) },
    ...shown.map((x) => ({ label: x.name, face: x.icon, hint: hint(x.id, x.id), onSelect: () => onFilter(x.id) })), { divider: true },
    ...(canEdit ? [{ label: t('topic.newTitle'), icon: '＋', onSelect: add }] : []), ...(archived.length ? [{ label: t('topic.archivedN', { n: archived.length }), icon: '🗄', onSelect: seeOld }] : [])]); };
  return (
    <div className="topic-tabs" role="tablist" aria-label={t('topic.bar')}>
        {/* «Todo» no es un tema sino el chat entero: va primero y con otra forma. «General» es un tema más, el de lo que no se puso en
            otro. Con solo el ícono no se sabía qué eran: siempre llevan su nombre, y no se corren con los demás. Sin temas activos son lo
            mismo, y queda uno. */}
        {act.length > 0 && <button role="tab" aria-selected={filter === TOPIC_ALL} className={`topic-view ${filter === TOPIC_ALL ? 'is-on' : ''}`} title={t('topic.allHint')} onClick={() => onFilter(TOPIC_ALL)}>{t('topic.all')}</button>}
        <button role="tab" aria-selected={!filter} className={`topic-flag c-plain ${!filter ? 'is-on' : ''} ${act.length > 0 && unread[''] ? 'has-new' : ''}`} title={act.length ? t('topic.generalHint') : undefined} onClick={() => onFilter(null)}>
          <span className="topic-face">💬</span>{t(act.length ? 'topic.general' : 'topic.all')}{act.length > 0 && unread[''] ? <span className="topic-unread" aria-label={t('topic.unreadN', { n: unread['']! })}>{unread['']}</span> : null}
        </button>
      <div ref={dock} className="topic-dock" role="presentation">
        {shown.map((x) => (
          <button key={x.id} data-topic={x.id} role="tab" aria-selected={filter === x.id} className={`topic-flag c-${x.color} ${filter === x.id ? 'is-on' : ''} ${unread[x.id] ? 'has-new' : ''} ${dragging === x.id ? 'is-dragging' : ''} ${over === x.id && dragging !== x.id ? 'is-drop' : ''} ${cut(x.id)}`}
            draggable={canEdit} onDragStart={(e) => { setDragging(x.id); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', x.name); }}
            onDragOver={(e) => { if (!dragging) return; e.preventDefault(); if (over !== x.id) setOver(x.id); }} onDragLeave={() => setOver((o) => (o === x.id ? null : o))}
            onDrop={(e) => { e.preventDefault(); dropOn(x.id); }} onDragEnd={() => { setDragging(null); setOver(null); }}
            title={[personById(d, x.createdBy)?.name, canEdit ? t('topic.dragHint') : null].filter(Boolean).join(' · ')}
            // Tocarla otra vez vuelve a «General»; el segundo toque de un doble clic no cuenta: parecía que no pasaba nada.
            onClick={(e) => { if (e.detail < 2) onFilter(filter === x.id ? null : x.id); }} {...(canEdit ? menuProps(() => flagMenu(x)) : {})}>
            <span className="topic-face">{x.icon}</span><span className="topic-name">{x.name}</span>{unread[x.id] ? <span className="topic-unread" aria-label={t('topic.unreadN', { n: unread[x.id]! })}>{unread[x.id]}</span> : null}
          </button>
        ))}
        {archived.length > 0 && <button data-topic={OLD} className={`topic-flag c-gray ${cut(OLD)}`} onClick={seeOld}>🗄 {t('topic.archivedN', { n: archived.length })}</button>}
      </div>
      {unseen.length > 0 && <button type="button" className="topic-more" aria-haspopup="menu" aria-label={t('topic.seeAll')} title={t('topic.seeAll')} onClick={(e) => seeAll(e.currentTarget)}>{more.length ? <><span className="is-long">{t('topic.moreN', { n: more.length })}<Icon name="down" size={13} /></span><span className="is-short">+{more.length}</span></> : <Icon name="more" size={16} />}{more.some((id) => unread[id]) && <i className="topic-more-dot" />}</button>}
      {canEdit && <AddTopic conv={conv} list={list} onAdd={onFilter} />}
    </div>
  );
}

/** Un tema sin nada que mostrar: si es que todavía no se ha buscado bien, lo dice, y en «General» explica qué queda ahí. */
export function TopicEmpty({ name, general, looking, onLookBack, onSeeAll }: { name: string; general: boolean; looking: boolean; onLookBack?: () => void; onSeeAll: () => void }) {
  if (looking) return <div className="topic-empty" role="status">{t('topic.looking')}</div>;
  return (
    <div className="topic-empty">
      {onLookBack ? t('topic.noneLately', { name }) : general ? t('topic.generalEmpty') : t('topic.empty', { name })}
      {(onLookBack || general) && <div className="row topic-empty-do">
        {onLookBack && <button type="button" className="btn small" onClick={onLookBack}>{t('topic.lookBack')}</button>}
        <button type="button" className="btn small ghost" onClick={onSeeAll}>{t('topic.seeWhole')}</button>
      </div>}
    </div>
  );
}
/** Lo que no se alcanza a ver completo en la fila, tema o botón: cambia con el ancho, con los temas y al correrla. */
function useUnseen(box: RefObject<HTMLDivElement | null>, key: string): readonly string[] {
  const [ids, setIds] = useState<readonly string[]>([]);
  useLayoutEffect(() => {
    const el = box.current; if (!el) return;
    const look = () => { const r = el.getBoundingClientRect(), out = ([...el.children] as HTMLElement[]).filter((x) => { const b = x.getBoundingClientRect(); return b.right > r.right + 1 || b.left < r.left - 1; }).map((x) => x.dataset.topic!); setIds((had) => (had.join() === out.join() ? had : out)); };
    look(); el.addEventListener('scroll', look, { passive: true });
    // También cada tema: su ancho cambia cuando carga la letra o sube su número.
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(look); ro?.observe(el); for (const x of el.children) ro?.observe(x);
    return () => { el.removeEventListener('scroll', look); ro?.disconnect(); };
  }, [key]);
  return ids;
}
