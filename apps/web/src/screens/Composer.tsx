import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type RefObject } from 'react';
import type { AskInput, AttachmentDTO, ConversationDTO, MessageDTO, PersonDTO } from '@tiecoms/contracts';
import { client, useClient } from '../app-client.ts';
import { openDialog } from '../actions.tsx';
import { leakIn } from '../anon.ts';
import { anonDraft, catchUpAnon, keepAnonDraft, sendOnce, setWritesAnon, told, unsent, useOutgoing, writesAnon } from '../anon-mode.ts';
import { answerFor, askKinds, owedIn } from '../asks.ts';
import { canMail } from '../canales-base.ts';
import { backspaceRef, refsFor, viewOnceAllowed, type RefToken } from '../chat17.ts';
import { clipboardFiles } from '../file-drop.ts';
import { parseGifCommand } from '../gifs.ts';
import { errorText, locale, t } from '../i18n.ts';
import { dropToast, menuProps, openMenuAbove, toast, type MenuItem } from '../menu.tsx';
import { emoticonAfterTyping, emoticonAtEnd, formattedPaste, insertAtCaret } from '../paste-format.ts';
import { LONG_TEXT_LIMIT, textFile } from '../rich-text.ts';
import { navigate, peoplePath } from '../router.ts';
import { authorOf, authorShort, oneLinePoll, personById } from '../ui.tsx';
import { AnonBar, NamedHere, WhoButton, aliasStopped, askNamed, comesFrom, useAnonMode, type AnonNote } from './AnonMode.tsx';
import { AskBar, OwedBar } from './Ask.tsx';
import { GgConsentBanner } from './Assistant.tsx';
import { DraftTray, pickFiles, type useDrafts } from './Attachments.tsx';
import { BringDialog, MailPickDialog, MeetingDialog, SideIssueStrip, TasksDialog, newEvent, openGifPicker, openNewPoll } from '../later.tsx';
import { useRefPicker } from './Chat17.tsx';
import { ReplyForMe, type GgHost } from './GgSide.tsx';
import { cardQuote } from '../mail-bits.tsx';
import { MentionMirror, backspaceToken, mentionsFor, useMentionPicker, type MentionToken } from './Mentions.tsx';
import { openEmojiPicker, useEmojiAutocomplete } from './Reactions.tsx';
import { ScheduledStrip, backToBox, scheduleMenu, whenLabel } from './Scheduled.tsx';
import { SleepNotice } from './Sleep.tsx';
import { LeftNotice } from './LeftNotice.tsx';
import { VoiceRecorder } from './Voice.tsx';
import { draftAccount, draftOf, joined, onGiveBack, saveDraft, takePrefill } from '../drafts.ts';
import { Icon } from '../icons.tsx';
import { liftBubble } from '../bubble-lift.ts';

const excerpt = (s: string, n = 90) => s.replace(/\s+/g, ' ').trim().slice(0, n);

/** Lo que el chat puede pedirle a la caja sin volver a pintarse. */
export interface ComposerHandle { useDraft: (text: string) => void }

export interface ComposerProps {
  conv: ConversationDTO; title: string;
  input: RefObject<HTMLTextAreaElement | null>; handle: RefObject<ComposerHandle | null>;
  embedded: boolean; isSide: boolean; ggDm: boolean; canOpenIssues: boolean;
  /** Tema elegido en la fila: es el tema de lo que escribo. */
  topic: { id: string; name: string } | null;
  /** El chat tiene temas y no hay ninguno elegido: lo que se escribe queda en «General», y la caja lo dice. */
  inGeneral?: boolean;
  messages: MessageDTO[]; lastText: MessageDTO | null;
  drafts: ReturnType<typeof useDrafts>; longSending: boolean; setLongSending: (on: boolean) => void;
  replyTo: MessageDTO | null; setReplyTo: (m: MessageDTO | null) => void;
  privateReply: MessageDTO | null; setPrivateReply: (m: MessageDTO | null) => void;
  gg: { source: string; host: GgHost; used: boolean; shown: boolean; open: () => void };
  /** Justo antes de enviar: el chat baja al final. */
  onSending: () => void;
  onJump: (seq: number) => void;
  onEmpty: (empty: boolean) => void;
  onEditLast: () => void;
  onNewIssue: () => void;
  onOpenIssue: (id: string) => void;
  onAskSide?: (p: PersonDTO) => void;
}

/**
 * La caja de escribir, aparte del chat (CH125): el texto vive aquí, así cada letra pinta solo la caja y no el
 * encabezado, los mensajes ni los detalles. A la vista quedan ＋, el texto, emoji y micrófono (o enviar); lo demás
 * está en ＋, con las mismas opciones de antes.
 */
export function Composer({ conv, title, input, handle, embedded, isSide, ggDm, canOpenIssues, topic, inGeneral, messages, lastText, drafts, longSending, setLongSending, replyTo, setReplyTo, privateReply, setPrivateReply, gg, onSending, onJump, onEmpty, onEditLast, onNewIssue, onOpenIssue, onAskSide }: ComposerProps) {
  const d = useClient((s) => s.data)!;
  const id = conv.id;
  const en = locale().startsWith('en');
  const [text, setText] = useState(() => (writesAnon(id) ? anonDraft(id) : draftOf(id)));
  const [caret, setCaret] = useState(0);
  // Menciones: tokens «@Nombre» del compositor y lista que aparece al escribir «@».
  const [tokens, setTokens] = useState<MentionToken[]>([]);
  // Tanda 1.7: #grupos del compositor y «una sola vista» para el próximo mensaje.
  const [refTokens, setRefTokens] = useState<RefToken[]>([]);
  const [viewOnce, setViewOnce] = useState(false);
  const [ggDraft, setGgDraft] = useState(false);
  /** Una nota de voz grabándose, esperando o saliendo. */
  const [voice, setVoice] = useState(false);
  const empty = !text.trim();

  // ---------- Lo que me piden aquí y lo que pido yo (asks.ts) ----------
  const owed = owedIn(conv), mode = useAnonMode(conv, owed.length > 0), anon = mode.on;
  const { to, blocked } = answerFor(owed, replyTo?.id ?? null);
  const nameOf = (who: string | null) => personById(d, who)?.name.split(' ')[0] ?? t('chat.formerParticipant');
  const [nudge, setNudge] = useState(0);
  /**
   * Avisos con un botón que actúa sobre lo escrito. El botón hace lo suyo con lo que haya en la caja al tocarlo, no con lo
   * que había al salir el aviso; y si cambio de nombre o de chat, el aviso se va: nada sale con el nombre que no era.
   */
  const boxKey = `box:${id}`;
  useEffect(() => () => dropToast(boxKey), [boxKey]);
  // Me pidieron respuesta mientras escribía otra cosa: antes de que salga como si fuera la respuesta, se avisa una vez.
  const answering = to?.kind === 'answer' ? to.messageId : null;
  const surprise = useRef<{ now: string | null; asked: string | null }>({ now: answering, asked: null });
  if (surprise.current.now !== answering) surprise.current = { now: answering, asked: answering && (!empty || drafts.drafts.length > 0) ? answering : null };
  /** ¿Hay que hacer algo antes de poder enviar? Lo escrito se queda en la caja. */
  const held = (): boolean => {
    if (!owed.length) return false;
    // Lo privado y lo de una sola vista no sirven de respuesta: no se convierten en otra cosa sin avisar.
    if (blocked || privateReply || viewOnce) toast(owed.some((a) => a.kind === 'answer') ? t('ask.firstAnswer', { name: nameOf((to ?? owed[0]!).authorId) }) : t('ask.firstConfirm'));
    else if (surprise.current.asked) { surprise.current.asked = null; toast(t('ask.isIt', { name: nameOf(to!.authorId) }), { label: t('ask.sendIt'), run: () => { if (!anonNow.current) void sendNow.current(); } }, 6000, boxKey); }
    else return false;
    setNudge((n) => n + 1);
    return true;
  };
  // Sin elegir (undefined) vale lo de siempre en este chat; `null` es «esta vez no».
  const [ask, setAsk] = useState<AskInput | null | undefined>(undefined);
  const kinds = askKinds(conv, d.me.id, (who) => personById(d, who)?.kind === 'human');
  const asking: AskInput | null = privateReply || viewOnce || anon || !kinds.length ? null : ask !== undefined ? ask : conv.alwaysAsk && !to ? { kind: conv.alwaysAsk, auto: true } : null;
  const askFor = (next: AskInput | null) => { setAsk(next); if (next) setViewOnce(false); input.current?.focus(); };
  useEffect(() => { onEmpty(empty); }, [empty]);
  // El rótulo «Borrador de gg» se va cuando la caja queda vacía (se envió o se borró).
  useEffect(() => { if (empty) setGgDraft(false); }, [empty]);
  useImperativeHandle(handle, () => ({
    // Elegir no es enviar: el texto cae en la caja como «Borrador de gg».
    useDraft: (x) => asNamed(() => {
      // Lo que ya estaba escrito no se pierde: se puede recuperar.
      const before = typed.current;
      if (before.trim() && before !== x) toast(t('ggs.replaced'), { label: t('common.undo'), run: () => { setText(before); setGgDraft(false); } }, 6500, boxKey);
      setText(x); setGgDraft(true); requestAnimationFrame(() => input.current?.focus());
    }),
  }), []);

  // En el teléfono caben hasta seis líneas y el resto se desplaza dentro del campo.
  // El alto se mide en una copia fuera de la vista: antes la caja se encogía y se estiraba en cada letra y el navegador
  // volvía a acomodar todos los mensajes (16 ms por tecla con 500). Ahora solo cambia cuando hay otra línea.
  const sizer = useRef<HTMLTextAreaElement>(null);
  const oneLine = useRef(0);
  useLayoutEffect(() => {
    const el = input.current, copy = sizer.current;
    if (!el || !copy) return;
    if (!el.style.height) oneLine.current = el.clientHeight;
    if (!text) { if (el.style.height) el.style.height = ''; el.scrollTop = 0; return; }
    const resize = () => {
      const view = window.visualViewport?.height ?? window.innerHeight;
      const mobile = matchMedia('(max-width: 860px) and (pointer: coarse)').matches;
      const cap = Math.max(72, mobile ? Math.min(152, Math.round(view * 0.42)) : Math.min(180, Math.round(view * 0.3)));
      copy.value = text;
      const full = copy.scrollHeight, height = `${Math.min(cap, full)}px`;
      if (el.style.height !== height) el.style.height = height;
      // Escribiendo al final, el renglón nuevo queda a la vista; editando en medio, no se mueve.
      if (full > cap && el.selectionStart === el.value.length && document.activeElement === el) el.scrollTop = full;
    };
    resize();
    // Otro ancho (ventana, panel de al lado) cambia dónde parten las líneas.
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(resize);
    ro?.observe(copy);
    window.visualViewport?.addEventListener('resize', resize);
    return () => { ro?.disconnect(); window.visualViewport?.removeEventListener('resize', resize); };
  }, [text, conv.canPost]);
  // La burbuja de gg sube con cada renglón y con cada aviso sobre la caja: nunca tapa un botón.
  const field = useRef<HTMLFieldSetElement>(null);
  useLayoutEffect(() => {
    const el = field.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const place = () => {
      // Con varios chats abiertos sigue a la caja donde se escribe.
      if (!el.contains(document.activeElement) && document.querySelectorAll('.composer').length > 1) return;
      const base = el.querySelector('.composer-box, .composer-off'), row = el.querySelector<HTMLElement>('.gg-compose-row');
      if (!base) return;
      const lines = input.current && oneLine.current ? Math.max(0, input.current.clientHeight - oneLine.current) : 0;
      const bars = Math.round(base.getBoundingClientRect().top - el.getBoundingClientRect().top - parseFloat(getComputedStyle(el).paddingTop) - (row?.offsetHeight ?? 0));
      // En el celular la burbuja va en el renglón de «Responder por mí»; con un aviso encima sube también ese renglón.
      liftBubble(bars > 1 ? bars + lines + (row && innerWidth <= 860 ? row.offsetHeight : 0) : lines);
    };
    const ro = new ResizeObserver(place);
    ro.observe(el);
    return () => { ro.disconnect(); liftBubble(0); };
  }, []);

  // Borrador local por conversación: sobrevive recargas y cambios de conversación, y se ve en la lista (drafts.ts).
  // Se guarda con un respiro (localStorage es síncrono y antes se escribía en cada tecla); al cambiar de chat,
  // desmontar u ocultar la página se guarda enseguida para no perder lo último.
  const draftPending = useRef<string | null>(null);
  const anonNow = useRef(anon); anonNow.current = anon;
  const writer = useRef(draftAccount()).current;
  const flushDraft = () => { const x = draftPending.current; draftPending.current = null; if (x !== null && draftAccount() === writer) (anonNow.current ? keepAnonDraft : saveDraft)(id, x); };
  useEffect(() => {
    draftPending.current = text;
    const timer = setTimeout(flushDraft, 400);
    return () => clearTimeout(timer);
  }, [text, anon]);
  useEffect(() => {
    window.addEventListener('pagehide', flushDraft);
    return () => { window.removeEventListener('pagehide', flushDraft); flushDraft(); };
  }, []);

  /** Cambia el texto y deja el cursor donde sigue la persona. */
  const put = (next: string, pos: number) => {
    setText(next); setCaret(pos);
    requestAnimationFrame(() => { input.current?.focus(); input.current?.setSelectionRange(pos, pos); });
  };
  // Un mensaje que otra parte dejó listo (recordar una reunión): va debajo de lo que ya había escrito.
  const typed = useRef(text); typed.current = text;
  /** Viene escrito para salir con mi nombre (y gg guarda su borrador así). En anónimo se pregunta antes, y lo que tenía empezado con el alias queda aparte. */
  const asNamed = (fill: () => void) => {
    if (!anonNow.current) fill();
    else askNamed('do', () => { keepAnonDraft(id, typed.current); typed.current = ''; goAs(false); fill(); });
  };
  useEffect(() => {
    const take = () => {
      const x = takePrefill(id);
      if (!x) return;
      const fill = () => {
        // Sin texto solo pide el cursor: lo que ya tenía escrito queda igual.
        const next = !x.text ? typed.current : typed.current.trim() ? `${typed.current.trimEnd()}\n${x.text}` : x.text;
        setTokens((ts) => [...ts, ...x.mentions]);
        // Recordar lo que falta contestar: se cita, y no se le vuelve a exigir a quien ya respondió.
        if (x.about) { setReplyTo(x.about); setAsk(null); }
        put(next, next.length);
      };
      asNamed(fill);
    };
    take();
    window.addEventListener('chaggu:prefill', take);
    return () => window.removeEventListener('chaggu:prefill', take);
  }, [id]);
  // Lo que iba a salir programado y no salió: arriba de lo que haya escrito después. En anónimo no cae aquí: era con mi nombre.
  useEffect(() => onGiveBack((where, x) => {
    if (where !== id || anonNow.current) return false;
    const next = joined(x.text, typed.current);
    setTokens((ts) => [...x.mentions, ...ts]);
    if (x.quote && !quoted.current) setReplyTo(x.quote);
    setAsk((now) => (now === undefined ? x.ask : now));
    put(next, next.length);
    return true;
  }), [id]);
  // ---------- Con mi nombre o en anónimo (AnonMode.tsx) ----------
  /** Lo que va saliendo con el alias (anon-mode.ts). Cuando el servidor lo recibe, la caja se vacía: también si la abrí de nuevo mientras salía. */
  const quoted = useRef(replyTo), topicNow = useRef(topic);
  quoted.current = replyTo; topicNow.current = topic;
  const going = useOutgoing(id, (x) => { setText((now) => unsent(now, x.text)); if (x.quote && quoted.current?.id === x.quote.id) setReplyTo(null); }, anon);
  const sendingAnon = anon && !!going?.busy;
  // Volví al chat y eso sigue saliendo, o no salió: también vuelve la cita con la que iba.
  useEffect(() => { if (anon && going?.quote && going.text === text && !replyTo) setReplyTo(going.quote); }, []);
  /** Con qué nombre está lista la caja. */
  const boxAs = useRef(anon);
  const goAs = (yes: boolean) => { boxAs.current = yes; setWritesAnon(id, yes); };
  /** Lo que solo sirve con mi nombre. */
  const onlyNamed = () => { setTokens([]); setRefTokens([]); setViewOnce(false); setAsk(undefined); setGgDraft(false); };
  useLayoutEffect(catchUpAnon, []);
  // Cambió por fuera de esta caja (lo prendí en otra pestaña, volví a lo que no salió): lo que hay escrito es del otro nombre y se queda con él.
  useLayoutEffect(() => {
    if (boxAs.current === anon) return;
    boxAs.current = anon;
    if (draftAccount() === writer) (anon ? saveDraft : keepAnonDraft)(id, text);
    const kept = anon ? anonDraft(id) : draftOf(id);
    setText(kept);
    if (!anon) return;
    onlyNamed();
    if (going?.quote && going.text === kept) setReplyTo(going.quote);
  }, [anon]);
  /**
   * Cambia con qué nombre sale lo que escriba. Lo que ya estaba en la caja se queda, y deja de ser un borrador del otro; arriba
   * vuelve lo que había dejado empezado con ese nombre. Lo que ya va saliendo con el alias se queda con el alias.
   */
  const speak = (yes: boolean) => {
    if (yes !== anon) {
      if (yes && (drafts.drafts.length || voice)) { toast(t('am.onlyText')); return; }
      if (yes && ggDraft) { toast(t('am.ggText'), undefined, 7000); return; }
      dropToast(boxKey);
      if (sendingAnon) keepAnonDraft(id, text);
      const before = yes ? anonDraft(id) : draftOf(id);
      setText(sendingAnon ? before : joined(before, text));
      if (yes) { saveDraft(id, ''); onlyNamed(); } else if (!sendingAnon) keepAnonDraft(id, '');
      goAs(yes);
    }
    requestAnimationFrame(() => input.current?.focus());
  };
  /** Por qué no salió lo que escribí. Se quita al seguir escribiendo. */
  const [note, setNote] = useState<AnonNote | null>(null);
  useEffect(() => setNote(null), [text, anon]);
  // Si me pausaron o faltan personas ya sale ahí mismo, al consultarlo.
  const failed = going?.error && going.text === text && !['anon_muted', 'anon_few_people'].includes((going.error as { code?: string }).code ?? '') ? { text: errorText(going.error) } : null;
  // Con qué alias salgo hoy. Cambia cada día: al volver a la pestaña se pregunta otra vez, para no mostrar el de ayer.
  useEffect(() => {
    if (!anon) return;
    const ask = () => { if (!document.hidden) void client.loadAnonMe(id).catch(() => {}); };
    ask();
    document.addEventListener('visibilitychange', ask);
    return () => document.removeEventListener('visibilitychange', ask);
  }, [id, anon]);
  /** Va directo, sin la cola de envíos: lo que espera ahí queda guardado en el dispositivo a mi nombre. Hasta que sale, el texto no se borra. */
  const sendAnon = async (sure = false) => {
    if (empty || sendingAnon) return;
    // Lo que lo impide ya está dicho encima de la caja. Si mientras tanto se quitó, sale de una.
    if (mode.why) {
      await client.loadAnonMe(id).catch(() => {});
      if (!conv.anonAllowed || aliasStopped(client.getState().anonMe[id]) || !anonNow.current) return;
    }
    // Sale lo que hay ahora en la caja: mientras preguntaba pude cambiar el texto, quitar la cita o pasar a otro tema.
    const raw = typed.current, body = emoticonAtEnd(raw).trim(), quote = quoted.current, topicId = topicNow.current?.id ?? null;
    if (!body) return;
    if (drafts.drafts.length || parseGifCommand(body) !== null) return setNote({ text: t('am.onlyText') });
    if (body.length > LONG_TEXT_LIMIT) return setNote({ text: t('am.long', { n: LONG_TEXT_LIMIT.toLocaleString(locale()) }) });
    const leak = leakIn(body, d.me.name);
    if (leak === 'contact') return setNote({ text: t('anon.leakContact') });
    if (leak && !sure) return setNote({ text: t(leak === 'link' ? 'anon.leakLink' : 'anon.leakName'), sure: true });
    setNote(null);
    onSending();
    // Es el mismo mensaje aunque cambie de tema o de cita: pudo salir y perderse la respuesta, y no puede salir dos veces.
    try { await sendOnce(id, { what: body, text: raw, quote }, (key) => client.sendAnon(id, body, quote?.id ?? null, key, topicId)); }
    catch (e) {
      await client.loadAnonMe(id).catch(() => {});
      // El motivo va encima de la caja. Si ya no se ve, porque me fui o pasé a mi nombre, lo dice un aviso, sin repetir lo escrito.
      if (!told(id) && draftAccount() === writer) toast(t('am.lost', { why: errorText(e) }), { label: t('am.lostGo'), run: () => { if (draftAccount() !== writer) return; setWritesAnon(id, true); navigate(`/c/${id}`); } }, 12_000, `am-lost:${id}`);
    }
    finally { requestAnimationFrame(() => input.current?.focus()); }
  };
  const refPicker = useRefPicker({
    text: anon ? '' : text, caret, exclude: id,
    onPick: (range, token) => {
      const insert = `#${token.label} `;
      put(text.slice(0, range.start) + insert + text.slice(range.end), range.start + insert.length);
      setRefTokens((ts) => [...ts.filter((x) => !(x.conversationId === token.conversationId && x.label === token.label)), token]);
    },
  });
  // En anónimo no hay menciones: el aviso «Zorro Azul te mencionó» no dice nada y nombrar a alguien sin dar la cara, sí.
  const picker = useMentionPicker({
    conv, text: anon ? '' : text, caret, messages,
    onPick: (range, token) => {
      const insert = `@${token.label} `;
      put(text.slice(0, range.start) + insert + text.slice(range.end), range.start + insert.length);
      setTokens((ts) => [...ts.filter((x) => !(x.userId === token.userId && x.label === token.label)), token]);
    },
    onAddPerson: (p) => void client.addMembers(id, [p.id], 'now').then(() => toast(t('toast.sent'))).catch((e) => toast(errorText(e))),
    onAskSide,
  });
  // «:» en el compositor: lista de emojis (Enter o Tab lo inserta).
  const emoji = useEmojiAutocomplete({ text, caret, onPick: (range, e) => put(text.slice(0, range.start) + e + text.slice(range.end), range.start + e.length) });
  const insertEmoji = (e: string) => {
    const el = input.current;
    const a = el?.selectionStart ?? text.length, b = el?.selectionEnd ?? text.length;
    put(text.slice(0, a) + e + text.slice(b), a + e.length);
  };

  /** GIF o meme elegido en el selector (Gifs.tsx): sale como un mensaje con la imagen adjunta y la atribución. */
  const sendMedia = (attachment: AttachmentDTO, body: string) => {
    if (!conv.canPost || privateReply) return;
    // Pasé a anónimo con el selector abierto: una imagen sale siempre con mi nombre.
    if (anonNow.current) return setNote({ text: t('am.onlyText') });
    if (viewOnce && !viewOnceAllowed([attachment])) { toast(t('once.onlyMedia')); return; }
    if (held()) return;
    onSending();
    void client.send(id, body, to?.messageId ?? replyTo?.id ?? null, null, { attachments: [attachment], topicId: topic?.id ?? null, viewOnce, ask });
    setReplyTo(null);
    setViewOnce(false);
    setAsk(undefined);
    input.current?.focus();
  };
  const send = async (asked: AskInput | null | undefined = ask) => {
    if (anon) return sendAnon();
    // «:)» al final, enviado con Enter (sin espacio después), también sale como 🙂.
    const msg = emoticonAtEnd(text);
    if (longSending) return;
    // «/gif gato»: abre el selector con esa búsqueda en vez de enviar el texto.
    const gifQuery = drafts.drafts.length || privateReply ? null : parseGifCommand(msg);
    if (gifQuery !== null) { setText(''); openGifPicker({ conversationId: id, query: gifQuery, onSend: sendMedia }); return; }
    const body = msg.trim();
    if (drafts.busy) { toast(t('att.uploading')); return; }
    if ((body || drafts.ready.length) && conv.canPost && held()) return;
    let attachments = drafts.ready;
    let outgoingText = msg;
    if (msg.length > LONG_TEXT_LIMIT) {
      if (attachments.length >= 10 || viewOnce) { toast(en ? 'Remove an attachment or turn off view once before sending long text.' : 'Quita un adjunto o desactiva una sola vista para enviar texto largo.'); return; }
      try {
        const file = textFile(msg); setLongSending(true);
        const attachment = await client.uploadAttachment(id, file, file.name);
        attachments = [...attachments, attachment]; outgoingText = en ? 'Full message attached' : 'Mensaje completo adjunto';
      } catch (e) { toast(errorText(e)); return; } finally { setLongSending(false); }
    }
    if ((!body && !attachments.length) || !conv.canPost) return;
    const once = viewOnce && !privateReply;
    if (once && !viewOnceAllowed(attachments)) { toast(t('once.onlyMedia')); return; }
    onSending();
    if (privateReply) {
      // «Responder en privado»: el directo lleva la referencia al mensaje original (el servidor pone la cita).
      const author = authorOf(d, privateReply)?.name ?? null;
      void client.send(id, outgoingText.trim(), null, { source: 'tiecoms', author, sentAt: privateReply.createdAt, fromConversationId: privateReply.conversationId, messageId: privateReply.id }, { attachments, ask: null });
    } else void client.send(id, outgoingText, to?.messageId ?? replyTo?.id ?? null, null, { attachments, ask: asked, mentions: once || outgoingText !== msg ? [] : mentionsFor(msg, tokens), topicId: topic?.id ?? null, refs: once || outgoingText !== msg ? [] : refsFor(msg, refTokens), viewOnce: once });
    drafts.clear();
    setTokens([]);
    setRefTokens([]);
    setViewOnce(false);
    setAsk(undefined);
    setText('');
    setReplyTo(null);
    setPrivateReply(null);
    input.current?.focus();
  };
  const sendNow = useRef(send); sendNow.current = send;
  /** Programar: sale solo a la hora elegida. Solo texto (con menciones, respuesta y lo que pide); los adjuntos se envían al momento. */
  const canSchedule = !empty && !anon && !drafts.drafts.length && !privateReply && !viewOnce && !owed.length;
  const schedule = (when: Date) => {
    const lead = text.length - text.trimStart().length;
    const body = text.trim();
    const mentions = mentionsFor(text, tokens)?.map((m) => ({ ...m, start: m.start - lead })).filter((m) => m.start >= 0 && m.start + m.length <= body.length);
    const back = (why?: string) => { if (draftAccount() === writer) backToBox(id, title, { text, mentions: tokens, quote: replyTo, ask }, why); };
    // Pide lo que dice la barra de encima, también si es lo de siempre: el servidor no lo agrega por su cuenta.
    client.scheduleMessage(id, { body, sendAt: when.toISOString(), mentions, replyTo: replyTo?.id ?? null, ask: asking })
      // Vuelve cuando de verdad se canceló: si no, saldría solo a su hora y además estaría en la caja.
      .then((x) => toast(`🕒 ${t('sched.done', { when: whenLabel(x.sendAt) })}`, { label: t('issue.undo'), run: () => void client.cancelScheduled(x.id).then(() => back(), (e) => toast(errorText(e))) }, 5000))
      .catch((e) => back(errorText(e)));
    setTokens([]);
    setText('');
    setReplyTo(null);
    setAsk(undefined);
    input.current?.focus();
  };
  const insertFormat = (kind: 'bold' | 'list' | 'code') => {
    const el = input.current; if (!el) return;
    const start = el.selectionStart, end = el.selectionEnd, selectedText = text.slice(start, end);
    const prefix = kind === 'bold' ? '**' : kind === 'code' ? `${start && text[start - 1] !== '\n' ? '\n' : ''}\x60\x60\x60text\n` : `${start && text[start - 1] !== '\n' ? '\n' : ''}- `;
    const suffix = kind === 'bold' ? '**' : kind === 'code' ? '\n\x60\x60\x60\n' : '';
    const content = kind === 'list' ? selectedText.replace(/\n/g, '\n- ') : selectedText;
    setText(text.slice(0, start) + prefix + content + suffix + text.slice(end));
    requestAnimationFrame(() => { if (!input.current) return; input.current.focus(); input.current.setSelectionRange(start + prefix.length, start + prefix.length + content.length); });
  };
  const toggleOnce = () => { const next = !viewOnce; setViewOnce(next); if (next) setAsk(undefined); toast(next ? t('once.on') : t('once.off')); input.current?.focus(); };

  const askLabel = (kind: 'receipt' | 'answer') => t(kind === 'answer' ? 'ask.answer' : conv.kind === 'direct' ? 'ask.receiptOne' : 'ask.receipt');
  /** Clic derecho (o mantener) sobre enviar: pedir algo con este mensaje, o programarlo. */
  const sendMenu = (): MenuItem[] => [
    ...(!privateReply && !viewOnce && !owed.length ? kinds.map((kind): MenuItem => ({ label: t(kind === 'answer' ? 'ask.sendAnswer' : 'ask.sendReceipt'), icon: kind === 'receipt' ? '✔✔' : '↩', onSelect: () => void send({ kind }) })) : []),
    ...(canSchedule ? [...(kinds.length ? [{ divider: true } as MenuItem] : []), ...scheduleMenu(schedule, t('sched.menuTitle'))] : []),
  ];

  /** Todo lo que se puede agregar a un mensaje, en un solo sitio y agrupado por lo que uno quiere hacer. */
  const plusMenu = (): MenuItem[] => [
    { label: t('att.fromPhotos'), icon: '🖼', onSelect: () => pickFiles('media', drafts.add) },
    { label: t('att.fromFiles'), icon: '📎', onSelect: () => pickFiles('any', drafts.add) },
    ...(!privateReply ? [{ label: t('gif.button'), icon: '🎞', onSelect: () => openGifPicker({ conversationId: id, onSend: sendMedia }) }] : []),
    ...(!privateReply && !owed.length && kinds.length ? [
      { label: t('poll.new'), icon: '📊', onSelect: () => openNewPoll({ canAsk: true, people: conv.memberIds.filter((x) => personById(d, x)?.kind === 'human').length, onSend: (poll, must) => { onSending(); void client.send(id, '', null, null, { poll, ask: must ?? null, topicId: topic?.id ?? null }); } }) },
      { divider: true },
      ...kinds.map((kind) => ({ label: askLabel(kind), icon: kind === 'receipt' ? '✔✔' : '↩', hint: asking?.kind === kind ? '✓' : undefined, onSelect: () => askFor(asking?.kind === kind ? null : { kind }) })),
    ] as MenuItem[] : []),
    { divider: true },
    {
      label: t('composer.format'), icon: 'Aa', items: [
        { label: t('composer.bold'), icon: 'B', hint: '⌘B', onSelect: () => insertFormat('bold') },
        { label: t('composer.list'), icon: '•', onSelect: () => insertFormat('list') },
        { label: t('composer.code'), icon: '</>', onSelect: () => insertFormat('code') },
      ],
    },
    ...(!privateReply && !owed.length ? [{ label: viewOnce ? t('once.turnOff') : t('once.toggle'), icon: '①', onSelect: toggleOnce }] : []),
    { label: t('sched.menuTitle'), icon: '🕒', disabled: !canSchedule, hint: canSchedule ? undefined : t('composer.writeFirst'), ...(canSchedule ? { items: scheduleMenu(schedule) } : {}) },
    { divider: true },
    { label: t('meet.nowTitle'), icon: '📹', onSelect: () => openDialog((close) => <MeetingDialog conversationId={id} onClose={close} />) },
    { label: t('meet.laterTitle'), icon: '🔗', onSelect: () => openDialog((close) => <MeetingDialog conversationId={id} scheduled onClose={close} />) },
    { label: t('bar.newEvent'), icon: '📅', onSelect: () => newEvent({ conversationId: id }) },
    ...(canOpenIssues ? [{ label: t('bar.newIssue'), icon: '◆', onSelect: onNewIssue }] : []),
    ...(conv.sideIssueId ? [{ label: t('task.addHere'), icon: '☑', onSelect: () => openDialog((close) => <TasksDialog parentId={conv.sideIssueId!} conversationId={id} onClose={close} />) }] : []),
    { divider: true },
    { label: t('imp.action'), icon: '⤓', onSelect: () => openDialog((close) => <BringDialog conversationId={id} onClose={close} />) },
    ...(canMail(d) ? [{ label: t('mail.fromChat'), icon: '✉', onSelect: () => openDialog((close) => <MailPickDialog conversationId={id} onClose={close} />) }] : []),
    ...(d.features?.mail ? [{ label: t('wa.fromChat'), icon: '✆', onSelect: () => navigate('/whatsapp') }] : []),
  ];

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (emoji.onKeyDown(e)) return;
    if (picker.onKeyDown(e)) return;
    if (refPicker.onKeyDown(e)) return;
    if (e.key === 'Backspace' && refTokens.length) {
      const el = e.currentTarget;
      if (el.selectionStart === el.selectionEnd) {
        const r = backspaceRef(text, el.selectionStart, refTokens);
        if (r) { e.preventDefault(); setText(r.text); setCaret(r.caret); requestAnimationFrame(() => el.setSelectionRange(r.caret, r.caret)); return; }
      }
    }
    if (e.key === 'Backspace' && tokens.length) {
      const el = e.currentTarget;
      if (el.selectionStart === el.selectionEnd) {
        const r = backspaceToken(text, el.selectionStart, tokens);
        if (r) { e.preventDefault(); setText(r.text); setCaret(r.caret); requestAnimationFrame(() => el.setSelectionRange(r.caret, r.caret)); return; }
      }
    }
    // ⌘B / ⌘I / ⌘⇧X envuelven la selección en *negrilla*, _cursiva_ o ~tachado~ (sin menciones de por medio).
    const wrap = (e.metaKey || e.ctrlKey) && !e.altKey ? ({ b: '*', i: '_', x: e.shiftKey ? '~' : '' } as Record<string, string>)[e.key.toLowerCase()] : '';
    if (wrap && !tokens.length && !refTokens.length) {
      const el = e.currentTarget; const a = el.selectionStart, b = el.selectionEnd;
      e.preventDefault();
      const next = `${text.slice(0, a)}${wrap}${text.slice(a, b)}${wrap}${text.slice(b)}`;
      setText(next); requestAnimationFrame(() => el.setSelectionRange(a + 1, b + 1));
      return;
    }
    // Enter envía en escritorio; en móvil el teclado inserta salto de línea y se usa el botón.
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && window.matchMedia('(pointer: fine)').matches) { e.preventDefault(); void send(); }
    if (e.key === 'Escape' && replyTo) setReplyTo(null);
    if (e.key === 'Escape' && privateReply) setPrivateReply(null);
    // Flecha arriba con el campo vacío: editar mi último mensaje (como en Slack).
    if (e.key === 'ArrowUp' && !text && !e.altKey) { e.preventDefault(); onEditLast(); }
  };

  const others = conv.memberIds.filter((m) => m !== d.me.id);
  const placeholder = anon ? (mode.alias ? t('am.placeholder', { name: mode.name }) : t('am.wait')) : isSide ? (others.length === 1 ? t('side.placeholder', { name: personById(d, others[0])?.name.split(' ')[0] ?? '' }) : t('side.placeholderMany'))
    : answering ? t('ask.placeholder', { name: nameOf(to!.authorId) }) : topic || inGeneral ? t('topic.placeholder', { name: topic?.name ?? t('topic.general') }) : t('chat.placeholder', { name: title });
  // gg contesta el mensaje que estás respondiendo; si no elegiste ninguno, el último que te escribieron.
  const chosen = replyTo && replyTo.authorId !== d.me.id ? replyTo : answering ? messages.find((m) => m.id === answering) ?? null : null;
  const answerTo = chosen ?? (lastText && lastText.authorId !== d.me.id ? lastText : null);
  const fromOther = !!answerTo;
  const canTalk = empty && !anon && !drafts.drafts.length && !privateReply;
  return (
    <fieldset className="composer" ref={field} disabled={longSending}>
      {privateReply && (
        <div className="reply-bar is-private">
          <span className="grow ellipsis"><b>✉ {t('preply.bar', { name: authorOf(d, privateReply)?.name ?? '' })}</b> · {excerpt(cardQuote(privateReply) ?? privateReply.displayBody ?? privateReply.body, 100)}</span>
          <button className="icon-btn" aria-label={t('preply.cancel')} onClick={() => setPrivateReply(null)}>×</button>
        </div>
      )}
      <OwedBar d={d} conv={conv} to={to} nudge={nudge} onJump={onJump} />
      {replyTo && (anon || !answering) && (
        <div className="reply-bar">
          <span className="grow ellipsis"><b>{t('reply.to', { name: authorOf(d, replyTo)?.name ?? '' })}</b> · {excerpt(cardQuote(replyTo) ?? oneLinePoll(replyTo.displayBody ?? replyTo.body), 100)}</span>
          <button className="icon-btn" aria-label={t('reply.cancel')} onClick={() => setReplyTo(null)}>×</button>
        </div>
      )}
      {ggDm && <GgConsentBanner />}
      <LeftNotice conv={conv} onPeople={(org) => navigate(peoplePath(`org:${org}`))} />
      {conv.canPost && <SleepNotice conv={conv} typing={!empty} onSchedule={canSchedule ? schedule : undefined} />}
      {conv.sideIssueId && <SideIssueStrip sideId={id} issueId={conv.sideIssueId} onOpen={onOpenIssue} />}
      {conv.canPost && <ScheduledStrip conversationId={id} />}
      {conv.canPost ? (
        <>
        {!embedded && !ggDm && !anon && (ggDraft || fromOther || (gg.used && !gg.shown)) && (
          <div className="row gg-compose-row">
            {ggDraft && !empty && <span className="tag gg-draft-tag">✨ {t('ggs.draftLabel')}</span>}
            <span className="grow" />
            {gg.used && !gg.shown && <button className="link-btn small" onClick={gg.open}>{t('ggs.continue')}</button>}
            {answerTo && <ReplyForMe source={gg.source} host={gg.host} to={{ id: answerTo.id, author: authorShort(d, answerTo), text: excerpt(cardQuote(answerTo) ?? answerTo.displayBody ?? answerTo.body, 90), chosen: !!chosen }} />}
          </div>
        )}
        {!anon && text.length > LONG_TEXT_LIMIT && <div className="small muted" role="status">{en ? 'Long text will be sent as a UTF-8 file, preserving the complete content.' : 'El texto largo se enviará como archivo UTF-8 conservando todo el contenido.'}</div>}
        <DraftTray drafts={drafts.drafts} onRemove={drafts.remove} onRetry={drafts.retry} />
        {asking && <AskBar d={d} conv={conv} ask={asking} always={!!asking.auto} kinds={kinds} onChange={askFor} />}
        {anon && <AnonBar mode={mode} note={note ?? failed} onName={() => speak(false)} onSend={() => void sendAnon(true)} />}
        {/* Un hilo lo lee la misma gente del grupo, y aquí no se puede escoger alias. */}
        {!anon && conv.parentId && <NamedHere id={comesFrom(conv)} />}
        <div className={`composer-box ${anon ? 'is-anon' : answering ? 'is-answer' : ''}`} style={anon && mode.alias ? { '--al': mode.alias.color } as CSSProperties : undefined}>
          {mode.offer && <WhoButton d={d} conv={conv} mode={mode} onPick={speak} />}
          {!anon && <button type="button" className="bring-btn composer-plus" title={t('bar.plus')} aria-label={t('bar.plus')} aria-haspopup="menu" onClick={(e) => openMenuAbove(e.currentTarget, plusMenu())}><Icon name="plus" size={20} /></button>}
          {/* Encendida se ve y se apaga aquí; para encenderla, ＋. */}
          {viewOnce && !anon && !privateReply && <button type="button" className="bring-btn once-btn is-on" aria-pressed title={t('once.on')} aria-label={t('once.toggle')} onClick={toggleOnce}><span className="once-ico" aria-hidden>1</span></button>}
          <div className="mention-wrap">
          {picker.view}
          {refPicker.view}
          {emoji.view}
          <MentionMirror text={text} tokens={tokens} taRef={input} refRanges={refsFor(text, refTokens)} />
          <textarea data-kept={anon ? undefined : ''}
            ref={input} rows={1} value={text} placeholder={placeholder} aria-label={anon ? placeholder : t('common.message')} readOnly={sendingAnon}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
            onChange={(e) => {
              const el = e.target, r = emoticonAfterTyping(text, el.value, el.selectionStart);
              if (r) { setText(r.text); setCaret(r.caret); requestAnimationFrame(() => el.setSelectionRange(r.caret, r.caret)); }
              else { setText(el.value); setCaret(el.selectionStart); }
              // «… está escribiendo» diría quién es.
              if (!anon) client.typing(id);
            }}
            onKeyDown={onKey} enterKeyHint="send"
            onPaste={(e) => {
              const files = clipboardFiles(e.clipboardData);
              if (files.length) { e.preventDefault(); if (anon) setNote({ text: t('am.onlyText') }); else drafts.add(files); return; }
              // Lo copiado de Word, Docs, Outlook o una página conserva negrillas, cursivas, listas y código.
              const rich = formattedPaste(e.clipboardData);
              if (rich) { e.preventDefault(); insertAtCaret(e.currentTarget, rich, (next, pos) => { setText(next); setCaret(pos); }); }
            }}
          />
          <textarea ref={sizer} className="composer-sizer" rows={1} aria-hidden tabIndex={-1} readOnly />
          </div>
          <button type="button" className="bring-btn composer-emoji" title={t('react.insert')} aria-label={t('react.insert')} onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); openEmojiPicker(r.left, r.top - 8, insertEmoji); }}><Icon name="smile" size={20} /></button>
          {/* Con el compositor vacío, el micrófono: mantener pulsado graba una nota de voz. Con una nota a medias se queda aunque la caja cambie. */}
          {(canTalk || voice)
            // Con un «Recibido» pendiente no se graba para nada: primero el toque. Si llega mientras grabo, la nota espera. En anónimo no sale: lleva mi voz.
            && <VoiceRecorder conversationId={id} viewOnce={viewOnce} replyTo={to?.messageId ?? replyTo?.id} ask={ask} held={anon ? () => toast(t('am.onlyText')) : blocked || (viewOnce && owed.length > 0) ? held : undefined}
                answers={answering && !viewOnce ? { id: answering, name: nameOf(to!.authorId) } : null} owed={anon ? <p className="am-named" role="alert">{t('am.onlyText')}</p> : owed.length ? <OwedBar d={d} conv={conv} to={to} nudge={0} onJump={onJump} /> : null}
                onBusy={setVoice} onSent={() => { onSending(); setReplyTo(null); setViewOnce(false); setAsk(undefined); }} />}
          {!canTalk
            && <button className="send" onClick={() => void send()} disabled={(empty && !drafts.ready.length) || drafts.busy || longSending || sendingAnon} aria-label={t('chat.send')} title={!anon && (canSchedule || kinds.length) ? t('composer.sendHint') : undefined}
                {...(!anon && (canSchedule || kinds.length) ? menuProps(sendMenu) : {})}><Icon name="send" size={20} /></button>}
        </div>
        </>
      ) : <div className="hint composer-off">{t('chat.readOnly')}</div>}
    </fieldset>
  );
}
