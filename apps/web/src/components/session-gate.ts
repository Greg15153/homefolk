import { html, type TemplateResult } from 'lit';
import { LightElement } from './light-element.js';
import { store, StoreController } from '../portal-store.js';
import { errorMessage } from '../portal-view-helpers.js';
import { request } from '../api-client.js';

export class SessionGate extends LightElement {
  static override properties = {
    submitting: { state: true },
    setupError: { state: true },
  };

  declare submitting: boolean;
  declare setupError: string;

  constructor() {
    super();
    this.submitting = false;
    this.setupError = '';
    new StoreController(this, ['session']);
  }

  protected override render(): TemplateResult {
    const session = store.session;
    if (session?.setupRequired && session.authMode === 'oidc') return this.renderSetup(session.setupDisplayName, session.setupEmail);
    if (session && !session.authenticated && session.authMode === 'oidc') {
      return html`<main class="loading" aria-live="polite" aria-busy="false">
        <p>Welcome. Create your account or sign in to get started.</p>
        <a class="primary" href=${session.loginUrl ?? '/auth/login'}>Get started</a>
        ${store.sessionError ? html`<p class="error" role="alert">${store.sessionError}</p>` : ''}
      </main>`;
    }
    if (store.sessionError) {
      return html`<main class="loading" aria-live="polite" aria-busy="false">
        <p class="error" role="alert">${store.sessionError}</p>
        <button class="retry" @click=${() => store.retrySession()}>Try again</button>
      </main>`;
    }
    return html`<main class="loading" aria-live="polite" aria-busy="true">
      <span class="loader" aria-hidden="true"></span><p>Setting the table…</p>
    </main>`;
  }

  private renderSetup(displayName?: string, email?: string): TemplateResult {
    const suggestedName = displayName ? `${displayName}'s Household` : '';
    return html`<main class="loading">
      <section class="household-setup-card" aria-labelledby="household-setup-heading">
        <p class="eyebrow">A HOME OF YOUR OWN</p>
        <h1 id="household-setup-heading">Set up your household</h1>
        <p>Your account is ready${email ? html` for <strong>${email}</strong>` : ''}. Enter the one-time setup code from your server configuration (HOUSEHOLD_SETUP_CODE) to become the household owner.</p>
        <form class="household-setup-form" @submit=${this.createHousehold}>
          <label for="household-setup-name">Household name</label>
          <input id="household-setup-name" name="householdName" type="text" maxlength="120" .value=${suggestedName} required>
          <label for="household-setup-code">One-time setup code</label>
          <input id="household-setup-code" name="code" type="password" autocomplete="one-time-code" required>
          <p class="household-setup-error error" role="alert" aria-live="polite">${this.setupError}</p>
          <button class="primary" type="submit" ?disabled=${this.submitting}>Create household</button>
        </form>
      </section>
    </main>`;
  }

  private readonly createHousehold = async (event: SubmitEvent): Promise<void> => {
    event.preventDefault();
    const formData = new FormData(event.currentTarget as HTMLFormElement);
    this.submitting = true;
    this.setupError = '';
    try {
      await request('/api/household-setup', {
        method: 'POST',
        body: JSON.stringify({ code: formData.get('code'), householdName: formData.get('householdName') }),
      });
      await store.loadSession();
    } catch (error) {
      this.setupError = errorMessage(error, 'Could not set up your household. Check the code and try again.');
    }
    this.submitting = false;
  };
}

customElements.define('session-gate', SessionGate);
