import { html, nothing, type TemplateResult } from 'lit';
import { repeat } from 'lit/directives/repeat.js';
import { LightElement } from './light-element.js';
import { confirmAction } from './confirm-dialog.js';
import type { WorkoutDialog } from './workout-dialog.js';
import { loadError, loadingStatus, resourcesReady, workoutExerciseItem } from './templates.js';
import './workout-dialog.js';
import { request } from '../api-client.js';
import type { WorkoutRoutine } from '../portal-models.js';
import { store, StoreController } from '../portal-store.js';
import { ResourceController } from '../resource.js';
import { errorMessage, weekdayLabels, workoutWeekdayOrder } from '../portal-view-helpers.js';

export class WorkoutsPage extends LightElement {
  constructor() {
    super();
    new StoreController(this, ['session']);
    new ResourceController(this, () => [store.workouts, store.members, store.profile]);
  }

  protected override render(): TemplateResult {
    const required = [store.workouts, store.members];
    return html`<section class="workout-view" id="workouts" aria-labelledby="workouts-heading">
      <div class="history-heading"><div><p class="eyebrow">YOUR ROUTINE, YOUR PACE</p><h1 id="workouts-heading">Workout <span>plans.</span></h1><p class="subheading">Build personal routines and choose the days they repeat.</p></div><button type="button" class="primary section-action add-workout" @click=${() => this.openDialog()}><span class="section-action-icon" aria-hidden="true">＋</span> Add a workout</button></div>
      ${loadError(required)}
      ${loadingStatus(required)}
      ${resourcesReady(required) ? html`<div class="workout-plan-list">${this.renderPlans(store.workouts.data!.routines)}</div>` : nothing}
    </section>
    <workout-dialog .members=${store.members.data ?? []}></workout-dialog>`;
  }

  private renderPlans(routines: WorkoutRoutine[]): TemplateResult {
    if (!routines.length) return html`<p class="workout-empty">No workout plans yet. Add a routine to start building your week.</p>`;
    return html`${repeat(routines, (routine) => routine.id, (routine) => html`<article class="workout-plan-card ${routine.isActive ? '' : 'is-paused'}">
      <div class="workout-plan-heading">
        <div><p class="eyebrow">${routine.memberName}’S PLAN</p><h2>${routine.name}</h2><span class="workout-schedule">${workoutWeekdayOrder.filter((day) => routine.scheduleDays.includes(day)).map((day) => weekdayLabels[day]).join(' · ')}</span></div>
        <div class="workout-plan-actions">
          <button type="button" class="secondary edit-workout" @click=${() => this.openDialog(routine)}>Edit</button>
          <button type="button" class="secondary toggle-workout" @click=${() => void this.setActive(routine, !routine.isActive)}>${routine.isActive ? 'Pause' : 'Resume'}</button>
          <button type="button" class="workout-delete" aria-label="Delete ${routine.name} plan" @click=${() => void this.deleteRoutine(routine)}>Delete</button>
        </div>
      </div>
      ${routine.isActive ? nothing : html`<span class="workout-paused-label">Paused</span>`}
      <ul class="workout-exercise-summary">${routine.exercises.map((exercise) => workoutExerciseItem(exercise, routine.weightUnit))}</ul>
    </article>`)}`;
  }

  private openDialog(routine?: WorkoutRoutine): void {
    void this.querySelector<WorkoutDialog>('workout-dialog')?.open(routine);
  }

  private async setActive(routine: WorkoutRoutine, active: boolean): Promise<void> {
    try {
      await request(`/api/workout-routines/${encodeURIComponent(routine.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ active }),
      });
      store.refresh(['workouts']);
      store.toast(active ? 'Workout plan resumed.' : 'Workout plan paused.');
    } catch (error) {
      store.toast(errorMessage(error, 'The workout plan could not be updated.'));
    }
  }

  private async deleteRoutine(routine: WorkoutRoutine): Promise<void> {
    const confirmed = await confirmAction({
      heading: `Delete "${routine.name}"?`,
      message: 'Its completion history will be kept.',
      confirmLabel: 'Delete workout plan',
      danger: true,
    });
    if (!confirmed) return;
    try {
      await request(`/api/workout-routines/${encodeURIComponent(routine.id)}`, { method: 'DELETE' });
      store.refresh(['workouts']);
      store.toast('Workout plan deleted. Its history was kept.');
    } catch (error) {
      store.toast(errorMessage(error, 'The workout plan could not be deleted.'));
    }
  }
}

customElements.define('workouts-page', WorkoutsPage);
