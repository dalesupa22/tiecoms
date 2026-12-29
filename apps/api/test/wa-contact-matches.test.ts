import { describe, expect, it } from 'vitest';
import { matchContactExclusions } from '../src/modules/wa-contact-matches.ts';

const a = { lid: '1234567@lid', pn: '12025550123@s.whatsapp.net' };
const b = { lid: '1234568@lid', pn: '12025550124@s.whatsapp.net' };
const c = { lid: '1234569@lid', pn: '12025550125@s.whatsapp.net' };
const action = (index: unknown, value: unknown) => ({ index, syncAction: { value } });
const direct = (pair = a, pnJid?: string | null) =>
  action(['contact', pair.pn], { contactAction: { lidJid: pair.lid, pnJid } });
const byLid = (pair = a, index = pair.lid) =>
  action(['contact', index], { contactAction: { lidJid: pair.lid, pnJid: pair.pn } });
const inverse = (pair = a) => action(['pn_for_lid_chat', pair.lid], { pnForLidChatAction: { pnJid: pair.pn } });

describe('verified contact exclusion matching', () => {
  it('separates regular LID mappings from unrelated actions and rejects contradictions', () => {
    const mapping=(pair=a,key='pnForLidChat')=>action([key,pair.lid],{pnForLidChatAction:{pnJid:pair.pn}});
    const unrelated={index:['label_jid',a.lid],get syncAction(){throw new Error('unrelated record');}};
    const items=[unrelated,mapping(),mapping(b,'pnForLid'),mapping(c)];
    expect(matchContactExclusions([a,b],items,'regular')).toEqual(new Map([[a.lid,'confirmed'],[b.lid,'confirmed']]));
    expect(matchContactExclusions([a,b],items,'critical_unblock_low')).toEqual(new Map([[a.lid,'unavailable'],[b.lid,'unavailable']]));
    expect(matchContactExclusions([a],[direct(),inverse()],'regular').get(a.lid)).toBe('unavailable');
    const conflict=mapping({...a,pn:b.pn});
    for(const records of [[...items,conflict],[conflict,...items]]) {
      expect(matchContactExclusions([a,b],records,'regular')).toEqual(new Map([[a.lid,'mismatch'],[b.lid,'mismatch']]));
    }
  });
  it('matches either explicit direction, permits coherent duplicates and retains candidates only', () => {
    function* mutations() {
      yield direct(a, null);
      yield direct(a, a.pn);
      yield inverse(b);
      yield direct(c);
    }
    expect(matchContactExclusions([a, b], mutations())).toEqual(new Map([
      [a.lid, 'confirmed'], [b.lid, 'confirmed'],
    ]));
  });

  it('accepts LID-indexed contacts with both exact fields and a matching index', () => {
    expect(matchContactExclusions([a, b], [byLid(), byLid(c), byLid(b), inverse(b)])).toEqual(new Map([
      [a.lid, 'confirmed'], [b.lid, 'confirmed'],
    ]));
  });

  it('does not infer a pair from partial records, unknown indexes or noncanonical identifiers', () => {
    const contactAction = { lidJid: a.lid, pnJid: a.pn };
    for (const mutation of [
      ...[{}, { lidJid: a.lid }, { pnJid: a.pn }, { lidJid: null, pnJid: a.pn },
        { lidJid: a.lid, pnJid: null }, { lidJid: a.lid, pnJid: '12025550123:1@s.whatsapp.net' }]
        .map(fields => action(['contact', a.lid], { contactAction: fields })),
      action(['unrelated', a.lid], { contactAction }),
      action(['unrelated', a.lid], { pnForLidChatAction: { pnJid: a.pn } }),
      action(['contact', a.lid], { pnForLidChatAction: { pnJid: a.pn } }),
      action(['contact', a.lid, 'extra'], { contactAction }),
      byLid(a, '1234567:1@lid'),
    ]) {
      expect(matchContactExclusions([a], [mutation]).get(a.lid)).toBe('unavailable');
    }
  });

  it('ignores missing, reversed, unrelated and noncanonical mappings', () => {
    const mutations = [
      null, {}, { index: 'contact' }, action(['contact', a.pn], { contactAction: {} }),
      action(['contact', a.pn], { pnForLidChatAction: { pnJid: a.pn } }),
      action(['unrelated', a.pn], { contactAction: { lidJid: a.lid } }),
      action(['contact', a.pn, 'extra'], { contactAction: { lidJid: a.lid } }),
      direct({ ...a, pn: '12025550123:1@s.whatsapp.net' }), direct({ ...a, lid: '1234567:1@lid' }),
      inverse({ ...a, pn: '12025550123' }), inverse({ ...a, lid: '1234567@g.us' }), direct(b),
    ];
    expect(matchContactExclusions([a], mutations)).toEqual(new Map([[a.lid, 'unavailable']]));
    expect(matchContactExclusions([a], [])).toEqual(new Map([[a.lid, 'unavailable']]));
  });

  it('gives conflicts on either identifier precedence irrespective of order', () => {
    for (const pair of [{ lid: a.lid, pn: c.pn }, { lid: c.lid, pn: a.pn }]) {
      for (const conflict of [direct(pair), inverse(pair), byLid(pair)]) {
        for (const mutations of [[byLid(), conflict, inverse(b)], [conflict, inverse(), direct(b)]]) {
          expect(matchContactExclusions([a, b], mutations)).toEqual(new Map([
            [a.lid, 'mismatch'], [b.lid, 'confirmed'],
          ]));
        }
      }
    }
  });

  it('rejects crossed pairs, contradictory identifiers and incompatible actions in either order', () => {
    for (const conflict of [
      direct({ ...a, pn: b.pn }), inverse({ ...a, pn: b.pn }), direct(a, b.pn),
      byLid({ ...a, pn: b.pn }), byLid(a, b.lid), byLid({ ...a, lid: b.lid }, a.lid),
      action(['contact', a.lid], { contactAction: { pnJid: b.pn } }),
      action(['contact', a.lid], { contactAction: { lidJid: a.lid, pnJid: a.pn }, pnForLidChatAction: { pnJid: b.pn } }),
      action(['contact', a.pn], { contactAction: { lidJid: a.lid }, pnForLidChatAction: { pnJid: b.pn } }),
    ]) {
      for (const mutations of [[direct(), conflict, inverse(b)], [conflict, byLid(), byLid(b)]]) {
        expect(matchContactExclusions([a, b], mutations)).toEqual(new Map([
          [a.lid, 'mismatch'], [b.lid, 'mismatch'],
        ]));
      }
    }
  });

  it('does not accept ambiguous or invalid candidate lists or scan without valid candidates', () => {
    for (const duplicate of [{ ...a, pn: b.pn }, { ...a, lid: b.lid }]) {
      const result = matchContactExclusions([a, duplicate], [direct()]);
      expect([...result.values()].every(status => status === 'mismatch')).toBe(true);
    }
    const blocked = { *[Symbol.iterator](): Generator<unknown> { throw new Error('unexpected access'); } };
    expect(matchContactExclusions([], blocked).size).toBe(0);
    expect(matchContactExclusions([{ ...a, pn: 'bad' }], blocked).get(a.lid)).toBe('unavailable');
  });

  it('never reads other fields, enumerates actions or touches names or chat data', () => {
    function only(target: Record<string, unknown>) {
      return new Proxy(target, {
        get(obj, field) {
          if (!Object.hasOwn(obj, field)) throw new Error('unrelated field read');
          return Reflect.get(obj, field);
        },
        ownKeys() { throw new Error('unexpected enumeration'); },
      });
    }
    const directOnly = only({ contactAction: only({ lidJid: a.lid, pnJid: null }), pnForLidChatAction: null });
    const inverseOnly = only({ contactAction: null, pnForLidChatAction: only({ pnJid: b.pn }) });
    expect(matchContactExclusions([a, b], [
      only({ index: ['contact', a.pn], syncAction: only({ value: directOnly }) }),
      only({ index: ['pn_for_lid_chat', b.lid], syncAction: only({ value: inverseOnly }) }),
    ])).toEqual(new Map([[a.lid, 'confirmed'], [b.lid, 'confirmed']]));
  });
});
