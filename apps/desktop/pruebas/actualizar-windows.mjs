// «Actualizar» de punta a punta en un Windows de verdad (docs/ACTUALIZAR.md). La corre GitHub: .github/workflows/desktop-update-test.yml.
// Compila dos versiones de la app con otro nombre y una llave de mentira, instala la vieja y mira que el .exe se actualice solo y que el .msi
// ofrezca «Descargar» sin tocar nada.
//   node apps/desktop/pruebas/actualizar-windows.mjs
import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'win32') throw new Error('Esta prueba solo corre en Windows');
const here = resolve(fileURLToPath(import.meta.url), '..'), app = resolve(here, '..'), root = resolve(app, '../..');
const OLD = '0.3.90', NEW = '0.3.91', NAME = 'chaggu-prueba', HOST = 'http://127.0.0.1:8766/';
const work = mkdtempSync(join(tmpdir(), 'chaggu-prueba-')), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const node = (script, args, opts) => execFileSync(process.execPath, [join(root, 'node_modules', script), ...args], { stdio: 'inherit', cwd: app, ...opts });
const tauri = (...args) => node('@tauri-apps/cli/tauri.js', args, { env: { ...process.env, CHAGGU_KEYRING_SERVICE: `com.chaggu.desktop.prueba` } });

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
const bundle = join(app, 'src-tauri/target/debug/bundle'), found = (dir, end, v) => join(bundle, dir, readdirSync(join(bundle, dir)).find((f) => f.includes(`_${v}_`) && f.endsWith(end)));
const packs = {};
for (const v of [OLD, NEW]) {
  tauri('build', '--debug', '--bundles', 'nsis,msi', '--config', conf, '--config', JSON.stringify({ version: v }));
  packs[v] = {};
  for (const [kind, dir, end] of [['exe', 'nsis', '.exe'], ['msi', 'msi', 'es-ES.msi']]) copyFileSync(found(dir, end, v), packs[v][kind] = join(work, `chaggu-${v}-windows.${kind}`));
}
execFileSync(process.execPath, [join(app, 'scripts/actualizar.mjs'), work, NEW, 'windows'], { stdio: 'inherit', env: { ...process.env, CHAGGU_UPDATER_KEY: key, CHAGGU_UPDATER_TRIAL: JSON.stringify({ pubkey, host: HOST, name: NAME, id: 'com.chaggu.desktop.prueba' }) } });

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

// 3. Instalar la vieja, abrirla y esperar a que quede la nueva.
const ps = (cmd) => execFileSync('powershell', ['-NoProfile', '-Command', cmd], { encoding: 'utf8' }).trim();
const running = () => Number(ps(`@(Get-Process '${NAME}' -ErrorAction SilentlyContinue).Count`));
const kinds = {
  exe: { end: NEW, exe: join(process.env.LOCALAPPDATA, NAME, `${NAME}.exe`), put: (f) => execFileSync(f, ['/S']), drop: () => execFileSync(join(process.env.LOCALAPPDATA, NAME, 'uninstall.exe'), ['/S']) },
  msi: { end: OLD, exe: join(process.env.ProgramFiles, NAME, `${NAME}.exe`), put: (f) => execFileSync('msiexec', ['/i', f, '/qn', '/norestart']), drop: () => execFileSync('msiexec', ['/x', packs[OLD].msi, '/qn', '/norestart']) },
};
let bad = 0;
for (const [kind, it] of Object.entries(kinds)) {
  console.log(`\n${kind}: ${OLD} -> ${it.end}`); notes = [];
  // El .msi instala donde diga el registro que quedó de la instalación anterior (la del .exe): se borra para que sea una instalación limpia.
  ps(`Remove-Item -Recurse -Force 'HKCU:\\Software\\*\\${NAME}' -ErrorAction SilentlyContinue; exit 0`);
  it.put(packs[OLD][kind]);
  if (!existsSync(it.exe)) console.log(`   no está en ${it.exe}; el registro dice: ${ps(`(Get-ItemProperty 'HKCU:\\Software\\*\\${NAME}' -ErrorAction SilentlyContinue | Out-String); (Get-ChildItem $env:ProgramFiles,$env:LOCALAPPDATA -Filter '${NAME}*' -ErrorAction SilentlyContinue).FullName; exit 0`)}`);
  spawn(it.exe, [], { detached: true, stdio: 'ignore' }).unref();
  for (let i = 0; i < 240 && !notes.includes(`fin de la ${it.end}`); i++) await sleep(500);
  await sleep(3000);
  const now = ps(`(Get-Item '${it.exe}').VersionInfo.ProductVersion`), open = running();
  const wrong = [!notes.includes(`abre la ${OLD}`) && 'no abrió la vieja', !notes.includes(`fin de la ${it.end}`) && `no llegó al fin de la ${it.end}`, !now.startsWith(it.end) && `quedó la ${now}`, open !== 1 && `quedaron ${open} abiertas`,
    kind === 'msi' && !notes.includes('paso: byHand') && 'no ofreció «Descargar»',
    ...notes.filter((n) => n.startsWith('FALLA'))].filter(Boolean);
  console.log(wrong.length ? `   MAL: ${wrong.join('; ')}` : `   bien: quedó la ${now} abierta una sola vez`);
  bad += wrong.length;
  ps(`Get-Process '${NAME}' -ErrorAction SilentlyContinue | Stop-Process -Force`); await sleep(1500);
  try { it.drop(); } catch (e) { console.log(`   al quitarla: ${e.message}`); }
  await sleep(1500);
}
server.close();
process.exit(bad ? 1 : 0);
