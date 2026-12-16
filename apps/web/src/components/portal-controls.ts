import { html, nothing, type TemplateResult } from 'lit';
import { LightElement } from './light-element.js';
import { store, StoreController } from '../portal-store.js';
import { themeOptions } from '../portal-preferences.js';
import { canInstallApp, installApp, onInstallAvailabilityChange } from '../pwa.js';

export class PortalControls extends LightElement {
  static override properties = { tooltipOpen: { state: true } };

  declare tooltipOpen: boolean;

  constructor() {
    super();
    this.tooltipOpen = false;
    new StoreController(this, ['presence', 'theme']);
  }

  private stopWatchingInstall: (() => void) | null = null;

  override connectedCallback(): void {
    super.connectedCallback();
    this.stopWatchingInstall = onInstallAvailabilityChange(() => this.requestUpdate());
  }

  override disconnectedCallback(): void {
    this.stopWatchingInstall?.();
    super.disconnectedCallback();
  }

  protected override render(): TemplateResult {
    const connected = store.realtimeConnected;
    const others = store.presenceMembers;
    const memberLabel = others.length === 1 ? '1 other household member connected.' : `${others.length} other household members connected.`;
    const accessibleName = `${connected ? 'Connected' : 'Not connected'} to live updates. ${memberLabel}`;
    return html`<div class="portal-controls">
      <div class="presence-indicator ${connected ? 'is-connected' : 'is-disconnected'} ${this.tooltipOpen ? 'is-open' : ''}">
        <button type="button" class="presence-button" aria-label=${accessibleName} aria-describedby="presence-tooltip" aria-controls="presence-tooltip" aria-expanded=${this.tooltipOpen ? 'true' : 'false'} @click=${() => { this.tooltipOpen = !this.tooltipOpen; }}><span class="presence-icon" aria-hidden="true">${connected ? '✓' : '×'}</span></button>
        <div class="presence-tooltip" id="presence-tooltip" role="tooltip">
          <strong class="presence-tooltip-heading">${connected ? 'Connected' : 'Not connected'}</strong>
          <p class="presence-tooltip-status">${connected ? 'Live household updates are active.' : 'Trying to reconnect to live updates.'}</p>
          <span class="presence-tooltip-label">Other household members</span>
          <div class="presence-members">${others.length
            ? html`<ul>${others.map((name) => html`<li>${name}</li>`)}</ul>`
            : html`<p class="presence-empty">No other household members are connected.</p>`}</div>
        </div>
      </div>
      <details class="appearance-menu">
        <summary aria-label="Appearance settings" title="Appearance settings"><span aria-hidden="true">◐</span></summary>
        <div class="appearance-popover">
          <label for="appearance-select">Color theme</label>
          <select class="appearance-select" id="appearance-select" aria-label="Color theme" @change=${this.changeTheme}>
            ${themeOptions.map((option) => html`<option value=${option.value} ?selected=${store.themePreference === option.value}>${option.label}</option>`)}
          </select>
          ${canInstallApp() ? html`<button type="button" class="secondary install-app" @click=${() => void this.install()}>Install app</button>` : nothing}
        </div>
      </details>
    </div>`;
  }

  private async install(): Promise<void> {
    const menu = this.querySelector<HTMLDetailsElement>('.appearance-menu');
    if (menu) menu.open = false;
    await installApp();
  }

  private readonly changeTheme = (event: Event): void => {
    store.setTheme((event.currentTarget as HTMLSelectElement).value);
    const menu = this.querySelector<HTMLDetailsElement>('.appearance-menu');
    if (menu) menu.open = false;
  };
}

customElements.define('portal-controls', PortalControls);
