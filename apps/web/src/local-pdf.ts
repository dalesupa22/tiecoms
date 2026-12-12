/**
 * CH113: PDFs del computador en la app de escritorio («Abrir con → chaggu» o «Firmar un PDF…»).
 *
 * El archivo nunca sale del equipo: Rust lo lee (solo rutas que dio el sistema o un diálogo), la web lo muestra con
 * pdf.js, la persona firma y escribe encima, pdf-lib estampa aquí mismo y Rust guarda donde elija (src-tauri/src/local_pdf.rs).
 */
import { useSyncExternalStore } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { errorText } from './i18n.ts';
import { toast } from './menu.tsx';

export interface LocalPdf { id: string; path: string; name: string; bytes: Uint8Array }

let open: LocalPdf[] = [];
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const baseName = (p: string) => p.split(/[\\/]/).pop() || 'documento.pdf';

/** El PDF que se ve ahora (si abren varios, van uno tras otro). */
export function useLocalPdf(): LocalPdf | null {
  return useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => open[0] ?? null);
}

export function closeLocalPdf(id: string) {
  open = open.filter((p) => p.id !== id);
  emit();
}

export async function openLocalPath(path: string, replace?: string) {
  try {
    // Ya abierto: no se recarga (se perderían las marcas que lleve).
    if (!replace && open.some((p) => p.path === path)) return;
    const buf = await invoke<ArrayBuffer>('read_local_pdf', { path });
    const pdf: LocalPdf = { id: `${Date.now()}-${Math.random()}`, path, name: baseName(path), bytes: new Uint8Array(buf) };
    // Uno nuevo espera su turno detrás del que se está firmando; el recién guardado reemplaza al que se firmó.
    open = replace ? [pdf, ...open.filter((p) => p.id !== replace)] : [...open, pdf];
    if (!replace && open.length > 1) toast(`${pdf.name}: se abre al cerrar el PDF actual`);
    emit();
  } catch (e) { toast(errorText(e) || String(e)); }
}

export async function pickLocalPdf() {
  try {
    const path = await invoke<string | null>('pick_local_pdf');
    if (path) await openLocalPath(path);
  } catch (e) { toast(errorText(e) || String(e)); }
}

/** Abre el diálogo «Guardar» del sistema. null = canceló. */
export function saveLocalPdf(bytes: Uint8Array, name: string, source: string) {
  return invoke<string | null>('save_local_pdf', bytes, { headers: { 'x-name': encodeURIComponent(name), 'x-source': encodeURIComponent(source) } });
}

export function revealLocalPdf(path: string) {
  void invoke('reveal_local_pdf', { path }).catch(() => {});
}

async function drain() {
  try { for (const p of await invoke<string[]>('take_opened_pdfs')) await openLocalPath(p); } catch { /* app vieja sin el comando */ }
}

export async function initLocalPdfs() {
  await listen('chaggu:open-pdf', () => void drain());
  await drain();
}
