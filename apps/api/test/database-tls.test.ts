/** TLS con la base: los certificados se cargan una sola vez (CH125: cada conexión dejaba 0,85 MB y el worker se reiniciaba). */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import tls from 'node:tls';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const dir = mkdtempSync(join(tmpdir(), 'chaggu-tls-'));
const servers: Server[] = [];
let pgSsl: typeof import('../src/config.ts').pgSsl;

/** Certificado autofirmado para `host`: sirve también como su propia autoridad. */
function certificate(name: string, host: string) {
  const file = (ext: string) => join(dir, `${name}.${ext}`);
  writeFileSync(file('cnf'), `[req]\ndistinguished_name=dn\nx509_extensions=v3\nprompt=no\n[dn]\nCN=${name}\n[v3]\nsubjectAltName=DNS:${host}\n`);
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-config', file('cnf'), '-keyout', file('key'), '-out', file('crt')], { stdio: 'ignore' });
  return { key: readFileSync(file('key'), 'utf8'), cert: readFileSync(file('crt'), 'utf8') };
}

/** Lo mínimo de Postgres para una conexión con TLS: acepta el SSLRequest, cifra y responde «autenticado, listo». */
async function postgres(pair: { key: string; cert: string }) {
  const secureContext = tls.createSecureContext(pair);
  const server = createServer((raw) => {
    raw.on('error', () => {});
    raw.once('data', () => {
      raw.write('S');
      const secure = new tls.TLSSocket(raw, { isServer: true, secureContext });
      secure.on('error', () => {}).on('data', () => {});
      secure.once('data', () => secure.write(Buffer.from([0x52, 0, 0, 0, 8, 0, 0, 0, 0, 0x5a, 0, 0, 0, 5, 0x49])));
    });
  });
  servers.push(server);
  await new Promise<void>((ready) => server.listen(0, 'localhost', ready));
  return (server.address() as AddressInfo).port;
}

const client = (port: number) => new pg.Client({ host: 'localhost', port, user: 'prueba', database: 'prueba', ssl: pgSsl() });

let known: { key: string; cert: string }, misnamed: { key: string; cert: string }, unknown: { key: string; cert: string };
beforeAll(async () => {
  known = certificate('conocido', 'localhost');
  misnamed = certificate('otro-nombre', 'otra-base.invalid');
  unknown = certificate('desconocido', 'localhost');
  writeFileSync(join(dir, 'ca.pem'), known.cert + misnamed.cert);
  vi.stubEnv('DATABASE_URL', process.env.DATABASE_URL ?? 'postgres://prueba@localhost/prueba');
  vi.stubEnv('JWT_SECRET', process.env.JWT_SECRET ?? 'x'.repeat(40));
  vi.stubEnv('DATABASE_SSL', 'true');
  vi.stubEnv('DATABASE_CA_PATH', join(dir, 'ca.pem'));
  vi.resetModules();
  ({ pgSsl } = await import('../src/config.ts'));
});
afterEach(() => vi.restoreAllMocks());
afterAll(() => {
  vi.unstubAllEnvs(); vi.resetModules();
  for (const server of servers) server.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('TLS con la base', () => {
  it('varias conexiones comparten los certificados ya cargados', async () => {
    const port = await postgres(known);
    const loads = vi.spyOn(tls, 'createSecureContext');
    for (let i = 0; i < 3; i++) { const c = client(port); await c.connect(); await c.end(); }
    expect(loads).not.toHaveBeenCalled();
  });

  it('sigue rechazando un certificado que no está en la lista', async () => {
    await expect(client(await postgres(unknown)).connect()).rejects.toMatchObject({ code: expect.stringMatching(/SELF_SIGNED|UNABLE_TO_VERIFY/) });
  });

  it('sigue rechazando un certificado de la lista emitido para otro servidor', async () => {
    await expect(client(await postgres(misnamed)).connect()).rejects.toMatchObject({ code: 'ERR_TLS_CERT_ALTNAME_INVALID' });
  });
});
