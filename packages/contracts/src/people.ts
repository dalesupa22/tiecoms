/**
 * Con quién hablo y qué falta por responder (CH140, docs/CORREO.md y docs/WHATSAPP.md). Reglas puras: las usan el servidor y la web,
 * para que «Sin responder» diga lo mismo en la ficha, en el chat y en la relación.
 */
const fold = (s: string, max = 2000) => s.slice(0, max).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
export const wordsOf = (s: string): string[] => fold(s).match(/[\p{L}\p{N}]+/gu) ?? [];

/** El nombre con que firma alguien es el de esta persona: están su primer nombre y otro más (una sola palabra no alcanza). */
export function sameName(person: string, sender: string | null | undefined): boolean {
  const a = wordsOf(person), b = new Set(wordsOf(sender ?? ''));
  return a.length > 1 && b.has(a[0]!) && a.slice(1).filter((w) => w.length > 2 && b.has(w)).length >= 1;
}

const set = (s: string) => new Set(s.split(' '));
/** Con una de estas basta para cerrar: ya no esperan nada de mí. */
const CLOSERS = set('gracias graciass thanks thank thx ty ok oki okis okay okey listo lista vale dale perfecto perfecta excelente super genial buenisimo entendido recibido enterado enterada confirmado confirmada si no claro igualmente yes yep sure great perfect cool noted done jaja jajaja jajajaja jeje');
/** Acompañan, pero solas no dicen nada («Buenos días» sí espera que contesten). */
const FILLERS = set('muchas muchisimas mil a ti usted ustedes vos you so very much de una nada con mucho gusto por todo tu su la el lo y muy bien quedo quedamos atento atenta atentos feliz lindo linda buen buena buenos buenas dia dias tarde tardes noche noches fin semana que tengas tenga tengan saludos saludo abrazo abrazos un una hola bro parce amigo amiga hermano jefe doctor doctora dr dra ingeniero ingeniera inge senor senora sr sra don dona profe estimado estimada good day weekend');
/** «Gracias, Leo», «ok 👍», un sticker: es lo último que dijeron, pero no hay nada que responder. `names`: las dos personas. */
export function isCourtesy(text: string, names: readonly (string | null | undefined)[] = []): boolean {
  if (/[?¿]/.test(text)) return false;
  const words = wordsOf(text);
  if (!words.length) return true;
  if (words.length > 12) return false;
  const known = new Set(names.flatMap((n) => wordsOf(n ?? '')));
  return words.some((w) => CLOSERS.has(w)) && words.every((w) => CLOSERS.has(w) || FILLERS.has(w) || known.has(w));
}

/** Un favor o algo que necesitan de mí, como se escribe de verdad: sin signos, sin tildes, de tú y de usted. Sobre el texto plegado. */
const REQUEST = new RegExp(String.raw`(?:^|[^\p{L}\p{N}])(?:` + [
  String.raw`por fa(?:vor(?:cito)?)?|porfa(?:vor|vorcito)?|porfis|plis|pls|please|asap|urge(?:nte)?`,
  // «me confirmas», «nos colabora». «El banco nos confirma que ya pagó» no pide nada.
  String.raw`(?:me|nos) (?:confirma|avisa|ayuda|colabora|regala)[sn]?(?! que)`,
  String.raw`(?:me|nos) (?:cuentas|mandas|envias|pasas|compartes|explicas|llamas|recuerdas|indicas|firmas|contestas|respondes|escribes|dices|das|dejas|prestas|revisas)`,
  String.raw`(?:me|nos) (?:pued(?:es|en|e)|podri(?:as|an|a))|podri(?:as|an|amos)|sera que|sabes? si|saben si|pudiste|pudieron|has podido`,
  String.raw`pued(?:es|en) (?:(?:me|nos) )?(?:envi|mand|pas|revis|confirm|ayud|llam|compart|firm|respond|contest|avis|explic|ven|habl|dar|dec|hac|mir|ver)\p{L}{0,8}`,
  // «avísame», «mándenmelo», «cuénteme», «dime»
  String.raw`(?:avis|confirm|mand|cuent|pas|llam|ayud|regal|colabor|firm|contest|envi|explic|expliqu|indic|indiqu|recuerd|compart|escrib|respond|dig)(?:a|e|an|en)(?:me|nos)(?:l[oa]s?)?|di(?:me|nos|melo)`,
  String.raw`necesit(?:o|amos|aria|ariamos)|(?:me|nos) faltan?(?! \p{L}{1,14}(?:ar|er|ir)(?:$|[^\p{L}]))|faltan? (?:tus?|sus?|que (?:me|nos|tu|ustedes?))`,
  String.raw`a la espera de|esper(?:o|amos) (?:tus?|sus?)|qued(?:o|amos) (?:muy )?(?:pendientes?|atent[oa]s?) (?:de|a|por) (?:tus?|sus?|la respuesta|una respuesta)`,
  String.raw`pregunt(?:a|an|o|aba|aban|ar) (?:si|por|cuando|cuant[oa]s?|que|quien|donde|como|cual)|pregunt\p{L}{0,4}(?:te|le|les)|pregunta para (?:ti|usted|ustedes|vos)`,
  String.raw`(?:quisiera(?:mos)?|queria(?:mos)?|quiero|queremos|me gustaria|nos gustaria) (?:saber|confirmar|pedir|consultar|solicitar|agendar|coordinar|que (?:me|nos))\p{L}{0,4}`,
  String.raw`(?:te|le|les) (?:pido|pedimos|encargo)|solicit(?:o|amos)|agradeceri(?:a|amos)|agradezco (?:me|nos|si|que)`,
  String.raw`(?:cuando|apenas|en cuanto|si) (?:puedas|puedan?|teng(?:as|an?) (?:un )?(?:tiempo|momento|rato|chance))|tien(?:es|en|e) (?:un )?(?:minut|moment|rat|tiempo|espacio|disponib)\p{L}{0,8}|tienes que`,
  String.raw`(?:can|could|would|will|did|do|have|are) (?:you|we)|let (?:me|us) know|(?:i|we) need|need (?:you|your)|(?:send|call|tell) (?:me|us)|waiting for you|looking forward to (?:your|hearing)|any (?:update|news)|when you (?:can|get|have)`,
].join('|') + String.raw`)(?:$|[^\p{L}\p{N}])`, 'u');
/** Una pregunta sin signos: al empezar, o con su tilde después de una pausa. */
const ASKED = /^(?:[\p{L}]{1,14}[ ,.!]{1,3}){0,4}(?:como (?:vas?|van|estas?|estan|sigue|quedo|quedamos|vamos)|cuando (?:sale|salen|nos|pued|pod|tien|es)|que (?:paso|hubo|mas|tal|hay|novedad|sabes|opina|dices)|quiubo|cuanto (?:cuesta|vale|es|seria|demora|se demora|falta)|donde (?:esta|queda|nos|es)|a que hora|quien (?:va|viene|firma|es))/u;
const ACCENTED = /(?:^|[.,;:!\n]\s{0,3}|\sy\s)(?:cuándo|cuánt[oa]s?|dónde|cómo(?! no)|quién(?:es)?|cuál(?:es)?|a qué hora|qué (?:pasó|hay|más|hago|hacemos|opina|dice|te |les |le |tal|día|hora|necesita|falta|sigue|toca))/u;
const GREET = set('hola holaa holi alo hi hello hey buenos buenas buen good'), BYE = set('feliz tengas tenga tengan abrazo abrazos saludos saludo');
/**
 * Espera algo de mí: una pregunta, un favor, un saludo sin contestar o una nota de voz (no se sabe qué dice). Contar algo («ya lo radiqué»,
 * «te aviso apenas salga») no pide nada. Así, cuando dice que alguien espera, es porque espera.
 */
export function asksFor(text: string, names: readonly (string | null | undefined)[] = []): boolean {
  const plain = text.slice(0, 20_000).replace(/https?:\/\/\S+/g, ' ');
  if (/[?¿]|🎤/u.test(plain)) return true;
  if (isCourtesy(plain, names)) return false;
  const words = wordsOf(plain), known = new Set(names.flatMap((n) => wordsOf(n ?? '')));
  if (words.length <= 8 && words.every((w) => known.has(w) || GREET.has(w) || FILLERS.has(w))) return words.every((w) => known.has(w)) || (words.some((w) => GREET.has(w)) && !words.some((w) => BYE.has(w)));
  // «No necesito nada» no pide nada. (Sin «lookbehind»: Safari no lo entiende hasta iOS 16.4.)
  const flat = fold(plain, 6000).replace(/\s+/g, ' ').replace(/\bno necesit/g, 'no ').trim();
  return REQUEST.test(flat) || ASKED.test(flat) || ACCENTED.test(plain.slice(0, 6000).toLowerCase());
}
/** Lo mismo con el resumen de un correo. Si es largo, le falta el final y no se sabe: se cuenta, y al abrirlo se aclara. */
export const mayAsk = (snippet: string, names: readonly (string | null | undefined)[] = []): boolean => (snippet.length >= 150 ? !isCourtesy(snippet, names) : asksFor(snippet, names));
/** Pasado este tiempo ya no se avisa: nadie contesta hoy algo de hace dos meses porque se lo recuerden. */
export const OWED_DAYS = 30;
export const isRecent = (at: string, now = Date.now()) => now - Date.parse(at) < OWED_DAYS * 86_400_000;
/**
 * Lo que quedó esperando respuesta en un chat de dos: de lo que escribió después de lo último mío, lo más reciente que pide algo.
 * `tail`: los últimos mensajes, del más nuevo al más viejo. `seen`: ya le reaccioné. `voice`: una nota de voz. `until`: hasta cuándo dije «Ya está».
 */
export function pendingIn<T extends { mine: boolean; at: string; text: string; seen?: boolean; voice?: boolean }>(tail: readonly T[], names: readonly (string | null | undefined)[], until = 0): T | null {
  const end = tail.findIndex((m) => m.mine), theirs = end < 0 ? tail : tail.slice(0, end);
  if (!theirs.length || theirs[0]!.seen) return null;
  return theirs.find((m) => isRecent(m.at) && Date.parse(m.at) > until && (m.voice || asksFor(m.text, names))) ?? null;
}

/** Lo manda un sistema, no una persona: no espera respuesta ni es alguien con quien se hable. */
const NO_REPLY = 'no-?_?reply|do-?not-?reply|noresponder|no-?responder|mailer(?:-daemon)?|microsoftexchange[0-9a-f]{6,64}|postmaster|bounces?|calendar-notification', NAME_ENDS = String.raw`(?:[+._-]|\d|@|$)`;
const ROBOT = new RegExp(`^(?:${NO_REPLY}|notificacion(?:es)?|notifications?|notify|alertas?|alerts?|avisos?|newsletter|boletin|marketing|news|automatic[oa]?)${NAME_ENDS}`, 'i'), NOBODY = new RegExp(`^(?:${NO_REPLY})${NAME_ENDS}`, 'i');
export const isRobot = (email: string): boolean => ROBOT.test(email);
/** Ahí no lee nadie. Los demás (`marketing@`, `notificaciones@`) mandan cosas solos, pero también son el buzón de un área: si alguien les escribe, hay quien lo lea. */
export const isNoReply = (email: string): boolean => NOBODY.test(email);

const DATED = String.raw`(?:\d{1,2}\s(?:de\s)?\p{L}{3,10}\.?(?:\sde)?|\p{L}{3,9}\.?\s\d{1,2},)(?:\s\d{4}|\s?$)`;
const DAY = '(?:[Ll]un|[Mm]ar|[Mm]i[eé]|[Jj]ue|[Vv]ie|[Ss][aá]b|[Dd]om|[Mm]on|[Tt]ue|[Ww]ed|[Tt]hu|[Ff]ri|[Ss]at|[Ss]un)';
/**
 * Donde empieza lo citado en un resumen: «El mié, 2 dic 2026…», «On Wed, Dec 2, 2026…», «De: …», «----- Mensaje original». El día abreviado
 * con su coma no lo escribe nadie en una frase; con la fecha en palabras tiene que decir quién escribió: «la audiencia es el 15 de enero de
 * 2027, ¿puedes ir?» no es una cita.
 */
const QUOTED = new RegExp(String.raw`(?:^|\s)(?:(?:El|On)\s(?:${DAY}[.,]{1,2}\s${DATED}|(?:${DAY}\p{L}{0,8},\s)?${DATED}[^?!¿¡]{0,160}?(?:escribió|wrote|[<(]\S{1,80}@))|_{8,}|-{4,}|(?:De|DE|From|FROM|Desde):\s\S)`, 'u');
const REACTED = /^\s{0,5}(\p{Extended_Pictographic}\S{0,12})\s.{0,200}?(?:reaccionó a través de|reacted via)\sGmail/su;
/** Donde empieza la despedida con la firma: «Saludos, Ana Gómez · Directora…». Un «Cordial saludo» casi siempre abre el correo: no cuenta. */
const SIGNED = /[\s.!)…](?:(?:Muchos\s)?[Ss]aludos|Un\ssaludo|Cordialmente|Atentamente|(?:Un\s(?:fuerte\s|gran\s)?a|A)brazos?|Qued(?:o|amos)\satent[oa]s?|(?:(?:Kind|Best|Warm)\s[Rr]|R)egards|(?:Yours\s)?[Ss]incerely|Cheers)[,:]?(?:\s{1,3}(?:[-*_]{1,2}\s?)?\p{Lu}|\s{0,3}$)/u;
/** Lo que alguien escribió, en el resumen que da el buzón: sin lo citado ni la firma. De una reacción queda el emoji. */
export function cleanSnippet(s: string): string {
  const text = s.slice(0, 600), at = QUOTED.exec(text), emoji = REACTED.exec(text)?.[1];
  if (emoji) return emoji;
  const said = (at && at.index > 0 ? text.slice(0, at.index) : text).replace(/(^|\s)\*([^*\s][^*\n]{0,78})\*/g, '$1$2').trim(), bye = SIGNED.exec(said), before = bye ? wordsOf(said.slice(0, bye.index)) : [];
  // «Buenas tardes, Leo. Saludos, Ana me pidió…» apenas empieza: se corta cuando ya se dijo algo, aunque sea «Listo, gracias».
  return bye && (before.some((w) => CLOSERS.has(w)) || before.filter((w) => w.length > 1 && !GREET.has(w) && !FILLERS.has(w)).length >= 3) ? said.slice(0, bye.index + 1).trim() : said;
}
/** De quién es el correo que alguien reenvió sin escribir nada: el resumen empieza con su encabezado. null: dice algo propio. */
export function forwardedFrom(snippet: string): string | null {
  const m = /^\s{0,5}(?:[-_]{4,60}[^-\n]{0,40}(?:-{4,60})?\s{0,5})?(?:De|DE|From|FROM):\s{1,3}(?:([^<>@\n]{1,120}?)\s{0,3}[<[(](?:mailto:)?\S{1,100}@|(\S{1,100}@\S{1,150}))/u.exec(snippet.slice(0, 500));
  return m ? (m[1] ?? m[2])!.replace(/^["'\s]+|["'\s]+$/g, '') || null : null;
}

/** Lo que muchas llevan en el nombre: no distingue a una de otra. */
const PLAIN = new Set('sa sas srl sac saa eirl ltda ltd llc inc corp cia compania company grupo group holding empresa empresas asociados associates abogados abogado legal law estudio consultores consultoria consulting servicios services soluciones solutions universidad university instituto colegio fundacion corporacion asociacion banco bank notaria clinica hospital agencia agency tecnologia technology tech digital global central nacional national internacional international colombia peru mexico chile ecuador argentina bolivia brasil panama espana venezuela uruguay paraguay latam bogota lima medellin cali quito santiago'.split(' '));
const SMALL = new Set('de del la las el los y e en the of and for'.split(' '));
const nameWords = (company: string) => wordsOf(company).filter((w) => w.length > 1 && !SMALL.has(w));
/** Las palabras que distinguen a una empresa. Si no tiene ninguna propia («Estudio Quito»), todas; si es una sola y muy común, ninguna. */
export function brandOf(company: string): string[] {
  const all = nameWords(company), own = all.filter((w) => w.length > 2 && !PLAIN.has(w));
  return own.length ? own : all.length > 1 ? all : [];
}
/**
 * ¿Así se guarda a alguien de esa empresa? «Teresa Andina Pagos», o el grupo «Andina · urgentes», para Andina Legal. Solo sirve para
 * preguntar. «Carmen Pérez» es el nombre de alguien, no del Colegio del Carmen: una sola palabra al comienzo no basta.
 */
export function namedAfter(name: string, company: string, group = false): boolean {
  const words = wordsOf(name), need = brandOf(company);
  return need.length > 0 && need.every((w) => words.includes(w)) && (group || need.length > 1 || words[0] !== need[0] || nameWords(company).every((w) => words.includes(w)));
}

/** Un número de WhatsApp como lo escriben: con indicativo si lo trae; si son diez dígitos sueltos, el del país de `mine`. */
export function waDigits(raw: string, mine: string | null = null): string | null {
  const digits = raw.replace(/\D/g, ''), full = raw.trim().startsWith('00') ? digits.slice(2) : digits;
  if (raw.trim().startsWith('+') || raw.trim().startsWith('00') || full.length > 10) return /^[1-9]\d{7,14}$/.test(full) ? full : null;
  const prefix = mine && mine.length > 10 ? mine.slice(0, -10) : '57';
  return full.length === 10 && !full.startsWith('0') ? prefix + full : null;
}
/** El mismo celular, escrito de las dos formas en que WhatsApp lo guarda (México 521, Argentina 549, Brasil con y sin el 9). */
export function waSame(digits: string): string[] {
  const out = new Set([digits]);
  if (/^52\d{10}$/.test(digits)) out.add(`521${digits.slice(2)}`); else if (/^521\d{10}$/.test(digits)) out.add(`52${digits.slice(3)}`);
  if (/^54\d{10}$/.test(digits)) out.add(`549${digits.slice(2)}`); else if (/^549\d{10}$/.test(digits)) out.add(`54${digits.slice(3)}`);
  if (/^55\d{2}9\d{8}$/.test(digits)) out.add(digits.slice(0, 4) + digits.slice(5)); else if (/^55\d{2}[6-9]\d{7}$/.test(digits)) out.add(`${digits.slice(0, 4)}9${digits.slice(4)}`);
  return [...out];
}
/** Un celular de cada país sin su indicativo. Primero los más probables: es el orden en que se ofrecen. */
const MOBILE: [code: string, iso: string, mobile: RegExp][] = [
  ['57', 'CO', /^(?:3\d{9}|60[1-8]\d{7})$/], ['51', 'PE', /^9\d{8}$/], ['52', 'MX', /^1?[2-9]\d{9}$/], ['1', 'US', /^[2-9]\d{9}$/], ['56', 'CL', /^9\d{8}$/], ['593', 'EC', /^9\d{8}$/], ['54', 'AR', /^9?[1-9]\d{9}$/], ['34', 'ES', /^[67]\d{8}$/], ['55', 'BR', /^[1-9]\d9?\d{8}$/], ['58', 'VE', /^4\d{9}$/],
  ['507', 'PA', /^6\d{7}$/], ['506', 'CR', /^[5-8]\d{7}$/], ['502', 'GT', /^[3-5]\d{7}$/], ['503', 'SV', /^[67]\d{7}$/], ['504', 'HN', /^[389]\d{7}$/], ['505', 'NI', /^[578]\d{7}$/], ['591', 'BO', /^[67]\d{7}$/], ['595', 'PY', /^9\d{8}$/], ['598', 'UY', /^9\d{7}$/],
];
/** De qué país es un número con indicativo. null: no se sabe, o no parece un celular de ahí. */
export const phoneCountry = (digits: string): { code: string; iso: string } | null => { const x = MOBILE.find(([code, , is]) => digits.startsWith(code) && is.test(digits.slice(code.length))); return x ? { code: x[0], iso: x[1] } : null; };
/** El indicativo de un país por sus dos letras, que es también como terminan muchos de sus dominios. */
export const codeOfCountry = (iso: string): string | null => MOBILE.find(([, x]) => x === iso.toUpperCase() && x !== 'US')?.[0] ?? null;
/** Le faltan números para ser un celular de ese país: `local`, sin el indicativo; `full`, con él. */
const lacks = (code: string, full: string, local = '') => {
  const is = MOBILE.find(([c]) => c === code)?.[2], short = (x: string) => !!x && !is!.test(x) && [1, 2, 3, 4, 5, 6, 7, 8, 9].some((n) => is!.test(x + '0'.repeat(n)));
  return !!is && (short(local) || (full.startsWith(code) && short(full.slice(code.length))));
};
/**
 * Qué números puede ser lo que alguien escribió, para que escoja viendo el país en vez de adivinar el indicativo. Con «+», ese y ninguno
 * más. Sin él, el de cada país donde cabe: si cabe en alguno de `codes` (los de su empresa y el mío), solo en esos. Vacío: le falta algo.
 * A un celular de Perú sin el último dígito no se le busca otro país donde quepa: así se guardaría uno que no es.
 */
export function phoneGuesses(raw: string, codes: readonly string[] = []): string[] {
  const text = raw.trim(), digits = text.replace(/\D/g, ''), full = text.startsWith('00') ? digits.slice(2) : digits, whole = /^[1-9]\d{7,14}$/.test(full);
  const alone = whole && !MOBILE.some(([code]) => lacks(code, full)) ? [full] : [];
  if (text.startsWith('+') || text.startsWith('00')) return alone;
  if (full.length > 10 && phoneCountry(full)) return [full];
  // El cero del comienzo solo se marca dentro del país.
  const local = full.replace(/^0/, ''), fits = MOBILE.filter(([, , is]) => is.test(local)).map(([code]) => code), near = codes.filter((c, i) => fits.includes(c) && codes.indexOf(c) === i);
  if (!near.length && codes.some((c) => lacks(c, full, local))) return [];
  return fits.length ? (near.length ? near : fits).slice(0, 3).map((c) => c + local) : full.length > 10 ? alone : [];
}
/** Cómo se leen los números de cada país: el indicativo y sus grupos. Los demás van seguidos. */
const GROUPS: [string, ...number[]][] = [['57', 3, 7], ['51', 3, 3, 3], ['1', 3, 3, 4], ['34', 3, 3, 3], ['521', 2, 4, 4], ['52', 2, 4, 4], ['549', 2, 4, 4], ['54', 2, 4, 4], ['55', 2, 5, 4], ['55', 2, 4, 4], ['56', 1, 4, 4], ['58', 3, 7], ['593', 2, 3, 4], ['591', 4, 4], ['595', 3, 3, 3], ['598', 2, 3, 3], ...['502', '503', '504', '505', '506', '507'].map((c): [string, ...number[]] => [c, 4, 4])];
/** «+57 300 5750500», «+51 987 654 301». */
export function phoneText(digits: string): string {
  const [code, ...parts] = GROUPS.find(([c, ...g]) => digits.startsWith(c) && digits.length === c.length + g.reduce((a, b) => a + b, 0)) ?? [''];
  let at = code.length;
  return code ? [`+${code}`, ...parts.map((n) => digits.slice(at, at += n))].join(' ') : `+${digits}`;
}
