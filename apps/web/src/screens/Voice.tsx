import { useLoose } from '../unsaved.ts';
import { Icon } from '../icons.tsx';
import { useEffect, useRef, useState, type PointerEvent as RPointerEvent, type ReactNode } from 'react';
import type { AskInput, AttachmentDTO } from '@tiecoms/contracts';
import { MAX_VOICE_MS } from '@tiecoms/contracts';
import { client } from '../app-client.ts';
import { askYes } from '../asking.tsx';
import { errorText, t, voiceDuration } from '../i18n.ts';
import { copyText, toast } from '../menu.tsx';
import { acquireBlob } from './Attachments.tsx';
import { Modal } from '../ui.tsx';

function VoicePreview({ blob }: { blob: Blob }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => { const src = URL.createObjectURL(blob); setUrl(src); return () => URL.revokeObjectURL(src); }, [blob]);
  return url ? <audio controls preload="metadata" src={url} style={{ width: '100%' }} /> : null;
}

// ---------- Grabar ----------
const MIME = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm', 'audio/ogg;codecs=opus'];
const pickMime = () => (typeof MediaRecorder !== 'undefined' ? MIME.find((m) => MediaRecorder.isTypeSupported?.(m)) ?? '' : '');
const BARS = 48;

/** Reduce una serie de niveles a `n` barras normalizadas (0–1). */
export function downsample(levels: number[], n = BARS): number[] {
  if (!levels.length) return [];
  const out: number[] = [];
  const per = levels.length / n;
  for (let i = 0; i < n; i++) {
    const slice = levels.slice(Math.floor(i * per), Math.max(Math.floor(i * per) + 1, Math.floor((i + 1) * per)));
    out.push(slice.length ? Math.max(...slice) : 0);
  }
  const max = Math.max(...out, 1e-6);
  return out.map((v) => Math.round((v / max) * 100) / 100);
}

interface Rec { recorder: MediaRecorder; stream: MediaStream; ctx: AudioContext; chunks: Blob[]; levels: number[]; start: number; timer: number }

/**
 * Micrófono del compositor: mantener pulsado graba, soltar envía, deslizar a la izquierda cancela y
 * deslizar arriba bloquea (manos libres con Enviar / Descartar). Onda en vivo y contador; máximo 15 min.
 */
export function VoiceRecorder({ conversationId, onSent, onBusy, viewOnce, replyTo, ask, held: owes, answers = null, owed = null }: {
  conversationId: string; onSent?: () => void; /** Hay una nota grabándose, esperando o saliendo: la caja no la puede quitar. */ onBusy?: (on: boolean) => void; /** Una sola vista (tanda 1.7). */ viewOnce?: boolean;
  /** A qué mensaje contesta la nota (antes se perdía la cita). */ replyTo?: string | null; ask?: AskInput | null;
  /** Hay algo que hacer antes de enviar (tocar «Recibido»): avisa qué es. */ held?: () => void;
  /** De qué petición sale como respuesta. */ answers?: { id: string; name: string } | null; /** Lo que debo en este chat. */ owed?: ReactNode;
}) {
  const rec = useRef<Rec | null>(null);
  const origin = useRef({ x: 0, y: 0 });
  const [state, setState] = useState<'idle' | 'starting' | 'holding' | 'locked' | 'sending'>('idle');
  const [elapsed, setElapsed] = useState(0);
  const [live, setLive] = useState<number[]>([]);
  const [cancelHint, setCancelHint] = useState(false);
  const [pending, setPending] = useState<{ blob: Blob; durationMs: number; waveform: number[] } | null>(null);
  const busy = state !== 'idle' || !!pending;
  useLoose(busy);
  useEffect(() => { onBusy?.(busy); return () => onBusy?.(false); }, [busy]);

  // La pidieron mientras grababa: la nota no se empezó como respuesta, así que antes de enviarla se dice.
  const began = useRef<string | null>(null), surprise = answers && answers.id !== began.current ? answers.name : null;
  const gesture = useRef(0);
  const held = useRef(false);
  const currentState = useRef(state); currentState.current = state;
  useEffect(() => { const abort = () => { if (document.hidden) void cancel(); }; document.addEventListener('visibilitychange', abort); return () => { gesture.current++; held.current = false; void stop(true); document.removeEventListener('visibilitychange', abort); }; }, []);

  async function start(generation: number) {
    began.current = answers?.id ?? null;
    if (typeof MediaRecorder === 'undefined' || !navigator.mediaDevices?.getUserMedia) { toast(t('voice.micUnavailable')); return false; }
    let stream: MediaStream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } }); }
    catch { toast(t('voice.micDenied')); return false; }
    if (generation !== gesture.current || !held.current) { stream.getTracks().forEach((track) => track.stop()); return false; }
    let ctx: AudioContext | null = null;
    try {
    const mime = pickMime();
    const recorder = new MediaRecorder(stream, { ...(mime ? { mimeType: mime } : {}), audioBitsPerSecond: 32_000 });
    ctx = new AudioContext();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    ctx.createMediaStreamSource(stream).connect(analyser);
    const data = new Uint8Array(analyser.fftSize);
    const r: Rec = { recorder, stream, ctx, chunks: [], levels: [], start: Date.now(), timer: 0 };
    recorder.ondataavailable = (e) => { if (e.data.size) r.chunks.push(e.data); };
    r.timer = window.setInterval(() => {
      analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (const v of data) { const x = (v - 128) / 128; sum += x * x; }
      r.levels.push(Math.sqrt(sum / data.length));
      setLive(r.levels.slice(-32));
      const ms = Date.now() - r.start;
      setElapsed(ms);
      if (ms >= MAX_VOICE_MS) { toast(t('voice.tooLong')); void finish(); }
    }, 100);
    recorder.start(250);
    rec.current = r;
    navigator.vibrate?.(15);
    return true;
    } catch (error) { stream.getTracks().forEach((track) => track.stop()); void ctx?.close().catch(() => {}); throw error; }
  }

  function stop(discard: boolean): Promise<{ blob: Blob; durationMs: number; waveform: number[] } | null> {
    const r = rec.current;
    rec.current = null;
    if (!r) return Promise.resolve(null);
    clearInterval(r.timer);
    return new Promise((resolve) => {
      r.recorder.onstop = () => {
        r.stream.getTracks().forEach((tr) => tr.stop());
        void r.ctx.close().catch(() => {});
        const durationMs = Date.now() - r.start;
        if (discard) return resolve(null);
        resolve({ blob: new Blob(r.chunks, { type: r.recorder.mimeType || 'audio/webm' }), durationMs, waveform: downsample(r.levels) });
      };
      if (r.recorder.state !== 'inactive') r.recorder.stop(); else r.recorder.onstop?.(new Event('stop'));
    });
  }

  async function finish() {
    const out = await stop(false);
    setLive([]); setElapsed(0); setCancelHint(false);
    if (!out) { setState('idle'); return; }
    if (out.durationMs < 700) { setState('idle'); toast(t('voice.tooShort')); return; }
    navigator.vibrate?.(10);
    setPending(out);
    setState('idle');
  }

  async function sendPending(aiConsent: boolean) {
    const out = pending;
    if (!out || owes || state === 'sending') return;
    setPending(null);
    setState('sending');
    try {
      const ext = out.blob.type.includes('mp4') ? 'm4a' : out.blob.type.includes('ogg') ? 'ogg' : 'webm';
      const att = await client.uploadAttachment(conversationId, out.blob, `nota-de-voz.${ext}`, { durationMs: out.durationMs, waveform: out.waveform, aiConsent });
      await client.send(conversationId, '', replyTo ?? null, null, { attachments: [att], ask, ...(viewOnce ? { viewOnce: true } : {}) });
      onSent?.();
    } catch (e) { setPending(out); toast(errorText(e)); } finally { setState('idle'); }
  }
  async function cancel() {
    // Hay varios compositores montados. Una pestaña oculta no descarta una nota inexistente.
    if (!['starting', 'holding', 'locked'].includes(currentState.current)) return;
    // Pointercancel, pérdida de captura y cambio de visibilidad pueden llegar juntos.
    currentState.current = 'idle'; gesture.current++; held.current = false;
    const stopping = stop(true);
    setState('idle'); setLive([]); setElapsed(0); setCancelHint(false);
    await stopping;
    toast(t('voice.cancelled'));
  }

  const onDown = async (e: RPointerEvent) => {
    if (currentState.current !== 'idle' || held.current || (e.pointerType === 'mouse' && e.button !== 0)) return;
    if (owes) { owes(); return; }
    e.preventDefault(); held.current = true; const generation = ++gesture.current;
    e.currentTarget.setPointerCapture(e.pointerId);
    origin.current = { x: e.clientX, y: e.clientY }; setState('starting'); currentState.current = 'starting';
    try { const started = await start(generation); if (generation === gesture.current) setState(started ? 'holding' : 'idle'); }
    catch (err) { void stop(true); setState('idle'); toast(errorText(err)); }
  };
  const onMove = (e: RPointerEvent) => {
    if (currentState.current !== 'holding') return;
    const dx = e.clientX - origin.current.x, dy = e.clientY - origin.current.y;
    setCancelHint(dx < -40);
    if (dx < -90) void cancel();
    else if (dy < -60) { setState('locked'); currentState.current = 'locked'; navigator.vibrate?.(10); }
  };
  const onUp = () => {
    held.current = false;
    if (currentState.current === 'starting') { gesture.current++; void stop(true); setState('idle'); toast(t('voice.hold')); }
    else if (currentState.current === 'holding') void finish();
  };

  if (pending) return (
    <Modal title={t('ai.voiceTitle')} onClose={() => setPending(null)}>
      <VoicePreview blob={pending.blob} />
      {owed}
      {surprise && <p role="alert"><b>{t('ask.isItVoice', { name: surprise })}</b></p>}
      <p>{t('ai.voiceDisclosure')}</p>
      <p className="small muted">{t('ai.voiceChoice')}</p>
      <div className="modal-actions">
        <button className="btn ghost" onClick={() => setPending(null)}>{t('voice.discard')}</button>
        <button className="btn" disabled={!!owes} onClick={() => void sendPending(false)}>{t('ai.sendWithout')}</button>
        <button className="btn primary" disabled={!!owes} onClick={() => void sendPending(true)}>{t('ai.allowSend')}</button>
      </div>
    </Modal>
  );
  const recording = state === 'locked' || state === 'holding' || state === 'starting';
  return (
    <div className={recording ? `voice-rec ${cancelHint ? 'is-cancel' : ''}` : 'voice-idle'}>
      <div className="voice-controls" hidden={!recording} role="status">
        <span className="voice-dot" aria-hidden /><span className="voice-time">{state === 'starting' ? '…' : voiceDuration(elapsed)}</span>
        <span className="voice-live" aria-hidden>{live.map((v,i) => <i key={i} style={{height:`${Math.max(8,Math.min(100,v*300))}%`}} />)}</span>
        {state === 'holding' && <span className="small muted voice-hint">{t('voice.slideCancel')} · {t('voice.slideLock')}</span>}
        {state === 'locked' && <><button className="btn ghost small" onClick={() => void cancel()}>{t('voice.discard')}</button><button className="send" onClick={() => void finish()} aria-label={t('voice.send')}><Icon name="send" size={20} /></button></>}
      </div>
      <button className={`send mic ${recording ? 'is-rec' : ''}`} disabled={state === 'sending' || state === 'locked'}
        style={{ touchAction: 'none', userSelect: 'none' }} title={t('voice.hold')} aria-label={recording ? t('voice.recording') : t('voice.hold')}
        onClick={(e) => { if (e.detail !== 0 || currentState.current !== 'idle') return; if (owes) { owes(); return; } held.current = true; const generation=++gesture.current; setState('starting'); currentState.current='starting'; void start(generation).then((ok)=>{ if(generation===gesture.current) { held.current=false; setState(ok ? 'locked' : 'idle'); } }).catch((error)=>{ void stop(true); held.current=false; setState('idle'); toast(errorText(error)); }); }}
        onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={() => void cancel()}
        onLostPointerCapture={() => { if (held.current && currentState.current !== 'locked') void cancel(); }}
        onContextMenu={(e) => e.preventDefault()}>{state === 'sending' || state === 'starting' ? '…' : <Icon name="mic" size={20} />}</button>
    </div>
  );
}

// ---------- Reproducir ----------
const HEARD_KEY = 'tiecoms:heard';
function heard(): Set<string> { try { return new Set(JSON.parse(localStorage.getItem(HEARD_KEY) ?? '[]')); } catch { return new Set(); } }
function markHeard(id: string) { try { const s = heard(); s.add(id); localStorage.setItem(HEARD_KEY, JSON.stringify([...s].slice(-2000))); } catch { /* sin almacenamiento */ } }
const SPEEDS = [1, 1.5, 2];

/** Burbuja de voz: play/pausa, onda con progreso, duración, velocidad, transcripción, resumen y asunto sugerido. */
export function VoiceNote({ a, onCreateIssue }: { a: AttachmentDTO; onCreateIssue?: (title: string) => void }) {
  const audio = useRef<HTMLAudioElement | null>(null);
  const audioLease = useRef<ReturnType<typeof acquireBlob> | null>(null);
  const mounted = useRef(true);
  const loadingAudio = useRef(false);
  const root = useRef<HTMLDivElement>(null);
  const [playing, setPlaying] = useState(false);
  const [pos, setPos] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [open, setOpen] = useState(false);
  const [wasHeard, setWasHeard] = useState(() => heard().has(a.id));
  const [busy, setBusy] = useState(false);
  const dur = a.durationMs ?? 0;
  const wave = a.waveform?.length ? a.waveform : Array.from({ length: 32 }, (_, i) => 0.3 + 0.25 * Math.abs(Math.sin(i * 1.7)));
  const tr = a.transcript;

  useEffect(() => {
    mounted.current = true;
    const el = root.current;
    const h = () => void toggle(true);
    el?.addEventListener('voice:play', h);
    return () => { el?.removeEventListener('voice:play', h); mounted.current = false; audio.current?.pause(); if (audio.current) audio.current.src = ''; audioLease.current?.release(); audioLease.current = null; };
  }, []);

  async function toggle(forcePlay = false) {
    if (loadingAudio.current) return;
    if (playing && !forcePlay) { audio.current?.pause(); return; }
    loadingAudio.current = true;
    try {
      if (!audio.current) {
        const lease = audioLease.current ??= acquireBlob(a.url);
        const url = await lease.url;
        if (!mounted.current) return;
        const el = new Audio(url);
        el.ontimeupdate = () => setPos(el.currentTime * 1000);
        el.onplay = () => setPlaying(true);
        el.onpause = () => setPlaying(false);
        el.onended = () => {
          setPlaying(false); setPos(0);
          // Reproducción continua: sigue con la siguiente nota de voz de la conversación.
          const all = [...document.querySelectorAll<HTMLElement>('.voice-note')];
          const next = all[all.indexOf(root.current!) + 1];
          next?.dispatchEvent(new Event('voice:play'));
        };
        audio.current = el;
      }
      document.querySelectorAll<HTMLElement>('.voice-note.is-playing').forEach((n) => { if (n !== root.current) n.dispatchEvent(new Event('voice:pause')); });
      audio.current.playbackRate = speed;
      // WebKit (Safari y la app de escritorio en Mac) a veces no reproduce audio desde blob: («The element has no
      // supported sources»). Si pasa, se reintenta una vez con el mismo audio como data: URL.
      try { await audio.current.play(); }
      catch (e: any) {
        if (e?.name !== 'NotSupportedError' || !audio.current.src.startsWith('blob:')) throw e;
        audio.current.src = await asDataUrl(audio.current.src);
        audio.current.playbackRate = speed;
        await audio.current.play();
      }
      if (!wasHeard) { markHeard(a.id); setWasHeard(true); }
    } catch (e) { audioLease.current?.release(); audioLease.current = null; toast(errorText(e) || t('att.unavailable')); } finally { loadingAudio.current = false; }
  }
  useEffect(() => {
    const el = root.current;
    const h = () => audio.current?.pause();
    el?.addEventListener('voice:pause', h);
    return () => el?.removeEventListener('voice:pause', h);
  }, []);
  const seek = (fraction: number) => {
    if (!audio.current || !dur) return;
    audio.current.currentTime = (fraction * dur) / 1000;
    setPos(fraction * dur);
  };
  const nextSpeed = () => { const s = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]!; setSpeed(s); if (audio.current) audio.current.playbackRate = s; };
  const progress = dur ? Math.min(1, pos / dur) : 0;
  async function retry() {
    if (!(await askYes(`${t('ai.voiceDisclosure')}\n\n${t('ai.retryChoice')}`, t('voice.retry'), true))) return;
    setBusy(true);
    try { await client.retryTranscription(a.id, true); } catch (e) { toast(errorText(e)); } finally { setBusy(false); }
  }

  return (
    <div ref={root} className={`voice-note ${playing ? 'is-playing' : ''} ${wasHeard ? '' : 'is-unheard'}`}>
      <div className="voice-row">
        <button className="voice-play" onClick={() => void toggle()} aria-label={playing ? t('voice.pause') : t('voice.play')}>{playing ? '❚❚' : '▶'}</button>
        <div className="voice-wave" role="slider" aria-label={t('voice.note')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)} tabIndex={0}
          onClick={(e) => { const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); seek((e.clientX - r.left) / r.width); }}
          onKeyDown={(e) => { if (e.key === 'ArrowRight') seek(Math.min(1, progress + 0.05)); if (e.key === 'ArrowLeft') seek(Math.max(0, progress - 0.05)); }}>
          {wave.map((v, i) => <i key={i} className={i / wave.length <= progress ? 'on' : ''} style={{ height: `${Math.max(12, v * 100)}%` }} />)}
        </div>
        <span className="voice-time">{voiceDuration(playing || pos ? pos : dur)}</span>
        <button className="voice-speed" onClick={nextSpeed} aria-label={t('voice.speed')}>{speed}×</button>
        {!wasHeard && <span className="voice-unheard" title={t('voice.unheard')} aria-label={t('voice.unheard')} />}
      </div>
      {tr?.status === 'pending' && <div className="small muted">{t('voice.transcribing')}</div>}
      {tr?.status === 'failed' && <div className="small"><span className="error">{t('voice.failed')}</span> · <button className="link-btn" disabled={busy} onClick={() => void retry()}>{t('voice.retry')}</button></div>}
      {tr?.status === 'done' && (
        <>
          {tr.summary && <div className="voice-summary small"><b>{t('voice.summary')}:</b> {tr.summary}</div>}
          {tr.text && <button className="link-btn small" onClick={() => setOpen(!open)}>{open ? t('voice.hideTranscript') : t('voice.showTranscript')}</button>}
          {open && tr.text && (
            <div className="voice-transcript">
              <p>{tr.text}</p>
              <button className="btn ghost small" onClick={async () => { await copyText(tr.text!); toast(t('voice.copied')); }}>{t('voice.copy')}</button>
            </div>
          )}
          {tr.suggestedIssue && onCreateIssue && <button className="msg-issue" onClick={() => onCreateIssue(tr.suggestedIssue!)}>◆ {t('voice.createIssue', { title: tr.suggestedIssue })}</button>}
        </>
      )}
    </div>
  );
}

/** El mismo audio como data: URL (respaldo para WebKit, que a veces no reproduce blob:). */
async function asDataUrl(objectUrl: string): Promise<string> {
  const blob = await (await fetch(objectUrl)).blob();
  const typed = blob.type ? blob : new Blob([blob], { type: 'audio/mp4' });
  return new Promise((ok, fail) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => fail(r.error); r.readAsDataURL(typed); });
}
