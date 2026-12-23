import type { Native } from './updater.ts';

/** Lo nativo (apps/desktop/src-tauri/src/actualizar.rs). */
export const native: Native = {
  check: async () => (await import('@tauri-apps/api/core')).invoke<string | null>('update_check'),
  download: async (percent: (n: number) => void) => { const { invoke, Channel } = await import('@tauri-apps/api/core'); await invoke('update_download', { progress: new Channel<number>(percent) }); },
  install: async (version: string) => (await import('@tauri-apps/api/core')).invoke<void>('update_install', { version }),
};
