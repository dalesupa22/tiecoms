/**
 * CH113: estampar un PDF en el propio equipo (escritorio), con la misma geometría que el servidor
 * (apps/api/src/modules/signatures.ts): las marcas son proporciones de la página tal como se ve, con /Rotate aplicado.
 * Además de firmas y texto, aquí van las marcas de edición: ✓, ✗, tapar (rectángulo blanco) y resaltar.
 */
import { BlendMode, LineCapStyle, PDFDocument, StandardFonts, degrees, rgb, type PDFImage, type PDFPage } from 'pdf-lib';

export type StampKind = 'signature' | 'initials' | 'date' | 'text' | 'check' | 'cross' | 'whiteout' | 'highlight';
export interface StampMark { kind: StampKind; page: number; x: number; y: number; w: number; h: number; text?: string; image?: Uint8Array }
export interface StampOptions {
  /** Páginas (desde 1) que se quitan del resultado. */
  deletePages?: number[];
  /** Línea gris bajo cada firma; null = sin sello. */
  caption?: string | null;
}

interface CropBox { x: number; y: number; width: number; height: number }
const displaySize = (box: CropBox, rotation: number) => (rotation % 180 === 0 ? { w: box.width, h: box.height } : { w: box.height, h: box.width });
const normRotation = (angle: number) => (((Math.round(angle / 90) * 90) % 360) + 360) % 360;
/** Punto de la página vista (origen arriba a la izquierda) → espacio del PDF (origen abajo a la izquierda, sin girar). */
export function displayToPdf(box: CropBox, rotation: number, dx: number, dy: number) {
  const { x, y, width: W, height: H } = box;
  switch (rotation) {
    case 90: return { x: x + dy, y: y + dx };
    case 180: return { x: x + W - dx, y: y + dy };
    case 270: return { x: x + W - dy, y: y + H - dx };
    default: return { x: x + dx, y: y + H - dy };
  }
}

const WIN_ANSI_EXTRA = new Set('€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ');
const LOOKALIKE: Record<string, string> = { Ł: 'L', ł: 'l', Đ: 'D', đ: 'd', ı: 'i', Ħ: 'H', ħ: 'h', '‐': '-', '‑': '-', '−': '-' };
/** Solo caracteres que Helvetica estándar sabe escribir (igual que el servidor). */
export function winAnsi(text: string) {
  let out = '';
  for (const ch of text.normalize('NFC').replace(/[\r\n\t]+/g, ' ')) {
    const c = ch.codePointAt(0)!;
    if ((c >= 0x20 && c <= 0x7e) || (c >= 0xa0 && c <= 0xff) || WIN_ANSI_EXTRA.has(ch)) { out += ch; continue; }
    const base = LOOKALIKE[ch] ?? ch.normalize('NFD').replace(/[̀-ͯ]/g, '');
    const b = base.codePointAt(0) ?? 0;
    out += base.length === 1 && ((b >= 0x20 && b <= 0x7e) || (b >= 0xa0 && b <= 0xff)) ? base : '?';
  }
  return out;
}

const latin1 = (b: Uint8Array) => new TextDecoder('latin1').decode(b);
export const pdfHasDigitalSignature = (b: Uint8Array) => { const s = latin1(b); return s.includes('/ByteRange') && /\/(Type\s*\/Sig|SubFilter)\b/.test(s); };
export const pdfIsEncrypted = (b: Uint8Array) => /\/Encrypt\s+\d+\s+\d+\s+R|\/Encrypt\s*<</.test(latin1(b));

const INK = rgb(0.06, 0.07, 0.12);

export async function stampLocalPdf(source: Uint8Array, marks: StampMark[], o: StampOptions = {}): Promise<Uint8Array> {
  const doc = await PDFDocument.load(source, { updateMetadata: false });
  const pages = doc.getPages();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const images = new Map<Uint8Array, PDFImage>();
  const remove = new Set(o.deletePages ?? []);
  if (remove.size >= pages.length) throw new Error('No se pueden quitar todas las páginas');

  for (const m of marks) {
    if (remove.has(m.page)) continue;
    const page = pages[m.page - 1];
    if (!page) continue;
    const rotation = normRotation(page.getRotation().angle);
    const box = page.getCropBox();
    const { w: DW, h: DH } = displaySize(box, rotation);
    const bx = m.x * DW, by = m.y * DH, bw = m.w * DW, bh = m.h * DH;
    const at = (dx: number, dy: number) => displayToPdf(box, rotation, dx, dy);
    const line = (x1: number, y1: number, x2: number, y2: number, thickness: number) =>
      page.drawLine({ start: at(x1, y1), end: at(x2, y2), thickness, color: INK, lineCap: LineCapStyle.Round });

    switch (m.kind) {
      case 'signature': case 'initials': {
        if (!m.image) break;
        let img = images.get(m.image);
        if (!img) { img = await doc.embedPng(m.image); images.set(m.image, img); }
        page.drawImage(img, { ...at(bx, by + bh), width: bw, height: bh, rotate: degrees(rotation) });
        if (o.caption) drawCaption(page, font, winAnsi(o.caption), box, rotation, DW, DH, bx, by, bw, bh);
        break;
      }
      case 'date': case 'text': {
        const text = winAnsi(m.text ?? '');
        if (!text.trim()) break;
        const size = Math.max(4, Math.min(bh * 0.78, bw / Math.max(1e-6, font.widthOfTextAtSize(text, 1))));
        const baseline = by + bh / 2 + size * 0.36;
        page.drawText(text, { ...at(bx, baseline), size, font, color: INK, rotate: degrees(rotation) });
        break;
      }
      // Mismo dibujo que el SVG de la vista (caja de 24×24, trazo 3).
      case 'check': {
        const k = Math.min(bw, bh) / 8;
        line(bx + bw * 4 / 24, by + bh * 13 / 24, bx + bw * 10 / 24, by + bh * 19 / 24, k);
        line(bx + bw * 10 / 24, by + bh * 19 / 24, bx + bw * 20 / 24, by + bh * 5 / 24, k);
        break;
      }
      case 'cross': {
        const k = Math.min(bw, bh) / 8;
        line(bx + bw * 5 / 24, by + bh * 5 / 24, bx + bw * 19 / 24, by + bh * 19 / 24, k);
        line(bx + bw * 19 / 24, by + bh * 5 / 24, bx + bw * 5 / 24, by + bh * 19 / 24, k);
        break;
      }
      case 'whiteout':
        page.drawRectangle({ ...at(bx, by + bh), width: bw, height: bh, color: rgb(1, 1, 1), rotate: degrees(rotation) });
        break;
      case 'highlight':
        page.drawRectangle({ ...at(bx, by + bh), width: bw, height: bh, color: rgb(1, 0.87, 0.1), opacity: 0.45, blendMode: BlendMode.Multiply, rotate: degrees(rotation) });
        break;
    }
  }
  for (const n of [...remove].sort((a, b) => b - a)) if (n >= 1 && n <= pages.length) doc.removePage(n - 1);
  return doc.save();
}

function drawCaption(page: PDFPage, font: Awaited<ReturnType<PDFDocument['embedFont']>>, text: string, box: CropBox, rotation: number, DW: number, DH: number, bx: number, by: number, bw: number, bh: number) {
  let size = Math.max(4, Math.min(6.5, bh * 0.14));
  const room = Math.max(bw, Math.min(DW - 8, 180));
  size = Math.max(3.5, Math.min(size, room / font.widthOfTextAtSize(text, 1)));
  const width = font.widthOfTextAtSize(text, size);
  const left = Math.max(4, Math.min(bx, DW - 4 - width));
  let baseline = by + bh + size * 1.05;
  if (baseline > DH - 2) baseline = Math.max(size + 2, by - size * 0.4);
  page.drawText(text, { ...displayToPdf(box, rotation, left, baseline), size, font, color: rgb(0.38, 0.4, 0.46), rotate: degrees(rotation) });
}
