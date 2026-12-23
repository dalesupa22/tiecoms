import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { OrganizationDTO, SignupOptionsDTO } from '@tiecoms/contracts';
import { emailHint, emailNote, invitedBy, inviteIn, signupView } from '../src/signup.ts';
import { kindForEmail, type InviteKind } from '../src/add-invite.ts';

vi.hoisted(() => { vi.stubGlobal('location', { pathname: '/', search: '', href: 'http://x/', origin: 'http://x' }); vi.stubGlobal('window', { addEventListener() {} }); });
const { parse } = await import('../src/router.ts');

const all: SignupOptionsDTO = { mode: 'corporate', mail: true, google: true, microsoft: true };
const noMail = { ...all, mail: false }, paused = { ...all, mode: 'invite' as const };

describe('crear cuenta: qué se muestra', () => {
  it('por su lado, con correo de empresa: formulario y Google/Microsoft; sin correo que salga, solo Google/Microsoft', () => {
    expect(signupView(all, null)).toEqual({ closed: false, form: true, google: true, microsoft: true });
    expect(signupView(noMail, null)).toEqual({ closed: false, form: false, google: true, microsoft: true });
    expect(signupView({ ...noMail, google: false, microsoft: false }, null).closed).toBe(true);
  });
  it('a quien invitaron nunca se le quita el formulario, ni en pausa ni sin correo', () => {
    for (const o of [all, noMail, paused, { ...paused, mail: false }]) for (const by of ['me', 'many'] as const) expect(signupView(o, by)).toMatchObject({ closed: false, form: true });
    expect(signupView(paused, null)).toMatchObject({ closed: true, form: false });
  });
  it('la de alguien a su nombre: a un correo personal solo le sirve a quien ya tiene cuenta; con el enlace hay que probar el de la empresa', () => {
    const shut = { closed: true, form: false, google: false, microsoft: false };
    for (const o of [all, noMail, paused, null]) expect(signupView(o, 'account')).toEqual(shut);
    expect(signupView(all, 'work')).toMatchObject({ closed: false, form: true });
    expect(signupView(noMail, 'work')).toEqual({ closed: false, form: false, google: true, microsoft: true });
    expect(signupView({ ...noMail, google: false, microsoft: false }, 'work')).toEqual(shut);
  });
  it('al equipo se entra siempre, menos con una invitación que ya no sirve', () => {
    for (const o of [all, noMail, paused, null]) { expect(signupView(o, 'team')).toMatchObject({ closed: false, form: true }); expect(signupView(o, 'team', true)).toMatchObject({ closed: true, form: false, google: false, microsoft: false }); }
  });
  it('con un servidor que no lo dice, todo como antes', () => {
    expect(signupView(null, null)).toEqual({ closed: false, form: true, google: true, microsoft: true });
    expect(emailNote(null, null, null, 'ana@gmail.com')).toBeNull();
  });
});

describe('crear cuenta: lo que se dice del correo', () => {
  const key = (...a: Parameters<typeof emailNote>) => emailNote(...a)?.key ?? null;
  it('por su lado: el personal avisa y el de empresa dice que se confirma', () => {
    expect(emailNote(all, null, null, 'ana@Gmail.com ')).toEqual({ key: 'signup.personalMaybe', warn: true });
    expect(key(noMail, null, null, 'ana@hotmail.com')).toBe('signup.personal');
    expect(key(all, null, null, 'ana@uniandes.edu.co')).toBe('signup.willConfirm');
  });
  it('mientras escribe no dice nada', () => { for (const x of ['', 'ana', 'ana@', 'ana@gmail', 'ana@gmail.c']) expect(key(all, null, null, x)).toBeNull(); });
  it('con el enlace de un grupo sirve cualquiera; el de empresa se confirma, o entra con Google o Microsoft', () => {
    expect(emailNote(all, 'many', null, 'ana@gmail.com')).toEqual({ key: 'signup.ownName', warn: false });
    expect(key(all, 'many', null, 'ana@empresa.com')).toBe('signup.willConfirm');
    expect(emailNote(noMail, 'many', null, 'ana@empresa.com')).toEqual({ key: 'signup.useSso', warn: true });
    // Tampoco se le manda a un botón que no está.
    expect(emailNote({ ...noMail, google: false, microsoft: false }, 'many', null, 'ana@empresa.com')).toEqual({ key: 'signup.usePersonal', warn: true });
  });
  it('con el enlace de alguien a su nombre el personal no sirve, aunque el servidor todavía no diga nada', () => {
    for (const o of [all, noMail, null]) expect(emailNote(o, 'work', null, 'ana@gmail.com')).toEqual({ key: 'signup.workOnly', warn: true });
    expect(key(all, 'work', null, 'ana@empresa.com')).toBe('signup.willConfirm');
  });
  it('al equipo no se confirma nada', () => { for (const x of ['ana@empresa.com', 'ana@gmail.com']) expect(key(all, 'team', null, x)).toBeNull(); });
  it('la invitación con nombre propio es para ese correo', () => {
    expect(key(all, 'me', 'ana@gmail.com', 'ANA@gmail.com')).toBeNull();
    expect(key(all, 'me', 'ana@gmail.com', 'otra@gmail.com')).toBe('signup.otherEmail');
    expect(key(all, 'me', null, 'ana@gmail.com')).toBeNull();
    // Uno de empresa se confirma igual: la invitación la pudo mandar cualquiera.
    expect(emailNote(all, 'me', 'ana@empresa.com', 'ana@empresa.com')).toEqual({ key: 'signup.forEmailConfirm', warn: false });
    expect(key(noMail, 'me', 'ana@empresa.com', 'ana@empresa.com')).toBeNull();
  });
  it('antes de que escriba dice cuál sirve', () => {
    expect([emailHint('me', 'ana@x.co'), emailHint('many', null), emailHint('work', null), emailHint('team', null), emailHint(null, null)]).toEqual(['signup.forEmail', 'signup.anyMail', 'signup.workLink', null, null]);
  });
});

describe('la invitación que trae el enlace', () => {
  it('de quién es y para quién decide qué puede hacer', () => {
    const by = (email: string | null, workEmailOnly?: true) => invitedBy({ email, workEmailOnly });
    expect([by(null), by('ana@gmail.com'), by(null, true), by('ana@gmail.com', true)]).toEqual(['many', 'me', 'work', 'account']);
  });
  it('token o código; un enlace roto no es una invitación', () => {
    expect(inviteIn('/invite/abc%2Fd?x=1')).toBe('abc/d');
    expect(inviteIn('/invite/K7QM-4XPA')).toBe('K7QM-4XPA');
    for (const x of [undefined, null, '/', '/c/1', '/invite/', '/invite/%E0%A4%A', 'https://x/invite/a']) expect(inviteIn(x)).toBeNull();
  });
});

it('la contraseña olvidada tiene su dirección; una llave mal copiada no tumba la app', () => {
  expect([parse('/clave'), parse('/clave/'), parse('/clave/abc-_1')]).toEqual([{ name: 'password', token: null }, { name: 'password', token: null }, { name: 'password', token: 'abc-_1' }]);
  expect(parse('/clave/abc%')).toEqual({ name: 'password', token: 'abc%' });
});

it('los dos idiomas piden los mismos datos en cada texto del registro', () => {
  const read = (f: string) => new Map([...readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8').matchAll(/'((?:signup|confirm|pw|sso|match|org|share|invite|auth|err)\.[a-zA-Z0-9._]+)':\s*(['"])((?:\\.|(?!\2).)*)\2/g)].map((m) => [m[1]!, [...new Set(m[3]!.match(/\{\w+\}/g))].sort()] as const));
  const es = read('i18n.ts'), en = read('i18n-en.ts');
  expect(es.size).toBeGreaterThan(150);
  expect(en).toEqual(es);
});

describe('invitar por correo: de dónde es', () => {
  const org = (id: string, mailDomain: string | null) => ({ id, name: id, mailDomain }) as OrganizationDTO;
  const d = { organizations: [org('x', 'xertify.co'), org('a', 'uniandes.edu.co'), org('otra', 'ajena.com')] };
  const kinds: InviteKind[] = [{ key: 'mine', orgId: 'x', name: 'Xertify' }, { key: 'org:a', kind: 'other', orgId: 'a', name: 'Los Andes' }, { key: 'guest' }];
  it('por el dominio probado de cada empresa del grupo; uno personal entra a su nombre', () => {
    expect(kindForEmail(d, kinds, 'Ana@Xertify.co')).toBe('mine');
    expect(kindForEmail(d, kinds, 'prof@uniandes.edu.co')).toBe('org:a');
    expect(kindForEmail(d, kinds, 'ana@gmail.com')).toBe('guest');
    expect(kindForEmail(d, kinds, 'ana@ajena.com')).toBeNull();
    expect(kindForEmail(d, kinds, 'ana@desconocida.com')).toBeNull();
    expect(kindForEmail(d, kinds.slice(0, 2), 'ana@gmail.com')).toBeNull();
  });
});
