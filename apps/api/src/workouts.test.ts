import assert from 'node:assert/strict';
import test from 'node:test';
import { addDays, alex, createTestApp, sam, utcToday, type TestApp } from './test-support.js';

const routine = (days: number[]) => ({
  name: 'Push day',
  scheduleDays: days,
  weightUnit: 'kg',
  exercises: [
    { name: 'Bench', sets: 3, reps: 8, weight: 60.5, focusTags: ['chest'] },
    { name: 'Dips', sets: 3, reps: 10, weight: 0 },
  ],
});

const weekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();

async function createRoutine(t: TestApp, memberId: string, days = [0, 1, 2, 3, 4, 5, 6]) {
  const response = await t.request(memberId, { method: 'POST', url: '/api/workout-routines', payload: routine(days) });
  assert.equal(response.statusCode, 201);
  return (response.json() as { id: string }).id;
}

test('routines round-trip with arrays, booleans and ordered exercises', async () => {
  const t = await createTestApp();
  const id = await createRoutine(t, alex, [1, 3, 5]);
  const body = (await t.request(alex, { method: 'GET', url: '/api/workout-routines' })).json() as {
    routines: Array<{ id: string; scheduleDays: number[]; isActive: boolean; exercises: Array<{ name: string; focusTags: string[]; weight: number }> }>;
    todayCompletions: string[];
  };
  assert.equal(body.routines.length, 1);
  assert.equal(body.routines[0]?.id, id);
  assert.deepEqual(body.routines[0]?.scheduleDays, [1, 3, 5]);
  assert.equal(body.routines[0]?.isActive, true);
  assert.deepEqual(body.routines[0]?.exercises.map((exercise) => exercise.name), ['Bench', 'Dips']);
  assert.deepEqual(body.routines[0]?.exercises[0]?.focusTags, ['chest']);
  assert.deepEqual(body.routines[0]?.exercises[1]?.focusTags, []);
  assert.equal(body.routines[0]?.exercises[0]?.weight, 60.5);
  assert.deepEqual(body.todayCompletions, []);

  const dup = await t.request(alex, { method: 'POST', url: '/api/workout-routines', payload: routine([1, 1]) });
  assert.equal(dup.statusCode, 400);
  await t.close();
});

test('another member cannot see, edit, pause, complete or delete someone else\'s routine', async () => {
  const t = await createTestApp();
  const id = await createRoutine(t, alex);

  assert.deepEqual(
    ((await t.request(sam, { method: 'GET', url: '/api/workout-routines' })).json() as { routines: unknown[] }).routines,
    [],
  );
  const attempts = [
    t.request(sam, { method: 'PUT', url: `/api/workout-routines/${id}`, payload: routine([2]) }),
    t.request(sam, { method: 'PATCH', url: `/api/workout-routines/${id}`, payload: { active: false } }),
    t.request(sam, { method: 'POST', url: `/api/workout-routines/${id}/completions`, payload: { date: utcToday() } }),
    t.request(sam, { method: 'DELETE', url: `/api/workout-routines/${id}` }),
  ];
  for (const response of await Promise.all(attempts)) assert.equal(response.statusCode, 404);

  const stillThere = (await t.request(alex, { method: 'GET', url: '/api/workout-routines' })).json() as {
    routines: Array<{ name: string; isActive: boolean; scheduleDays: number[] }>;
  };
  assert.equal(stillThere.routines[0]?.isActive, true);
  assert.equal(stillThere.routines[0]?.scheduleDays.length, 7);
  await t.close();
});

test('owners can edit, pause and resume their own routines', async () => {
  const t = await createTestApp();
  const id = await createRoutine(t, alex);
  const edit = await t.request(alex, { method: 'PUT', url: `/api/workout-routines/${id}`, payload: { ...routine([2]), name: 'Pull day' } });
  assert.equal(edit.statusCode, 204);
  await t.request(alex, { method: 'PATCH', url: `/api/workout-routines/${id}`, payload: { active: false } });
  const body = (await t.request(alex, { method: 'GET', url: '/api/workout-routines' })).json() as {
    routines: Array<{ name: string; isActive: boolean; scheduleDays: number[] }>;
  };
  assert.deepEqual(
    [body.routines[0]?.name, body.routines[0]?.isActive, body.routines[0]?.scheduleDays],
    ['Pull day', false, [2]],
  );
  const paused = await t.request(alex, {
    method: 'POST', url: `/api/workout-routines/${id}/completions`, payload: { date: utcToday() },
  });
  assert.equal(paused.statusCode, 409);
  await t.close();
});

test('completions snapshot the routine, are idempotent and appear in history and today\'s list', async () => {
  const t = await createTestApp();
  const id = await createRoutine(t, alex);
  const today = utcToday();
  const yesterday = addDays(today, -1);

  for (const date of [today, today, yesterday]) {
    const response = await t.request(alex, { method: 'POST', url: `/api/workout-routines/${id}/completions`, payload: { date } });
    assert.equal(response.statusCode, 204);
  }
  const body = (await t.request(alex, { method: 'GET', url: '/api/workout-routines' })).json() as { todayCompletions: string[] };
  assert.deepEqual(body.todayCompletions, [id]);

  const history = (await t.request(alex, { method: 'GET', url: '/api/workouts/history' })).json() as {
    entries: Array<{ date: string; routineName: string; memberName: string; completedAt: string; exercises: Array<{ name: string; weightUnit: string; focusTags: string[] }> }>;
    nextCursor: unknown;
  };
  assert.deepEqual(history.entries.map((entry) => entry.date), [today, yesterday]);
  assert.equal(history.entries[0]?.routineName, 'Push day');
  assert.equal(history.entries[0]?.memberName, 'Alex');
  assert.match(history.entries[0]!.completedAt, /Z$/);
  assert.equal(history.entries[0]?.exercises[0]?.weightUnit, 'kg');
  assert.deepEqual(history.entries[0]?.exercises[0]?.focusTags, ['chest']);
  assert.equal(history.nextCursor, null);

  const samHistory = (await t.request(sam, { method: 'GET', url: '/api/workouts/history' })).json() as { entries: unknown[] };
  assert.equal(samHistory.entries.length, 0);

  await t.request(alex, { method: 'DELETE', url: `/api/workout-routines/${id}` });
  const afterDelete = (await t.request(alex, { method: 'GET', url: '/api/workouts/history' })).json() as { entries: unknown[] };
  assert.equal(afterDelete.entries.length, 2, 'history survives deleting the routine');
  await t.close();
});

test('workouts can only be completed on scheduled weekdays', async () => {
  const t = await createTestApp();
  const today = utcToday();
  const id = await createRoutine(t, alex, [(weekday(today) + 1) % 7]);
  const response = await t.request(alex, { method: 'POST', url: `/api/workout-routines/${id}/completions`, payload: { date: today } });
  assert.equal(response.statusCode, 409);
  await t.close();
});

test('workout history paginates with a cursor', async () => {
  const t = await createTestApp();
  const id = await createRoutine(t, alex);
  for (let offset = 0; offset < 32; offset += 1) {
    await t.request(alex, {
      method: 'POST', url: `/api/workout-routines/${id}/completions`, payload: { date: addDays(utcToday(), -offset) },
    });
  }
  const first = (await t.request(alex, { method: 'GET', url: '/api/workouts/history' })).json() as {
    entries: Array<{ id: string }>; nextCursor: { beforeDate: string; beforeId: string } | null;
  };
  assert.equal(first.entries.length, 30);
  assert.ok(first.nextCursor);
  const second = (await t.request(alex, {
    method: 'GET', url: `/api/workouts/history?beforeDate=${first.nextCursor.beforeDate}&beforeId=${first.nextCursor.beforeId}`,
  })).json() as { entries: unknown[]; nextCursor: unknown };
  assert.equal(second.entries.length, 2);
  assert.equal(second.nextCursor, null);

  const incomplete = await t.request(alex, { method: 'GET', url: '/api/workouts/history?beforeDate=2026-01-01' });
  assert.equal(incomplete.statusCode, 400);
  await t.close();
});
