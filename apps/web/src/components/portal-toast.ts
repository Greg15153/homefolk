import { html, type TemplateResult } from 'lit';
import { LightElement } from './light-element.js';
import { store, StoreController } from '../portal-store.js';

export class PortalToast extends LightElement {
  static override properties = { visible: { state: true } };

  declare visible: boolean;
  private timer: number | null = null;
  private shownSerial = 0;

  constructor() {
    super();
    this.visible = false;
    new StoreController(this, ['toast']);
  }

  protected override willUpdate(): void {
    if (store.toastSerial === this.shownSerial) return;
    this.shownSerial = store.toastSerial;
    this.visible = true;
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      this.timer = null;
      this.visible = false;
    }, 3200);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    if (this.timer !== null) window.clearTimeout(this.timer);
  }

  protected override render(): TemplateResult {
    return html`<div class="toast ${this.visible ? 'visible' : ''}" role="status" aria-live="polite">${store.toastMessage}</div>`;
  }
}

customElements.define('portal-toast', PortalToast);
