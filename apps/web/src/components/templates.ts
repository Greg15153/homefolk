import { html, nothing, type TemplateResult } from 'lit';
import type { WorkoutWeightUnit } from '../portal-models.js';
import { formatQuantity, memberInitials } from '../portal-view-helpers.js';
import type { Resource } from '../resource.js';

type AnyResource = Resource<unknown>;

export function resourcesReady(resources: readonly AnyResource[]): boolean {
  return resources.every((resource) => resource.data !== undefined);
}

export function loadError(resources: readonly AnyResource[]): TemplateResult | typeof nothing {
  const failed = resources.filter((resource) => resource.error);
  if (!failed.length) return nothing;
  return html`<div class="bootstrap-error error" role="alert">
    <span>${failed[0]!.error}</span>
    <button type="button" class="secondary retry" @click=${() => failed.forEach((resource) => void resource.retry())}>Retry loading</button>
  </div>`;
}

export function loadingStatus(resources: readonly AnyResource[]): TemplateResult | typeof nothing {
  if (resourcesReady(resources) || resources.some((resource) => resource.error)) return nothing;
  return html`<p class="page-status" role="status">Loading…</p>`;
}

export function photoOrPlaceholder(url: string | null, placeholder: TemplateResult): TemplateResult {
  return url ? html`<img src=${url} alt="" loading="lazy">` : placeholder;
}

export function taskAttribution(creator: string | null, assignee: string | null): TemplateResult {
  return html`<div class="task-attribution">
    <span class="task-person"><span class="task-avatar task-avatar-creator" aria-hidden="true">${memberInitials(creator)}</span><span>Created by ${creator ?? 'Unknown'}</span></span>
    ${assignee
    ? html`<span class="task-person"><span class="task-avatar task-avatar-assignee" aria-hidden="true">${memberInitials(assignee)}</span><span>Assigned to ${assignee}</span></span>`
    : html`<span class="task-unassigned">Unassigned</span>`}
  </div>`;
}

interface ExerciseSummary { name: string; sets: number; reps: number; weight: number; focusTags: string[] }

export function workoutExerciseItem(exercise: ExerciseSummary, unit: WorkoutWeightUnit): TemplateResult {
  const weight = exercise.weight === 0 ? 'Bodyweight' : `${formatQuantity(exercise.weight)} ${unit}`;
  return html`<li><div><strong>${exercise.name}</strong>${exercise.focusTags.length
    ? html`<div class="workout-focus-tags">${exercise.focusTags.map((tag) => html`<span class="workout-focus-tag">${tag}</span>`)}</div>`
    : nothing}</div><span>${exercise.sets} sets × ${exercise.reps} reps · ${weight}</span></li>`;
}
