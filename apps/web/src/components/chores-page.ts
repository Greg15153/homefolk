import { html, nothing, type TemplateResult } from 'lit';
import { repeat } from 'lit/directives/repeat.js';
import { LightElement } from './light-element.js';
import { confirmAction } from './confirm-dialog.js';
import type { TaskDialog } from './task-dialog.js';
import { loadError, loadingStatus, resourcesReady, taskAttribution } from './templates.js';
import './task-dialog.js';
import { request } from '../api-client.js';
import type { HouseholdChore } from '../portal-models.js';
import { store, StoreController, taskScopes } from '../portal-store.js';
import { ResourceController } from '../resource.js';
import { errorMessage, formatDate, weekdayLabels } from '../portal-view-helpers.js';

export class ChoresPage extends LightElement {
  constructor() {
    super();
    new StoreController(this, ['session']);
    new ResourceController(this, () => [store.chores, store.members]);
  }

  protected override render(): TemplateResult {
    const required = [store.chores, store.members];
    return html`<section class="chores-view" id="chores" aria-labelledby="chores-heading">
      <div class="history-heading"><div><p class="eyebrow">A LITTLE HELP, ON REPEAT</p><h1 id="chores-heading">Household <span>chores.</span></h1><p class="subheading">Set up recurring chores here. Their upcoming tasks stay on the Board.</p></div><button type="button" class="primary section-action add-chore" @click=${() => void this.querySelector<TaskDialog>('task-dialog')?.open(undefined, true)}><span class="section-action-icon" aria-hidden="true">＋</span> Add a chore</button></div>
      ${loadError(required)}
      ${loadingStatus(required)}
      ${resourcesReady(required) ? this.renderChores(store.chores.data!) : nothing}
    </section>
    <task-dialog .members=${store.members.data ?? []}></task-dialog>`;
  }

  private renderChores(chores: HouseholdChore[]): TemplateResult {
    if (!chores.length) return html`<p class="chore-empty">No recurring chores yet. Add one to get started.</p>`;
    return html`<div class="chore-schedule-list">${repeat(chores, (chore) => chore.id, (chore) => html`<article class="chore-schedule-card">
      <div class="chore-schedule-content">
        <div class="chore-schedule-heading"><div><h2>${chore.title}</h2><span class="chore-schedule-state ${chore.isActive ? 'is-active' : ''}">${chore.isActive ? 'Active' : 'Paused'}</span></div><div class="chore-schedule-actions"><button type="button" class="secondary chore-edit" aria-label="Edit ${chore.title} schedule" @click=${() => void this.querySelector<TaskDialog>('task-dialog')?.openChore(chore)}>Edit</button><button type="button" class="secondary chore-toggle" @click=${() => void this.setActive(chore, !chore.isActive)}>${chore.isActive ? 'Pause' : 'Resume'}</button><button type="button" class="chore-delete" aria-label="Delete ${chore.title} schedule" @click=${() => void this.deleteChore(chore)}>Delete</button></div></div>
        ${chore.description ? html`<p>${chore.description}</p>` : nothing}
        <div class="chore-schedule-details"><span>${chore.cadence === 'daily' ? 'Every day' : `Every ${weekdayLabels[chore.weekday ?? 0]}`}</span><span>Next due <time datetime=${chore.nextDueDate}>${formatDate(chore.nextDueDate, { month: 'short', day: 'numeric', year: 'numeric' })}</time></span></div>
        ${taskAttribution(chore.createdByDisplayName, chore.assignedToDisplayName)}
      </div>
    </article>`)}</div>`;
  }

  private async setActive(chore: HouseholdChore, active: boolean): Promise<void> {
    try {
      await request(`/api/household/chores/${encodeURIComponent(chore.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ active }),
      });
      store.toast(active ? 'Chore resumed.' : 'Chore paused.');
    } catch (error) {
      store.toast(errorMessage(error, 'The chore could not be updated.'));
    }
    store.refresh(taskScopes);
  }

  private async deleteChore(chore: HouseholdChore): Promise<void> {
    const confirmed = await confirmAction({
      heading: `Delete the "${chore.title}" schedule?`,
      message: 'Existing Board tasks will stay.',
      confirmLabel: 'Delete schedule',
      danger: true,
    });
    if (!confirmed) return;
    try {
      await request(`/api/household/chores/${encodeURIComponent(chore.id)}`, { method: 'DELETE' });
      store.refresh(taskScopes);
      store.toast('Chore schedule deleted. Existing Board tasks were kept.');
    } catch (error) {
      store.toast(errorMessage(error, 'The chore schedule could not be deleted.'));
    }
  }
}

customElements.define('chores-page', ChoresPage);
