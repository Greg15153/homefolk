import { html, type TemplateResult } from 'lit';
import { LightElement } from './light-element.js';
import { store, StoreController } from '../portal-store.js';
import { errorMessage, memberInitials } from '../portal-view-helpers.js';
import { request } from '../api-client.js';

const timeZoneNames = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];

export class SessionGate extends LightElement {
  static override properties = {
    submitting: { state: true },
    setupError: { state: true },
    pickerError: { state: true },
  };

  declare submitting: boolean;
  declare setupError: string;
  declare pickerError: string;

  constructor() {
    super();
    this.submitting = false;
    this.setupError = '';
    this.pickerError = '';
    new StoreController(this, ['session']);
  }

  protected override render(): TemplateResult {
    const session = store.session;
    if (session && !session.authenticated && session.authMode === 'local') {
      return session.setupRequired ? this.renderLocalSetup(session.defaultTimeZone) : this.renderPicker(session.members ?? []);
    }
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

  private renderLocalSetup(defaultTimeZone = 'UTC'): TemplateResult {
    const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const timeZone = browserZone || defaultTimeZone;
    return html`<main class="loading">
      <section class="household-setup-card local-setup" aria-labelledby="local-setup-heading">
        <p class="eyebrow">A HOME OF YOUR OWN</p>
        <h1 id="local-setup-heading">Welcome to homefolk</h1>
        <p>Let's set up your household. Everyone on your home network will be able to pick their name from a list.</p>
        <form class="household-setup-form" @submit=${this.setUpLocalHousehold}>
          <label for="local-household-name">Household name</label>
          <input id="local-household-name" name="householdName" type="text" maxlength="120" autocomplete="off" placeholder="e.g. The Smiths" required>
          <label for="local-your-name">Your name</label>
          <input id="local-your-name" name="displayName" type="text" maxlength="120" autocomplete="given-name" required>
          <label for="local-time-zone">Time zone</label>
          <input id="local-time-zone" name="timeZone" type="text" list="local-time-zones" maxlength="64" .value=${timeZone} required>
          <datalist id="local-time-zones">${timeZoneNames.map((zone) => html`<option value=${zone}></option>`)}</datalist>
          <p class="household-setup-error error" role="alert" aria-live="polite">${this.setupError}</p>
          <button class="primary" type="submit" ?disabled=${this.submitting}>Create household</button>
        </form>
      </section>
    </main>`;
  }

  private renderPicker(members: { id: string; displayName: string }[]): TemplateResult {
    return html`<main class="loading">
      <section class="household-setup-card local-picker" aria-labelledby="local-picker-heading">
        <p class="eyebrow">WELCOME BACK</p>
        <h1 id="local-picker-heading">Who's using homefolk?</h1>
        <ul class="picker-list">${members.map((member) => html`<li><button type="button" class="picker-tile" ?disabled=${this.submitting} @click=${() => void this.signInAs(member.id)}>
          <span class="picker-avatar" aria-hidden="true">${memberInitials(member.displayName)}</span><span class="picker-name">${member.displayName}</span>
        </button></li>`)}</ul>
        <form class="household-setup-form picker-add" @submit=${this.signUp}>
          <label for="picker-new-name">New here? Add yourself</label>
          <div class="picker-add-row"><input id="picker-new-name" name="displayName" type="text" maxlength="120" autocomplete="given-name" placeholder="Your name" required><button class="primary" type="submit" ?disabled=${this.submitting}>Add me</button></div>
        </form>
        <p class="household-setup-error error" role="alert" aria-live="polite">${this.pickerError}</p>
      </section>
    </main>`;
  }

  private async runLocal(action: () => Promise<void>, fallback: string, setError: (message: string) => void): Promise<void> {
    this.submitting = true;
    setError('');
    try {
      await action();
      await store.loadSession();
    } catch (error) {
      setError(errorMessage(error, fallback));
    }
    this.submitting = false;
  }

  private readonly setUpLocalHousehold = async (event: SubmitEvent): Promise<void> => {
    event.preventDefault();
    const formData = new FormData(event.currentTarget as HTMLFormElement);
    await this.runLocal(
      () => request('/api/local/setup', {
        method: 'POST',
        body: JSON.stringify({
          householdName: String(formData.get('householdName') ?? '').trim(),
          displayName: String(formData.get('displayName') ?? '').trim(),
          timeZone: String(formData.get('timeZone') ?? '').trim(),
        }),
      }),
      'Could not set up your household.',
      (message) => { this.setupError = message; },
    );
  };

  private async signInAs(memberId: string): Promise<void> {
    await this.runLocal(
      () => request('/api/local/sign-in', { method: 'POST', body: JSON.stringify({ memberId }) }),
      'Could not sign you in.',
      (message) => { this.pickerError = message; },
    );
  }

  private readonly signUp = async (event: SubmitEvent): Promise<void> => {
    event.preventDefault();
    const formData = new FormData(event.currentTarget as HTMLFormElement);
    await this.runLocal(
      () => request('/api/local/sign-up', {
        method: 'POST',
        body: JSON.stringify({ displayName: String(formData.get('displayName') ?? '').trim() }),
      }),
      'Could not add you to the household.',
      (message) => { this.pickerError = message; },
    );
  };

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
