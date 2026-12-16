import { html, nothing, type TemplateResult } from 'lit';
import { repeat } from 'lit/directives/repeat.js';
import { LightElement } from './light-element.js';
import type { TaskDialog } from './task-dialog.js';
import { loadError, loadingStatus, resourcesReady, taskAttribution } from './templates.js';
import './task-dialog.js';
import { setTaskStatus } from '../actions.js';
import { request } from '../api-client.js';
import type { HouseholdTask, TaskStatus } from '../portal-models.js';
import { store, StoreController, taskScopes } from '../portal-store.js';
import { ResourceController } from '../resource.js';
import { errorMessage, formatDate, taskDecoration, taskStatuses, taskStatusLabels } from '../portal-view-helpers.js';

export class BoardPage extends LightElement {
  static override properties = {
    showArchive: { state: true },
    draggingId: { state: true },
    dropStatus: { state: true },
  };

  declare showArchive: boolean;
  declare draggingId: string | null;
  declare dropStatus: TaskStatus | null;

  constructor() {
    super();
    this.showArchive = false;
    this.draggingId = null;
    this.dropStatus = null;
    new StoreController(this, ['session']);
    new ResourceController(this, () => [store.tasks, store.members, this.showArchive ? store.archive : null]);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    if (this.showArchive) document.title = 'Household — Board';
  }

  protected override render(): TemplateResult {
    const archive = this.showArchive;
    const required = [store.tasks, store.members];
    return html`<section class="board-view" id="board" aria-labelledby="board-heading">
      <div class="history-heading"><div><p class="eyebrow">${archive ? 'A RECORD OF WHAT’S BEEN SET ASIDE' : 'LIFE, A LITTLE MORE ORGANIZED'}</p><h1 id="board-heading">Household <span>${archive ? 'archive.' : 'board.'}</span></h1><p class="subheading">${archive ? 'Archived notes and tasks stay here, ready to restore.' : 'Shared notes, reminders, and things to do.'}</p></div>
        <div class="board-actions"><button type="button" class="secondary task-archive-toggle" aria-controls="board-content" aria-expanded=${archive ? 'true' : 'false'} @click=${this.toggleArchive}>${archive ? '← Back to board' : 'View archive'}</button>${archive ? nothing : html`<button type="button" class="primary section-action add-task" @click=${() => this.openDialog()}><span class="section-action-icon" aria-hidden="true">＋</span> Add a note or task</button>`}</div>
      </div>
      ${loadError(required)}
      <div id="board-content">${archive ? this.renderArchive() : html`${loadingStatus(required)}${resourcesReady(required) ? this.renderBoard(store.tasks.data!) : nothing}`}</div>
    </section>
    <task-dialog .members=${store.members.data ?? []}></task-dialog>`;
  }

  private renderBoard(tasks: HouseholdTask[]): TemplateResult {
    const todayKey = store.todayKey();
    return html`<div class="task-columns">${taskStatuses.map((status) => {
      const columnTasks = tasks.filter((task) => task.status === status);
      return html`<section class="task-column task-column-${status} ${this.dropStatus === status ? 'is-drop-target' : ''}" data-task-status=${status} aria-labelledby="task-column-${status}-heading"
        @dragover=${(event: DragEvent) => this.dragOver(event, status)} @dragleave=${(event: DragEvent) => this.dragLeave(event, status)} @drop=${(event: DragEvent) => this.drop(event, status, tasks)}>
        <header><h2 id="task-column-${status}-heading">${taskStatusLabels[status]}</h2><span>${columnTasks.length}</span></header>
        <div class="task-list">${columnTasks.length
    ? repeat(columnTasks, (task) => task.id, (task) => this.renderTask(task, todayKey))
    : html`<p class="task-empty">Nothing here yet.</p>`}</div>
      </section>`;
    })}</div>`;
  }

  private renderTask(task: HouseholdTask, todayKey: string): TemplateResult {
    const overdue = Boolean(task.dueDate && task.dueDate < todayKey && task.status !== 'done');
    return html`<article class="task-card ${this.draggingId === task.id ? 'is-dragging' : ''}" draggable="true"
      @dragstart=${(event: DragEvent) => this.dragStart(event, task)} @dragend=${() => { this.draggingId = null; this.dropStatus = null; }}>
      <span class="task-watermark" aria-hidden="true">${taskDecoration(task)}</span>
      <div class="task-card-content">
        <div class="task-card-heading"><div class="task-title">${task.choreId ? html`<span class="task-kind">Chore</span>` : nothing}<h3>${task.title}</h3></div><div><button type="button" class="task-edit" aria-label="Edit ${task.title}" @click=${() => this.openDialog(task)}>Edit</button><button type="button" class="task-archive" aria-label="Archive ${task.title}" @click=${() => void this.archiveTask(task)}>Archive</button></div></div>
        ${task.description ? html`<p>${task.description}</p>` : nothing}
        ${task.dueDate ? html`<p class="task-due ${overdue ? 'overdue' : ''}">${overdue ? 'Overdue · ' : task.choreId ? 'Due · ' : 'Reminder · '}${formatDate(task.dueDate, { month: 'short', day: 'numeric', year: 'numeric' })}</p>` : nothing}
        ${taskAttribution(task.createdByDisplayName, task.assignedToDisplayName)}
        <label class="task-status-label">Move to<select class="task-status" aria-label="Move ${task.title}" @change=${(event: Event) => this.changeStatus(task, event)}>${taskStatuses.map((option) => html`<option value=${option} ?selected=${option === task.status}>${taskStatusLabels[option]}</option>`)}</select></label>
      </div>
    </article>`;
  }

  private renderArchive(): TemplateResult {
    const archive = store.archive;
    if (archive.error) {
      return html`<div class="archive-message"><p role="alert">${archive.error}</p><button type="button" class="secondary retry-archive" @click=${() => void archive.retry()}>Try again</button></div>`;
    }
    if (!archive.data) return html`<p class="archive-message" role="status" aria-live="polite">Loading archived items…</p>`;
    if (!archive.data.length) return html`<p class="archive-message">No archived notes or tasks yet.</p>`;
    return html`<div class="task-archive-list">${repeat(archive.data, (task) => task.id, (task) => html`<article class="task-card archived-task-card">
      <div class="task-card-content">
        <div class="task-card-heading"><div class="task-title">${task.choreId ? html`<span class="task-kind">Chore</span>` : nothing}<h3>${task.title}</h3></div><button type="button" class="task-restore" @click=${() => void this.restoreTask(task)}>Restore</button></div>
        ${task.description ? html`<p>${task.description}</p>` : nothing}
        ${task.dueDate ? html`<p class="task-due">Due ${formatDate(task.dueDate, { month: 'short', day: 'numeric', year: 'numeric' })}</p>` : nothing}
        <p class="archive-meta"><span>${taskStatusLabels[task.status]}</span><span>Archived ${task.archivedAt ? new Date(task.archivedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : 'Date unavailable'}</span></p>
        ${taskAttribution(task.createdByDisplayName, task.assignedToDisplayName)}
      </div>
    </article>`)}</div>`;
  }

  private openDialog(task?: HouseholdTask): void {
    void this.querySelector<TaskDialog>('task-dialog')?.open(task);
  }

  private readonly toggleArchive = (): void => {
    this.showArchive = !this.showArchive;
    document.title = this.showArchive ? 'Household — Board archive' : 'Household — Board';
  };

  private changeStatus(task: HouseholdTask, event: Event): void {
    const status = taskStatuses.find((candidate) => candidate === (event.currentTarget as HTMLSelectElement).value);
    if (status && status !== task.status) void setTaskStatus(task.id, status);
  }

  private dragStart(event: DragEvent, task: HouseholdTask): void {
    if (!event.dataTransfer) {
      event.preventDefault();
      return;
    }
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', task.id);
    this.draggingId = task.id;
  }

  private dragOver(event: DragEvent, status: TaskStatus): void {
    if (!event.dataTransfer?.types.includes('text/plain')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    this.dropStatus = status;
  }

  private dragLeave(event: DragEvent, status: TaskStatus): void {
    if (event.relatedTarget instanceof Node && (event.currentTarget as HTMLElement).contains(event.relatedTarget)) return;
    if (this.dropStatus === status) this.dropStatus = null;
  }

  private drop(event: DragEvent, status: TaskStatus, tasks: HouseholdTask[]): void {
    event.preventDefault();
    this.dropStatus = null;
    const task = tasks.find((item) => item.id === event.dataTransfer?.getData('text/plain'));
    if (task && task.status !== status) void setTaskStatus(task.id, status);
  }

  private async archiveTask(task: HouseholdTask): Promise<void> {
    try {
      await request(`/api/household/tasks/${encodeURIComponent(task.id)}/archive`, {
        method: 'PATCH',
        body: JSON.stringify({ archived: true }),
      });
      store.refresh(taskScopes);
      store.toast('Moved to the archive.');
    } catch (error) {
      store.toast(errorMessage(error, 'The board item could not be archived.'));
    }
  }

  private async restoreTask(task: HouseholdTask): Promise<void> {
    try {
      await request(`/api/household/tasks/${encodeURIComponent(task.id)}/archive`, {
        method: 'PATCH',
        body: JSON.stringify({ archived: false }),
      });
      store.refresh(taskScopes);
      store.toast('Restored to the Board.');
    } catch (error) {
      store.toast(errorMessage(error, 'The board item could not be restored.'));
    }
  }
}

customElements.define('board-page', BoardPage);
