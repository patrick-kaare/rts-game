export interface ConfirmOptions {
  title: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  /** Style the confirm button as a destructive action. */
  danger?: boolean;
}

/** In-game replacement for window.confirm. Resolves true on confirm, false on cancel/Escape/backdrop click. */
export function confirmDialog(opts: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    const box = document.createElement('div');
    box.className = 'modal';
    box.setAttribute('role', 'alertdialog');
    box.setAttribute('aria-modal', 'true');

    const title = document.createElement('h2');
    title.textContent = opts.title;
    const message = document.createElement('p');
    message.textContent = opts.message;

    const buttons = document.createElement('div');
    buttons.className = 'modal-buttons';
    const cancel = document.createElement('button');
    cancel.className = 'secondary';
    cancel.textContent = opts.cancelText ?? 'Cancel';
    const ok = document.createElement('button');
    ok.className = opts.danger ? 'danger' : '';
    ok.textContent = opts.confirmText ?? 'OK';
    buttons.append(cancel, ok);
    box.append(title, message, buttons);
    backdrop.append(box);

    let closed = false;
    const close = (result: boolean) => {
      if (closed) return;
      closed = true;
      window.removeEventListener('keydown', onKey, true);
      resolve(result);
      // Fade out, then drop it. Fall back to a timer if animations are off.
      backdrop.classList.add('closing');
      backdrop.addEventListener('animationend', () => backdrop.remove(), { once: true });
      setTimeout(() => backdrop.remove(), 250);
    };
    // Capture phase: keep game hotkeys (WASD, etc.) from firing while the dialog is open.
    const onKey = (ev: KeyboardEvent) => {
      ev.stopPropagation();
      if (ev.key === 'Escape') {
        ev.preventDefault();
        close(false);
      } else if (ev.key === 'Tab') {
        ev.preventDefault();
        (document.activeElement === ok ? cancel : ok).focus();
      } else if (ev.key === 'Enter' && document.activeElement !== cancel) {
        ev.preventDefault();
        close(true);
      }
    };
    window.addEventListener('keydown', onKey, true);
    cancel.addEventListener('click', () => close(false));
    ok.addEventListener('click', () => close(true));
    backdrop.addEventListener('mousedown', (ev) => {
      if (ev.target === backdrop) close(false);
    });

    document.body.append(backdrop);
    // Default to the safe choice for destructive actions.
    (opts.danger ? cancel : ok).focus();
  });
}
