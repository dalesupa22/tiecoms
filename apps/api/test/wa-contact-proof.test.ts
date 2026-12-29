import { USyncQuery, decodeBinaryNode, encodeBinaryNode, S_WHATSAPP_NET, type BinaryNode } from 'baileys';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { verifyProviderContact, verifyProviderPair } from '../src/modules/wa-contact-proof.ts';

const pn = '12025550123@s.whatsapp.net';
const lid = '123456789@lid';
const contact = { tag: 'contact', attrs: { type: 'in' } };
const identity = { tag: 'lid', attrs: { val: lid } };
const other = { tag: 'lid', attrs: { val: '123456788@lid' } };
const error = { tag: 'error', attrs: { code: '500' } };
const user = (content: BinaryNode[], jid = pn): BinaryNode => ({ tag: 'user', attrs: { jid }, content });
const list = (...content: BinaryNode[]): BinaryNode => ({ tag: 'list', attrs: {}, content });
const iq = (...content: BinaryNode[]): BinaryNode => ({
  tag: 'iq', attrs: { type: 'result' }, content: [{ tag: 'usync', attrs: {}, content }],
});
const single = (...nodes: BinaryNode[]) => iq(list(user(nodes)));
const missing = single(contact);
const exact = single(contact, identity);
const second = single(identity);
const alive = () => true;

function socket(...answers: (BinaryNode | Error | undefined)[]) {
  return { executeUSyncQuery: vi.fn(async (query: USyncQuery) => {
    const answer = answers.shift();
    if (answer instanceof Error) throw answer;
    return query.parseUSyncQueryResult(answer);
  }) };
}

describe('WhatsApp provider contact proof', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('asks only about the candidate phone and checks the actual Baileys parser output', async () => {
    const sock = socket(single({ ...contact, content: Buffer.from('+12025550123') }, identity));
    expect(await verifyProviderContact(sock, pn, lid)).toBe('confirmed');
    expect(sock.executeUSyncQuery).toHaveBeenCalledOnce();
    const query = sock.executeUSyncQuery.mock.calls[0]![0];
    expect(query).toBeInstanceOf(USyncQuery);
    expect(query.context).toBe('interactive');
    expect(query.mode).toBe('query');
    expect(query.protocols.map(p => p.name)).toEqual(['contact', 'lid']);
    expect(query.protocols[0]!.getQueryElement()).toEqual({tag:'contact',attrs:{addressing_mode:'lid'}});
    expect(query.users).toEqual([{ phone: '+12025550123' }]);
    const direct = socket(exact, second);
    expect(await verifyProviderPair(direct, pn, lid, alive)).toBe('confirmed');
    expect(direct.executeUSyncQuery).toHaveBeenCalledOnce();
  });

  it('never queries malformed or noncanonical candidates', async () => {
    const sock = socket();
    for (const candidate of ['', lid, '+' + pn, '12025550123', '12025550123:1@s.whatsapp.net', pn + ' ']) {
      expect(await verifyProviderPair(sock, candidate, lid, alive)).toBe('unavailable');
    }
    for (const expected of ['', pn, '123456789:1@lid', '123456789@g.us']) {
      expect(await verifyProviderPair(sock, pn, expected, alive)).toBe('unavailable');
    }
    expect(sock.executeUSyncQuery).not.toHaveBeenCalled();
  });

  it('requires the actual PN and LID from the directory, never just a phone echo', async()=>{
    const echoed = {...contact,content:Buffer.from('+12025550123@c.us')};
    const row={tag:'user',attrs:{jid:lid,pn_jid:pn},content:[echoed]};
    const answer=iq({tag:'result',attrs:{},content:[{tag:'contact',attrs:{}}]},list(row));
    answer.attrs.from=S_WHATSAPP_NET;
    const sock=socket(await decodeBinaryNode(encodeBinaryNode(answer)));
    expect(await verifyProviderPair(sock,pn,lid,alive,undefined,'directory')).toBe('confirmed');
    const q=sock.executeUSyncQuery.mock.calls[0]![0];
    expect(q.protocols.map(p=>p.getQueryElement())).toEqual([{tag:'contact',attrs:{}}]);
    expect(q.users).toEqual([{phone:'+12025550123'}]);
    expect(q.protocols[0]!.getUserElement(q.users[0]!)).toEqual({tag:'contact',attrs:{},content:'+12025550123'});
    for(const bad of [
      {...row,attrs:{jid:lid}},{...row,attrs:{jid:pn}},
      {...row,attrs:{jid:lid,pn_jid:'12025550124@s.whatsapp.net'}},
      {...row,content:[{...contact,content:'+12025550124@c.us'}]},
      {...row,content:[{...contact,content:'+12025550123@other'}]},
      {...row,content:[echoed,other]}, {...row,content:[{tag:'contact',attrs:{type:'out'}}]},
    ]) {
      const failed=socket(iq(list(bad)),answer);
      expect(await verifyProviderPair(failed,pn,lid,alive,undefined,'directory')).not.toBe('confirmed');
      expect(failed.executeUSyncQuery).toHaveBeenCalledOnce();
    }
  });

  it('rejects a different provider phone or LID without querying alternatives', async () => {
    for (const answer of [iq(list(user([contact], '12025550124@s.whatsapp.net'))), single(contact, other)]) {
      const sock = socket(answer, second);
      expect(await verifyProviderPair(sock, pn, lid, alive)).toBe('mismatch');
      expect(sock.executeUSyncQuery).toHaveBeenCalledOnce();
    }
  });

  it('rejects raw errors, malformed, negative and ambiguous results without fallback', async () => {
    const row = user([contact, identity]);
    for (const answer of [
      undefined, iq(), iq(list()), iq(list(row, row)), iq(list(row), list(row)),
      iq(list(row, user([], ''))), iq(list(row), { tag: 'side_list', attrs: {}, content: [row] }),
      iq(list(row), { tag: 'result', attrs: {}, content: [error] }),
      single(identity), single(contact, other, identity), single(contact, contact),
      single({ ...contact, content: '+12025550124' }), single({ ...contact, content: 'invalid' }, identity),
      iq(list({ ...row, attrs: { jid: pn, lid: other.attrs.val } })),
      single({ tag: 'contact', attrs: { type: 'out' } }), single(contact, { tag: 'lid', attrs: {} }),
      single(contact, error), single(contact, { ...identity, content: [error] }),
      single(contact, { tag: 'lid', attrs: { val: '123456789:1@lid' } }),
      new Error('provider failure'), Object.assign(new Error(), { isBoom: true, data: 403 }),
    ]) {
      const sock = socket(answer, second);
      expect(await verifyProviderPair(sock, pn, lid, alive)).toBe('unavailable');
      expect(sock.executeUSyncQuery).toHaveBeenCalledOnce();
    }
  });

  it('does not trust a result obtained without the guarded parser', async () => {
    const sock = { executeUSyncQuery: async () => ({ list: [{ contact: true, id: pn, lid }], sideList: [] }) };
    expect(await verifyProviderPair(sock, pn, lid, alive)).toBe('unavailable');
  });

  it('allows one scoped fallback only for missing LID or protocol not implemented', async () => {
    for (const answer of [missing, Object.assign(new Error(), { isBoom: true, data: 501 })]) {
      const sock = socket(answer, second);
      expect(await verifyProviderPair(sock, pn, lid, alive)).toBe('confirmed');
      expect(sock.executeUSyncQuery).toHaveBeenCalledTimes(2);
      const query = sock.executeUSyncQuery.mock.calls[1]![0];
      expect(query.context).toBe('background');
      expect(query.protocols.map(p => p.name)).toEqual(['lid']);
      expect(query.users).toEqual([{ id: pn }]);
    }
  });

  it('checks an exact provider PN on LID-addressed results even when rc14 drops pn_jid', async () => {
    const modern = (id:string, phone:string, ...nodes:BinaryNode[]) =>
      iq(list({tag:'user',attrs:{jid:id,pn_jid:phone},content:nodes}));
    const echo={...contact,content:'+12025550123'};
    for (const answer of [modern(lid,pn,echo,identity), modern(lid,pn,contact)]) {
      const sock=socket(answer);
      expect(await verifyProviderPair(sock,pn,lid,alive)).toBe('confirmed');
      expect(sock.executeUSyncQuery).toHaveBeenCalledOnce();
    }
    for(const answer of [modern(lid,pn,contact,other), modern(other.attrs.val,pn,contact),
      modern(lid,'12025550124@s.whatsapp.net',contact,identity),
      modern(pn,'12025550124@s.whatsapp.net',contact,identity)]) {
      const sock=socket(answer,second);
      expect(await verifyProviderPair(sock,pn,lid,alive)).toBe('mismatch');
      expect(sock.executeUSyncQuery).toHaveBeenCalledOnce();
    }
    for(const answer of [modern(lid,pn,identity),modern(lid,pn,contact,identity,other),
      modern(lid,pn,contact,error),modern(lid,pn,{...contact,content:'+12025550124'}),
      modern(lid,'12025550123',contact,identity),modern(lid,pn,contact,{...identity,attrs:{}})]) {
      expect(await verifyProviderPair(socket(answer),pn,lid,alive)).not.toBe('confirmed');
    }
  });

  it('queries a single PN in background and tolerates only an empty, unannotated side list', async () => {
    const side = {tag:'side_list',attrs:{}};
    const row = list(user([identity]));
    const query = (answer:BinaryNode) => verifyProviderPair(socket(answer),pn,lid,alive,undefined,'lid');
    const sock=socket(iq(row,side));
    expect(await verifyProviderPair(sock,pn,lid,alive,undefined,'lid')).toBe('confirmed');
    expect(sock.executeUSyncQuery).toHaveBeenCalledOnce();
    const sent=sock.executeUSyncQuery.mock.calls[0]![0];
    expect(sent.context).toBe('background');
    expect(sent.protocols.map(p=>p.name)).toEqual(['lid']);
    expect(sent.users).toEqual([{id:pn}]);
    expect(await query(iq(row,{...side,content:[]}))).toBe('confirmed');
    expect(await query(iq(row,{...side,content:[user([other])]}))).toBe('unavailable');
    expect(await query(iq(row,{...side,attrs:{jid:pn}}))).toBe('unavailable');
    expect(await query(iq(row,side,side))).toBe('unavailable');
    expect(await query(iq(list({tag:'user',attrs:{jid:lid,pn_jid:pn}})))).toBe('confirmed');
    expect(await query(iq(list({tag:'user',attrs:{jid:lid}})))).toBe('unavailable');
  });

  it('rejects incomplete pages and exposes only fixed diagnostics',async()=>{
    const notice=vi.fn();
    for(const attrs of [{index:'1',last:'true'},{index:'0',last:'false'}]){
      const data=single(identity);
      if(Array.isArray(data.content)) data.content[0]!.attrs=attrs;
      expect(await verifyProviderPair(socket(data),pn,lid,alive,notice,'lid')).toBe('unavailable');
    }
    expect(notice.mock.calls.flat()).toEqual(['morePages','invalidEnvelope','morePages','invalidEnvelope']);
  });

  it('never infers a phone from a LID echo, and accepts only an explicit inverse pair', async () => {
    const echo=iq(list(user([contact,identity],lid)));
    const inverse=(val:string)=>iq(list(user([{tag:'lid',attrs:{val}}],lid)));
    expect(await verifyProviderPair(socket(echo,inverse(lid)),pn,lid,alive)).toBe('unavailable');
    expect(await verifyProviderPair(socket(echo,inverse(pn)),pn,lid,alive)).toBe('confirmed');
    expect(await verifyProviderPair(socket(echo,inverse('12025550124@s.whatsapp.net')),pn,lid,alive)).toBe('mismatch');
  });

  it('reports provider backoff without retrying or logging a provider identifier', async () => {
    const notice=vi.fn();
    const rateLimit={tag:'error',attrs:{code:'429',backoff:'60'}};
    const sock=socket(iq(list(user([contact,identity])),{tag:'result',attrs:{},content:[rateLimit]}),second);
    expect(await verifyProviderPair(sock,pn,lid,alive,notice)).toBe('unavailable');
    expect(notice).toHaveBeenCalledWith('backoff');
    expect(sock.executeUSyncQuery).toHaveBeenCalledOnce();
  });

  it('requires an exact, unambiguous fallback and never attempts a third query', async () => {
    const mismatch = single(other);
    for (const answer of [mismatch, single(other, identity), single(identity, error), exact, undefined]) {
      const sock = socket(missing, answer, second);
      expect(await verifyProviderPair(sock, pn, lid, alive)).toBe(
        answer === mismatch ? 'mismatch' : 'unavailable');
      expect(sock.executeUSyncQuery).toHaveBeenCalledTimes(2);
    }
  });

  it('checks liveness before each lookup and rejects late results', async () => {
    for (const allowed of [0, 1, 2]) {
      const sock = socket(missing, second);
      expect(await verifyProviderPair(sock, pn, lid, () => sock.executeUSyncQuery.mock.calls.length < allowed))
        .toBe('unavailable');
      expect(sock.executeUSyncQuery).toHaveBeenCalledTimes(allowed);
    }
  });

  it('does not start another lookup after the 15 second deadline', async () => {
    vi.useFakeTimers({ toFake: ['performance'] });
    const sock = socket(missing, second);
    const result = verifyProviderPair(sock, pn, lid, alive);
    vi.advanceTimersByTime(15_000);
    expect(await result).toBe('unavailable');
    expect(sock.executeUSyncQuery).toHaveBeenCalledOnce();
  });

  describe('scoped device proof', () => {
    const device = (id: string): BinaryNode => ({ tag: 'device', attrs: { id, 'key-index': '1' } });
    const roster = (...entries: BinaryNode[]): BinaryNode => ({ tag: 'device-list', attrs: {}, content: entries });
    const devices = (...entries: BinaryNode[]): BinaryNode => ({ tag: 'devices', attrs: {}, content: entries });
    const keys = { tag: 'key-index-list', attrs: { ts: '100' }, content: Buffer.from([1, 2]) };
    const data = devices(roster(device('0'), device('12'), device('99')), keys);
    const modern = (id: string, phone: string, ...nodes: BinaryNode[]) =>
      iq(list({ tag: 'user', attrs: { jid: id, pn_jid: phone }, content: [data, ...nodes] }));
    const run = async (answer: BinaryNode | Error | undefined, notice = vi.fn()) => {
      const sock = socket(answer, exact);
      const result = await verifyProviderPair(sock, pn, lid, alive, notice, 'devices');
      expect(sock.executeUSyncQuery).toHaveBeenCalledOnce();
      return result;
    };

    it('accepts the SDK server JID after binary decoding and rejects user and unrelated origins',async()=>{
      for(const from of [S_WHATSAPP_NET,'s.whatsapp.net',pn,lid,'@unrelated.test','s.whatsapp.net.invalid']){
        const answer=single(data,identity);
        answer.attrs.from=from;
        if(Array.isArray(answer.content)) answer.content[0]!.attrs={context:'message',mode:'query',index:'0',last:'true'};
        const wire=await decodeBinaryNode(encodeBinaryNode(answer));
        expect(await run(wire)).toBe(from===S_WHATSAPP_NET || from==='s.whatsapp.net'?'confirmed':'unavailable');
      }
    });

    it('sends only one devices v2 and LID query for the exact PN without a contact or session lookup', async () => {
      const metadata: BinaryNode = { tag: 'result', attrs: {}, content: [
        { tag: 'devices', attrs: { refresh: '3600' } }, { tag: 'lid', attrs: {} },
      ] };
      const sock = socket(iq(metadata, list(user([data, identity]))));
      expect(await verifyProviderPair(sock, pn, lid, alive, undefined, 'devices')).toBe('confirmed');
      expect(sock.executeUSyncQuery).toHaveBeenCalledOnce();
      const query = sock.executeUSyncQuery.mock.calls[0]![0];
      expect(query.context).toBe('message');
      expect(query.mode).toBe('query');
      expect(query.protocols.map(p => p.getQueryElement())).toEqual([
        { tag: 'devices', attrs: { version: '2' } }, { tag: 'lid', attrs: {} },
      ]);
      expect(query.users).toEqual([{ id: pn }]);
      expect(await run(single(devices(roster(device('0'))), identity))).toBe('confirmed');
      expect(await run(iq(list(user([data, { tag: 'lid', attrs: { val: pn } }], lid))))).toBe('confirmed');
      expect(await run(modern(lid, pn, identity))).toBe('confirmed');
      expect(await run(modern(lid, pn))).toBe('confirmed');
    });

    it('rejects all contradictory provider pairs even with a valid roster', async () => {
      const differentPn = '12025550124@s.whatsapp.net';
      for (const answer of [
        single(data, other), iq(list(user([data, identity], differentPn))),
        modern(lid, differentPn, identity), modern(lid, pn, other), modern(other.attrs.val, pn),
        modern(lid, pn, { tag: 'lid', attrs: { val: differentPn } }),
        modern(pn, differentPn, identity),
      ]) expect(await run(answer)).toBe('mismatch');
    });

    it('never infers a pair from an echo, invalid roster, partial reply or unsupported protocol', async () => {
      const valid = roster(device('0'));
      const row = user([data, identity]);
      for (const answer of [
        undefined, iq(), iq(list()), iq(list(row, row)), iq(list(row), list(row)),
        iq(list(row), { tag: 'side_list', attrs: {}, content: [row] }),
        iq(list(row), { tag: 'result', attrs: {}, content: [error] }),
        iq(list(row), { tag: 'result', attrs: {}, content: [other] }),
        iq(list(row), { tag: 'result', attrs: {}, content: [identity, identity] }),
        single(data), iq(list(user([data, identity], lid))), single(identity),
        single(data, contact, identity), single(data, data, identity), single(data, identity, identity),
        single(data, { tag: 'lid', attrs: {} }), single(data, { ...identity, content: [error] }),
        single(devices(), identity), single(devices(roster()), identity), single(devices(valid, valid), identity),
        single(devices(valid, keys, keys), identity), single(devices(valid, error), identity),
        single(devices(valid, { ...keys, content: [identity] }), identity),
        single(devices(roster(device('1'), device('1'))), identity),
        single(devices(roster({ tag: 'device', attrs: {} })), identity),
        single(devices(roster({ ...device('1'), content: [identity] })), identity),
        single(devices(roster({ tag: 'device', attrs: { id: '2', jid: pn } })), identity),
        ...['-1', '00', '01', '1.0', '256', '0x10', 'not-a-device'].map(id =>
          single(devices(roster(device(id))), identity)),
        Object.assign(new Error(), { isBoom: true, data: 501 }),
      ]) expect(await run(answer)).toBe('unavailable');
    });

    it('rejects a wrong query, partial page or rate limit and discloses only fixed reason codes', async () => {
      for (const attrs of [{ context: 'interactive' }, { mode: 'full' }, { last: 'false' }, { index: '1' }]) {
        const answer = single(data, identity);
        if (Array.isArray(answer.content)) Object.assign(answer.content[0]!.attrs, attrs);
        expect(await run(answer)).toBe('unavailable');
      }
      for (const answer of [
        iq(list(user([data, identity])), { tag: 'result', attrs: {}, content: [
          { tag: 'lid', attrs: {}, content: [{ tag: 'error', attrs: { code: '429', text: pn } }] },
        ] }),
        single({ ...data, attrs: { backoff: '60' } }, identity),
        Object.assign(new Error(pn), { data: 429 }),
      ]) {
        const notice = vi.fn();
        expect(await run(answer, notice)).toBe('unavailable');
        expect(notice.mock.calls.flat()).toEqual(expect.arrayContaining(['backoff']));
        expect(notice.mock.calls.flat().every(v => v === 'backoff' || v === 'invalidEnvelope')).toBe(true);
      }
    });

    it('requires a live authorization before and after response and rejects late or unparsed data', async () => {
      const sock = socket(single(data, identity));
      expect(await verifyProviderPair(sock, pn, lid, () => false, undefined, 'devices')).toBe('unavailable');
      expect(await verifyProviderPair(sock, lid, pn, alive, undefined, 'devices')).toBe('unavailable');
      expect(sock.executeUSyncQuery).not.toHaveBeenCalled();
      expect(await verifyProviderPair(sock, pn, lid, () => !sock.executeUSyncQuery.mock.calls.length,
        undefined, 'devices')).toBe('unavailable');
      const unparsed = { executeUSyncQuery: async () => ({ list: [{ id: pn, lid, devices: {} }], sideList: [] }) };
      expect(await verifyProviderPair(unparsed, pn, lid, alive, undefined, 'devices')).toBe('unavailable');
      const altered = { executeUSyncQuery: async (query: USyncQuery) => {
        const parsed = query.parseUSyncQueryResult(single(data, other))!;
        parsed.list[0]!.lid = lid;
        return parsed;
      } };
      expect(await verifyProviderPair(altered, pn, lid, alive, undefined, 'devices')).toBe('mismatch');
      vi.useFakeTimers({ toFake: ['performance'] });
      const late = run(single(data, identity));
      vi.advanceTimersByTime(15_000);
      expect(await late).toBe('unavailable');
    });
  });
});
