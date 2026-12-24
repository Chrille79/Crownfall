const TIP_HOLD_MS = 420;
const TIP_MOVE_PX = 10;

/** Touch has no hovering, so holding a button shows its tooltip instead, also when the button is disabled. */
export function createTouchTips(tipEl: HTMLElement): void {
  let timer = 0;
  let startX = 0;
  let startY = 0;
  let shown = false;

  const hide = () => {
    window.clearTimeout(timer);
    tipEl.classList.add('hidden');
  };

  // Touch events, because disabled buttons do not reliably get pointer events
  document.addEventListener(
    'touchstart',
    (e) => {
      hide();
      shown = false;
      const target = e.target instanceof Element ? e.target.closest<HTMLElement>('button[title], .res-pill[title]') : null;
      if (!target?.title || e.touches.length > 1) return;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      timer = window.setTimeout(() => {
        shown = true;
        // Phones show only the icon of what can be built or trained
        const name = target.querySelector('.cmd-name')?.textContent;
        const cost = target.querySelector('.cmd-cost')?.textContent;
        tipEl.textContent = name ? `${name} · ${cost}\n${target.title}` : target.title;
        tipEl.classList.remove('hidden');
        const rect = target.getBoundingClientRect();
        const half = tipEl.offsetWidth / 2 + 8;
        const x = Math.max(half, Math.min(window.innerWidth - half, rect.left + rect.width / 2));
        const above = rect.top - tipEl.offsetHeight - 10;
        tipEl.style.left = `${x}px`;
        tipEl.style.top = `${above > 8 ? above : rect.bottom + 10}px`;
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

/** Buttons that take the place of the keyboard and the right mouse button. */
export interface TouchButtons {
  box: HTMLButtonElement;
  cancel: HTMLButtonElement;
  confirm: HTMLButtonElement;
}

export function getTouchButtons(): TouchButtons {
  const byId = (id: string) => document.getElementById(id) as HTMLButtonElement;
  return { box: byId('btn-box-select'), cancel: byId('btn-touch-cancel'), confirm: byId('btn-touch-confirm') };
}
