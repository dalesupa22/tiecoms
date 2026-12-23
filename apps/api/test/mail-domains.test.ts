/** Qué correo es de una empresa y cuál es personal, del proveedor de internet o desechable (packages/contracts/src/mail-domains.ts). Sin base ni API. */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isPersonalDomain, isSchoolDomain, mailbox, mailTarget, mainDomain, sameMailbox } from '@tiecoms/contracts';

/** Con uno de estos cualquiera abriría «la empresa» de todos los que usan el mismo servicio. */
const PERSONAL: Record<string, string> = {
  'los de siempre': 'gmail.com googlemail.com hotmail.com hotmail.com.co hotmail.es outlook.com outlook.es outlook.com.br live.com msn.com yahoo.com yahoo.com.co yahoo.es ymail.com icloud.com me.com aol.com proton.me protonmail.com gmx.net zoho.com zoho.eu yandex.ru mail.ru qq.com 163.com',
  'América Latina': 'une.net.co etb.net.co epm.net.co emcali.net.co cable.net.co telmex.net.co colombia.com movistar.com.co correo.com cantv.net movistar.net.ve vera.com.uy ecutel.net prodigy.net.mx infinitum.com.mx axtel.net fibertel.com.ar speedy.com.ar arnet.com.ar ciudad.com.ar vtr.net entelchile.net 123mail.cl globo.com oi.com.br uol.com.br bol.com.br terra.com.br r7.com',
  'España y Portugal': 'telefonica.net ono.com terra.es movistar.es wanadoo.es ya.com sapo.pt iol.pt netcabo.pt',
  'EE. UU., Canadá, Reino Unido y Australia': 'comcast.net verizon.net att.net rr.com tampabay.rr.com frontier.com netzero.net rogers.com shaw.ca sympatico.ca telus.net sky.com blueyonder.co.uk o2.co.uk bigpond.com optusnet.com.au iinet.net.au',
  'Europa y Asia': 'vivaldi.net tutamail.com mail.ee centrum.cz post.cz azet.sk bluewin.ch chello.at telenet.be skynet.be ziggo.nl kpnmail.nl online.no telia.com mailo.com rediff.com naver.com eclipso.eu infinitummail.com',
  desechables: 'mailinator.com algo.mailinator.com yopmail.com yopmail.fr mail.tm dropmail.me minuteinbox.com cock.li tempmail.email armyspy.com guerrillamail.com temp-mail.org emltmp.com 10mail.org spymail.one wegwerfmail.de byom.de tmails.net cuoly.com',
  'desechables que aún no existen': 'tempmail-xy.com mitemporaryemail.org contemporary-tempmail.com 10minutemail.info 20minutemail.it trash-mail.top correotemporal.org emailtemporal.org throwawaymail.com burnermail.io disposable-inbox.com fakemail.net',
};
/** Empresas con nombres parecidos: a estas no se les puede cerrar la puerta. */
const COMPANY = 'bancolombia.com.co ecopetrol.com.co xertify.co temporal.io mailchimp.com mailtemplates.io mailtemple.com contempo.com contemporaryemail.org arte-contemporal-email.com.mx minutemaid.com tempur.com tempo.com.co telefonica.com movistar.com etb.com.co tigo.com.co globalmail-logistics.com disposablegloves.com spamhaus.org burnermarketing.com dropbox.com yandex-team.ru yahooinc.com zohocorp.com gmailmarketing.com temporalidad.co cincominutos.com 60minutes.com email-marketing.co emailtemplates.com mail.bancolombia.com.co correos.gob.es atemporal.com.co uniandes.edu.co';

describe('de quién es un correo', () => {
  it.each(Object.entries(PERSONAL))('personales: %s', (_, list) => { expect(list.split(' ').filter((d) => !isPersonalDomain(d))).toEqual([]); });
  it('de empresa', () => { expect(COMPANY.split(' ').filter(isPersonalDomain)).toEqual([]); });
  it('en una universidad o un colegio, estudiantes y empleados tienen el mismo dominio', () => {
    expect(['uniandes.edu.co', 'mit.edu', 'ox.ac.uk', 'colegio.edu.mx', 'x.unal.edu.co'].filter((d) => !isSchoolDomain(d))).toEqual([]);
    expect(['educar.com', 'edu.co', 'acme.com.co', 'edu-tech.co'].filter(isSchoolDomain)).toEqual([]);
  });
  it('también las que no usan .edu ni .ac, con sus subdominios', () => {
    expect(('unam.mx comunidad.unam.mx itesm.mx tec.mx usp.br unicamp.br ufrj.br uba.ar uc.cl alumnos.uc.cl uchile.cl alumno.buap.mx ucm.es upm.es uab.cat uni-heidelberg.de sorbonne-universite.fr '
      + 'univ-lyon1.fr etu.univ-lyon1.fr mcgill.ca mail.mcgill.ca studio.unibo.it universidadviu.com alumnos.otra-de-mexico.mx').split(' ').filter((d) => !isSchoolDomain(d))).toEqual([]);
    expect('uni-elektro.de univision.com universia.net universitybooks.com students.com alumni.com tecmar.mx unamed.com.mx usp.com.br uc-ingenieria.cl globaluniversal.com bancolombia.com.co estudiante.co'.split(' ').filter(isSchoolDomain)).toEqual([]);
  });
  it('el dominio principal: los subdominios no cuestan nada', () => {
    expect(['acme.co', 'ventas.acme.co', 'a.b.acme.com', 'acme.com.co', 'x.y.acme.com.co', 'foo.co.uk', 'a.foo.co.uk', 'info.co', 'a.info.co', 'com.co'].map(mainDomain))
      .toEqual(['acme.co', 'acme.co', 'acme.com', 'acme.com.co', 'acme.com.co', 'foo.co.uk', 'foo.co.uk', 'info.co', 'a.info.co', 'com.co']);
  });
  it('para contar correos, lo que va después de «+» cae en el mismo buzón', () => {
    expect(['ana+1@acme.co', 'ANA+2+x@acme.co', 'ana@acme.co', 'a.n.a+9@gmail.com'].map(mailTarget)).toEqual(['ana@acme.co', 'ana@acme.co', 'ana@acme.co', 'ana@gmail.com']);
  });
  it('en Gmail los puntos y lo que va después de «+» no cambian de buzón; en los demás, sí', () => {
    expect(mailbox(' Ana.Maria+chaggu@GoogleMail.com ')).toBe('anamaria@gmail.com');
    expect([sameMailbox('a.n.a@gmail.com', 'ana+1@googlemail.com'), sameMailbox('ANA@acme.co', 'ana@acme.co')]).toEqual([true, true]);
    expect([sameMailbox('a.na@hotmail.com', 'ana@hotmail.com'), sameMailbox('ana+1@acme.co', 'ana@acme.co'), sameMailbox('ana@gmail.com', 'ana@gmail.co')]).toEqual([false, false, false]);
  });
});

/**
 * La web también corre en el Safari de un macOS 12 (el escritorio usa el motor del sistema). Uno anterior a 16.4 no entiende un «lookbehind»: no falla
 * esa expresión, rechaza el archivo entero, y mail-domains.ts va en el que carga cada página.
 */
it('ninguna expresión de lo que carga la web usa «lookbehind»', () => {
  const root = new URL('../../..', import.meta.url).pathname;
  const files = ['apps/web/src', 'packages/contracts/src', 'packages/client-core/src'].flatMap((dir) =>
    readdirSync(`${root}/${dir}`, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f) && !/-ejemplo\.ts$|^harness/.test(f)).map((f) => `${dir}/${f}`));
  expect(files.length).toBeGreaterThan(100);
  // Solo en el código: un comentario puede nombrarla. Lo del arnés (harness.tsx y sus ejemplos) no llega a producción.
  const code = (f: string) => readFileSync(`${root}/${f}`, 'utf8').replace(/\/\*[^]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  expect(files.filter((f) => /\(\?<[!=]/.test(code(f)))).toEqual([]);
});
