import { z } from 'zod';
import { isCalendarDate, isMondayDate } from './domain.js';
import { reminderTypes } from './reminders.js';

export const idParams = z.object({ id: z.string().min(1) });

export const weekStartQuery = z.object({
  weekStart: z.string().refine(isMondayDate, 'weekStart must be a Monday in YYYY-MM-DD format.'),
});

export const historyCursorQuery = z.object({
  beforeDate: z.string().optional(),
  beforeId: z.string().optional(),
});

export const mealInput = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().max(2000).default(''),
  sourceUrl: z.string().url().max(2048).nullable().default(null).refine(
    (value) => value === null || /^https?:\/\//i.test(value),
    'Recipe source must be an HTTP(S) URL.',
  ),
  photoUrl: z.string().max(1_000_000).nullable().default(null),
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

export const ratingInput = z.object({ rating: z.number().int().min(1).max(5) });

export const checkInput = z.object({
  weekStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  name: z.string().min(1),
  variant: z.string().max(120).default(''),
  unit: z.string().min(1),
  checked: z.boolean(),
});

const taskFields = z.object({
  title: z.string().trim().min(1).max(160),
  description: z.string().trim().max(2000).default(''),
  dueDate: z.string().nullable().default(null).refine(
    (value) => value === null || isCalendarDate(value),
    'Due date must be a real calendar date.',
  ),
  assignedToMemberId: z.string().min(1).nullable().default(null),
});

export const createTaskInput = taskFields;
export const updateTaskInput = taskFields;

export const taskStatusInput = z.object({
  status: z.enum(['todo', 'in_progress', 'done']),
});

export const taskArchiveInput = z.object({ archived: z.boolean() });

export const createChoreInput = z.object({
  title: z.string().trim().min(1).max(160),
  description: z.string().trim().max(2000).default(''),
  cadence: z.enum(['daily', 'weekly']),
  weekday: z.number().int().min(0).max(6).nullable().default(null),
  startDate: z.string().refine(isCalendarDate, 'Start date must be a real calendar date.'),
  assignedToMemberId: z.string().min(1).nullable().default(null),
});

export const updateChoreInput = z.object({
  title: z.string().trim().min(1).max(160),
  description: z.string().trim().max(2000).default(''),
  cadence: z.enum(['daily', 'weekly']),
  weekday: z.number().int().min(0).max(6).nullable().default(null),
  nextDueDate: z.string().refine(isCalendarDate, 'Next due date must be a real calendar date.'),
  assignedToMemberId: z.string().min(1).nullable().default(null),
});

export const choreActiveInput = z.object({ active: z.boolean() });

export const calorieTargetInput = z.object({
  dailyCalorieTarget: z.number().int().positive().max(10000),
});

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

export type WorkoutRoutineInput = z.infer<typeof workoutRoutineInput>;

export const workoutActiveInput = z.object({ active: z.boolean() });

export const workoutCompletionInput = z.object({
  date: z.string().refine(isCalendarDate, 'Workout date must be a real calendar date.'),
});

export const profileInput = z.object({
  displayName: z.string().trim().min(1, 'Enter a display name.').max(120, 'Display names can be up to 120 characters.').optional(),
  dailyCalorieTarget: calorieTargetInput.shape.dailyCalorieTarget.optional(),
  defaultWeightUnit: z.enum(['lb', 'kg']).optional(),
}).refine((value) => Object.values(value).some((field) => field !== undefined), 'Choose something to update.');

export const householdSettingsInput = z.object({
  name: z.string().trim().min(1, 'Enter a household name.').max(120, 'Household names can be up to 120 characters.').optional(),
  timeZone: z.string().trim().min(1).max(64).optional(),
}).refine((value) => Object.values(value).some((field) => field !== undefined), 'Choose something to update.');

const personName = (label: string) => z.string().trim().min(1, `Enter ${label}.`).max(120, 'Names can be up to 120 characters.');

export const localSetupInput = z.object({
  householdName: personName('a household name'),
  displayName: personName('your name'),
  timeZone: z.string().trim().min(1).max(64).optional(),
});
export const localSignInInput = z.object({ memberId: z.string().min(1) });
export const localSignUpInput = z.object({ displayName: personName('your name') });
export const memberCreateInput = z.object({ displayName: personName('a name') });

export const memberRoleInput = z.object({ role: z.enum(['owner', 'member']) });

export const invitationInput = z.object({ email: z.string().email().max(254).optional() });

export const setupInput = z.object({
  code: z.string().trim().min(1).max(128),
  householdName: z.string().trim().min(1).max(120),
});

const base64urlBytes = (value: string): number | null =>
  /^[A-Za-z0-9_-]+={0,2}$/.test(value) ? Buffer.from(value, 'base64url').length : null;

function isPushEndpoint(value: string): boolean {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    return url.protocol === 'https:'
      && url.username === '' && url.password === ''
      && host.includes('.') && !host.startsWith('[') && !/^[\d.]+$/.test(host)
      && host !== 'localhost' && !host.endsWith('.localhost') && !host.endsWith('.local')
      && !host.endsWith('.internal');
  } catch {
    return false;
  }
}

export const reminderRuleInput = z.object({
  type: z.enum(reminderTypes, 'Unknown reminder type.'),
  enabled: z.boolean(),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Time must be in HH:MM format.'),
  days: z.array(z.number().int().min(0).max(6)).min(1, 'Choose at least one day.').max(7)
    .refine((days) => new Set(days).size === days.length, 'Choose each day only once.'),
});

export const reminderSettingsInput = z.object({
  enabled: z.boolean(),
  pausedUntil: z.iso.datetime({ offset: true, message: 'Pause time must be an ISO date and time.' }).nullable(),
  rules: z.array(reminderRuleInput).length(reminderTypes.length, 'Provide each reminder type exactly once.')
    .refine(
      (rules) => new Set(rules.map((rule) => rule.type)).size === reminderTypes.length,
      'Provide each reminder type exactly once.',
    ),
});

export type ReminderSettingsInput = z.infer<typeof reminderSettingsInput>;

export const pushDeviceInput = z.object({
  endpoint: z.string().max(2048).refine(isPushEndpoint, 'Push endpoint must be an https URL from a push service.'),
  keys: z.object({
    p256dh: z.string().max(200).refine((value) => base64urlBytes(value) === 65, 'Invalid push key.'),
    auth: z.string().max(100).refine((value) => base64urlBytes(value) === 16, 'Invalid push key.'),
  }),
  label: z.string().trim().max(80, 'Device names can be up to 80 characters.').optional(),
});
