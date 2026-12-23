const STORAGE_KEY = 'crownfall-settings';

/**
 * Keeps settings between visits. Call it once their listeners are in place: whatever was changed the
 * last time is changed again in the same way, through the listeners.
 */
export function rememberInputs(ids: string[]): void {
  let saved: Record<string, unknown> = {};
  try {
    saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') ?? {};
  } catch {
    // Start from the defaults
  }
  for (const id of ids) {
    const input = document.getElementById(id) as HTMLInputElement; // Or a select
    const isCheckbox = input.type === 'checkbox';
    const event = isCheckbox ? 'change' : 'input';
    const value = saved[id];
    if (isCheckbox && typeof value === 'boolean' && value !== input.checked) {
      input.checked = value;
      input.dispatchEvent(new Event(event));
    } else if (!isCheckbox && typeof value === 'string' && value !== input.value) {
      input.value = value;
      input.dispatchEvent(new Event(event));
    }
    input.addEventListener(event, () => {
      saved[id] = isCheckbox ? input.checked : input.value;
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
      } catch {
        // The setting then lasts until the page is closed
      }
    });
  }
}
