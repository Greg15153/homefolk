import { html, nothing, type TemplateResult } from 'lit';
import { LightElement } from './light-element.js';
import { loadError, loadingStatus } from './templates.js';
import { confirmAction } from './confirm-dialog.js';
import { request } from '../api-client.js';
import type { ReminderDevice, ReminderRule, ReminderSettings, ReminderType, RemindersResponse } from '../portal-models.js';
import { store } from '../portal-store.js';
import { ResourceController } from '../resource.js';
import { errorMessage } from '../portal-view-helpers.js';
import {
  deviceLabel,
  getPushRegistration,
  isAppleMobile,
  pushSupported,
  subscribeThisDevice,
  subscriptionPayload,
} from '../push-notifications.js';

interface ReminderCopy { title: string; description: string }

const reminderCopy: Record<ReminderType, ReminderCopy> = {
  tasks: { title: 'Tasks due', description: 'Tasks assigned to you that are due today or overdue.' },
  chores: { title: 'Chores due', description: 'Chores assigned to you that are due today or overdue.' },
  workouts: { title: 'Today’s workout', description: 'Your workout plans scheduled for today that you have not logged yet.' },
  meals: { title: 'Today’s meals', description: 'The meals planned for you today.' },
};

const weekdayOptions: ReadonlyArray<{ value: number; label: string }> = [
  { value: 1, label: 'Mon' }, { value: 2, label: 'Tue' }, { value: 3, label: 'Wed' }, { value: 4, label: 'Thu' },
  { value: 5, label: 'Fri' }, { value: 6, label: 'Sat' }, { value: 0, label: 'Sun' },
];

const pauseChoices = [
  { value: '1d', label: 'For 24 hours', hours: 24 },
  { value: '3d', label: 'For 3 days', hours: 72 },
  { value: '7d', label: 'For 1 week', hours: 168 },
] as const;

const timePattern = /^([01]\d|2[0-3]):[0-5]\d$/;

function cloneSettings(settings: ReminderSettings): ReminderSettings {
  return {
    enabled: settings.enabled,
    pausedUntil: settings.pausedUntil,
    rules: settings.rules.map((rule) => ({ ...rule, days: [...rule.days] })),
  };
}

function formatInstant(value: string | null, timeZone: string): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const options: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' };
  try {
    return date.toLocaleString(undefined, { ...options, timeZone });
  } catch {
    return date.toLocaleString(undefined, options);
  }
}

export class RemindersPanel extends LightElement {
  static override properties = {
    draft: { state: true },
    pauseChoice: { state: true },
    saving: { state: true },
    formError: { state: true },
    deviceBusy: { state: true },
    deviceError: { state: true },
    deviceChecked: { state: true },
    deviceRegistered: { state: true },
    localEndpoint: { state: true },
  };

  declare draft: ReminderSettings | null;
  declare pauseChoice: string;
  declare saving: boolean;
  declare formError: string;
  declare deviceBusy: boolean;
  declare deviceError: string;
  declare deviceChecked: boolean;
  declare deviceRegistered: boolean;
  declare localEndpoint: string | null;
  private syncedSettings: ReminderSettings | undefined;
  private dirty = false;

  constructor() {
    super();
    this.draft = null;
    this.pauseChoice = '';
    this.saving = false;
    this.formError = '';
    this.deviceBusy = false;
    this.deviceError = '';
    this.deviceChecked = !pushSupported();
    this.deviceRegistered = false;
    this.localEndpoint = null;
    new ResourceController(this, () => [store.reminders]);
  }

  override connectedCallback(): void {
    super.connectedCallback();
    void this.refreshDevice();
  }

  protected override willUpdate(): void {
    const data = store.reminders.data;
    if (!data) {
      this.draft = null;
      this.syncedSettings = undefined;
      this.dirty = false;
      return;
    }
    if (data.settings === this.syncedSettings) return;
    this.syncedSettings = data.settings;
    if (this.dirty && this.draft) return;
    this.draft = cloneSettings(data.settings);
    this.pauseChoice = data.settings.pausedUntil ? 'current' : '';
  }

  protected override render(): TemplateResult {
    const data = store.reminders.data;
    return html`<section class="panel reminders-panel" aria-labelledby="reminders-heading">
      <div class="panel-heading"><div><p class="eyebrow">NOTIFICATIONS</p><h2 id="reminders-heading">Reminders</h2></div></div>
      <p class="panel-note">Reminders are private to you. They are sent as notifications to the devices you choose, and only when there is something to report.</p>
      ${loadError([store.reminders])}
      ${loadingStatus([store.reminders])}
      ${data && this.draft ? this.renderForm(data, this.draft) : nothing}
    </section>`;
  }

  private renderForm(data: RemindersResponse, draft: ReminderSettings): TemplateResult {
    const master = draft.enabled;
    const noDevices = data.devices.length === 0;
    return html`<form class="reminders-form" @submit=${this.save} novalidate>
      ${this.renderDevice(data)}
      <div class="reminders-block">
        <label class="reminder-switch">
          <input type="checkbox" name="enabled" aria-describedby="reminders-master-note" .checked=${master} @change=${this.toggleMaster}>
          <span>Send me reminders</span>
        </label>
        <p id="reminders-master-note" class="panel-note">Turn off to stop all reminders.${master && noDevices ? ' You have no devices yet, so enable notifications on one to receive them.' : ''} Times are in your household’s time zone (${data.timeZone}).</p>
      </div>
      ${this.renderPause(data, draft)}
      <div class="reminder-cards">
        ${draft.rules.map((rule) => this.renderRule(rule, master))}
      </div>
      ${this.renderDevices(data)}
      ${this.formError ? html`<p class="form-error" role="alert">${this.formError}</p>` : nothing}
      <button type="submit" class="primary save-reminders" ?disabled=${this.saving}>Save reminder settings</button>
    </form>`;
  }

  private renderPause(data: RemindersResponse, draft: ReminderSettings): TemplateResult {
    const paused = draft.pausedUntil !== null;
    const currentPause = data.settings.pausedUntil;
    return html`<div class="reminders-block reminder-pause">
      <label>Pause reminders
        <select name="pause" ?disabled=${!draft.enabled} @change=${this.changePause}>
          <option value="" ?selected=${this.pauseChoice === ''}>Not paused</option>
          ${currentPause ? html`<option value="current" ?selected=${this.pauseChoice === 'current'}>Paused until ${formatInstant(currentPause, data.timeZone)}</option>` : nothing}
          ${pauseChoices.map((choice) => html`<option value=${choice.value} ?selected=${this.pauseChoice === choice.value}>${choice.label}</option>`)}
        </select>
      </label>
      ${paused ? html`<p class="reminder-paused" role="status">Paused until ${formatInstant(draft.pausedUntil, data.timeZone)}.
        <button type="button" class="secondary resume-reminders" @click=${this.resume}>Resume now</button></p>` : nothing}
    </div>`;
  }

  private renderRule(rule: ReminderRule, master: boolean): TemplateResult {
    const copy = reminderCopy[rule.type];
    const active = master && rule.enabled;
    const id = `reminder-${rule.type}`;
    return html`<div class="reminder-card ${active ? '' : 'is-off'}" data-type=${rule.type}>
      <label class="reminder-switch">
        <input type="checkbox" name="${rule.type}-enabled" aria-describedby="${id}-note" .checked=${rule.enabled} ?disabled=${!master} @change=${(event: Event) => this.updateRule(rule.type, { enabled: (event.target as HTMLInputElement).checked })}>
        <span>${copy.title}</span>
      </label>
      <p id="${id}-note" class="reminder-note">${copy.description} Only sent when there is something to report.</p>
      <label class="reminder-time">Time
        <input type="time" name="${rule.type}-time" required .value=${rule.time} ?disabled=${!active} @change=${(event: Event) => this.updateRule(rule.type, { time: (event.target as HTMLInputElement).value })}>
      </label>
      <fieldset class="reminder-days" ?disabled=${!active}>
        <legend>Days for ${copy.title.toLowerCase()} reminders</legend>
        <div class="reminder-day-options">
          ${weekdayOptions.map((day) => html`<label><input type="checkbox" name="${rule.type}-days" value=${day.value} .checked=${rule.days.includes(day.value)} @change=${(event: Event) => this.toggleDay(rule.type, day.value, (event.target as HTMLInputElement).checked)}><span>${day.label}</span></label>`)}
        </div>
      </fieldset>
    </div>`;
  }

  private renderDevice(data: RemindersResponse): TemplateResult {
    return html`<div class="reminders-block reminder-device">
      <h3>This device</h3>
      ${this.renderDeviceState(data)}
      ${this.deviceError ? html`<p class="form-error" role="alert">${this.deviceError}</p>` : nothing}
    </div>`;
  }

  private renderDeviceState(data: RemindersResponse): TemplateResult {
    if (!pushSupported()) {
      return html`<p class="reminder-device-note" role="status">${isAppleMobile()
        ? 'On iPhone and iPad, add this app to your Home Screen first (Share, then Add to Home Screen), then open it from there to turn on notifications. This needs iOS 16.4 or later.'
        : window.isSecureContext
          ? 'This browser does not support push notifications. Try a recent version of Chrome, Edge, Firefox or Safari.'
          : 'Reminders need a secure (HTTPS) connection, and this portal is being opened over plain HTTP. Ask whoever runs the portal to enable HTTPS (see the deployment guide), then come back here.'}</p>`;
    }
    const on = this.isThisDeviceOn(data);
    if (on) {
      return html`<p class="reminder-device-note" role="status">Notifications are on for this device.</p>
        <div class="reminder-actions">
          <button type="button" class="secondary test-notification" ?disabled=${this.deviceBusy || !data.pushAvailable} @click=${() => void this.sendTest()}>Send a test notification</button>
          <button type="button" class="secondary disable-device" ?disabled=${this.deviceBusy} @click=${() => void this.disableThisDevice(data)}>Turn off on this device</button>
        </div>`;
    }
    if (!data.pushAvailable || !data.publicKey) {
      return html`<p class="reminder-device-note" role="status">Reminders are not available on this server yet. Ask the person who runs your household portal to set up push notifications.</p>
        <button type="button" class="secondary enable-device" disabled>Enable notifications on this device</button>`;
    }
    if (Notification.permission === 'denied') {
      return html`<p class="reminder-device-note" role="status">Notifications are blocked for this site. To turn them on, allow notifications for this site in your browser or system settings, then reload this page.</p>`;
    }
    if (!this.deviceChecked) return html`<p class="reminder-device-note" role="status">Checking this device…</p>`;
    if (!this.deviceRegistered) {
      return html`<p class="reminder-device-note" role="status">Notifications are not ready on this device yet. Reload the page and try again.</p>`;
    }
    return html`<p class="reminder-device-note">Notifications are off for this device.</p>
      <button type="button" class="primary enable-device" ?disabled=${this.deviceBusy} @click=${() => void this.enableThisDevice(data)}>Enable notifications on this device</button>`;
  }

  private renderDevices(data: RemindersResponse): TemplateResult {
    return html`<div class="reminders-block reminder-devices">
      <h3>Your devices</h3>
      ${data.devices.length === 0
    ? html`<p class="reminder-device-note">No devices are set up for notifications yet.</p>`
    : html`<ul class="device-list">${data.devices.map((device) => this.renderDeviceRow(device, data.timeZone))}</ul>`}
    </div>`;
  }

  private renderDeviceRow(device: ReminderDevice, timeZone: string): TemplateResult {
    const current = device.endpoint === this.localEndpoint;
    return html`<li class="device-row" data-device-id=${device.id}>
      <div class="device-details">
        <strong>${device.label || 'Unnamed device'}${current ? html` <span class="role-badge">This device</span>` : nothing}</strong>
        <small>Added ${formatInstant(device.createdAt, timeZone)} · ${device.lastSuccessAt ? `Last delivery ${formatInstant(device.lastSuccessAt, timeZone)}` : 'No deliveries yet'}</small>
      </div>
      <button type="button" class="secondary device-remove" aria-label="Remove ${device.label || 'unnamed device'}" ?disabled=${this.deviceBusy} @click=${() => void this.removeDevice(device)}>Remove</button>
    </li>`;
  }

  private isThisDeviceOn(data: RemindersResponse): boolean {
    return this.localEndpoint !== null && data.devices.some((device) => device.endpoint === this.localEndpoint);
  }

  private async refreshDevice(): Promise<void> {
    if (!pushSupported()) return;
    this.deviceChecked = false;
    try {
      const registration = await getPushRegistration();
      this.deviceRegistered = registration !== null;
      this.localEndpoint = registration ? (await registration.pushManager.getSubscription())?.endpoint ?? null : null;
    } catch {
      this.deviceRegistered = false;
      this.localEndpoint = null;
    }
    this.deviceChecked = true;
  }

  private async reloadReminders(): Promise<void> {
    store.reminders.markStale();
    await store.reminders.load();
  }

  private async enableThisDevice(data: RemindersResponse): Promise<void> {
    if (!data.publicKey) return;
    this.deviceBusy = true;
    this.deviceError = '';
    let created: PushSubscription | null = null;
    try {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        this.deviceError = permission === 'denied'
          ? 'Notifications were blocked. Allow them for this site in your browser settings to continue.'
          : 'Notifications were not allowed, so this device was not set up.';
        return;
      }
      const registration = await getPushRegistration();
      if (!registration) throw new Error('Notifications are not ready on this device yet. Reload the page and try again.');
      const result = await subscribeThisDevice(registration, data.publicKey);
      if (result.created) created = result.subscription;
      const payload = subscriptionPayload(result.subscription);
      if (!payload) throw new Error('This browser did not return a usable notification subscription.');
      await request('/api/reminders/devices', {
        method: 'POST',
        body: JSON.stringify({ ...payload, label: deviceLabel() }),
      });
      created = null;
      this.localEndpoint = payload.endpoint;
      await this.reloadReminders();
      store.toast('Notifications are on for this device.');
    } catch (error) {
      this.deviceError = errorMessage(error, 'Notifications could not be turned on for this device.');
      if (created) await created.unsubscribe().catch(() => false);
    } finally {
      this.deviceBusy = false;
    }
  }

  private async disableThisDevice(data: RemindersResponse): Promise<void> {
    this.deviceBusy = true;
    this.deviceError = '';
    try {
      const device = data.devices.find((item) => item.endpoint === this.localEndpoint);
      if (device) await request(`/api/reminders/devices/${encodeURIComponent(device.id)}`, { method: 'DELETE' });
      await this.dropLocalSubscription();
      await this.reloadReminders();
      store.toast('Notifications are off for this device.');
    } catch (error) {
      this.deviceError = errorMessage(error, 'Notifications could not be turned off for this device.');
    } finally {
      this.deviceBusy = false;
    }
  }

  private async dropLocalSubscription(): Promise<void> {
    const registration = await getPushRegistration();
    const subscription = await registration?.pushManager.getSubscription();
    await subscription?.unsubscribe();
    this.localEndpoint = null;
  }

  private async removeDevice(device: ReminderDevice): Promise<void> {
    const confirmed = await confirmAction({
      heading: 'Remove this device?',
      message: `${device.label || 'This device'} will stop receiving reminders until you enable notifications on it again.`,
      confirmLabel: 'Remove device',
      danger: true,
    });
    if (!confirmed) return;
    this.deviceBusy = true;
    this.deviceError = '';
    try {
      await request(`/api/reminders/devices/${encodeURIComponent(device.id)}`, { method: 'DELETE' });
      if (device.endpoint === this.localEndpoint) await this.dropLocalSubscription();
      await this.reloadReminders();
      store.toast('Device removed.');
    } catch (error) {
      this.deviceError = errorMessage(error, 'The device could not be removed.');
    } finally {
      this.deviceBusy = false;
    }
  }

  private async sendTest(): Promise<void> {
    this.deviceBusy = true;
    this.deviceError = '';
    try {
      const result = await request<{ sent: number }>('/api/reminders/test', { method: 'POST' });
      store.toast(result.sent === 1 ? 'Test notification sent to 1 device.' : `Test notification sent to ${result.sent} devices.`);
      await this.reloadReminders();
    } catch (error) {
      this.deviceError = errorMessage(error, 'The test notification could not be sent.');
    } finally {
      this.deviceBusy = false;
    }
  }

  private edit(change: (draft: ReminderSettings) => void): void {
    if (!this.draft) return;
    const draft = cloneSettings(this.draft);
    change(draft);
    this.draft = draft;
    this.dirty = true;
    this.formError = '';
  }

  private readonly toggleMaster = (event: Event): void => {
    const enabled = (event.target as HTMLInputElement).checked;
    this.edit((draft) => { draft.enabled = enabled; });
  };

  private updateRule(type: ReminderType, change: Partial<ReminderRule>): void {
    this.edit((draft) => {
      draft.rules = draft.rules.map((rule) => rule.type === type ? { ...rule, ...change } : rule);
    });
  }

  private toggleDay(type: ReminderType, day: number, checked: boolean): void {
    const rule = this.draft?.rules.find((item) => item.type === type);
    if (!rule) return;
    const days = checked ? [...new Set([...rule.days, day])] : rule.days.filter((item) => item !== day);
    this.updateRule(type, { days: days.sort((a, b) => a - b) });
  }

  private readonly changePause = (event: Event): void => {
    const value = (event.target as HTMLSelectElement).value;
    this.pauseChoice = value;
    const choice = pauseChoices.find((item) => item.value === value);
    this.edit((draft) => {
      if (choice) draft.pausedUntil = new Date(Date.now() + choice.hours * 3_600_000).toISOString();
      else if (value === 'current') draft.pausedUntil = store.reminders.data?.settings.pausedUntil ?? null;
      else draft.pausedUntil = null;
    });
  };

  private readonly resume = (): void => {
    this.pauseChoice = '';
    this.edit((draft) => { draft.pausedUntil = null; });
  };

  private validate(draft: ReminderSettings): string {
    for (const rule of draft.rules) {
      const title = reminderCopy[rule.type].title;
      if (!timePattern.test(rule.time)) return `Choose a time for ${title.toLowerCase()} reminders.`;
      if (rule.days.length === 0) return `Choose at least one day for ${title.toLowerCase()} reminders.`;
    }
    return '';
  }

  private readonly save = async (event: Event): Promise<void> => {
    event.preventDefault();
    const draft = this.draft;
    if (!draft || this.saving) return;
    const problem = this.validate(draft);
    if (problem) {
      this.formError = problem;
      return;
    }
    this.saving = true;
    this.formError = '';
    try {
      await request('/api/reminders', {
        method: 'PUT',
        body: JSON.stringify({
          enabled: draft.enabled,
          pausedUntil: draft.pausedUntil,
          rules: draft.rules.map((rule) => ({ type: rule.type, enabled: rule.enabled, time: rule.time, days: [...rule.days].sort((a, b) => a - b) })),
        }),
      });
      this.dirty = false;
      store.toast('Reminder settings saved.');
      await this.reloadReminders();
    } catch (error) {
      this.formError = errorMessage(error, 'Your reminder settings could not be saved.');
    } finally {
      this.saving = false;
    }
  };
}

customElements.define('reminders-panel', RemindersPanel);
