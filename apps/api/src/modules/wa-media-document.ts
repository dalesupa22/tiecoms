import { MAX_ATTACHMENT_BYTES } from '@tiecoms/contracts';

// Check the original before Baileys normalizes away the wrappers. This also
// protects old envelopes that may have been indexed before a policy change.
export function temporaryWaMedia(envelope: { message?: unknown; ephemeralDuration?: number | null; ephemeralStartTimestamp?: unknown }) {
  const start = envelope.ephemeralStartTimestamp;
  const started = start && typeof start === 'object' && 'low' in start && 'high' in start
    ? Number(start.low) !== 0 || Number(start.high) !== 0 : Number(start) > 0;
  return Number(envelope.ephemeralDuration) > 0 || started || temporaryNode(envelope.message);
}

function temporaryNode(value: unknown, depth = 0): boolean {
  if (!value || typeof value !== 'object' || value instanceof Uint8Array) return false;
  if (depth > 16) return true;
  return Object.entries(value).some(([key, child]) =>
    ((key.startsWith('viewOnceMessage') || key === 'ephemeralMessage') && !!child)
    || (key === 'viewOnce' && child === true)
    || ((key === 'ephemeralExpiration' || key === 'expiration') && Number(child) > 0)
    || temporaryNode(child, depth + 1));
}

// A serialized protobuf uint64 may arrive as a {low, high} pair. Even its
// low word must fit the attachment limit; never truncate a nonzero high word.
export function declaredSize(value: unknown) {
  const n = value && typeof value === 'object' && 'high' in value && 'low' in value
    ? (value.high === 0 ? Number(value.low) : NaN) : Number(value ?? 0);
  if (!Number.isSafeInteger(n) || n < 0 || n > MAX_ATTACHMENT_BYTES) throw new Error('size');
  return n;
}

export function documentType(body: Buffer) {
  // This labels a download, not a parser. Never serve a sender-provided
  // MIME type (notably HTML or SVG) or unpack ZIP entries on the bridge.
  if (body.length >= 4 && body.readUInt32LE(0) === 0x04034b50
      && body.includes('[Content_Types].xml') && body.includes('xl/workbook.xml')
      && !body.includes('vbaProject.bin')) {
    return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  }
  return 'application/octet-stream';
}

// Through Baileys BufferJSON, binary SHA-256 fields revive as Buffer.
// A protobuf serialized through toJSON may instead carry a base64 string.
export function checkWaDigest(hash: Buffer, expected: unknown) {
  if (expected == null) return;
  const bytes = typeof expected === 'string' ? Buffer.from(expected, 'base64') : expected;
  if (!(bytes instanceof Uint8Array) || !hash.equals(bytes)) throw new Error('integrity');
}
