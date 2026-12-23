import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import type { AttachmentDTO, ConversationDTO, MessageDTO, PersonDTO } from '@tiecoms/contracts';
import { client, useClient } from '../app-client.ts';
import { openDialog } from '../actions.tsx';
import { backspaceRef, refsFor, viewOnceAllowed, type RefToken } from '../chat17.ts';
import { clipboardFiles } from '../file-drop.ts';
import { parseGifCommand } from '../gifs.ts';
import { errorText, locale, t } from '../i18n.ts';
import { menuProps, openMenuAt, toast, type MenuItem } from '../menu.tsx';
import { emoticonAfterTyping, emoticonAtEnd, formattedPaste, insertAtCaret } from '../paste-format.ts';
import { LONG_TEXT_LIMIT, textFile } from '../rich-text.ts';
import { navigate } from '../router.ts';
import { personById } from '../ui.tsx';
import { GgConsentBanner } from './Assistant.tsx';
import { DraftTray, pickFiles, type useDrafts } from './Attachments.tsx';
import { BringDialog, MailPickDialog, MeetingDialog, SideIssueStrip, TasksDialog, newEvent, openGifPicker } from '../later.tsx';
import { useRefPicker } from './Chat17.tsx';
import { ReplyForMe, type GgHost } from './GgSide.tsx';
import { cardQuote } from '../mail-bits.tsx';
import { MentionMirror, backspaceToken, mentionsFor, useMentionPicker, type MentionToken } from './Mentions.tsx';
import { openEmojiPicker, useEmojiAutocomplete } from './Reactions.tsx';
import { ScheduledStrip, scheduleMenu, whenLabel } from './Scheduled.tsx';
import { SleepNotice } from './Sleep.tsx';
import { VoiceRecorder } from './Voice.tsx';
import { draftKey, saveDraft, takePrefill } from '../drafts.ts';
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
  messages: MessageDTO[]; lastText: MessageDTO | null;
  drafts: ReturnType<typeof useDrafts>; longSending: boolean; setLongSending: (on: boolean) => void;
  replyTo: MessageDTO | null; setReplyTo: (m: MessageDTO | null) => void;
  privateReply: MessageDTO | null; setPrivateReply: (m: MessageDTO | null) => void;
  gg: { source: string; host: GgHost; used: boolean; shown: boolean; open: () => void };
  /** Justo antes de enviar: el chat baja al final. */
  onSending: () => void;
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
export function Composer({ conv, title, input, handle, embedded, isSide, ggDm, canOpenIssues, topic, messages, lastText, drafts, longSending, setLongSending, replyTo, setReplyTo, privateReply, setPrivateReply, gg, onSending, onEmpty, onEditLast, onNewIssue, onOpenIssue, onAskSide }: ComposerProps) {
  const d = useClient((s) => s.data)!;
  const id = conv.id;
  const en = locale().startsWith('en');
  const [text, setText] = useState(() => { try { return localStorage.getItem(draftKey(id)) ?? ''; } catch { return ''; } });
  const [caret, setCaret] = useState(0);
  // Menciones: tokens «@Nombre» del compositor y lista que aparece al escribir «@».
  const [tokens, setTokens] = useState<MentionToken[]>([]);
  // Tanda 1.7: #grupos del compositor y «una sola vista» para el próximo mensaje.
  const [refTokens, setRefTokens] = useState<RefToken[]>([]);
  const [viewOnce, setViewOnce] = useState(false);
  const [ggDraft, setGgDraft] = useState(false);
  const empty = !text.trim();
  useEffect(() => { onEmpty(empty); }, [empty]);
  // El rótulo «Borrador de gg» se va cuando la caja queda vacía (se envió o se borró).
  useEffect(() => { if (empty) setGgDraft(false); }, [empty]);
  useImperativeHandle(handle, () => ({
    // Elegir no es enviar: el texto cae en la caja como «Borrador de gg».
    useDraft: (x) => {
      // Lo que ya estaba escrito no se pierde: se puede recuperar.
      const before = input.current?.value ?? '';
      if (before.trim() && before !== x) toast(t('ggs.replaced'), { label: t('common.undo'), run: () => { setText(before); setGgDraft(false); } }, 6500);
      setText(x); setGgDraft(true); requestAnimationFrame(() => input.current?.focus());
    },
  }), []);

  // En el teléfono caben hasta seis líneas y el resto se desplaza dentro del campo.
  // El alto se mide en una copia fuera de la vista: antes la caja se encogía y se estiraba en cada letra y el navegador
  // volvía a acomodar todos los mensajes (16 ms por tecla con 500). Ahora solo cambia cuando hay otra línea.
  const sizer = useRef<HTMLTextAreaElement>(null);
  const oneLine = useRef(0);
  useLayoutEffect(() => {
    const el = input.current, copy = sizer.current;
    if (!el || !copy) return;
    // Con varios chats abiertos la burbuja sigue a la caja donde se escribe.
    const lift = (px: number) => { if (document.activeElement === el || document.querySelectorAll('.composer').length < 2) liftBubble(Math.max(0, px)); };
    if (!el.style.height) oneLine.current = el.clientHeight;
    if (!text) { if (el.style.height) el.style.height = ''; el.scrollTop = 0; lift(0); return; }
    const resize = () => {
      const view = window.visualViewport?.height ?? window.innerHeight;
      const mobile = matchMedia('(max-width: 860px) and (pointer: coarse)').matches;
      const cap = Math.max(72, mobile ? Math.min(152, Math.round(view * 0.42)) : Math.min(180, Math.round(view * 0.3)));
      copy.value = text;
      const full = copy.scrollHeight, height = `${Math.min(cap, full)}px`;
      if (el.style.height !== height) { el.style.height = height; lift(Math.min(cap, full) - oneLine.current); }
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
  useEffect(() => () => liftBubble(0), []);

  // Borrador local por conversación: sobrevive recargas y cambios de conversación, y se ve en la lista (drafts.ts).
  // Se guarda con un respiro (localStorage es síncrono y antes se escribía en cada tecla); al cambiar de chat,
  // desmontar u ocultar la página se guarda enseguida para no perder lo último.
  const draftPending = useRef<string | null>(null);
  const flushDraft = () => { const x = draftPending.current; draftPending.current = null; if (x !== null) saveDraft(id, x); };
  useEffect(() => {
    draftPending.current = text;
    const timer = setTimeout(flushDraft, 400);
    return () => clearTimeout(timer);
  }, [text]);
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
  useEffect(() => {
    const take = () => {
      const x = takePrefill(id);
      if (!x) return;
      const next = typed.current.trim() ? `${typed.current.trimEnd()}\n${x.text}` : x.text;
      setTokens((ts) => [...ts, ...x.mentions]);
      put(next, next.length);
    };
    take();
    window.addEventListener('chaggu:prefill', take);
    return () => window.removeEventListener('chaggu:prefill', take);
  }, [id]);
  const refPicker = useRefPicker({
    text, caret, exclude: id,
    onPick: (range, token) => {
      const insert = `#${token.label} `;
      put(text.slice(0, range.start) + insert + text.slice(range.end), range.start + insert.length);
      setRefTokens((ts) => [...ts.filter((x) => !(x.conversationId === token.conversationId && x.label === token.label)), token]);
    },
  });
  const picker = useMentionPicker({
    conv, text, caret, messages,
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
    if (viewOnce && !viewOnceAllowed([attachment])) { toast(t('once.onlyMedia')); return; }
    onSending();
    void client.send(id, body, replyTo?.id ?? null, null, { attachments: [attachment], topicId: topic?.id ?? null, viewOnce });
    setReplyTo(null);
    setViewOnce(false);
    input.current?.focus();
  };
  const send = async () => {
    // «:)» al final, enviado con Enter (sin espacio después), también sale como 🙂.
    const msg = emoticonAtEnd(text);
    if (longSending) return;
    // «/gif gato»: abre el selector con esa búsqueda en vez de enviar el texto.
    const gifQuery = drafts.drafts.length || privateReply ? null : parseGifCommand(msg);
    if (gifQuery !== null) { setText(''); openGifPicker({ conversationId: id, query: gifQuery, onSend: sendMedia }); return; }
    const body = msg.trim();
    if (drafts.busy) { toast(t('att.uploading')); return; }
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
      const author = personById(d, privateReply.authorId)?.name ?? null;
      void client.send(id, outgoingText.trim(), null, { source: 'tiecoms', author, sentAt: privateReply.createdAt, fromConversationId: privateReply.conversationId, messageId: privateReply.id }, { attachments });
    } else void client.send(id, outgoingText, replyTo?.id ?? null, null, { attachments, mentions: once || outgoingText !== msg ? [] : mentionsFor(msg, tokens), topicId: topic?.id ?? null, refs: once || outgoingText !== msg ? [] : refsFor(msg, refTokens), viewOnce: once });
    drafts.clear();
    setTokens([]);
    setRefTokens([]);
    setViewOnce(false);
    setText('');
    setReplyTo(null);
    setPrivateReply(null);
    input.current?.focus();
  };
  /** Programar: sale solo a la hora elegida. Solo texto (con menciones y respuesta); los adjuntos se envían al momento. */
  const canSchedule = !empty && !drafts.drafts.length && !privateReply && !viewOnce;
  const schedule = (when: Date) => {
    const lead = text.length - text.trimStart().length;
    const body = text.trim();
    const mentions = mentionsFor(text, tokens)?.map((m) => ({ ...m, start: m.start - lead })).filter((m) => m.start >= 0 && m.start + m.length <= body.length);
    const saved = { text, tokens, replyTo };
    client.scheduleMessage(id, { body, sendAt: when.toISOString(), mentions, replyTo: replyTo?.id ?? null })
      .then((x) => toast(`🕒 ${t('sched.done', { when: whenLabel(x.sendAt) })}`, {
        label: t('issue.undo'),
        run: () => { void client.cancelScheduled(x.id).catch(() => {}); setText(saved.text); setTokens(saved.tokens); setReplyTo(saved.replyTo); },
      }, 5000))
      .catch((e) => { toast(errorText(e)); setText(saved.text); setTokens(saved.tokens); });
    setTokens([]);
    setText('');
    setReplyTo(null);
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
  const toggleOnce = () => { const next = !viewOnce; setViewOnce(next); toast(next ? t('once.on') : t('once.off')); input.current?.focus(); };

  /** Todo lo que se puede agregar a un mensaje, en un solo sitio y agrupado por lo que uno quiere hacer. */
  const plusMenu = (): MenuItem[] => [
    { label: t('att.fromPhotos'), icon: '🖼', onSelect: () => pickFiles('media', drafts.add) },
    { label: t('att.fromFiles'), icon: '📎', onSelect: () => pickFiles('any', drafts.add) },
    ...(!privateReply ? [{ label: t('gif.button'), icon: '🎞', onSelect: () => openGifPicker({ conversationId: id, onSend: sendMedia }) }] : []),
    { divider: true },
    {
      label: t('composer.format'), icon: 'Aa', items: [
        { label: t('composer.bold'), icon: 'B', hint: '⌘B', onSelect: () => insertFormat('bold') },
        { label: t('composer.list'), icon: '•', onSelect: () => insertFormat('list') },
        { label: t('composer.code'), icon: '</>', onSelect: () => insertFormat('code') },
      ],
    },
    ...(!privateReply ? [{ label: viewOnce ? t('once.turnOff') : t('once.toggle'), icon: '①', onSelect: toggleOnce }] : []),
    { label: t('sched.menuTitle'), icon: '🕒', disabled: !canSchedule, hint: canSchedule ? undefined : t('composer.writeFirst'), ...(canSchedule ? { items: scheduleMenu(schedule) } : {}) },
    { divider: true },
    { label: t('meet.nowTitle'), icon: '📹', onSelect: () => openDialog((close) => <MeetingDialog conversationId={id} onClose={close} />) },
    { label: t('meet.laterTitle'), icon: '🔗', onSelect: () => openDialog((close) => <MeetingDialog conversationId={id} scheduled onClose={close} />) },
    { label: t('bar.newEvent'), icon: '📅', onSelect: () => newEvent({ conversationId: id }) },
    ...(canOpenIssues ? [{ label: t('bar.newIssue'), icon: '◆', onSelect: onNewIssue }] : []),
    ...(conv.sideIssueId ? [{ label: t('task.addHere'), icon: '☑', onSelect: () => openDialog((close) => <TasksDialog parentId={conv.sideIssueId!} conversationId={id} onClose={close} />) }] : []),
    { divider: true },
    { label: t('imp.action'), icon: '⤓', onSelect: () => openDialog((close) => <BringDialog conversationId={id} onClose={close} />) },
    ...(d.features?.mail ? [{ label: t('mail.fromChat'), icon: '✉', onSelect: () => openDialog((close) => <MailPickDialog conversationId={id} onClose={close} />) }, { label: t('wa.fromChat'), icon: '✆', onSelect: () => navigate('/whatsapp') }] : []),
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
  const placeholder = isSide ? (others.length === 1 ? t('side.placeholder', { name: personById(d, others[0])?.name.split(' ')[0] ?? '' }) : t('side.placeholderMany'))
    : topic ? t('topic.placeholder', { name: topic.name }) : t('chat.placeholder', { name: title });
  // gg contesta el mensaje que estás respondiendo; si no elegiste ninguno, el último que te escribieron.
  const chosen = replyTo && replyTo.authorId !== d.me.id ? replyTo : null;
  const answerTo = chosen ?? (lastText && lastText.authorId !== d.me.id ? lastText : null);
  const fromOther = !!answerTo;
  return (
    <fieldset className="composer" disabled={longSending}>
      {privateReply && (
        <div className="reply-bar is-private">
          <span className="grow ellipsis"><b>✉ {t('preply.bar', { name: personById(d, privateReply.authorId)?.name ?? '' })}</b> · {excerpt(cardQuote(privateReply) ?? privateReply.displayBody ?? privateReply.body, 100)}</span>
          <button className="icon-btn" aria-label={t('preply.cancel')} onClick={() => setPrivateReply(null)}>×</button>
        </div>
      )}
      {replyTo && (
        <div className="reply-bar">
          <span className="grow ellipsis"><b>{t('reply.to', { name: personById(d, replyTo.authorId)?.name ?? '' })}</b> · {excerpt(cardQuote(replyTo) ?? replyTo.displayBody ?? replyTo.body, 100)}</span>
          <button className="icon-btn" aria-label={t('reply.cancel')} onClick={() => setReplyTo(null)}>×</button>
        </div>
      )}
      {ggDm && <GgConsentBanner />}
      {conv.canPost && <SleepNotice conv={conv} typing={!empty} onSchedule={canSchedule ? schedule : undefined} />}
      {conv.sideIssueId && <SideIssueStrip sideId={id} issueId={conv.sideIssueId} onOpen={onOpenIssue} />}
      {conv.canPost && <ScheduledStrip conversationId={id} />}
      {conv.canPost ? (
        <>
        {!embedded && !ggDm && (ggDraft || fromOther || (gg.used && !gg.shown)) && (
          <div className="row gg-compose-row">
            {ggDraft && !empty && <span className="tag gg-draft-tag">✨ {t('ggs.draftLabel')}</span>}
            <span className="grow" />
            {gg.used && !gg.shown && <button className="link-btn small" onClick={gg.open}>{t('ggs.continue')}</button>}
            {answerTo && <ReplyForMe source={gg.source} host={gg.host} to={{ id: answerTo.id, author: personById(d, answerTo.authorId)?.name.split(' ')[0] ?? '', text: excerpt(cardQuote(answerTo) ?? answerTo.displayBody ?? answerTo.body, 90), chosen: !!chosen }} />}
          </div>
        )}
        {text.length > LONG_TEXT_LIMIT && <div className="small muted" role="status">{en ? 'Long text will be sent as a UTF-8 file, preserving the complete content.' : 'El texto largo se enviará como archivo UTF-8 conservando todo el contenido.'}</div>}
        <DraftTray drafts={drafts.drafts} onRemove={drafts.remove} onRetry={drafts.retry} />
        <div className="composer-box">
          <button type="button" className="bring-btn composer-plus" title={t('bar.plus')} aria-label={t('bar.plus')} aria-haspopup="menu" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); openMenuAt(r.left, r.top - 8, plusMenu()); }}><Icon name="plus" size={20} /></button>
          {/* Encendida se ve y se apaga aquí; para encenderla, ＋. */}
          {viewOnce && !privateReply && <button type="button" className="bring-btn once-btn is-on" aria-pressed title={t('once.on')} aria-label={t('once.toggle')} onClick={toggleOnce}><span className="once-ico" aria-hidden>1</span></button>}
          <div className="mention-wrap">
          {picker.view}
          {refPicker.view}
          {emoji.view}
          <MentionMirror text={text} tokens={tokens} taRef={input} refRanges={refsFor(text, refTokens)} />
          <textarea data-kept=""
            ref={input} rows={1} value={text} placeholder={placeholder} aria-label={t('common.message')}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
            onChange={(e) => {
              const el = e.target, r = emoticonAfterTyping(text, el.value, el.selectionStart);
              if (r) { setText(r.text); setCaret(r.caret); requestAnimationFrame(() => el.setSelectionRange(r.caret, r.caret)); }
              else { setText(el.value); setCaret(el.selectionStart); }
              client.typing(id);
            }}
            onKeyDown={onKey} enterKeyHint="send"
            onPaste={(e) => {
              const files = clipboardFiles(e.clipboardData);
              if (files.length) { e.preventDefault(); drafts.add(files); return; }
              // Lo copiado de Word, Docs, Outlook o una página conserva negrillas, cursivas, listas y código.
              const rich = formattedPaste(e.clipboardData);
              if (rich) { e.preventDefault(); insertAtCaret(e.currentTarget, rich, (next, pos) => { setText(next); setCaret(pos); }); }
            }}
          />
          <textarea ref={sizer} className="composer-sizer" rows={1} aria-hidden tabIndex={-1} readOnly />
          </div>
          <button type="button" className="bring-btn composer-emoji" title={t('react.insert')} aria-label={t('react.insert')} onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); openEmojiPicker(r.left, r.top - 8, insertEmoji); }}><Icon name="smile" size={20} /></button>
          {/* Con el compositor vacío, el micrófono: mantener pulsado graba una nota de voz. */}
          {empty && !drafts.drafts.length && !privateReply
            ? <VoiceRecorder conversationId={id} viewOnce={viewOnce} onSent={() => { onSending(); setReplyTo(null); setViewOnce(false); }} />
            : <button className="send" onClick={() => void send()} disabled={(empty && !drafts.ready.length) || drafts.busy || longSending} aria-label={t('chat.send')} title={canSchedule ? t('composer.sendHint') : undefined}
                {...(canSchedule ? menuProps(() => scheduleMenu(schedule, t('sched.menuTitle'))) : {})}><Icon name="send" size={20} /></button>}
        </div>
        </>
      ) : <div className="hint" style={{ textAlign: 'center', padding: 8 }}>{t('chat.readOnly')}</div>}
    </fieldset>
  );
}
