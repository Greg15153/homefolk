import type { HouseholdTask, WorkoutExercise } from './portal-models.js';

export function mondayOf(date: Date): Date {
  const monday = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  return monday;
}

export function dateKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character] ?? character);
}

export function taskDecoration(task: Pick<HouseholdTask, 'title' | 'description'>): string {
  const text = `${task.title} ${task.description}`.toLocaleLowerCase();
  if (/\b(laundry|washer|dryer|wash clothes|fold clothes)\b/.test(text)) return '🧺';
  if (/\b(dishes|dishwashing|sink|kitchen cleanup|wipe counters)\b/.test(text)) return '🧽';
  if (/\b(mop|sweep|vacuum|floor)\b/.test(text)) return '🧹';
  if (/\b(trash|garbage|recycl\w*)\b/.test(text)) return '♻️';
  if (/\b(shop|grocer|market)\b/.test(text)) return '🛒';
  if (/\b(plant|garden)\b/.test(text)) return '🪴';
  if (/\b(dog|cat|pet|litter)\b/.test(text)) return '🐾';
  if (/\b(repair|fix|bulb|replace|install)\b/.test(text)) return '🔧';
  if (/\b(cook|meal|dinner|recipe)\b/.test(text)) return '🍲';
  return '📌';
}

export function memberInitials(displayName: string | null): string {
  if (!displayName?.trim()) return '?';
  return displayName.trim().split(/\s+/).slice(0, 2).map((part) => part[0]!.toUpperCase()).join('');
}

export function ingredientRow(): string {
  return `<div class="ingredient-row">
    <label>Amount<input name="ingredient-quantity" type="number" min="0" max="10000" step="any" placeholder="1"></label>
    <label>Unit<input name="ingredient-unit" list="ingredient-units" maxlength="32" placeholder="can"></label>
    <label class="ingredient-name">Ingredient<input name="ingredient-name" maxlength="120" placeholder="Tomatoes"></label>
    <label>Variation <span>(optional)</span><input name="ingredient-variant" maxlength="120" placeholder="chopped, whole…"></label>
    <button type="button" class="row-remove" data-remove-ingredient aria-label="Remove ingredient">×</button>
  </div>`;
}

export function stepRow(number: number): string {
  return `<div class="step-row"><span class="step-number">${number}</span><textarea name="step" rows="2" maxlength="2000" placeholder="Describe this step…"></textarea><button type="button" class="row-remove" data-remove-step aria-label="Remove step">×</button></div>`;
}

export function workoutExerciseRow(exercise?: WorkoutExercise): string {
  return `<div class="workout-exercise-row">
    <label class="workout-exercise-name">Exercise<input name="workoutExerciseName" maxlength="120" value="${escapeHtml(exercise?.name ?? '')}" placeholder="e.g. Goblet squat" required></label>
    <label>Sets<input name="workoutExerciseSets" type="number" min="1" max="100" step="1" value="${exercise?.sets ?? 3}" required></label>
    <label>Reps<input name="workoutExerciseReps" type="number" min="1" max="1000" step="1" value="${exercise?.reps ?? 10}" required></label>
    <label>Weight<input name="workoutExerciseWeight" type="number" min="0" max="2000" step="0.5" value="${exercise?.weight ?? 0}" required></label>
    <label class="workout-exercise-focus">Focus tags <span>(optional, comma-separated)</span><input name="workoutExerciseFocus" maxlength="400" value="${escapeHtml(exercise?.focusTags.join(', ') ?? '')}" placeholder="Knee, cardio, hip…"></label>
    <button type="button" class="row-remove" data-remove-workout-exercise aria-label="Remove exercise">×</button>
  </div>`;
}
