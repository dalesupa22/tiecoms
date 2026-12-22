/**
 * La burbuja de gg va justo encima de la caja de escribir. Cuando la caja crece con otra línea, la burbuja sube lo mismo
 * y no tapa el texto. Va directo al elemento: pasar esto por React volvería a pintar la app en cada renglón.
 */
let lift = 0;
export const liftBubble = (px: number) => {
  if (px === lift) return;
  lift = px;
  document.querySelector<HTMLElement>('.ai-bubble')?.style.setProperty('--lift', `${px}px`);
};
/** `ref` de la burbuja: al volver a salir conserva la altura de ese momento. */
export const bubbleRef = (el: HTMLElement | null) => { el?.style.setProperty('--lift', `${lift}px`); };
