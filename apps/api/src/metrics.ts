import { metrics } from '@opentelemetry/api';

const meter = metrics.getMeter('household-portal');

export const plannedMeals = meter.createCounter('household.meals.planned', {
  description: 'Number of meals added to the household plan.',
});

export const savedRecipes = meter.createCounter('household.recipes.saved', {
  description: 'Number of household recipes created.',
});

export const ratedMeals = meter.createCounter('household.meals.rated', {
  description: 'Number of household meal ratings submitted.',
});

export const checkedShoppingItems = meter.createCounter('household.shopping.items.checked', {
  description: 'Number of shopping-list items checked or unchecked.',
});

export const createdTasks = meter.createCounter('household.tasks.created', {
  description: 'Number of household board tasks created.',
});

export const updatedTasks = meter.createCounter('household.tasks.updated', {
  description: 'Number of household board tasks updated.',
});

export const createdChores = meter.createCounter('household.chores.created', {
  description: 'Number of recurring household chores created.',
});

export const updatedChores = meter.createCounter('household.chores.updated', {
  description: 'Number of recurring household chore schedules paused, resumed, or deleted.',
});

export const createdWorkoutRoutines = meter.createCounter('household.workouts.created', {
  description: 'Number of personal workout routines created.',
});

export const updatedWorkoutRoutines = meter.createCounter('household.workouts.updated', {
  description: 'Number of personal workout routines updated, paused, resumed, or deleted.',
});

export const completedWorkouts = meter.createCounter('household.workouts.completed', {
  description: 'Number of scheduled workouts completed.',
});

export const sentReminders = meter.createCounter('household.reminders.sent', {
  description: 'Number of push reminders accepted by a push service.',
});

export const failedReminders = meter.createCounter('household.reminders.failed', {
  description: 'Number of push reminders that were not delivered to a device.',
});
