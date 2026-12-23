/**
 * Rutas que llevan la llave en el camino. `whole`: todo lo que sigue es secreto. `one`: solo ese pedazo; se conserva a dónde iba
 * (/accept, /join) porque sirve para saber qué falló.
 */
const KEYED = /^(?:https?:\/\/[^/]+)?\/api\/(?:(?<whole>hooks|mcp\/uploads)(?:\/|$)|(?<one>v1\/(?:auth\/signup\/confirm|auth\/password\/reset|(?:org-)?invitations|file-links|call-links|booking(?!\/(?:pages|bookings)(?:\/|$))))\/[^/]+(?<then>\/(?:accept|cancel|reschedule|file|join)\/?$)?)/i;

/**
 * Un chat o un mensaje: se anota qué se hizo, no en cuál. Con la hora y la IP de quien acaba de leer o de ponerle tema a un mensaje
 * se sabría quién escribió un anónimo.
 */
const PLACE = /^((?:https?:\/\/[^/]+)?\/api\/v1\/(?:conversations|messages))\/[^/]+/i;

/** Request logs never contain OAuth queries or path credentials (webhooks, invitations, confirm and password links), including malformed routes. */
export function safeRequestPath(raw: string | undefined): string | undefined {
  if (!raw) return raw;
  const path = raw.split('?')[0]!;
  // Decode valid ASCII escape pairs independently. A malformed escape in the secret
  // suffix must not prevent recognizing an encoded /api/hooks prefix.
  const decoded = path.replace(/%([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  const m = KEYED.exec(decoded)?.groups;
  return !m ? path.replace(PLACE, '$1/:id') : m.whole ? `/api/${m.whole.toLowerCase()}/[redacted]` : `/api/${m.one!.toLowerCase()}/[redacted]${m.then ?? ''}`;
}
