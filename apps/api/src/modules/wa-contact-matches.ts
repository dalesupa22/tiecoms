type Verdict = 'confirmed' | 'mismatch' | 'unavailable';
type ContactMutation = {
  index?: unknown;
  syncAction?: { value?: {
    contactAction?: { lidJid?: unknown; pnJid?: unknown } | null;
    pnForLidChatAction?: { pnJid?: unknown } | null;
  } };
};

const isPn = (id: unknown): id is string => typeof id === 'string' && /^[1-9]\d{6,14}@s\.whatsapp\.net$/.test(id);
const isLid = (id: unknown): id is string => typeof id === 'string' && /^[1-9]\d{0,19}@lid$/.test(id);

export type IdentityCollection = 'critical_unblock_low' | 'regular';

/** Only for final, verified app state. The regular collection contains other
 * unrelated actions. Never inspect their value or return other identities. */
export function matchContactExclusions(
  pairs: ReadonlyArray<{ lid: string; pn: string }>, mutations: Iterable<unknown>,
  collection:IdentityCollection = 'critical_unblock_low',
): Map<string, Verdict> {
  const result = new Map<string, Verdict>();
  const byLid = new Map<string, string>();
  const byPn = new Map<string, string>();
  function conflict(id: unknown) {
    if (typeof id !== 'string') return;
    const lid = byPn.get(id) ?? (byLid.has(id) ? id : undefined);
    if (lid) result.set(lid, 'mismatch');
  }
  for (const { lid, pn } of pairs) {
    if (!result.has(lid)) result.set(lid, 'unavailable');
    if (!isLid(lid) || !isPn(pn)) continue;
    if ((byPn.has(pn) && byPn.get(pn) !== lid) || (byLid.has(lid) && byLid.get(lid) !== pn)) {
      conflict(pn);
      result.set(lid, 'mismatch');
    }
    byLid.set(lid, pn);
    byPn.set(pn, lid);
  }
  if (!byLid.size) return result;

  function compare(lid: unknown, pn: unknown, canConfirm = true) {
    if (!isLid(lid) || !isPn(pn)) return;
    if (byLid.get(lid) !== pn || byPn.get(pn) !== lid) {
      conflict(lid);
      conflict(pn);
    } else if (canConfirm && result.get(lid) !== 'mismatch') {
      result.set(lid, 'confirmed');
    }
  }

  for (const item of mutations) {
    const mutation = item as ContactMutation | null;
    const index = mutation?.index;
    if (!Array.isArray(index) || index.length !== 2) continue;
    const mapping=index[0]==='pnForLidChat' || index[0]==='pnForLid';
    if(collection==='regular' ? !mapping : index[0]!=='contact' && index[0]!=='pn_for_lid_chat') continue;
    const id: unknown = index[1];
    if (!isPn(id) && !isLid(id)) continue;
    if (mapping && !isLid(id)) continue;
    const value = mutation?.syncAction?.value;
    const direct = value?.contactAction;
    const inverse = value?.pnForLidChatAction;
    if (direct && inverse) {
      conflict(id);
      conflict(direct.lidJid);
      conflict(direct.pnJid);
      conflict(inverse.pnJid);
    } else if (direct && index[0] === 'contact' && isPn(id)) {
      const pn = direct.pnJid;
      if (pn != null && pn !== id) {
        conflict(id);
        conflict(pn);
        conflict(direct.lidJid);
      } else {
        compare(direct.lidJid, id);
      }
    } else if (direct && index[0] === 'contact' && isLid(id)) {
      // A LID-indexed contact must explicitly repeat the LID and supply the PN.
      // A partial record can contradict a candidate, but cannot confirm it.
      const { lidJid, pnJid } = direct;
      if (lidJid != null && lidJid !== id) {
        conflict(id);
        conflict(lidJid);
        conflict(pnJid);
      } else {
        compare(id, pnJid, lidJid === id);
      }
    } else if (inverse && (mapping || index[0] === 'pn_for_lid_chat') && isLid(id)) {
      compare(id, inverse.pnJid);
    }
  }
  return result;
}
