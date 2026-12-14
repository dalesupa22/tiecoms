/** Sólo interpreta texto visible. Nunca modifica el mensaje guardado ni busca el dato en un directorio. */
export type MessageContact = { kind: 'phone' | 'email'; text: string; value: string };

// Linkify ya separó los enlaces HTTP. Evitar también rutas, esquemas y direcciones sin protocolo.
// Límites por candidato para que el análisis de un mensaje largo no dependa de retrocesos sin límite.
const URI = /(?:\b(?:[a-z][\w+.-]{0,20}:\/\/|www\.)|\b[\w.-]{1,253}\.[a-z]{2,24}\/)[^\s<>]*/;
const EMAIL = /[a-z0-9_+%.-]{1,64}@[a-z0-9.-]{1,253}\.[a-z]{2,63}/;
// Tomar primero los diez dígitos nacionales evita unir dos contactos separados por espacios.
const CO_PHONE = /(?:(?:(?:(?:\+|00)[ \u00a0\u202f]?)?57|\(\+?57\)|\+\(57\))[ .\u00a0\u202f-]?)?(?:\([36]\d{2}\)|[36]\d{2})(?:[ .\u00a0\u202f-]?\d){7}(?!\d|[.-]\d)/;
const INTL_PHONE = /(?:\(\+\d{1,3}\)[ \u00a0\u202f-]?|(?:\+|00)[ \u00a0\u202f]?)[\d(][\d(). \u00a0\u202f-]{5,38}\d/;
const CANDIDATE = new RegExp(URI.source + '|(' + EMAIL.source + ')|(' + CO_PHONE.source + '|' + INTL_PHONE.source + ')', 'gi');
const LABEL = /(?:\b(?:id|nit|cc|cédula|cedula|código|codigo|code|factura|invoice|pedido|orden|ref(?:erencia)?|cuenta|saldo|total|cop|usd|eur)|[$€£#])\s*[:.°#-]?\s*$/iu;
const CO = /^(?:3\d{9}|60[1245678]\d{7})$/;

function phone(raw: string): string | null {
  const digits = raw.replace(/\D/g, '');
  const international = raw.includes('+') || raw.startsWith('00');
  const number = raw.startsWith('00') ? digits.slice(2) : digits;
  if (!/^[1-9]\d{7,14}$/.test(number)) return null;
  // No aceptar un grupo fiscal, paréntesis incompletos ni fechas enlazadas.
  if (/[()]/.test(raw.replace(/\(\+?\d{1,5}\)/g, '')) || /[.-]{2}/.test(raw)) return null;
  if (number.startsWith('57')) return CO.test(number.slice(2)) ? '+' + number : null;
  if (international) return '+' + number;
  if (!CO.test(number) || !/^\(?\d{3}/.test(raw)) return null;
  return '+57' + number;
}

export function contactParts(text: string): (string | MessageContact)[] {
  if (!/[@+036]/.test(text)) return [text];
  const parts: (string | MessageContact)[] = [];
  let cursor = 0;
  for (const m of text.matchAll(CANDIDATE)) {
    const [raw, email, tel] = m;
    if (!email && !tel) continue;
    const start = m.index!, end = start + raw.length;
    const left = text.slice(Math.max(0, start - 40), start);
    const right = text.slice(end, end + 2);
    if (/[\p{L}\p{N}_@/\\+%=-]$/u.test(left) || /^[\p{L}\p{N}_@/\\+%-]/u.test(right)) continue;
    let value: string;
    if (email) {
      if (/[.!#$&'*^|~]$/.test(left) || /^\.[\p{L}\p{N}_-]/u.test(right)) continue;
      const [user = '', domain = ''] = email.split('@');
      if (email.length > 254 || user.startsWith('.') || user.endsWith('.') || email.includes('..') ||
          domain.split('.').some(label => label.length > 63 || label.startsWith('-') || label.endsWith('-'))) continue;
      value = email;
    } else {
      if (LABEL.test(left) || /\d\.$/.test(left) || /^\.\d/.test(right) ||
          /^\s{0,4}(?:COP|USD|EUR|pesos)\b/iu.test(text.slice(end, end + 12))) continue;
      const normalized = phone(raw);
      if (!normalized) continue;
      value = normalized;
    }
    if (cursor < start) parts.push(text.slice(cursor, start));
    parts.push({ kind: email ? 'email' : 'phone', text: raw, value });
    cursor = end;
  }
  if (cursor < text.length || !parts.length) parts.push(text.slice(cursor));
  return parts;
}

export function contactTargets(contact: MessageContact) {
  const { value } = contact;
  if (contact.kind === 'phone') return { kind: 'phone' as const, tel: 'tel:' + value, sms: 'sms:' + value, whatsapp: 'https://wa.me/' + value.slice(1) };
  // No interpretar el alias + ni los escapes literales de la dirección como parámetros de correo.
  return { kind: 'email' as const, mailto: 'mailto:' + encodeURIComponent(value).replace('%40', '@') };
}

/** Sólo se incluye el dato elegido. Ni el remitente ni el resto del mensaje se exportan. */
export function contactCard(contact: MessageContact, name: string) {
  const label = (name.trim() || contact.value).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/[\\;,]/g, '\\$&');
  const field = contact.kind === 'phone' ? 'TEL;TYPE=VOICE:' : 'EMAIL;TYPE=INTERNET:';
  const lines = ['BEGIN:VCARD', 'VERSION:3.0', 'FN:' + label, 'N:' + label + ';;;;', field + contact.value, 'END:VCARD', ''];
  // vCard limita cada línea a 75 octetos. No partir puntos de código UTF-8.
  const encoder = new TextEncoder();
  return lines.map(line => {
    let out = '', length = 0;
    for (const character of line) {
      const bytes = encoder.encode(character).length;
      if (length + bytes > 75) { out += '\r\n '; length = 1; }
      out += character;
      length += bytes;
    }
    return out;
  }).join('\r\n');
}
