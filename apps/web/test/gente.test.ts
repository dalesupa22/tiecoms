import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContactAddressDTO, MailAroundDTO, MailPersonDTO, MailThreadDTO, PersonSaidDTO, SaidDTO, TeamsAroundDTO, TeamsPersonDTO, WaAroundDTO, WaPersonDTO, WaTalkDTO } from '@tiecoms/contracts';

/** La gente de una relación (docs/GRUPOS.md › Su gente) y «Ya está». Todo inventado. */
const api = vi.hoisted(() => ({ owedDone: vi.fn(), waAround: vi.fn(), mailAround: vi.fn(), peopleSaid: vi.fn(), mailBook: vi.fn(), waBook: vi.fn() }));
vi.mock('../src/app-client.ts', () => ({ client: { ...api, getSessionIdentity: () => 'yo', subscribeWaPrivacy: () => {}, isWaChatVisible: () => true, getState: () => ({ data: { features: { mail: true } } }) } }));
const { crews, dues, finds, gather, mailsOfSeeds, sameFirm, signOf, waitingList } = await import('../src/gente.ts');
const { canales, loadBook, loadMailAround, loadSaid, loadWaAround, loadWaBook, settle } = await import('../src/canales.ts');

const at = (min: number) => new Date(Date.UTC(2026, 11, 20, 12, 0) - min * 60_000).toISOString();
const org = (id: string, name: string, more = {}) => ({ id, name, verifiedDomain: `${id}.example`, ...more });
const human = (id: string, name: string, orgId: string | null, title: string | null = null) => ({ id, name, orgId, title, kind: 'human' });
const chat = (id: string, name: string, memberIds: string[], more = {}) => ({ id, name, kind: 'group', memberIds, lastMessageAt: at(0), ...more });
const d = (more = {}) => ({
  me: { id: 'yo' }, organizations: [org('mia', 'Mi Empresa', { myRole: 'owner' }), org('sur', 'Sur Legal'), org('not', 'Notaría')],
  people: [human('yo', 'Yo Mismo', 'mia'), human('eva', 'Eva Paz', 'mia'), human('ana', 'Ana Torres', 'sur', 'Socia'), human('luz', 'Luz Mora', 'sur'), human('leo', 'Leo Ruiz', 'not')],
  conversations: [chat('g1', 'Contratos', ['yo', 'eva', 'ana', 'luz']), { ...chat('dm', '', ['yo', 'ana']), kind: 'direct' }], ...more,
}) as any;
const words = { title: (c: any) => c.name as string, text: (x: any) => x.body as string };
const wrote = (conversationId: string, authorId: string, body: string, min: number) => ({ conversationId, messageId: `${authorId}${min}`, seq: 1, authorId, body, createdAt: at(min) }) as unknown as SaidDTO;
const talk = (phone: string, more: Partial<WaTalkDTO> = {}) => ({ accountId: 'a1', jid: `${phone}@s.whatsapp.net`, phone, name: 'X', isGroup: false, unread: 0, personId: null, owed: null, last: { mine: false, author: null, kind: 'text', text: 'hola', at: at(50) }, heard: { at: at(50), text: 'hola' }, ...more }) as WaTalkDTO;
const waOne = (phone: string, name: string | null, more: Partial<WaPersonDTO> = {}): WaPersonDTO => ({ phone, name, personId: null, orgId: null, chat: null, said: null, groups: 0, ...more });
const mailOne = (email: string, name: string | null, more: Partial<MailPersonDTO> = {}): MailPersonDTO => ({ email, name, personId: null, ours: false, threads: 1, said: null, ...more });
const thread = (id: string, email: string, min: number, owed = true, snippet = '¿Lo ven?') => ({ provider: 'google', id, accountEmail: 'yo@mia.example', subject: `Asunto ${id}`, mails: 2, people: [], unread: false, owed, last: { from: { email, name: null }, mine: false, ours: false, snippet, at: at(min) } }) as unknown as MailThreadDTO;
const wa = (people: WaPersonDTO[], chats: WaTalkDTO[] = []) => ({ accounts: [], people, chats, groups: [] }) as WaAroundDTO;
const mail = (people: MailPersonDTO[], threads: MailThreadDTO[] = []) => ({ people, threads, domains: [], next: null, failed: [], accounts: 1, known: 1, others: 1 }) as unknown as MailAroundDTO;
const place = (more = {}) => { const x = d(); return { people: ['ana', 'luz', 'eva'], chats: x.conversations.filter((c: any) => c.id === 'g1'), ...more }; };

describe('una persona, aunque escriba por tres lados', () => {
  it('sus dos celulares, su correo y chaggu son la misma tarjeta, con lo último que dijo', () => {
    const list = gather(d(), place(), {
      said: [{ personId: 'ana', said: wrote('g1', 'ana', 'Subí el acta', 40), owed: null }],
      wa: wa([waOne('573001', 'Ana', { personId: 'ana' }), waOne('573002', 'Ana casa', { personId: 'ana', said: { at: at(20), text: 'Ya voy', accountId: 'a1', jid: 'j', group: null } })], [talk('573001'), talk('573002')]),
      mail: mail([mailOne('ana@sur.example', 'Ana Torres', { said: { at: at(30), snippet: 'Va el contrato', subject: 'Contrato', provider: 'google', threadId: 't1' } })]),
    }, words);
    const ana = list.filter((f) => f.name.startsWith('Ana'));
    expect(ana).toHaveLength(1);
    expect(ana[0]).toMatchObject({ phones: ['573001', '573002'], mails: ['ana@sur.example'], role: 'Socia', said: { via: 'whatsapp', text: 'Ya voy' } });
    expect([...ana[0]!.via]).toEqual(['chaggu', 'whatsapp', 'mail']); expect(ana[0]!.talks).toHaveLength(2);
  });
  it('sin que me lo digan solo se une por un nombre que no tenga otro igual', () => {
    const one = gather(d(), place(), { wa: wa([waOne('573009', 'Eva Paz')]) }, words);
    // Eva es de mi empresa: en un grupo de WhatsApp de la relación sale con su nombre, no como alguien nuevo de afuera.
    expect(one.filter((f) => f.name === 'Eva Paz')).toHaveLength(1);
    const twins = d({ people: [...d().people, human('ana2', 'Ana Torres', 'sur')] });
    expect(gather(twins, place({ people: ['ana', 'ana2'] }), { mail: mail([mailOne('at@x.example', 'Ana Torres')]) }, words)).toHaveLength(3);
  });
  it('quien no está en chaggu va con la empresa de su correo; uno personal no dice de dónde es', () => {
    const list = gather(d(), place({ people: [] }), { mail: mail([mailOne('r@sur.example', 'Rosa'), mailOne('b@banco.example', 'Beto'), mailOne('c@gmail.com', 'Caro')]) }, words);
    expect(list.map((f) => [f.name, f.firm?.name ?? null, f.quiet])).toEqual([['Beto', 'Banco', true], ['Caro', null, true], ['Rosa', 'Sur Legal', true]]);
  });
  it('de quien solo está en mi WhatsApp digo yo de qué empresa es; si ya se sabe por su correo, vale su correo', () => {
    const said = { at: at(5), text: 'Dejé el sobre', accountId: 'a1', jid: 'j', group: null };
    const list = gather(d(), place({ people: [] }), { wa: wa([waOne('573005', 'Edgar Sur', { orgId: 'sur', said }), waOne('573006', 'Caro Díaz', { orgId: 'sur', said }), waOne('573007', 'Beto Ruiz', { orgId: 'sur', said }), waOne('573008', 'Nadie', { said })]),
      mail: mail([mailOne('caro@gmail.com', 'Caro Díaz'), mailOne('beto@banco.example', 'Beto Ruiz')]) }, words);
    expect(Object.fromEntries(list.map((f) => [f.name, f.firm?.name ?? null]))).toEqual({ 'Edgar Sur': 'Sur Legal', 'Caro Díaz': 'Sur Legal', 'Beto Ruiz': 'Sur Legal', Nadie: null });
  });
  it('lo que le agregué a alguien de afuera va con esa persona: su número, lo que pide por ahí y su otro correo', () => {
    const put = (outside: string, channel: 'mail' | 'whatsapp', address: string): ContactAddressDTO => ({ id: address, personId: null, outside, channel, address, label: 'work' });
    const ROSA = 'm:r@sur.example', people = mail([mailOne('rosa.casa@gmail.com', 'Rosita', { said: { at: at(9), snippet: 'Desde mi casa', subject: 'S', provider: 'google', threadId: 't9' } }), mailOne('r@sur.example', 'Rosa Gil')]), ask = { at: at(4), text: '¿Llegó el sobre?' };
    const got = (book: ContactAddressDTO[], more = {}) => gather(d(), place({ people: [] }), { mail: people, wa: { ...wa([]), outside: [talk('573008', { name: 'Rosa', owed: ask, last: { mine: true, author: null, kind: 'text', text: 'Ya te digo', at: at(1) }, heard: ask })], ...more } as WaAroundDTO, book }, words);
    // Sin decirlo, son dos personas; y su chat de WhatsApp no se sabe de quién es.
    expect(got([]).map((f) => [f.name, f.mails, f.phones])).toEqual([['Rosita', ['rosa.casa@gmail.com'], []], ['Rosa Gil', ['r@sur.example'], []]]);
    const [f, ...rest] = got([put(ROSA, 'whatsapp', '573008'), put(ROSA, 'mail', 'rosa.casa@gmail.com')]);
    expect(rest).toEqual([]);
    expect(f).toMatchObject({ key: ROSA, name: 'Rosa Gil', firm: { name: 'Sur Legal' }, mails: ['r@sur.example', 'rosa.casa@gmail.com'], phones: ['573008'], quiet: false, said: { via: 'whatsapp', text: '¿Llegó el sobre?' } });
    expect([...f!.via].sort()).toEqual(['mail', 'whatsapp']); expect(f!.saved.map((c) => c.address)).toEqual(['573008', 'rosa.casa@gmail.com']);
    expect(f!.talks).toHaveLength(1); expect(waitingList([f!]).map((w) => [w.s.via, w.s.text])).toEqual([['whatsapp', '¿Llegó el sobre?']]);
    // Si además escribe en un grupo de la relación, sigue siendo una sola, y su chat sale una sola vez.
    const both = got([put(ROSA, 'whatsapp', '573008')], { people: [waOne('573008', 'Rosa de Sur', { said: { at: at(2), text: 'Va', accountId: 'a1', jid: 'g', group: 'Cobros' } })], chats: [talk('573008', { name: 'Rosa', owed: ask })] });
    expect(both.filter((x) => x.phones.length)).toMatchObject([{ key: ROSA, name: 'Rosa Gil', phones: ['573008'], said: { text: 'Va' } }]); expect(both.find((x) => x.key === ROSA)!.talks).toHaveLength(1);
    // Lo de alguien que no es de esta relación no sale aquí.
    expect(got([put('m:x@otra.example', 'whatsapp', '573008')]).every((x) => !x.phones.length && !x.saved.length)).toBe(true);
  });
  it('a quien le mandé el enlace por WhatsApp ya está invitada, mientras el enlace sirva', () => {
    const got = (days: number) => gather(d(), place({ people: [] }), { wa: wa([waOne('573005', 'Edgar')], [talk('573005', { invited: new Date(Date.now() - days * 86_400_000).toISOString() })]) }, words)[0]!.invited;
    expect([got(1), got(13), got(15)]).toEqual([expect.any(String), expect.any(String), null]);
  });
  it('quien es del grupo y no ha escrito se ve; quien solo estuvo en copia queda aparte, aunque esté en chaggu', () => {
    const list = gather(d(), place(), { mail: mail([mailOne('leo@not.example', 'Leo Ruiz', { personId: 'leo' })]) }, words);
    expect(list.map((f) => [f.personId, f.quiet])).toEqual([['ana', false], ['eva', false], ['leo', true], ['luz', false]]);
  });
});

describe('la gente de una empresa que no está en chaggu', () => {
  const names = (c: { list: { name: string }[]; quiet: { name: string }[] }) => [...c.list, ...c.quiet].map((f) => f.name).sort();
  it('una marca con dominio en dos países es una sola empresa, y su página las junta', () => {
    const list = gather(d(), place({ people: [] }), { mail: mail([mailOne('a@andina.pe', 'Aldo Paz'), mailOne('b@andina.cl', 'Bea Gil'), mailOne('c@otra.example', 'Ciro Luz'), mailOne('eva@mia.example', 'Eva Paz', { ours: true })]) }, words);
    const [first, second, mine] = crews(list, 'at:andina.cl,andina.pe');
    expect([first!.key, first!.at.slice().sort(), names(first!)]).toEqual(['at:andina.cl,andina.pe', ['andina.cl', 'andina.pe'], ['Aldo Paz', 'Bea Gil']]); expect(names(second!)).toEqual(['Ciro Luz']); expect(mine!.ours).toBe(true);
    const of = sameFirm(list), firm = (n: string) => list.find((f) => f.name === n)!.firm!; expect(of(firm('Aldo Paz'))).toBe(of(firm('Bea Gil'))); expect(of(firm('Aldo Paz'))).not.toBe(of(firm('Ciro Luz')));
  });
  it('si esa marca está en chaggu es ella; si hay dos que se llaman igual, no se adivina cuál', () => {
    const near = { organizations: [...d().organizations, org('andina', 'Andina', { verifiedDomain: 'andina.pe' })] }, people = mail([mailOne('a@andina.pe', 'Aldo Paz'), mailOne('b@andina.cl', 'Bea Gil')]);
    expect(crews(gather(d(near), place({ people: [] }), { mail: people }, words)).map((c) => [c.key, names(c)])).toEqual([['org:andina', ['Aldo Paz', 'Bea Gil']]]);
    const two = { organizations: [...near.organizations, org('andina2', 'Andina', { verifiedDomain: 'andina.com' })] }, list = gather(d(two), place({ people: [] }), { mail: mail([mailOne('a@andina.pe', 'Aldo Paz'), mailOne('b@andina.cl', 'Bea Gil'), mailOne('c@andina.com', 'Ciro Luz')]) }, words);
    expect(crews(list).map((c) => names(c)).sort()).toEqual([['Aldo Paz'], ['Bea Gil'], ['Ciro Luz']]);
  });
  it('un correo que vino sin nombre es de quien se llama así, aunque ahora escriba desde otra empresa', () => {
    const list = (...people: MailPersonDTO[]) => gather(d(), place({ people: [] }), { mail: mail(people) }, words).map((f) => [f.name, f.mails, f.firm?.name]);
    const now = mailOne('rosa.delrio@andina-dev.co', 'Rosa Del Río'), old = mailOne('rosa.delrio@andina.pe', null);
    expect(list(now, old)).toEqual([['Rosa Del Río', [now.email, old.email], 'Andina-dev']]);
    // En el otro orden también: se queda con el nombre, no con el correo.
    expect(list(old, now)).toEqual([['Rosa Del Río', [old.email, now.email], 'Andina']]);
    // Dos que podrían ser, el buzón de dos empresas o dos nombres con las mismas letras no se juntan.
    expect(list(now, mailOne('delrio.rosa@sur-dos.co', 'Delrio Rosa Inés'), mailOne('info@andina.pe', null), mailOne('info@andina-dev.co', null)).length).toBe(4);
    expect(list(mailOne('a@andina.pe', 'Ana Mora'), mailOne('b@andina.pe', 'Ana Roma')).length).toBe(2);
    expect(list(mailOne('a@andina.pe', 'Ana Mora'), mailOne('b@andina.pe', 'Ana Roma'), mailOne('ana.mora@casa.example', null)).length).toBe(3);
  });
  it('quien manda publicidad no sale como una persona, salvo que ya lo sea en chaggu', () => {
    const list = gather(d(), place({ people: [] }), { mail: mail([mailOne('promos@andina.pe', 'Andina Ofertas', { auto: true }), mailOne('ana@sur.example', 'Ana Torres', { auto: true, personId: 'ana' }), mailOne('ventas@andina.pe', 'Ventas')]) }, words);
    expect(list.map((f) => [f.name, f.desk])).toEqual([['Ana Torres', false], ['Ventas', true]]);
  });
});

describe('la ficha de quien se conoce por un correo', () => {
  const ROSA = { via: 'mail' as const, addresses: ['rosa@andina-dev.co', 'rosa@andina.pe'], name: 'Rosa Vela' }, only = { people: [], chats: [], seeds: [ROSA] };
  const put = (outside: string, channel: 'mail' | 'whatsapp', address: string): ContactAddressDTO => ({ id: address, personId: null, outside, channel, address, label: 'work' });
  it('existe desde el comienzo, con sus dos correos y la empresa del que usa ahora', () => {
    const [f, ...rest] = gather(d(), only, {}, words); expect(rest).toEqual([]);
    expect([f!.name, f!.mails, f!.firm?.key, f!.personId]).toEqual(['Rosa Vela', ['rosa@andina-dev.co', 'rosa@andina.pe'], 'at:andina-dev.co', null]);
  });
  it('lo que llega después va con ella, y sus colegas aparte; su cargo sale de su firma', () => {
    const list = gather(d(), only, { signs: { 'rosa@andina.pe': { role: 'Gerente de Compras', phones: ['300 555 0101'] } }, mail: mail([mailOne('rosa@andina.pe', 'Rosa V.', { said: { at: at(9), snippet: 'Va el pago', subject: 'S', provider: 'google', threadId: 't9' } }), mailOne('leo@andina.pe', 'Leo Mora')]) }, words), rosa = list.find((f) => f.name === 'Rosa Vela')!;
    expect(list).toHaveLength(2); expect(rosa).toMatchObject({ role: 'Gerente de Compras', sign: { phones: ['300 555 0101'] }, said: { via: 'mail', text: 'Va el pago' } });
  });
  it('el cargo que tiene en chaggu vale más que el de su firma', () => {
    expect(gather(d(), place(), { signs: { 'ana@sur.example': { role: 'Pasante', phones: [] } }, mail: mail([mailOne('ana@sur.example', 'Ana Torres', { personId: 'ana' })]) }, words).find((f) => f.personId === 'ana')!.role).toBe('Socia');
  });
  it('se le busca por los correos que se le vieron y por los que yo le agregué', () => {
    const saved = [put('m:rosa@andina.pe', 'mail', 'rosa.casa@gmail.com'), put('m:rosa@andina.pe', 'whatsapp', '573005550101'), put('m:otra@andina.pe', 'mail', 'otra.casa@gmail.com')];
    expect(mailsOfSeeds([ROSA], saved)).toEqual(['rosa@andina-dev.co', 'rosa@andina.pe', 'rosa.casa@gmail.com']);
    // Por su número también, esté escrito como lo guarde WhatsApp en México, Argentina o Brasil.
    expect(mailsOfSeeds([{ via: 'whatsapp', addresses: ['5215512345678'], name: 'Rosa' }], [put('w:525512345678', 'mail', 'rosa@andina.mx')])).toEqual(['rosa@andina.mx']); expect(mailsOfSeeds([ROSA], null)).toEqual(ROSA.addresses);
  });
  it('de sus dos correos, el cargo más reciente y todos sus teléfonos', () => {
    expect(signOf({ 'rosa@andina-dev.co': { role: 'Directora', phones: ['1'] }, 'rosa@andina.pe': { role: 'Gerente', phones: ['1', '2'] } }, ['rosa@andina.pe', 'rosa@andina-dev.co'])).toEqual({ role: 'Directora', phones: ['1', '2'] }); expect(signOf(undefined, ['x@y.example'])).toBeNull();
  });
});

describe('quien también está en Teams', () => {
  const account = (id: string, name: string, email: string | null, more: Partial<TeamsPersonDTO> = {}): TeamsPersonDTO => ({ id, name, email, personId: null, jid: `19:${id}`, said: { at: at(6), text: '¿Lo firmamos?', jid: `19:${id}`, group: null }, groups: 0, ...more });
  const teams = (...people: TeamsPersonDTO[]) => ({ people, chats: people.map((p) => ({ ...talk(''), accountId: 'teams', jid: p.jid!, phone: null, owed: { at: at(6), text: '¿Lo firmamos?' } })), groups: [] }) as TeamsAroundDTO;
  it('con el correo de su empresa es la misma tarjeta, y lo que pide por Teams espera como lo demás', () => {
    const list = gather(d(), place(), { mail: mail([mailOne('ana@sur.example', 'Ana Torres')]), teams: teams(account('u1', 'Ana Torres (Sur)', 'Ana@Sur.example')) }, words), ana = list.filter((f) => f.name.startsWith('Ana'));
    expect(ana).toHaveLength(1); expect(ana[0]).toMatchObject({ personId: 'ana', mails: ['ana@sur.example'], accounts: ['u1'], said: { via: 'teams' } }); expect([...ana[0]!.via]).toContain('teams');
    expect(waitingList(list).map((w) => [w.f.name, w.s.via, w.s.text])).toEqual([['Ana Torres', 'teams', '¿Lo firmamos?']]); expect(dues(ana[0]!).map((x) => x.via)).toEqual(['teams']);
  });
  it('sin un correo confirmado queda aparte: el nombre lo pudo escribir cualquiera', () => {
    const list = gather(d(), place(), { teams: teams(account('u9', 'Ana Torres', null)) }, words).filter((f) => f.name === 'Ana Torres');
    expect(list.map((f) => [f.personId, f.accounts, f.firm?.name ?? null])).toEqual(expect.arrayContaining([['ana', [], 'Sur Legal'], [null, ['u9'], null]])); expect(list).toHaveLength(2);
  });
  it('quien dije que es esa cuenta, es; y alguien callado en un grupo no tiene chat que abrir', () => {
    const list = gather(d(), place(), { teams: teams(account('u9', 'A. Torres', null, { personId: 'ana' })) }, words);
    expect(list.find((f) => f.personId === 'ana')).toMatchObject({ accounts: ['u9'], teams: [{ jid: '19:u9' }] }); expect(list.some((f) => f.name === 'A. Torres')).toBe(false);
    const quiet = gather(d(), place({ people: [] }), { teams: { people: [account('u5', 'Beto', 'beto@banco.example', { jid: null, said: null, groups: 1 })], chats: [] } }, words)[0]!;
    expect([quiet.name, quiet.firm?.name, quiet.quiet, [...quiet.via]]).toEqual(['Beto', 'Banco', true, []]);
  });
});

describe('quién me está esperando', () => {
  const said: PersonSaidDTO[] = [{ personId: 'ana', said: wrote('g1', 'ana', 'Subí el acta', 5), owed: wrote('dm', 'ana', '¿Firmas hoy?', 90) }, { personId: 'eva', said: null, owed: wrote('dm2', 'eva', '¿Almorzamos?', 10) }];
  const got = { said, wa: wa([waOne('573001', 'Ana', { personId: 'ana' })], [talk('573001', { owed: { at: at(60), text: '¿Y el poder?' } })]), mail: mail([mailOne('luz@sur.example', 'Luz Mora')], [thread('t1', 'luz@sur.example', 30), thread('t2', 'luz@sur.example', 20, false)]) };
  it('sale lo que pidió, no lo último que dijo; una vez por persona y primero lo más reciente', () => {
    const list = gather(d(), place(), got, words), wait = waitingList(list);
    expect(wait.map((w) => [w.f.name, w.s.via, w.s.text, w.more])).toEqual([['Luz Mora', 'mail', '¿Lo ven?', 0], ['Ana Torres', 'whatsapp', '¿Y el poder?', 1]]);
    expect(list.find((f) => f.personId === 'ana')!.said!.text).toBe('Subí el acta');
    expect(dues(wait[1]!.f).map((x) => x.via)).toEqual(['whatsapp', 'chaggu']);
  });
  it('lo que un compañero me escribe en privado no es de esta relación; en mi propia empresa, sí', () => {
    expect(waitingList(gather(d(), place(), got, words)).some((w) => w.f.personId === 'eva')).toBe(false);
    expect(waitingList(gather(d(), place({ people: ['eva'], own: true }), { said }, words)).map((w) => w.f.personId)).toContain('eva');
  });
  it('lo que me piden en un grupo cuenta, pero se contesta allá: no tiene «Ya está»', () => {
    const c = chat('g1', 'Contratos', ['yo', 'luz'], { asks: [{ messageId: 'm', authorId: 'luz', kind: 'reply', excerpt: '¿Quién va?', createdAt: at(1) }] });
    const wait = waitingList(gather(d(), place({ chats: [c] }), {}, words));
    expect(wait.map((w) => [w.f.personId, w.s.where, w.s.due])).toEqual([['luz', 'Contratos', undefined]]); expect(dues(wait[0]!.f)).toEqual([]);
  });
});

it('por empresa: la de la relación primero, los míos de últimos; y se busca sin tildes, por tema o por número', () => {
  const list = gather(d(), place(), { said: [{ personId: 'luz', said: wrote('g1', 'luz', 'La minuta está conforme', 3), owed: null }], wa: wa([waOne('573005550199', 'Inés', { chat: { accountId: 'a1', jid: 'x' } })], [talk('573005550199')]), mail: mail([mailOne('b@banco.example', 'Beto', { said: { at: at(9), snippet: 'Hola', subject: 'Cuenta', provider: 'google', threadId: 't' } })]) }, words);
  expect(crews(list, 'org:sur').map((c) => [c.firm?.name ?? (c.ours ? 'míos' : '—'), c.list.length])).toEqual([['Sur Legal', 2], ['Banco', 1], ['—', 1], ['míos', 1]]);
  const by = (q: string) => list.filter((f) => finds(f, q)).map((f) => f.name);
  expect([by('ines'), by('minuta'), by('555 0199'), by('socia sur'), by('cuenta'), by('nada')]).toEqual([['Inés'], ['Luz Mora'], ['Inés'], ['Ana Torres'], ['Beto'], []]);
});

it('con cientos de personas y de correos responde al instante', () => {
  const n = 400, base = d(), many = Array.from({ length: n }, (_, i) => human(`p${i}`, `Persona${i} Apellido${i % 60}`, 'sur'));
  const big = { ...base, people: [...base.people, ...many] } as any, said = many.map((p, i) => ({ personId: p.id, said: wrote('g1', p.id, i % 9 ? 'Quedo atento al contrato.' : 'Les cuento que Iván ya no trabaja con nosotros.', i), owed: null })) as unknown as PersonSaidDTO[];
  const t = performance.now(), got = gather(big, { people: many.map((p) => p.id), chats: base.conversations }, { said, mail: mail(Array.from({ length: n }, (_, i) => mailOne(`c${i}@sur.example`, `Contacto${i} Otro${i % 70}`))), wa: wa(Array.from({ length: n }, (_, i) => waOne(`5730000${String(i).padStart(5, '0')}`, `Celular${i} Mas${i % 50}`))), marks: new Map() } as any, words);
  expect(got).toHaveLength(3 * n);
  expect(performance.now() - t).toBeLessThan(400);
});

describe('quien ya no trabaja ahí', () => {
  const mark = (key: string, state: 'gone' | 'here', min: number) => [key, { key, state, at: at(min) }] as const;
  const maybe = (list: ReturnType<typeof gather>) => list.flatMap((f) => (f.maybe ? [[f.name, f.maybe.why, f.maybe.by]] : []));
  it('va al final de su empresa y no con los demás, lo diga su empresa o lo diga yo', () => {
    const x = d({ people: d().people.filter((p: any) => p.id !== 'luz'), former: [{ ...human('luz', 'Luz Mora', 'sur'), left: { at: at(100), by: 'company' } }] });
    const list = gather(x, place(), { mail: mail([mailOne('rosa@sur.example', 'Rosa'), mailOne('beto@sur.example', 'Beto')]), marks: new Map([mark('m:rosa@sur.example', 'gone', 50)]) }, words);
    const sur = crews(list, 'org:sur')[0]!;
    expect([sur.list.map((f) => f.name), sur.quiet.map((f) => f.name), sur.gone.map((f) => [f.name, f.left!.by])]).toEqual([['Ana Torres'], ['Beto'], [['Luz Mora', 'company'], ['Rosa', 'me']]]);
  });
  it('lo que pidió antes de irse ya no espera; lo que escriba después, sí', () => {
    const got = (min: number) => ({ mail: mail([mailOne('luz@sur.example', 'Luz Mora')], [thread('t1', 'luz@sur.example', min)]), marks: new Map([mark('p:luz', 'gone', 30)]) });
    const x = d({ people: d().people.map((p: any) => (p.id === 'luz' ? { ...p, left: { at: at(30), by: 'me' } } : p)) });
    expect([waitingList(gather(x, place(), got(60), words)).length, waitingList(gather(x, place(), got(10), words)).length]).toEqual([0, 1]);
  });
  it('un «ya no trabajo aquí», lo que cuente otro o un rebote solo preguntan', () => {
    const list = gather(d(), place(), {
      said: [{ personId: 'ana', said: wrote('g1', 'ana', 'Luz Mora ya no trabaja con nosotros', 5), owed: null }],
      wa: wa([waOne('573009', 'Inés', { said: { at: at(8), text: 'Hola, ya no trabajo en Sur Legal', accountId: 'a1', jid: 'j', group: null } })]),
      mail: { ...mail([mailOne('beto@banco.example', 'Beto'), mailOne('caro@gmail.com', 'Caro')]), bounced: [{ email: 'beto@banco.example', at: at(9) }, { email: 'caro@gmail.com', at: at(9) }] },
    }, words);
    expect(list.every((f) => !f.left)).toBe(true);
    // Que un correo personal deje de existir no dice nada de su trabajo.
    expect(maybe(list).sort()).toEqual([['Beto', 'bounced', null], ['Inés', 'self', null], ['Luz Mora', 'told', 'Ana Torres']]);
  });
  it('si ya contesté, lo viejo no se vuelve a preguntar; algo nuevo, sí', () => {
    const got = (min: number) => ({ wa: wa([waOne('573009', 'Inés', { said: { at: at(8), text: 'Hola, ya no trabajo en Sur Legal', accountId: 'a1', jid: 'j', group: null } })]), marks: new Map([mark('w:573009', 'here', min)]) });
    expect([maybe(gather(d(), place(), got(2), words)).length, maybe(gather(d(), place(), got(20), words)).length]).toEqual([0, 1]);
  });
  it('con dos que se llaman igual no se adivina de quién hablan', () => {
    const x = d({ people: [...d().people, human('luz2', 'Luz Mora', 'sur')] });
    expect(maybe(gather(x, place({ people: ['ana', 'luz', 'luz2'] }), { said: [{ personId: 'ana', said: wrote('g1', 'ana', 'Luz ya no trabaja con nosotros', 5), owed: null }] }, words))).toEqual([]);
  });
});

describe('«Ya está»', () => {
  const q = { people: ['ana'], chats: ['g1'], orgs: ['sur'] }, rest = () => new Promise((r) => setTimeout(r, 0));
  beforeEach(async () => {
    api.owedDone.mockReset().mockResolvedValue({ ok: true });
    api.mailBook.mockResolvedValue({ contacts: [], chats: [], accounts: 1 }); api.waBook.mockResolvedValue({ accounts: 1, people: [], chats: [] });
    api.waAround.mockResolvedValue(wa([], [talk('573001', { owed: { at: at(60), text: '¿Y el poder?' } })])); api.mailAround.mockResolvedValue(mail([], [thread('t1', 'luz@sur.example', 30)])); api.peopleSaid.mockResolvedValue([{ personId: 'ana', said: null, owed: wrote('dm', 'ana', '¿Firmas hoy?', 90) }]);
    await Promise.all([loadBook(true), loadWaBook(true)]); loadSaid('k', q, true); loadWaAround('k', q, true); loadMailAround('k', q, true); await rest();
  });
  const left = () => { const s = canales(); return [s.waAround.k!.data!.chats[0]!.owed?.text ?? null, s.mailAround.k!.data!.threads[0]!.owed, s.said.k!.data![0]!.owed?.body ?? null]; };
  const all = () => [{ via: 'whatsapp' as const, at: at(60), talk: { accountId: 'a1', jid: '573001@s.whatsapp.net' }, owed: { at: at(60), text: '¿Y el poder?' } }, { via: 'mail' as const, at: at(30), thread: { provider: 'google' as const, id: 't1' } }, { via: 'chaggu' as const, at: at(90), personId: 'ana', owed: wrote('dm', 'ana', '¿Firmas hoy?', 90) }];
  it('deja de faltar en el momento en los tres canales, y deshacer lo devuelve igual', async () => {
    expect(left()).toEqual(['¿Y el poder?', true, '¿Firmas hoy?']);
    const job = settle(all()); expect(left()).toEqual([null, false, null]); await job;
    expect(api.owedDone.mock.calls.map(([x]) => [x.of.channel, x.undo])).toEqual([['whatsapp', false], ['mail', false], ['chaggu', false]]);
    await settle(all(), true); expect(left()).toEqual(['¿Y el poder?', true, '¿Firmas hoy?']);
  });
  it('si uno no se pudo guardar, ese vuelve a salir y se avisa; los demás quedan', async () => {
    api.owedDone.mockImplementation(async (x: any) => { if (x.of.channel === 'mail') throw new Error('sin red'); return { ok: true }; });
    await expect(settle(all())).rejects.toThrow('sin red'); expect(left()).toEqual([null, true, null]);
  });
  it('si ya no se trata de la misma gente, se pide de nuevo aunque sea reciente', async () => {
    api.peopleSaid.mockClear(); loadSaid('k', q); expect(api.peopleSaid).not.toHaveBeenCalled();
    loadSaid('k', { ...q, people: ['ana', 'luz'] }); expect(api.peopleSaid).toHaveBeenCalledTimes(1);
  });
});
