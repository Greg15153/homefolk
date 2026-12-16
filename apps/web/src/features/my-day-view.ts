import type { PortalData, PortalSession } from '../portal-models.js';
import { renderMyDayTask } from './household-views.js';
import { renderShoppingList } from './meal-views.js';
import { dateKey, escapeHtml } from '../portal-view-helpers.js';

const slots = ['breakfast', 'lunch', 'dinner'] as const;
const slotLabels = { breakfast: 'Breakfast', lunch: 'Lunch', dinner: 'Dinner' } as const;

export function renderMyDay(
  data: PortalData,
  session: PortalSession | null,
  memberId: string,
  today: Date,
  formatQuantity: (quantity: number) => string,
): string {
  const member = data.household.members.find((item) => item.id === memberId);
  const todayKey = dateKey(today);
  const nextWeek = new Date(today);
  nextWeek.setDate(nextWeek.getDate() + 7);
  const nextWeekKey = dateKey(nextWeek);
  const profileOptions = data.household.members.map((item) => `<option value="${escapeHtml(item.id)}" ${item.id === member?.id ? 'selected' : ''}>${escapeHtml(item.displayName)}</option>`).join('');
  const profilePicker = session?.authMode === 'oidc'
    ? `<span class="my-day-profile">Your profile: ${escapeHtml(member?.displayName ?? '')}</span>`
    : `<label class="my-day-profile">Your profile<select class="my-day-member-select" aria-label="Choose your household profile"><option value="" disabled ${member ? '' : 'selected'}>Choose a household member</option>${profileOptions}</select></label>`;
  const heading = `<header class="my-day-heading"><div><p class="eyebrow">YOUR DAY, IN ONE PLACE</p><h1 id="my-day-heading">My <span>day.</span></h1><p class="subheading">${escapeHtml(new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric' }).format(today))} · Today, plus what’s coming up this week.</p></div>${profilePicker}</header>`;
  if (!member) {
    return `${heading}<div class="my-day-profile-prompt"><span aria-hidden="true">⌂</span><h2>Choose your household profile</h2><p>We’ll show your meals, workouts, and assigned tasks first, along with shared household tasks.</p></div>`;
  }

  const relevantTasks = data.tasks.filter((task) =>
    task.status !== 'done' && (!task.assignedToMemberId || task.assignedToMemberId === member.id));
  const mustDoTasks = relevantTasks
    .filter((task) => task.dueDate !== null && task.dueDate <= todayKey)
    .sort((left, right) => left.dueDate!.localeCompare(right.dueDate!));
  const upcomingTasks = relevantTasks
    .filter((task) => task.dueDate !== null && task.dueDate > todayKey && task.dueDate <= nextWeekKey)
    .sort((left, right) => left.dueDate!.localeCompare(right.dueDate!));
  const todayEntries = data.entries
    .filter((entry) => entry.date === todayKey)
    .sort((left, right) => slots.indexOf(left.slot) - slots.indexOf(right.slot));
  const todayWorkouts = data.workoutRoutines
    .filter((routine) => routine.isActive && routine.memberId === member.id && routine.scheduleDays.includes(today.getDay()));
  const completedWorkoutIds = new Set(data.todayWorkoutCompletions);
  const workoutCards = todayWorkouts.map((routine) => {
    const completed = completedWorkoutIds.has(routine.id);
    const exercises = routine.exercises.map((exercise) => {
      const weight = exercise.weight === 0 ? 'Bodyweight' : `${formatQuantity(exercise.weight)} ${routine.weightUnit}`;
      const focus = exercise.focusTags.length ? ` · ${exercise.focusTags.map(escapeHtml).join(', ')}` : '';
      return `<li><strong>${escapeHtml(exercise.name)}</strong><span>${exercise.sets} × ${exercise.reps} · ${weight}${focus}</span></li>`;
    }).join('');
    return `<article class="my-day-workout ${completed ? 'is-completed' : ''}">
      <div class="my-day-workout-heading"><div><span class="my-day-workout-icon" aria-hidden="true">🏋️</span><h3>${escapeHtml(routine.name)}</h3></div><button type="button" class="${completed ? 'workout-completed-label' : 'primary complete-workout'}" data-workout-id="${escapeHtml(routine.id)}" ${completed ? 'disabled' : ''}>${completed ? 'Completed' : 'Mark complete'}</button></div>
      <ul>${exercises}</ul>
    </article>`;
  }).join('');
  const mealCards = todayEntries.map((entry) => {
    const meal = data.meals.find((item) => item.id === entry.mealId);
    if (!meal) return '';
    const portion = entry.portions.find((item) => item.memberId === member.id);
    const photo = meal.photoUrl
      ? `<img src="${escapeHtml(meal.photoUrl)}" alt="" loading="lazy">`
      : '<span aria-hidden="true">✳</span>';
    const portionSummary = portion
      ? `${formatQuantity(portion.servings)} servings for you · ${Math.round(portion.servings * meal.caloriesPerServing).toLocaleString()} cal`
      : 'Your portion is not set';
    return `<article class="my-day-meal"><div class="my-day-meal-image">${photo}</div><div><span class="my-day-meal-slot">${escapeHtml(slotLabels[entry.slot])}</span><h3>${escapeHtml(meal.name)}</h3><p>${portionSummary}</p></div></article>`;
  }).join('');

  return `${heading}
    <div class="my-day-grid">
      <section class="my-day-panel" aria-labelledby="must-do-heading">
        <div class="my-day-panel-heading"><div><p class="eyebrow">KEEP TODAY MOVING</p><h2 id="must-do-heading">Must do today</h2></div><span class="my-day-count">${mustDoTasks.length}</span></div>
        ${mustDoTasks.length
          ? `<div class="my-day-task-list">${mustDoTasks.map((task) => renderMyDayTask(task, todayKey)).join('')}</div>`
          : '<p class="my-day-empty">Nothing due today. Enjoy the breathing room.</p>'}
      </section>
      <section class="my-day-panel" aria-labelledby="today-meals-heading">
        <div class="my-day-panel-heading"><div><p class="eyebrow">AT THE TABLE</p><h2 id="today-meals-heading">Meals today</h2></div><span class="my-day-count">${todayEntries.length}</span></div>
        ${mealCards
          ? `<div class="my-day-meal-list">${mealCards}</div>`
          : '<p class="my-day-empty">No meals planned for today yet.</p>'}
      </section>
      <section class="my-day-panel my-day-workouts" aria-labelledby="today-workouts-heading">
        <div class="my-day-panel-heading"><div><p class="eyebrow">TIME TO MOVE</p><h2 id="today-workouts-heading">Today’s workouts</h2></div><span class="my-day-count">${todayWorkouts.length}</span></div>
        ${workoutCards
          ? `<div class="my-day-workout-list">${workoutCards}</div>`
          : '<p class="my-day-empty">No workouts planned for today.</p>'}
      </section>
      <section class="my-day-panel my-day-upcoming" aria-labelledby="upcoming-tasks-heading">
        <div class="my-day-panel-heading"><div><p class="eyebrow">A LITTLE LOOK AHEAD</p><h2 id="upcoming-tasks-heading">Coming up · next 7 days</h2></div><span class="my-day-count">${upcomingTasks.length}</span></div>
        ${upcomingTasks.length
          ? `<div class="my-day-task-list">${upcomingTasks.map((task) => renderMyDayTask(task, todayKey)).join('')}</div>`
          : '<p class="my-day-empty">No upcoming tasks for you this week.</p>'}
      </section>
      <section class="my-day-panel my-day-shopping" aria-labelledby="my-day-shopping-heading">
        <div class="my-day-panel-heading"><div><p class="eyebrow">FROM THIS WEEK’S MEALS</p><h2 id="my-day-shopping-heading">Shopping list</h2></div><span class="my-day-count">${data.shoppingItems.filter((item) => !item.checked).length} left</span></div>
        ${renderShoppingList(data.shoppingItems, formatQuantity)}
      </section>
    </div>`;
}
