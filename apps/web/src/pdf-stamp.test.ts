import { describe, expect, it } from 'vitest';
import { PDFDocument, degrees } from 'pdf-lib';
import { displayToPdf, pdfHasDigitalSignature, pdfIsEncrypted, stampLocalPdf, winAnsi } from './pdf-stamp.ts';

// PNG 1×1 transparente.
const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));

async function sample(pages = 3) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([612, 792]);
  doc.getPages()[1]?.setRotation(degrees(90));
  return doc.save();
}

describe('stampLocalPdf (CH113)', () => {
  it('estampa todas las marcas y quita páginas', async () => {
    const src = await sample();
    const out = await stampLocalPdf(src, [
      { kind: 'signature', page: 1, x: 0.1, y: 0.8, w: 0.3, h: 0.05, image: PNG },
      { kind: 'text', page: 1, x: 0.1, y: 0.1, w: 0.4, h: 0.03, text: 'Daniel Núñez · CC 123' },
      { kind: 'date', page: 2, x: 0.5, y: 0.5, w: 0.2, h: 0.03, text: '07/12/2026' },
      { kind: 'check', page: 2, x: 0.1, y: 0.1, w: 0.03, h: 0.03 },
      { kind: 'cross', page: 1, x: 0.2, y: 0.2, w: 0.03, h: 0.03 },
      { kind: 'whiteout', page: 1, x: 0.3, y: 0.3, w: 0.2, h: 0.05 },
      { kind: 'highlight', page: 1, x: 0.3, y: 0.4, w: 0.2, h: 0.02 },
      { kind: 'text', page: 3, x: 0.1, y: 0.1, w: 0.2, h: 0.03, text: 'se va con la página' },
    ], { deletePages: [3], caption: 'Firmado electrónicamente por Prueba · hoy' });
    const doc = await PDFDocument.load(out);
    expect(doc.getPageCount()).toBe(2);
    expect(new TextDecoder('latin1').decode(out.slice(0, 5))).toBe('%PDF-');
    expect(out.length).toBeGreaterThan(src.length);
  });

  it('no deja quitar todas las páginas', async () => {
    await expect(stampLocalPdf(await sample(1), [], { deletePages: [1] })).rejects.toThrow();
  });

  it('misma geometría que el servidor', () => {
    const box = { x: 0, y: 0, width: 612, height: 792 };
    expect(displayToPdf(box, 0, 10, 20)).toEqual({ x: 10, y: 772 });
    expect(displayToPdf(box, 90, 10, 20)).toEqual({ x: 20, y: 10 });
    expect(winAnsi('Ñandú ✓ ł')).toBe('Ñandú ? l');
  });

  it('detecta firmas digitales y cifrado', () => {
    const enc = new TextEncoder();
    expect(pdfHasDigitalSignature(enc.encode('%PDF-1.7 /ByteRange [0 1 2 3] /Type /Sig'))).toBe(true);
    expect(pdfHasDigitalSignature(enc.encode('%PDF-1.7 nada'))).toBe(false);
    expect(pdfIsEncrypted(enc.encode('trailer << /Encrypt 5 0 R >>'))).toBe(true);
  });
});
