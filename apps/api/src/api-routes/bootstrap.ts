import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import { isCalendarDate, isMondayDate } from '../domain.js';
import { getHouseholdDate, getHouseholdId } from './definitions.js';

export function registerBootstrapRoutes(app: FastifyInstance, pool: Pool): void {
  app.get('/api/bootstrap', async (request, reply) => {
    const householdId = getHouseholdId(request);
    const query = z.object({
      weekStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      today: z.string().optional().refine((value) => value === undefined || isCalendarDate(value)),
    }).safeParse(request.query);
    if (!query.success || !isMondayDate(query.data.weekStart)) {
      return reply.code(400).send({ error: 'weekStart must be a Monday in YYYY-MM-DD format.' });
    }
  
    const weekStart = query.data.weekStart;
    const today = getHouseholdDate(request);
    const [household, meals, entries, shoppingItems, tasks, chores, workoutRoutines, workoutCompletions] = await Promise.all([
      pool.query(
        'SELECT id, display_name AS "displayName", daily_calorie_target AS "dailyCalorieTarget" FROM household_members WHERE household_id = $1 ORDER BY id',
        [householdId],
      ),
      pool.query(
        `SELECT m.id, m.name, m.description, m.photo_url AS "photoUrl",
                m.source_url AS "sourceUrl",
                m.servings::float8 AS servings,
                m.calories_per_serving AS "caloriesPerServing",
                (SELECT round(avg(r.rating)::numeric, 1)
                 FROM plan_entry_ratings r
                 JOIN plan_entries p ON p.id = r.plan_entry_id
                 WHERE p.meal_id = m.id AND p.household_id = m.household_id) AS "averageRating",
                (SELECT count(*)::integer
                 FROM plan_entry_ratings r
                 JOIN plan_entries p ON p.id = r.plan_entry_id
                 WHERE p.meal_id = m.id AND p.household_id = m.household_id) AS "ratingCount",
                COALESCE((
                  SELECT json_agg(json_build_object(
                    'name', i.name, 'variant', i.variant,
                    'quantity', i.quantity::float8, 'unit', i.unit
                  ) ORDER BY i.name)
                  FROM meal_ingredients i WHERE i.meal_id = m.id
                ), '[]') AS ingredients,
                COALESCE((
                  SELECT json_agg(s.instruction ORDER BY s.position)
                  FROM meal_steps s WHERE s.meal_id = m.id
                ), '[]') AS steps
         FROM meals m
         WHERE m.household_id = $1 AND m.archived_at IS NULL
         ORDER BY m.name`,
        [householdId],
      ),
      pool.query(
        `SELECT p.id, p.meal_id AS "mealId", p.scheduled_date::text AS date,
                p.meal_slot AS slot, p.servings::float8 AS servings,
                COALESCE(json_agg(json_build_object(
                  'memberId', pp.member_id, 'servings', pp.servings::float8
                )) FILTER (WHERE pp.member_id IS NOT NULL), '[]') AS portions
         FROM plan_entries p
         LEFT JOIN plan_portions pp ON pp.plan_entry_id = p.id
         WHERE p.household_id = $1 AND p.scheduled_date >= $2::date AND p.scheduled_date < ($2::date + 7)
         GROUP BY p.id
         ORDER BY p.scheduled_date, p.meal_slot`,
        [householdId, weekStart],
      ),
      pool.query(
        `SELECT i.normalized_name AS key, min(i.name) AS name, min(i.variant) AS variant, i.unit,
                sum(i.quantity * (p.servings / m.servings))::float8 AS quantity,
                array_agg(DISTINCT m.name ORDER BY m.name) AS sources,
                COALESCE(bool_or(c.checked), false) AS checked
         FROM plan_entries p
         JOIN meals m ON m.id = p.meal_id
         JOIN meal_ingredients i ON i.meal_id = m.id
         LEFT JOIN shopping_list_checks c
           ON c.household_id = p.household_id
          AND c.week_start = $2::date
          AND c.normalized_name = i.normalized_name
          AND c.unit = i.unit
         WHERE p.household_id = $1 AND p.scheduled_date >= $2::date AND p.scheduled_date < ($2::date + 7)
         GROUP BY i.normalized_name, i.unit
         ORDER BY min(i.name)`,
        [householdId, weekStart],
      ),
      pool.query(
        `SELECT t.id, t.title, t.description, t.due_date::text AS "dueDate", t.status,
                t.created_by_member_id AS "createdByMemberId",
                creator.display_name AS "createdByDisplayName",
                t.assigned_to_member_id AS "assignedToMemberId",
                assignee.display_name AS "assignedToDisplayName",
                chore.id AS "choreId", chore.cadence AS "choreCadence",
                chore.weekday AS "choreWeekday",
                chore.is_active AS "choreActive",
                chore.next_due_date::text AS "choreNextDueDate",
                t.created_at AS "createdAt", t.updated_at AS "updatedAt"
         FROM household_tasks t
         LEFT JOIN household_members creator ON creator.id = t.created_by_member_id
         LEFT JOIN household_members assignee ON assignee.id = t.assigned_to_member_id
         LEFT JOIN household_chores chore ON chore.id = t.chore_id
         WHERE t.household_id = $1 AND t.archived_at IS NULL
         ORDER BY CASE t.status WHEN 'todo' THEN 1 WHEN 'in_progress' THEN 2 ELSE 3 END,
                  t.due_date NULLS LAST, t.created_at DESC`,
        [householdId],
      ),
      pool.query(
        `SELECT c.id, c.title, c.description, c.cadence, c.weekday,
                c.next_due_date::text AS "nextDueDate",
                c.created_by_member_id AS "createdByMemberId",
                creator.display_name AS "createdByDisplayName",
                c.assigned_to_member_id AS "assignedToMemberId",
                assignee.display_name AS "assignedToDisplayName",
                c.is_active AS "isActive"
         FROM household_chores c
         LEFT JOIN household_members creator ON creator.id = c.created_by_member_id
         LEFT JOIN household_members assignee ON assignee.id = c.assigned_to_member_id
         WHERE c.household_id = $1
         ORDER BY c.is_active DESC, c.next_due_date, c.title`,
        [householdId],
      ),
      pool.query(
        `SELECT r.id, r.name, r.member_id AS "memberId",
                m.display_name AS "memberName", r.schedule_days AS "scheduleDays",
                r.weight_unit AS "weightUnit", r.is_active AS "isActive",
                COALESCE((
                  SELECT jsonb_agg(jsonb_build_object(
                    'id', e.id, 'name', e.name, 'sets', e.sets, 'reps', e.reps,
                    'weight', e.weight::float8, 'focusTags', e.focus_tags
                  ) ORDER BY e.position)
                  FROM workout_exercises e WHERE e.routine_id = r.id
                ), '[]'::jsonb) AS exercises
         FROM workout_routines r
         JOIN household_members m ON m.id = r.member_id
         WHERE r.household_id = $1 AND r.member_id = $2
         ORDER BY m.display_name, r.name`,
        [householdId, request.authContext!.memberId],
      ),
      pool.query(
        `SELECT routine_id AS "routineId"
         FROM workout_completions
         WHERE household_id = $1
           AND member_id = $2
           AND scheduled_date = $3::date
           AND routine_id IS NOT NULL`,
        [householdId, request.authContext!.memberId, today],
      ),
    ]);
  
    return reply.send({
      household: {
        id: householdId,
        name: request.authContext!.householdName,
        members: household.rows,
        memberId: request.authContext!.memberId,
      },
      meals: meals.rows,
      entries: entries.rows,
      shoppingItems: shoppingItems.rows,
      tasks: tasks.rows,
      chores: chores.rows,
      workoutRoutines: workoutRoutines.rows,
      todayWorkoutCompletions: workoutCompletions.rows.map((row) => row.routineId),
    });
  });
}
