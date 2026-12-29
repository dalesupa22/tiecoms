import type { ReactNode } from 'react';
import type { MailProvider } from '@tiecoms/contracts';
import { client } from './app-client.ts';
import { errorText, t } from './i18n.ts';
import { toast } from './menu.tsx';
import { asset } from './router.ts';

/** Un archivo que se baja del buzón al abrirlo: las imágenes y los PDF se ven en otra pestaña; lo demás se descarga. */
export async function openRemoteFile(path: string, name: string, type: string) {
  const w = /^(image\/(?!svg)|application\/pdf)/.test(type) ? window.open('', '_blank') : null;
  try {
    const url = URL.createObjectURL(await client.fetchBlob(path));
    if (w) w.location.href = url;
    else { const l = document.createElement('a'); l.href = url; l.download = name; l.click(); }
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (e) { w?.close(); toast(errorText(e)); }
}

/** Lo de Correo que la lista y el chat necesitan desde el arranque; el resto (Mail.tsx) se descarga aparte. */
export function ProviderIcon({ provider, size = 18 }: { provider: MailProvider; size?: number }) {
  if (provider === 'google') return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-label="Gmail" role="img" className="mail-prov-ico">
      <path fill="#4caf50" d="M45 16.2l-5 2.75-5 4.75V40h7a3 3 0 0 0 3-3V16.2z" />
      <path fill="#1e88e5" d="M3 16.2l3.61 1.71L13 23.7V40H6a3 3 0 0 1-3-3V16.2z" />
      <path fill="#e53935" d="M35 11.2L24 19.45 13 11.2l-1 5.8 1 6.7 11 8.25 11-8.25 1-6.7z" />
      <path fill="#c62828" d="M3 12.3v3.9l10 7.5V11.2L9.88 8.86A4.14 4.14 0 0 0 3 12.3z" />
      <path fill="#fbc02d" d="M45 12.3v3.9l-10 7.5V11.2l3.12-2.34A4.14 4.14 0 0 1 45 12.3z" />
    </svg>
  );
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-label="Outlook" role="img" className="mail-prov-ico">
      <path fill="#1a73c9" d="M18 10h24a2 2 0 0 1 2 2v24a2 2 0 0 1-2 2H18z" />
      <path fill="#50b4f0" d="M44 16 30 25 18 17v-5h24a2 2 0 0 1 2 2z" opacity=".85" />
      <rect x="4" y="12" width="24" height="24" rx="3" fill="#0a5aa8" />
      <ellipse cx="16" cy="24" rx="6.2" ry="7.4" fill="none" stroke="#fff" strokeWidth="3.2" />
    </svg>
  );
}
/** El de chaggu, junto a los de los otros canales. */
export const ChagguIcon = ({ size = 18 }: { size?: number }) => <img src={asset('/icon.svg')} width={size} height={size} alt="chaggu" className="chaggu-ico" draggable={false} />;
export const WaIcon = ({ size = 18 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-label="WhatsApp" role="img"><circle cx="12" cy="12" r="11" fill="#25d366" />
    <path fill="#fff" d="M16.9 14.3c-.3-.1-1.6-.8-1.8-.9-.3-.1-.4-.1-.6.1l-.8 1c-.2.2-.3.2-.6.1a6.6 6.6 0 0 1-3.3-2.9c-.3-.4.3-.4.7-1.3.1-.2 0-.3 0-.5l-.8-2c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2c0 1.3.9 2.5 1.1 2.7.1.2 1.8 2.8 4.4 3.9 1.7.7 2.3.8 3.1.6.5-.1 1.6-.6 1.8-1.3.2-.6.2-1.1.2-1.3-.1 0-.2-.1-.5-.2z" /></svg>
);

export const TeamsIcon = ({ size = 18 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-label="Teams" role="img"><rect x="1" y="1" width="22" height="22" rx="6.5" fill="#5b5fc7" /><path fill="#fff" d="M7 7h10v2.4h-3.7V17.6h-2.6V9.4H7z" /></svg>
);

/** Aviso agrupado de comentarios: una línea corta que lleva a la tarjeta, sin repetirla. */
export function CommentsNoticeLine({ count, title, lastByName, lastExcerpt, icon, onOpen }: { count: number; title: string; lastByName: string; lastExcerpt: string; icon?: ReactNode; onOpen: () => void }) {
  return (
    <button className="comments-line" onClick={onOpen}>
      {icon}<span className="comments-line-n">{count > 1 ? t('comments.many', { n: count }) : t('comments.one')}</span>
      <span className="comments-line-t ellipsis">«{title}» · <b>{String(lastByName ?? '').split(' ')[0]}</b> {lastExcerpt}</span>
    </button>
  );
}

/** Responder, responder en privado y reenviar la tarjeta, como un mensaje normal (clic derecho o los botones al pasar). */
export interface CardActions { reply: () => void; replyPrivately?: () => void; forward: () => void; menu: Record<string, unknown> }
export type WaShared = { accountId: string; jid: string; waMessageId: string; accountKind: 'personal' | 'business'; chatName: string | null; isGroup: boolean; author: string | null; fromMe: boolean; text: string; sentAt: string | null; comment?: string };

/** Cómo se cita la tarjeta de un correo o un WhatsApp compartido al responderla. */
export function cardQuote(m: { kind: string; body: string }): string | null {
  if (m.kind !== 'system') return null;
  try {
    const p = JSON.parse(m.body);
    if (p.k === 'mail.shared') return `✉ ${p.subject || t('mail.noSubject')}${p.from ? ` · ${p.from}` : ''}`;
    if (p.k === 'wa.shared') return `WhatsApp${p.chatName ? ` · ${p.chatName}` : ''}: ${p.text ?? ''}`;
  } catch {}
  return null;
}
