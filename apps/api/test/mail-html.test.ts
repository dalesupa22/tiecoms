import { describe, expect, it } from 'vitest';
import { decodeWords, htmlToText, parseAddress, safeHtml } from '../src/modules/mail-html.ts';

// Correo con su diseño en la tarjeta (30-sep-2026): el HTML llega limpio y además la web lo pinta con sandbox.
describe('safeHtml', () => {
  it('quita scripts, marcos, formularios y atributos on*', () => {
    const out = safeHtml('<div onclick="x()" style="color:red"><script>alert(1)</script><iframe src="https://e.x"></iframe><form action="https://e.x"><input name="p"></form><b onmouseover=\'y()\'>Hola</b></div>');
    expect(out).toBe('<div style="color:red"><b>Hola</b></div>');
  });
  it('quita enlaces javascript: y las imágenes cid:, deja las normales', () => {
    const out = safeHtml('<a href="javascript:alert(1)">a</a><a href="https://banco.co/x">b</a><img src="cid:logo@x"><img src="https://banco.co/l.png">');
    expect(out).toBe('<a>a</a><a href="https://banco.co/x">b</a><img><img src="https://banco.co/l.png">');
  });
  it('quita meta, base y link', () => {
    expect(safeHtml('<meta http-equiv="refresh" content="0;url=https://e.x"><base href="https://e.x/"><link rel="stylesheet" href="https://e.x/a.css"><p>x</p>')).toBe('<p>x</p>');
  });
  it('un enlace con javascript: se quita entero, lleve lo que lleve entre comillas', () => {
    expect(safeHtml(`<a href="javascript:alert('x')" title="t">a</a><a href=' javascript:"x"'>b</a><td style="background:url( 'javascript:x')">`)).toBe('<a title="t">a</a><a>b</a><td style="background:none">');
  });
  it('un bloque escondido con un comentario en la mitad también se quita', () => {
    expect(safeHtml('<scr<!-- x -->ipt>alert(1)</script><sv<!---->g onload=x()><b>Hola</b></svg>')).toBe('');
    expect(safeHtml('antes<scr<!-- x -->ipt>alert(1)</script>después')).toBe('antesdespués');
  });
  it('lleva las imágenes al proxy', () => {
    const out = safeHtml('<img src="https://b.co/a.png?x=1&amp;y=2"><td background=\'http://b.co/bg.jpg\' style="background:url(https://b.co/c.gif)">', (u) => `/p/${encodeURIComponent(u)}`);
    expect(out).toBe(`<img src="/p/${encodeURIComponent('https://b.co/a.png?x=1&y=2')}"><td background='/p/${encodeURIComponent('http://b.co/bg.jpg')}' style="background:url(/p/${encodeURIComponent('https://b.co/c.gif')})">`);
  });
});

// Lo escribe cualquiera de afuera: abrir un correo así dejaba el servidor varios segundos sin contestarle a nadie.
describe('un correo hecho para trabar el servidor', () => {
  const N = 600_000, times = (x: string) => x.repeat(Math.ceil(N / x.length)).slice(0, N), pad = ' '.repeat(N / 2);
  const bad: [string, string][] = [
    ['menor que', times('<')], ['etiquetas sin cerrar', times('<a ')], ['script sin cerrar', times('<script ')], ['script abiertos', times('<script>')], ['comentarios sin cerrar', times('<!--')],
    ['li sin cerrar', times('<li ')], ['estilo sin cerrar', times('<style>')], ['url sin cerrar', `<p style="${times('url(http://a ')}`], ['url con comilla al final', `${times('url(http://a ')}")`], ['url con javascript', times('url(javascript:')],
    ['href y espacios', `<a href=${pad}x>`], ['url y espacios', `<p style="background:url(${pad}x)">`], ['atributos on', times(' onx="a ')], ['on con comillas cruzadas', times(` onx="a' ony='b" `)],
    ['imágenes sin cerrar', times(' src="http://a ')], ['espacios', pad + 'x'], ['renglones con espacios', times(`${' '.repeat(5000)}x\n`)], ['br y espacios', `<br${pad}x`], ['códigos', times('&#9999999999;')], ['cierres', times('</script ')],
  ];
  it.each(bad)('%s', (_, html) => {
    const t = performance.now();
    safeHtml(html, (u) => `/p/${u.length}`); htmlToText(html);
    expect(performance.now() - t).toBeLessThan(1500);
  });
  it('un código imposible no impide leer el correo', () => { expect(htmlToText('Hola &#9999999999;&#x110000;&#0;&#128075;')).toBe('Hola 👋'); });
  it('un remitente de puros espacios', () => {
    const t = performance.now();
    expect(parseAddress(`a${' '.repeat(20_000)}b`)).toBeNull();
    expect(performance.now() - t).toBeLessThan(500);
    expect(parseAddress(' "Jorge Ramírez"  <Jorge@X.co> ')).toEqual({ name: 'Jorge Ramírez', email: 'jorge@x.co' });
    expect(parseAddress('<jorge@x.co>')).toEqual({ name: null, email: 'jorge@x.co' });
  });
  it('un nombre con tildes que viene codificado se lee, aunque una letra venga partida', () => {
    const b = (x: Buffer) => `=?UTF-8?B?${x.toString('base64')}?=`, nora = Buffer.from('Nora Díaz');
    expect(parseAddress(`${b(nora)} <nora@x.co>`)).toEqual({ name: 'Nora Díaz', email: 'nora@x.co' });
    expect(decodeWords(`Re: ${b(nora.subarray(0, 7))}\r\n ${b(nora.subarray(7))} y más`)).toBe('Re: Nora Díaz y más');
    expect(decodeWords('=?iso-8859-1?Q?Jos=E9_N=FA=F1ez?=')).toBe('José Núñez'); expect(decodeWords('=?UTF-8*es?q?A=C3=B1o?=')).toBe('Año');
    // Lo que no es, o no se conoce, queda como vino.
    expect(['¿=? 100%', '=?x-nada?B?YQ==?=', 'a =?UTF-8?B?'].map(decodeWords)).toEqual(['¿=? 100%', '=?x-nada?B?YQ==?=', 'a =?UTF-8?B?']);
    const t = performance.now(); decodeWords(`=?UTF-8?B?${'YQ'.repeat(50_000)} `.repeat(3)); decodeWords('=?a'.repeat(50_000)); expect(performance.now() - t).toBeLessThan(500);
  });
});
