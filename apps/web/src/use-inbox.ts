import { useSyncExternalStore } from 'react';
import type { ConversationDTO, WaChatDTO } from '@tiecoms/contracts';
import { client, useClient } from './app-client.ts';
import { buildRows, countUnread, type InboxRow, type UnreadCount } from './inbox.ts';
import { personalPreferences, usePersonalPreferences } from './personal-prefs.ts';
import { isWorkChat, isWorkOnly, useWorkOnly } from './wa-work-only.ts';

export interface Inbox { rows: InboxRow[]; unread: UnreadCount }
const NONE: ConversationDTO[] = [];
type Prefs = ReturnType<typeof personalPreferences>['conversations'];
let last: { conversations: ConversationDTO[]; wa: WaChatDTO[] | undefined; prefs: Prefs; work: boolean; out: Inbox } | null = null;

/** Un solo cálculo para todos los que miran la bandeja: el riel, los filtros, la lista, el título y el Dock. */
function inboxOf(conversations: ConversationDTO[], wa: WaChatDTO[] | undefined, prefs: Prefs, work: boolean): Inbox {
  if (last && last.conversations === conversations && last.wa === wa && last.prefs === prefs && last.work === work) return last.out;
  const rows = buildRows(conversations, work ? wa?.filter(isWorkChat) : wa, (id) => !!prefs[id]?.archived, last?.out.rows);
  last = { conversations, wa, prefs, work, out: { rows, unread: countUnread(rows) } };
  return last.out;
}

export function useInbox(): Inbox {
  const conversations = useClient((s) => s.data?.conversations) ?? NONE;
  const wa = useClient((s) => s.data?.waInbox);
  return inboxOf(conversations, wa, usePersonalPreferences().conversations, useWorkOnly());
}
/** Fuera de React (Dock, atajos). */
export function inboxNow(): Inbox {
  const d = client.getState().data;
  return inboxOf(d?.conversations ?? NONE, d?.waInbox, personalPreferences().conversations, isWorkOnly());
}

// ---------- Filtro de la bandeja: el mismo en la barra lateral y en el celular ----------
export type HomeTab = 'all' | 'unread' | 'mentions';
const FILTER_KEY = 'tiecoms:homeTab';
let filter: HomeTab = (() => { try { const v = localStorage.getItem(FILTER_KEY); return v === 'unread' || v === 'mentions' ? v : 'all'; } catch { return 'all'; } })();
const listeners = new Set<() => void>();
export function setInboxFilter(v: HomeTab) {
  filter = v;
  try { localStorage.setItem(FILTER_KEY, v); } catch { /* sin almacenamiento */ }
  listeners.forEach((l) => l());
}
export const useInboxFilter = () => useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, () => filter);
