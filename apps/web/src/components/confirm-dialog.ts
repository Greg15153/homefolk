import { html, type TemplateResult } from 'lit';
import { LightElement } from './light-element.js';

export interface ConfirmOptions {
  heading: string;
  message: string;
  confirmLabel: string;
  danger?: boolean;
}

export class ConfirmDialog extends LightElement {
  static override properties = { options: { state: true } };

  declare options: ConfirmOptions;
  private resolver: ((confirmed: boolean) => void) | null = null;

  constructor() {
    super();
    this.options = { heading: '', message: '', confirmLabel: 'Confirm' };
  }

  confirm(options: ConfirmOptions): Promise<boolean> {
    this.resolver?.(false);
    this.options = options;
    return new Promise((resolve) => {
      this.resolver = resolve;
      void this.updateComplete.then(() => {
        const dialog = this.querySelector('dialog');
        if (!dialog) return;
        dialog.returnValue = '';
        dialog.showModal();
      });
    });
  }

  protected override render(): TemplateResult {
    const { heading, message, confirmLabel, danger } = this.options;
    return html`<dialog class="confirm-dialog" aria-labelledby="confirm-dialog-title" aria-describedby="confirm-dialog-message" @close=${this.handleClose}>
      <form method="dialog">
        <div class="dialog-heading"><div><p class="eyebrow">PLEASE CONFIRM</p><h2 id="confirm-dialog-title">${heading}</h2></div></div>
        <p id="confirm-dialog-message" class="confirm-message">${message}</p>
        <div class="confirm-actions">
          <button type="submit" value="cancel" class="secondary confirm-cancel" autofocus>Cancel</button>
          <button type="submit" value="confirm" class="primary confirm-accept ${danger ? 'is-danger' : ''}">${confirmLabel}</button>
        </div>
      </form>
    </dialog>`;
  }

  private readonly handleClose = (event: Event): void => {
    const confirmed = (event.currentTarget as HTMLDialogElement).returnValue === 'confirm';
    this.resolver?.(confirmed);
    this.resolver = null;
  };
}

customElements.define('confirm-dialog', ConfirmDialog);

export function confirmAction(options: ConfirmOptions): Promise<boolean> {
  const dialog = document.querySelector<ConfirmDialog>('confirm-dialog');
  if (!dialog) return Promise.resolve(false);
  return dialog.confirm(options);
}
