import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { config } from './config.ts';

/**
 * Huellas para lo que se guarda sin decir quién fue: el voto secreto y el espacio anónimo. Con solo la base de datos no se
 * puede saber a quién pertenece una huella; hace falta además la clave del servidor (ANON_KEY).
 *
 * ANON_KEY se crea una vez y no se cambia: con otra clave nadie podría editar lo que publicó ni cambiar su voto. Sin ella
 * se deriva de JWT_SECRET, que alcanza para desarrollo; en producción es obligatoria, porque agregarla después cambiaría
 * todas las huellas.
 */
if (config.env === 'production' && !config.anonKey) throw new Error('Falta ANON_KEY: se crea una sola vez (openssl rand -base64 48) y no se cambia');
const root = config.anonKey || createHmac('sha256', config.jwtSecret).update('chaggu:huella-anonima:v1').digest();

const digest = (parts: string[]) => createHmac('sha256', root).update(parts.join('\u001f'));
export const fingerprint = (...parts: string[]) => digest(parts).digest('base64url');

/** Un id que sale de una huella: el mismo antes y después de guardarse. */
export function fingerprintId(...parts: string[]): string {
  const b = digest(parts).digest().subarray(0, 16);
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  return b.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

const sealKey = digest(['sobre', 'v1']).digest();
/** Guarda algo que la base de datos sola no puede leer. `about` lo ata a su fila: copiado a otra, no abre. */
export function seal(about: string, text: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', sealKey, iv).setAAD(Buffer.from(about));
  return Buffer.concat([iv, c.update(text, 'utf8'), c.final(), c.getAuthTag()]).toString('base64url');
}
/** null: no es de esta fila, o se guardó con otra clave. */
export function unseal(about: string, sealed: string): string | null {
  try {
    const b = Buffer.from(sealed, 'base64url');
    const d = createDecipheriv('aes-256-gcm', sealKey, b.subarray(0, 12)).setAAD(Buffer.from(about));
    d.setAuthTag(b.subarray(-16));
    return d.update(b.subarray(12, -16), undefined, 'utf8') + d.final('utf8');
  } catch { return null; }
}
