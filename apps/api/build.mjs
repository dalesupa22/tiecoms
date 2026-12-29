// Empaqueta API y worker en archivos únicos (sin dependencias nativas) para la imagen de producción.
import { build } from 'esbuild';
import { cp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

// La renovación del QR y el acuse de estados ya vienen en el SDK.
const baileysSocket = createRequire(import.meta.url).resolve('baileys').replace(/index\.js$/, 'Socket/socket.js');
if (!(await readFile(baileysSocket, 'utf8')).includes("ws.on('CB:notification,type:companion_reg_refresh'")) {
  throw new Error('Falta el controlador de renovación de QR de WhatsApp');
}

if (!(await readFile(baileysSocket.replace(/socket\.js$/, 'chats.js'), 'utf8')).includes('Chaggu privacy receipt')) {
  throw new Error('baileys sin recibo de privacidad: corre npm install');
}
// Sin confirmar los <status>, WhatsApp corta cada ~50 min y retiene mensajes (Baileys #2858).
if (!(await readFile(baileysSocket.replace(/socket\.js$/, 'messages-recv.js'), 'utf8')).includes("ws.on('CB:status'")) {
  throw new Error('Falta el acuse de estados de WhatsApp');
}

await rm('dist', { recursive: true, force: true });
const bundled = await build({
  entryPoints: { server: 'src/server.ts', worker: 'src/worker.ts', 'wa-bridge': 'src/wa-bridge.ts', migrate: 'src/migrate-cli.ts', moderation: 'src/moderation-cli.ts', deletion: 'src/deletion-cli.ts', ops: 'src/ops-cli.ts', pdfjs: 'src/pdfjs-entry.ts', 'pdf-worker': 'src/pdf-worker.ts' },
  outdir: 'dist',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  sourcemap: true,
  minify: false,
  metafile: true,
  // Algunos paquetes CommonJS usan require(); lo habilitamos en ESM.
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  // Dependencias opcionales de Baileys (miniaturas, audio, vista previa de links): no se usan.
  external: ['pg-native', 'bufferutil', 'utf-8-validate', 'sharp', 'jimp', 'link-preview-js', 'audio-decode', 'qrcode-terminal'],
});
// Baileys generates a large protobuf graph at import time. Only the dedicated
// bridge has the memory budget and responsibility to load it.
for (const entry of ['server', 'worker']) {
  const output = bundled.metafile.outputs[`dist/${entry}.js`];
  const heavy = Object.keys(output.inputs).filter((path) => /node_modules\/(?:@whiskeysockets\/)?(?:baileys|baileys-core|protococktail)\//.test(path));
  if (heavy.length) throw new Error(`${entry} must not import Baileys: ${heavy[0]}`);
}
// baileys-core loads these URLs relative to import.meta.url, which points
// to wa-bridge.js after bundling. Keep both CPU variants beside the bundle.
const core = dirname(createRequire(baileysSocket).resolve('baileys-core'));
for (const variant of ['simd', 'nosimd']) {
  const source = join(core, 'wasm', variant + '.wasm');
  if (!WebAssembly.validate(await readFile(source))) throw new Error('Invalid baileys-core asset ' + variant);
  await cp(source, 'dist/wasm/' + variant + '.wasm');
}
await cp(join(core, '..', 'THIRD_PARTY_LICENSES.md'), 'dist/wasm/THIRD_PARTY_LICENSES.md');
await cp('migrations', 'dist/migrations', { recursive: true });
console.log('api: dist listo');
