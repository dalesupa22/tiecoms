// Paquetes para que la app de escritorio se actualice sola (docs/ACTUALIZAR.md). Se corre en un Mac, después de firmar y notarizar.
//
//   CHAGGU_UPDATER_KEY=<archivo de la llave> [CHAGGU_UPDATER_PASSWORD=…] node apps/desktop/scripts/actualizar.mjs <carpeta> <versión> [mac|windows]
//
// En la carpeta tienen que estar `macos/chaggu.app` ya engrapada, el instalador `chaggu-<v>-windows.exe` y `windows/chaggu-desktop.exe`, que es el
// programa que va adentro del instalador. Deja `chaggu-<v>-mac.app.tar.gz` y `actualizar.json`, que se publican junto a las descargas: primero los
// archivos y al final el .json. Con `mac` solo se enciende en Mac. El .msi no va: lo actualiza sistemas (actualizar.rs).
// Antes de terminar comprueba cada paquete como lo haría la app instalada, y que cada app traiga adentro la llave con que se comprobará la siguiente.
import { execFileSync } from 'node:child_process';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HOST = 'https://www.chaggu.com/descargas/', OLDEST_MAC = '12.0', TRIAL_ID = 'com.chaggu.desktop.prueba';
const text = (b64) => Buffer.from(b64, 'base64').toString('utf8').split('\n');
/** La app instalada es estricta: con un espacio o un renglón de más no entiende la llave ni la firma. */
const exact = (b64) => b64 !== '' && Buffer.from(b64, 'base64').toString('base64') === b64;

/** Lo mismo que comprueba el actualizador: que lo firmó esta llave, que el archivo no cambió y que la firma es de esa versión. */
export function accepts(pubkey, signature, data, version) {
  if (!exact(pubkey) || !exact(signature)) return 'la llave o la firma tienen espacios o renglones de más';
  const pub = Buffer.from(text(pubkey)[1] ?? '', 'base64'), [, line = '', trusted = '', seal = ''] = text(signature), sig = Buffer.from(line, 'base64');
  if (pub.length !== 42 || sig.length !== 74) return 'la llave o la firma no se entienden';
  if (!pub.subarray(2, 10).equals(sig.subarray(2, 10))) return 'lo firmó otra llave';
  const key = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), pub.subarray(10)]), format: 'der', type: 'spki' });
  const note = trusted.replace(/^trusted comment: /, '');
  if (!verify(null, createHash('blake2b512').update(data).digest(), key, sig.subarray(10))) return 'el archivo no es el que se firmó';
  if (!verify(null, Buffer.concat([sig.subarray(10), Buffer.from(note)]), key, Buffer.from(seal, 'base64'))) return 'la nota de la firma cambió';
  if (!note.split('\t').includes(`version:${version}`)) return `la firma no es de la ${version}`;
  return null;
}

/** Lo que tiene que traer adentro el programa para poder actualizarse la próxima vez. Si falta, no se arregla a distancia. */
export function carries(program, { pubkey, endpoint, trial }) {
  if (!program.includes(pubkey)) return 'no trae la llave del actualizador (¿se compiló antes de ponerla en tauri.conf.json?)';
  if (!program.includes(endpoint)) return `no trae la dirección ${endpoint}`;
  if (!trial && program.includes(TRIAL_ID)) return `es una copia de prueba (${TRIAL_ID}): quita CHAGGU_KEYRING_SERVICE y compila otra vez`;
  return null;
}

/** El instalador de Windows: que sea uno y que sea de esa versión. */
export function installs(data, version) {
  if (data.subarray(0, 2).toString('latin1') !== 'MZ') return 'no es un instalador de Windows';
  return data.includes(Buffer.from(version, 'utf16le')) ? null : `no es de la ${version}`;
}

function main() {
  const [dir, version, only] = process.argv.slice(2), key = process.env.CHAGGU_UPDATER_KEY, trial = process.env.CHAGGU_UPDATER_TRIAL ? JSON.parse(process.env.CHAGGU_UPDATER_TRIAL) : null;
  if (!dir || !/^\d+\.\d+\.\d+$/.test(version ?? '') || (only && !['mac', 'windows'].includes(only)) || !key) throw new Error('Uso: CHAGGU_UPDATER_KEY=<archivo> node actualizar.mjs <carpeta> <versión> [mac|windows]');
  const here = resolve(fileURLToPath(import.meta.url), '../..'), conf = JSON.parse(readFileSync(join(here, 'src-tauri/tauri.conf.json'), 'utf8'));
  const { pubkey, host, name, id } = trial ?? { pubkey: conf.plugins.updater.pubkey, host: HOST, name: 'chaggu', id: conf.identifier };
  const endpoint = trial ? host : conf.plugins.updater.endpoints[0].split('?')[0], notice = trial ? 'actualizar-prueba.json' : 'actualizar.json';
  if (!exact(pubkey)) throw new Error('tauri.conf.json no tiene la llave pública del actualizador, o tiene un espacio de más: las apps instaladas no podrían comprobar nada');
  const run = (cmd, args, opts) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], ...opts }).trim();
  const at = (f) => join(resolve(dir), f), app = at(`macos/${name}.app`), mac = `chaggu-${version}-mac.app.tar.gz`, exe = `chaggu-${version}-windows.exe`, packs = {};
  const need = (what, no) => { if (no) throw new Error(`${what}: ${no}`); };
  // Si algo falla más abajo, que no quede el aviso de una vez anterior junto a paquetes nuevos.
  rmSync(at(notice), { force: true });

  if (only !== 'windows') {
    // Sin los datos extra de macOS: con ellos el actualizador no reconoce el paquete.
    run('tar', ['--no-mac-metadata', '--no-xattrs', '-czf', at(mac), '-C', at('macos'), `${name}.app`], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
    const tmp = mkdtempSync(join(tmpdir(), 'chaggu-actualizar-'));
    try {
      run('tar', ['-xzf', at(mac), '-C', tmp]);
      const out = join(tmp, `${name}.app`), plist = (k) => run('/usr/libexec/PlistBuddy', ['-c', `Print :${k}`, join(out, 'Contents/Info.plist')]);
      if (plist('CFBundleShortVersionString') !== version || plist('CFBundleIdentifier') !== id) throw new Error(`${app} no es la ${version} de ${id}`);
      if (plist('LSMinimumSystemVersion') !== OLDEST_MAC) throw new Error(`${app} pide un macOS distinto al ${OLDEST_MAC}: en los Mac más viejos se instalaría y no abriría`);
      run('codesign', ['--verify', '--strict', '--deep', out]);
      if (!trial) run('xcrun', ['stapler', 'validate', out]);
      const program = join(out, 'Contents/MacOS', plist('CFBundleExecutable')), archs = run('lipo', ['-archs', program]).split(' ');
      if (!trial && archs.length < 2) throw new Error(`${app} solo sirve en ${archs[0]}: en los otros Mac se instalaría y no abriría`);
      for (const arch of archs) {
        const one = archs.length > 1 ? join(tmp, arch) : program;
        if (archs.length > 1) run('lipo', [program, '-thin', arch, '-output', one]);
        need(`${app} (${arch})`, carries(readFileSync(one), { pubkey, endpoint, trial }));
        packs[`darwin-${arch === 'arm64' ? 'aarch64' : arch}-app`] = mac;
      }
    } finally { rmSync(tmp, { recursive: true, force: true }); }
  }
  if (only !== 'mac') {
    if (!existsSync(at(exe))) throw new Error(`Falta ${exe}`);
    need(exe, installs(readFileSync(at(exe)), version));
    // El instalador va comprimido, así que lo de adentro se mira aparte.
    if (!trial) need('windows/chaggu-desktop.exe', carries(readFileSync(at('windows/chaggu-desktop.exe')), { pubkey, endpoint, trial }));
    packs['windows-x86_64-nsis'] = exe;
  }

  const signed = {}, platforms = {}, cli = join(here, '../../node_modules/@tauri-apps/cli/tauri.js');
  for (const [target, file] of Object.entries(packs)) {
    signed[file] ??= (() => {
      // La contraseña va por el entorno: en la orden se vería en la lista de procesos y en cualquier error.
      run(process.execPath, [cli, 'signer', 'sign', '-f', key, '--app-version', version, at(file)], { env: { ...process.env, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: process.env.CHAGGU_UPDATER_PASSWORD ?? '' } });
      const signature = readFileSync(at(`${file}.sig`), 'utf8').trim();
      need(file, accepts(pubkey, signature, readFileSync(at(file)), version));
      return signature;
    })();
    platforms[target] = { url: host + file, signature: signed[file] };
  }
  writeFileSync(at(notice), `${JSON.stringify({ version, pub_date: new Date().toISOString(), platforms }, null, 2)}\n`);
  console.log(`${trial ? 'PRUEBA, no publicar' : 'Listo'}: ${notice} de la ${version} para ${Object.keys(platforms).join(', ')}`);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
