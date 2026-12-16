import { html, nothing, type TemplateResult } from 'lit';
import { keyed } from 'lit/directives/keyed.js';
import { LightElement } from './light-element.js';
import { request } from '../api-client.js';
import type { ChoreCadence, HouseholdChore, HouseholdTask, Member } from '../portal-models.js';
import { store, taskScopes } from '../portal-store.js';
import { errorMessage, weekdayLabels } from '../portal-view-helpers.js';

export class TaskDialog extends LightElement {
  static override properties = {
    members: { attribute: false },
    task: { state: true },
    editingChore: { state: true },
    chore: { state: true },
    generation: { state: true },
    cadence: { state: true },
    creatorId: { state: true },
    assigneeId: { state: true },
    error: { state: true },
    submitting: { state: true },
  };

  declare members: Member[];
  declare task: HouseholdTask | null;
  declare editingChore: HouseholdChore | null;
  declare chore: boolean;
  declare generation: number;
  declare cadence: ChoreCadence;
  declare creatorId: string;
  declare assigneeId: string;
  declare error: string;
  declare submitting: boolean;

  constructor() {
    super();
    this.members = [];
    this.task = null;
    this.editingChore = null;
    this.chore = false;
    this.generation = 0;
    this.cadence = 'daily';
    this.creatorId = '';
    this.assigneeId = '';
    this.error = '';
    this.submitting = false;
  }

  async open(task?: HouseholdTask, chore = false): Promise<void> {
    this.task = task ?? null;
    this.editingChore = null;
    this.chore = chore;
    this.cadence = 'daily';
    this.creatorId = task?.createdByMemberId ?? '';
    this.assigneeId = task?.assignedToMemberId ?? '';
    this.error = '';
    this.generation++;
    await this.updateComplete;
    this.dialog?.showModal();
  }

  async openChore(chore: HouseholdChore): Promise<void> {
    this.task = null;
    this.editingChore = chore;
    this.chore = true;
    this.cadence = chore.cadence;
    this.creatorId = chore.createdByMemberId;
    this.assigneeId = chore.assignedToMemberId ?? '';
    this.error = '';
    this.generation++;
    await this.updateComplete;
    this.dialog?.showModal();
  }

  close(): void {
    this.dialog?.close();
  }

  private get dialog(): HTMLDialogElement | null {
    return this.querySelector('dialog');
  }

  private avatar(memberId: string, placeholder: string): TemplateResult {
    const member = this.members.find((item) => item.id === memberId);
    return html`<span class="member-picker-avatar ${member ? '' : 'is-placeholder'}" aria-hidden="true">${member?.displayName.trim().slice(0, 1).toUpperCase() ?? placeholder}</span>`;
  }

  protected override render(): TemplateResult {
    const { task, chore, editingChore } = this;
    const source = editingChore ?? task;
    const title = editingChore ? 'Edit recurring chore' : task ? 'Edit note or task' : chore ? 'Add a recurring chore' : 'Add a note or task';
    return html`<dialog class="task-dialog" aria-labelledby="task-dialog-title">
      ${keyed(this.generation, html`<form class="task-form" @submit=${this.submit}>
        <div class="dialog-heading"><div><p class="eyebrow">A THOUGHT FOR THE HOUSE</p><h2 id="task-dialog-title">${title}</h2></div><button type="button" class="icon-button close-task" aria-label="Close" @click=${() => this.close()}>×</button></div>
        <label>Title<input name="title" maxlength="160" required placeholder="e.g. Replace the hallway bulb" .value=${source?.title ?? ''}></label>
        <label>Details<textarea name="description" rows="4" maxlength="2000" placeholder="Add a note or a few helpful details…" .value=${source?.description ?? ''}></textarea></label>
        ${chore ? nothing : html`<label class="task-due-field">Reminder date <span>(optional)</span><input name="dueDate" type="date" .value=${task?.dueDate ?? ''}></label>`}
        ${chore ? html`<fieldset class="chore-fields">
          <legend>Repeat this chore</legend>
          <label>Frequency<select name="cadence" class="chore-cadence" required @change=${(event: Event) => { this.cadence = (event.currentTarget as HTMLSelectElement).value === 'weekly' ? 'weekly' : 'daily'; }}>
            <option value="daily" ?selected=${this.cadence === 'daily'}>Every day</option>
            <option value="weekly" ?selected=${this.cadence === 'weekly'}>Every week</option>
          </select></label>
          <label class="chore-weekday-field" ?hidden=${this.cadence !== 'weekly'}>Day of week<select name="weekday" ?required=${this.cadence === 'weekly'}>
            ${weekdayLabels.map((label, index) => html`<option value=${index} ?selected=${index === (editingChore?.weekday ?? store.today().getDay())}>${label}</option>`)}
          </select></label>
          <label>${editingChore ? 'Next due date' : 'First due date'}<input name="startDate" type="date" required .value=${editingChore?.nextDueDate ?? store.todayKey()}></label>
          <p class="form-hint">${editingChore ? 'Changes apply to the upcoming task on the Board; completed tasks are kept as they were.' : 'Completing a chore creates its next occurrence on the Board. Manage this schedule here.'}</p>
        </fieldset>` : nothing}
        ${store.hasAccounts || editingChore ? nothing : html`<label>Created by
          <span class="member-picker-control creator-picker">${this.avatar(this.creatorId, '?')}<select class="member-picker-select" name="createdByMemberId" required ?disabled=${Boolean(task)} @change=${(event: Event) => { this.creatorId = (event.currentTarget as HTMLSelectElement).value; }}>
            <option value="" disabled ?selected=${!task?.createdByMemberId}>${task && !task.createdByMemberId ? 'Creator unavailable' : 'Choose a household member'}</option>
            ${this.members.map((member) => html`<option value=${member.id} ?selected=${member.id === task?.createdByMemberId}>${member.displayName}</option>`)}
          </select></span>
        </label>`}
        <label>Assigned to <span>(optional)</span>
          <span class="member-picker-control assignee-picker">${this.avatar(this.assigneeId, '-')}<select class="member-picker-select" name="assignedToMemberId" @change=${(event: Event) => { this.assigneeId = (event.currentTarget as HTMLSelectElement).value; }}>
            <option value="" ?selected=${!source?.assignedToMemberId}>Unassigned</option>
            ${this.members.map((member) => html`<option value=${member.id} ?selected=${member.id === source?.assignedToMemberId}>${member.displayName}</option>`)}
          </select></span>
        </label>
        <p class="dialog-error" role="alert">${this.error}</p>
        <button class="primary submit-task" type="submit" ?disabled=${this.submitting}>${task || editingChore ? 'Save changes' : chore ? 'Create chore' : 'Save to board'}</button>
      </form>`)}
    </dialog>`;
  }

  private readonly submit = async (event: SubmitEvent): Promise<void> => {
    event.preventDefault();
    const formData = new FormData(event.currentTarget as HTMLFormElement);
    const { task, chore, editingChore } = this;
    const details = {
      title: String(formData.get('title') ?? '').trim(),
      description: String(formData.get('description') ?? '').trim(),
      dueDate: String(formData.get('dueDate') ?? '').trim() || null,
      assignedToMemberId: String(formData.get('assignedToMemberId') ?? '').trim() || null,
    };
    const createdByMemberId = String(formData.get('createdByMemberId') ?? '');
    const weekly = String(formData.get('cadence')) === 'weekly';
    const body = editingChore
      ? {
        title: details.title,
        description: details.description,
        cadence: (weekly ? 'weekly' : 'daily') satisfies ChoreCadence,
        weekday: weekly ? Number(formData.get('weekday')) : null,
        nextDueDate: String(formData.get('startDate') ?? ''),
        assignedToMemberId: details.assignedToMemberId,
      }
      : chore
      ? {
        title: details.title,
        description: details.description,
        cadence: (weekly ? 'weekly' : 'daily') satisfies ChoreCadence,
        weekday: weekly ? Number(formData.get('weekday')) : null,
        startDate: String(formData.get('startDate') ?? ''),
        createdByMemberId,
        assignedToMemberId: details.assignedToMemberId,
      }
      : task ? details : { ...details, createdByMemberId };
    this.submitting = true;
    try {
      await request(editingChore
        ? `/api/household/chores/${encodeURIComponent(editingChore.id)}`
        : chore
          ? '/api/household/chores'
          : task ? `/api/household/tasks/${encodeURIComponent(task.id)}` : '/api/household/tasks', {
        method: editingChore || (!chore && task) ? 'PUT' : 'POST',
        body: JSON.stringify(body),
      });
      this.close();
      store.refresh(taskScopes);
      store.toast(editingChore ? 'Chore schedule updated.' : task ? 'Board item updated.' : chore ? 'Recurring chore added.' : 'Added to the household board.');
    } catch (error) {
      this.error = errorMessage(error, 'The board item could not be saved.');
    }
    this.submitting = false;
  };
}

customElements.define('task-dialog', TaskDialog);
