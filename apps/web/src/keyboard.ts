/**
 * iPhone y iPad: el teclado no achica la página, la empuja hacia arriba, y el encabezado del chat se pierde.
 * Mientras se escribe en la caja de un chat la app se achica al espacio que queda (como ya hace Android con
 * `interactive-widget`). En un diálogo no se toca nada: ahí conviene que Safari acerque el campo.
 */
export function installKeyboardFit() {
  const vv = window.visualViewport;
  const ios = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (!vv || !ios) return;
  const root = document.documentElement;
  const fit = () => {
    if (vv.scale > 1.01) return;
    const hidden = Math.round(root.clientHeight - vv.height);
    const open = hidden > 120 && !!document.activeElement?.closest('.composer');
    if (open !== root.classList.contains('kb-open') || (open && root.style.getPropertyValue('--kb') !== `${hidden}px`)) {
      // El mensaje que estaba junto a la caja sigue ahí al subir o bajar el teclado.
      const lists = [...document.querySelectorAll<HTMLElement>('.msgs')].map((el) => [el, el.scrollHeight - el.clientHeight - el.scrollTop] as const);
      root.classList.toggle('kb-open', open);
      if (open) root.style.setProperty('--kb', `${hidden}px`); else root.style.removeProperty('--kb');
      for (const [el, below] of lists) el.scrollTop = el.scrollHeight - el.clientHeight - below;
    }
    if (open && (window.scrollY || vv.offsetTop)) window.scrollTo(0, 0);
  };
  vv.addEventListener('resize', fit);
  vv.addEventListener('scroll', fit);
  document.addEventListener('focusin', () => requestAnimationFrame(fit));
}
