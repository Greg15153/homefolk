import { html, nothing, type TemplateResult } from 'lit';
import { LightElement } from './light-element.js';
import { shoppingList } from './shopping-list.js';
import { loadError, loadingStatus, photoOrPlaceholder, resourcesReady } from './templates.js';
import { completeWorkout, setTaskStatus } from '../actions.js';
import type { HouseholdTask, Member, TaskStatus } from '../portal-models.js';
import { store, StoreController } from '../portal-store.js';
import { ResourceController } from '../resource.js';
import {
  addDays, dateKey, formatDate, formatQuantity, slotLabels, slots, taskDecoration, taskStatuses, taskStatusLabels,
} from '../portal-view-helpers.js';

const headingDate = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric' });

export class MyDayPage extends LightElement {
  constructor() {
    super();
    new StoreController(this, ['session', 'my-day']);
    new ResourceController(this, () => [
      store.members, store.tasks, store.workouts, store.meals,
      store.plan.get(store.currentWeekKey()), store.shopping.get(store.currentWeekKey()),
    ]);
  }

  protected override render(): TemplateResult {
    const weekKey = store.currentWeekKey();
    const plan = store.plan.get(weekKey);
    const shopping = store.shopping.get(weekKey);
    const required = [store.members, store.tasks, store.workouts, store.meals, plan, shopping];
    const members = store.members.data ?? [];
    const member = members.find((item) => item.id === store.myDayMemberId);
    return html`<section class="my-day-view" id="my-day" aria-labelledby="my-day-heading">
      ${this.renderHeading(members, member)}
      ${loadError(required)}
      ${loadingStatus(required)}
      ${resourcesReady(required) ? (member ? this.renderDay(member) : this.renderPrompt()) : nothing}
    </section>`;
  }

  private renderHeading(members: Member[], member: Member | undefined): TemplateResult {
    const picker = store.hasAccounts
      ? html`<span class="my-day-profile">Your profile: ${member?.displayName ?? ''}</span>`
      : html`<label class="my-day-profile">Your profile<select class="my-day-member-select" aria-label="Choose your household profile" @change=${(event: Event) => store.setMyDayMember((event.currentTarget as HTMLSelectElement).value)}><option value="" disabled ?selected=${!member}>Choose a household member</option>${members.map((item) => html`<option value=${item.id} ?selected=${item.id === member?.id}>${item.displayName}</option>`)}</select></label>`;
    return html`<header class="my-day-heading"><div><p class="eyebrow">YOUR DAY, IN ONE PLACE</p><h1 id="my-day-heading">My <span>day.</span></h1><p class="subheading">${headingDate.format(store.today())} · Today, plus what’s coming up this week.</p></div>${picker}</header>`;
  }

  private renderPrompt(): TemplateResult {
    return html`<div class="my-day-profile-prompt"><span aria-hidden="true">⌂</span><h2>Choose your household profile</h2><p>We’ll show your meals, workouts, and assigned tasks first, along with shared household tasks.</p></div>`;
  }

  private renderDay(member: Member): TemplateResult {
    const today = store.today();
    const todayKey = dateKey(today);
    const nextWeekKey = dateKey(addDays(today, 7));
    const weekKey = store.currentWeekKey();
    const relevantTasks = (store.tasks.data ?? []).filter((task) =>
      task.status !== 'done' && (!task.assignedToMemberId || task.assignedToMemberId === member.id));
    const byDueDate = (left: HouseholdTask, right: HouseholdTask): number => left.dueDate!.localeCompare(right.dueDate!);
    const mustDo = relevantTasks.filter((task) => task.dueDate !== null && task.dueDate <= todayKey).sort(byDueDate);
    const upcoming = relevantTasks.filter((task) => task.dueDate !== null && task.dueDate > todayKey && task.dueDate <= nextWeekKey).sort(byDueDate);
    const meals = store.meals.data ?? [];
    const todayEntries = (store.plan.get(weekKey).data ?? [])
      .filter((entry) => entry.date === todayKey)
      .sort((left, right) => slots.indexOf(left.slot) - slots.indexOf(right.slot));
    const { routines, todayCompletions } = store.workouts.data!;
    const todayWorkouts = routines.filter((routine) =>
      routine.isActive && routine.memberId === member.id && routine.scheduleDays.includes(today.getDay()));
    const shoppingItems = store.shopping.get(weekKey).data ?? [];

    return html`<div class="my-day-grid">
      <section class="my-day-panel" aria-labelledby="must-do-heading">
        <div class="my-day-panel-heading"><div><p class="eyebrow">KEEP TODAY MOVING</p><h2 id="must-do-heading">Must do today</h2></div><span class="my-day-count">${mustDo.length}</span></div>
        ${mustDo.length
    ? html`<div class="my-day-task-list">${mustDo.map((task) => this.renderTask(task, todayKey))}</div>`
    : html`<p class="my-day-empty">Nothing due today. Enjoy the breathing room.</p>`}
      </section>
      <section class="my-day-panel" aria-labelledby="today-meals-heading">
        <div class="my-day-panel-heading"><div><p class="eyebrow">AT THE TABLE</p><h2 id="today-meals-heading">Meals today</h2></div><span class="my-day-count">${todayEntries.length}</span></div>
        ${todayEntries.length
    ? html`<div class="my-day-meal-list">${todayEntries.map((entry) => {
      const meal = meals.find((item) => item.id === entry.mealId);
      if (!meal) return nothing;
      const portion = entry.portions.find((item) => item.memberId === member.id);
      return html`<article class="my-day-meal"><div class="my-day-meal-image">${photoOrPlaceholder(meal.photoUrl, html`<span aria-hidden="true">✳</span>`)}</div><div><span class="my-day-meal-slot">${slotLabels[entry.slot]}</span><h3>${meal.name}</h3><p>${portion
        ? `${formatQuantity(portion.servings)} servings for you · ${Math.round(portion.servings * meal.caloriesPerServing).toLocaleString()} cal`
        : 'Your portion is not set'}</p></div></article>`;
    })}</div>`
    : html`<p class="my-day-empty">No meals planned for today yet.</p>`}
      </section>
      <section class="my-day-panel my-day-workouts" aria-labelledby="today-workouts-heading">
        <div class="my-day-panel-heading"><div><p class="eyebrow">TIME TO MOVE</p><h2 id="today-workouts-heading">Today’s workouts</h2></div><span class="my-day-count">${todayWorkouts.length}</span></div>
        ${todayWorkouts.length
    ? html`<div class="my-day-workout-list">${todayWorkouts.map((routine) => {
      const completed = todayCompletions.includes(routine.id);
      return html`<article class="my-day-workout ${completed ? 'is-completed' : ''}">
        <div class="my-day-workout-heading"><div><span class="my-day-workout-icon" aria-hidden="true">🏋️</span><h3>${routine.name}</h3></div><button type="button" class=${completed ? 'workout-completed-label' : 'primary complete-workout'} ?disabled=${completed} @click=${() => void completeWorkout(routine.id)}>${completed ? 'Completed' : 'Mark complete'}</button></div>
        <ul>${routine.exercises.map((exercise) => html`<li><strong>${exercise.name}</strong><span>${exercise.sets} × ${exercise.reps} · ${exercise.weight === 0 ? 'Bodyweight' : `${formatQuantity(exercise.weight)} ${routine.weightUnit}`}${exercise.focusTags.length ? ` · ${exercise.focusTags.join(', ')}` : ''}</span></li>`)}</ul>
      </article>`;
    })}</div>`
    : html`<p class="my-day-empty">No workouts planned for today.</p>`}
      </section>
      <section class="my-day-panel my-day-upcoming" aria-labelledby="upcoming-tasks-heading">
        <div class="my-day-panel-heading"><div><p class="eyebrow">A LITTLE LOOK AHEAD</p><h2 id="upcoming-tasks-heading">Coming up · next 7 days</h2></div><span class="my-day-count">${upcoming.length}</span></div>
        ${upcoming.length
    ? html`<div class="my-day-task-list">${upcoming.map((task) => this.renderTask(task, todayKey))}</div>`
    : html`<p class="my-day-empty">No upcoming tasks for you this week.</p>`}
      </section>
      <section class="my-day-panel my-day-shopping" aria-labelledby="my-day-shopping-heading">
        <div class="my-day-panel-heading"><div><p class="eyebrow">FROM THIS WEEK’S MEALS</p><h2 id="my-day-shopping-heading">Shopping list</h2></div><span class="my-day-count">${shoppingItems.filter((item) => !item.checked).length} left</span></div>
        ${shoppingList(shoppingItems, weekKey)}
      </section>
    </div>`;
  }

  private renderTask(task: HouseholdTask, todayKey: string): TemplateResult {
    const dueDate = task.dueDate === todayKey
      ? 'Due today'
      : task.dueDate && task.dueDate < todayKey
        ? `Overdue · ${formatDate(task.dueDate, { month: 'short', day: 'numeric' })}`
        : task.dueDate
          ? `Due ${formatDate(task.dueDate, { weekday: 'short', month: 'short', day: 'numeric' })}`
          : '';
    return html`<article class="my-day-task">
      <span class="my-day-task-icon" aria-hidden="true">${taskDecoration(task)}</span>
      <div class="my-day-task-details"><h3>${task.title}</h3>${task.description ? html`<p>${task.description}</p>` : nothing}<span class="my-day-task-meta ${task.dueDate && task.dueDate < todayKey ? 'is-overdue' : ''}">${dueDate} · ${task.assignedToMemberId ? 'Assigned to you' : 'Shared'}</span></div>
      <label class="my-day-task-status">Move to<select class="task-status" aria-label="Move ${task.title}" @change=${(event: Event) => this.changeStatus(task, event)}>${taskStatuses.map((status) => html`<option value=${status} ?selected=${status === task.status}>${taskStatusLabels[status]}</option>`)}</select></label>
    </article>`;
  }

  private changeStatus(task: HouseholdTask, event: Event): void {
    const status: TaskStatus | undefined = taskStatuses.find((candidate) => candidate === (event.currentTarget as HTMLSelectElement).value);
    if (status && status !== task.status) void setTaskStatus(task.id, status);
  }
}

customElements.define('my-day-page', MyDayPage);
