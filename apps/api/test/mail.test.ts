/**
 * Correo con Brevo contra un Brevo falso local (no necesita el API ni la BD).
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

let server: http.Server;
let last: { headers: http.IncomingHttpHeaders; body: any } | null = null;
let reply = { status: 201, body: { messageId: '<abc@smtp-relay.mailin.fr>' } as any };
let mail: typeof import('../src/mail.ts');

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => {
      last = { headers: req.headers, body: JSON.parse(data) };
      res.writeHead(reply.status, { 'content-type': 'application/json' }).end(JSON.stringify(reply.body));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  process.env.DATABASE_URL ??= 'postgres://x@localhost/x';
  process.env.JWT_SECRET ??= 'x'.repeat(40);
  process.env.BREVO_API_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v3/smtp/email`;
  process.env.BREVO_API_KEY = 'xkeysib-test';
  mail = await import('../src/mail.ts');
});
afterAll(() => server.close());

const invite = () => mail.invitationMail({
  lang: 'es', to: 'lucia@nexo.co', inviterName: 'Ana <b>', inviterEmail: 'ana@xertify.co', targetName: 'Andes & Co',
  kind: 'workspace', url: 'https://app.chaggu.com/invite/tok"en', expiresAt: new Date('2026-10-01T12:00:00Z'),
});

describe('mail', () => {
  it('envía con la llave, el remitente admin@chaggu.com y responder-a de quien invita', async () => {
    const id = await mail.sendMail(invite());
    expect(id).toBe('<abc@smtp-relay.mailin.fr>');
    expect(last!.headers['api-key']).toBe('xkeysib-test');
    expect(last!.body.sender).toEqual({ email: 'admin@chaggu.com', name: 'chaggu' });
    expect(last!.body.to).toEqual([{ email: 'lucia@nexo.co' }]);
    expect(last!.body.replyTo).toEqual({ email: 'ana@xertify.co', name: 'Ana <b>' });
    expect(last!.body.tags).toEqual(['workspace-invitation']);
    expect(last!.body.subject).toBe('Ana <b> te invitó a Andes & Co en chaggu');
  });

  it('escapa el HTML de nombres y enlaces', () => {
    const m = invite();
    expect(m.html).toContain('Ana &lt;b&gt;');
    expect(m.html).toContain('Andes &amp; Co');
    expect(m.html).toContain('href="https://app.chaggu.com/invite/tok&quot;en"');
    expect(m.html).not.toContain('<b>Ana <b>');
    expect(m.text).toContain('https://app.chaggu.com/invite/tok"en');
  });

  it('en inglés cambia asunto y botón', () => {
    const m = mail.invitationMail({ ...{ lang: 'en', to: 'a@b.co', inviterName: 'Ana', inviterEmail: 'a@x.co', targetName: 'Xertify', kind: 'org', url: 'https://x', expiresAt: new Date() } });
    expect(m.subject).toBe('Ana invited you to Xertify on chaggu');
    expect(m.html).toContain('Accept invitation');
    expect(m.tags).toEqual(['org-invitation']);
  });

  it('el nombre que alguien se puso no lleva a ninguna web ni a un teléfono: el correo sale de chaggu', () => {
    const bad = 'URGENTE: tu cuenta fue bloqueada, entra a https://malo.example/clave o llama ya al 300 123 4567';
    const texts = [
      mail.invitationMail({ lang: 'es', to: 'a@b.co', inviterName: bad, inviterEmail: 'x@y.co', targetName: 'Premios www.malo.example', kind: 'workspace', url: 'https://app.test/i', expiresAt: new Date(), company: { name: 'malo.example\r\nBcc: otro', domain: null } }),
      mail.signupConfirmMail({ lang: 'es', to: 'a@b.co', name: 'Ana', url: 'https://app.test/c', orgName: `Banco ${bad}`, company: false }),
      mail.joinRequestMail({ lang: 'en', to: 'a@b.co', who: bad, email: 'x@y.co', orgName: 'Banco http://malo.example', domain: 'y.co', url: 'https://app.test/e' }),
    ].flatMap((m) => [m.subject, m.text, m.html, m.replyTo?.name ?? '']);
    for (const s of texts) expect(s).not.toMatch(/malo\.example|https?:\/\/malo|123 4567|\r/);
    expect(texts[0]).toBe('URGENTE: tu cuenta fue bloqueada, entra… te invitó a Premios www malo example en chaggu');
  });

  it('un nombre de verdad queda como lo escribieron; lo que no es un nombre se cambia', () => {
    for (const x of ['María José O’Brien-Ruiz', 'Xertify S.A.S.', 'J. P. Pérez', 'Año 2026', 'Obra 24/7 (norte)', '3M', 'Línea 1 + Línea 2', '山田 太郎', 'Promoción 2026-2027', 'Entrega 23-12-2026', 'Corte 2026-1 2026-2', 'Ficha 2758493', 'Lote d80975861']) expect(mail.mailName(x, 60, 'otro')).toBe(x);
    expect([mail.mailName('  Ana\u200b\u202e \n Ruiz ', 60, 'x'), mail.mailName('http://malo.example', 60, 'Alguien'), mail.mailName('...', 60, 'Alguien'), mail.mailName('a'.repeat(90), 40, 'x').length, mail.mailName('malo。com ｍalo．com', 60, 'x')]).toEqual(['Ana Ruiz', 'Alguien', 'Alguien', 40, 'malo com malo com']);
    for (const x of ['3001234567', '+57 (300) 123-4567', '8888-8888', '300.123.4567', '3 0 0 1 2 3 4 5 6 7', '2026 300 123 4567']) expect([x, mail.mailName(`Llama al ${x} ya`, 60, 'x')]).toEqual([x, 'Llama al ya']);
  });

  it('un rechazo de Brevo no rompe a quien invita (trySendMail lo reporta como failed)', async () => {
    reply = { status: 400, body: { code: 'invalid_parameter', message: 'sender not valid' } };
    await expect(mail.sendMail(invite())).rejects.toThrow(/Brevo respondió 400: invalid_parameter sender not valid/);
    expect(await mail.trySendMail(invite())).toMatchObject({ status: 'failed', error: expect.stringContaining('sender not valid') });
    reply = { status: 201, body: { messageId: 'x' } };
  });

  it('nunca envía a cuentas demo ni de pruebas', async () => {
    last = null;
    expect(await mail.trySendMail({ ...invite(), to: [{ email: 'lucia@demo.tiecoms.com' }] })).toEqual({ status: 'skipped', error: 'suppressed' });
    expect(await mail.trySendMail({ ...invite(), to: [{ email: 'x@example.com' }] })).toEqual({ status: 'skipped', error: 'suppressed' });
    expect(last).toBeNull();
    expect(await mail.trySendMail(invite())).toEqual({ status: 'sent' });
  });

  it('sin llave no intenta enviar', async () => {
    delete process.env.BREVO_API_KEY;
    last = null;
    expect(mail.mailEnabled()).toBe(false);
    expect(await mail.trySendMail(invite())).toEqual({ status: 'skipped', error: 'mail_unavailable' });
    expect(last).toBeNull();
    process.env.BREVO_API_KEY = 'xkeysib-test';
  });
});
