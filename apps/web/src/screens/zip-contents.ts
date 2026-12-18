import JSZip from 'jszip';

const MAX_ARCHIVE = 25 * 1024 * 1024;
const MAX_MEMBER = 25 * 1024 * 1024;
const MAX_FILES = 2000;
const MAX_PATH = 1024;
export type ZipEntry = { path: string; name: string; directory: boolean };
export type SafeZip = { zip: JSZip; entries: ZipEntry[] };

/** Rutas que no pueden salir del árbol mostrado ni confundirse en Windows o Unix. */
function safePath(path: string): boolean {
  if (!path || path.length > MAX_PATH || path.startsWith('/') || path.includes('\\') || /[\x00-\x1f\x7f]/.test(path) || /^[a-z]:/i.test(path)) return false;
  const parts = path.replace(/\/$/, '').split('/');
  return parts.length > 0 && parts.length <= 32 && parts.every(p => p !== '' && p !== '.' && p !== '..' && p.length <= 255);
}

/** Solo se lee el directorio del ZIP. No se extrae ni se ejecuta ningún archivo. */
export async function openZip(bytes: ArrayBuffer): Promise<SafeZip> {
  if (bytes.byteLength > MAX_ARCHIVE) throw Error('archive-limit');
  const zip = await JSZip.loadAsync(bytes);
  const files = Object.values(zip.files);
  if (files.length > MAX_FILES) throw Error('entries-limit');
  const entries = new Map<string, ZipEntry>();
  for (const file of files) {
    const raw = file.unsafeOriginalName ?? file.name;
    if (!safePath(raw) || !safePath(file.name) || raw !== file.name) throw Error('unsafe-path');
    const mode = Number(file.unixPermissions ?? 0);
    if ((mode & 0o170000) === 0o120000) throw Error('symlink');
    const clean = file.name.replace(/\/$/, '');
    const parts = clean.split('/');
    for (let i = 1; i <= parts.length; i++) {
      const path = parts.slice(0, i).join('/');
      const directory = i < parts.length || file.dir;
      const existing = entries.get(path);
      if (existing && existing.directory !== directory) throw Error('conflicting-entry');
      entries.set(path, { path, name: parts[i - 1]!, directory });
      if (entries.size > MAX_FILES * 2) throw Error('entries-limit');
    }
  }
  return { zip, entries: Array.from(entries.values()) };
}

/** Límite sobre bytes reales al descomprimir, no sobre metadatos declarados. */
export async function extractMember(safe: SafeZip, path: string, limit = MAX_MEMBER): Promise<Blob> {
  if (!safePath(path) || !safe.entries.some(e => e.path === path && !e.directory)) throw Error('invalid-entry');
  const file = safe.zip.file(path);
  if (!file) throw Error('invalid-entry');
  const chunks: Uint8Array[] = [];
  let total = 0;
  await new Promise<void>((resolve, reject) => {
    const stream = (file as typeof file & { internalStream: (type: string) => { on: (event: string, cb: (...args: any[]) => void) => any; pause: () => void; resume: () => void } }).internalStream('uint8array');
    stream.on('data', (chunk: Uint8Array) => {
      total += chunk.byteLength;
      if (total > Math.min(limit, MAX_MEMBER)) { stream.pause(); reject(Error('member-limit')); return; }
      chunks.push(chunk);
    }).on('error', reject).on('end', resolve).resume();
  });
  return new Blob(chunks as BlobPart[], { type: 'application/octet-stream' });
}

/** Validar dimensiones antes de entregar imágenes al decodificador del navegador. */
export async function imageKind(blob: Blob): Promise<string> {
  const b = new Uint8Array(await blob.arrayBuffer()), v = new DataView(b.buffer);
  let width = 0, height = 0, kind = '';
  if (b.length >= 24 && b[0] === 137 && b[1] === 80 && b[2] === 78 && b[3] === 71 && b[4] === 13 && b[5] === 10 && b[6] === 26 && b[7] === 10 && b[12] === 73 && b[13] === 72 && b[14] === 68 && b[15] === 82) {
    width = v.getUint32(16); height = v.getUint32(20); kind = 'image/png';
    // Evitar imágenes PNG animadas. Las vistas de archivo son estáticas.
    for (let p = 8; p + 12 <= b.length;) {
      const size = v.getUint32(p), end = p + 12 + size;
      if (end > b.length) throw Error('invalid-image');
      const tag = String.fromCharCode(...b.slice(p + 4, p + 8));
      if (tag === 'acTL') throw Error('animated-image');
      p = end;
      if (tag === 'IEND') break;
    }
  } else if (b[0] === 255 && b[1] === 216) {
    let p = 2;
    while (p + 9 < b.length) {
      if (b[p++] !== 255) break;
      while (b[p] === 255) p++;
      const marker = b[p++]!;
      if (marker === 218 || marker === 217) break;
      if (marker === 1 || (marker >= 208 && marker <= 215)) continue;
      if (p + 2 > b.length) break;
      const size = v.getUint16(p);
      if (size < 2 || p + size > b.length) break;
      if ([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(marker) && size >= 7) {
        height = v.getUint16(p+3); width = v.getUint16(p+5); kind = 'image/jpeg'; break;
      }
      p += size;
    }
  }
  if (!kind || !width || !height || width * height > 12_000_000 || width > 8192 || height > 8192) throw Error('invalid-image');
  return kind;
}
