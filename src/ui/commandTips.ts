const TIP_HOLD_MS = 420;
const TIP_MOVE_PX = 10;

/**
 * Tooltips for the command card, whose buttons are only icons: name, price and what it does. A mouse shows
 * them at once. Touch has no hovering, so there holding a button does, for every button that has a title.
 */
export function createCommandTips(tipEl: HTMLElement, card: HTMLElement): void {
  let timer = 0;
  let startX = 0;
  let startY = 0;
  let shown = false;

  const show = (target: HTMLElement) => {
    const name = target.querySelector('.cmd-name')?.textContent;
    const cost = target.querySelector('.cmd-cost')?.textContent;
    const text = target.dataset.tip ?? target.title;
    tipEl.textContent = name ? `${name} · ${cost}\n${text}` : text;
    tipEl.classList.remove('hidden');
    const rect = target.getBoundingClientRect();
    const half = tipEl.offsetWidth / 2 + 8;
    const x = Math.max(half, Math.min(window.innerWidth - half, rect.left + rect.width / 2));
    const above = rect.top - tipEl.offsetHeight - 10;
    tipEl.style.left = `${x}px`;
    tipEl.style.top = `${above > 8 ? above : rect.bottom + 10}px`;
  };

  let hovered: HTMLElement | null = null;
  const hide = () => {
    hovered = null;
    window.clearTimeout(timer);
    tipEl.classList.add('hidden');
  };

  // By position, because disabled buttons get no mouse events. A hidden button has no size
  card.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse') return;
    const over = [...card.querySelectorAll<HTMLElement>('[data-tip]')].find((btn) => {
      const { left, right, top, bottom } = btn.getBoundingClientRect();
      return e.clientX >= left && e.clientX < right && e.clientY >= top && e.clientY < bottom;
    });
    if (over === hovered) return;
    hide();
    if (!over) return;
    hovered = over;
    show(over);
  });
  card.addEventListener('pointerleave', hide);
  // The card may change under the pointer
  card.addEventListener('click', hide);
  window.addEventListener('keydown', hide);

  // Touch events, because disabled buttons do not reliably get pointer events
  document.addEventListener(
    'touchstart',
    (e) => {
      hide();
      shown = false;
      const target = e.target instanceof Element ? e.target.closest<HTMLElement>('button[title], [data-tip], .res-pill[title]') : null;
      if (!target || e.touches.length > 1) return;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      timer = window.setTimeout(() => {
        shown = true;
        show(target);
      }, TIP_HOLD_MS);
    },
    { passive: true, capture: true }
  );
  document.addEventListener(
    'touchmove',
    (e) => {
      if (Math.hypot(e.touches[0].clientX - startX, e.touches[0].clientY - startY) > TIP_MOVE_PX) hide();
    },
    { passive: true, capture: true }
  );
  // Reading about a button must not press it as well
  document.addEventListener(
    'touchend',
    (e) => {
      hide();
      if (shown && e.cancelable) e.preventDefault();
    },
    { passive: false, capture: true }
  );
  document.addEventListener('touchcancel', hide, { passive: true, capture: true });
}
