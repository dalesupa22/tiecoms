/**
 * Avisos que la web no muestra en el chat: los de tareas (van en «Actividad» y en Tareas) y el de abrir un hilo (lo dice la tirita de
 * su mensaje). Si se contaran como mensajes nuevos, la lista diría 5 y al entrar habría 3. El servidor manda los pendientes en
 * `quietSeqs` (bootstrap.ts usa estas mismas dos claves).
 */
const QUIET = /^\{"k":"(?:issue\.|derived\.from")/;
export const isQuietNotice = (m: { kind: string; body: string }) => m.kind === 'system' && QUIET.test(m.body);
/** Lo mismo con lo que trae la lista: el último mensaje, recortado y sin decir de qué clase es. */
export const isQuietPreview = (preview: string | null | undefined) => !!preview && QUIET.test(preview);
