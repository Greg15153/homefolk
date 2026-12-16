import { html, type TemplateResult } from 'lit';
import { keyed } from 'lit/directives/keyed.js';
import { LightElement } from './light-element.js';
import { request } from '../api-client.js';
import type { Meal, Member, PlanEntry, Slot } from '../portal-models.js';
import { planScopes, store } from '../portal-store.js';
import { errorMessage, parseDateKey, slotLabels, slots } from '../portal-view-helpers.js';

const dayFormatter = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' });

export class MealPlanDialog extends LightElement {
  static override properties = {
    meals: { attribute: false },
    members: { attribute: false },
    weekDates: { attribute: false },
    generation: { state: true },
    defaults: { state: true },
    servings: { state: true },
    portions: { state: true },
    error: { state: true },
    submitting: { state: true },
  };

  declare meals: Meal[];
  declare members: Member[];
  declare weekDates: string[];
  declare generation: number;
  declare defaults: { mealId: string; date: string; slot: Slot };
  declare servings: string;
  declare portions: Record<string, string>;
  declare error: string;
  declare submitting: boolean;
  private evenlySplit = true;

  constructor() {
    super();
    this.meals = [];
    this.members = [];
    this.weekDates = [];
    this.generation = 0;
    this.defaults = { mealId: '', date: '', slot: 'breakfast' };
    this.servings = '2';
    this.portions = {};
    this.error = '';
    this.submitting = false;
  }

  async open(date?: string, slot?: Slot, copiedEntry?: PlanEntry): Promise<void> {
    const servings = copiedEntry?.servings ?? 2;
    const wantedDate = date ?? copiedEntry?.date ?? '';
    this.defaults = {
      mealId: copiedEntry?.mealId ?? this.meals[0]?.id ?? '',
      date: this.weekDates.includes(wantedDate) ? wantedDate : this.weekDates[0] ?? '',
      slot: slot ?? copiedEntry?.slot ?? 'breakfast',
    };
    this.servings = String(servings);
    this.portions = Object.fromEntries(this.members.map((member) => [
      member.id,
      String(copiedEntry?.portions.find((portion) => portion.memberId === member.id)?.servings ?? servings / this.members.length),
    ]));
    this.evenlySplit = true;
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

  protected override render(): TemplateResult {
    return html`<dialog class="meal-dialog" aria-labelledby="meal-dialog-title">
      ${keyed(this.generation, html`<form class="meal-form" @submit=${this.submit}>
        <div class="dialog-heading"><div><p class="eyebrow">ADD TO THE TABLE</p><h2 id="meal-dialog-title">Plan a meal</h2></div><button type="button" class="icon-button close-dialog" aria-label="Close" @click=${() => this.close()}>×</button></div>
        <label>Meal<select name="mealId" required>${this.meals.map((meal) => html`<option value=${meal.id} ?selected=${meal.id === this.defaults.mealId}>${meal.name} · ${meal.caloriesPerServing} cal / serving</option>`)}</select></label>
        <div class="form-row">
          <label>Day<select name="date">${this.weekDates.map((key) => html`<option value=${key} ?selected=${key === this.defaults.date}>${dayFormatter.format(parseDateKey(key))}</option>`)}</select></label>
          <label>Meal time<select name="slot">${slots.map((slot) => html`<option value=${slot} ?selected=${slot === this.defaults.slot}>${slotLabels[slot]}</option>`)}</select></label>
        </div>
        <label>Total servings<input name="servings" type="number" min="0.5" max="100" step="0.5" .value=${this.servings} required @input=${this.changeServings}></label>
        <fieldset class="portion-fields"><legend>Split the servings</legend>${this.members.map((member) => html`<label>${member.displayName}<input name=${`portion-${member.id}`} type="number" min="0" max="100" step="0.25" .value=${this.portions[member.id] ?? ''} required @input=${(event: Event) => this.changePortion(member.id, event)}></label>`)}</fieldset>
        <p class="form-hint">The portions should add up to the total servings. They start split evenly.</p>
        <p class="dialog-error" role="alert">${this.error}</p>
        <button class="primary submit-meal" type="submit" ?disabled=${this.submitting}>Add to this week</button>
      </form>`)}
    </dialog>`;
  }

  private readonly changeServings = (event: Event): void => {
    this.servings = (event.currentTarget as HTMLInputElement).value;
    if (!this.evenlySplit || !this.members.length) return;
    const perMember = String(Number(this.servings) / this.members.length);
    this.portions = Object.fromEntries(this.members.map((member) => [member.id, perMember]));
  };

  private changePortion(memberId: string, event: Event): void {
    this.evenlySplit = false;
    this.portions = { ...this.portions, [memberId]: (event.currentTarget as HTMLInputElement).value };
  }

  private readonly submit = async (event: SubmitEvent): Promise<void> => {
    event.preventDefault();
    const formData = new FormData(event.currentTarget as HTMLFormElement);
    const servings = Number(formData.get('servings'));
    const portions = this.members.map((member) => ({
      memberId: member.id,
      servings: Number(formData.get(`portion-${member.id}`)),
    }));
    if (Math.abs(portions.reduce((sum, portion) => sum + portion.servings, 0) - servings) > 0.001) {
      this.error = 'Member portions need to add up to the total servings.';
      return;
    }
    this.submitting = true;
    try {
      await request('/api/plan-entries', {
        method: 'POST',
        body: JSON.stringify({
          mealId: formData.get('mealId'),
          date: formData.get('date'),
          slot: formData.get('slot'),
          servings,
          portions,
        }),
      });
      this.close();
      store.refresh(planScopes);
    } catch (error) {
      this.error = errorMessage(error, 'The meal could not be added.');
    }
    this.submitting = false;
  };
}

customElements.define('meal-plan-dialog', MealPlanDialog);
