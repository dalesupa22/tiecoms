/**
 * La gente de una relación (CH140, docs/GRUPOS.md › Su gente): todos con los que se habla de una empresa o de un grupo, estén o no en
 * chaggu, con lo último que dijo cada quien y a quién le falta respuesta. Reglas puras, sin React ni cliente. Junta lo que llega de
 * chaggu, de WhatsApp, de Teams y del correo, cada uno a su tiempo: con uno solo ya sirve.
 */
import { TEAMS, cleanSubject, emailDomain, isDesk, isPersonalDomain, leftIn, mainDomain, markOf, personKey, sameName, waSame, wordsOf, type BootstrapDTO, type ContactAddressDTO, type ConversationDTO, type LeftDTO, type LeftMarkDTO, type MailAroundDTO, type MailPersonDTO, type MailSign, type MailThreadDTO, type OrganizationDTO, type PersonSaidDTO, type TeamsAroundDTO, type TeamsPersonDTO, type WaAroundDTO, type WaPersonDTO, type WaTalkDTO } from '@tiecoms/contracts';
import { LINK_DAYS } from './add-invite.ts';
import type { Due, TalkRef, ThreadRef } from './canales.ts';
import { memberTag } from './member-tags.ts';

export type Via = 'chaggu' | 'whatsapp' | 'teams' | 'mail';
export interface Said {
  via: Via; at: string; text: string;
  /** El grupo o el asunto donde lo dijo. null: a mí, en privado. */
  where: string | null;
  conv?: string; talk?: TalkRef; thread?: ThreadRef;
  /** Lo que espera respuesta: para poder decir «Ya está». Lo que me pidieron en un grupo no lo trae: eso se contesta allá. */
  due?: Due;
}
/** Algo que hace pensar que ya no trabaja ahí: lo escribió (`self`), lo contó alguien más (`told`) o su correo rebotó (`bounced`). */
export interface Hint { why: 'self' | 'told' | 'bounced'; at: string; /** Lo que dice, o el correo que rebotó. */ text: string; by: string | null }
/** La empresa de alguien. `org` null: no está en chaggu, y su nombre sale del dominio de su correo. */
export interface Firm { key: string; name: string; org: OrganizationDTO | null }
export interface Folk {
  key: string; personId: string | null; name: string; firm: Firm | null; role: string | null; /** De mi empresa. */ ours: boolean;
  mails: string[]; phones: string[]; /** Sus chats de WhatsApp conmigo, el más reciente primero. */ talks: WaTalkDTO[];
  /** Sus cuentas de Teams, y sus chats conmigo por allá. */ accounts: string[]; teams: WaTalkDTO[];
  /** Lo que yo le agregué, si no está en chaggu. */ saved: ContactAddressDTO[];
  /** Cuándo le mandé por WhatsApp el enlace para entrar a chaggu, si todavía sirve. */ invited: string | null;
  /** Por dónde se habla con alguien: de ahí salen los íconos y los filtros. */
  via: Set<Via>;
  said: Said | null; /** Lo que espera respuesta mía, lo más reciente primero. */ owed: Said[];
  /** La última vez que se habló con alguien, lo haya escrito quien lo haya escrito. */
  at: string;
  /** No comparte grupo con esta relación y nunca ha escrito: solo ha estado en copia, o callado en un grupo de WhatsApp o de Teams. */
  quiet: boolean;
  /** El buzón de una empresa, no el de alguien: no se le invita. */ desk: boolean; /** Lo que dice su firma, si ya se leyó un correo suyo. */ sign: MailSign | null;
  /** Ya no trabaja en su empresa: va en gris y al final, y lo que pidió antes de irse ya no espera respuesta. */
  left: LeftDTO | null; /** Parece que ya no está: se pregunta. */ maybe: Hint | null;
}
type Dir = Pick<BootstrapDTO, 'me' | 'people' | 'former' | 'organizations' | 'conversations'>;

const brand = (domain: string) => { const s = domain.split('.')[0]!; return s.length <= 4 ? s.toUpperCase() : s[0]!.toUpperCase() + s.slice(1); };
/** De qué empresa es quien escribe desde ese correo: la que probó el dominio o, si ninguna, el dominio. Uno personal no dice nada. */
export function firmOfMail(d: Pick<BootstrapDTO, 'organizations'>, email: string): Firm | null {
  const domain = emailDomain(email);
  if (!domain || isPersonalDomain(domain)) return null;
  const main = mainDomain(domain), org = d.organizations.find((o) => !o.personId && [o.verifiedDomain, o.mailDomain].includes(main));
  return org ? firmOf(org) : { key: `at:${main}`, name: brand(main), org: null };
}
const firmOf = (org: OrganizationDTO): Firm => ({ key: `org:${org.id}`, name: org.name, org });
/** Lo que dice su firma, escriba desde el correo que escriba. Va primero lo del último. */
export function signOf(signs: Readonly<Record<string, MailSign>> | null | undefined, emails: readonly string[]): MailSign | null {
  const all = emails.flatMap((e) => signs?.[e] ?? []).reverse();
  return all.length ? { role: all.find((s) => s.role)?.role ?? null, phones: [...new Set(all.flatMap((s) => s.phones))] } : null;
}

const newer = (a: Said | null, b: Said | null) => (!a || (b && b.at > a.at) ? b : a);
const human = (d: Dir) => new Map([...d.people, ...(d.former ?? [])].filter((p) => p.kind !== 'agent' && p.id !== d.me.id).map((p) => [p.id, p]));

/** Lo más reciente que hace pensar que alguien ya no está, si no dije después que sigue ahí. */
export function hintOf(heard: readonly { at: string; text: string }[], bounced: readonly { email: string; at: string }[] = [], mark: LeftMarkDTO | null = null): Hint | null {
  const all: Hint[] = [...heard.filter((x) => { const l = leftIn(x.text); return !!l && !l.who; }).map((x): Hint => ({ why: 'self', at: x.at, text: x.text, by: null })), // Que un correo personal deje de existir no dice nada de su trabajo.
    ...bounced.filter((b) => !isPersonalDomain(emailDomain(b.email))).map((b): Hint => ({ why: 'bounced', at: b.at, text: b.email, by: null }))];
  return newestHint(all, mark);
}
const newestHint = (all: readonly Hint[], mark: LeftMarkDTO | null) => all.filter((h) => !mark || h.at > mark.at).reduce<Hint | null>((a, b) => (a && a.at >= b.at ? a : b), null);

export interface Sources { said?: PersonSaidDTO[] | null; wa?: Pick<WaAroundDTO, 'people' | 'chats' | 'outside'> | null; teams?: Pick<TeamsAroundDTO, 'people' | 'chats'> | null; mail?: Pick<MailAroundDTO, 'people' | 'threads' | 'bounced'> | null; /** Lo que marqué: quién ya no está y quién sigue. */ marks?: ReadonlyMap<string, LeftMarkDTO> | null; /** Mi libreta: lo que le agregué a quien no está en chaggu. */ book?: readonly ContactAddressDTO[] | null; /** Las firmas que ya se leyeron, por correo. */ signs?: Readonly<Record<string, MailSign>> | null }
/** De quien se abre la ficha desde un correo o desde un grupo de WhatsApp: está desde el comienzo, aunque el buzón no haya contestado. */
export interface Seed { via: 'mail' | 'whatsapp'; /** Por dónde se le conoce; primero por la que escribe ahora. */ addresses: readonly string[]; name: string | null }
/** Con qué correos se busca a alguien: los que se le vieron y los que le agregué. */
export function mailsOfSeeds(seeds: readonly Seed[], book: readonly ContactAddressDTO[] | null | undefined): string[] {
  const roots = new Set(seeds.flatMap((s) => (s.via === 'mail' ? s.addresses.map((a) => `m:${a}`) : s.addresses.flatMap((a) => waSame(a).map((x) => `w:${x}`)))));
  return [...new Set([...seeds.flatMap((s) => (s.via === 'mail' ? s.addresses : [])), ...(book ?? []).filter((c) => c.channel === 'mail' && !!c.outside && roots.has(c.outside)).map((c) => c.address)])];
}
/** Cómo se escribe el nombre de un chat y lo último que alguien dijo ahí. */
export interface Words { title: (c: ConversationDTO) => string; text: (x: NonNullable<PersonSaidDTO['said']>) => string }

/**
 * `people`: la gente de chaggu que cuenta. `chats`: los grupos de esa relación. `own`: es mi propia empresa.
 * De los míos solo cuenta lo que me piden en esos grupos: lo que me escriban en privado casi nunca es sobre esta relación.
 */
export function gather(d: Dir, place: { people: readonly string[]; chats: readonly ConversationDTO[]; own?: boolean; seeds?: readonly Seed[] }, got: Sources, words: Words): Folk[] {
  const people = human(d), orgs = new Map(d.organizations.map((o) => [o.id, o])), mine = new Set(d.organizations.filter((o) => o.myRole && !o.personId).map((o) => o.id));
  const convs = new Map(d.conversations.map((c) => [c.id, c])), here = [...place.chats].sort((a, b) => (b.lastMessageAt ?? '').localeCompare(a.lastMessageAt ?? ''));
  const all: Folk[] = [], byPerson = new Map<string, Folk>(), byWord = new Map<string, Folk[]>(), byLetters = new Map<string, Folk[]>(), lettersOf = (name: string) => personKey({ email: name, name });
  /** Quienes comparten alguna palabra del nombre: con cientos de personas no se comparan todas con todas. */
  const near = (name: string) => [...new Set(wordsOf(name).flatMap((w) => byWord.get(w) ?? []))];
  const put = (m: Map<string, Folk[]>, k: string, f: Folk) => { const l = m.get(k); if (l) l.push(f); else m.set(k, [f]); };
  const add = (x: Pick<Folk, 'key' | 'name'> & Partial<Folk>): Folk => { const f: Folk = { personId: null, firm: null, role: null, ours: false, mails: [], phones: [], talks: [], accounts: [], teams: [], saved: [], invited: null, via: new Set(), said: null, owed: [], at: '', quiet: false, desk: false, sign: null, left: null, maybe: null, ...x }; all.push(f); for (const w of new Set(wordsOf(f.name))) put(byWord, w, f); put(byLetters, lettersOf(f.name), f); return f; };
  const person = (id: string): Folk | null => {
    const had = byPerson.get(id), p = people.get(id);
    if (had || !p) return had ?? null;
    const org = p.orgId ? orgs.get(p.orgId) : undefined, tag = here.map((c) => memberTag(c, id)).find(Boolean);
    const f = add({ key: `p:${id}`, personId: id, name: p.name, firm: org && !org.personId ? firmOf(org) : null, role: tag ?? p.title ?? p.area ?? null, ours: !!p.orgId && mine.has(p.orgId), via: new Set<Via>(['chaggu']) });
    byPerson.set(id, f);
    return f;
  };
  const inside = new Set(place.people), heard: { f: Folk; at: string; text: string }[] = [];
  for (const id of inside) person(id);
  const says = (f: Folk, s: Said) => { f.said = newer(f.said, s); heard.push({ f, at: s.at, text: s.text }); };
  const toMe = (f: Folk) => place.own || !f.ours;

  for (const x of got.said ?? []) {
    const f = person(x.personId), conv = x.said && convs.get(x.said.conversationId);
    if (!f) continue;
    if (x.said) says(f, { via: 'chaggu', at: x.said.createdAt, text: words.text(x.said), where: conv && conv.kind !== 'direct' ? words.title(conv) : null, conv: x.said.conversationId });
    if (x.owed && toMe(f)) f.owed.push({ via: 'chaggu', at: x.owed.createdAt, text: words.text(x.owed), where: null, conv: x.owed.conversationId, due: { via: 'chaggu', at: x.owed.createdAt, personId: x.personId, owed: x.owed } });
  }
  // Lo que me pidieron contestar o confirmar en un grupo.
  for (const c of here) for (const a of c.asks ?? []) { const f = person(a.authorId); if (f && all.includes(f)) f.owed.push({ via: 'chaggu', at: a.createdAt, text: a.excerpt, where: words.title(c), conv: c.id }); }

  /** El mismo, sin que me lo hayan dicho: un solo nombre igual y, si se sabe de qué lado es, del mismo lado. Con dos posibles no se adivina. */
  const namesake = (name: string | null, ours?: boolean): Folk | null => {
    if (!name) return null;
    const like = near(name).filter((f) => (ours === undefined || f.ours === ours) && (sameName(f.name, name) || sameName(name, f.name)));
    return like.length === 1 ? like[0]! : null;
  };
  /** Un correo que vino sin nombre es de quien se llama así: ana.torres@… es Ana Torres, aunque ahora escriba desde otra empresa. Es la misma regla con la que un hilo la cuenta una sola vez. */
  const nameless = (name: string | null, email: string, ours: boolean): Folk | null => {
    const bare = (n: string | null) => !n || n.includes('@'), key = personKey({ email, name });
    if (key === email.toLowerCase()) return null;
    const like = (byLetters.get(key) ?? []).filter((f) => f.ours === ours && (bare(name) || bare(f.name)));
    return like.length === 1 ? like[0]! : null;
  };
  // Lo que le agregué a alguien que no está en chaggu va con la dirección por la que se le conoce, aunque allá se llame distinto.
  const added = (got.book ?? []).filter((c) => !!c.outside), keysOf = (channel: 'mail' | 'whatsapp', address: string) => (channel === 'mail' ? [`m:${address}`] : waSame(address).map((x) => `w:${x}`));
  const lead = new Map(added.flatMap((c) => keysOf(c.channel, c.address).map((k) => [k, c.outside!] as const))), byKey = new Map<string, Folk>();
  const known = (f: Folk, channel: 'mail' | 'whatsapp', address: string) => {
    const keys = keysOf(channel, address), list = channel === 'mail' ? f.mails : f.phones;
    if (!list.some((x) => keys.includes(keysOf(channel, x)[0]!))) list.push(address);
    f.via.add(channel);
    for (const k of [...keys, lead.get(keys[0]!)]) if (k && !byKey.has(k)) byKey.set(k, f);
  };
  const chatsOf = (f: Folk, phone: string): WaTalkDTO[] => {
    const same = new Set(waSame(phone)), fresh = [...(got.wa?.chats ?? []), ...(got.wa?.outside ?? [])].filter((t, n, l) => t.phone && same.has(t.phone) && l.findIndex((y) => y.accountId === t.accountId && y.jid === t.jid) === n && !f.talks.some((y) => y.accountId === t.accountId && y.jid === t.jid));
    for (const t of fresh) {
      f.talks.push(t);
      if (t.invited && Date.now() - Date.parse(t.invited) < LINK_DAYS * 86_400_000 && t.invited > (f.invited ?? '')) f.invited = t.invited;
      const talk = { accountId: t.accountId, jid: t.jid };
      if (t.owed && toMe(f)) f.owed.push({ via: 'whatsapp', ...t.owed, where: null, talk, due: { via: 'whatsapp', at: t.owed.at, talk, owed: t.owed } });
    }
    return fresh;
  };
  const viaWa = (w: WaPersonDTO) => {
    const org = w.orgId ? orgs.get(w.orgId) : undefined, key = lead.get(`w:${w.phone}`) ?? `w:${w.phone}`;
    const f = (w.personId && person(w.personId)) || byKey.get(key) || namesake(w.name) || add({ key, name: w.name ?? `+${w.phone}`, firm: org ? firmOf(org) : null });
    if (org && !f.ours) f.firm ??= firmOf(org);
    known(f, 'whatsapp', w.phone);
    chatsOf(f, w.phone);
    if (w.said) says(f, { via: 'whatsapp', at: w.said.at, text: w.said.text, where: w.said.group, talk: { accountId: w.said.accountId, jid: w.said.jid } });
  };
  const waiting = new Map<string, MailThreadDTO[]>();
  for (const th of got.mail?.threads ?? []) { const from = th.owed && (th.ask ?? th.last).from; if (from) waiting.set(from.email, [...(waiting.get(from.email) ?? []), th]); }
  const viaMail = (m: MailPersonDTO) => {
    const firm = firmOfMail(d, m.email), key = lead.get(`m:${m.email}`) ?? `m:${m.email}`;
    const f = (m.personId && person(m.personId)) || byKey.get(key) || namesake(m.name, m.ours) || nameless(m.name, m.email, m.ours) || add({ key, name: m.name ?? m.email, firm, ours: m.ours });
    known(f, 'mail', m.email);
    f.firm ??= firm;
    if (m.name && f.name.includes('@')) f.name = m.name;
    if (m.said) says(f, { via: 'mail', at: m.said.at, text: m.said.snippet, where: cleanSubject(m.said.subject), thread: { provider: m.said.provider, id: m.said.threadId } });
    for (const th of waiting.get(m.email) ?? []) { const thread = { provider: th.provider, id: th.id }, { at, snippet } = th.ask ?? th.last; f.owed.push({ via: 'mail', at, text: snippet, where: cleanSubject(th.subject), thread, due: { via: 'mail', at, thread } }); }
  };
  /**
   * El correo solo llega si Microsoft confirma que es de esa organización: con él se sabe quién es. Sin él, el nombre lo pudo escribir
   * cualquiera: queda aparte, y no se junta con alguien que se llame igual.
   */
  const viaTeams = (m: TeamsPersonDTO) => {
    const mail = m.email?.toLowerCase() ?? null, firm = mail ? firmOfMail(d, mail) : null, ours = !!firm?.org && mine.has(firm.org.id), key = mail ? lead.get(`m:${mail}`) ?? `m:${mail}` : `t:${m.id}`;
    const f = (m.personId && person(m.personId)) || byKey.get(key) || (mail && namesake(m.name, ours)) || add({ key, name: m.name ?? mail ?? 'Teams', firm, ours });
    f.accounts.push(m.id);
    if (mail) { if (!f.mails.includes(mail)) f.mails.push(mail); if (!byKey.has(`m:${mail}`)) byKey.set(`m:${mail}`, f); f.firm ??= firm; }
    const x = m.jid && got.teams!.chats.find((c) => c.jid === m.jid);
    if (x) {
      const talk = { accountId: x.accountId, jid: x.jid };
      f.teams.push(x);
      if (x.owed && toMe(f)) f.owed.push({ via: 'teams', ...x.owed, where: null, talk, due: { via: 'teams', at: x.owed.at, talk, owed: x.owed } });
    }
    if (m.said) says(f, { via: 'teams', at: m.said.at, text: m.said.text, where: m.said.group, talk: { accountId: TEAMS, jid: m.said.jid } });
    // Callado en un grupo no es hablar por ahí: no hay qué abrir.
    if (x || m.said) f.via.add('teams');
  };
  for (const s of place.seeds ?? []) {
    const keys = s.addresses.map((a) => keysOf(s.via, a)[0]!), key = keys.map((k) => lead.get(k)).find((k) => !!k) ?? keys[0]!, first = s.addresses[0]!, firm = s.via === 'mail' ? firmOfMail(d, first) : null;
    const f = byKey.get(key) ?? add({ key, name: s.name || (s.via === 'mail' ? first : `+${first}`), firm, ours: !!firm?.org && mine.has(firm.org.id) });
    for (const a of s.addresses) { known(f, s.via, a); if (s.via === 'whatsapp') for (const x of chatsOf(f, a)) if (x.heard) says(f, { via: 'whatsapp', ...x.heard, where: null, talk: { accountId: x.accountId, jid: x.jid } }); }
  }
  // Primero por donde se le conoce a cada quien; lo agregado, después: ya se sabe con quién va. Un robot o un boletín no es gente.
  const later = (k: string) => lead.has(k), waList = got.wa?.people ?? [], mailList = (got.mail?.people ?? []).filter((m) => !m.auto || !!m.personId || byKey.has(`m:${m.email}`));
  waList.filter((w) => !later(`w:${w.phone}`)).forEach(viaWa); mailList.filter((m) => !later(`m:${m.email}`)).forEach(viaMail);
  waList.filter((w) => later(`w:${w.phone}`)).forEach(viaWa); mailList.filter((m) => later(`m:${m.email}`)).forEach(viaMail);
  (got.teams?.people ?? []).forEach(viaTeams);
  for (const c of added) {
    const f = byKey.get(c.outside!);
    if (!f || f.personId) continue;
    f.saved.push(c);
    known(f, c.outside![0] === 'm' ? 'mail' : 'whatsapp', c.outside!.slice(2)); known(f, c.channel, c.address);
    if (c.channel === 'whatsapp') for (const x of chatsOf(f, c.address)) if (x.heard) says(f, { via: 'whatsapp', ...x.heard, where: null, talk: { accountId: x.accountId, jid: x.jid } });
  }
  // Quién ya no está. «Luz ya no trabaja con nosotros» es de Luz, si aquí hay una sola.
  const told = new Map<Folk, Hint[]>(), first = (s: string) => fold(s).split(' ')[0]!;
  for (const { f: by, at, text } of heard) {
    const who = leftIn(text)?.who;
    if (!who) continue;
    const like = near(who).filter((f) => f !== by && (who.includes(' ') ? sameName(f.name, who) || sameName(who, f.name) : first(f.name) === fold(who)));
    if (like.length === 1) told.set(like[0]!, [...(told.get(like[0]!) ?? []), { why: 'told', at, text, by: by.name }]);
  }
  for (const f of all) {
    const mark = markOf(got.marks ?? new Map(), { personId: f.personId, emails: f.mails, phones: f.phones });
    f.left = (f.personId && people.get(f.personId)?.left) || (mark?.state === 'gone' ? { at: mark.at, by: 'me' } : null);
    if (f.left) f.owed = f.owed.filter((s) => s.at > f.left!.at);
    else f.maybe = newestHint([hintOf(heard.filter((h) => h.f === f), (got.mail?.bounced ?? []).filter((b) => f.mails.includes(b.email)), mark), ...(told.get(f) ?? [])].filter((h): h is Hint => !!h), mark);
    f.sign = signOf(got.signs, f.mails); f.role ??= f.sign?.role ?? null;
    f.desk = !f.personId && !f.phones.length && f.mails.length > 0 && f.mails.every((email) => isDesk({ email, name: f.name }));
    for (const l of [f.talks, f.teams]) l.sort((a, b) => (b.last?.at ?? '').localeCompare(a.last?.at ?? ''));
    f.owed.sort((a, b) => b.at.localeCompare(a.at));
    // Como se ve en la lista: por lo último que dijo, no por lo último que le escribí yo.
    f.at = [f.said?.at, f.owed[0]?.at].reduce<string>((m, x) => (x && x > m ? x : m), '');
    f.quiet = !(f.personId && inside.has(f.personId)) && !f.said && !f.owed.length && !f.talks.length && !f.teams.length;
  }
  return all.sort((a, b) => b.at.localeCompare(a.at) || a.name.localeCompare(b.name));
}

export interface Crew { key: string; firm: Firm | null; /** Con qué dominios escriben: «andina.pe» y «andina.cl» son la misma empresa. */ at: string[]; ours: boolean; list: Folk[]; quiet: Folk[]; /** Ya no trabajan ahí. */ gone: Folk[] }
/** Una marca con dominio en dos países es una sola empresa. Si está en chaggu, es esa; dos que se llaman igual en chaggu son dos. */
export function sameFirm(folks: readonly Pick<Folk, 'firm' | 'ours'>[]): (firm: Firm) => string {
  const brandOf = (x: Firm) => wordsOf(x.name).join('') || x.key, by = new Map<string, Set<string>>();
  for (const { firm, ours } of folks) if (firm && !ours) by.set(brandOf(firm), (by.get(brandOf(firm)) ?? new Set()).add(firm.org ? firm.key : ''));
  return (firm) => { const orgs = [...(by.get(brandOf(firm)) ?? [])].filter(Boolean); return firm.org ? firm.key : orgs.length === 1 ? orgs[0]! : `at:${brandOf(firm)}`; };
}
/** Por empresa: la de la relación, las demás (primero donde más gente hay), quien no se sabe de dónde es y, al final, los míos. */
export function crews(folks: readonly Folk[], main?: string | null): Crew[] {
  const by = new Map<string, Crew>(), group = sameFirm(folks);
  for (const f of folks) {
    const id = f.ours ? 'ours' : f.firm ? group(f.firm) : '', c = by.get(id) ?? { key: f.ours ? 'ours' : f.firm?.key ?? '', firm: f.ours ? null : f.firm, at: [], ours: f.ours, list: [], quiet: [], gone: [] };
    if (f.firm && !f.ours) {
      if (f.firm.org) { c.key = f.firm.key; c.firm = f.firm; } else if (!c.at.includes(f.firm.key.slice(3))) c.at.push(f.firm.key.slice(3));
    }
    (f.left ? c.gone : f.quiet ? c.quiet : c.list).push(f); by.set(id, c);
  }
  const rank = (c: Crew) => (c.ours ? 3 : c.key === main ? 0 : c.key ? 1 : 2), domains = main?.startsWith('at:') ? main.slice(3).split(',') : [];
  for (const c of by.values()) if (domains.some((x) => c.at.includes(x))) c.key = main!;
  return [...by.values()].sort((a, b) => rank(a) - rank(b) || b.list.length - a.list.length || b.quiet.length - a.quiet.length || (a.firm?.name ?? '').localeCompare(b.firm?.name ?? ''));
}

const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
/** Por nombre, empresa, cargo, correo, número o de qué hablaron. */
export function finds(f: Folk, q: string): boolean {
  const words = fold(q).split(/\s+/).filter(Boolean), digits = q.replace(/\D/g, '');
  if (!words.length) return true;
  if (digits.length >= 4 && f.phones.some((p) => p.includes(digits))) return true;
  const text = fold([f.name, f.role, f.firm?.name, ...f.mails, f.said?.where, f.said?.text].filter(Boolean).join(' '));
  return words.every((w) => text.includes(w));
}
/** Quién me está esperando, uno por persona, con lo último que pidió. Primero lo más reciente: lo viejo casi siempre ya se resolvió. */
export const waitingList = (folks: readonly Folk[]): { f: Folk; s: Said; more: number }[] => folks.filter((f) => f.owed.length).map((f) => ({ f, s: f.owed[0]!, more: f.owed.length - 1 })).sort((a, b) => b.s.at.localeCompare(a.s.at));
/** Lo que se puede dar por resuelto de alguien. */
export const dues = (f: Folk): Due[] => f.owed.flatMap((s) => s.due ?? []);
