import { randomUUID } from 'node:crypto';

import { metrics } from '@opentelemetry/api';

import type { Pool, PoolClient } from 'pg';

import { z } from 'zod';

import { firstChoreDueDate, isCalendarDate, isDateOnOrBefore, isMondayDate, nextChoreDueDate, normalizeIngredientKey, portionsMatchServings, type ChoreCadence } from '../domain.js';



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

export const mealInput = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().max(2000).default(''),
  sourceUrl: z.string().url().max(2048).nullable().default(null).refine(
    (value) => value === null || /^https?:\/\//i.test(value),
    'Recipe source must be an HTTP(S) URL.',
  ),
  photoUrl: z.string().max(900_000).nullable().default(null).refine(
    (value) => value === null
      || /^https?:\/\//i.test(value)
      || /^data:image\/(?:jpeg|png|webp);base64,/i.test(value),
    'Photo must be an HTTP(S) URL or a supported image.',
  ),
  servings: z.number().positive().max(100),
  caloriesPerServing: z.number().int().nonnegative().max(10000),
  ingredients: z.array(
    z.object({
      name: z.string().trim().min(1).max(120),
      variant: z.string().trim().max(120).default(''),
      quantity: z.number().nonnegative().max(10000),
      unit: z.string().trim().min(1).max(32),
    }),
  ).min(1).max(100),
  steps: z.array(z.string().trim().min(1).max(2000)).max(50).default([]),
});

export const planInput = z.object({
  mealId: z.string().min(1),
  date: z.string().refine(isCalendarDate, 'Date must be a real calendar date.'),
  slot: z.enum(['breakfast', 'lunch', 'dinner']),
  servings: z.number().positive().max(100),
  portions: z.array(z.object({
    memberId: z.string().min(1),
    servings: z.number().nonnegative().max(100),
  })).min(1),
});

export const checkInput = z.object({
  weekStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  name: z.string().min(1),
  variant: z.string().max(120).default(''),
  unit: z.string().min(1),
  checked: z.boolean(),
});

export const taskInput = z.object({
  title: z.string().trim().min(1).max(160),
  description: z.string().trim().max(2000).default(''),
  dueDate: z.string().nullable().default(null).refine(
    (value) => value === null || isCalendarDate(value),
    'Due date must be a real calendar date.',
  ),
});

export const createTaskInput = taskInput.extend({
  assignedToMemberId: z.string().min(1).nullable().default(null),
});

export const updateTaskInput = taskInput.extend({
  assignedToMemberId: z.string().min(1).nullable().default(null),
});

export const createChoreInput = z.object({
  title: z.string().trim().min(1).max(160),
  description: z.string().trim().max(2000).default(''),
  cadence: z.enum(['daily', 'weekly']),
  weekday: z.number().int().min(0).max(6).nullable().default(null),
  startDate: z.string().refine(isCalendarDate, 'Start date must be a real calendar date.'),
  assignedToMemberId: z.string().min(1).nullable().default(null),
});

export const choreActiveInput = z.object({ active: z.boolean() });

export const workoutExerciseInput = z.object({
  name: z.string().trim().min(1).max(120),
  sets: z.number().int().min(1).max(100),
  reps: z.number().int().min(1).max(1000),
  weight: z.number().nonnegative().max(2000),
  focusTags: z.array(z.string().trim().min(1).max(50)).max(8).default([]),
});

export const workoutRoutineInput = z.object({
  name: z.string().trim().min(1).max(120),
  memberId: z.string().min(1).optional(),
  scheduleDays: z.array(z.number().int().min(0).max(6)).min(1).max(7)
    .refine((days) => new Set(days).size === days.length, 'Choose each scheduled day only once.'),
  weightUnit: z.enum(['lb', 'kg']).default('lb'),
  exercises: z.array(workoutExerciseInput).min(1).max(30),
});

export const workoutActiveInput = z.object({ active: z.boolean() });

export const workoutCompletionInput = z.object({
  date: z.string().refine(isCalendarDate, 'Workout date must be a real calendar date.'),
});

export const taskStatusInput = z.object({
  status: z.enum(['todo', 'in_progress', 'done']),
});

export const taskArchiveInput = z.object({
  archived: z.boolean(),
});

export function getHouseholdId(request: { authContext: { householdId: string } | null }): string {
  if (!request.authContext) throw new Error('Authenticated household context is missing.');
  return request.authContext.householdId;
}

export function getHouseholdDate(request: { authContext: { timeZone: string } | null }, date = new Date()): string {
  if (!request.authContext) throw new Error('Authenticated household context is missing.');
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: request.authContext.timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}-${values.day}`;
}

export async function householdContainsMembers(pool: Pool, memberIds: string[], householdId: string): Promise<boolean> {
  const uniqueIds = [...new Set(memberIds)];
  const result = await pool.query(
    'SELECT id FROM household_members WHERE household_id = $1 AND id = ANY($2::text[])',
    [householdId, uniqueIds],
  );
  return result.rows.length === uniqueIds.length;
}

export async function advanceChore(
  client: PoolClient,
  choreId: string,
  occurrenceDate: string,
  householdId: string,
  today: string,
): Promise<boolean> {
  const result = await client.query<{
    cadence: ChoreCadence;
    weekday: number | null;
    nextDueDate: string;
    isActive: boolean;
  }>(
    `SELECT cadence, weekday,
            next_due_date::text AS "nextDueDate", is_active AS "isActive"
     FROM household_chores
     WHERE id = $1 AND household_id = $2
     FOR UPDATE`,
    [choreId, householdId],
  );
  const chore = result.rows[0];
  if (!chore || !chore.isActive || chore.nextDueDate !== occurrenceDate) return false;

  const nextDueDate = nextChoreDueDate(occurrenceDate, chore.cadence, chore.weekday, today);
  const nextTask = await client.query(
    `INSERT INTO household_tasks
       (id, household_id, title, description, due_date, created_by_member_id,
        assigned_to_member_id, chore_id)
     SELECT $1, c.household_id, c.title, c.description, $3::date,
            c.created_by_member_id, c.assigned_to_member_id, c.id
     FROM household_chores c
     WHERE c.id = $2 AND c.household_id = $4 AND c.is_active
     ON CONFLICT (chore_id, due_date) WHERE chore_id IS NOT NULL DO NOTHING`,
    [randomUUID(), choreId, nextDueDate, householdId],
  );
  await client.query(
    `UPDATE household_chores
     SET next_due_date = $1::date, updated_at = now()
     WHERE id = $2 AND household_id = $3`,
    [nextDueDate, choreId, householdId],
  );
  return (nextTask.rowCount ?? 0) > 0;
}

export async function insertWorkoutExercises(
  client: PoolClient,
  routineId: string,
  exercises: z.infer<typeof workoutRoutineInput>['exercises'],
): Promise<void> {
  for (const [index, exercise] of exercises.entries()) {
    await client.query(
      `INSERT INTO workout_exercises
         (id, routine_id, position, name, sets, reps, weight, focus_tags)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [randomUUID(), routineId, index + 1, exercise.name, exercise.sets, exercise.reps, exercise.weight, exercise.focusTags],
    );
  }
}

