import { readFileSync } from 'node:fs';
import { createSecureContext, type SecureContext } from 'node:tls';

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Falta la variable de entorno ${name}`);
  return v;
}

export const config = {
  env: process.env.NODE_ENV ?? 'development',
  port: Number(process.env.PORT ?? 3020),
  instanceId: process.env.INSTANCE_ID ?? `${process.pid}`,
  databaseUrl: required('DATABASE_URL'),
  databaseSsl: process.env.DATABASE_SSL === 'true',
  /** CA de RDS (global-bundle.pem). Con él se verifica el certificado del servidor. */
  databaseCaPath: process.env.DATABASE_CA_PATH,
  dbPoolMax: Number(process.env.DB_POOL_MAX ?? 10),
  jwtSecret: required('JWT_SECRET'),
  /** Clave de las huellas del voto secreto y del espacio anónimo (src/fingerprint.ts). Se crea una vez y no se cambia. */
  anonKey: process.env.ANON_KEY ?? '',
  /** Pagos de prueba en las compras de una comunidad (store.ts): cualquiera se los aprueba sin pagar, así que solo en local. */
  testPayments: process.env.TEST_PAYMENTS === 'true',
  accessTtlSeconds: 15 * 60,
  refreshTtlDays: 60,
  publicOrigin: process.env.PUBLIC_ORIGIN ?? 'http://localhost:5173',
  /** Orígenes extra permitidos (apps de escritorio/móvil con WebView). */
  extraOrigins: (process.env.EXTRA_ORIGINS ?? 'tauri://localhost,http://tauri.localhost,capacitor://localhost,https://localhost')
    .split(',').map((s) => s.trim()).filter(Boolean),
  cookieSecure: process.env.COOKIE_SECURE !== 'false',
  /** Origen público del API (para las redirect URI de Google/Microsoft). */
  apiPublicOrigin: process.env.API_PUBLIC_ORIGIN ?? process.env.PUBLIC_ORIGIN ?? 'http://localhost:3020',
  /** A dónde vuelve el navegador de las apps nativas y de escritorio. */
  nativeRedirect: process.env.SSO_NATIVE_REDIRECT ?? 'tiecoms://auth/callback',
  google: { clientId: process.env.GOOGLE_CLIENT_ID ?? '', clientSecret: process.env.GOOGLE_CLIENT_SECRET ?? '' },
  microsoft: { clientId: process.env.MICROSOFT_CLIENT_ID ?? '', clientSecret: process.env.MICROSOFT_CLIENT_SECRET ?? '' },
  apple: {
    clientId: process.env.APPLE_CLIENT_ID ?? 'com.chaggu.app',
    teamId: process.env.APPLE_TEAM_ID ?? '',
    keyId: process.env.APPLE_KEY_ID ?? '',
    privateKeyPath: process.env.APPLE_PRIVATE_KEY_PATH ?? '',
    /** Independent 32-byte key, encoded as 64 hex characters. Never reuse JWT_SECRET. */
    tokenEncryptionKey: process.env.APPLE_TOKEN_ENCRYPTION_KEY ?? '',
  },
  trustProxy: process.env.TRUST_PROXY !== 'false',
  /** Remitente de los correos (Brevo). Debe estar verificado en la cuenta de Brevo. */
  mailFrom: process.env.MAIL_FROM ?? 'admin@chaggu.com',
  mailFromName: process.env.MAIL_FROM_NAME ?? 'chaggu',
  /** Equipo de chaggu: ve el panel de comunicados (separados por coma, en minúscula). */
  platformAdminEmails: (process.env.PLATFORM_ADMIN_EMAILS ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
};

/** Los botones de Google y Microsoft que este servidor tiene, unidos con `or` («Google o Microsoft»); vacío si no hay ninguno. Así ningún mensaje ofrece uno que no existe. */
export const ssoNames = (or = 'o') => [config.google.clientId && 'Google', config.microsoft.clientId && 'Microsoft'].filter(Boolean).join(` ${or} `);

let databaseContext: SecureContext | undefined;

/**
 * TLS hacia la base. Los certificados se cargan una sola vez y los comparten todas las conexiones: si se pasara `ca`, Node
 * leería el paquete de Amazon (114 certificados) en cada conexión nueva y dejaría ocupados 0,85 MB por cada una. El pool
 * abre una por minuto, así que el worker llegaba a su tope de 256 MB en unas horas y se reiniciaba.
 */
export function pgSsl() {
  if (!config.databaseSsl) return undefined;
  if (config.databaseCaPath) {
    databaseContext ??= createSecureContext({ ca: readFileSync(config.databaseCaPath, 'utf8') });
    return { secureContext: databaseContext, rejectUnauthorized: true };
  }
  return { rejectUnauthorized: false };
}

if (config.testPayments && !['development', 'test'].includes(config.env)) throw new Error('TEST_PAYMENTS solo se prende en desarrollo: aprobaría compras sin plata');
if (config.jwtSecret.length < 32) throw new Error('JWT_SECRET debe tener al menos 32 caracteres');
if (process.env.SIGNUP_MODE && !/^(?:open|corporate|invite)$/i.test(process.env.SIGNUP_MODE.trim())) throw new Error('SIGNUP_MODE debe ser corporate, invite u open (docs/REGISTRO.md)');
/**
 * Quién puede abrir una cuenta por su lado (docs/REGISTRO.md):
 *  - `corporate` (para producción): cualquiera con el correo de su empresa, si queda probado que es suyo. Con uno personal se entra por invitación.
 *  - `invite`: pausa. Solo nace una cuenta si alguien la invitó.
 *  - `open`: desarrollo y pruebas.
 * Las cuentas que ya existen entran siempre. `SIGNUP_MODE` escrito manda; sin él, el interruptor de antes, `SIGNUP_INVITE_ONLY=true`, es la pausa:
 * producción deja los dos, y la versión anterior del API, que solo conoce el segundo, queda cerrada si hay que volver a ella.
 */
export function signupMode(): 'open' | 'corporate' | 'invite' {
  const set = (process.env.SIGNUP_MODE ?? '').trim().toLowerCase();
  if (set === 'open' || set === 'invite' || set === 'corporate') return set;
  if (/^(1|true|yes)$/i.test((process.env.SIGNUP_INVITE_ONLY ?? '').trim())) return 'invite';
  return ['development', 'test'].includes(config.env) ? 'open' : 'corporate';
}
if (config.anonKey && config.anonKey.length < 32) throw new Error('ANON_KEY debe tener al menos 32 caracteres');
