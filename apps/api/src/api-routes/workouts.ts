import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import { isCalendarDate, isDateOnOrBefore } from '../domain.js';
import { completedWorkouts, createdWorkoutRoutines, getHouseholdDate, getHouseholdId, insertWorkoutExercises, updatedWorkoutRoutines, workoutActiveInput, workoutCompletionInput, workoutRoutineInput } from './definitions.js';

export function registerWorkoutRoutes(app: FastifyInstance, pool: Pool): void {
  app.post('/api/workout-routines', async (request, reply) => {
    const householdId = getHouseholdId(request);
    const parsed = workoutRoutineInput.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid workout plan.' });
    }
    const workout = parsed.data;
    const memberId = request.authContext!.memberId;
  
    const client = await pool.connect();
    const id = randomUUID();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO workout_routines
           (id, household_id, member_id, name, schedule_days, weight_unit)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [id, householdId, memberId, workout.name, workout.scheduleDays, workout.weightUnit],
      );
      await insertWorkoutExercises(client, id, workout.exercises);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  
    createdWorkoutRoutines.add(1, { weightUnit: workout.weightUnit });
    return reply.code(201).send({ id });
  });

  app.put('/api/workout-routines/:id', async (request, reply) => {
    const householdId = getHouseholdId(request);
    const params = z.object({ id: z.string().min(1) }).safeParse(request.params);
    const parsed = workoutRoutineInput.safeParse(request.body);
    if (!params.success || !parsed.success) {
      return reply.code(400).send({ error: parsed.success ? 'A workout plan ID is required.' : parsed.error.issues[0]?.message ?? 'Invalid workout plan.' });
    }
    const workout = parsed.data;
    const memberId = request.authContext!.memberId;
  
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const updated = await client.query(
        `UPDATE workout_routines
         SET name = $1, schedule_days = $2, weight_unit = $3, updated_at = now()
         WHERE id = $4 AND household_id = $5 AND member_id = $6`,
        [workout.name, workout.scheduleDays, workout.weightUnit, params.data.id, householdId, memberId],
      );
      if (!updated.rowCount) {
        await client.query('ROLLBACK');
        return reply.code(404).send({ error: 'Workout plan not found.' });
      }
      await client.query('DELETE FROM workout_exercises WHERE routine_id = $1', [params.data.id]);
      await insertWorkoutExercises(client, params.data.id, workout.exercises);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  
    updatedWorkoutRoutines.add(1, { action: 'edited' });
    return reply.code(204).send();
  });

  app.patch('/api/workout-routines/:id', async (request, reply) => {
    const householdId = getHouseholdId(request);
    const params = z.object({ id: z.string().min(1) }).safeParse(request.params);
    const parsed = workoutActiveInput.safeParse(request.body);
    if (!params.success || !parsed.success) {
      return reply.code(400).send({ error: 'Choose a valid workout plan state.' });
    }
    const result = await pool.query(
      `UPDATE workout_routines SET is_active = $1, updated_at = now()
       WHERE id = $2 AND household_id = $3 AND member_id = $4`,
      [parsed.data.active, params.data.id, householdId, request.authContext!.memberId],
    );
    if (!result.rowCount) return reply.code(404).send({ error: 'Workout plan not found.' });
    updatedWorkoutRoutines.add(1, { action: parsed.data.active ? 'resumed' : 'paused' });
    return reply.code(204).send();
  });

  app.delete('/api/workout-routines/:id', async (request, reply) => {
    const householdId = getHouseholdId(request);
    const params = z.object({ id: z.string().min(1) }).safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: 'A workout plan ID is required.' });
    const result = await pool.query(
      'DELETE FROM workout_routines WHERE id = $1 AND household_id = $2 AND member_id = $3',
      [params.data.id, householdId, request.authContext!.memberId],
    );
    if (!result.rowCount) return reply.code(404).send({ error: 'Workout plan not found.' });
    updatedWorkoutRoutines.add(1, { action: 'deleted' });
    return reply.code(204).send();
  });

  app.post('/api/workout-routines/:id/completions', async (request, reply) => {
    const householdId = getHouseholdId(request);
    const params = z.object({ id: z.string().min(1) }).safeParse(request.params);
    const parsed = workoutCompletionInput.safeParse(request.body);
    if (!params.success || !parsed.success) {
      return reply.code(400).send({ error: parsed.success ? 'A workout plan ID is required.' : parsed.error.issues[0]?.message ?? 'Invalid workout date.' });
    }
    const today = getHouseholdDate(request);
    if (!isDateOnOrBefore(parsed.data.date, today)) {
      return reply.code(400).send({ error: 'A future workout cannot be marked complete.' });
    }
  
    const result = await pool.query(
      `INSERT INTO workout_completions
         (id, household_id, routine_id, member_id, member_name_snapshot,
          routine_name_snapshot, scheduled_date, exercises_snapshot)
       SELECT $1, r.household_id, r.id, r.member_id, m.display_name,
              r.name, $3::date,
              COALESCE((
                SELECT jsonb_agg(jsonb_build_object(
                  'name', e.name, 'sets', e.sets, 'reps', e.reps,
                  'weight', e.weight::float8, 'weightUnit', r.weight_unit,
                  'focusTags', e.focus_tags
                ) ORDER BY e.position)
                FROM workout_exercises e WHERE e.routine_id = r.id
              ), '[]'::jsonb)
       FROM workout_routines r
       JOIN household_members m ON m.id = r.member_id
       WHERE r.id = $2 AND r.household_id = $4 AND r.is_active
         AND r.member_id = $5
         AND EXTRACT(DOW FROM $3::date)::smallint = ANY(r.schedule_days)
       ON CONFLICT (household_id, routine_id, scheduled_date) DO NOTHING
       RETURNING id`,
      [randomUUID(), params.data.id, parsed.data.date, householdId, request.authContext!.memberId],
    );
    if (result.rowCount) {
      completedWorkouts.add(1);
      return reply.code(204).send();
    }
  
    const routine = await pool.query<{ isActive: boolean; scheduled: boolean }>(
      `SELECT is_active AS "isActive",
              EXTRACT(DOW FROM $2::date)::smallint = ANY(schedule_days) AS scheduled
       FROM workout_routines
       WHERE id = $1 AND household_id = $3 AND member_id = $4`,
      [params.data.id, parsed.data.date, householdId, request.authContext!.memberId],
    );
    if (!routine.rows[0]) return reply.code(404).send({ error: 'Workout plan not found.' });
    if (!routine.rows[0].isActive || !routine.rows[0].scheduled) {
      return reply.code(409).send({ error: 'This workout is not scheduled for that date.' });
    }
    return reply.code(204).send();
  });

  app.get('/api/workouts/history', async (request, reply) => {
    const householdId = getHouseholdId(request);
    const parsed = z.object({
      beforeDate: z.string().optional(),
      beforeId: z.string().optional(),
    }).safeParse(request.query);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid workout history cursor.' });
    const { beforeDate, beforeId } = parsed.data;
    if ((beforeDate && !isCalendarDate(beforeDate)) || Boolean(beforeDate) !== Boolean(beforeId)) {
      return reply.code(400).send({ error: 'Provide a valid workout date and completion ID together.' });
    }
  
    const result = await pool.query(
      `SELECT id, routine_id AS "routineId", member_name_snapshot AS "memberName",
              routine_name_snapshot AS "routineName", scheduled_date::text AS date,
              completed_at AS "completedAt", exercises_snapshot AS exercises
       FROM workout_completions
       WHERE household_id = $1
         AND member_id = $2
         AND ($3::date IS NULL OR (scheduled_date, id) < ($3::date, $4::text))
       ORDER BY scheduled_date DESC, id DESC
       LIMIT 31`,
      [householdId, request.authContext!.memberId, beforeDate ?? null, beforeId ?? null],
    );
    const hasMore = result.rows.length > 30;
    const entries = result.rows.slice(0, 30);
    const last = entries.at(-1);
    return reply.send({
      entries,
      nextCursor: hasMore && last ? { beforeDate: last.date, beforeId: last.id } : null,
    });
  });
}
