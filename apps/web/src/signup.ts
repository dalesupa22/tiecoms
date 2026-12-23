/**
 * Qué necesita quien crea su cuenta (docs/REGISTRO.md). Reglas puras, sin React ni cliente: el que decide es el API; esto
 * solo lo dice antes de tocar «Crear cuenta», para que nadie llene un formulario que no lo va a dejar entrar.
 */
import { emailDomain, isPersonalDomain, type InvitationPreviewDTO, type SignupOptionsDTO } from '@tiecoms/contracts';
import { isEmail } from './add-invite.ts';
import type { Key } from './i18n.ts';

/**
 * Con qué llega. 'team' = la invitación al equipo de una empresa; 'me' = una a su correo; 'many' = el enlace de una empresa, que sirve para
 * varias personas; 'work' = uno así, pero de alguien a su nombre: solo abre cuenta con correo de empresa; 'account' = la de alguien a su
 * nombre a un correo personal: solo le sirve a quien ya tiene cuenta. null = por su lado.
 */
export type Invited = 'team' | 'me' | 'many' | 'work' | 'account' | null;

/** El token o el código de `/invite/…`, si a eso va después de entrar. */
export function inviteIn(path: string | null | undefined): string | null {
  const m = /^\/invite\/([^/?#]+)/.exec(path ?? '');
  try { return m ? decodeURIComponent(m[1]!) : null; } catch { return null; }
}
/** Con qué llega quien trae esa invitación. */
export const invitedBy = (inv: Pick<InvitationPreviewDTO, 'email' | 'workEmailOnly'>): Exclude<Invited, null> =>
  inv.workEmailOnly ? (inv.email ? 'account' : 'work') : inv.email ? 'me' : 'many';

export interface SignupView {
  /** Por su lado no puede: se entra con invitación. */
  closed: boolean;
  /** Con nombre, correo y contraseña. Sin eso, solo con Google o Microsoft: no hay cómo mandar el enlace que confirma el correo. */
  form: boolean;
  google: boolean; microsoft: boolean;
}
/** `o` null: un servidor que aún no lo dice. Todo como antes, y él responde. `dead`: la invitación al equipo ya no sirve, y con ella no se crea nada. */
export function signupView(o: SignupOptionsDTO | null, invited: Invited, dead = false): SignupView {
  if (dead || invited === 'account' || (o?.mode === 'invite' && !invited)) return { closed: true, form: false, google: false, microsoft: false };
  if (!o) return { closed: false, form: true, google: true, microsoft: true };
  const form = o.mode === 'open' || o.mail || (!!invited && invited !== 'work');
  return { closed: !form && !o.google && !o.microsoft, form, google: o.google, microsoft: o.microsoft };
}

/** Lo que conviene saber del correo que va escribiendo. `warn`: con ese, así, no va a entrar. */
export function emailNote(o: SignupOptionsDTO | null, invited: Invited, forEmail: string | null, email: string): { key: Key; warn: boolean } | null {
  const mail = email.trim().toLowerCase();
  if (!isEmail(mail)) return null;
  if (forEmail && mail !== forEmail.toLowerCase()) return { key: 'signup.otherEmail', warn: true };
  const personal = isPersonalDomain(emailDomain(mail));
  if (invited === 'work' && personal) return { key: 'signup.workOnly', warn: true };
  // Al equipo se entra sin confirmar nada.
  if (!o || o.mode === 'open' || invited === 'team') return null;
  // La invitación a un correo de empresa no lo prueba: pudo mandarla cualquiera. Uno personal entra a su nombre, y ahí no hace falta.
  if (invited === 'me') return !personal && o.mail ? { key: 'signup.forEmailConfirm', warn: false } : null;
  if (invited === 'many') return personal ? { key: 'signup.ownName', warn: false } : o.mail ? { key: 'signup.willConfirm', warn: false } : { key: o.google || o.microsoft ? 'signup.useSso' : 'signup.usePersonal', warn: true };
  if (!personal) return { key: 'signup.willConfirm', warn: false };
  // Con correo que sale, quien fue invitado por correo entra aunque llegue sin el enlace: se le confirma esa dirección.
  return { key: o.mail ? 'signup.personalMaybe' : 'signup.personal', warn: true };
}
/** Qué correo sirve, antes de que escriba uno. */
export const emailHint = (invited: Invited, forEmail: string | null): Key | null =>
  forEmail ? 'signup.forEmail' : invited === 'many' ? 'signup.anyMail' : invited === 'work' ? 'signup.workLink' : null;
