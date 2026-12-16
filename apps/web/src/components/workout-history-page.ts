import { html, type TemplateResult } from 'lit';
import { repeat } from 'lit/directives/repeat.js';
import { LightElement } from './light-element.js';
import { workoutExerciseItem } from './templates.js';
import type { WorkoutCompletion } from '../portal-models.js';
import { store } from '../portal-store.js';
import { ResourceController } from '../resource.js';
import { parseDateKey } from '../portal-view-helpers.js';

const completionDate = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });

export class WorkoutHistoryPage extends LightElement {
  constructor() {
    super();
    new ResourceController(this, () => [store.workoutHistory]);
  }

  protected override render(): TemplateResult {
    const history = store.workoutHistory;
    const entries = history.data ?? [];
    let message = '';
    if (history.error) message = history.error;
    else if (history.loading) message = 'Loading workout history…';
    else if (history.data && !entries.length) message = 'No completed workouts yet. Finished sessions will be saved here.';
    return html`<section class="workout-history-view" id="workout-history" aria-labelledby="workout-history-heading">
      <div class="history-heading"><div><p class="eyebrow">EFFORT, REMEMBERED</p><h1 id="workout-history-heading">Workout <span>history.</span></h1><p class="subheading">Completed sessions keep a snapshot of the plan you followed.</p></div></div>
      <div class="workout-history-list">${repeat(entries, (entry) => entry.id, (entry) => this.renderEntry(entry))}</div>
      <p class="workout-history-message" role=${history.error ? 'alert' : 'status'} aria-live="polite">${message}</p>
      ${history.error && !history.loading ? html`<button type="button" class="secondary retry-workout-history" @click=${() => void history.retry()}>Retry loading workout history</button>` : ''}
      ${history.cursor && !history.loading ? html`<button type="button" class="secondary load-older-workouts" @click=${() => void history.loadMore()}>Load older workouts</button>` : ''}
    </section>`;
  }

  private renderEntry(entry: WorkoutCompletion): TemplateResult {
    return html`<article class="workout-history-card">
      <div class="workout-plan-heading"><div><p class="eyebrow">${completionDate.format(parseDateKey(entry.date))} · ${entry.memberName}</p><h2>${entry.routineName}</h2></div><span class="workout-completed-label">Completed</span></div>
      <ul class="workout-exercise-summary">${entry.exercises.map((exercise) => workoutExerciseItem(exercise, exercise.weightUnit))}</ul>
    </article>`;
  }
}

customElements.define('workout-history-page', WorkoutHistoryPage);
