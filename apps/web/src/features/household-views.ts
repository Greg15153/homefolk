import type { ChoreCadence, HouseholdChore, HouseholdTask, TaskStatus } from '../portal-models.js';
import { escapeHtml, memberInitials, taskDecoration } from '../portal-view-helpers.js';

const weekdayLabels = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const taskStatuses: TaskStatus[] = ['todo', 'in_progress', 'done'];
const taskStatusLabels: Record<TaskStatus, string> = {
  todo: 'To do',
  in_progress: 'In progress',
  done: 'Done',
};

function formatTaskDate(value: string, options: Intl.DateTimeFormatOptions): string {
  return new Date(`${value}T00:00:00`).toLocaleDateString(undefined, options);
}

export function renderTaskBoard(tasksForHousehold: HouseholdTask[], todayKey: string): string {
  return `<div class="task-columns">${taskStatuses.map((status) => {
    const tasks = tasksForHousehold.filter((task) => task.status === status);
    return `<section class="task-column task-column-${status}" data-task-status="${status}" aria-labelledby="task-column-${status}-heading">
      <header><h2 id="task-column-${status}-heading">${taskStatusLabels[status]}</h2><span>${tasks.length}</span></header>
      <div class="task-list">${tasks.length ? tasks.map((task) => {
        const dueDate = task.dueDate
          ? formatTaskDate(task.dueDate, { month: 'short', day: 'numeric', year: 'numeric' })
          : '';
        const overdue = Boolean(task.dueDate && task.dueDate < todayKey && task.status !== 'done');
        const creator = task.createdByDisplayName ? escapeHtml(task.createdByDisplayName) : 'Unknown';
        const assignee = task.assignedToDisplayName
          ? `<span class="task-person"><span class="task-avatar task-avatar-assignee" aria-hidden="true">${memberInitials(task.assignedToDisplayName)}</span><span>Assigned to ${escapeHtml(task.assignedToDisplayName)}</span></span>`
          : '<span class="task-unassigned">Unassigned</span>';
        return `<article class="task-card" draggable="true" data-task-id="${escapeHtml(task.id)}">
          <span class="task-watermark" aria-hidden="true">${taskDecoration(task)}</span>
          <div class="task-card-content">
            <div class="task-card-heading"><div class="task-title">${task.choreId ? '<span class="task-kind">Chore</span>' : ''}<h3>${escapeHtml(task.title)}</h3></div><div><button type="button" class="task-edit" data-task-id="${escapeHtml(task.id)}" aria-label="Edit ${escapeHtml(task.title)}">Edit</button><button type="button" class="task-archive" data-task-id="${escapeHtml(task.id)}" aria-label="Archive ${escapeHtml(task.title)}">Archive</button></div></div>
            ${task.description ? `<p>${escapeHtml(task.description)}</p>` : ''}
            ${dueDate ? `<p class="task-due ${overdue ? 'overdue' : ''}">${overdue ? 'Overdue · ' : task.choreId ? 'Due · ' : 'Reminder · '}${dueDate}</p>` : ''}
            <div class="task-attribution"><span class="task-person"><span class="task-avatar task-avatar-creator" aria-hidden="true">${memberInitials(task.createdByDisplayName)}</span><span>Created by ${creator}</span></span>${assignee}</div>
            <label class="task-status-label">Move to<select class="task-status" data-task-id="${escapeHtml(task.id)}" aria-label="Move ${escapeHtml(task.title)}">${taskStatuses.map((option) => `<option value="${option}" ${option === task.status ? 'selected' : ''}>${taskStatusLabels[option]}</option>`).join('')}</select></label>
          </div>
        </article>`;
      }).join('') : '<p class="task-empty">Nothing here yet.</p>'}</div>
    </section>`;
  }).join('')}</div>`;
}

export function renderChores(chores: HouseholdChore[]): string {
  if (!chores.length) return '<p class="chore-empty">No recurring chores yet. Add one to get started.</p>';
  return `<div class="chore-schedule-list">${chores.map((chore) => {
    const cadence: Record<ChoreCadence, string> = {
      daily: 'Every day',
      weekly: `Every ${weekdayLabels[chore.weekday ?? 0]}`,
    };
    const creator = chore.createdByDisplayName ?? 'Unknown';
    const assignee = chore.assignedToDisplayName
      ? `<span class="task-person"><span class="task-avatar task-avatar-assignee" aria-hidden="true">${memberInitials(chore.assignedToDisplayName)}</span><span>Assigned to ${escapeHtml(chore.assignedToDisplayName)}</span></span>`
      : '<span class="task-unassigned">Unassigned</span>';
    return `<article class="chore-schedule-card">
      <div class="chore-schedule-content">
        <div class="chore-schedule-heading"><div><h2>${escapeHtml(chore.title)}</h2><span class="chore-schedule-state ${chore.isActive ? 'is-active' : ''}">${chore.isActive ? 'Active' : 'Paused'}</span></div><div class="chore-schedule-actions"><button type="button" class="secondary chore-toggle" data-chore-id="${escapeHtml(chore.id)}" data-active="${!chore.isActive}">${chore.isActive ? 'Pause' : 'Resume'}</button><button type="button" class="chore-delete" data-chore-id="${escapeHtml(chore.id)}" aria-label="Delete ${escapeHtml(chore.title)} schedule">Delete</button></div></div>
        ${chore.description ? `<p>${escapeHtml(chore.description)}</p>` : ''}
        <div class="chore-schedule-details"><span>${cadence[chore.cadence]}</span><span>Next due <time datetime="${escapeHtml(chore.nextDueDate)}">${escapeHtml(new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(`${chore.nextDueDate}T00:00:00`)))}</time></span></div>
        <div class="task-attribution"><span class="task-person"><span class="task-avatar task-avatar-creator" aria-hidden="true">${memberInitials(creator)}</span><span>Created by ${escapeHtml(creator)}</span></span>${assignee}</div>
      </div>
    </article>`;
  }).join('')}</div>`;
}

export function renderMyDayTask(task: HouseholdTask, todayKey: string): string {
  const dueDate = task.dueDate === todayKey
    ? 'Due today'
    : task.dueDate && task.dueDate < todayKey
      ? `Overdue · ${formatTaskDate(task.dueDate, { month: 'short', day: 'numeric' })}`
      : task.dueDate
        ? `Due ${formatTaskDate(task.dueDate, { weekday: 'short', month: 'short', day: 'numeric' })}`
        : '';
  const assignedTo = task.assignedToMemberId ? 'Assigned to you' : 'Shared';
  return `<article class="my-day-task">
    <span class="my-day-task-icon" aria-hidden="true">${taskDecoration(task)}</span>
    <div class="my-day-task-details"><h3>${escapeHtml(task.title)}</h3>${task.description ? `<p>${escapeHtml(task.description)}</p>` : ''}<span class="my-day-task-meta ${task.dueDate && task.dueDate < todayKey ? 'is-overdue' : ''}">${escapeHtml(dueDate)} · ${assignedTo}</span></div>
    <label class="my-day-task-status">Move to<select class="task-status" data-task-id="${escapeHtml(task.id)}" aria-label="Move ${escapeHtml(task.title)}">${taskStatuses.map((status) => `<option value="${status}" ${status === task.status ? 'selected' : ''}>${taskStatusLabels[status]}</option>`).join('')}</select></label>
  </article>`;
}

export function renderArchivedTasks(tasks: HouseholdTask[], loading: boolean, error: string): string {
  if (loading) return '<p class="archive-message" role="status" aria-live="polite">Loading archived items…</p>';
  if (error) {
    return `<div class="archive-message"><p role="alert">${escapeHtml(error)}</p><button type="button" class="secondary retry-archive">Try again</button></div>`;
  }
  if (!tasks.length) return '<p class="archive-message">No archived notes or tasks yet.</p>';

  return `<div class="task-archive-list">${tasks.map((task) => {
    const creator = task.createdByDisplayName ? escapeHtml(task.createdByDisplayName) : 'Unknown';
    const assignee = task.assignedToDisplayName
      ? `<span class="task-person"><span class="task-avatar task-avatar-assignee" aria-hidden="true">${memberInitials(task.assignedToDisplayName)}</span><span>Assigned to ${escapeHtml(task.assignedToDisplayName)}</span></span>`
      : '<span class="task-unassigned">Unassigned</span>';
    const archivedDate = task.archivedAt
      ? new Date(task.archivedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
      : 'Date unavailable';
    const dueDate = task.dueDate
      ? formatTaskDate(task.dueDate, { month: 'short', day: 'numeric', year: 'numeric' })
      : '';
    return `<article class="task-card archived-task-card">
      <div class="task-card-content">
        <div class="task-card-heading"><div class="task-title">${task.choreId ? '<span class="task-kind">Chore</span>' : ''}<h3>${escapeHtml(task.title)}</h3></div><button type="button" class="task-restore" data-task-id="${escapeHtml(task.id)}">Restore</button></div>
        ${task.description ? `<p>${escapeHtml(task.description)}</p>` : ''}
        ${dueDate ? `<p class="task-due">Due ${escapeHtml(dueDate)}</p>` : ''}
        <p class="archive-meta"><span>${taskStatusLabels[task.status]}</span><span>Archived ${escapeHtml(archivedDate)}</span></p>
        <div class="task-attribution"><span class="task-person"><span class="task-avatar task-avatar-creator" aria-hidden="true">${memberInitials(task.createdByDisplayName)}</span><span>Created by ${creator}</span></span>${assignee}</div>
      </div>
    </article>`;
  }).join('')}</div>`;
}
