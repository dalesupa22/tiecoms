/**
 * CH097 · Prototipo «avatar animado»: tres formas de tener a gg como personaje dentro de un chat.
 *   A · Guía       gg te lleva, mensaje por mensaje, por los grupos donde alguien espera algo de ti.
 *   B · gg vivo    gg piensa y escribe dentro de la conversación, como un integrante más.
 *   C · Compañero  gg se asoma sobre la caja de texto, reacciona a lo que pasa y ayuda cuando lo tocas.
 *   D · Mundo      (World.tsx) cada tema es una isla y cada persona es su personaje; lo nuevo se ve, por turnos.
 * Los textos salen de los mensajes que ya están en pantalla: sirve en cualquier chat, sin servidor.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { BootstrapDTO, ConversationDTO, MessageDTO } from '@tiecoms/contracts';
import { client } from '../app-client.ts';
import { navigate } from '../router.ts';
import { GG_ID, conversationTitle } from '../ui.tsx';
import { L, clip, first, isText, mentionsUser, nameOf, pendingMention, rich, textOf, useTimers, type ChatProps } from './helpers.tsx';
import { Mascot, MascotConfetti, type MascotMood } from './Mascot.tsx';
import { emitMascotEvent, replayMascot, setMascotConcept, useMascotConcept, useMascotRun, type MascotConcept } from './proto.ts';

function catchUp({ d, conv, messages }: ChatProps) {
  const title = conversationTitle(d, conv);
  const others = messages.filter((m) => isText(m) && m.authorId !== d.me.id && m.authorId !== GG_ID && textOf(m).trim()).slice(-3);
  if (!others.length) return L(`Todo tranquilo en «${title}»: no hay nada nuevo que contarte.`, `All quiet in “${title}”: nothing new to tell you.`);
  const lines = others.map((m) => `• ${nameOf(d, m.authorId)}: ${clip(textOf(m), 92)}`).join('\n');
  const pend = pendingMention(d, messages);
  const tail = pend
    ? L(`\nTe falta responderle a ${nameOf(d, pend.authorId)}. Si quieres, te redacto algo.`, `\nYou still owe ${nameOf(d, pend.authorId)} a reply. I can draft it if you like.`)
    : L('\nNo tienes nada pendiente aquí. 🙌', '\nNothing is waiting on you here. 🙌');
  return `${L(`Te pongo al día en «${title}»:`, `Catching you up on “${title}”:`)}\n${lines}${tail}`;
}

function draftFor({ d, messages }: ChatProps) {
  const m = pendingMention(d, messages) ?? [...messages].reverse().find((x) => isText(x) && x.authorId !== d.me.id && x.authorId !== GG_ID);
  const who = m ? nameOf(d, m.authorId) : '';
  if (m && /aprueb|aprob|approve|sign.?off/i.test(textOf(m))) return L(`¡Aprobado, ${who}! Me gusta cómo quedó; dale con la programación. 👌`, `Approved, ${who}! I like how it turned out; go ahead and schedule it. 👌`);
  if (m && /\?/.test(textOf(m))) return L(`${who}, lo reviso ahora y te confirmo antes de que termine el día.`, `${who}, I'm checking it now and will confirm before the end of the day.`);
  return L('¡Gracias, equipo! Quedo atento a lo que necesiten.', 'Thanks, team! Let me know what you need.');
}

function replyFor(p: ChatProps, mine: MessageDTO) {
  const body = textOf(mine);
  if (/resum|al d[ií]a|qu[eé] pas[oó]|catch|summar/i.test(body)) return catchUp(p);
  if (/gracias|thanks/i.test(body)) return L('¡Con gusto! Aquí sigo si me necesitas. 🙌', 'Anytime! I am right here if you need me. 🙌');
  const others = [...new Set(p.messages.filter((m) => isText(m) && m.authorId !== p.d.me.id && m.authorId !== GG_ID).slice(-4).map((m) => nameOf(p.d, m.authorId)))];
  const who = others.length ? others.slice(0, 2).join(L(' y a ', ' and ')) : L('el equipo', 'the team');
  return L(`Anotado, ${first(p.d.me.name)}. Lo dejo en el hilo, le aviso a ${who} y mañana a las 9 te recuerdo cómo va.`, `Noted, ${first(p.d.me.name)}. I'll keep it in the thread, let ${who} know, and remind you tomorrow at 9.`);
}

// ---------------------------------------------------------------------------------------------
// A · Guía: gg te lleva, mensaje por mensaje, por los grupos donde alguien espera algo de ti
// ---------------------------------------------------------------------------------------------
type TourStop = { convId: string; seq: number; mid: string; authorId: string; kind: 'mention' | 'question' | 'last'; at: number };
/** i: -1 = saludo, 0…n-1 = paradas, n = despedida. Vive fuera de los chats: sobrevive al cambiar de grupo. */
type Tour = { run: number; stops: TourStop[]; i: number; done: boolean };
const MAX_STOPS = 6;
let tour: Tour | null = null;
let lastStops: TourStop[] = [];
const tourSubs = new Set<() => void>();
const subscribeTour = (f: () => void) => { tourSubs.add(f); return () => { tourSubs.delete(f); }; };
const setTour = (patch: Partial<Tour>) => { if (tour) { tour = { ...tour, ...patch }; tourSubs.forEach((f) => f()); } };

/** Lo que espera algo de mí en cada chat con mensajes sin leer: la mención, o la pregunta más reciente. */
function tourStops(openId: string): TourStop[] {
  const s = client.getState(), d = s.data;
  if (!d) return [];
  const all: TourStop[] = [];
  for (const c of d.conversations) {
    const local = s.conversations[c.id];
    if (!(c.unread > 0) || !local?.loaded) continue;
    const fresh = local.messages.filter((m) => isText(m) && m.seq > c.lastReadSeq && m.authorId !== d.me.id && m.authorId !== GG_ID);
    const m = [...fresh].reverse().find((x) => mentionsUser(x, d.me.id)) ?? fresh[fresh.length - 1];
    if (m) all.push({ convId: c.id, seq: m.seq, mid: m.id, authorId: m.authorId, at: Date.parse(m.createdAt), kind: mentionsUser(m, d.me.id) ? 'mention' : /\?/.test(textOf(m)) ? 'question' : 'last' });
  }
  const asks = all.filter((x) => x.kind !== 'last');
  const rank = (x: TourStop) => (x.convId === openId ? 0 : x.kind === 'mention' ? 1 : 2);
  return (asks.length ? asks : all).sort((a, b) => rank(a) - rank(b) || b.at - a.at).slice(0, MAX_STOPS);
}

/** El recorrido de esta «vuelta» (se arma una vez; «Repetir» sin nada nuevo vuelve a mostrar el mismo). */
function ensureTour(run: number, openId: string): Tour {
  if (tour?.run === run) return tour;
  const stops = tourStops(openId);
  if (stops.length) lastStops = stops;
  tour = { run, stops: stops.length ? stops : lastStops, i: -1, done: false };
  return tour;
}

type GuideProps = ChatProps & { onJump: (seq: number) => void; onReply: (m: MessageDTO) => void };

export function MascotGuide(p: GuideProps) {
  const concept = useMascotConcept();
  const run = useMascotRun();
  if (concept === 'a') ensureTour(run, p.conv.id);
  const t = useSyncExternalStore(subscribeTour, () => tour);
  return concept === 'a' && t ? <Guide key={`${run}:${p.conv.id}`} {...p} tour={t} /> : null;
}

function Guide(p: GuideProps & { tour: Tour }) {
  const { d, conv, tour: t } = p;
  const root = useRef<HTMLDivElement>(null);
  const [leaving, setLeaving] = useState(false);
  /** El paso con el que gg apareció en este chat: si es una parada, es que acaba de llegar de otro grupo. */
  const born = useRef(t.i);
  const n = t.stops.length;
  const stop = t.i >= 0 && t.i < n ? t.stops[t.i]! : null;
  const here = !stop || stop.convId === conv.id;
  const stopConv = stop ? d.conversations.find((c) => c.id === stop.convId) : null;
  const where = stopConv ? conversationTitle(d, stopConv) : '';

  /** Cambia de paso; si el siguiente mensaje está en otro grupo, gg sale corriendo y la app abre ese chat. */
  const go = (i: number) => {
    const next = i >= 0 && i < n ? t.stops[i]! : null;
    if (!next || next.convId === conv.id) { setTour({ i }); return; }
    setLeaving(true);
    setTimeout(() => { setTour({ i }); navigate(`/c/${next.convId}`); }, 330);
  };

  // La parada de este chat: se resalta el mensaje (con un atributo: la clase la maneja React) y el chat salta a él.
  // Al llegar de otro grupo se espera un momento a que el chat termine de abrirse.
  const jump = useRef(p.onJump);
  jump.current = p.onJump;
  const spot = stop && here && !t.done ? stop : null;
  useEffect(() => {
    if (!spot) return;
    let el: HTMLElement | null = null;
    const mark = () => {
      el ??= root.current?.closest('.conv-main')?.querySelector<HTMLElement>(`[data-mid="${CSS.escape(spot.mid)}"]`) ?? null;
      el?.setAttribute('data-mascot-spot', '');
    };
    // Si aun así quedó detrás del globo, sube lo justo para que se vea entero.
    const uncover = () => {
      mark();
      const box = el?.closest<HTMLElement>('.msgs'), bubble = root.current?.querySelector('.mascot-bubble');
      if (!el || !box || !bubble) return;
      const at = el.getBoundingClientRect();
      const over = at.bottom + 12 - bubble.getBoundingClientRect().top, room = at.top - box.getBoundingClientRect().top - 8;
      if (over > 0 && room > 0) box.scrollBy({ top: Math.min(over, room), behavior: 'smooth' });
    };
    const waits = [setTimeout(() => { mark(); jump.current(spot.seq); }, 240), setTimeout(uncover, 700), setTimeout(uncover, 1300)];
    return () => { waits.forEach(clearTimeout); el?.removeAttribute('data-mascot-spot'); };
  }, [spot?.mid]); // eslint-disable-line react-hooks/exhaustive-deps

  // Con poco alto o poco ancho (teléfono, panel angosto) gg se pone al lado del globo: tapa menos chat.
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    const wrap = root.current?.parentElement;
    if (!wrap || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setCompact(wrap.clientHeight < 500 || wrap.clientWidth < 480));
    ro.observe(wrap);
    return () => ro.disconnect();
  }, []);

  const me = first(d.me.name);
  const groups = new Set(t.stops.map((x) => x.convId)).size;
  const asks = t.stops.every((x) => x.kind !== 'last');
  const who = stop ? nameOf(d, stop.authorId) : '';
  const text = t.i < 0
    ? n === 0 ? L(`¡Hola, ${me}! Soy **gg**. Estás al día: nadie espera nada de ti en ningún grupo. 🙌`, `Hi, ${me}! I'm **gg**. You're all caught up: nobody is waiting on you in any group. 🙌`)
      : L(`¡Hola, ${me}! Soy **gg**. ${n === 1 ? 'Hay **1 mensaje**' : `Hay **${n} mensajes**`} ${asks ? (n === 1 ? 'que espera algo de ti' : 'que esperan algo de ti') : 'sin leer'}${groups > 1 ? `, en **${groups} grupos**` : ''}. Te llevo uno por uno.`,
          `Hi, ${me}! I'm **gg**. **${n} ${n === 1 ? 'message' : 'messages'}** ${asks ? (n === 1 ? 'needs' : 'need') + ' something from you' : 'unread'}${groups > 1 ? `, across **${groups} groups**` : ''}. I'll take you through them one by one.`)
    : !stop ? L('¡Listo! Ya viste todo lo que te esperaba. 🎉', "Done! You've seen everything that was waiting for you. 🎉")
    : !here ? L(`Seguimos en **${where}**: ahí te espera **${who}**.`, `Next up is **${where}**: **${who}** is waiting there.`)
    : stop.kind === 'mention' ? L(`**${who}** te mencionó aquí y espera tu respuesta.`, `**${who}** mentioned you here and is waiting for your reply.`)
    : stop.kind === 'question' ? L(`**${who}** te preguntó esto y sigue sin respuesta.`, `**${who}** asked you this and it's still unanswered.`)
    : L(`Esto fue lo último que escribió **${who}** mientras no estabas.`, `This is the last thing **${who}** wrote while you were away.`);
  const mood: MascotMood = t.i < 0 ? 'wave' : !stop ? 'cheer' : !here ? 'wave' : stop.kind === 'question' ? 'think' : 'point';
  const message = stop && here ? p.messages.find((m) => m.id === stop.mid) : null;
  const end = () => setTour({ done: true });
  return (
    <div ref={root} className={`mascot-guide ${t.done ? 'is-done' : ''} ${compact ? 'is-compact' : ''} ${leaving ? 'is-leaving' : ''}`}>
      {!t.done && (
        <div className="mascot-bubble" role="dialog" aria-label={L('Recorrido con gg', 'Tour with gg')}>
          <button type="button" className="mascot-bubble-x" aria-label={L('Cerrar', 'Close')} onClick={end}>×</button>
          {stop && here && <div className="mascot-bubble-where"><span>{where}</span><span className="mascot-bubble-count">{L(`${t.i + 1} de ${n}`, `${t.i + 1} of ${n}`)}</span></div>}
          <p key={t.i} className="mascot-bubble-text">{rich(text)}</p>
          <div className="mascot-bubble-foot">
            {!stop || !here ? null : (
              <>
                {t.i > 0 && <button type="button" className="mascot-pill" onClick={() => go(t.i - 1)}>{L('Atrás', 'Back')}</button>}
                {message && conv.canPost && <button type="button" className="mascot-pill" onClick={() => p.onReply(message)}>{L('Responder', 'Reply')}</button>}
              </>
            )}
            {t.i < 0 ? <button type="button" className="mascot-pill is-primary" autoFocus onClick={() => (n ? go(0) : end())}>{n ? L('Empezar', 'Start') : L('Listo', 'Done')}</button>
              : !stop ? <button type="button" className="mascot-pill is-primary" autoFocus onClick={end}>{L('Listo', 'Done')}</button>
              : !here ? <button type="button" className="mascot-pill is-primary" onClick={() => go(t.i)}>{L(`Ir a ${where}`, `Go to ${where}`)}</button>
              : <button type="button" className="mascot-pill is-primary" autoFocus onClick={() => go(t.i + 1)}>{t.i === n - 1 ? L('Terminar', 'Finish') : L('Siguiente', 'Next')}</button>}
          </div>
        </div>
      )}
      <button type="button" className="mascot-tap" disabled={!t.done} onClick={() => replayMascot()}
        title={t.done ? L('Repetir el recorrido', 'Replay the tour') : undefined} aria-label={t.done ? L('Repetir el recorrido', 'Replay the tour') : 'gg'}>
        <span key={t.done ? 'done' : t.i} className={`mascot-guide-char ${t.done || t.i !== born.current ? 'mascot-guide-hop' : stop && here ? 'mascot-guide-arrive' : ''}`}>
          <Mascot size={t.done ? 62 : compact ? 68 : 96} mood={t.done ? 'idle' : mood} />
          {!t.done && !stop && t.i >= 0 && <MascotConfetti />}
        </span>
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// B · gg vivo
// ---------------------------------------------------------------------------------------------
export function MascotLiveRow(p: ChatProps) {
  const concept = useMascotConcept();
  const run = useMascotRun();
  return concept === 'b' ? <LiveRow key={`${p.conv.id}:${run}`} {...p} /> : null;
}

function LiveRow(p: ChatProps) {
  const [phase, setPhase] = useState<'off' | 'think' | 'talk' | 'stay'>('off');
  const [shown, setShown] = useState('');
  const row = useRef<HTMLDivElement>(null);
  const timers = useTimers();
  const latest = useRef(p);
  latest.current = p;
  const convId = p.conv.id;

  const say = (text: string, delay: number) => {
    timers.clear();
    timers.after(delay, () => { setShown(''); setPhase('think'); });
    timers.after(delay + 1500, () => {
      setPhase('talk');
      const words = text.split(/(\s+)/);
      let n = 0;
      const tick = () => {
        n = Math.min(words.length, n + 2);
        setShown(words.slice(0, n).join(''));
        if (n < words.length) { timers.after(52, tick); return; }
        // Terminó de escribir: quien tenga los datos lo deja como mensaje de verdad; si nadie, se queda aquí.
        timers.after(700, () => setPhase(emitMascotEvent({ type: 'gg-say', convId, text }) ? 'off' : 'stay'));
      };
      tick();
    });
  };

  // Al entrar: gg te pone al día.
  useEffect(() => { say(catchUp(latest.current), 900); /* una vez por chat y por «Repetir» */ }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Cuando escribo yo, gg contesta.
  const mine = [...p.messages].reverse().find((m) => isText(m) && m.authorId === p.d.me.id);
  const seenMine = useRef(mine?.id);
  useEffect(() => {
    if (!mine || mine.id === seenMine.current) return;
    seenMine.current = mine.id;
    say(replyFor(latest.current, mine), 500);
  }, [mine?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Sigue el texto mientras crece, solo si ya estabas al final del chat.
  useEffect(() => {
    const el = row.current, box = el?.closest('.msgs');
    if (!el || !box) return;
    // Cuando gg empieza, el chat baja a verlo; después solo lo sigue si no te fuiste a leer más arriba.
    if (phase === 'think') el.scrollIntoView({ block: 'end', behavior: 'smooth' });
    else if (box.scrollHeight - box.scrollTop - box.clientHeight < 220) el.scrollIntoView({ block: 'end' });
  }, [phase, shown]);

  if (phase === 'off') return null;
  return (
    <div ref={row} className="msg mascot-live" role="status" aria-live="polite">
      <div className="msg-gutter"><Mascot size={54} mood={phase === 'think' ? 'think' : phase === 'talk' ? 'talk' : 'idle'} /></div>
      <div>
        <div className="mascot-live-state">{phase === 'think' ? L('gg está pensando…', 'gg is thinking…') : phase === 'talk' ? L('gg está escribiendo…', 'gg is writing…') : 'gg'}</div>
        <div className="mascot-live-body">
          {phase === 'think' ? <span className="mascot-dots" aria-hidden><i /><i /><i /></span> : <>{shown}{phase === 'talk' && <span className="mascot-caret" aria-hidden />}</>}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// C · Compañero
// ---------------------------------------------------------------------------------------------
type CompanionProps = ChatProps & { typing: boolean; onDraft: (text: string) => void; onReply: (m: MessageDTO) => void };
type Bubble = { kind: 'menu' } | { kind: 'thinking' } | { kind: 'text'; text: string; offerDraft?: boolean } | { kind: 'nudge'; text: string; m: MessageDTO };
const SLEEP_AFTER_MS = 18_000;

export function MascotCompanion(p: CompanionProps) {
  const concept = useMascotConcept();
  const run = useMascotRun();
  return concept === 'c' ? <Companion key={`${p.conv.id}:${run}`} {...p} /> : null;
}

function Companion(p: CompanionProps) {
  const { d, messages, typing } = p;
  const [mood, setMood] = useState<MascotMood>('idle');
  const [bubble, setBubble] = useState<Bubble | null>(null);
  const [asleep, setAsleep] = useState(false);
  const asleepRef = useRef(false);
  const sleep = (v: boolean) => { asleepRef.current = v; setAsleep(v); };
  const [emote, setEmote] = useState<{ k: number; e: string } | null>(null);
  const [confetti, setConfetti] = useState(0);
  const timers = useTimers();
  const tick = useRef(0);

  /** Un gesto corto y vuelve a la calma. */
  const react = (m: MascotMood, ms: number, e?: string) => {
    timers.clear();
    sleep(false); setMood(m);
    if (e) setEmote({ k: ++tick.current, e });
    timers.after(ms, () => setMood('idle'));
  };
  const party = () => { setConfetti(++tick.current); react('cheer', 1900); };

  // Se duerme si no pasa nada; cualquier movimiento lo despierta.
  const bubbleOpen = !!bubble;
  useEffect(() => {
    if (bubbleOpen) return;
    let timer = setTimeout(() => sleep(true), SLEEP_AFTER_MS), lastAt = 0;
    const wake = () => {
      const now = Date.now();
      if (now - lastAt < 400) return;
      lastAt = now;
      if (asleepRef.current) { sleep(false); setMood('wow'); setTimeout(() => setMood((x) => (x === 'wow' ? 'idle' : x)), 700); }
      clearTimeout(timer);
      timer = setTimeout(() => sleep(true), SLEEP_AFTER_MS);
    };
    window.addEventListener('pointermove', wake, { passive: true });
    window.addEventListener('keydown', wake);
    return () => { clearTimeout(timer); window.removeEventListener('pointermove', wake); window.removeEventListener('keydown', wake); };
  }, [bubbleOpen]);

  // Reacciona a lo que llega y a lo que envío.
  const last = [...messages].reverse().find(isText);
  const seen = useRef(last?.id);
  useEffect(() => {
    if (!last || last.id === seen.current) return;
    seen.current = last.id;
    const body = textOf(last);
    if (last.authorId === d.me.id) { setBubble(null); if (/🎉|🥳/u.test(body)) party(); else react('cheer', 1300, '👍'); return; }
    if (last.authorId === GG_ID) return;
    const who = nameOf(d, last.authorId);
    if (mentionsUser(last, d.me.id)) {
      sleep(false); timers.clear(); setMood('wave');
      setBubble({ kind: 'nudge', m: last, text: L(`**${who}** te mencionó. ¿Te redacto una respuesta?`, `**${who}** mentioned you. Want me to draft a reply?`) });
    } else if (/🎉|🥳/u.test(body)) party();
    else react('wow', 1700, body.trim().endsWith('?') ? '❓' : '👀');
  }, [last?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const close = () => { setBubble(null); setMood('idle'); };
  const think = (text: () => string) => {
    timers.clear(); setBubble({ kind: 'thinking' }); setMood('think');
    // Si alguien espera respuesta, el resumen termina ofreciendo el borrador.
    timers.after(1200, () => { setBubble({ kind: 'text', text: text(), offerDraft: !!pendingMention(d, messages) }); setMood('talk'); timers.after(2400, () => setMood('idle')); });
  };
  const draft = () => {
    p.onDraft(draftFor(p));
    timers.clear(); setMood('cheer');
    setBubble({ kind: 'text', text: L('Te dejé un borrador abajo. Cámbialo a tu gusto. ✍️', 'I left a draft below. Edit it as you like. ✍️') });
    timers.after(3200, close);
  };
  const missing = () => {
    const pend = pendingMention(d, messages);
    return pend
      ? L(`Te falta responderle a **${nameOf(d, pend.authorId)}**: «${clip(textOf(pend), 70)}»`, `You still owe **${nameOf(d, pend.authorId)}** a reply: “${clip(textOf(pend), 70)}”`)
      : L('Estás al día: nadie espera nada de ti en este chat. 🙌', 'You are all caught up: nobody is waiting on you here. 🙌');
  };

  const shownMood: MascotMood = asleep && !bubble ? 'sleep' : mood;
  const up = !!bubble || (mood !== 'idle' && !asleep);
  // El chat le hace sitio: lo último que se dijo queda encima del personaje y de su globo, nunca detrás.
  const perch = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const bubbleKey = bubble ? `${bubble.kind}:${'text' in bubble ? bubble.text.length : 0}` : '';
  useEffect(() => {
    const main = perch.current?.closest<HTMLElement>('.conv-main'), box = main?.querySelector<HTMLElement>('.msgs');
    if (!main || !box || !inner.current) return;
    const atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 90;
    main.style.setProperty('--mascot-room', `${up ? Math.max(34, inner.current.offsetHeight - 14) : 34}px`);
    if (atEnd) requestAnimationFrame(() => box.scrollTo({ top: box.scrollHeight, behavior: 'smooth' }));
  }, [up, bubbleKey]);
  useEffect(() => { const main = perch.current?.closest<HTMLElement>('.conv-main'); return () => { main?.style.removeProperty('--mascot-room'); }; }, []);
  return (
    <div ref={perch} className="mascot-perch" data-pose={up ? 'up' : 'peek'}>
      <div ref={inner} className="mascot-perch-in">
        {bubble && (
          <div className="mascot-bubble" role="status">
            <button type="button" className="mascot-bubble-x" aria-label={L('Cerrar', 'Close')} onClick={close}>×</button>
            {bubble.kind === 'thinking' ? <span className="mascot-dots" aria-label={L('gg está pensando', 'gg is thinking')}><i /><i /><i /></span>
              : <p className="mascot-bubble-text" style={{ whiteSpace: 'pre-wrap' }}>{rich(bubble.kind === 'menu' ? L('¿En qué te ayudo?', 'How can I help?') : bubble.text)}</p>}
            {bubble.kind === 'menu' && (
              <div className="mascot-chips">
                <button type="button" className="mascot-pill" onClick={() => think(() => catchUp(p))}>{L('Ponme al día', 'Catch me up')}</button>
                <button type="button" className="mascot-pill" onClick={() => think(missing)}>{L('¿Qué me falta?', "What's pending?")}</button>
                <button type="button" className="mascot-pill" onClick={draft}>{L('Redacta por mí', 'Draft for me')}</button>
              </div>
            )}
            {bubble.kind === 'text' && bubble.offerDraft && (
              <div className="mascot-chips">
                <button type="button" className="mascot-pill is-primary" onClick={draft}>{L('Redactar', 'Draft it')}</button>
                <button type="button" className="mascot-pill" onClick={close}>{L('Ahora no', 'Not now')}</button>
              </div>
            )}
            {bubble.kind === 'nudge' && (
              <div className="mascot-chips">
                <button type="button" className="mascot-pill is-primary" onClick={draft}>{L('Redactar', 'Draft it')}</button>
                <button type="button" className="mascot-pill" onClick={() => { p.onReply(bubble.m); close(); }}>{L('Respondo yo', "I'll reply")}</button>
                <button type="button" className="mascot-pill" onClick={close}>{L('Luego', 'Later')}</button>
              </div>
            )}
          </div>
        )}
        <button type="button" className="mascot-tap" aria-label={L('gg, tu compañero en este chat', 'gg, your companion in this chat')} aria-expanded={!!bubble}
          onClick={() => { timers.clear(); sleep(false); if (bubble) close(); else { setMood('wave'); setBubble({ kind: 'menu' }); } }}>
          <Mascot size={74} mood={shownMood} look={typing && !bubble ? { x: 3, y: 2.4 } : null} />
          {emote && <span key={emote.k} className="mascot-emote" aria-hidden>{emote.e}</span>}
          {confetti > 0 && <MascotConfetti key={confetti} />}
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Panel del prototipo (lo monta el arnés)
// ---------------------------------------------------------------------------------------------
const CONCEPTS: { id: MascotConcept; key: string; es: string; en: string; aboutEs: string; aboutEn: string }[] = [
  { id: 'a', key: 'A', es: 'Guía', en: 'Guide', aboutEs: 'gg te lleva, mensaje por mensaje, por los grupos donde alguien espera algo de ti.', aboutEn: 'gg takes you, message by message, through the groups where someone needs something from you.' },
  { id: 'b', key: 'B', es: 'gg vivo', en: 'Live gg', aboutEs: 'gg piensa y escribe dentro del grupo, como un integrante más. Escríbele y te contesta.', aboutEn: 'gg thinks and writes inside the group like one more member. Write and it answers.' },
  { id: 'c', key: 'C', es: 'Compañero', en: 'Buddy', aboutEs: 'gg se asoma sobre la caja de texto, reacciona a lo que pasa y ayuda cuando lo tocas.', aboutEn: 'gg peeks over the composer, reacts to what happens and helps when you tap it.' },
  { id: 'd', key: 'D', es: 'Mundo', en: 'World', aboutEs: 'El chat como un lugar: cada tema es una isla y cada persona es su personaje. Lo nuevo se ve: hablan por turnos.', aboutEn: 'The chat as a place: each topic is an island and each person is a character. New messages play out turn by turn.' },
  { id: 'off', key: '–', es: 'Sin', en: 'Off', aboutEs: 'Apagado: el chat se ve como hoy en producción.', aboutEn: 'Off: the chat looks like production today.' },
];

export function MascotProtoPanel() {
  const concept = useMascotConcept();
  const [min, setMin] = useState(() => window.innerWidth < 720); // en pantallas angostas empieza recogido
  const cur = CONCEPTS.find((c) => c.id === concept)!;
  if (min) return (
    <div className="mascot-panel is-min">
      <div className="mascot-panel-head"><Mascot compact size={20} track={false} /> {L('Avatar', 'Avatar')} · {cur.key}
        <button type="button" aria-label={L('Abrir panel', 'Open panel')} onClick={() => setMin(false)}>▴</button></div>
    </div>
  );
  return (
    <div className="mascot-panel" role="group" aria-label={L('Prototipo de avatar animado', 'Animated avatar prototype')}>
      <div className="mascot-panel-head"><Mascot compact size={22} track={false} /> {L('Prototipo · avatar animado', 'Prototype · animated avatar')}
        <button type="button" aria-label={L('Minimizar', 'Minimize')} onClick={() => setMin(true)}>▾</button></div>
      <div className="mascot-seg">
        {CONCEPTS.map((c) => (
          <button key={c.id} type="button" aria-pressed={concept === c.id} onClick={() => setMascotConcept(c.id)}>{c.key}<small>{L(c.es, c.en)}</small></button>
        ))}
      </div>
      <p>{L(cur.aboutEs, cur.aboutEn)}</p>
      <div className="mascot-panel-acts">
        <button type="button" className="mascot-pill" disabled={concept === 'off'} onClick={replayMascot}>↻ {L('Repetir', 'Replay')}</button>
        <button type="button" className="mascot-pill" onClick={() => emitMascotEvent({ type: 'simulate-incoming', convId: null })}>▶ {L('Llega un mensaje', 'Incoming message')}</button>
      </div>
    </div>
  );
}
