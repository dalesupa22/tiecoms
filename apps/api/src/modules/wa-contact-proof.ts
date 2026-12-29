import { USyncQuery, USyncUser, type BinaryNode } from 'baileys';

const phoneJid = /^[1-9]\d{6,14}@s\.whatsapp\.net$/;
const lidJid = /^[1-9]\d{0,19}@lid$/;
type Socket = { executeUSyncQuery: Function };
type Method = 'contact' | 'lid' | 'devices';
type Proof = 'confirmed' | 'unavailable' | 'mismatch';
type Attempt = Proof | 'missing-lid' | 'unsupported';

export type ProofIssue = 'invalidCandidate' | 'invalidEnvelope' | 'incomplete' | 'noIdentity' | 'providerFailure' | 'unsupported' | 'ambiguous'
  | 'missingPhone' | 'contactNotConfirmed' | 'protocolError' | 'unexpectedFields' | 'rowCount' | 'backoff'
  | 'invalidIq' | 'iqChildren' | 'syncChildren' | 'extraList' | 'morePages' | 'missingJid' | 'aliasAttributes'
  | 'noUserData' | 'idOnly' | 'wrongSync' | 'notParsed' | 'unknownProtocol' | 'badEcho' | 'nestedIdentity';
type Notice = (reason: ProofIssue) => void;

function limited(node: BinaryNode): boolean {
  return node.attrs?.code === '429' || node.attrs?.backoff !== undefined ||
    (Array.isArray(node.content) && node.content.some(limited));
}

function clean(node: BinaryNode, devices: boolean): boolean {
  if (!node.attrs || node.tag === 'error' || node.attrs.type === 'error' ||
      node.attrs.error !== undefined || node.attrs.code !== undefined) return false;
  if (!Array.isArray(node.content)) return true;
  // A device roster is the only repeated element allowed for a single queried user.
  const roster = devices && node.tag === 'device-list';
  const tags = node.content.map(child => roster ? child.attrs?.id : child.tag);
  return new Set(tags).size === tags.length && node.content.every(child => clean(child, devices));
}

const noIdentity = (n: BinaryNode) =>
  !['jid', 'lid', 'pn', 'lid_jid', 'pn_jid', 'val'].some(key => n.attrs[key] !== undefined);

function validDevices(node: BinaryNode): boolean {
  if (!Array.isArray(node.content) || !node.content.some(n => n.tag === 'device-list')) return false;
  return noIdentity(node) && node.content.every(n => {
    if (!noIdentity(n)) return false;
    if (n.tag === 'key-index-list') return n.content instanceof Uint8Array && n.content.length > 0;
    if (n.tag !== 'device-list' || !Array.isArray(n.content) || !n.content.length) return false;
    return n.content.every(device => {
      const id = device.attrs.id;
      return device.tag === 'device' && noIdentity(device) &&
        typeof id === 'string' && /^(?:0|[1-9]\d{0,2})$/.test(id) && Number(id) <= 255 &&
        (device.content === undefined || device.content.length === 0);
    });
  });
}

// Baileys drops rows without JIDs, ignores side_list and collapses duplicate protocol fields.
function responseUser(iq: BinaryNode | undefined, method: Method, notice?: Notice): BinaryNode | undefined {
  const contact = method === 'contact', devices = method === 'devices';
  if (iq && limited(iq)) { notice?.('backoff'); return; }
  if (iq?.tag !== 'iq' || iq.attrs.type !== 'result') { notice?.('invalidIq'); return; }
  if (!Array.isArray(iq.content) || iq.content.length !== 1) { notice?.('iqChildren'); return; }
  if (!clean(iq, devices)) { notice?.('protocolError'); return; }
  const sync = iq.content[0];
  if (sync?.tag !== 'usync' || !Array.isArray(sync.content)) { notice?.('wrongSync'); return; }
  if (devices && (!noIdentity(iq) || !noIdentity(sync) ||
      (iq.attrs.from !== undefined && iq.attrs.from !== 's.whatsapp.net') ||
      (sync.attrs.context !== undefined && sync.attrs.context !== 'message') ||
      (sync.attrs.mode !== undefined && sync.attrs.mode !== 'query'))) { notice?.('wrongSync'); return; }
  if ((sync.attrs.last!==undefined && sync.attrs.last!=='true' && sync.attrs.last!=='1') ||
      (sync.attrs.index!==undefined && sync.attrs.index!=='0')) { notice?.('morePages'); return; }
  for (const node of sync.content) {
    if (devices && !noIdentity(node)) { notice?.('nestedIdentity'); return; }
    if (devices && node.tag === 'result' && node.content !== undefined &&
        (!Array.isArray(node.content) || node.content.some(n =>
          !noIdentity(n) || (n.tag !== 'devices' && n.tag !== 'lid') ||
          (n.content !== undefined && n.content.length > 0)))) {
      notice?.('unexpectedFields'); return;
    }
    if(node.tag==='result' || node.tag==='list') continue;
    // Some servers include an explicit empty side_list. Never discard a second result.
    if(node.tag==='side_list' && !Object.keys(node.attrs).length &&
        (node.content===undefined || node.content.length===0)) continue;
    notice?.(node.tag==='side_list'?'extraList':'syncChildren');
    return;
  }
  const list = sync.content.find(n => n.tag === 'list');
  if (!Array.isArray(list?.content) || list.content.length !== 1) { notice?.('rowCount'); return; }
  const user = list.content[0];
  if (user?.tag !== 'user' || !user.attrs.jid) { notice?.('missingJid'); return; }
  if (user.attrs.lid !== undefined || user.attrs.pn !== undefined || user.attrs.lid_jid !== undefined ||
      (devices && user.attrs.val !== undefined)) {
    notice?.('aliasAttributes'); return;
  }
  if (!Array.isArray(user.content)) {
    if(method === 'lid' && user.content===undefined) return user;
    notice?.('noUserData'); return;
  }
  if (devices && !user.content.some(n => n.tag === 'devices')) { notice?.('incomplete'); return; }
  const digits = (user.attrs.pn_jid ?? user.attrs.jid).split('@')[0];
  const ok = user.content.every(n => {
    if (devices && n.tag === 'devices') return validDevices(n);
    if (n.tag !== 'lid' && !(contact && n.tag === 'contact')) { notice?.('unknownProtocol'); return false; }
    if (n.attrs.jid !== undefined || n.attrs.pn_jid !== undefined || n.attrs.lid !== undefined ||
        n.attrs.lid_jid !== undefined || n.attrs.pn !== undefined) {
      notice?.('nestedIdentity'); return false;
    }
    if (n.content === undefined || n.content.length === 0) return true;
    if (n.tag !== 'contact' || Array.isArray(n.content)) return false;
    // The contact protocol can echo the submitted phone. The SDK otherwise ignores it.
    const echo = typeof n.content === 'string' ? n.content : Buffer.from(n.content).toString('utf8');
    if(echo === digits || echo === '+' + digits) return true;
    notice?.('badEcho'); return false;
  });
  if (!ok) { notice?.('unexpectedFields'); return; }
  return user;
}

async function attempt(sock: Socket, pn: string, expectedLid: string, method: Method, notice?: Notice): Promise<Attempt> {
  const unavailable = (issue:ProofIssue) => { notice?.(issue); return 'unavailable' as const; };
  if (typeof pn !== 'string' || !phoneJid.test(pn) ||
      typeof expectedLid !== 'string' || !lidJid.test(expectedLid)) return unavailable('invalidCandidate');

  const contact = method === 'contact';
  const query = new USyncQuery().withContext(contact ? 'interactive' : method === 'devices' ? 'message' : 'background');
  if (method === 'devices') query.withDeviceProtocol();
  if (contact) {
    query.withContactProtocol();
    // Same request as withContactProtocol('lid') in newer Baileys. Scope to this lookup.
    query.protocols[0]!.getQueryElement = () => ({ tag: 'contact', attrs: { addressing_mode: 'lid' } });
  }
  query.withLIDProtocol().withUser(contact
    ? new USyncUser().withPhone('+' + pn.slice(0, pn.indexOf('@')))
    : new USyncUser().withId(pn));

  const parse = query.parseUSyncQueryResult.bind(query);
  let calls = 0;
  let parsed: ReturnType<typeof parse>;
  let providerPhone: string | undefined;
  let rawId: string | undefined, rawLid: string | undefined;
  query.parseUSyncQueryResult = iq => {
    if (++calls !== 1) return undefined;
    const user = responseUser(iq, method, notice);
    if (!user) return undefined;
    // rc14 discards pn_jid when the provider returns a LID-addressed row.
    providerPhone = user.attrs.pn_jid;
    rawId = user.attrs.jid;
    rawLid = Array.isArray(user.content) ? user.content.find(n => n.tag === 'lid')?.attrs.val : undefined;
    parsed = parse(iq);
    return parsed;
  };

  try {
    const result = await sock.executeUSyncQuery(query);
    if (!calls) return unavailable('notParsed');
    if (calls !== 1 || !parsed || result !== parsed || parsed.list.length !== 1 ||
        parsed.sideList.length) return unavailable(!parsed ? 'invalidEnvelope' : 'ambiguous');
    const row = parsed.list[0];
    if (!row || typeof row.id !== 'string') return unavailable('incomplete');
    if (method === 'devices' && (row.id !== rawId || row.lid !== rawLid)) return 'mismatch';
    if (providerPhone !== undefined && !phoneJid.test(providerPhone)) return unavailable('incomplete');
    if (providerPhone !== undefined && providerPhone !== pn) return 'mismatch';
    if (lidJid.test(row.id)) {
      if (row.id !== expectedLid) return 'mismatch';
      if (contact && row.contact !== true) return unavailable('contactNotConfirmed');
      // Some LID-only responses put the PN in the alternate address field.
      if (!contact && row.lid === pn) return 'confirmed';
      if (Object.hasOwn(row,'lid') && row.lid !== expectedLid) return 'mismatch';
      if (providerPhone === pn) return 'confirmed';
      notice?.('missingPhone');
      return 'missing-lid';
    }
    if (!phoneJid.test(row.id)) return unavailable('incomplete');
    if (row.id !== pn) return 'mismatch';
    if (contact && row.contact !== true) return unavailable('contactNotConfirmed');
    if (!Object.hasOwn(row, 'lid')) { notice?.(contact?'noIdentity':'idOnly'); return 'missing-lid'; }
    if (typeof row.lid !== 'string' || !lidJid.test(row.lid)) return unavailable('noIdentity');
    return row.lid === expectedLid ? 'confirmed' : 'mismatch';
  } catch (err) {
    if (err instanceof Error && 'data' in err && err.data === 429) return unavailable('backoff');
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
  return outcome(await attempt(sock, pn, expectedLid, 'contact'));
}

/** Only the caller can authorize the candidate and apply a confirmed exclusion. */
export async function verifyProviderPair(
  sock: Socket, pn: string, expectedLid: string, alive: () => boolean, notice?: Notice,
  method: Method = 'contact',
): Promise<Proof> {
  const deadline = performance.now() + 15_000;
  if (!alive()) return 'unavailable';
  const first = await attempt(sock, pn, expectedLid, method, notice);
  // Only inspect the raw USync reply. No session refresh, cache update, message or fallback.
  if (method === 'devices') return alive() && performance.now() < deadline ? outcome(first) : 'unavailable';
  if (first !== 'missing-lid' && first !== 'unsupported') return alive() ? first : 'unavailable';
  if (!alive() || performance.now() >= deadline) return 'unavailable';
  const second = await attempt(sock, pn, expectedLid, method === 'contact' ? 'lid' : 'contact', notice);
  return alive() ? outcome(second) : 'unavailable';
}
