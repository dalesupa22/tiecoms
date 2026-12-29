import { USyncQuery, type BinaryNode } from 'baileys';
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
});
