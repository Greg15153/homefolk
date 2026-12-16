import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { householdToday, requireAuth } from '../context.js';
import { all, get, nowIso, run, transaction, type Db } from '../db.js';
import { isCalendarDate, normalizeIngredientKey, portionsMatchServings } from '../domain.js';
import { HttpError } from '../errors.js';
import { checkedShoppingItems, plannedMeals, ratedMeals, savedRecipes } from '../metrics.js';
import { loadMealPhoto, parsePhotoInput, photoUrlFor, PhotoInputError, type PhotoChange } from '../photos.js';
import {
  checkInput,
  historyCursorQuery,
  idParams,
  mealInput,
  planInput,
  ratingInput,
  weekStartQuery,
} from '../schemas.js';

type MealInput = ReturnType<typeof mealInput.parse>;

interface MealRow {
  id: string;
  name: string;
  description: string;
  photoUrl: string | null;
  hasPhoto: number;
  photoUpdatedAt: string | null;
  sourceUrl: string | null;
  servings: number;
  caloriesPerServing: number;
  averageRating: number | null;
  ratingCount: number;
  ingredients: string;
  steps: string;
}

function mapMeal(row: MealRow) {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    photoUrl: photoUrlFor(row.id, row),
    sourceUrl: row.sourceUrl,
    servings: row.servings,
    caloriesPerServing: row.caloriesPerServing,
    averageRating: row.averageRating,
    ratingCount: row.ratingCount,
    ingredients: JSON.parse(row.ingredients) as unknown[],
    steps: JSON.parse(row.steps) as string[],
  };
}

function resolvePhotoChange(photoUrl: string | null, allowKeep: boolean): PhotoChange {
  try {
    return parsePhotoInput(photoUrl, allowKeep);
  } catch (error) {
    if (error instanceof PhotoInputError) throw new HttpError(400, error.message);
    throw error;
  }
}

function replaceMealChildren(db: Db, mealId: string, meal: MealInput): void {
  run(db, 'DELETE FROM meal_ingredients WHERE meal_id = ?', mealId);
  run(db, 'DELETE FROM meal_steps WHERE meal_id = ?', mealId);
  for (const ingredient of meal.ingredients) {
    run(
      db,
      `INSERT INTO meal_ingredients (id, meal_id, name, variant, normalized_name, quantity, unit)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      randomUUID(), mealId, ingredient.name, ingredient.variant,
      normalizeIngredientKey(ingredient.name, ingredient.variant), ingredient.quantity, ingredient.unit,
    );
  }
  for (const [index, instruction] of meal.steps.entries()) {
    run(db, 'INSERT INTO meal_steps (meal_id, position, instruction) VALUES (?, ?, ?)', mealId, index + 1, instruction);
  }
}

function photoColumns(change: Exclude<PhotoChange, { kind: 'keep' }>): {
  url: string | null;
  blob: Uint8Array | null;
  mime: string | null;
} {
  if (change.kind === 'external') return { url: change.url, blob: null, mime: null };
  if (change.kind === 'upload') return { url: null, blob: change.blob, mime: change.mime };
  return { url: null, blob: null, mime: null };
}

function weekEndExclusive(weekStart: string): string {
  const date = new Date(`${weekStart}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 7);
  return date.toISOString().slice(0, 10);
}

interface HistoryRow {
  id: string;
  mealId: string;
  date: string;
  slot: string;
  servings: number;
  mealName: string;
  photoUrl: string | null;
  hasPhoto: number;
  photoUpdatedAt: string | null;
  caloriesPerServing: number;
  portions: string;
  ratings: string;
  averageRating: number | null;
  ratingCount: number;
}

export function registerMealRoutes(app: FastifyInstance, db: Db): void {
  app.get('/api/meals', async (request) => {
    const { householdId } = requireAuth(request);
    return all<MealRow>(
      db,
      `SELECT m.id, m.name, m.description, m.photo_url AS photoUrl,
              m.photo_blob IS NOT NULL AS hasPhoto, m.photo_updated_at AS photoUpdatedAt,
              m.source_url AS sourceUrl, m.servings,
              m.calories_per_serving AS caloriesPerServing,
              (SELECT round(avg(r.rating), 1)
               FROM plan_entry_ratings r
               JOIN plan_entries p ON p.id = r.plan_entry_id
               WHERE p.meal_id = m.id AND p.household_id = m.household_id) AS averageRating,
              (SELECT count(*)
               FROM plan_entry_ratings r
               JOIN plan_entries p ON p.id = r.plan_entry_id
               WHERE p.meal_id = m.id AND p.household_id = m.household_id) AS ratingCount,
              COALESCE((
                SELECT json_group_array(json_object(
                  'name', i.name, 'variant', i.variant, 'quantity', i.quantity, 'unit', i.unit
                ) ORDER BY i.name)
                FROM meal_ingredients i WHERE i.meal_id = m.id
              ), '[]') AS ingredients,
              COALESCE((
                SELECT json_group_array(s.instruction ORDER BY s.position)
                FROM meal_steps s WHERE s.meal_id = m.id
              ), '[]') AS steps
       FROM meals m
       WHERE m.household_id = ? AND m.archived_at IS NULL
       ORDER BY m.name`,
      householdId,
    ).map(mapMeal);
  });

  app.get('/api/meals/:id/photo', async (request, reply) => {
    const { householdId } = requireAuth(request);
    const params = idParams.safeParse(request.params);
    const photo = params.success ? loadMealPhoto(db, params.data.id, householdId) : null;
    if (!photo) return reply.code(404).send({ error: 'Photo not found.' });
    return reply
      .header('content-type', photo.mime)
      .header('cache-control', 'private, max-age=31536000, immutable')
      .send(Buffer.from(photo.blob.buffer, photo.blob.byteOffset, photo.blob.byteLength));
  });

  app.get('/api/plan-entries', async (request, reply) => {
    const { householdId } = requireAuth(request);
    const query = weekStartQuery.safeParse(request.query);
    if (!query.success) {
      return reply.code(400).send({ error: 'weekStart must be a Monday in YYYY-MM-DD format.' });
    }
    const { weekStart } = query.data;
    return all<{ portions: string } & Record<string, unknown>>(
      db,
      `SELECT p.id, p.meal_id AS mealId, p.scheduled_date AS date,
              p.meal_slot AS slot, p.servings,
              COALESCE((
                SELECT json_group_array(json_object('memberId', pp.member_id, 'servings', pp.servings)
                                        ORDER BY pp.member_id)
                FROM plan_portions pp WHERE pp.plan_entry_id = p.id
              ), '[]') AS portions
       FROM plan_entries p
       WHERE p.household_id = ? AND p.scheduled_date >= ? AND p.scheduled_date < ?
       ORDER BY p.scheduled_date, p.meal_slot, p.id`,
      householdId,
      weekStart,
      weekEndExclusive(weekStart),
    ).map((row) => ({ ...row, portions: JSON.parse(row.portions) as unknown[] }));
  });

  app.get('/api/shopping-list', async (request, reply) => {
    const { householdId } = requireAuth(request);
    const query = weekStartQuery.safeParse(request.query);
    if (!query.success) {
      return reply.code(400).send({ error: 'weekStart must be a Monday in YYYY-MM-DD format.' });
    }
    const { weekStart } = query.data;

    const rows = all<{
      key: string;
      unit: string;
      name: string;
      variant: string;
      mealName: string;
      quantity: number;
      checked: number;
    }>(
      db,
      `SELECT i.normalized_name AS key, i.unit, min(i.name) AS name, min(i.variant) AS variant,
              m.name AS mealName,
              sum(i.quantity * (p.servings / m.servings)) AS quantity,
              COALESCE(max(c.checked), 0) AS checked
       FROM plan_entries p
       JOIN meals m ON m.id = p.meal_id
       JOIN meal_ingredients i ON i.meal_id = m.id
       LEFT JOIN shopping_list_checks c
         ON c.household_id = p.household_id
        AND c.week_start = ?
        AND c.normalized_name = i.normalized_name
        AND c.unit = i.unit
       WHERE p.household_id = ? AND p.scheduled_date >= ? AND p.scheduled_date < ?
       GROUP BY i.normalized_name, i.unit, m.id`,
      weekStart,
      householdId,
      weekStart,
      weekEndExclusive(weekStart),
    );

    interface Item {
      key: string;
      name: string;
      variant: string;
      unit: string;
      quantity: number;
      sources: Set<string>;
      checked: boolean;
    }
    const items = new Map<string, Item>();
    for (const row of rows) {
      const id = `${row.key}\u0000${row.unit}`;
      const item = items.get(id) ?? {
        key: row.key,
        name: row.name,
        variant: row.variant,
        unit: row.unit,
        quantity: 0,
        sources: new Set<string>(),
        checked: false,
      };
      if (row.name < item.name) item.name = row.name;
      if (row.variant < item.variant) item.variant = row.variant;
      item.quantity += row.quantity;
      item.sources.add(row.mealName);
      item.checked ||= Boolean(row.checked);
      items.set(id, item);
    }

    return [...items.values()]
      .sort((a, b) => a.name.localeCompare(b.name, 'en') || a.unit.localeCompare(b.unit, 'en'))
      .map((item) => ({
        key: item.key,
        name: item.name,
        variant: item.variant,
        unit: item.unit,
        quantity: item.quantity,
        sources: [...item.sources].sort((a, b) => a.localeCompare(b, 'en')),
        checked: item.checked,
      }));
  });

  app.get('/api/history', async (request, reply) => {
    const context = requireAuth(request);
    const today = householdToday(context);
    const parsed = historyCursorQuery.safeParse(request.query);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid history cursor.' });
    const { beforeDate, beforeId } = parsed.data;
    if ((beforeDate && !isCalendarDate(beforeDate)) || Boolean(beforeDate) !== Boolean(beforeId)) {
      return reply.code(400).send({ error: 'Provide a valid history date and entry ID together.' });
    }

    const rows = all<HistoryRow>(
      db,
      `SELECT p.id, p.meal_id AS mealId, p.scheduled_date AS date,
              p.meal_slot AS slot, p.servings,
              COALESCE(p.meal_name_snapshot, m.name) AS mealName,
              m.photo_url AS photoUrl, m.photo_blob IS NOT NULL AS hasPhoto,
              m.photo_updated_at AS photoUpdatedAt,
              COALESCE(p.calories_per_serving_snapshot, m.calories_per_serving) AS caloriesPerServing,
              COALESCE((
                SELECT json_group_array(json_object(
                  'memberId', pp.member_id,
                  'displayName', hm.display_name,
                  'servings', pp.servings,
                  'calories', CAST(round(pp.servings * COALESCE(p.calories_per_serving_snapshot, m.calories_per_serving)) AS INTEGER)
                ) ORDER BY hm.display_name)
                FROM plan_portions pp
                JOIN household_members hm ON hm.id = pp.member_id
                WHERE pp.plan_entry_id = p.id
              ), '[]') AS portions,
              COALESCE((
                SELECT json_group_array(json_object(
                  'memberId', hm.id,
                  'displayName', hm.display_name,
                  'rating', COALESCE(r.rating, 0)
                ) ORDER BY hm.display_name)
                FROM household_members hm
                LEFT JOIN plan_entry_ratings r
                  ON r.member_id = hm.id AND r.plan_entry_id = p.id
                WHERE hm.household_id = p.household_id
              ), '[]') AS ratings,
              (SELECT round(avg(r.rating), 1)
               FROM plan_entry_ratings r WHERE r.plan_entry_id = p.id) AS averageRating,
              (SELECT count(*)
               FROM plan_entry_ratings r WHERE r.plan_entry_id = p.id) AS ratingCount
       FROM plan_entries p
       JOIN meals m ON m.id = p.meal_id
       WHERE p.household_id = ?
         AND p.scheduled_date < ?
         ${beforeDate ? 'AND (p.scheduled_date, p.id) < (?, ?)' : ''}
       ORDER BY p.scheduled_date DESC, p.id DESC
       LIMIT 31`,
      context.householdId,
      today,
      ...(beforeDate ? [beforeDate, beforeId] : []),
    );
    const entries = rows.slice(0, 30).map((row) => ({
      id: row.id,
      mealId: row.mealId,
      date: row.date,
      slot: row.slot,
      servings: row.servings,
      mealName: row.mealName,
      photoUrl: photoUrlFor(row.mealId, row),
      caloriesPerServing: row.caloriesPerServing,
      portions: JSON.parse(row.portions) as unknown[],
      ratings: JSON.parse(row.ratings) as unknown[],
      averageRating: row.averageRating,
      ratingCount: row.ratingCount,
    }));
    const last = entries.at(-1);
    return {
      entries,
      nextCursor: rows.length > 30 && last ? { beforeDate: last.date, beforeId: last.id } : null,
    };
  });

  app.post('/api/meals', async (request, reply) => {
    const { householdId } = requireAuth(request);
    const parsed = mealInput.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid meal.' });
    }
    const meal = parsed.data;
    const photo = photoColumns(resolvePhotoChange(meal.photoUrl, false) as Exclude<PhotoChange, { kind: 'keep' }>);
    const id = randomUUID();

    transaction(db, () => {
      run(
        db,
        `INSERT INTO meals
           (id, household_id, name, description, photo_url, photo_blob, photo_mime, photo_updated_at,
            source_url, servings, calories_per_serving)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, householdId, meal.name, meal.description, photo.url, photo.blob, photo.mime,
        photo.url || photo.blob ? nowIso() : null,
        meal.sourceUrl, meal.servings, meal.caloriesPerServing,
      );
      replaceMealChildren(db, id, meal);
    });

    savedRecipes.add(1);
    return reply.code(201).send({ id });
  });

  app.put('/api/meals/:id', async (request, reply) => {
    const { householdId } = requireAuth(request);
    const params = idParams.safeParse(request.params);
    const parsed = mealInput.safeParse(request.body);
    if (!params.success || !parsed.success) {
      return reply.code(400).send({
        error: parsed.success ? 'A recipe ID is required.' : parsed.error.issues[0]?.message ?? 'Invalid recipe.',
      });
    }
    const meal = parsed.data;
    const photoChange = resolvePhotoChange(meal.photoUrl, true);

    transaction(db, () => {
      const current = get<{ photoUrl: string | null; hasPhoto: number }>(
        db,
        `SELECT photo_url AS photoUrl, photo_blob IS NOT NULL AS hasPhoto
         FROM meals WHERE id = ? AND household_id = ? AND archived_at IS NULL`,
        params.data.id,
        householdId,
      );
      if (!current) throw new HttpError(404, 'Recipe not found.');

      run(
        db,
        `UPDATE meals SET name = ?, description = ?, source_url = ?, servings = ?, calories_per_serving = ?
         WHERE id = ? AND household_id = ?`,
        meal.name, meal.description, meal.sourceUrl, meal.servings, meal.caloriesPerServing,
        params.data.id, householdId,
      );
      const unchanged = photoChange.kind === 'keep'
        || (photoChange.kind === 'remove' && !current.photoUrl && !current.hasPhoto)
        || (photoChange.kind === 'external' && photoChange.url === current.photoUrl);
      if (!unchanged) {
        const photo = photoColumns(photoChange as Exclude<PhotoChange, { kind: 'keep' }>);
        run(
          db,
          `UPDATE meals SET photo_url = ?, photo_blob = ?, photo_mime = ?, photo_updated_at = ?
           WHERE id = ? AND household_id = ?`,
          photo.url, photo.blob, photo.mime, nowIso(), params.data.id, householdId,
        );
      }
      replaceMealChildren(db, params.data.id, meal);
    });

    return reply.code(204).send();
  });

  app.delete('/api/meals/:id', async (request, reply) => {
    const { householdId } = requireAuth(request);
    const params = idParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: 'A recipe ID is required.' });

    const result = run(
      db,
      'UPDATE meals SET archived_at = ? WHERE id = ? AND household_id = ? AND archived_at IS NULL',
      nowIso(), params.data.id, householdId,
    );
    if (!result.changes) return reply.code(404).send({ error: 'Recipe not found.' });
    return reply.code(204).send();
  });

  app.put('/api/plan-entries/:id/ratings', async (request, reply) => {
    const context = requireAuth(request);
    const today = householdToday(context);
    const params = idParams.safeParse(request.params);
    const body = ratingInput.safeParse(request.body);
    if (!params.success || !body.success) {
      return reply.code(400).send({ error: 'Choose a planned meal and a rating from 1 to 5.' });
    }

    transaction(db, () => {
      const entry = get<{ isPast: number }>(
        db,
        'SELECT scheduled_date < ? AS isPast FROM plan_entries WHERE id = ? AND household_id = ?',
        today, params.data.id, context.householdId,
      );
      if (!entry) throw new HttpError(404, 'Planned meal not found.');
      if (!entry.isPast) throw new HttpError(409, 'A planned meal can be rated after its scheduled date.');

      run(
        db,
        `INSERT INTO plan_entry_ratings (plan_entry_id, member_id, rating) VALUES (?, ?, ?)
         ON CONFLICT (plan_entry_id, member_id)
         DO UPDATE SET rating = excluded.rating, updated_at = ?`,
        params.data.id, context.memberId, body.data.rating, nowIso(),
      );
    });
    ratedMeals.add(1, { rating: String(body.data.rating) });
    return reply.code(204).send();
  });

  app.post('/api/plan-entries', async (request, reply) => {
    const { householdId } = requireAuth(request);
    const parsed = planInput.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid planned meal.' });
    }
    const entry = parsed.data;
    if (!portionsMatchServings(entry.servings, entry.portions.map(({ servings }) => servings))) {
      return reply.code(400).send({ error: 'Member portions must add up to the planned servings.' });
    }
    const memberIds = [...new Set(entry.portions.map(({ memberId }) => memberId))];
    if (memberIds.length !== entry.portions.length) {
      return reply.code(400).send({ error: 'Each household member can only be listed once.' });
    }

    const id = randomUUID();
    transaction(db, () => {
      const members = all(
        db,
        `SELECT id FROM household_members WHERE household_id = ? AND id IN (${memberIds.map(() => '?').join(', ')})`,
        householdId,
        ...memberIds,
      );
      const inserted = run(
        db,
        `INSERT INTO plan_entries
           (id, household_id, meal_id, scheduled_date, meal_slot, servings,
            meal_name_snapshot, calories_per_serving_snapshot)
         SELECT ?, ?, m.id, ?, ?, ?, m.name, m.calories_per_serving
         FROM meals m
         WHERE m.id = ? AND m.household_id = ? AND m.archived_at IS NULL`,
        id, householdId, entry.date, entry.slot, entry.servings, entry.mealId, householdId,
      );
      if (!inserted.changes) throw new HttpError(404, 'Meal not found in this household.');
      if (members.length !== memberIds.length) {
        throw new HttpError(400, 'All portions must belong to household members.');
      }
      for (const portion of entry.portions) {
        run(
          db,
          'INSERT INTO plan_portions (plan_entry_id, member_id, servings) VALUES (?, ?, ?)',
          id, portion.memberId, portion.servings,
        );
      }
    });

    plannedMeals.add(1, { slot: entry.slot });
    return reply.code(201).send({ id });
  });

  app.delete('/api/plan-entries/:id', async (request, reply) => {
    const context = requireAuth(request);
    const today = householdToday(context);
    const params = idParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: 'A planned meal ID is required.' });

    const result = run(
      db,
      'DELETE FROM plan_entries WHERE id = ? AND household_id = ? AND scheduled_date >= ?',
      params.data.id, context.householdId, today,
    );
    if (!result.changes) {
      const past = get(
        db,
        'SELECT 1 AS found FROM plan_entries WHERE id = ? AND household_id = ? AND scheduled_date < ?',
        params.data.id, context.householdId, today,
      );
      if (past) {
        return reply.code(409).send({ error: 'Past planned meals are kept in history and cannot be removed.' });
      }
      return reply.code(404).send({ error: 'Planned meal not found.' });
    }
    return reply.code(204).send();
  });

  app.put('/api/shopping-list/check', async (request, reply) => {
    const { householdId } = requireAuth(request);
    const parsed = checkInput.safeParse(request.body);
    if (!parsed.success || !weekStartQuery.safeParse({ weekStart: parsed.data.weekStart }).success) {
      return reply.code(400).send({ error: 'A valid Monday weekStart is required.' });
    }

    const item = parsed.data;
    run(
      db,
      `INSERT INTO shopping_list_checks (household_id, week_start, normalized_name, unit, checked)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (household_id, week_start, normalized_name, unit)
       DO UPDATE SET checked = excluded.checked`,
      householdId, item.weekStart, normalizeIngredientKey(item.name, item.variant), item.unit, item.checked,
    );
    checkedShoppingItems.add(1, { checked: String(item.checked) });
    return reply.code(204).send();
  });
}
