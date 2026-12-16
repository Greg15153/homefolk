import type { WorkoutCompletion, WorkoutRoutine } from '../portal-models.js';
import { escapeHtml } from '../portal-view-helpers.js';

const weekdayLabels = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const workoutWeekdayOrder = [1, 2, 3, 4, 5, 6, 0];

export function renderWorkoutPlans(
  routines: WorkoutRoutine[],
  formatQuantity: (quantity: number) => string,
): string {
  if (!routines.length) {
    return '<p class="workout-empty">No workout plans yet. Add a routine to start building your week.</p>';
  }

  return routines.map((routine) => {
    const schedule = workoutWeekdayOrder
      .filter((day) => routine.scheduleDays.includes(day))
      .map((day) => weekdayLabels[day])
      .join(' · ');
    const exercises = routine.exercises.map((exercise) => {
      const weight = exercise.weight === 0 ? 'Bodyweight' : `${formatQuantity(exercise.weight)} ${routine.weightUnit}`;
      const tags = exercise.focusTags.length
        ? `<div class="workout-focus-tags">${exercise.focusTags.map((tag) => `<span class="workout-focus-tag">${escapeHtml(tag)}</span>`).join('')}</div>`
        : '';
      return `<li><div><strong>${escapeHtml(exercise.name)}</strong>${tags}</div><span>${exercise.sets} sets × ${exercise.reps} reps · ${weight}</span></li>`;
    }).join('');
    return `<article class="workout-plan-card ${routine.isActive ? '' : 'is-paused'}">
      <div class="workout-plan-heading">
        <div><p class="eyebrow">${escapeHtml(routine.memberName)}’S PLAN</p><h2>${escapeHtml(routine.name)}</h2><span class="workout-schedule">${escapeHtml(schedule)}</span></div>
        <div class="workout-plan-actions">
          <button type="button" class="secondary edit-workout" data-workout-id="${escapeHtml(routine.id)}">Edit</button>
          <button type="button" class="secondary toggle-workout" data-workout-id="${escapeHtml(routine.id)}" data-active="${!routine.isActive}">${routine.isActive ? 'Pause' : 'Resume'}</button>
          <button type="button" class="workout-delete" data-workout-id="${escapeHtml(routine.id)}" aria-label="Delete ${escapeHtml(routine.name)} plan">Delete</button>
        </div>
      </div>
      ${routine.isActive ? '' : '<span class="workout-paused-label">Paused</span>'}
      <ul class="workout-exercise-summary">${exercises}</ul>
    </article>`;
  }).join('');
}

export function renderWorkoutCompletion(
  entry: WorkoutCompletion,
  formatQuantity: (quantity: number) => string,
): string {
  const date = new Date(`${entry.date}T00:00:00`);
  const exercises = entry.exercises.map((exercise) => {
    const weight = exercise.weight === 0 ? 'Bodyweight' : `${formatQuantity(exercise.weight)} ${exercise.weightUnit}`;
    const tags = exercise.focusTags.length
      ? `<div class="workout-focus-tags">${exercise.focusTags.map((tag) => `<span class="workout-focus-tag">${escapeHtml(tag)}</span>`).join('')}</div>`
      : '';
    return `<li><div><strong>${escapeHtml(exercise.name)}</strong>${tags}</div><span>${exercise.sets} sets × ${exercise.reps} reps · ${weight}</span></li>`;
  }).join('');
  return `<article class="workout-history-card">
    <div class="workout-plan-heading"><div><p class="eyebrow">${escapeHtml(new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }).format(date))} · ${escapeHtml(entry.memberName)}</p><h2>${escapeHtml(entry.routineName)}</h2></div><span class="workout-completed-label">Completed</span></div>
    <ul class="workout-exercise-summary">${exercises}</ul>
  </article>`;
}
