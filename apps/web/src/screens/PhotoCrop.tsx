import { useEffect, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import { errorText, t } from '../i18n.ts';
import { toast } from '../menu.tsx';
import { Modal } from '../ui.tsx';

const MAX_BYTES = 3 * 1024 * 1024;
const OUT = 512;
const VIEW = 280;
/** La portada es tres veces más ancha que alta. */
const WIDE = 3, WIDE_OUT = 1500;
/** Nítida en una pantalla de alta densidad, sin pintar de más. */
const DPR = Math.min(2, window.devicePixelRatio || 1);

/**
 * Editor de recorte (mover y zoom) con vista previa, Cancelar y Guardar. Redondo para una persona; `group`, con las
 * esquinas de la foto de un grupo: lo que ves es lo que queda.
 * Mismo patrón que las apps: el resultado es un JPEG/WebP cuadrado de 512 px (siempre < 3 MB).
 * `wide`: la portada de una empresa o una comunidad, un rectángulo de 1.500 × 500.
 * `quiet`: la foto se guarda para después (un grupo que todavía no existe), así que no avisa «Foto actualizada».
 */
export function PhotoCropDialog({ file, title, group = false, wide = false, quiet = false, onSave, onClose }: { file: File; title: string; group?: boolean; wide?: boolean; quiet?: boolean; onSave: (image: Blob) => Promise<void>; onClose: () => void }) {
  const [bmp, setBmp] = useState<ImageBitmap | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [off, setOff] = useState({ x: 0, y: 0 });
  const [busy, setBusy] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const preview = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);

  useEffect(() => {
    let alive = true;
    createImageBitmap(file).then((b) => { if (alive) setBmp(b); else b.close(); }).catch(() => setError(t('photo.invalid')));
    return () => { alive = false; };
  }, [file]);
  useEffect(() => () => bmp?.close(), [bmp]);

  // El recorte en pantalla. Escala base: la imagen lo llena por su lado más justo.
  const [vw, vh] = wide ? [Math.min(420, innerWidth - 72), Math.min(420, innerWidth - 72) / WIDE] : [VIEW, VIEW];
  const base = bmp ? Math.max(vw / bmp.width, vh / bmp.height) : 1;
  const clamp = (o: { x: number; y: number }, z = zoom) => {
    if (!bmp) return o;
    const w = bmp.width * base * z, h = bmp.height * base * z;
    const mx = Math.max(0, (w - vw) / 2), my = Math.max(0, (h - vh) / 2);
    return { x: Math.max(-mx, Math.min(mx, o.x)), y: Math.max(-my, Math.min(my, o.y)) };
  };

  const draw = (ctx: CanvasRenderingContext2D, width: number) => {
    if (!bmp) return;
    const k = width / vw, height = vh * k;
    const w = bmp.width * base * zoom * k, h = bmp.height * base * zoom * k;
    ctx.clearRect(0, 0, width, height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, (width - w) / 2 + off.x * k, (height - h) / 2 + off.y * k, w, h);
  };
  useEffect(() => {
    const c = canvas.current?.getContext('2d');
    if (c) draw(c, vw * DPR);
    const p = preview.current?.getContext('2d');
    if (p) draw(p, 72 * DPR);
  });

  const onDown = (e: RPointerEvent) => { (e.target as HTMLElement).setPointerCapture(e.pointerId); drag.current = { x: e.clientX, y: e.clientY, ox: off.x, oy: off.y }; };
  const onMove = (e: RPointerEvent) => { const d = drag.current; if (d) setOff(clamp({ x: d.ox + e.clientX - d.x, y: d.oy + e.clientY - d.y })); };
  const onUp = () => { drag.current = null; };
  const setZ = (z: number) => { setZoom(z); setOff((o) => clamp(o, z)); };

  async function save() {
    if (!bmp) return;
    setBusy(true); setError(null);
    try {
      const out = document.createElement('canvas');
      out.width = wide ? WIDE_OUT : OUT; out.height = wide ? WIDE_OUT / WIDE : OUT;
      draw(out.getContext('2d')!, out.width);
      let blob = await new Promise<Blob | null>((r) => out.toBlob(r, 'image/webp', 0.86));
      if (!blob || blob.type !== 'image/webp') blob = await new Promise<Blob | null>((r) => out.toBlob(r, 'image/jpeg', 0.88));
      if (!blob) throw new Error(t('photo.failed'));
      if (blob.size > MAX_BYTES) blob = await new Promise<Blob | null>((r) => out.toBlob(r, 'image/jpeg', 0.7)) ?? blob;
      await onSave(blob);
      if (!quiet) toast(t('photo.saved'));
      onClose();
    } catch (e) { setError(errorText(e) || t('photo.failed')); } finally { setBusy(false); }
  }

  return (
    <Modal title={title} onClose={() => !busy && onClose()}>
      {!bmp && !error && <div className="muted">{t('common.loading')}</div>}
      {bmp && (
        <>
          <div className={`crop-stage ${wide ? 'is-wide' : group ? 'is-group' : ''}`} style={{ width: vw, height: vh }} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}
            onWheel={(e) => setZ(Math.max(1, Math.min(4, zoom - e.deltaY / 400)))}>
            <canvas ref={canvas} width={vw * DPR} height={vh * DPR} />
            {!group && !wide && <div className="crop-mask" aria-hidden />}
            {wide && <span className="crop-face" aria-hidden>Logo</span>}
          </div>
          <div className="hint" style={{ textAlign: 'center' }}>{t('photo.cropHint')}{wide && ` ${t('photo.cropFace')}`}</div>
          <label className="row small" style={{ gap: 10 }}>
            <span>{t('photo.zoom')}</span>
            <input className="grow" type="range" min={1} max={4} step={0.01} value={zoom} onChange={(e) => setZ(Number(e.target.value))} aria-label={t('photo.zoom')} />
          </label>
          {!wide && <div className="row" style={{ gap: 12 }}>
            <canvas ref={preview} width={72 * DPR} height={72 * DPR} className={`crop-preview ${group ? 'is-group' : ''}`} aria-label={t('photo.preview')} />
            <span className="small muted grow">{t('photo.preview')}{file.size > MAX_BYTES ? ` · ${t('photo.compressed')}` : ''}</span>
          </div>}
        </>
      )}
      {busy && <div className="progress" role="progressbar" aria-label={t('photo.saving')}><span /></div>}
      {error && <div className="error">{error}</div>}
      <div className="modal-actions">
        <button type="button" className="btn ghost" disabled={busy} onClick={onClose}>{t('photo.cancel')}</button>
        <button type="button" className="btn primary" disabled={busy || !bmp} onClick={save}>{busy ? t('photo.saving') : t('photo.save')}</button>
      </div>
    </Modal>
  );
}

/** Una foto que no se recorta: se achica para que pese poco y se vea nítida (lado mayor, 1.600 px). */
export async function shrinkPhoto(file: Blob, max = 1600): Promise<Blob> {
  const bmp = await createImageBitmap(file).catch(() => { throw new Error(t('photo.invalid')); });
  try {
    const k = Math.min(1, max / Math.max(bmp.width, bmp.height)), out = document.createElement('canvas');
    out.width = Math.max(1, Math.round(bmp.width * k)); out.height = Math.max(1, Math.round(bmp.height * k));
    const ctx = out.getContext('2d')!; ctx.imageSmoothingQuality = 'high'; ctx.drawImage(bmp, 0, 0, out.width, out.height);
    const to = (type: string, q: number) => new Promise<Blob | null>((r) => out.toBlob(r, type, q));
    let blob = await to('image/webp', 0.84);
    if (!blob || blob.type !== 'image/webp') blob = await to('image/jpeg', 0.86);
    if (blob && blob.size > MAX_BYTES) blob = await to('image/jpeg', 0.6);
    if (!blob || blob.size > MAX_BYTES) throw new Error(t('photo.failed'));
    return blob;
  } finally { bmp.close(); }
}

/** Abre el selector de archivos y devuelve las imágenes elegidas. */
export function pickImages(): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file'; input.multiple = true; input.accept = 'image/png,image/jpeg,image/webp,image/heic,image/*';
    input.onchange = () => resolve([...input.files ?? []]);
    input.click();
  });
}

/** Abre el selector de archivos y devuelve la imagen elegida (o null). */
export function pickImage(): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/png,image/jpeg,image/webp,image/heic,image/*';
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.click();
  });
}
