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
