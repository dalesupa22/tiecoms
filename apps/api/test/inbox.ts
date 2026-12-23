/**
 * Un Brevo falso dentro de la misma prueba: `inbox` junta lo que manda este proceso (lo que mande el API va al suyo). Hay que importarlo antes de
 * cargar los módulos del API, que leen la dirección al arrancar. Con `mailOn()` salen correos; sin eso, chaggu no tiene con qué mandarlos.
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

/** `token`: el del enlace que trae (/confirmar, /clave, /invite). `raw`: lo que recibió Brevo, tal cual. */
export interface Sent { to: string; tag: string; subject: string; text: string; html: string; token: string; raw: string }
export const inbox: Sent[] = [];
/** Con `hold` puesto, Brevo no contesta hasta que se cumpla. */
export const brevo = { hold: null as Promise<void> | null, close: () => { server.close(); } };
const server = createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c)).on('end', async () => {
    await brevo.hold;
    const m = JSON.parse(raw);
    for (const to of m.to) inbox.push({ to: to.email, tag: m.tags?.[0] ?? '', subject: m.subject, text: m.textContent, html: m.htmlContent, token: /\/(?:confirmar|clave|invite)\/([\w-]+)/.exec(m.textContent)?.[1] ?? '', raw });
    res.writeHead(201, { 'content-type': 'application/json' }).end('{"messageId":"<1@falso>"}');
  });
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
process.env.BREVO_API_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
process.env.DATABASE_URL ??= 'postgres://nadie:nada@127.0.0.1:1/ninguna';
process.env.JWT_SECRET ??= 'x'.repeat(40);
// Los mensajes nombran solo los botones que ese servidor tiene: aquí, los dos.
process.env.GOOGLE_CLIENT_ID ??= 'google-test-client'; process.env.MICROSOFT_CLIENT_ID ??= 'ms-test-client';

export const mailOn = () => { process.env.BREVO_API_KEY = 'xkeysib-falsa'; };
export const mailOff = () => { delete process.env.BREVO_API_KEY; };
export const mailsTo = (email: string) => inbox.filter((m) => m.to === email);
/** Espera a que le hayan llegado `n` en total y devuelve el último. */
export async function mailTo(email: string, n = 1): Promise<Sent> {
  for (let i = 0; i < 100 && mailsTo(email).length < n; i++) await new Promise((r) => setTimeout(r, 20));
  if (mailsTo(email).length !== n) throw new Error(`a ${email} le llegaron ${mailsTo(email).length} correos, no ${n}`);
  return mailsTo(email).at(-1)!;
}
