import type { WaChatDTO } from '@tiecoms/contracts';
import { CompanyLogo } from '../company-logo.tsx';
import type { WaCompany } from './WaCompanies.tsx';
import { client, useClient } from '../app-client.ts';
import { errorText, t } from '../i18n.ts';
import { Icon } from '../icons.tsx';
import { toast, type MenuItem } from '../menu.tsx';
import { captureWaPrivacy, guardWaMenu } from '../wa-privacy-ui.tsx';
import { navigate } from '../router.ts';
import { initials } from '../ui.tsx';
import { WaIcon } from '../mail-bits.tsx';

/**
 * WhatsApp en la bandeja (docs/WA-BANDEJA-GG-CHAT.md): un chat de WhatsApp «movido a mi lista principal» vive en
 * Grupos o en DMs junto a las conversaciones de chaggu, con el mismo orden (Fijados · Sin leer · Recientes).
 * Es personal: cada cuenta de WhatsApp es de una sola persona.
 */
export const waChatPath = (w: Pick<WaChatDTO, 'accountId' | 'jid'>) => `/whatsapp/${w.accountId}/${encodeURIComponent(w.jid)}`;
const suggested = (w: Pick<WaChatDTO, 'isGroup'>) => (w.isGroup ? 'groups' : 'dms');

export async function setInbox(w: Pick<WaChatDTO, 'accountId' | 'jid'>, patch: { inboxPlace?: 'groups' | 'dms' | 'auto' | null; inboxPinned?: boolean }, done?: string) {
  const valid = captureWaPrivacy(w.accountId, w.jid);
  if (!valid()) return null;
  try {
    const up = await client.setWaInbox(w.accountId, w.jid, patch);
    if (!valid()) return null;
    if (done) toast(done);
    return up;
  } catch (e) { if (valid()) toast(errorText(e)); return null; }
}

/** «📌 Fijar en WhatsApp» (arriba en la pantalla WhatsApp): independiente del fijado en la pantalla principal (2-oct-2026). */
async function setWaPinned(w: Pick<WaChatDTO, 'accountId' | 'jid'>, pinned: boolean) {
  const valid = captureWaPrivacy(w.accountId, w.jid);
  if (!valid()) return null;
  try {
    const up = await client.request<WaChatDTO>(`/whatsapp/chats/${w.accountId}/${encodeURIComponent(w.jid)}`, { method: 'PATCH', json: { pinned } });
    return valid() ? up : null;
  } catch (e) { if (valid()) toast(errorText(e)); return null; }
}
const waPinItem = (w: WaChatDTO, onChanged?: (c: WaChatDTO) => void): MenuItem => ({
  label: w.pinned ? t('wa.unpin') : t('wa.pin').replace(/^📌\s*/, ''), icon: '📌', onSelect: () => void setWaPinned(w, !w.pinned).then((up) => { if (up) onChanged?.(up); }),
});

/** Menú de la fila en Grupos/DMs: fijar o quitar, pasar a la otra sección y sacar de la lista principal. */
export function waInboxMenu(w: WaChatDTO): MenuItem[] {
  const pinned = !!w.inboxPinnedAt;
  return guardWaMenu(w, [
    { label: pinned ? t('wa.inboxUnpin') : t('wa.inboxPin'), icon: '📌', onSelect: () => void setInbox(w, { inboxPinned: !pinned }) },
    waPinItem(w),
    w.inboxPlace === 'groups'
      ? { label: t('wa.moveDms'), icon: '✉', onSelect: () => void setInbox(w, { inboxPlace: 'dms' }) }
      : { label: t('wa.moveGroups'), icon: '👥', onSelect: () => void setInbox(w, { inboxPlace: 'groups' }) },
    { divider: true },
    { label: t('wa.openInWa'), icon: '✆', onSelect: () => navigate('/whatsapp') },
    { label: t('wa.removeFromInbox'), icon: '⤺', danger: true, onSelect: () => void setInbox(w, { inboxPlace: null }, t('wa.removedToast')) },
  ]);
}

/**
 * En la pantalla WhatsApp (fila y detalle): «Mover a mi lista principal» con el submenú A Grupos / A DMs (marcada
 * la sugerida) y «📌 Fijar arriba»; si ya está, «Sacar de mi lista principal». onChanged recibe la fila nueva.
 */
export function waMainListMenu(w: WaChatDTO, onChanged?: (c: WaChatDTO) => void): MenuItem[] {
  const run = (patch: Parameters<typeof setInbox>[1], done?: string) => {
    const valid = captureWaPrivacy(w.accountId, w.jid);
    return () => { if (valid()) void setInbox(w, patch, done).then((up) => { if (up && valid()) onChanged?.(up); }); };
  };
  const sug = suggested(w);
  const place = (p: 'groups' | 'dms'): MenuItem => ({
    label: `${p === 'groups' ? t('wa.toGroups') : t('wa.toDms')}${p === sug ? ` · ${t('wa.suggested2')}` : ''}`,
    icon: w.inboxPlace === p ? '✓' : p === sug ? '★' : undefined, onSelect: run({ inboxPlace: p }, t('wa.movedToast')),
  });
  return guardWaMenu(w, [
    { label: t('wa.moveToInbox'), icon: '⤴', items: [place(sug), place(sug === 'groups' ? 'dms' : 'groups')] },
    w.inboxPinnedAt
      ? { label: t('wa.inboxUnpin'), icon: '📌', onSelect: run({ inboxPinned: false }) }
      : { label: t('wa.pinTop'), icon: '📌', onSelect: run({ inboxPinned: true }, t('wa.movedToast')) },
    waPinItem(w, onChanged),
    ...(w.inboxPlace ? [{ label: t('wa.removeFromInbox'), icon: '⤺', danger: true, onSelect: run({ inboxPlace: null }, t('wa.removedToast')) }] : []),
  ]);
}

/** Avatar con el logo verde de WhatsApp pequeño en la esquina inferior derecha. */
/** PROTOTIPO CH102: logos de las empresas del grupo (hoy solo los trae el arnés en `companies`). */
type WithCompanies = { companies?: WaCompany[] };
export function WaAvatar({ w, size = 32, companies }: { w: Pick<WaChatDTO, 'name' | 'isGroup'>; size?: number; companies?: WaCompany[] }) {
  const cos = companies ?? (w as WithCompanies).companies;
  return (
    <span className={`wa-inbox-av${cos?.length ? ' co-mosaic' : ''}`} style={{ width: size, height: size, fontSize: Math.round(size * 0.38) }} aria-hidden>
      {cos?.length ? cos.slice(0, 4).map((c) => <CompanyLogo key={c.id} c={c} size={Math.round(size * (cos.length > 1 ? 0.5 : 0.9))} />) : w.isGroup ? <Icon name="people" size={Math.round(size * 0.58)} /> : initials(w.name)}
      <span className="wa-inbox-badge"><WaIcon size={Math.max(12, Math.round(size * 0.45))} /></span>
    </span>
  );
}

/** La fila de la bandeja de un chat (si está), para saber qué ofrecer en su menú. */
export function useWaInboxRow(accountId: string, jid: string) {
  return useClient((s) => client.isWaChatVisible(accountId, jid) ? s.data?.waInbox?.find((x) => x.accountId === accountId && x.jid === jid) ?? null : null);
}
