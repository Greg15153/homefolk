import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import { isCalendarDate, isMondayDate, normalizeIngredientKey, portionsMatchServings } from '../domain.js';
import { checkInput, checkedShoppingItems, getHouseholdDate, getHouseholdId, mealInput, planInput, plannedMeals, ratedMeals, savedRecipes } from './definitions.js';

export function registerMealRoutes(app: FastifyInstance, pool: Pool): void {
  app.get('/api/history', async (request, reply) => {
    const householdId = getHouseholdId(request);
    const today = getHouseholdDate(request);
    const parsed = z.object({
      beforeDate: z.string().optional(),
      beforeId: z.string().optional(),
    }).safeParse(request.query);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid history cursor.' });
    }
    const { beforeDate, beforeId } = parsed.data;
    if ((beforeDate && !isCalendarDate(beforeDate)) || Boolean(beforeDate) !== Boolean(beforeId)) {
      return reply.code(400).send({ error: 'Provide a valid history date and entry ID together.' });
    }
  
    const result = await pool.query(
      `SELECT p.id, p.meal_id AS "mealId", p.scheduled_date::text AS date,
              p.meal_slot AS slot, p.servings::float8 AS servings,
              COALESCE(p.meal_name_snapshot, m.name) AS "mealName", m.photo_url AS "photoUrl",
              COALESCE(p.calories_per_serving_snapshot, m.calories_per_serving) AS "caloriesPerServing",
              COALESCE((
                SELECT json_agg(json_build_object(
                  'memberId', pp.member_id,
                  'displayName', hm.display_name,
                  'servings', pp.servings::float8,
                  'calories', round((pp.servings * COALESCE(p.calories_per_serving_snapshot, m.calories_per_serving))::numeric)::integer
                ) ORDER BY hm.display_name)
                FROM plan_portions pp
                JOIN household_members hm ON hm.id = pp.member_id
                WHERE pp.plan_entry_id = p.id
              ), '[]') AS portions,
              COALESCE((
                SELECT json_agg(json_build_object(
                  'memberId', hm.id,
                  'displayName', hm.display_name,
                  'rating', COALESCE(r.rating, 0)
                ) ORDER BY hm.display_name)
                FROM household_members hm
                LEFT JOIN plan_entry_ratings r
                  ON r.member_id = hm.id AND r.plan_entry_id = p.id
                WHERE hm.household_id = p.household_id
              ), '[]') AS ratings,
              (SELECT round(avg(r.rating)::numeric, 1)
               FROM plan_entry_ratings r WHERE r.plan_entry_id = p.id) AS "averageRating",
              (SELECT count(*)::integer
               FROM plan_entry_ratings r WHERE r.plan_entry_id = p.id) AS "ratingCount"
       FROM plan_entries p
       JOIN meals m ON m.id = p.meal_id
       WHERE p.household_id = $1
         AND p.scheduled_date < $2::date
         AND ($3::date IS NULL OR (p.scheduled_date, p.id) < ($3::date, $4::text))
       ORDER BY p.scheduled_date DESC, p.id DESC
       LIMIT 31`,
      [householdId, today, beforeDate ?? null, beforeId ?? null],
    );
    const hasMore = result.rows.length > 30;
    const entries = result.rows.slice(0, 30);
    const last = entries.at(-1);
    return reply.send({
      entries,
      nextCursor: hasMore && last ? { beforeDate: last.date, beforeId: last.id } : null,
    });
  });

  app.post('/api/meals', async (request, reply) => {
    const householdId = getHouseholdId(request);
    const parsed = mealInput.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid meal.' });
    }
  
    const meal = parsed.data;
    const client = await pool.connect();
    const id = randomUUID();
  
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO meals (id, household_id, name, description, photo_url, source_url, servings, calories_per_serving)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [id, householdId, meal.name, meal.description, meal.photoUrl, meal.sourceUrl, meal.servings, meal.caloriesPerServing],
      );
      for (const ingredient of meal.ingredients) {
        await client.query(
          `INSERT INTO meal_ingredients (id, meal_id, name, variant, normalized_name, quantity, unit)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [randomUUID(), id, ingredient.name, ingredient.variant, normalizeIngredientKey(ingredient.name, ingredient.variant), ingredient.quantity, ingredient.unit],
        );
      }
      for (const [index, instruction] of meal.steps.entries()) {
        await client.query(
          'INSERT INTO meal_steps (meal_id, position, instruction) VALUES ($1, $2, $3)',
          [id, index + 1, instruction],
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  
    savedRecipes.add(1);
    return reply.code(201).send({ id });
  });

  app.put('/api/meals/:id', async (request, reply) => {
    const householdId = getHouseholdId(request);
    const params = z.object({ id: z.string().min(1) }).safeParse(request.params);
    const parsed = mealInput.safeParse(request.body);
    if (!params.success || !parsed.success) {
      return reply.code(400).send({ error: parsed.success ? 'A recipe ID is required.' : parsed.error.issues[0]?.message ?? 'Invalid recipe.' });
    }
  
    const meal = parsed.data;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const updated = await client.query(
        `UPDATE meals SET name = $1, description = $2, photo_url = $3, source_url = $4,
                          servings = $5, calories_per_serving = $6
         WHERE id = $7 AND household_id = $8 AND archived_at IS NULL`,
        [meal.name, meal.description, meal.photoUrl, meal.sourceUrl, meal.servings, meal.caloriesPerServing, params.data.id, householdId],
      );
      if (updated.rowCount === 0) {
        await client.query('ROLLBACK');
        return reply.code(404).send({ error: 'Recipe not found.' });
      }
  
      await client.query('DELETE FROM meal_ingredients WHERE meal_id = $1', [params.data.id]);
      await client.query('DELETE FROM meal_steps WHERE meal_id = $1', [params.data.id]);
      for (const ingredient of meal.ingredients) {
        await client.query(
          `INSERT INTO meal_ingredients (id, meal_id, name, variant, normalized_name, quantity, unit)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [randomUUID(), params.data.id, ingredient.name, ingredient.variant, normalizeIngredientKey(ingredient.name, ingredient.variant), ingredient.quantity, ingredient.unit],
        );
      }
      for (const [index, instruction] of meal.steps.entries()) {
        await client.query(
          'INSERT INTO meal_steps (meal_id, position, instruction) VALUES ($1, $2, $3)',
          [params.data.id, index + 1, instruction],
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  
    return reply.code(204).send();
  });

  app.delete('/api/meals/:id', async (request, reply) => {
    const householdId = getHouseholdId(request);
    const params = z.object({ id: z.string().min(1) }).safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({ error: 'A recipe ID is required.' });
    }
    const result = await pool.query(
      `UPDATE meals SET archived_at = now()
       WHERE id = $1 AND household_id = $2 AND archived_at IS NULL`,
      [params.data.id, householdId],
    );
    if (result.rowCount === 0) {
      return reply.code(404).send({ error: 'Recipe not found.' });
    }
    return reply.code(204).send();
  });

  app.put('/api/plan-entries/:id/ratings', async (request, reply) => {
    const householdId = getHouseholdId(request);
    const today = getHouseholdDate(request);
    const params = z.object({ id: z.string().min(1) }).safeParse(request.params);
    const body = z.object({
      rating: z.number().int().min(1).max(5),
    }).safeParse(request.body);
    if (!params.success || !body.success) {
      return reply.code(400).send({ error: 'Choose a planned meal and a rating from 1 to 5.' });
    }
  
    const entry = await pool.query(
      'SELECT scheduled_date < $3::date AS is_past FROM plan_entries WHERE id = $1 AND household_id = $2',
      [params.data.id, householdId, today],
    );
    if (entry.rowCount === 0) {
      return reply.code(404).send({ error: 'Planned meal not found.' });
    }
    if (!entry.rows[0].is_past) {
      return reply.code(409).send({ error: 'A planned meal can be rated after its scheduled date.' });
    }
  
    const result = await pool.query(
      `INSERT INTO plan_entry_ratings (plan_entry_id, member_id, rating)
       SELECT p.id, hm.id, $3
       FROM plan_entries p
       JOIN household_members hm ON hm.id = $2 AND hm.household_id = p.household_id
       WHERE p.id = $1 AND p.household_id = $4 AND p.scheduled_date < $5::date
       ON CONFLICT (plan_entry_id, member_id)
       DO UPDATE SET rating = EXCLUDED.rating, updated_at = now()
       RETURNING rating`,
      [params.data.id, request.authContext!.memberId, body.data.rating, householdId, today],
    );
    if (result.rowCount === 0) {
      return reply.code(404).send({ error: 'Planned meal not found for this household member.' });
    }
    ratedMeals.add(1, { rating: String(body.data.rating) });
    return reply.code(204).send();
  });

  app.post('/api/plan-entries', async (request, reply) => {
    const householdId = getHouseholdId(request);
    const parsed = planInput.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid planned meal.' });
    }
  
    const entry = parsed.data;
    if (!portionsMatchServings(entry.servings, entry.portions.map(({ servings }) => servings))) {
      return reply.code(400).send({ error: 'Member portions must add up to the planned servings.' });
    }
  
    const memberIds = new Set(entry.portions.map(({ memberId }) => memberId));
    if (memberIds.size !== entry.portions.length) {
      return reply.code(400).send({ error: 'Each household member can only be listed once.' });
    }
  
    const client = await pool.connect();
    const id = randomUUID();
    try {
      await client.query('BEGIN');
      const meal = await client.query('SELECT 1 FROM meals WHERE id = $1 AND household_id = $2 AND archived_at IS NULL', [entry.mealId, householdId]);
      if (meal.rowCount === 0) {
        await client.query('ROLLBACK');
        return reply.code(404).send({ error: 'Meal not found in this household.' });
      }
      const members = await client.query(
        'SELECT id FROM household_members WHERE household_id = $1 AND id = ANY($2::text[])',
        [householdId, [...memberIds]],
      );
      if (members.rowCount !== memberIds.size) {
        await client.query('ROLLBACK');
        return reply.code(400).send({ error: 'All portions must belong to household members.' });
      }
  
      const inserted = await client.query(
        `INSERT INTO plan_entries (
           id, household_id, meal_id, scheduled_date, meal_slot, servings,
           meal_name_snapshot, calories_per_serving_snapshot
         )
         SELECT $1, $2, m.id, $4::date, $5, $6, m.name, m.calories_per_serving
         FROM meals m
         WHERE m.id = $3 AND m.household_id = $2 AND m.archived_at IS NULL`,
        [id, householdId, entry.mealId, entry.date, entry.slot, entry.servings],
      );
      if (inserted.rowCount === 0) {
         await client.query('ROLLBACK');
         return reply.code(404).send({ error: 'Meal not found in this household.' });
      }
      for (const portion of entry.portions) {
        await client.query(
          'INSERT INTO plan_portions (plan_entry_id, member_id, servings) VALUES ($1, $2, $3)',
          [id, portion.memberId, portion.servings],
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  
    plannedMeals.add(1, { slot: entry.slot });
    return reply.code(201).send({ id });
  });

  app.delete('/api/plan-entries/:id', async (request, reply) => {
    const householdId = getHouseholdId(request);
    const today = getHouseholdDate(request);
    const params = z.object({ id: z.string().min(1) }).safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({ error: 'A planned meal ID is required.' });
    }
  
    const result = await pool.query(
      'DELETE FROM plan_entries WHERE id = $1 AND household_id = $2 AND scheduled_date >= $3::date',
      [params.data.id, householdId, today],
    );
    if (result.rowCount === 0) {
      const existing = await pool.query(
        'SELECT 1 FROM plan_entries WHERE id = $1 AND household_id = $2 AND scheduled_date < $3::date',
        [params.data.id, householdId, today],
      );
      if ((existing.rowCount ?? 0) > 0) {
        return reply.code(409).send({ error: 'Past planned meals are kept in history and cannot be removed.' });
      }
      return reply.code(404).send({ error: 'Planned meal not found.' });
    }
    return reply.code(204).send();
  });

  app.put('/api/shopping-list/check', async (request, reply) => {
    const householdId = getHouseholdId(request);
    const parsed = checkInput.safeParse(request.body);
    if (!parsed.success || !isMondayDate(parsed.data.weekStart)) {
      return reply.code(400).send({ error: 'A valid Monday weekStart is required.' });
    }
  
    const item = parsed.data;
    await pool.query(
      `INSERT INTO shopping_list_checks (household_id, week_start, normalized_name, unit, checked)
       VALUES ($1, $2::date, $3, $4, $5)
       ON CONFLICT (household_id, week_start, normalized_name, unit)
       DO UPDATE SET checked = EXCLUDED.checked`,
      [householdId, item.weekStart, normalizeIngredientKey(item.name, item.variant), item.unit, item.checked],
    );
    checkedShoppingItems.add(1, { checked: String(item.checked) });
    return reply.code(204).send();
  });
}
