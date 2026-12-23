import { useEffect } from 'react';
import type { StoreDTO, WorkspaceDTO } from '@tiecoms/contracts';
import { client, useClient } from '../app-client.ts';
import { t } from '../i18n.ts';
import { dayText, firstName, money, stageOf } from '../store.ts';

/** Lo de la tienda que también sale en el inicio de la comunidad (CH125). */
export function useStore(id: string): StoreDTO | undefined {
  const store = useClient((s) => s.stores[id]), has = !!store;
  useEffect(() => { if (!has) client.loadStore(id).catch(() => {}); }, [id, has]);
  return store;
}
/** La empresa que organiza no se cobra su propia cuota: a su gente no se le dice «estás al día», salvo que la haya pagado. */
export function useHosts(ws: WorkspaceDTO, store: StoreDTO | undefined) {
  return useClient((s) => s.data?.me.primaryOrgId === ws.owningOrgId) && !store?.orders.some((o) => o.kind === 'fee' && o.status === 'paid');
}
/**
 * Cómo voy con la cuota: naranja si me toca pagarla, gris si ya dijimos que se pagó (yo o alguien de mi empresa) y falta que lo
 * confirmen, verde si estoy al día. Si no hay nada que pagar ni la mía se venció, no se dice nada.
 */
export function FeeStrip({ store, onPay, onSee }: { store: StoreDTO | undefined; onPay: () => void; onSee: () => void }) {
  const s = store?.standing, item = store?.items.find((x) => x.id === s?.itemId);
  if (!s || (!s.active && !item && !s.lapsed)) return null;
  if (s.active) return (
    <div className="cm-due is-ok" role="status"><span className="cm-tile-ico" aria-hidden>✅</span>
      <span className="grow"><b>{t('st.active')}</b><span>{[s.until ? t('st.activeUntil', { day: dayText(s.until) }) : t('st.graceWhy'), item && s.name && t('st.canRenew', { name: s.name })].filter(Boolean).join(' · ')}</span></span>
      {item && <button type="button" className="btn" onClick={onSee}>{t('st.renew')}</button>}</div>
  );
  const mine = item?.pending ? stageOf(item.pending) : null, other = item?.payer, name = firstName(other?.name ?? '');
  const price = s.amount !== null && s.currency ? money(s.amount, s.currency) : '';
  const [tone, icon, title, text, go, act]: [string, string, string, string, string, (() => void) | null] =
    mine === 'sent' ? ['is-sent', '⏳', t('st.waitingFee'), t('st.waitingWhy'), t('anon.see'), onSee]
      : other && !mine ? ['is-sent', '⏳', t(other.sent ? 'st.payerSent' : 'st.payerPaying', { name }), t(other.sent ? 'st.payerSentWhy' : 'st.payerPayingWhy'), t('anon.see'), onSee]
        : item ? ['', '💳', s.lapsed ? t('st.lapsed', { day: dayText(s.lapsed) }) : t('st.dueName', { name: s.name ?? item.name }), [s.lapsed ? s.name : '', price, t(s.per === 'company' ? 'st.dueCompany' : 'st.dueWhy')].filter(Boolean).join(' · '), t(mine ? 'st.howPay' : 'st.pay'), onPay]
          : ['is-sent', '💳', t('st.lapsed', { day: dayText(s.lapsed!) }), t('st.lapsedWhy'), '', null];
  return (
    <div className={`cm-due ${tone}`} role="status"><span className="cm-tile-ico" aria-hidden>{icon}</span>
      <span className="grow"><b>{title}</b><span>{text}</span></span>
      {act && <button type="button" className={`btn ${tone ? '' : 'accent'}`} onClick={act}>{go}</button>}</div>
  );
}
