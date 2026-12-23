// «Actualizar» de punta a punta en un Mac (docs/ACTUALIZAR.md): compila dos versiones con otro nombre y una llave de mentira, abre la vieja
// y mira que se reemplace por la nueva y vuelva a abrir. No toca la chaggu instalada.
//   node apps/desktop/pruebas/actualizar-mac.mjs
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'darwin') throw new Error('Esta prueba solo corre en un Mac');
const here = resolve(fileURLToPath(import.meta.url), '..'), app = resolve(here, '..'), root = resolve(app, '../..');
const OLD = '0.3.90', NEW = '0.3.91', NAME = 'chaggu-prueba', HOST = 'http://127.0.0.1:8766/';
const work = mkdtempSync(join(tmpdir(), 'chaggu-prueba-')), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const node = (script, args, opts) => execFileSync(process.execPath, [join(root, 'node_modules', script), ...args], { stdio: 'inherit', cwd: app, ...opts });
const tauri = (...args) => node('@tauri-apps/cli/tauri.js', args, { env: { ...process.env, CI: 'true', APPLE_SIGNING_IDENTITY: '-', CHAGGU_KEYRING_SERVICE: `com.chaggu.desktop.prueba` } });

// 1. La página, la llave de mentira y las dos versiones.
mkdirSync(join(here, 'web'), { recursive: true });
node('esbuild/bin/esbuild', [join(here, 'actualizar.ts'), '--bundle', '--format=iife', '--target=es2022', `--outfile=${join(here, 'web/p.js')}`]);
writeFileSync(join(here, 'web/index.html'), '<!doctype html><meta charset="utf-8"><title>prueba</title><script src="/p.js"></script>');
const key = join(work, 'prueba.key');
tauri('signer', 'generate', '--ci', '-f', '-w', key, '-p', '');
const pubkey = readFileSync(`${key}.pub`, 'utf8').trim(), conf = join(work, 'prueba.json');
writeFileSync(conf, JSON.stringify({
  productName: NAME, mainBinaryName: NAME, identifier: 'com.chaggu.desktop.prueba', build: { beforeBuildCommand: '', frontendDist: '../pruebas/web' },
  app: { security: { csp: `default-src 'self'; script-src 'self'; connect-src 'self' ipc: http://ipc.localhost ${HOST.slice(0, -1)}` } },
  plugins: { 'deep-link': { desktop: { schemes: [NAME] } }, updater: { pubkey, endpoints: [`${HOST}actualizar-prueba.json?de={{current_version}}&tipo={{bundle_type}}`], dangerousInsecureTransportProtocol: true } },
}));
const target = process.env.CARGO_TARGET_DIR ?? join(app, 'src-tauri/target'), built = join(target, 'debug/bundle/macos', `${NAME}.app`);
const old = join(work, 'instalada', `${NAME}.app`);
for (const v of [OLD, NEW]) {
  tauri('build', '--debug', '--bundles', 'app', '--config', conf, '--config', JSON.stringify({ version: v }));
  cpSync(built, v === OLD ? old : join(work, 'macos', `${NAME}.app`), { recursive: true, verbatimSymlinks: true });
}
execFileSync(process.execPath, [join(app, 'scripts/actualizar.mjs'), work, NEW, 'mac'], { stdio: 'inherit', env: { ...process.env, CHAGGU_UPDATER_KEY: key, CHAGGU_UPDATER_TRIAL: JSON.stringify({ pubkey, host: HOST, name: NAME, id: 'com.chaggu.desktop.prueba' }) } });

// 2. Un servidor en este mismo equipo: los paquetes y las notas de cada paso.
let notes = [];
const server = createServer((q, r) => {
  const u = new URL(q.url, HOST), file = join(work, u.pathname.slice(1));
  if (u.searchParams.has('de')) console.log(`   pregunta la ${u.searchParams.get('de')} (${u.searchParams.get('tipo')})`);
  r.setHeader('Access-Control-Allow-Origin', '*');
  if (u.pathname === '/nota') { const m = u.searchParams.get('m'); notes.push(m); console.log(`   ${m}`); r.writeHead(204).end(); return; }
  if (!existsSync(file) || !statSync(file).isFile()) { r.writeHead(404).end(); return; }
  r.setHeader('Content-Length', statSync(file).size); createReadStream(file).pipe(r);
});
await new Promise((ok) => server.listen(8766, '127.0.0.1', ok));

// 3. Abrir la vieja y esperar a que quede la nueva.
const sh = (cmd, args) => { try { return execFileSync(cmd, args, { encoding: 'utf8' }).trim(); } catch { return ''; } };
const running = () => sh('pgrep', ['-f', join(NAME + '.app', 'Contents/MacOS/')]).split('\n').filter(Boolean);
const version = () => sh('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleShortVersionString', join(old, 'Contents/Info.plist')]);
console.log(`\n${OLD} -> ${NEW}`);
sh('open', ['-n', old]);
for (let i = 0; i < 240 && !notes.includes(`fin de la ${NEW}`); i++) await sleep(500);
await sleep(3000);
const now = version(), open = running().length;
const wrong = [!notes.includes(`abre la ${OLD}`) && 'no abrió la vieja', !notes.includes(`fin de la ${NEW}`) && 'no llegó al fin de la nueva', now !== NEW && `quedó la ${now}`, open !== 1 && `quedaron ${open} abiertas`, ...notes.filter((n) => n.startsWith('FALLA'))].filter(Boolean);
console.log(wrong.length ? `   MAL: ${wrong.join('; ')}` : `   bien: quedó la ${now} abierta una sola vez`);
for (const pid of running()) sh('kill', [pid]);
server.close();
process.exit(wrong.length ? 1 : 0);
