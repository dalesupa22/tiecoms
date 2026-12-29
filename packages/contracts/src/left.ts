/**
 * Quién ya no trabaja en su empresa (CH140, docs/GRUPOS.md › Quien ya no está). Reglas puras: solo sirven para preguntar. Que alguien ya
 * no está lo dice su empresa al desactivar su cuenta, o lo digo yo; un rebote o un «ya no trabajo aquí» nunca lo marcan solos.
 */
import { waSame } from './people.ts';

/** Lo que marqué de alguien. `key`: `p:` y su id en chaggu, `m:` y su correo, o `w:` y su número. */
export interface LeftMarkDTO { key: string; state: 'gone' | 'here'; at: string }
export interface LeftWho { personId?: string | null; emails?: readonly string[]; phones?: readonly string[] }
/** Alguien de chaggu es su cuenta: si cambia de empresa, su correo viejo no dice nada. Quien no está es sus direcciones. */
export const leftKeys = (who: LeftWho): string[] => (who.personId ? [`p:${who.personId}`] : [...(who.emails ?? []).map((e) => `m:${e.toLowerCase()}`), ...(who.phones ?? []).map((p) => `w:${p}`)]);
/** Lo último que marqué de esa persona, en cualquiera de sus direcciones. */
export function markOf(marks: ReadonlyMap<string, LeftMarkDTO>, who: LeftWho): LeftMarkDTO | null {
  const keys = leftKeys(who).flatMap((k) => (k.startsWith('w:') ? waSame(k.slice(2)).map((d) => `w:${d}`) : [k]));
  return keys.reduce<LeftMarkDTO | null>((best, k) => { const m = marks.get(k); return m && (!best || m.at > best.at) ? m : best; }, null);
}

const FIRM = String.raw`(?:la|el|esta|este|nuestra|nuestro|dicha|dicho|mi|su|the|this|our)\s(?:empresa|compañ[ií]a|firma|estudio|entidad|organizaci[oó]n|instituci[oó]n|universidad|banco|notar[ií]a|agencia|company|firm|organi[sz]ation|team)`;
/** «en Andina Legal», «en la empresa», «aquí». «En ese proyecto» o «con Excel» no dicen nada de su trabajo. */
const THERE = String.raw`(?:(?:en|para)\s(?:${FIRM}|\p{Lu}[\p{L}&.]+)|(?:con|de|a)\s${FIRM}|con\s(?:nosotros|ustedes)|aqu[ií]|ac[aá]|all[ií]|all[aá]|ah[ií])`;
const HERE_EN = String.raw`(?:(?:at|for|with|of|in)\s(?:${FIRM}|\p{Lu}[\p{L}&.]+)|with\sus|here|there)`;
const START = String.raw`(?:^|[^\p{L}\p{N}])`;
const BY = (person: 'me' | 'they') => (person === 'me'
  ? String.raw`(?:laboro|trabajo|hago\sparte|formo\sparte|pertenezco|(?:estoy|me\sencuentro)\s(?:laborando|trabajando|vinculad[oa]))`
  : String.raw`(?:labora|trabaja|hace\sparte|forma\sparte|pertenece|(?:est[aá]|se\sencuentra)\s(?:laborando|trabajando|vinculad[oa]))`);

/** Lo dice de sí. */
const ME = new RegExp(START + '(?:' + [
  String.raw`[Yy]a\sno\s${BY('me')}\s(?:m[aá]s\s)?${THERE}`,
  String.raw`(?:[Dd]ej[eé]|[Hh]e\sdejado)\sde\s(?:laborar|trabajar)\s${THERE}`,
  String.raw`[Mm]e\s(?:desvincul[eé]|retir[eé])\sde\s${FIRM}`,
  String.raw`(?:mi|Mi|MI)\s[uú]ltimo\sd[ií]a\s(?:laboral|de\strabajo|(?:en|con)\s${FIRM}|con\sustedes)`,
  String.raw`I(?:\sam|['’]m)?\sno\slonger\s(?:work(?:ing)?\s${HERE_EN}|employed|(?:with|at|part\sof)\s(?:${FIRM}|\p{Lu}))`,
  String.raw`I(?:\shave|['’]ve)\sleft\s${FIRM}`, String.raw`[Mm]y\slast\sday\s(?:at|with)\s(?:${FIRM}|\p{Lu})`,
].join('|') + ')', 'u');
/** Lo contesta su buzón, sin nombre: «esta persona ya no labora…», «este correo ya no está en uso». */
const BOX = new RegExp(START + '(?:' + [
  String.raw`(?:persona|funcionari[oa]|colaborador|colaboradora|emplead[oa]|trabajador|trabajadora|usuari[oa]|destinatari[oa]|titular)\s(?:[\p{L}]{1,14}\s){0,4}ya\sno\s${BY('they')}`,
  String.raw`[Ee]st[ae]\s(?:correo|buz[oó]n|cuenta|direcci[oó]n)(?:\s(?:de\scorreo|electr[oó]nic[oa])){0,2}\s(?:ya\sno\sest[aá]\s(?:en\suso|activ[oa]|habilitad[oa]|disponible)|(?:fue|ha\ssido|est[aá])\s(?:deshabilitad[oa]|desactivad[oa]|inhabilitad[oa]))`,
  String.raw`[Tt]his\s(?:e-?mail(?:\saddress)?|mailbox|address|account|inbox|person|employee|user)\s(?:is\sno\slonger\s(?:active|in\suse|valid|available|monitored|with|employed|working)|no\slonger\sworks)`,
].join('|') + ')', 'u');
/** Lo dice de alguien más, con su nombre. */
const NAME = String.raw`(\p{Lu}[\p{L}'’-]{1,20}(?:\s(?:(?:de|del|la)\s)?\p{Lu}[\p{L}'’-]{1,20}){0,3})`;
const THEY = new RegExp(START + NAME + String.raw`,?\s(?:` + [
  String.raw`ya\sno\s${BY('they')}\s(?:m[aá]s\s)?${THERE}`, String.raw`ya\sno\sest[aá]\s(?:con\snosotros|en\s${FIRM})`,
  String.raw`(?:dej[oó]|ha\sdejado)\s(?:de\s(?:laborar|trabajar)|(?:la|el)\s(?:empresa|compañ[ií]a|firma|estudio))`, String.raw`(?:se\sretir[oó]|sali[oó]|se\sdesvincul[oó])\sde\s${FIRM}`,
  String.raw`renunci[oó](?!\sa\s)`, String.raw`(?:is\sno\slonger\s(?:working\s)?${HERE_EN}|is\sno\slonger\semployed|no\slonger\sworks|has\sleft\s(?:us|${FIRM})|left\s(?:the|our)\s(?:company|firm|organi[sz]ation))`,
].join('|') + ')', 'u');

/** ¿Dice que alguien ya no trabaja ahí? `who` null: quien escribe. */
export function leftIn(text: string): { who: string | null } | null {
  const s = text.slice(0, 1500).normalize('NFC').replace(/\s+/g, ' ');
  if (ME.test(s)) return { who: null };
  const they = THEY.exec(s);
  return they ? { who: they[1]! } : BOX.test(s) ? { who: null } : null;
}

/** El aviso de que un correo no llegó. Lo manda el servidor de correo. */
export const isMailer = (email: string): boolean => /^(?:mailer-daemon|postmaster|microsoftexchange[0-9a-f]{6,64})(?:[+._-]|@|$)/i.test(email);
const NOT_FOUND = /address (?:was )?not found|(?:could ?n.?t|could not|was ?n.?t|was not) (?:be )?found|does(?: ?n.?t| not) exist|no such user|user (?:is )?unknown|unknown user|\b5\.1\.(?:1|10)\b|no se (?:ha )?encontr(?:[oó]|ado)|no se (?:ha podido|pudo|puede) encontrar|no existe/i;
/** A qué direcciones no les llegó porque ya no existen. Un buzón lleno, un bloqueo o una demora no cuentan. */
export function bouncedIn(from: string, text: string): string[] {
  const s = text.slice(0, 3000);
  if (!isMailer(from) || !NOT_FOUND.test(s)) return [];
  // Sin «lookbehind»: Safari no lo entiende hasta iOS 16.4 y la app entera quedaría en blanco (mail-domains.test.ts lo vigila).
  return [...new Set([...s.matchAll(/(?:^|[^\w.+-])([\w.+-]{1,64}@[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63}){1,4})/gi)].map((m) => m[1]!.toLowerCase()))].filter((e) => !isMailer(e));
}
