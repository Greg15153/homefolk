import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { householdToday, requireAuth } from '../context.js';
import { all, get, nowIso, run, transaction, type Db } from '../db.js';
import { isCalendarDate, isDateOnOrBefore } from '../domain.js';
import { HttpError } from '../errors.js';
import { completedWorkouts, createdWorkoutRoutines, updatedWorkoutRoutines } from '../metrics.js';
import {
  historyCursorQuery,
  idParams,
  workoutActiveInput,
  workoutCompletionInput,
  workoutRoutineInput,
  type WorkoutRoutineInput,
} from '../schemas.js';

function insertWorkoutExercises(db: Db, routineId: string, exercises: WorkoutRoutineInput['exercises']): void {
  for (const [index, exercise] of exercises.entries()) {
    run(
      db,
      `INSERT INTO workout_exercises (id, routine_id, position, name, sets, reps, weight, focus_tags)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      randomUUID(), routineId, index + 1, exercise.name, exercise.sets, exercise.reps, exercise.weight,
      JSON.stringify(exercise.focusTags),
    );
  }
}

const scheduledOnDate = "CAST(strftime('%w', ?) AS INTEGER) IN (SELECT value FROM json_each(r.schedule_days))";

export function registerWorkoutRoutes(app: FastifyInstance, db: Db): void {
  app.get('/api/workout-routines', async (request) => {
    const context = requireAuth(request);
    const today = householdToday(context);
    const routines = all<{ isActive: number; scheduleDays: string; exercises: string } & Record<string, unknown>>(
      db,
      `SELECT r.id, r.name, r.member_id AS memberId, m.display_name AS memberName,
              r.schedule_days AS scheduleDays, r.weight_unit AS weightUnit, r.is_active AS isActive,
              COALESCE((
                SELECT json_group_array(json_object(
                  'id', e.id, 'name', e.name, 'sets', e.sets, 'reps', e.reps,
                  'weight', e.weight, 'focusTags', json(e.focus_tags)
                ) ORDER BY e.position)
                FROM workout_exercises e WHERE e.routine_id = r.id
              ), '[]') AS exercises
       FROM workout_routines r
       JOIN household_members m ON m.id = r.member_id
       WHERE r.household_id = ? AND r.member_id = ?
       ORDER BY m.display_name, r.name`,
      context.householdId,
      context.memberId,
    ).map((row) => ({
      ...row,
      scheduleDays: JSON.parse(row.scheduleDays) as number[],
      isActive: Boolean(row.isActive),
      exercises: JSON.parse(row.exercises) as unknown[],
    }));
    const todayCompletions = all<{ routineId: string }>(
      db,
      `SELECT routine_id AS routineId FROM workout_completions
       WHERE household_id = ? AND member_id = ? AND scheduled_date = ? AND routine_id IS NOT NULL`,
      context.householdId,
      context.memberId,
      today,
    ).map((row) => row.routineId);
    return { routines, todayCompletions };
  });

  app.post('/api/workout-routines', async (request, reply) => {
    const { householdId, memberId } = requireAuth(request);
    const parsed = workoutRoutineInput.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid workout plan.' });
    }
    const workout = parsed.data;
    const id = randomUUID();

    transaction(db, () => {
      run(
        db,
        `INSERT INTO workout_routines (id, household_id, member_id, name, schedule_days, weight_unit)
         VALUES (?, ?, ?, ?, ?, ?)`,
        id, householdId, memberId, workout.name, JSON.stringify(workout.scheduleDays), workout.weightUnit,
      );
      insertWorkoutExercises(db, id, workout.exercises);
    });

    createdWorkoutRoutines.add(1, { weightUnit: workout.weightUnit });
    return reply.code(201).send({ id });
  });

  app.put('/api/workout-routines/:id', async (request, reply) => {
    const { householdId, memberId } = requireAuth(request);
    const params = idParams.safeParse(request.params);
    const parsed = workoutRoutineInput.safeParse(request.body);
    if (!params.success || !parsed.success) {
      return reply.code(400).send({
        error: parsed.success ? 'A workout plan ID is required.' : parsed.error.issues[0]?.message ?? 'Invalid workout plan.',
      });
    }
    const workout = parsed.data;

    transaction(db, () => {
      const updated = run(
        db,
        `UPDATE workout_routines
         SET name = ?, schedule_days = ?, weight_unit = ?, updated_at = ?
         WHERE id = ? AND household_id = ? AND member_id = ?`,
        workout.name, JSON.stringify(workout.scheduleDays), workout.weightUnit, nowIso(),
        params.data.id, householdId, memberId,
      );
      if (!updated.changes) throw new HttpError(404, 'Workout plan not found.');
      run(db, 'DELETE FROM workout_exercises WHERE routine_id = ?', params.data.id);
      insertWorkoutExercises(db, params.data.id, workout.exercises);
    });

    updatedWorkoutRoutines.add(1, { action: 'edited' });
    return reply.code(204).send();
  });

  app.patch('/api/workout-routines/:id', async (request, reply) => {
    const { householdId, memberId } = requireAuth(request);
    const params = idParams.safeParse(request.params);
    const parsed = workoutActiveInput.safeParse(request.body);
    if (!params.success || !parsed.success) {
      return reply.code(400).send({ error: 'Choose a valid workout plan state.' });
    }
    const result = run(
      db,
      `UPDATE workout_routines SET is_active = ?, updated_at = ?
       WHERE id = ? AND household_id = ? AND member_id = ?`,
      parsed.data.active, nowIso(), params.data.id, householdId, memberId,
    );
    if (!result.changes) return reply.code(404).send({ error: 'Workout plan not found.' });
    updatedWorkoutRoutines.add(1, { action: parsed.data.active ? 'resumed' : 'paused' });
    return reply.code(204).send();
  });

  app.delete('/api/workout-routines/:id', async (request, reply) => {
    const { householdId, memberId } = requireAuth(request);
    const params = idParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: 'A workout plan ID is required.' });
    const result = run(
      db,
      'DELETE FROM workout_routines WHERE id = ? AND household_id = ? AND member_id = ?',
      params.data.id, householdId, memberId,
    );
    if (!result.changes) return reply.code(404).send({ error: 'Workout plan not found.' });
    updatedWorkoutRoutines.add(1, { action: 'deleted' });
    return reply.code(204).send();
  });

  app.post('/api/workout-routines/:id/completions', async (request, reply) => {
    const context = requireAuth(request);
    const params = idParams.safeParse(request.params);
    const parsed = workoutCompletionInput.safeParse(request.body);
    if (!params.success || !parsed.success) {
      return reply.code(400).send({
        error: parsed.success ? 'A workout plan ID is required.' : parsed.error.issues[0]?.message ?? 'Invalid workout date.',
      });
    }
    const today = householdToday(context);
    if (!isDateOnOrBefore(parsed.data.date, today)) {
      return reply.code(400).send({ error: 'A future workout cannot be marked complete.' });
    }
    const { householdId, memberId } = context;
    const date = parsed.data.date;

    const created = transaction(db, () => {
      const inserted = run(
        db,
        `INSERT INTO workout_completions
           (id, household_id, routine_id, member_id, member_name_snapshot,
            routine_name_snapshot, scheduled_date, completed_at, exercises_snapshot)
         SELECT ?, r.household_id, r.id, r.member_id, m.display_name, r.name, ?, ?,
                COALESCE((
                  SELECT json_group_array(json_object(
                    'name', e.name, 'sets', e.sets, 'reps', e.reps,
                    'weight', e.weight, 'weightUnit', r.weight_unit,
                    'focusTags', json(e.focus_tags)
                  ) ORDER BY e.position)
                  FROM workout_exercises e WHERE e.routine_id = r.id
                ), '[]')
         FROM workout_routines r
         JOIN household_members m ON m.id = r.member_id
         WHERE r.id = ? AND r.household_id = ? AND r.is_active = 1 AND r.member_id = ?
           AND ${scheduledOnDate}
         ON CONFLICT (household_id, routine_id, scheduled_date) DO NOTHING`,
        randomUUID(), date, nowIso(), params.data.id, householdId, memberId, date,
      );
      if (inserted.changes) return true;

      const routine = get<{ isActive: number; scheduled: number }>(
        db,
        `SELECT r.is_active AS isActive, ${scheduledOnDate} AS scheduled
         FROM workout_routines r
         WHERE r.id = ? AND r.household_id = ? AND r.member_id = ?`,
        date, params.data.id, householdId, memberId,
      );
      if (!routine) throw new HttpError(404, 'Workout plan not found.');
      if (!routine.isActive || !routine.scheduled) {
        throw new HttpError(409, 'This workout is not scheduled for that date.');
      }
      return false;
    });

    if (created) completedWorkouts.add(1);
    return reply.code(204).send();
  });

  app.get('/api/workouts/history', async (request, reply) => {
    const { householdId, memberId } = requireAuth(request);
    const parsed = historyCursorQuery.safeParse(request.query);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid workout history cursor.' });
    const { beforeDate, beforeId } = parsed.data;
    if ((beforeDate && !isCalendarDate(beforeDate)) || Boolean(beforeDate) !== Boolean(beforeId)) {
      return reply.code(400).send({ error: 'Provide a valid workout date and completion ID together.' });
    }

    const rows = all<{ date: string; id: string; exercises: string } & Record<string, unknown>>(
      db,
      `SELECT id, routine_id AS routineId, member_name_snapshot AS memberName,
              routine_name_snapshot AS routineName, scheduled_date AS date,
              completed_at AS completedAt, exercises_snapshot AS exercises
       FROM workout_completions
       WHERE household_id = ? AND member_id = ?
         ${beforeDate ? 'AND (scheduled_date, id) < (?, ?)' : ''}
       ORDER BY scheduled_date DESC, id DESC
       LIMIT 31`,
      householdId,
      memberId,
      ...(beforeDate ? [beforeDate, beforeId] : []),
    );
    const entries = rows.slice(0, 30).map((row) => ({ ...row, exercises: JSON.parse(row.exercises) as unknown[] }));
    const last = entries.at(-1);
    return {
      entries,
      nextCursor: rows.length > 30 && last ? { beforeDate: last.date, beforeId: last.id } : null,
    };
  });
}
