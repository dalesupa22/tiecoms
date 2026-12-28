import { USyncQuery, USyncUser, type BinaryNode } from 'baileys';

const phoneJid = /^[1-9]\d{6,14}@s\.whatsapp\.net$/;
const lidJid = /^[1-9]\d{0,19}@lid$/;
type Socket = { executeUSyncQuery: Function };
type Proof = 'confirmed' | 'unavailable' | 'mismatch';
type Attempt = Proof | 'missing-lid' | 'unsupported';

export type ProofIssue = 'invalidCandidate' | 'invalidEnvelope' | 'incomplete' | 'noIdentity' | 'providerFailure' | 'unsupported' | 'ambiguous';
type Notice = (reason: ProofIssue) => void;

function clean(node: BinaryNode): boolean {
  if (!node.attrs || node.tag === 'error' || node.attrs.type === 'error' ||
      node.attrs.error !== undefined || node.attrs.code !== undefined) return false;
  if (!Array.isArray(node.content)) return true;
  const tags = node.content.map(child => child.tag);
  return new Set(tags).size === tags.length && node.content.every(clean);
}

// Baileys drops rows without JIDs, ignores side_list and collapses duplicate protocol fields.
function unambiguous(iq: BinaryNode | undefined, contact: boolean): boolean {
  if (iq?.tag !== 'iq' || iq.attrs.type !== 'result' || !clean(iq) ||
      !Array.isArray(iq.content) || iq.content.length !== 1) return false;
  const sync = iq.content[0];
  if (sync?.tag !== 'usync' || !Array.isArray(sync.content) ||
      sync.content.some(n => n.tag !== 'list' && n.tag !== 'result')) return false;
  const list = sync.content.find(n => n.tag === 'list');
  if (!Array.isArray(list?.content) || list.content.length !== 1) return false;
  const user = list.content[0];
  if (user?.tag !== 'user' || !Array.isArray(user.content) || !user.attrs.jid ||
      user.attrs.lid !== undefined || user.attrs.pn !== undefined) return false;
  const digits = user.attrs.jid.split('@')[0];
  return user.content.every(n => {
    if (n.tag !== 'lid' && !(contact && n.tag === 'contact')) return false;
    if (n.content === undefined || n.content.length === 0) return true;
    if (n.tag !== 'contact' || Array.isArray(n.content)) return false;
    // The contact protocol can echo the submitted phone. The SDK otherwise ignores it.
    const echo = typeof n.content === 'string' ? n.content : Buffer.from(n.content).toString('utf8');
    return echo === digits || echo === '+' + digits;
  });
}

async function attempt(sock: Socket, pn: string, expectedLid: string, contact: boolean, notice?: Notice): Promise<Attempt> {
  const unavailable = (issue:ProofIssue) => { notice?.(issue); return 'unavailable' as const; };
  if (typeof pn !== 'string' || !phoneJid.test(pn) ||
      typeof expectedLid !== 'string' || !lidJid.test(expectedLid)) return unavailable('invalidCandidate');

  const query = new USyncQuery().withContext('interactive');
  if (contact) query.withContactProtocol();
  query.withLIDProtocol().withUser(contact
    ? new USyncUser().withPhone('+' + pn.slice(0, pn.indexOf('@')))
    : new USyncUser().withId(pn));

  const parse = query.parseUSyncQueryResult.bind(query);
  let calls = 0;
  let parsed: ReturnType<typeof parse>;
  query.parseUSyncQueryResult = iq => {
    if (++calls !== 1 || !unambiguous(iq, contact)) return undefined;
    parsed = parse(iq);
    return parsed;
  };

  try {
    const result = await sock.executeUSyncQuery(query);
    if (calls !== 1 || !parsed || result !== parsed || parsed.list.length !== 1 ||
        parsed.sideList.length) return unavailable(!parsed ? 'invalidEnvelope' : 'ambiguous');
    const row = parsed.list[0];
    if (!row || typeof row.id !== 'string' || !phoneJid.test(row.id)) return unavailable('incomplete');
    if (row.id !== pn) return 'mismatch';
    if (contact && row.contact !== true) return unavailable('incomplete');
    if (contact && !Object.hasOwn(row, 'lid')) { notice?.('noIdentity'); return 'missing-lid'; }
    if (typeof row.lid !== 'string' || !lidJid.test(row.lid)) return unavailable('noIdentity');
    return row.lid === expectedLid ? 'confirmed' : 'mismatch';
  } catch (err) {
    // Baileys raises an IQ error before parsing, with the provider code in Boom.data.
    if (!calls && err instanceof Error && 'isBoom' in err && err.isBoom === true &&
        'data' in err && err.data === 501) { notice?.('unsupported'); return 'unsupported'; }
    return unavailable('providerFailure');
  }
}

function outcome(result: Attempt): Proof {
  return result === 'missing-lid' || result === 'unsupported' ? 'unavailable' : result;
}

export async function verifyProviderContact(sock: Socket, pn: string, expectedLid: string): Promise<Proof> {
  return outcome(await attempt(sock, pn, expectedLid, true));
}

/** Only the caller can authorize the candidate and apply a confirmed exclusion. */
export async function verifyProviderPair(
  sock: Socket, pn: string, expectedLid: string, alive: () => boolean, notice?: Notice,
): Promise<Proof> {
  const deadline = performance.now() + 15_000;
  if (!alive()) return 'unavailable';
  const first = await attempt(sock, pn, expectedLid, true, notice);
  if (first !== 'missing-lid' && first !== 'unsupported') return alive() ? first : 'unavailable';
  if (!alive() || performance.now() >= deadline) return 'unavailable';
  const second = await attempt(sock, pn, expectedLid, false, notice);
  return alive() ? outcome(second) : 'unavailable';
}
