/**
 * Un hilo de correo leído como conversación (CH140, docs/CORREO.md › Hilos como chat). Entra cada correo tal como llega del buzón y
 * sale lo que esa persona escribió de nuevo: sin historial citado, sin firma ni enlaces de redes. Una reacción de Gmail se vuelve
 * reacción sobre el mensaje, y quien aparece por primera vez en copia sale en `added`.
 *
 * El texto lo escribe cualquiera de afuera: ninguna expresión puede releer el correo entero por cada renglón (nada de `\s*` sin
 * tope al empezar una línea), o abrirlo deja el servidor sin contestarle a nadie.
 */
import { emailDomain, isPersonalDomain, mainDomain } from './mail-domains.ts';
import { sameName, wordsOf } from './people.ts';

export interface MailPerson { email: string; name: string | null }
export interface RawMail<F = string> { id: string; at: string; from: MailPerson; to: MailPerson[]; cc: MailPerson[]; subject: string; body: string; files?: F[] }
export interface MailBubble<F = string> {
  id: string; at: string; from: MailPerson; to: MailPerson[]; cc: MailPerson[]; text: string; /** Se quitó algo: el correo completo se ve aparte. */ trimmed: boolean; files: F[];
  reactions: { emoji: string; by: string }[]; added: MailPerson[]; /** Ya estaba en el hilo y ahora aparece con otra dirección (`personKey`). */ again?: MailPerson[];
}

/**
 * «El mié, 2 dic 2026 a la(s) 12:54, Fulano (correo)⏎escribió:» — Gmail parte la línea a los ~76 caracteres. Lleva la fecha al comienzo y
 * nada después de los dos puntos: «El cliente me escribió: necesita la factura» es lo que cuenta alguien.
 */
const GMAIL_HEAD = /^[> \t]{0,20}(?:El|On|Le|Am|Il|Em)[ \t](?=[^\n]{0,60}\d)(?:(?!\n[> \t]{0,20}\n)[\s\S]){4,260}?(?:escribió|wrote|a écrit|schrieb|ha scritto|escreveu)[ \t]{0,5}:[ \t\u00a0*_]{0,5}$/m;
const FORWARD = /^[> \t]{0,20}-{2,20}[ \t]{0,5}(?:Forwarded message|Mensaje reenviado)[ \t]{0,5}-{2,20}/im;
const HEADS = [
  FORWARD,
  /^[> \t]{0,20}-{2,20}[ \t]{0,5}(?:Mensaje original|Original Message)[ \t]{0,5}-{2,20}/im,
  /^[ \t]{0,20}_{10,200}[ \t]{0,20}$/m,
  /^[> \t]{0,20}\*?(?:De|From)[ \t]{0,3}:\*?.{1,400}\n[> \t]{0,20}\*?(?:Enviado|Enviado el|Sent|Fecha|Date)[ \t]{0,3}:/im,
];
const SIGNATURE = /^-- ?$/m;
const REACTION = /^\s{0,20}(\p{Extended_Pictographic}[\p{Emoji_Modifier}\u{FE0F}\u{200D}\p{Extended_Pictographic}]{0,12})\s{1,10}(\S.{0,200}?)\s{1,10}(?:reaccionó a través de|reacted via)\s{1,5}Gmail/su;
const CLOSING = /^[ \t*_]{0,10}(?:(?:muchas |mil )?gracias y )?(?:(?:muchos |mis |un |reciban? un )?(?:(?:cordial|atento|afectuoso)(?:e?s)? )?saludos?(?: cordial(?:es)?| a tod[oa]s)?|slds|atte|cordialmente|atentamente|(?:un (?:fuerte |gran )?)?abrazos?|feliz (?:día|tarde|noche)|qued(?:o|amos) atent[oa]s?|best(?: regards)?|kind regards|regards|thanks and regards)[ \t*_.,!]{0,10}$/i;
const CORDIAL = /cordial(?:es)? saludo|saludos? cordial/i;
const HELLO = /^[ \t*_]{0,10}(?:hola|buen(?:[oa]s?)?|estimad[oa]s?|apreciad[oa]s?|respetad[oa]s?|querid[oa]s?|señor(?:a|es|as)?|dear|hi|hello|good)(?=[\s,.:;]|$)/i;
const POSTSCRIPT = /^[ \t*_]{0,10}(?:p\.? ?[ds]\.?|posdata)[ \t*_]{0,5}[:.]/i;
/** ¿Es una frase? Varias palabras (un teléfono no cuenta) y casi todas en minúscula: un cargo, una dirección o un nombre van en mayúscula. */
const talks = (s: string) => { const t = s.slice(0, 2000), w = t.match(/\p{L}{4,}/gu) ?? []; return wordsOf(t.replace(/\d+/g, ' ')).length >= 5 && w.filter((x) => /^\p{Lu}/u.test(x)).length * 2 <= w.length; };

/** El aviso legal lo pone la empresa, no quien escribe. Hablar de algo confidencial no es un aviso: se piden varias de sus señas juntas. */
const LEGAL_HEAD = /^[ \t*_]{0,10}(?:aviso (?:legal|de (?:confidencialidad|privacidad))|(?:cláusula|nota|declaración) de confidencialidad|confidencialidad|advertencia legal|disclaimer|(?:confidentiality|legal) (?:notice|note|disclaimer))[ \t*_]{0,5}(?:[:.–—-]|$)/i;
const LEGAL_START = /^[ \t*_]{0,10}(?:est[ea] (?:mensaje|mensagem|correo|e-?mail|comunicación|transmisión)|(?:el (?:presente|contenido de(?:l| este)?)|la (?:presente )?información (?:contenida|incluida|transmitida|que contiene)) .{0,30}?(?:mensaje|correo|e-?mail|comunicación|transmisión)|si (?:usted |ud\.? )?(?:no es|ha recibido|recibió|recibe)|this (?:e-?mail|message|communication|transmission)|the (?:information|contents?) .{0,30}?(?:e-?mail|message|communication|transmission)|if you (?:are not|have received|received))(?=[\s,.:;]|$)/i;
const LEGAL_SIGNS = [/confiden[ct]|privileg/i, /destinat|recipient|addressee/i, /adjunt|anex|attach/i, /prohib|autoriza|authori[sz]/i, /por error|erróneamente|in error|by mistake/i, /exclusiv|únicamente|solely|intended/i, /elimin|borr|destru|delet|destroy/i, /divulg|difu|distribu|reenv|copia|disclos|copy/i, /legislaci|\bley(?:es)?\b|\blaw|legal/i, /datos personales|personal data|habeas data/i];
/** Lo que agrega el teléfono, el antivirus o la campaña de no imprimir. */
const FOOTER = /^[ \t*_]{0,10}(?:enviado (?:desde|do) (?:mi|meu|outlook|yahoo|gmail|correo para|un m[oó]vil)|sent from (?:my|outlook|yahoo|gmail|mail for)|obt(?:ener|enga|én) outlook|get outlook for|libre de virus|virus-free|(?:por favor,? |please,? )?(?:antes de imprimir|piens[ae] en el (?:medio ?)?ambiente|consider(?:e|a)? (?:el (?:medio ?)?ambiente|the environment)))(?=[\s,.:;]|$)/i;
const norm = (s: string) => s.toLowerCase().trim();
const isNoise = (l: string) => l.length < 2000 && !!l.trim() && !l.replace(/\[(?:image|cid):[^\]]*\]/gi, '').replace(/<https?:\/\/[^>]+>/gi, '').trim();

/**
 * Lo nuevo de un correo, sin lo citado. Si alguien contestó entre los renglones citados (los que empiezan por «>»), sus respuestas
 * se conservan.
 */
export function withoutQuote(body: string): string {
  const own = ownPart(body), sig = SIGNATURE.exec(own);
  return withoutNotices((sig ? own.slice(0, sig.index) : own).split('\n')).join('\n').trim();
}
/** Lo mismo, con la firma y los avisos todavía puestos. */
function ownPart(body: string): string {
  let rest = body.replace(/\r\n?/g, '\n'), done = false;
  const kept: string[] = [];
  for (let n = 0; n < 5; n++) {
    const g = GMAIL_HEAD.exec(rest), other = HEADS.reduce((min, re) => Math.min(min, re.exec(rest)?.index ?? Infinity), Infinity);
    if (g && g.index < other) {
      kept.push(rest.slice(0, g.index));
      const after = rest.slice(g.index + g[0].length), first = after.split('\n', 6).find((l) => l.trim());
      if (!first?.trimStart().startsWith('>')) { done = true; break; }
      rest = after; // Lo citado va marcado con «>»: lo que no lo lleve lo escribió esta persona.
      continue;
    }
    kept.push(other < Infinity ? rest.slice(0, other) : rest); done = true;
    break;
  }
  if (!done) kept.push(rest); // Citas dentro de citas: las de más adentro también van con «>», y debajo puede estar la respuesta.
  return kept.join('\n').split('\n').filter((l) => !l.trimStart().startsWith('>')).join('\n');
}
/** Sin avisos legales ni pies del teléfono, estén donde estén. Si no trae nada más, se deja. */
function withoutNotices(lines: string[]): string[] {
  const out: string[] = [], signs = (s: string) => LEGAL_SIGNS.filter((re) => re.test(s)).length;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!, head = LEGAL_HEAD.test(l), foot = FOOTER.test(l);
    if (!head && !foot && !LEGAL_START.test(l)) { out.push(l); continue; }
    let end = i; // Hasta donde llega ese párrafo; un título suelto se lleva el que sigue.
    while (end < lines.length && lines[end]!.trim()) end++;
    if (head && end === i + 1 && l.length < 60) { while (end < lines.length && !lines[end]!.trim()) end++; while (end < lines.length && lines[end]!.trim()) end++; }
    const text = lines.slice(i, end).join(' ').slice(0, 4000);
    if (foot ? text.length < 400 : signs(text) >= (head ? 3 : 4)) i = end - 1;
    else out.push(l);
  }
  return out.some((l) => l.trim()) ? out : lines;
}
/**
 * En qué renglón empieza la despedida con su firma, o -1: «Saludos,» o el nombre de quien escribe, con pocos renglones debajo. Si debajo
 * hay una frase, no era la despedida: «Cordial saludo,» casi siempre abre el correo. Y si encima no hay más que un saludo o un nombre, lo
 * de abajo es el mensaje, por corto que sea: «Estimada Ana, / Cordial saludo. / Adjunto factura.».
 */
const JUST_A_NAME = /^[ \t*_]{0,10}\p{Lu}[\p{L}.'’-]{0,30}(?: {1,3}(?:(?:de|del|la|las|los|y) )?\p{Lu}[\p{L}.'’-]{0,30}){0,6}[ \t*_]{0,5}[,:]?[ \t]{0,5}$/u;
function signedAt(lines: string[], name: string | null): number {
  const said = lines.findIndex((l) => talks(l) && !HELLO.test(l)), first = wordsOf(name ?? '')[0];
  const body = lines.findIndex((l) => !!l.trim() && !(l.length < 80 && !talks(l) && (HELLO.test(l) || CLOSING.test(l) || (JUST_A_NAME.test(l) && !/\.\s*$/.test(l)))));
  let at = -1;
  // De abajo hacia arriba y solo mientras quepa una firma: un correo con miles de «Saludos» no puede costar nada.
  for (let i = lines.length - 1, below = 0; i > 0 && below <= 8; i--) {
    const l = lines[i]!;
    if (!l.trim()) continue;
    if (CLOSING.test(l) && (body < 0 || body > i)) { below++; continue; }
    if (inOneLine(l, name) || l.length < 80 && (CLOSING.test(l) || (name && wordsOf(l).length <= 6 && sameName(name, l)) || (!below && !!first && wordsOf(l).join(' ') === first))) {
      const after = lines.slice(i + 1).join('\n').split(/\n{2,}/).filter((p) => !POSTSCRIPT.test(p) && talks(p));
      if (!after.length || (!after.some((p) => /[.?!…]\s{0,5}$/.test(p)) && said >= 0 && said < i && !CORDIAL.test(l))) at = i;
    }
    below++;
  }
  return at;
}
/** «Ana Torres | Gerente de Compras | Andina»: la firma entera en un renglón. */
const inOneLine = (l: string, name: string | null) => { if (!name || l.length > 240 || !/[|•]/.test(l)) return false; const me = wordsOf(name), first = wordsOf(l.split(/[|•]/, 1)[0]!); return me.length > 1 && first.length <= 6 && sameName(name, first.join(' ')); };
/** Y sin firma. La posdata («PD: …») sí se queda. */
export function whatTheySaid(body: string, name: string | null = null): string {
  const lines = withoutQuote(body).split('\n').filter((l) => !isNoise(l)).map((l) => (l.trim() ? l : '')), at = signedAt(lines, name);
  const ps = at > 0 ? lines.findIndex((l, i) => i > at && POSTSCRIPT.test(l)) : -1;
  const kept = at > 0 ? [...lines.slice(0, at), ...(ps > 0 ? ['', ...lines.slice(ps)] : [])] : lines;
  return unwrap(kept.join('\n').replace(/^[ \t]{0,20}[-•*][ \t]{0,20}\n\n{0,3}[ \t]{0,20}/gm, '• '))
    .replace(/@([^<\n@]{2,60}?)\s{0,3}<[^>\s@]{1,120}@[^>\s]{1,200}>/g, '@$1')
    .replace(/\*([^*\n]{1,400})\*/g, '$1')
    .replace(/\n{3,}/g, '\n\n').trim()
    // «… para avanzar. Saludos.» al final de un párrafo.
    .replace(/([.!?]) (?:saludos(?: cordiales)?|slds)[.,!]{0,3}$/i, '$1').trim();
}
/** Lo que alguien dice de sí en su firma. `phones`: como los escribió; con qué país van lo resuelve quien los vaya a guardar. */
export interface MailSign { role: string | null; phones: string[] }
/** La palabra que hace de un renglón un cargo. En singular: «Consultores Andinos» es una empresa. */
const JOB = /(?:^|[^\p{L}])(?:(?:vice|sub|co)[ -]?)?(?:president[ea]?|gerente|director[ae]?|coordinador[ae]?|jef[ea]|l[ií]der|lead|manager|head|chief|ceo|cto|cfo|coo|cmo|cio|s?vp|founder|fundador[ae]?|soci[oa]|partner|owner|propietari[oa]|analista|analyst|asesor[ae]?|advisor|consultor[ae]?|consultant|abogad[oa]|lawyer|attorney|counsel|ingenier[oa]|engineer|ejecutiv[oa]|executive|asistente|assistant|auxiliar|especialista|specialist|desarrollador[ae]?|developer|diseñador[ae]?|designer|contador[ae]?|accountant|tesorer[oa]|treasurer|secretari[oa] (?:general|ejecutiv[oa]|académic[oa]|jurídic[oa]|privad[oa])|administrador[ae]?|administrator|representante|representative|supervisor[ae]?|encargad[oa]|responsable|profesional|técnic[oa]|arquitect[oa]|docente|profesor[ae]?|professor|rector[ae]?|decan[oa]|officer|comprador[ae]?|buyer|auditor[ae]?|economista)(?=$|[^\p{L}])/iu;
/** Números de una firma que no son para llamar. */
const NOT_PHONE = /(?:^|[^\p{L}])(?:nit|ruc|rut|rfc|cuit|fax|cuenta|cta|account|iban|swift|cci|c\.?c|dni|cédula|cedula|factura|invoice|pedido|orden|ticket|radicado|caso|matrícula|t\.?p)(?=$|[^\p{L}])/iu;
const PHONE = /(?:\+|\(\+)?\(?\d[\d ().–-]{5,20}\d/g, DAY = /^\d{1,4}([-.])\d{1,2}\1\d{1,4}$/;
/**
 * El cargo y el teléfono con que alguien firma: ayudan a saber quién es quién en un hilo con mucha gente. Solo de la firma (lo que va después
 * de «-- », de la despedida o de su nombre) y solo lo que se reconoce sin duda; muchas firmas son una imagen o no traen nada, y entonces nada.
 */
export function signatureOf(body: string, name: string | null = null): MailSign {
  const own = ownPart(body), mark = SIGNATURE.exec(own), said = (mark ? own.slice(0, mark.index) : own).split('\n').map((l) => (isNoise(l) ? '' : l)), at = signedAt(said, name);
  const lines = withoutNotices([...(at > 0 ? said.slice(at) : []), ...(mark ? own.slice(mark.index + mark[0].length, mark.index + 4000).split('\n') : [])])
    .map((l) => l.slice(0, 400).replace(/\[(?:image|cid):[^\]]*\]|<[^>\s]{1,300}>|[*_]/gi, ' ').replace(/[ \t]+/g, ' ').trim()).filter((l) => l && !POSTSCRIPT.test(l)).slice(0, 12);
  const me = wordsOf(name ?? ''), sign: MailSign = { role: null, phones: [] };
  for (const l of lines) for (const x of l.split(/\s?[|•\t]\s?/)) {
    // «Ana Torres - Coordinadora»: el nombre ya se sabe.
    const words = wordsOf(x), named = me.length > 1 && me.every((w, i) => words[i] === w), rest = named ? x.split(/\s/).slice(me.length).join(' ') : x, role = rest.replace(/^[\s,:·–—-]+|[\s,.;·–—-]+$/g, '');
    if (!sign.role && role.length > 2 && role.length <= 70 && /^\p{Lu}/u.test(role) && !/[\d@:?!]|https?|www\.|\bS\.?A\b|\bLtda\b|\bLLC\b|\bInc\b/i.test(role) && wordsOf(role).length <= 9 && JOB.test(role) && !CLOSING.test(role)) sign.role = role;
    if (sign.phones.length < 2 && !NOT_PHONE.test(x)) for (const m of x.match(PHONE) ?? []) { const n = m.replace(/\D/g, '').length, tel = m.trim(); if (n >= 7 && n <= 15 && !DAY.test(tel) && sign.phones.length < 2 && !sign.phones.includes(tel)) sign.phones.push(tel); }
  }
  return sign;
}
/** El texto plano de un correo viene partido a ~76 columnas: se vuelven a unir los renglones de un mismo párrafo. */
function unwrap(s: string): string {
  const out: string[] = [];
  let long = 0; // Lo que medía el último renglón tal como vino.
  for (const l of s.split('\n')) {
    const prev = out.at(-1);
    if (prev !== undefined && long >= 58 && long <= 100 && l.trim() && !/^\s*(?:[-•*]|\d+[.)])\s/.test(l) && !prev.startsWith('• ')) out[out.length - 1] = `${prev.trimEnd()} ${l.trim()}`;
    else out.push(l.trimEnd());
    long = l.length;
  }
  return out.map((l) => l.trimStart().replace(/^[-*]\s{2,}/, '• ')).join('\n').replace(/^(• .*)\n\n(?=• )/gm, '$1\n');
}

/** Un escritorio, no una persona: «Servicio al Cliente» de dos empresas no es la misma gente. */
const DESK = new Set('servicio servicios atencion cliente clientes recursos humanos mesa ayuda soporte ventas compras cartera tesoreria contabilidad facturacion factura facturas cobranza cobranzas cuentas pagos proveedores administracion administrativo admin gerencia area equipo contacto contact info hola hello recepcion secretaria legal juridica notificaciones sistemas comercial support sales billing accounts payable team office customer service help desk human resources'.split(' '));
/**
 * El buzón de una empresa («Administración Andina», facturacion@…), no el de alguien. Todo lo que dice tiene que ser del buzón o de la
 * marca: hay quien se apellida Mesa o Ventas.
 */
export function isDesk(p: MailPerson): boolean {
  const at = emailDomain(p.email), brand = at && !isPersonalDomain(at) ? wordsOf(mainDomain(at).split('.')[0]!).join('') : '', isBrand = (w: string) => !!brand && (brand.includes(w) || w.includes(brand));
  const of = (s: string) => wordsOf(s.slice(0, 200).replace(/\d+/g, ' ')), named = p.name && !p.name.includes('@') ? of(p.name) : [], words = named.every(isBrand) ? of(p.email.split('@')[0]!) : named;
  return words.some((w) => DESK.has(w)) && words.every((w) => DESK.has(w) || w.length < 3 || isBrand(w));
}
/**
 * Con qué se reconoce a alguien que aparece con dos direcciones: las letras de su nombre y apellido, que casi siempre son también las de su
 * correo («Torres, Ana», «Ana Torres» y «ana.torres@…»). Si no alcanza para saberlo, su dirección. Es un parecido: sirve para no nombrar dos
 * veces a la misma persona, y siempre se dice que la dirección es otra.
 */
export function personKey(p: MailPerson): string {
  const name = p.name && !p.name.includes('@') ? p.name : p.email.split('@')[0]!.split('+')[0]!, words = wordsOf(name.slice(0, 200).replace(/\d+/g, ' ')).filter((w) => w.length > 1);
  return words.length > 1 && !words.some((w) => DESK.has(w)) ? [...words.join('')].sort().join('') : norm(p.email);
}
export function mailToChat<F = string>(mails: readonly RawMail<F>[]): MailBubble<F>[] {
  const list = [...mails].sort((a, b) => a.at.localeCompare(b.at));
  const seen = new Set<string>(), known = new Map<string, MailPerson>(), out: MailBubble<F>[] = [];
  const late: { mail: RawMail<F>; emoji: string; by: string; quoted: string }[] = [];
  for (const m of list) {
    const people = [m.from, ...m.to, ...m.cc];
    const fresh = seen.size ? people.filter((p, i) => !seen.has(norm(p.email)) && people.findIndex((x) => norm(x.email) === norm(p.email)) === i) : [];
    const again = fresh.flatMap((p) => { const was = known.get(personKey(p)); return was ? [{ email: p.email, name: p.name ?? was.name }] : []; });
    const added = fresh.filter((p) => norm(p.email) !== norm(m.from.email) && !known.has(personKey(p)));
    for (const p of people) { const k = personKey(p); seen.add(norm(p.email)); if (!known.get(k)?.name) known.set(k, p); }
    const r = REACTION.exec(m.body.slice(0, 600));
    if (r) { late.push({ mail: m, emoji: r[1]!, by: m.from.name ?? m.from.email, quoted: m.body.slice(r[0].length) }); continue; }
    // Un reenvío sin comentario no trae nada propio: ahí lo reenviado es el mensaje.
    const own = whatTheySaid(m.body, m.from.name), text = own || (FORWARD.test(m.body) ? m.body.trim() : '');
    out.push({ id: m.id, at: m.at, from: m.from, to: m.to, cc: m.cc, text, trimmed: text.length < m.body.trim().length, files: m.files ?? [], reactions: [], added, ...(again.length ? { again } : {}) });
  }
  // La reacción cita el mensaje al que responde: el primer texto citado dice cuál es.
  for (const r of late) {
    const said = r.quoted.slice(0, 20_000).replace(/^[> \t]+/gm, '').replace(/<[^>]{0,400}>|\*/g, '').replace(/\s+/g, ' ');
    let best: MailBubble<F> | null = null, where = Infinity;
    for (const b of out) {
      const key = b.text.replace(/\s+/g, ' ').slice(0, 36), i = key.length > 5 ? said.indexOf(key) : -1;
      if (i >= 0 && i < where) { best = b; where = i; }
    }
    if (best) best.reactions.push({ emoji: r.emoji, by: r.by });
    else out.push({ id: r.mail.id, at: r.mail.at, from: r.mail.from, to: r.mail.to, cc: r.mail.cc, text: r.emoji, trimmed: true, files: [], reactions: [], added: [] });
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}
const lettersIn = (s: string) => s.slice(0, 400).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
interface Seen { email: string; at: string; snippet: string }
/**
 * ¿El mismo correo, visto desde dos cuentas mías? Mismo remitente, con segundos de diferencia y el mismo texto: dos facturas distintas
 * del mismo robot llegan a la vez y con igual asunto. Cada buzón corta el resumen a su modo: se comparan solo letras y números.
 */
export function sameMail(a: Seen, b: Seen): boolean {
  if (a.email !== b.email || Math.abs(Date.parse(a.at) - Date.parse(b.at)) > MAIL_TWIN_MS) return false;
  const x = lettersIn(a.snippet), y = lettersIn(b.snippet), n = Math.min(x.length, y.length);
  return n < 20 ? x === y : x.slice(0, n) === y.slice(0, n);
}
export const MAIL_TWIN_MS = 2 * 60_000;
export const cleanSubject = (s: string) => s.slice(0, 1000).replace(/^\s*(?:(?:re|rv|fw|fwd|aw|enc)\s*:\s*)+/i, '').trim();
/** Con qué asunto sale una respuesta. */
export const reSubject = (s: string) => (/^\s*(re|rv|aw)\s*:/i.test(s) ? s : `Re: ${s}`);
