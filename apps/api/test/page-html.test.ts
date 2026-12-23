/** Leer páginas ajenas: lo que dicen, y que ninguna, por mal hecha que esté, deje el proceso sin responder (page-html.ts, link-preview.ts). */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { attrOf, blocksOf, cut, decodeHtml, insideOf, tagsOf, textOf, upTo, without, withoutComments } from '../src/page-html.ts';

process.env.INTEGRATIONS_ALLOW_LOCAL = 'true';
describe('una página normal', () => {
  it('quitar bloques y comentarios: lo que no cierra se deja como está', () => {
    expect(without('a<SCRIPT x>1<b></script >b<style>2</style>c<script>3', ['script', 'style'])).toBe('abc<script>3');
    expect(without('<format>1</format><form>2</form>', ['form'])).toBe('<format>1</format>');
    expect(withoutComments('a<!-- 1 --><p>b</p><!-- 2')).toBe('a<p>b</p><!-- 2');
    expect(upTo('<a><b><c', '>', (s) => s.replace(/<[^>]+>/g, '-'))).toBe('--<c');
  });
  it('etiquetas, atributos y bloques', () => {
    const html = `<head><META name="a" content='uno "dos"'><meta name=b content=tres><title class="x">Hola &amp; chao</title></head><script type="application/json">{"a":"<b>"}</script><script>2</script>`;
    expect(tagsOf(html, 'meta').map((x) => [attrOf(x, 'name'), attrOf(x, 'content'), attrOf(x, 'href')])).toEqual([['a', 'uno "dos"', null], ['b', 'tres', null]]);
    expect(insideOf(html, 'title')).toBe('Hola &amp; chao');
    expect([...blocksOf(html, 'script')].map((x) => x.body)).toEqual(['{"a":"<b>"}', '2']);
    expect(insideOf('<title>sin cerrar', 'title')).toBeNull();
  });
  it('el texto sin menús, códigos ni comentarios; los párrafos, en su renglón', () => {
    const html = '<!doctype html><nav>Inicio</nav><!-- nota > interna --><p>Uno<br>dos</p><style>a{}</style><p>3 < 4 y 5</p><svg><title>x</title></svg><footer>pie';
    expect(textOf(html, ['nav', 'style', 'svg', 'footer']).replace(/\s+/g, ' ').trim()).toBe('Uno dos 3 < 4 y 5 pie');
    expect(textOf('<p>Uno</p><p>Dos<br/>tres</p>', [], true).split('\n').map((x) => x.trim())).toEqual(['Uno', 'Dos', 'tres', '']);
  });
  it('un código imposible se omite, y no queda medio emoji ni un carácter que la base rechace', () => {
    expect(decodeHtml('Caf&eacute; &#233; &#xE9; Caf&#9999999999; Andina&#0;&#xD800;\u0000')).toBe('Caf&eacute; é é Caf Andina');
    expect(cut('hola 🎓', 6)).toBe('hola ');
    expect(cut('hola 🎓', 7)).toBe('hola 🎓');
  });
});

describe('una página hecha para trabar', () => {
  const big = (piece: string) => piece.repeat(Math.floor(1_000_000 / piece.length));
  const quick = async (what: () => unknown) => { const t = performance.now(); what(); expect(performance.now() - t).toBeLessThan(1500); };
  it.each(['<meta ', '<meta name=a content="', '<title>', '<title ', '<a href=x ', '<link rel=icon ', '<script application/ld+json ', '<script type="application/ld+json">', '<nav ', '<nav>', '<!--', '<', '</', '<article ', '<article>', '<p', '&#', '&a', '\n \n'])('un megabyte de «%s»', async (piece) => {
    process.env.PREVIEW_ALLOW_LOCAL = 'true';
    const { parseMeta } = await import('../src/modules/link-preview.ts'), { readableText } = await import('../src/modules/links.ts'), { pageText, readSite } = await import('../src/modules/site-reader.ts'), html = big(piece);
    await quick(() => parseMeta(html)); await quick(() => readSite(html, 'https://a.co/')); await quick(() => pageText(html)); await quick(() => readableText(html));
  });
});

describe('un sitio que no se porta bien', () => {
  let site: Server, base = '', sent = 0, open = 0;
  beforeAll(async () => {
    site = createServer((req, res) => {
      open++; res.on('close', () => { open--; });
      if (req.url === '/gotas') { res.setHeader('content-type', 'text/html'); const t = setInterval(() => res.write('a'), 50); res.on('close', () => clearInterval(t)); return; }
      if (req.url === '/vieja') {
        res.writeHead(302, { location: '/buena' });
        const pour = () => { while (!res.destroyed && sent < 400_000_000) { sent += 65536; if (!res.write(Buffer.alloc(65536))) { res.once('drain', pour); return; } } };
        pour(); return;
      }
      res.setHeader('content-type', 'text/html'); res.end('<title>Buena</title>');
    });
    await new Promise<void>((r) => site.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
    process.env.PREVIEW_ALLOW_LOCAL = 'true';
  });
  afterAll(() => { site.closeAllConnections(); site.close(); });

  it('contesta a gotas: se corta al llegar al plazo, aunque nunca se calle', async () => {
    const { getOnce } = await import('../src/modules/link-preview.ts'), t = performance.now();
    await expect(getOnce(new URL(`${base}/gotas`), '*/*', 1e6, undefined, 600)).rejects.toThrow();
    expect(performance.now() - t).toBeLessThan(2000);
  });
  it('un webhook que contesta a gotas también se corta', async () => {
    const { post } = await import('../src/modules/integration-events.ts'), t = performance.now();
    await expect(post(new URL(`${base}/gotas`), '{}', {}, 600)).rejects.toThrow();
    expect(performance.now() - t).toBeLessThan(2000);
    expect((await post(new URL(`${base}/buena`), '{}', {}, 600)).status).toBe(200);
  });
  it('una redirección con contenido sin fin no se sigue descargando', async () => {
    const { openPage } = await import('../src/modules/link-preview.ts');
    expect(await openPage(`${base}/vieja`)).toEqual({ html: '<title>Buena</title>', url: `${base}/buena` });
    await new Promise((r) => setTimeout(r, 300));
    expect(sent).toBeLessThan(20_000_000);
    expect(open).toBe(0);
  });
});
