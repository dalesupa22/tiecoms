/** Las ventanas con algo escrito sin guardar (las anota unsaved.ts). Aparte y sin textos: también lo usa el enrutador. */
export const pending = new Set<object>();
/** Hay una abierta: quien cambie de pantalla la deja encima. */
export const unsaved = () => pending.size > 0;
/** Lo que no estorba para cambiar de pantalla, pero se perdería si la app se cierra: archivos sin enviar, una nota de voz a medias (unsaved.ts). */
export const loose = new Set<object>();
/** Lo mismo, para lo que vive en la memoria de un módulo aunque su pantalla ya no esté: cada uno dice si tiene algo. */
export const holding = new Set<() => boolean>();
/** Una llamada: sonando, marcando, contestando o en curso (call.ts, Call.tsx). */
export const calling = new Set<string>();
