// Página de la copia de prueba: usa el código de la web (updater.ts y updater-native.ts) y anota cada paso en actualizar-windows.mjs.
import { getVersion } from '@tauri-apps/api/app';
import { invoke } from '@tauri-apps/api/core';
import { createUpdater, desktopCode } from '../../web/src/updater.ts';
import { native } from '../../web/src/updater-native.ts';

const nota = (m: string) => fetch(`http://127.0.0.1:8766/nota?m=${encodeURIComponent(m)}`).catch(() => {});
const contando = <T,>(que: string, p: Promise<T>) => p.catch(async (e) => { await nota(`FALLA al ${que}: ${e}`); throw e; });

void (async () => {
  const v = await getVersion();
  await nota(`abre la ${v}`);
  await invoke('plugin:updater|check').then(() => nota('FALLA: la web pudo llamar al plugin'), () => {});
  await native.install('0.3.91').then(() => nota('FALLA: instaló sin haber bajado'), () => {});
  let last = '';
  const u = createUpdater({
    // Lo que diría /app-version: hay una más nueva que la vieja.
    published: async () => (desktopCode(v) < desktopCode('0.3.91') ? { version: '0.3.91', url: '' } : null),
    native: { check: () => contando('buscar', native.check()), download: (p) => contando('bajar', native.download(p)), install: (x) => contando('instalar', native.install(x)) },
    busy: async () => null, ask: async () => true, say: (why) => void nota(`FALLA: ${why}`), show: (s) => { if (s.at !== last) { last = s.at; void nota(`paso: ${s.at}`); } },
  });
  await u.look();
  await u.go();
  await nota(`fin de la ${v}`);
})();
