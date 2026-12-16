import assert from 'node:assert/strict';
import test from 'node:test';
import { run } from './db.js';
import {
  addDays, alex, createTestApp, mondayOnOrBefore, olive, sam, sampleMeal, tinyPngDataUrl, utcToday, type TestApp,
} from './test-support.js';

interface Meal {
  id: string; name: string; photoUrl: string | null; averageRating: number | null; ratingCount: number;
  ingredients: Array<{ name: string; variant: string; quantity: number; unit: string }>; steps: string[];
}

const listMeals = async (t: TestApp, memberId = alex) =>
  (await t.request(memberId, { method: 'GET', url: '/api/meals' })).json() as Meal[];

async function createMeal(t: TestApp, overrides: Record<string, unknown> = {}) {
  const response = await t.request(alex, { method: 'POST', url: '/api/meals', payload: { ...sampleMeal, ...overrides } });
  assert.equal(response.statusCode, 201, response.body);
  return (response.json() as { id: string }).id;
}

async function planMeal(t: TestApp, mealId: string, date: string, slot = 'dinner', servings = 2) {
  const response = await t.request(alex, {
    method: 'POST',
    url: '/api/plan-entries',
    payload: { mealId, date, slot, servings, portions: [{ memberId: alex, servings: servings / 2 }, { memberId: sam, servings: servings / 2 }] },
  });
  assert.equal(response.statusCode, 201, response.body);
  return (response.json() as { id: string }).id;
}

// Inserts a plan entry in the past, which the API itself refuses to create for editing.
function insertPastEntry(t: TestApp, mealId: string, date: string, id = `past-${date}`): string {
  run(
    t.db,
    `INSERT INTO plan_entries (id, household_id, meal_id, scheduled_date, meal_slot, servings, meal_name_snapshot, calories_per_serving_snapshot)
     VALUES (?, 'household-demo', ?, ?, 'dinner', 2, 'Snapshot name', 500)`,
    id, mealId, date,
  );
  run(t.db, 'INSERT INTO plan_portions (plan_entry_id, member_id, servings) VALUES (?, ?, 1), (?, ?, 1)', id, alex, id, sam);
  return id;
}

test('meals list returns ordered ingredients, steps and per-household data', async () => {
  const t = await createTestApp();
  const id = await createMeal(t);
  const meals = await listMeals(t);
  const created = meals.find((meal) => meal.id === id);
  assert.deepEqual(created?.ingredients.map((ingredient) => ingredient.name), ['Carrots', 'Lentils']);
  assert.deepEqual(created?.steps, ['Chop.', 'Simmer.']);
  assert.equal(created?.photoUrl, null);
  assert.equal(created?.averageRating, null);
  assert.equal(created?.ratingCount, 0);
  assert.deepEqual(meals.map((meal) => meal.name), [...meals.map((meal) => meal.name)].sort());
  assert.deepEqual(await listMeals(t, olive), []);

  const invalid = await t.request(alex, { method: 'POST', url: '/api/meals', payload: { ...sampleMeal, ingredients: [] } });
  assert.equal(invalid.statusCode, 400);
  await t.close();
});

test('updating and archiving meals', async () => {
  const t = await createTestApp();
  const id = await createMeal(t);
  const update = await t.request(alex, {
    method: 'PUT', url: `/api/meals/${id}`,
    payload: { ...sampleMeal, name: 'Red lentil stew', steps: ['Only step.'], ingredients: [{ name: 'Lentils', quantity: 1, unit: 'cup' }] },
  });
  assert.equal(update.statusCode, 204);
  const updated = (await listMeals(t)).find((meal) => meal.id === id);
  assert.equal(updated?.name, 'Red lentil stew');
  assert.deepEqual(updated?.steps, ['Only step.']);
  assert.equal(updated?.ingredients.length, 1);

  assert.equal((await t.request(olive, { method: 'PUT', url: `/api/meals/${id}`, payload: sampleMeal })).statusCode, 404);
  assert.equal((await t.request(alex, { method: 'DELETE', url: `/api/meals/${id}` })).statusCode, 204);
  assert.equal((await listMeals(t)).some((meal) => meal.id === id), false);
  assert.equal((await t.request(alex, { method: 'DELETE', url: `/api/meals/${id}` })).statusCode, 404);
  await t.close();
});

test('photos: store, serve, keep, replace and remove', async () => {
  const t = await createTestApp();
  const id = await createMeal(t, { photoUrl: tinyPngDataUrl });

  const stored = (await listMeals(t)).find((meal) => meal.id === id);
  assert.match(stored!.photoUrl!, new RegExp(`^/api/meals/${id}/photo\\?v=\\d+$`));

  const photo = await t.request(sam, { method: 'GET', url: stored!.photoUrl! });
  assert.equal(photo.statusCode, 200);
  assert.equal(photo.headers['content-type'], 'image/png');
  assert.equal(photo.headers['cache-control'], 'private, max-age=31536000, immutable');
  assert.equal(photo.rawPayload.subarray(1, 4).toString(), 'PNG');

  assert.equal((await t.request(olive, { method: 'GET', url: `/api/meals/${id}/photo` })).statusCode, 404);

  const keep = await t.request(alex, { method: 'PUT', url: `/api/meals/${id}`, payload: { ...sampleMeal, photoUrl: stored!.photoUrl } });
  assert.equal(keep.statusCode, 204);
  const afterKeep = (await listMeals(t)).find((meal) => meal.id === id);
  assert.equal(afterKeep?.photoUrl, stored?.photoUrl, 'keeping does not change the cache-busting version');

  await new Promise((resolve) => setTimeout(resolve, 5));
  const replace = await t.request(alex, { method: 'PUT', url: `/api/meals/${id}`, payload: { ...sampleMeal, photoUrl: tinyPngDataUrl } });
  assert.equal(replace.statusCode, 204);
  assert.notEqual((await listMeals(t)).find((meal) => meal.id === id)?.photoUrl, stored?.photoUrl);

  const external = await t.request(alex, { method: 'PUT', url: `/api/meals/${id}`, payload: { ...sampleMeal, photoUrl: 'https://example.test/a.jpg' } });
  assert.equal(external.statusCode, 204);
  assert.equal((await listMeals(t)).find((meal) => meal.id === id)?.photoUrl, 'https://example.test/a.jpg');
  assert.equal((await t.request(alex, { method: 'GET', url: `/api/meals/${id}/photo` })).statusCode, 404);

  await t.request(alex, { method: 'PUT', url: `/api/meals/${id}`, payload: { ...sampleMeal, photoUrl: tinyPngDataUrl } });
  const removed = await t.request(alex, { method: 'PUT', url: `/api/meals/${id}`, payload: { ...sampleMeal, photoUrl: null } });
  assert.equal(removed.statusCode, 204);
  assert.equal((await listMeals(t)).find((meal) => meal.id === id)?.photoUrl, null);
  assert.equal((await t.request(alex, { method: 'GET', url: `/api/meals/${id}/photo` })).statusCode, 404);
  await t.close();
});

test('photo input is validated', async () => {
  const t = await createTestApp();
  const attempts: Array<[string, number]> = [
    ['data:image/gif;base64,R0lGODlh', 400],
    ['data:image/png;base64,AAAA', 400],
    ['data:image/jpeg;base64,' + tinyPngDataUrl.split(',')[1], 400],
    ['javascript:alert(1)', 400],
    ['/api/meals/someone/photo?v=1', 400],
    ['data:image/png;base64,' + 'A'.repeat(900_004), 400],
  ];
  for (const [photoUrl, status] of attempts) {
    const response = await t.request(alex, { method: 'POST', url: '/api/meals', payload: { ...sampleMeal, photoUrl } });
    assert.equal(response.statusCode, status, photoUrl.slice(0, 40));
  }
  const id = await createMeal(t);
  const bad = await t.request(alex, { method: 'PUT', url: `/api/meals/${id}`, payload: { ...sampleMeal, photoUrl: 'ftp://x.test/a.png' } });
  assert.equal(bad.statusCode, 400);
  await t.close();
});

test('plan entries validate portions and are scoped by week', async () => {
  const t = await createTestApp();
  const mealId = await createMeal(t);
  const monday = mondayOnOrBefore(addDays(utcToday(), 7));

  const mismatch = await t.request(alex, {
    method: 'POST', url: '/api/plan-entries',
    payload: { mealId, date: monday, slot: 'dinner', servings: 2, portions: [{ memberId: alex, servings: 1 }] },
  });
  assert.equal(mismatch.statusCode, 400);
  const outsider = await t.request(alex, {
    method: 'POST', url: '/api/plan-entries',
    payload: { mealId, date: monday, slot: 'dinner', servings: 1, portions: [{ memberId: olive, servings: 1 }] },
  });
  assert.equal(outsider.statusCode, 400);
  const unknownMeal = await t.request(alex, {
    method: 'POST', url: '/api/plan-entries',
    payload: { mealId: 'nope', date: monday, slot: 'dinner', servings: 1, portions: [{ memberId: alex, servings: 1 }] },
  });
  assert.equal(unknownMeal.statusCode, 404);

  await planMeal(t, mealId, monday, 'lunch');
  await planMeal(t, mealId, addDays(monday, 6), 'dinner');
  await planMeal(t, mealId, addDays(monday, 7), 'dinner');
  const week = (await t.request(alex, { method: 'GET', url: `/api/plan-entries?weekStart=${monday}` })).json() as Array<{
    date: string; portions: Array<{ memberId: string; servings: number }>;
  }>;
  assert.deepEqual(week.map((entry) => entry.date), [monday, addDays(monday, 6)]);
  assert.deepEqual(week[0]?.portions, [{ memberId: alex, servings: 1 }, { memberId: sam, servings: 1 }]);

  assert.equal((await t.request(alex, { method: 'GET', url: `/api/plan-entries?weekStart=${addDays(monday, 1)}` })).statusCode, 400);
  assert.equal((await t.request(alex, { method: 'GET', url: '/api/plan-entries' })).statusCode, 400);
  await t.close();
});

test('future plan entries can be removed, past ones are kept', async () => {
  const t = await createTestApp();
  const mealId = await createMeal(t);
  const futureId = await planMeal(t, mealId, addDays(utcToday(), 2));
  const pastId = insertPastEntry(t, mealId, addDays(utcToday(), -2));

  assert.equal((await t.request(alex, { method: 'DELETE', url: `/api/plan-entries/${futureId}` })).statusCode, 204);
  assert.equal((await t.request(alex, { method: 'DELETE', url: `/api/plan-entries/${futureId}` })).statusCode, 404);
  assert.equal((await t.request(alex, { method: 'DELETE', url: `/api/plan-entries/${pastId}` })).statusCode, 409);
  await t.close();
});

test('ratings: only for yourself and only after the meal date', async () => {
  const t = await createTestApp();
  const mealId = await createMeal(t);
  const futureId = await planMeal(t, mealId, addDays(utcToday(), 1));
  const todayId = await planMeal(t, mealId, utcToday());
  const pastId = insertPastEntry(t, mealId, addDays(utcToday(), -1));

  for (const id of [futureId, todayId]) {
    const early = await t.request(alex, { method: 'PUT', url: `/api/plan-entries/${id}/ratings`, payload: { rating: 5 } });
    assert.equal(early.statusCode, 409);
  }
  assert.equal((await t.request(alex, { method: 'PUT', url: '/api/plan-entries/missing/ratings', payload: { rating: 5 } })).statusCode, 404);
  assert.equal((await t.request(olive, { method: 'PUT', url: `/api/plan-entries/${pastId}/ratings`, payload: { rating: 5 } })).statusCode, 404);
  assert.equal((await t.request(alex, { method: 'PUT', url: `/api/plan-entries/${pastId}/ratings`, payload: { rating: 6 } })).statusCode, 400);

  assert.equal((await t.request(alex, { method: 'PUT', url: `/api/plan-entries/${pastId}/ratings`, payload: { rating: 5 } })).statusCode, 204);
  assert.equal((await t.request(sam, { method: 'PUT', url: `/api/plan-entries/${pastId}/ratings`, payload: { rating: 2 } })).statusCode, 204);
  assert.equal((await t.request(sam, { method: 'PUT', url: `/api/plan-entries/${pastId}/ratings`, payload: { rating: 3 } })).statusCode, 204);

  const history = (await t.request(alex, { method: 'GET', url: '/api/history' })).json() as {
    entries: Array<{
      id: string; mealName: string; caloriesPerServing: number; averageRating: number; ratingCount: number;
      ratings: Array<{ memberId: string; displayName: string; rating: number }>;
      portions: Array<{ displayName: string; calories: number }>;
    }>;
  };
  const entry = history.entries.find((candidate) => candidate.id === pastId);
  assert.equal(entry?.mealName, 'Snapshot name');
  assert.equal(entry?.caloriesPerServing, 500);
  assert.equal(entry?.averageRating, 4);
  assert.equal(entry?.ratingCount, 2);
  assert.deepEqual(entry?.ratings.map((rating) => [rating.displayName, rating.rating]), [['Alex', 5], ['Sam', 3]]);
  assert.deepEqual(entry?.portions.map((portion) => portion.calories), [500, 500]);

  const meal = (await listMeals(t)).find((candidate) => candidate.id === mealId);
  assert.equal(meal?.averageRating, 4);
  assert.equal(meal?.ratingCount, 2);
  await t.close();
});

test('history excludes today, orders newest first and paginates', async () => {
  const t = await createTestApp();
  const mealId = await createMeal(t, { photoUrl: tinyPngDataUrl });
  await planMeal(t, mealId, utcToday());
  for (let offset = 1; offset <= 31; offset += 1) insertPastEntry(t, mealId, addDays(utcToday(), -offset));

  const first = (await t.request(alex, { method: 'GET', url: '/api/history' })).json() as {
    entries: Array<{ date: string; photoUrl: string }>; nextCursor: { beforeDate: string; beforeId: string } | null;
  };
  assert.equal(first.entries.length, 30);
  assert.equal(first.entries[0]?.date, addDays(utcToday(), -1));
  assert.match(first.entries[0]!.photoUrl, new RegExp(`^/api/meals/${mealId}/photo\\?v=\\d+$`));
  const second = (await t.request(alex, {
    method: 'GET', url: `/api/history?beforeDate=${first.nextCursor!.beforeDate}&beforeId=${first.nextCursor!.beforeId}`,
  })).json() as { entries: unknown[]; nextCursor: unknown };
  assert.equal(second.entries.length, 1);
  assert.equal(second.nextCursor, null);
  assert.equal((await t.request(alex, { method: 'GET', url: '/api/history?beforeId=x' })).statusCode, 400);
  await t.close();
});

test('shopping list aggregates by ingredient and unit, scales by servings and tracks checks', async () => {
  const t = await createTestApp();
  const monday = mondayOnOrBefore(addDays(utcToday(), 7));
  const stew = await createMeal(t, {
    name: 'Stew', servings: 4,
    ingredients: [
      { name: 'Carrots', variant: 'diced', quantity: 4, unit: 'each' },
      { name: 'Onion', quantity: 1, unit: 'each' },
    ],
  });
  const soup = await createMeal(t, {
    name: 'Soup', servings: 2,
    ingredients: [
      { name: 'carrots', variant: 'Diced', quantity: 2, unit: 'each' },
      { name: 'Carrots', variant: 'whole', quantity: 1, unit: 'each' },
      { name: 'Onion', quantity: 1, unit: 'cups' },
    ],
  });
  await planMeal(t, stew, monday, 'dinner', 2);
  await planMeal(t, stew, addDays(monday, 1), 'dinner', 4);
  await planMeal(t, soup, addDays(monday, 2), 'lunch', 4);
  await planMeal(t, soup, addDays(monday, 8), 'lunch', 4);

  const read = async () => (await t.request(sam, { method: 'GET', url: `/api/shopping-list?weekStart=${monday}` })).json() as Array<{
    key: string; name: string; variant: string; unit: string; quantity: number; sources: string[]; checked: boolean;
  }>;
  const items = await read();
  assert.deepEqual(items.map((item) => [item.key, item.unit, item.quantity, item.sources, item.checked]), [
    ['carrots::diced', 'each', 2 + 4 + 4, ['Soup', 'Stew'], false],
    ['carrots::whole', 'each', 2, ['Soup'], false],
    ['onion', 'cups', 2, ['Soup'], false],
    ['onion', 'each', 0.5 + 1, ['Stew'], false],
  ]);
  assert.equal(items[0]?.variant, 'Diced');

  const check = (checked: boolean) => t.request(alex, {
    method: 'PUT', url: '/api/shopping-list/check',
    payload: { weekStart: monday, name: 'CARROTS', variant: 'diced', unit: 'each', checked },
  });
  assert.equal((await check(true)).statusCode, 204);
  assert.deepEqual((await read()).map((item) => item.checked), [true, false, false, false]);
  assert.equal((await check(false)).statusCode, 204);
  assert.deepEqual((await read()).map((item) => item.checked), [false, false, false, false]);

  const badWeek = await t.request(alex, {
    method: 'PUT', url: '/api/shopping-list/check',
    payload: { weekStart: addDays(monday, 1), name: 'x', unit: 'each', checked: true },
  });
  assert.equal(badWeek.statusCode, 400);
  assert.deepEqual((await t.request(olive, { method: 'GET', url: `/api/shopping-list?weekStart=${monday}` })).json(), []);
  await t.close();
});
