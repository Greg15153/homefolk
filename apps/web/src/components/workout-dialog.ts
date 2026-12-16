import { html, type TemplateResult } from 'lit';
import { keyed } from 'lit/directives/keyed.js';
import { repeat } from 'lit/directives/repeat.js';
import { LightElement } from './light-element.js';
import { request } from '../api-client.js';
import type { Member, WorkoutRoutine, WorkoutWeightUnit } from '../portal-models.js';
import { store } from '../portal-store.js';
import { errorMessage, weekdayLabels, workoutWeekdayOrder } from '../portal-view-helpers.js';

interface ExerciseRow { id: number; name: string; sets: string; reps: string; weight: string; focus: string }

const maxExercises = 30;

export class WorkoutDialog extends LightElement {
  static override properties = {
    members: { attribute: false },
    routine: { state: true },
    generation: { state: true },
    exercises: { state: true },
    error: { state: true },
    submitting: { state: true },
  };

  declare members: Member[];
  declare routine: WorkoutRoutine | null;
  declare generation: number;
  declare exercises: ExerciseRow[];
  declare error: string;
  declare submitting: boolean;
  private nextRowId = 1;

  constructor() {
    super();
    this.members = [];
    this.routine = null;
    this.generation = 0;
    this.exercises = [];
    this.error = '';
    this.submitting = false;
  }

  async open(routine?: WorkoutRoutine): Promise<void> {
    this.routine = routine ?? null;
    this.exercises = routine?.exercises.length
      ? routine.exercises.map((exercise) => ({
        id: this.nextRowId++,
        name: exercise.name,
        sets: String(exercise.sets),
        reps: String(exercise.reps),
        weight: String(exercise.weight),
        focus: exercise.focusTags.join(', '),
      }))
      : [this.blankExercise()];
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

  private blankExercise(): ExerciseRow {
    return { id: this.nextRowId++, name: '', sets: '3', reps: '10', weight: '0', focus: '' };
  }

  protected override render(): TemplateResult {
    const routine = this.routine;
    const choices = this.members.filter((member) => !store.hasAccounts || member.id === store.session?.memberId);
    const defaultMemberId = routine?.memberId
      ?? (choices.some((member) => member.id === store.myDayMemberId) ? store.myDayMemberId : choices[0]?.id ?? '');
    const todayWeekday = store.today().getDay();
    const weightUnit = routine?.weightUnit ?? store.profile.data?.defaultWeightUnit ?? 'lb';
    return html`<dialog class="workout-dialog" aria-labelledby="workout-dialog-title">
      ${keyed(this.generation, html`<form class="workout-form" @submit=${this.submit}>
        <div class="dialog-heading"><div><p class="eyebrow">A PLAN THAT MOVES WITH YOU</p><h2 id="workout-dialog-title">${routine ? 'Edit workout plan' : 'Add a workout plan'}</h2></div><button type="button" class="icon-button close-workout" aria-label="Close" @click=${() => this.close()}>×</button></div>
        <label>Workout group name<input name="name" maxlength="120" required placeholder="e.g. Leg Day" .value=${routine?.name ?? ''}></label>
        <label>For<select name="memberId" required>${choices.map((member) => html`<option value=${member.id} ?selected=${member.id === defaultMemberId}>${member.displayName}</option>`)}</select></label>
        <fieldset class="workout-day-fields"><legend>Repeat on</legend><div class="workout-weekday-options">${workoutWeekdayOrder.map((day) => html`<label><input type="checkbox" name="scheduleDay" value=${day} ?checked=${routine ? routine.scheduleDays.includes(day) : day === todayWeekday}><span>${weekdayLabels[day].slice(0, 3)}</span></label>`)}</div></fieldset>
        <label>Weight unit<select name="weightUnit"><option value="lb" ?selected=${weightUnit === 'lb'}>Pounds (lb)</option><option value="kg" ?selected=${weightUnit === 'kg'}>Kilograms (kg)</option></select></label>
        <section class="workout-exercise-editor">
          <div class="editor-section-heading"><div><strong>Exercises</strong><span>Include sets, reps, weight, and optional focus tags.</span></div><button type="button" class="secondary add-workout-exercise" @click=${this.addExercise}>＋ Add exercise</button></div>
          <div class="workout-exercise-list">${repeat(this.exercises, (row) => row.id, (row) => html`<div class="workout-exercise-row">
            <label class="workout-exercise-name">Exercise<input name="workoutExerciseName" maxlength="120" placeholder="e.g. Goblet squat" required .value=${row.name}></label>
            <label>Sets<input name="workoutExerciseSets" type="number" min="1" max="100" step="1" required .value=${row.sets}></label>
            <label>Reps<input name="workoutExerciseReps" type="number" min="1" max="1000" step="1" required .value=${row.reps}></label>
            <label>Weight<input name="workoutExerciseWeight" type="number" min="0" max="2000" step="0.5" required .value=${row.weight}></label>
            <label class="workout-exercise-focus">Focus tags <span>(optional, comma-separated)</span><input name="workoutExerciseFocus" maxlength="400" placeholder="Knee, cardio, hip…" .value=${row.focus}></label>
            <button type="button" class="row-remove" data-remove-workout-exercise aria-label="Remove exercise" @click=${() => this.removeExercise(row.id)}>×</button>
          </div>`)}</div>
        </section>
        <p class="form-hint">A weight of 0 is useful for bodyweight exercises.</p>
        <p class="dialog-error" role="alert">${this.error}</p>
        <button class="primary submit-workout" type="submit" ?disabled=${this.submitting}>${routine ? 'Save changes' : 'Save workout plan'}</button>
      </form>`)}
    </dialog>`;
  }

  private readonly addExercise = (): void => {
    if (this.exercises.length >= maxExercises) {
      store.toast(`A workout plan can have up to ${maxExercises} exercises.`);
      return;
    }
    this.exercises = [...this.exercises, this.blankExercise()];
  };

  private removeExercise(id: number): void {
    const remaining = this.exercises.filter((row) => row.id !== id);
    this.exercises = remaining.length ? remaining : [this.blankExercise()];
  }

  private readonly submit = async (event: SubmitEvent): Promise<void> => {
    event.preventDefault();
    const formData = new FormData(event.currentTarget as HTMLFormElement);
    const scheduleDays = formData.getAll('scheduleDay').map(Number);
    if (!scheduleDays.length) {
      this.error = 'Choose at least one day for this workout plan.';
      return;
    }
    const sets = formData.getAll('workoutExerciseSets');
    const reps = formData.getAll('workoutExerciseReps');
    const weights = formData.getAll('workoutExerciseWeight');
    const focus = formData.getAll('workoutExerciseFocus');
    const exercises = formData.getAll('workoutExerciseName').map((name, index) => ({
      name: String(name).trim(),
      sets: Number(sets[index]),
      reps: Number(reps[index]),
      weight: Number(weights[index]),
      focusTags: String(focus[index] ?? '').split(',').map((tag) => tag.trim()).filter(Boolean),
    }));
    const editing = this.routine;
    this.submitting = true;
    try {
      await request(editing ? `/api/workout-routines/${encodeURIComponent(editing.id)}` : '/api/workout-routines', {
        method: editing ? 'PUT' : 'POST',
        body: JSON.stringify({
          name: String(formData.get('name') ?? '').trim(),
          memberId: String(formData.get('memberId') ?? ''),
          scheduleDays,
          weightUnit: String(formData.get('weightUnit') ?? 'lb') as WorkoutWeightUnit,
          exercises,
        }),
      });
      this.close();
      store.refresh(['workouts']);
      store.toast(editing ? 'Workout plan updated.' : 'Workout plan added.');
    } catch (error) {
      this.error = errorMessage(error, 'The workout plan could not be saved.');
    }
    this.submitting = false;
  };
}

customElements.define('workout-dialog', WorkoutDialog);
