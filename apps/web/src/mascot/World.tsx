/**
 * CH097 · D · Mundo (prototipo): el chat como un lugar. Cada tema es una isla, cada persona es su personaje y
 * está parada en el tema del que habló por última vez. Lo nuevo no se lee: se ve. Los personajes hablan por
 * turnos con su globo, caminan al tema donde escriben y los demás voltean a mirar a quien habla.
 * Es otra forma de ver los mismos mensajes: no guarda nada ni llama al servidor.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { MessageDTO, TopicDTO } from '@tiecoms/contracts';
import { locale } from '../i18n.ts';
import { GG_ID, personById, personColor } from '../ui.tsx';
import { Buddy } from './Buddy.tsx';
import { L, clip, first, isText, nameOf, pendingMention, rich, textOf, useTimers, type ChatProps } from './helpers.tsx';
import { Mascot } from './Mascot.tsx';
import { useMascotConcept, useMascotRun } from './proto.ts';

type WorldProps = ChatProps & { topics: TopicDTO[]; topicsReady: boolean; onReply: (m: MessageDTO) => void };
type Isle = { key: string; name: string; icon: string; color: string; x: number; y: number };

const GENERAL = '';
const MAX_TOPICS = 5;
const MAX_PEOPLE = 12;
/** Dónde va cada isla según cuántas hay (fracciones del área libre; la primera es «General»). */
const SLOTS: Record<number, [number, number][]> = {
  1: [[0.5, 0.5]],
  2: [[0.28, 0.45], [0.72, 0.45]],
  3: [[0.5, 0.12], [0.27, 0.76], [0.73, 0.76]],
  4: [[0.27, 0.14], [0.73, 0.14], [0.3, 0.76], [0.73, 0.76]],
  5: [[0.5, 0.08], [0.2, 0.42], [0.8, 0.42], [0.34, 0.8], [0.72, 0.8]],
  6: [[0.2, 0.12], [0.5, 0.06], [0.8, 0.12], [0.24, 0.76], [0.52, 0.82], [0.8, 0.76]],
};
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function MascotWorld(p: WorldProps) {
  const concept = useMascotConcept();
  const run = useMascotRun();
  const [chat, setChat] = useState(false);
  // Lo nuevo al entrar: foto del primer momento (abrir el chat lo marca leído enseguida, y los temas llegan después).
  const [readUpTo] = useState(() => (p.conv.unread > 0 ? p.conv.lastReadSeq : Number.MAX_SAFE_INTEGER));
  // Sin los temas no se sabe dónde va cada quien: el mundo espera a que lleguen (un momento, no para siempre).
  const [waited, setWaited] = useState(false);
  useEffect(() => { const t = setTimeout(() => setWaited(true), 1500); return () => clearTimeout(t); }, []);
  if (concept !== 'd') return null;
  if (chat) return <button type="button" className="mascot-pill mw-back" onClick={() => setChat(false)}>🌍 {L('Ver como mundo', 'World view')}</button>;
  if (!p.topicsReady && !waited) return <div className="mw" aria-busy="true" />;
  return <World key={`${p.conv.id}:${run}`} {...p} readUpTo={readUpTo} onChat={() => setChat(true)} />;
}

function World(p: WorldProps & { readUpTo: number; onChat: () => void }) {
  const { d, conv, messages, topics, readUpTo } = p;
  const me = d.me.id;
  const timers = useTimers();
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const texts = useMemo(() => messages.filter((m) => isText(m) && m.authorId !== GG_ID && textOf(m).trim()), [messages]);
  // Islas: «General» y los temas activos (si hay muchos, los de actividad más reciente).
  const shown = useMemo(() => {
    const active = topics.filter((x) => !x.archivedAt);
    if (active.length <= MAX_TOPICS) return active;
    const lastSeq = new Map<string, number>();
    for (const m of texts) if (m.topicId) lastSeq.set(m.topicId, m.seq);
    const keep = new Set([...active].sort((a, b) => (lastSeq.get(b.id) ?? 0) - (lastSeq.get(a.id) ?? 0)).slice(0, MAX_TOPICS).map((x) => x.id));
    return active.filter((x) => keep.has(x.id));
  }, [topics, texts]);
  const keys = useMemo(() => new Set(shown.map((x) => x.id)), [shown]);
  const keyOf = (m: MessageDTO) => (m.topicId && keys.has(m.topicId) ? m.topicId : GENERAL);

  const [queue, setQueue] = useState<MessageDTO[]>(() => texts.filter((m) => m.seq > readUpTo && m.authorId !== me));
  const [fresh] = useState(() => queue.length);
  const [cur, setCur] = useState(-1);
  const [playing, setPlaying] = useState(true);
  const [ended, setEnded] = useState(false);
  const [ready, setReady] = useState(true);
  const [peek, setPeek] = useState<MessageDTO | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [walking, setWalking] = useState<Record<string, boolean>>({});
  /** La cola sigue siendo «lo nuevo» (y no el repaso de un tema): las islas muestran cuánto falta por oír. */
  const [isNew, setIsNew] = useState(true);

  const people = useMemo(() => {
    const ids = [...new Set([me, ...conv.memberIds, ...[...texts].reverse().map((m) => m.authorId)])];
    return ids.filter((id) => id !== GG_ID && personById(d, id)).slice(0, MAX_PEOPLE);
  }, [d, conv.memberIds, texts, me]);
  // Cada quien empieza en el tema del que habló por última vez antes de lo nuevo.
  const [place, setPlace] = useState<Record<string, string>>(() => {
    const at: Record<string, string> = {};
    for (const m of texts) if (m.seq <= readUpTo || !fresh) at[m.authorId] = keyOf(m);
    return at;
  });

  const goTo = (q: MessageDTO[], i: number) => {
    const m = q[i];
    if (!m) return;
    const key = keyOf(m), moved = (place[m.authorId] ?? GENERAL) !== key;
    timers.clear();
    setPeek(null); setNote(null); setEnded(false); setCur(i); setReady(!moved);
    if (moved) {
      setPlace((x) => ({ ...x, [m.authorId]: key }));
      setWalking((x) => ({ ...x, [m.authorId]: true }));
      timers.after(720, () => { setWalking((x) => ({ ...x, [m.authorId]: false })); setReady(true); });
    }
  };
  const next = () => { if (cur + 1 < queue.length) goTo(queue, cur + 1); else { setEnded(true); setPlaying(false); } };
  const prev = () => goTo(queue, Math.max(0, cur - 1));
  const replay = () => { if (queue.length) { setPlaying(true); goTo(queue, 0); } };

  // Reproducción: cada globo dura lo que toma leerlo.
  const current = !ended && cur >= 0 ? queue[cur] ?? null : null;
  useEffect(() => {
    if (!playing || ended || peek) return;
    if (cur < 0) { if (!queue.length) return; const t = setTimeout(() => goTo(queue, 0), 1700); return () => clearTimeout(t); }
    if (!ready) return;
    const t = setTimeout(next, clamp(1900 + textOf(queue[cur]!).length * 44, 2400, 7500));
    return () => clearTimeout(t);
  }, [playing, ended, peek, cur, ready, queue]); // eslint-disable-line react-hooks/exhaustive-deps

  // Lo que llega (o lo que envío) mientras miro: ese personaje habla enseguida.
  const last = texts[texts.length - 1];
  const seen = useRef(last?.id);
  useEffect(() => {
    if (!last || last.id === seen.current) return;
    seen.current = last.id;
    const q = [...queue, last];
    setQueue(q); setPlaying(true); goTo(q, q.length - 1);
  }, [last?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Tocar una isla: repasar lo último que se dijo en ese tema. */
  const visit = (isle: Isle) => {
    const q = texts.filter((m) => keyOf(m) === isle.key).slice(-5);
    if (!q.length) { timers.clear(); setPeek(null); setEnded(false); setCur(-1); setPlaying(false); setNote(L(`En **${isle.name}** todavía no han escrito nada.`, `Nothing has been written in **${isle.name}** yet.`)); return; }
    setIsNew(false); setQueue(q); setPlaying(true); goTo(q, 0);
  };
  /** Tocar a alguien: lo último que dijo. */
  const ask = (id: string) => {
    const m = [...texts].reverse().find((x) => x.authorId === id);
    timers.clear(); setPlaying(false); setNote(null);
    if (m) setPeek(m); else { setPeek(null); setNote(L(`**${nameOf(d, id)}** todavía no ha escrito aquí.`, `**${nameOf(d, id)}** hasn't written here yet.`)); }
  };

  // ---- Geometría ----
  const { w, h } = size;
  const s = clamp(w / 10, 46, 66);
  const rx = clamp(w * 0.18, 62, 124), ry = rx * 0.34;
  // Arriba queda sitio para el globo de quien habla en la primera fila; abajo, para gg.
  const top = 108 + s * 1.16, bottom = 62;
  const isles: Isle[] = useMemo(() => {
    const defs = [{ key: GENERAL, name: L('General', 'General'), icon: '💬', color: 'paper' }, ...shown.map((x) => ({ key: x.id, name: x.name, icon: x.icon, color: x.color as string }))];
    const slots = SLOTS[Math.min(defs.length, 6)]!;
    return defs.slice(0, 6).map((x, i) => ({ ...x, x: clamp(slots[i]![0] * w, rx + 10, Math.max(rx + 10, w - rx - 10)), y: top + slots[i]![1] * Math.max(0, h - top - bottom) }));
  }, [shown, w, h, rx, top]);
  const isleOf = (key: string) => isles.find((x) => x.key === key) ?? isles[0]!;
  const spots = useMemo(() => {
    const at: Record<string, { x: number; y: number }> = {};
    for (const isle of isles) {
      const here = people.filter((id) => (place[id] ?? GENERAL) === isle.key || (!isles.some((x) => x.key === (place[id] ?? GENERAL)) && isle.key === GENERAL));
      const step = Math.min(s * 0.82, (rx * 1.75) / Math.max(1, here.length));
      here.forEach((id, i) => { at[id] = { x: isle.x + (i - (here.length - 1) / 2) * step, y: isle.y + ry * 0.05 + (i % 2 ? 5 : 0) }; });
    }
    return at;
  }, [isles, people, place, s, rx, ry]);

  const said = peek ?? (ready ? current : null);
  const speaker = said?.authorId ?? (current && !ready ? current.authorId : null);
  const focus = said ?? current;
  const activeKey = focus ? keyOf(focus) : null;
  const reacts = new Map<string, string>();
  for (const r of said?.reactions ?? []) for (const id of r.userIds) reacts.set(id, r.emoji);
  const pendingBy = (key: string) => (fresh && isNew && !ended ? queue.slice(Math.max(0, cur + (ready ? 1 : 0)), fresh).filter((m) => keyOf(m) === key).length : 0);

  // Globo: encima de quien habla; si no cabe arriba, debajo.
  const sp = speaker ? spots[speaker] : null;
  const body = said ? clip(textOf(said), 240) : '';
  const bw = Math.min(280, w - 24);
  const bl = sp ? clamp(sp.x - bw * 0.36, 12, Math.max(12, w - bw - 12)) : 0;
  const lines = Math.ceil(body.length / Math.max(18, bw / 7.6)) + (said?.attachments?.length ? 1 : 0);
  const below = !!sp && sp.y - s * 1.16 - 12 - (48 + lines * 20) < 6;
  const saidTopic = said ? isleOf(keyOf(said)) : null;

  // gg narra: al llegar, al terminar y cuando no hay nada que contar.
  const pend = ended ? pendingMention(d, messages) : null;
  const freshTopics = new Set(queue.slice(0, fresh).map(keyOf));
  const narration = note
    ?? (ended ? (pend
        ? L(`Eso fue todo. Te falta responderle a **${nameOf(d, pend.authorId)}** en **${isleOf(keyOf(pend)).name}**.`, `That's all. You still owe **${nameOf(d, pend.authorId)}** a reply in **${isleOf(keyOf(pend)).name}**.`)
        : L('Eso fue todo. Toca un tema o a alguien para repasar lo que dijo. 🙌', "That's all. Tap a topic or a person to replay what they said. 🙌"))
      : cur < 0 && !peek ? (fresh
        ? L(`**${fresh} ${fresh === 1 ? 'mensaje nuevo' : 'mensajes nuevos'}** en **${freshTopics.size === 1 ? isleOf([...freshTopics][0]!).name : `${freshTopics.size} temas`}**. Mira quién habla. 👀`, `**${fresh} new ${fresh === 1 ? 'message' : 'messages'}** in **${freshTopics.size === 1 ? isleOf([...freshTopics][0]!).name : `${freshTopics.size} topics`}**. Watch who's talking. 👀`)
        : L('Todo leído por aquí. Toca un tema o a alguien para repasar lo que dijo.', 'All read here. Tap a topic or a person to replay what they said.'))
      : null);

  const time = (m: MessageDTO) => new Date(m.createdAt).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });
  return (
    <div ref={box} className={`mw ${activeKey != null ? 'has-active' : ''}`} tabIndex={0} role="application" aria-label={L('El chat como mundo', 'The chat as a world')}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === 'ArrowRight') { e.preventDefault(); next(); } else if (e.key === 'ArrowLeft') { e.preventDefault(); prev(); }
        else if (e.key === ' ') { e.preventDefault(); if (ended) replay(); else setPlaying((x) => !x); }
      }}>
      {w > 0 && (
        <>
          <svg className="mw-paths" width={w} height={h} aria-hidden>
            {isles.slice(1).map((x) => <path key={x.key} d={`M${isles[0]!.x} ${isles[0]!.y} Q${(isles[0]!.x + x.x) / 2 + (x.y - isles[0]!.y) * 0.12} ${(isles[0]!.y + x.y) / 2 - (x.x - isles[0]!.x) * 0.12} ${x.x} ${x.y}`} />)}
          </svg>
          {isles.map((x) => {
            const n = pendingBy(x.key);
            return (
              <button key={x.key} type="button" className={`mw-isle c-${x.color} ${activeKey === x.key ? 'is-active' : ''}`} style={{ left: x.x, top: x.y, width: rx * 2, height: ry * 2 }}
                onClick={() => visit(x)} title={L(`Repasar ${x.name}`, `Replay ${x.name}`)}>
                <span className="mw-sign">{x.icon} {x.name}{n > 0 && <b>{n}</b>}</span>
              </button>
            );
          })}
          {people.map((id) => {
            const at = spots[id];
            if (!at) return null;
            const person = personById(d, id)!;
            const talking = speaker === id && !!said;
            const look = sp && speaker !== id ? (() => { const dx = sp.x - at.x, dy = sp.y - at.y, k = Math.hypot(dx, dy) || 1; return { x: (dx / k) * 3, y: (dy / k) * 2.4 }; })() : null;
            return (
              <button key={id} type="button" className={`mw-buddy ${id === me ? 'is-me' : ''} ${talking ? 'is-speaking' : ''} ${walking[id] ? 'is-walking' : ''}`}
                style={{ left: at.x, top: at.y, zIndex: 10 + Math.round(at.y) }} onClick={() => ask(id)} title={person.name}>
                <Buddy id={id} color={personColor(id)} size={s} mood={talking ? 'talk' : reacts.has(id) ? 'cheer' : 'idle'} look={look} />
                <span className="mw-buddy-name">{id === me ? L('Tú', 'You') : first(person.name)}</span>
                {reacts.has(id) && <span key={said?.id} className="mw-react" aria-hidden>{reacts.get(id)}</span>}
              </button>
            );
          })}
          {said && sp && (
            <div key={said.id} className={`mw-say ${below ? 'is-below' : ''}`} style={{ left: bl, top: below ? sp.y + 24 : sp.y - s * 1.16 - 12, width: bw }}>
              <div className={`mascot-bubble ${below ? 'is-below' : ''}`} style={{ ['--tail' as string]: `${clamp(sp.x - bl - 8, 18, bw - 34)}px` }} role="status" aria-live="polite">
                <div className="mw-say-meta"><b style={{ color: personColor(said.authorId) }}>{said.authorId === me ? L('Tú', 'You') : nameOf(d, said.authorId)}</b><span>{saidTopic?.icon} {saidTopic?.name} · {time(said)}</span></div>
                <p>{body}</p>
                {!!said.attachments?.length && <p className="mw-say-file">📎 {said.attachments[0]!.name}{said.attachments.length > 1 ? ` +${said.attachments.length - 1}` : ''}</p>}
                {peek && said.authorId !== me && conv.canPost && (
                  <div className="mascot-chips"><button type="button" className="mascot-pill" onClick={() => p.onReply(said)}>{L('Responder', 'Reply')}</button><button type="button" className="mascot-pill" onClick={() => setPeek(null)}>{L('Cerrar', 'Close')}</button></div>
                )}
              </div>
            </div>
          )}
        </>
      )}
      <div className="mw-bar" role="toolbar" aria-label={L('Reproducción', 'Playback')}>
        <button type="button" onClick={prev} disabled={cur <= 0} aria-label={L('Anterior', 'Previous')} title={L('Anterior (←)', 'Previous (←)')}>{'\u23EE\uFE0E'}</button>
        <button type="button" className="is-main" onClick={() => (ended || (cur < 0 && !playing) ? replay() : setPlaying(!playing))} disabled={!queue.length}
          aria-label={playing && !ended ? L('Pausar', 'Pause') : L('Reproducir', 'Play')} title={L('Reproducir o pausar (espacio)', 'Play or pause (space)')}>{ended ? '↻' : playing ? '\u23F8\uFE0E' : '\u25B6\uFE0E'}</button>
        <button type="button" onClick={next} disabled={!queue.length || ended} aria-label={L('Siguiente', 'Next')} title={L('Siguiente (→)', 'Next (→)')}>{'\u23ED\uFE0E'}</button>
        <span className="mw-bar-count">{queue.length ? `${Math.max(0, cur + 1)}/${queue.length}` : '0/0'}</span>
        <button type="button" className="mw-bar-chat" onClick={p.onChat} title={L('Ver como chat', 'Chat view')}>💬 {L('Chat', 'Chat')}</button>
      </div>
      <div className="mw-gg">
        <Mascot size={narration ? 62 : 46} mood={ended ? 'cheer' : narration ? 'wave' : 'idle'} look={!narration && sp ? { x: 2.4, y: -2 } : null} track={false} />
        {narration && (
          <div key={narration} className="mascot-bubble" role="status">
            <p className="mascot-bubble-text">{rich(narration)}</p>
            {ended && (
              <div className="mascot-chips">
                {pend && conv.canPost && <button type="button" className="mascot-pill is-primary" onClick={() => p.onReply(pend)}>{L('Responder', 'Reply')}</button>}
                <button type="button" className="mascot-pill" onClick={replay}>↻ {L('Otra vez', 'Again')}</button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
