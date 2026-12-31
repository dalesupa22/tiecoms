/** Synthetic WhatsApp and object storage. No account, network or private media required. */
import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { proto, type WASocket } from 'baileys';
import { MAX_ATTACHMENT_BYTES } from '@tiecoms/contracts';
import ExcelJS from 'exceljs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { downloadPendingWaMedia } from '../src/modules/wa-media-bridge.ts';
import { msgRow, openWa, sealWa } from '../src/modules/wa-sync.ts';

const fx = vi.hoisted(() => ({
  next: vi.fn(), check: vi.fn(), finish: vi.fn(), lease: vi.fn(), visible: vi.fn(),
  download: vi.fn(), put: vi.fn(), remove: vi.fn(), reupload: vi.fn(),
}));
vi.mock('baileys', async importOriginal => ({
  ...await importOriginal<typeof import('baileys')>(), downloadMediaMessage: fx.download,
}));
vi.mock('../src/modules/mcp-wa-media-access.ts', () => ({
  nextRequestedWaMedia: fx.next, checkRequestedWaMedia: fx.check, finishRequestedWaMedia: fx.finish,
}));
vi.mock('../src/config.ts', () => ({config: { jwtSecret: 'synthetic-wa-media-test' }}));
vi.mock('../src/modules/messages.ts', () => ({}));
vi.mock('../src/modules/reactions.ts', () => ({}));
vi.mock('../src/modules/whatsapp.ts', () => ({}));
vi.mock('../src/modules/wa-lease.ts', () => ({ waLeaseQuery: fx.lease }));
vi.mock('../src/modules/wa-privacy.ts', () => ({ requireWaVisible: fx.visible, visibleWaChatSql: () => 'true' }));
vi.mock('../src/db.ts', () => ({ pool: {} }));
vi.mock('../src/access.ts', () => ({}));
vi.mock('../src/modules/issues.ts', () => ({}));
vi.mock('../src/modules/voice-providers.ts', () => ({}));
vi.mock('../src/modules/recovery-record-context.ts', () => ({}));
vi.mock('../src/storage.ts', () => ({ objectKey: (key: string) => key, putObject: fx.put, deleteObject: fx.remove }));

const account = randomUUID(), chat = '100-1@g.us', owner = 'fixture-bridge';
const key = {remoteJid: chat, id: randomUUID()};
const poll = (active = () => true) => downloadPendingWaMedia(account, {updateMediaMessage: fx.reupload} as unknown as WASocket, active, owner);
const hash = (body: Buffer) => createHash('sha256').update(body).digest();
const pdf = Buffer.from('%PDF-1.7 fixture');
function prepare(body: Buffer, message: object, k = key) {
  const row = {id: key.id, chat_jid: chat, ticket: randomUUID(), media_envelope: sealWa({key: k, message})};
  fx.next.mockResolvedValue(row);
  fx.download.mockImplementation(async () => Readable.from([body.subarray(0, 3), body.subarray(3)]));
  return row;
}

beforeEach(() => {
  vi.resetAllMocks();
  fx.check.mockResolvedValue(true);
  fx.finish.mockResolvedValue(true);
  fx.remove.mockResolvedValue(undefined);
  fx.lease.mockResolvedValue({rows: [], rowCount: 0});
});

describe('explicit WhatsApp media request in the bridge', () => {
  it('downloads a real captioned XLSX, verifies the provider bytes and never requests reupload', async () => {
    const book = new ExcelJS.Workbook();
    book.addWorksheet('Grados').addRow(['folio', 'registro']);
    const body = Buffer.from(await book.xlsx.writeBuffer());
    const row = prepare(body, {documentWithCaptionMessage: {message: {documentMessage: {
      directPath: '/fixture', fileName: 'Grados.xlsx', fileLength: {low: body.length, high: 0},
      fileSha256: hash(body), mimetype: 'application/octet-stream',
    }}}});
    expect(Buffer.isBuffer(openWa(row.media_envelope).message.documentWithCaptionMessage.message.documentMessage.fileSha256)).toBe(true);
    expect(await poll()).toBe(1);
    expect(fx.next).toHaveBeenCalledExactlyOnceWith(account, owner);
    expect(fx.check).toHaveBeenCalledTimes(2);
    expect(fx.check).toHaveBeenCalledWith(account, row, owner);
    expect(fx.lease).not.toHaveBeenCalled();
    expect(fx.download).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({key}), 'stream', expect.anything(), undefined);
    expect(fx.reupload).not.toHaveBeenCalled();
    const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    expect(fx.put).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('wa-originals/' + account + '/'), body, mime);
    expect(fx.finish).toHaveBeenCalledExactlyOnceWith(account, row, expect.objectContaining({
      kind: 'file', name: 'Grados.xlsx', contentType: mime, sizeBytes: body.length, sha256: hash(body).toString('hex'),
    }), owner);
  });

  it.each(['documentMessage', 'audioMessage', 'videoMessage', 'imageMessage', 'stickerMessage'])(
    'downloads persistent %s as opaque bytes for unknown formats', async kind => {
      const body = Buffer.from('synthetic unrecognized binary data');
      prepare(body, {[kind]: {fileSha256: hash(body).toString('base64'), mimetype: 'text/html'}});
      await poll();
      expect(fx.put).toHaveBeenCalledExactlyOnceWith(expect.any(String), body, 'application/octet-stream');
      expect(fx.finish.mock.calls[0]?.[2]).toMatchObject({kind: 'file', sha256: hash(body).toString('hex')});
    });

  it('accepts base64 SHA-256 and string file length from a protobuf round trip', async () => {
    const row = prepare(pdf, {});
    row.media_envelope = sealWa(proto.WebMessageInfo.fromObject({
      key, message: {documentMessage: {fileSha256: hash(pdf), fileLength: pdf.length, fileName: 'acta.pdf'}},
    }));
    expect(openWa(row.media_envelope).message.documentMessage).toMatchObject({
      fileSha256: hash(pdf).toString('base64'), fileLength: String(pdf.length),
    });
    await poll();
    expect(fx.put).toHaveBeenCalledExactlyOnceWith(expect.any(String), pdf, 'application/pdf');
  });

  it('ingests and downloads a video note as a video, including byte-array integrity metadata', async () => {
    const body = Buffer.from('....ftypisom....');
    const message = {ptvMessage: {fileSha256: new Uint8Array(hash(body)), seconds: 2, directPath: '/video'}};
    const row = prepare(body, message);
    const session = {id: account, userId: randomUUID(), kind: 'personal' as const, me: '1@s.whatsapp.net',
      pairPhone: null, sock: null, stopping: false, retries: 0, registered: true, notifyTimer: null};
    const stored = msgRow(session, {key, message, messageTimestamp: 1})!;
    expect(stored).toMatchObject({kind: 'video', mediaState: 'pending'});
    row.media_envelope = stored.mediaEnvelope!;
    await poll();
    expect(fx.finish.mock.calls[0]?.[2]).toMatchObject({contentType: 'video/mp4', durationMs: 2000});
    expect(msgRow(session, {key, message, ephemeralDuration: 60})?.mediaState).toBe('restricted');
    expect(msgRow(session, {key, message, ephemeralStartTimestamp: 1})?.mediaState).toBe('restricted');
    expect(msgRow(session, {key, message: {ptvMessage: {viewOnce: true}}})?.mediaState).toBe('restricted');
    expect(msgRow(session, {key, message: {documentMessage: {contextInfo: {expiration: 30}}}})?.mediaState).toBe('restricted');
  });

  it('retains recognized audio and duration checks on voice notes', async () => {
    const audio = Buffer.from('OggS....');
    prepare(audio, {audioMessage: {ptt: true, seconds: 5}});
    await poll();
    expect(fx.finish.mock.calls[0]?.[2]).toMatchObject({kind: 'voice', contentType: 'audio/ogg', durationMs: 5000});
    prepare(audio, {audioMessage: {ptt: true, seconds: 9999}});
    await poll();
    prepare(pdf, {audioMessage: {ptt: true, seconds: 1}});
    await poll();
    expect(fx.put).toHaveBeenCalledTimes(1);
    expect(fx.finish.mock.calls.slice(1).map(call => call[2])).toEqual([null, null]);
  });

  it('retains PDF detection, strips path characters and never trusts an active MIME type', async () => {
    prepare(pdf, {documentMessage: {fileName: '../acta.pdf', mimetype: 'text/html'}});
    await poll();
    expect(fx.finish.mock.calls[0]?.[2]).toMatchObject({contentType: 'application/pdf', name: '_acta.pdf'});
    const body = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>');
    prepare(body, {documentMessage: {fileName: 'logo.svg', mimetype: 'image/svg+xml'}});
    await poll();
    expect(fx.put).toHaveBeenLastCalledWith(expect.any(String), body, 'application/octet-stream');
  });

  it.each([
    {viewOnceMessage: {message: {imageMessage: {}}}},
    {viewOnceMessageV2Extension: {message: {videoMessage: {}}}},
    {ephemeralMessage: {message: {documentMessage: {}}}},
    {documentMessage: {viewOnce: true}},
    {documentMessage: {contextInfo: {expiration: 60}}},
    {documentMessage: {contextInfo: {ephemeralExpiration: 120}}},
    {documentMessage: {fileLength: MAX_ATTACHMENT_BYTES + 1}},
    {documentMessage: {fileLength: {high: 1, low: 5}}},
  ])('rejects restricted or oversized envelopes before a provider read %#', async message => {
    const row = prepare(pdf, message);
    await poll();
    expect(fx.download).not.toHaveBeenCalled();
    expect(fx.put).not.toHaveBeenCalled();
    expect(fx.finish).toHaveBeenCalledExactlyOnceWith(account, row, null, owner);
  });

  it('rejects mismatched group and message identities', async () => {
    prepare(pdf, {documentMessage: {}}, {...key, remoteJid: '200-2@g.us'});
    await poll();
    prepare(pdf, {documentMessage: {}}, {...key, id: randomUUID()});
    await poll();
    expect(fx.download).not.toHaveBeenCalled();
    expect(fx.put).not.toHaveBeenCalled();
  });

  it.each([{fileLength: pdf.length + 1}, {fileSha256: Buffer.alloc(32)}])('rejects a partial or corrupt download %#', async info => {
    const row = prepare(pdf, {documentMessage: info});
    await poll();
    expect(fx.download).toHaveBeenCalledTimes(1);
    expect(fx.put).not.toHaveBeenCalled();
    expect(fx.finish).toHaveBeenCalledExactlyOnceWith(account, row, null, owner);
  });

  it('caps actual bytes even when the envelope omits its length', async () => {
    prepare(Buffer.alloc(1), {documentMessage: {}});
    const chunk = Buffer.alloc(1024 * 1024);
    fx.download.mockResolvedValue(Readable.from(Array(MAX_ATTACHMENT_BYTES / chunk.length + 1).fill(chunk)));
    await poll();
    expect(fx.put).not.toHaveBeenCalled();
    expect(fx.finish.mock.calls[0]?.[2]).toBeNull();
  });

  it('stops on revocation before either network boundary and discards a lost upload', async () => {
    prepare(pdf, {documentMessage: {}});
    fx.check.mockResolvedValueOnce(false);
    expect(await poll()).toBe(0);
    expect(fx.download).not.toHaveBeenCalled();
    fx.check.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect(await poll()).toBe(0);
    expect(fx.put).not.toHaveBeenCalled();
    expect(fx.finish).not.toHaveBeenCalled();
    fx.finish.mockResolvedValueOnce(false);
    await poll();
    expect(fx.remove).toHaveBeenCalledExactlyOnceWith(fx.put.mock.calls[0]?.[0]);
    expect(fx.lease).not.toHaveBeenCalled();
  });

  it('keeps the ordinary queue and its lease and visibility checks separate', async () => {
    const row = prepare(pdf, {documentMessage: {}});
    fx.next.mockResolvedValue(null);
    fx.lease.mockResolvedValueOnce({rows: [row], rowCount: 1}).mockResolvedValueOnce({rowCount: 1});
    expect(await poll()).toBe(1);
    expect(fx.visible).toHaveBeenCalledWith(expect.anything(), account, chat);
    expect(fx.lease).toHaveBeenCalledWith(account, owner, expect.stringContaining('wa_chat_visible'), expect.anything());
    expect(fx.check).not.toHaveBeenCalled();
    expect(fx.finish).not.toHaveBeenCalled();
    expect(fx.download.mock.calls[0]?.[3]?.reuploadRequest).toBeTypeOf('function');
  });
});
