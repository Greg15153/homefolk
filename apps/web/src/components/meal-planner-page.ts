import { html, type TemplateResult } from 'lit';
import { repeat } from 'lit/directives/repeat.js';
import { LightElement } from './light-element.js';
import type { MealPlanDialog } from './meal-plan-dialog.js';
import type { RecipesPage } from './recipes-page.js';
import { loadError, loadingStatus, photoOrPlaceholder, resourcesReady } from './templates.js';
import './meal-plan-dialog.js';
import './recipes-page.js';
import './shopping-page.js';
import { removePlanEntry } from '../actions.js';
import { request } from '../api-client.js';
import type { Meal, Member, PlanEntry, Slot } from '../portal-models.js';
import { store, StoreController } from '../portal-store.js';
import { ResourceController } from '../resource.js';
import {
  addDays, caloriesForDate, dateKey, errorMessage, parseDateKey, slotLabels, slots,
} from '../portal-view-helpers.js';

const shortDate = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
const rangeEnd = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const accessibleDate = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
const weekdayShort = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
const monthShort = new Intl.DateTimeFormat(undefined, { month: 'short' });

export class MealPlannerPage extends LightElement {
  static override properties = { weekStart: { state: true } };

  declare weekStart: string;

  constructor() {
    super();
    this.weekStart = store.currentWeekKey();
    new StoreController(this, ['session']);
    new ResourceController(this, () => [
      store.members, store.meals, store.plan.get(this.weekStart), store.plan.get(store.currentWeekKey()),
    ]);
  }

  protected override render(): TemplateResult {
    const plan = store.plan.get(this.weekStart);
    const required = [store.members, store.meals, plan];
    const ready = resourcesReady(required);
    const weekDates = Array.from({ length: 7 }, (_, index) => addDays(parseDateKey(this.weekStart), index));
    const range = `${shortDate.format(weekDates[0]!)} – ${rangeEnd.format(weekDates[6]!)}`;
    return html`<div class="planner-view">
      <section class="hero">
        <div><p class="eyebrow">YOUR HOUSEHOLD, IN SYNC</p><h1>This week, <span>at the table.</span></h1><p class="subheading">A little planning makes the whole week feel easier.</p></div>
        <div class="hero-actions"><button type="button" class="secondary add-recipe" @click=${this.addRecipe}><span aria-hidden="true">＋</span> Add a recipe</button><button type="button" class="primary add-meal" @click=${() => this.openMealDialog()}><span aria-hidden="true">＋</span> Plan a meal</button></div>
      </section>
      ${loadError(required)}
      <section class="week-toolbar" aria-label="Week navigation">
        <div><span class="week-label">WEEK OF</span><strong>${range}</strong></div>
        <div class="week-actions"><button type="button" class="icon-button previous-week" aria-label="Previous week" @click=${() => this.shiftWeek(-7)}><span aria-hidden="true">←</span></button><button type="button" class="today-button" @click=${() => { this.weekStart = store.currentWeekKey(); }}>Today</button><button type="button" class="icon-button next-week" aria-label="Next week" @click=${() => this.shiftWeek(7)}><span aria-hidden="true">→</span></button></div>
      </section>
      ${loadingStatus(required)}
      <section class="planner-grid" id="planner" aria-label="Weekly meal plan. On small screens, scroll horizontally to view all seven days." tabindex="0">
        ${ready ? weekDates.map((date) => this.renderDay(date, plan.data!)) : ''}
      </section>
      <recipes-page></recipes-page>
      <section class="bottom-grid">
        <shopping-page .weekStart=${this.weekStart}></shopping-page>
        ${this.renderCalories()}
      </section>
      <footer class="footer"><span>Made for the people around your table.</span></footer>
    </div>
    <meal-plan-dialog .meals=${store.meals.data ?? []} .members=${store.members.data ?? []} .weekDates=${weekDates.map(dateKey)}></meal-plan-dialog>`;
  }

  private renderDay(date: Date, entries: PlanEntry[]): TemplateResult {
    const key = dateKey(date);
    const members = store.members.data ?? [];
    const meals = store.meals.data ?? [];
    const dayEntries = entries.filter((entry) => entry.date === key);
    const today = key === store.todayKey();
    return html`<article class="day-column ${today ? 'is-today' : ''}">
      <header class="day-heading"><h2 class="day-name" aria-label="${accessibleDate.format(date)}${today ? ', today' : ''}">${weekdayShort.format(date)}</h2><span class="day-number">${date.getDate()}</span>${today ? html`<span class="today-dot" aria-hidden="true"></span>` : html`<span class="month">${monthShort.format(date)}</span>`}</header>
      <div class="day-meals">${slots.map((slot) => html`<section class="meal-slot"><h3>${slotLabels[slot]}</h3>${repeat(dayEntries.filter((entry) => entry.slot === slot), (entry) => entry.id, (entry) => this.renderEntry(entry, meals, members))}<button type="button" class="slot-add" aria-label="Add ${slotLabels[slot].toLowerCase()}" @click=${() => this.openMealDialog(key, slot)}>＋</button></section>`)}</div>
      <div class="day-calories"><span>Personal calories</span>${members.map((member) => {
        const total = caloriesForDate(entries, meals, member.id, key);
        return html`<span title="${member.displayName}: ${total} calories"><b>${member.displayName.slice(0, 1)}</b> ${total}</span>`;
      })}</div>
    </article>`;
  }

  private renderEntry(entry: PlanEntry, meals: Meal[], members: Member[]): TemplateResult {
    const meal = meals.find((item) => item.id === entry.mealId);
    if (!meal) return html``;
    return html`<article class="meal-card">
      <div class="meal-image">${photoOrPlaceholder(meal.photoUrl, html`<span class="meal-placeholder" aria-hidden="true">✳</span>`)}<button type="button" class="copy-entry" aria-label="Copy ${meal.name} to another day" title="Copy to another day" @click=${() => this.openMealDialog(undefined, undefined, entry)}>⧉</button><button type="button" class="remove-entry" aria-label="Remove ${meal.name}" @click=${() => void removePlanEntry(entry.id)}>×</button></div>
      <div class="meal-card-body"><h4>${meal.name}</h4><p>${meal.caloriesPerServing} cal <span>·</span> ${entry.servings} servings</p>
      <div class="portion-summary">${entry.portions.map((portion) => {
        const member = members.find((item) => item.id === portion.memberId);
        return member ? html`<span>${member.displayName.slice(0, 1)} ${portion.servings}</span>` : '';
      })}</div></div>
    </article>`;
  }

  private renderCalories(): TemplateResult {
    const members = store.members.data ?? [];
    const meals = store.meals.data ?? [];
    const entries = store.plan.get(store.currentWeekKey()).data ?? [];
    const todayKey = store.todayKey();
    return html`<section class="panel calories-panel" aria-labelledby="calories-heading">
      <div class="panel-heading"><div><p class="eyebrow">A GENTLE CHECK-IN</p><h2 id="calories-heading">Daily calorie goals</h2></div><span class="panel-icon" aria-hidden="true">◌</span></div>
      <p class="panel-note">Planned servings, just as a guide. Your goals are personal.</p>
      <div class="calorie-members">${members.map((member) => {
        const calories = caloriesForDate(entries, meals, member.id, todayKey);
        const percent = Math.min(100, Math.round((calories / member.dailyCalorieTarget) * 100));
        return html`<div class="calorie-member"><div class="member-label"><span class="member-avatar">${member.displayName.slice(0, 1)}</span><span>${member.displayName}</span><strong>${calories.toLocaleString()} <small>/ ${member.dailyCalorieTarget.toLocaleString()}</small></strong></div><label class="goal-field">Daily goal <input class="calorie-target" type="number" min="1" max="10000" step="50" .value=${String(member.dailyCalorieTarget)} aria-label="${member.displayName} daily calorie goal" ?disabled=${store.hasAccounts && member.id !== store.session?.memberId} @change=${(event: Event) => void this.updateCalorieTarget(member, event.currentTarget as HTMLInputElement)}> kcal</label><div class="progress-track"><span style="width:${percent}%"></span></div></div>`;
      })}</div>
      <p class="calorie-footnote">Targets are personal. Planned calories are estimates, not nutrition advice.</p>
    </section>`;
  }

  private shiftWeek(days: number): void {
    this.weekStart = dateKey(addDays(parseDateKey(this.weekStart), days));
  }

  private readonly addRecipe = (): void => {
    this.querySelector<RecipesPage>('recipes-page')?.openRecipeDialog();
  };

  private openMealDialog(date?: string, slot?: Slot, copiedEntry?: PlanEntry): void {
    void this.querySelector<MealPlanDialog>('meal-plan-dialog')?.open(date, slot, copiedEntry);
  }

  private async updateCalorieTarget(member: Member, input: HTMLInputElement): Promise<void> {
    try {
      await request(`/api/household/members/${encodeURIComponent(member.id)}/calorie-target`, {
        method: 'PUT',
        body: JSON.stringify({ dailyCalorieTarget: Number(input.value) }),
      });
    } catch (error) {
      store.toast(errorMessage(error, 'Could not update the calorie goal.'));
      input.value = String(member.dailyCalorieTarget);
    }
    store.refresh(['members']);
  }
}

customElements.define('meal-planner-page', MealPlannerPage);
