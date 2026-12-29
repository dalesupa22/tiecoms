/**
 * Los chats de Teams inventados del arnés (CH140, ?canales=1). `?teams=0`: no lo tengo conectado. `?teams=otra`: hay que volver a
 * conectarlo. Contesta lo mismo que /api/v1/teams/…, con las mismas reglas (people.ts).
 */
import { TEAMS, pendingIn, type AroundQuery, type ConversationDTO, type TeamsAccountDTO, type TeamsAroundDTO, type TeamsBookDTO, type TeamsConnectionDTO, type TeamsPersonDTO, type WaMessageDTO, type WaTalkDTO, type WaWithDTO } from '@tiecoms/contracts';

const H = 3600_000, D = 24 * H, now = Date.now(), iso = (ago: number) => new Date(now - ago).toISOString(), AL = 'andinalegal.example', NO = 'notariacentral.example';
/** Una cuenta de Teams: id · nombre · correo · quién es en chaggu. */
const WHO: Record<string, [string, string, string?]> = { valeria: ['Valeria Quispe', `vquispe@${AL}`, 'valeria'], gonzalo: ['Gonzalo Iturri', `giturri@${AL}`, 'gonzalo'], fiorella: ['Fiorella Campos', `fcampos@${AL}`, 'fiorella'], renzo: ['Renzo Palomino', `rpalomino@${AL}`, 'renzo'], noelia: ['Noelia Farfán', `nfarfan@${AL}`], hugo: ['Hugo Paredes', `hparedes@${NO}`, 'hugo'], ximena: ['Ximena L.', 'x.loayza@consultora.example'] };
type Line = [who: string | null, text: string, ago: number, more?: Partial<WaMessageDTO>];
const ONES: [string, Line[]][] = [
  ['valeria', [['valeria', 'Danny, ¿a las 3 por aquí para la cláusula 8?', 2 * D], [null, 'Dale, a las 3.', 2 * D - H], ['valeria', 'Te dejo el cuadro con los cambios.', 75 * 60_000, { files: [{ name: 'Cuadro de cambios.xlsx', url: 'https://example.com/cuadro' }] }], ['valeria', '¿El anexo de datos va con el contrato o aparte?', 70 * 60_000]]],
  ['noelia', [['noelia', 'Hola Danny, soy Noelia, de compras de Andina. ¿A nombre de quién va la orden?', 9 * H]]],
  ['gonzalo', [[null, 'Gonzalo, buen viaje.', 12 * D], ['gonzalo', 'Gracias, Danny.', 12 * D - H]]],
  ['ximena', [['ximena', 'Hola Danny, te escribo desde la cuenta de la consultora.', 5 * D]]],
];
const ROOMS: [string, string, string[], Line[]][] = [
  ['g-marco', 'Contrato marco 2027', ['valeria', 'gonzalo', 'fiorella', 'noelia'], [['gonzalo', 'Suban aquí la última versión, así no la perdemos.', 2 * D], ['valeria', 'Va la v4.', 1.9 * D, { files: [{ name: 'Contrato marco v4.docx', url: 'https://example.com/v4' }] }], ['noelia', 'La orden de compra sale el lunes.', 7 * H], ['Planner', '', 6 * H, { kind: 'card' }]]],
  ['g-quincenal', 'Seguimiento quincenal', ['valeria', 'gonzalo', 'renzo'], [['renzo', 'Muevo la reunión al martes.', 30 * H]]],
];

export function teamsDeEjemplo(q: URLSearchParams, about: { me: string; conv: (id: string) => ConversationDTO; done: ReadonlyMap<string, number> }) {
  let status: TeamsConnectionDTO['status'] = q.get('teams') === '0' ? 'none' : q.get('teams') === 'otra' ? 'reconnect' : 'active';
  const owners = new Map(Object.entries(WHO).flatMap(([id, [, , person]]) => (person ? [[id, person] as const] : []))), no = new Set<string>(), links: Record<string, Record<string, 'linked' | 'hidden'>> = { 'al-contratos': { 'g-marco': 'linked' } };
  const say = (id: string, l: Line[]): WaMessageDTO[] => l.map(([who, body, ago, more], n) => ({ id: `${id}-${n}`, fromMe: who === null, author: who && (WHO[who]?.[0] ?? who), ...(who && owners.has(who) ? { personId: owners.get(who) } : {}), kind: 'text', body, sentAt: iso(ago), ...more }));
  const msgs = Object.fromEntries([...ONES.map(([who, l]) => [`t-${who}`, say(who, l)] as const), ...ROOMS.map(([id, , , l]) => [id, say(id, l)] as const)]);
  const base = { accountId: TEAMS, accountLabel: 'Teams', accountKind: 'business' as const, accountStatus: 'connected' as const, sendEnabled: true, phone: null, webUrl: 'https://example.com/teams' };
  const last = (id: string): WaTalkDTO['last'] => { const x = msgs[id]!.at(-1)!; return { mine: x.fromMe, author: x.author, kind: 'text', text: x.body || 'Tarjeta', at: x.sentAt }; };
  const one = ([who]: (typeof ONES)[number]): WaTalkDTO => {
    const id = `t-${who}`, [name, email] = WHO[who]!, heard = msgs[id]!.findLast((m) => !m.fromMe), x = pendingIn(msgs[id]!.map((m) => ({ mine: m.fromMe, at: m.sentAt, text: m.body, body: m.body })).reverse(), [name], about.done.get(id));
    return { ...base, jid: id, name, isGroup: false, participants: null, personId: owners.get(who) ?? null, unread: who === 'noelia' ? 1 : 0, last: last(id), heard: heard ? { at: heard.sentAt, text: heard.body } : null, owed: x && { at: x.at, text: x.body }, owner: { id: who, email } };
  };
  const room = ([id, name, who]: (typeof ROOMS)[number], common = 0): WaTalkDTO => ({ ...base, jid: id, name, isGroup: true, participants: who.length + 1, personId: null, unread: 0, last: last(id), heard: null, owed: null, common });
  const newest = (l: WaTalkDTO[]) => l.sort((a, b) => (b.last?.at ?? '').localeCompare(a.last?.at ?? '')), ones = () => ONES.map(one), isIn = (r: (typeof ROOMS)[number], who: readonly string[]) => r[2].filter((x) => who.includes(owners.get(x) ?? '')).length;
  const withThem = (who: string[], chat: ConversationDTO | null): WaWithDTO => {
    const put = chat ? links[chat.id] ?? {} : {}, direct = !chat || chat.kind === 'direct', linked = [...ones(), ...ROOMS.map((r) => room(r))].filter((x) => put[x.jid] === 'linked').map((x) => ({ ...x, linked: true }));
    return { accounts: [{ id: TEAMS, label: 'Teams', kind: 'business', status: 'connected', ready: true, sendEnabled: true, phone: null }], numbers: [], chats: newest([...linked, ...(direct ? ones().filter((x) => !put[x.jid] && who.includes(x.personId ?? '')) : [])]),
      groups: ROOMS.map((r) => room(r, isIn(r, who))).filter((x) => !put[x.jid] && x.common! >= (chat ? 3 : 1) && chat?.kind !== 'direct') };
  };
  const around = (x: AroundQuery): TeamsAroundDTO => {
    const who = x.people ?? [], theirs = (k: string) => who.includes(owners.get(k) ?? '') || (!!x.orgs?.includes('andina') && WHO[k]![1].endsWith(AL)), rows = new Map<string, TeamsPersonDTO>();
    const row = (k: string) => { const r = rows.get(k) ?? { id: k, name: WHO[k]![0], email: WHO[k]![1], personId: owners.get(k) ?? null, jid: null, said: null, groups: 0 }; rows.set(k, r); return r; };
    const chats = ONES.filter(([k]) => theirs(k)), rooms = ROOMS.filter((r) => r[2].filter(theirs).length >= 2);
    for (const [k] of chats) { const r = row(k), m = msgs[`t-${k}`]!.at(-1)!; r.jid = `t-${k}`; if (!m.fromMe) r.said = { at: m.sentAt, text: m.body, jid: r.jid, group: null }; }
    for (const [id, name, l] of rooms) for (const k of l) { const r = row(k), m = msgs[id]!.findLast((y) => y.author === r.name); r.groups++; if (m && m.sentAt > (r.said?.at ?? '')) r.said = { at: m.sentAt, text: m.body, jid: id, group: name }; }
    return { people: [...rows.values()], chats: newest(chats.map(one)), groups: newest(rooms.map((r) => room(r))) };
  };
  /** undefined: no es de Teams. */
  return async (path: string, init: { method?: string; json?: any }): Promise<unknown> => {
    if (!path.startsWith('/teams/')) return undefined;
    if (path === '/teams/connection') { if (init.method === 'DELETE') status = 'none'; return { available: true, unavailableReason: null, status, accountEmail: status === 'none' ? null : about.me, displayName: 'Danny Suárez' } satisfies TeamsConnectionDTO; }
    if (path === '/teams/with') return { available: true, status, email: about.me, people: ones().flatMap((x) => x.personId ?? []), chats: Object.keys(links).filter((k) => Object.values(links[k]!).includes('linked')) } satisfies TeamsBookDTO;
    if (status !== 'active') throw Object.assign(new Error('Vuelve a conectar Teams.'), { status: 409, code: status === 'none' ? 'not_connected' : 'reconnect_required' });
    if (path === '/teams/with/many') return around(init.json);
    if (path.startsWith('/teams/with/chats')) { const w = decodeURIComponent(path.split('q=')[1] ?? '').toLowerCase(); return { chats: newest([...ones(), ...ROOMS.map((r) => room(r))]).filter((x) => `${x.name} ${x.owner?.email ?? ''}`.toLowerCase().includes(w)) }; }
    const [, where, id, extra] = /^\/teams\/with\/(person|chat)\/([\w-]+)(?:\/(\w+))?/.exec(path) ?? [], chat = /^\/teams\/chats\/([^/]+)\/messages/.exec(path), at = chat && decodeURIComponent(chat[1]!);
    if (extra === 'suggest') return { suggestions: id === 'ximena' && !owners.has('ximena') && !no.has('ximena') ? [{ id: 'ximena', name: WHO.ximena![0], email: WHO.ximena![1], loose: true } satisfies TeamsAccountDTO] : [] };
    if (extra === 'account') { if (init.json.yes) owners.set(init.json.id, id!); else { owners.delete(init.json.id); no.add(init.json.id); } return { ok: true }; }
    if (extra === 'link') { const l = (links[id!] ??= {}); if (init.json.state) l[init.json.chatId] = init.json.state; else delete l[init.json.chatId]; return { ok: true }; }
    if (where) return where === 'person' ? withThem([id!], null) : withThem(about.conv(id!).memberIds.filter((x) => x !== 'danny'), about.conv(id!));
    if (at && msgs[at]) {
      if (init.method !== 'POST') return { messages: [...msgs[at]!], hasMore: false };
      await new Promise((r) => setTimeout(r, Number(q.get('envio') ?? 700)));
      if (q.get('falla') === '1') throw Object.assign(new Error('Teams no respondió. Intenta otra vez.'), { status: 502, code: 'provider_unreachable' });
      const m = { id: crypto.randomUUID(), fromMe: true, author: null, kind: 'text', body: init.json.text, sentAt: new Date().toISOString() } as WaMessageDTO;
      msgs[at]!.push(m);
      return { id: m.id };
    }
    return undefined;
  };
}
