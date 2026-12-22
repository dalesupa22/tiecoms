import { client } from './app-client.ts';

/** Adelanta un chat (mouse quieto sobre su fila, o el dedo que ya la tocó): cuando llega el clic, sus mensajes ya están. */
export function warmChat(id: string) {
  const local = client.getState().conversations[id];
  if (!local?.loaded && !local?.loading) void client.openConversation(id).catch(() => {});
}

/** Las escuchas para una lista entera: buscan la fila (data-chat) que está debajo. Un repaso rápido no pide nada. */
let resting: ReturnType<typeof setTimeout> | undefined;
let over: string | undefined;
const rowId = (target: EventTarget | null) => (target instanceof Element ? target.closest<HTMLElement>('[data-chat]')?.dataset.chat : undefined);
export const warmRows = {
  onPointerOver: (e: { target: EventTarget; pointerType: string }) => {
    if (e.pointerType !== 'mouse') return;
    const id = rowId(e.target);
    if (id === over) return;
    over = id; clearTimeout(resting);
    if (id) resting = setTimeout(() => warmChat(id), 80);
  },
  onPointerLeave: () => { over = undefined; clearTimeout(resting); },
  onPointerDown: (e: { target: EventTarget }) => { const id = rowId(e.target); if (id) warmChat(id); },
};
