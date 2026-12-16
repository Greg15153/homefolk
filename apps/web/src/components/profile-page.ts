import { html, nothing, type TemplateResult } from 'lit';
import { LightElement } from './light-element.js';
import { loadError, loadingStatus } from './templates.js';
import { confirmAction } from './confirm-dialog.js';
import './reminders-panel.js';
import { request } from '../api-client.js';
import type { Profile, WorkoutWeightUnit } from '../portal-models.js';
import { store, StoreController } from '../portal-store.js';
import { ResourceController } from '../resource.js';
import { errorMessage } from '../portal-view-helpers.js';

export class ProfilePage extends LightElement {
  static override properties = { saving: { state: true }, formError: { state: true } };

  declare saving: boolean;
  declare formError: string;

  constructor() {
    super();
    this.saving = false;
    this.formError = '';
    new StoreController(this, ['session']);
    new ResourceController(this, () => [store.profile]);
  }

  protected override render(): TemplateResult {
    const profile = store.profile.data;
    return html`<section class="profile-view" id="profile" aria-labelledby="profile-heading">
      <div class="history-heading"><div><p class="eyebrow">JUST FOR YOU</p><h1 id="profile-heading">Your <span>profile.</span></h1><p class="subheading">How you appear to your household, plus your personal defaults.</p></div></div>
      ${loadError([store.profile])}
      ${loadingStatus([store.profile])}
      ${profile ? this.renderForm(profile) : nothing}
      ${profile ? html`<reminders-panel></reminders-panel>` : nothing}
      ${profile && !store.isLocal ? html`<section class="panel account-panel" aria-labelledby="account-heading">
        <div class="panel-heading"><div><p class="eyebrow">YOUR ACCOUNT</p><h2 id="account-heading">Sessions</h2></div></div>
        <p class="panel-note">Signed in on a device you no longer use? Sign out everywhere to end every active session for your account, including this one.</p>
        <button type="button" class="secondary sign-out-everywhere" @click=${() => void this.signOutEverywhere()}>Sign out everywhere</button>
      </section>` : nothing}
    </section>`;
  }

  private renderForm(profile: Profile): TemplateResult {
    return html`<section class="panel" aria-labelledby="profile-details-heading">
      <div class="panel-heading"><div><p class="eyebrow">ABOUT YOU</p><h2 id="profile-details-heading">Your details</h2></div></div>
      <form class="profile-form" @submit=${this.save}>
        <label>Display name<input name="displayName" maxlength="120" required autocomplete="nickname" .value=${profile.displayName}></label>
        <label>Daily calorie goal <span>(kcal)</span><input name="dailyCalorieTarget" type="number" min="1" max="10000" step="1" required .value=${String(profile.dailyCalorieTarget)}></label>
        <label>Weight unit for new workout plans<select name="defaultWeightUnit">
          <option value="lb" ?selected=${profile.defaultWeightUnit === 'lb'}>Pounds (lb)</option>
          <option value="kg" ?selected=${profile.defaultWeightUnit === 'kg'}>Kilograms (kg)</option>
        </select></label>
        ${store.isLocal ? nothing : html`<label>Email <span>(from your sign-in provider)</span><input name="email" type="text" readonly tabindex="0" .value=${profile.email ?? 'Not available'}></label>`}
        <label>Role<input name="role" type="text" readonly .value=${profile.role === 'owner' ? 'Owner' : 'Member'}></label>
        ${this.formError ? html`<p class="form-error" role="alert">${this.formError}</p>` : nothing}
        <button type="submit" class="primary save-profile" ?disabled=${this.saving}>Save changes</button>
      </form>
    </section>`;
  }

  private readonly save = async (event: Event): Promise<void> => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const data = new FormData(form);
    const defaultWeightUnit: WorkoutWeightUnit = data.get('defaultWeightUnit') === 'kg' ? 'kg' : 'lb';
    this.saving = true;
    this.formError = '';
    try {
      await request('/api/profile', {
        method: 'PATCH',
        body: JSON.stringify({
          displayName: String(data.get('displayName') ?? '').trim(),
          dailyCalorieTarget: Number(data.get('dailyCalorieTarget')),
          defaultWeightUnit,
        }),
      });
      store.toast('Profile saved.');
      store.refresh(['members']);
    } catch (error) {
      this.formError = errorMessage(error, 'Your profile could not be saved.');
    } finally {
      this.saving = false;
    }
  };

  private async signOutEverywhere(): Promise<void> {
    const confirmed = await confirmAction({
      heading: 'Sign out everywhere?',
      message: 'Every device signed in to your account, including this one, will be signed out.',
      confirmLabel: 'Sign out everywhere',
      danger: true,
    });
    if (!confirmed) return;
    try {
      await store.signOut(true);
    } catch (error) {
      store.toast(errorMessage(error, 'Could not sign out everywhere.'));
    }
  }
}

customElements.define('profile-page', ProfilePage);
