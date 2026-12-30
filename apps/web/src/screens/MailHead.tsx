/**
 * El encabezado de un correo (docs/CORREO.md › Leer un correo): quién lo mandó, cuándo y a quiénes les llegó. Lo usan la ventana del
 * correo que alguien llevó a un chat, la lista y los paneles.
 * - Un toque en una persona abre su ficha, esté o no en chaggu. Lo mío y las direcciones automáticas no se tocan.
 * - En un correo masivo salen las primeras y el resto queda a un toque.
 */
import { useEffect, useState } from 'react';
import { isRobot, type MailAddressDTO, type MailProvider } from '@tiecoms/contracts';
import { useClient } from '../app-client.ts';
import { canMail, loadBook, personOf, threadKey, useCanales, type ThreadRef } from '../canales.ts';
import { locale, t } from '../i18n.ts';
import { Icon } from '../icons.tsx';
import { openMailPerson, openPersonProfile } from '../later.tsx';
import { ChagguIcon } from '../mail-bits.tsx';
import { Avatar, faceById } from '../ui.tsx';
import { nameOf, stranger } from './Canales.tsx';

const FEW = 4;
/** «Hoy, 10:43 p. m.»: el día como uno lo diría; completo al pasar por encima. */
export const mailWhen = (iso: string) => {
  const d = new Date(iso), now = new Date(), days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(d).setHours(0, 0, 0, 0)) / 86400_000);
  const day = days === 0 ? t('day.today') : days === 1 ? t('day.yesterday') : d.toLocaleDateString(locale(), { day: 'numeric', month: 'short', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' as const } : {}) });
  return `${day}, ${d.toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' })}`;
};

type Line = { label: string; list: readonly MailAddressDTO[] };
export function MailMeta({ from, to, cc, bcc = [], date, provider, owner, about }: {
  from: MailAddressDTO | null; to: readonly MailAddressDTO[]; cc: readonly MailAddressDTO[]; /** Solo en los que mandé yo. */ bcc?: readonly MailAddressDTO[];
  date: string | null; provider: MailProvider | 'whatsapp';
  /** De quién es el buzón de donde salió, si alguien lo llevó a un chat. En uno en vivo lo dice su hilo. */ owner?: { email: string | null; id: string };
  about?: ThreadRef | null;
}) {
  const d = useClient((s) => s.data)!, book = useCanales((s) => s.book), account = useCanales((s) => (about ? s.threads[threadKey(about)]?.data?.accountEmail : null)), on = canMail(d), [all, setAll] = useState(false);
  useEffect(() => { if (on) void loadBook(); }, [on]);
  const same = (a?: string | null, b?: string | null) => !!a && a.toLowerCase() === b?.toLowerCase();
  const whose = (p: MailAddressDTO) => (owner && same(owner.email, p.email) ? owner.id : same(account, p.email) || same(d.me.email, p.email) ? d.me.id : personOf(book, p.email));
  const face = (p: MailAddressDTO) => faceById(d, whose(p)), me = (p: MailAddressDTO) => whose(p) === d.me.id;
  const open = (p: MailAddressDTO) => { const x = face(p); if (x) openPersonProfile(x); else openMailPerson(p, about ?? undefined); };
  // En un WhatsApp no hay dirección: es solo un nombre.
  const still = (p: MailAddressDTO) => provider === 'whatsapp' || !p.email || me(p) || isRobot(p.email);
  const one = (p: MailAddressDTO, size: number) => <Avatar person={face(p) ?? stranger(nameOf(p), p.email)} org={null} size={size} />;
  const lines: Line[] = [{ label: t('mail.meta.to'), list: to }, { label: 'CC', list: cc }, { label: t('ch.bcc').toUpperCase(), list: bcc }], n = to.length + cc.length + bcc.length;
  // Un solo cupo para todos: primero a quién va, después las copias.
  let room = all || n <= FEW + 1 ? Infinity : FEW;
  const name = from ? face(from)?.name ?? nameOf(from) : '—', who = from && <>{one(from, 44)}<span className="mail-who"><b><span className="ellipsis">{name}</span>{face(from) && !me(from) && <span title={t('pp.known')}><ChagguIcon size={14} /></span>}</b>{from.email && from.email !== name && <small className="ellipsis">{from.email}</small>}</span></>;
  return (
    <div className="mail-head">
      <div className="mail-head-top">
        {!from ? <b className="mail-who">—</b> : still(from) ? <div className="mail-from">{who}</div> : <button type="button" className="mail-from" aria-label={t('pp.profile', { name })} title={t('pp.profile', { name })} onClick={() => open(from)}>{who}<Icon name="down" size={16} /></button>}
        {date && <time dateTime={date} title={new Date(date).toLocaleString(locale(), { dateStyle: 'full', timeStyle: 'short' })}>{mailWhen(date)}</time>}
      </div>
      {n > 0 && <div className="mail-tos">
        {lines.map(({ label, list }) => {
          const shown = list.slice(0, room); room -= shown.length;
          return shown.length > 0 && <div key={label} className="mail-to" role="group" aria-label={label}><span className="mail-to-l">{label}</span>{shown.map((p, i) => { const its = me(p) ? t('ch.youSaid') : face(p)?.name ?? nameOf(p), x = <>{one(p, 22)}<span className="ellipsis">{its}</span></>; return still(p) ? <span key={i} className="mail-chip" title={p.email}>{x}</span> : <button key={i} type="button" className="mail-chip" aria-label={t('pp.profile', { name: its })} title={p.email} onClick={() => open(p)}>{x}</button>; })}</div>;
        })}
        {n > FEW + 1 && <button type="button" className="link-btn small" aria-expanded={all} onClick={() => setAll(!all)}>{all ? t('info.less') : t('info.more', { n: n - FEW })}</button>}
      </div>}
    </div>
  );
}
