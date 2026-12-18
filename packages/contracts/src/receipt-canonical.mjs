// Forma estable de chaggu-receipt-v1 antes de firmar y después de leer JSONB.
// Solo se admiten valores JSON. No se omiten campos undefined de manera implícita.
export function canonicalJson(value) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string'
      || (typeof value === 'number' && Number.isFinite(value))) return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + Array.from(value, canonicalJson).join(',') + ']';
  if (value && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    return '{' + Object.keys(value).sort().map((key) => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
  }
  throw new TypeError('El comprobante contiene un valor que no se puede representar como JSON.');
}
