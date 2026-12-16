import assert from 'node:assert/strict';
import test from 'node:test';
import { all, get } from './db.js';
import { addDays, alex, createTestApp, olive, sam, utcToday, type TestApp } from './test-support.js';

interface Task {
  id: string;
  title: string;
  dueDate: string | null;
  status: string;
  choreId: string | null;
  choreActive: boolean | null;
  choreNextDueDate: string | null;
}

const tasks = async (t: TestApp) => (await t.request(alex, { method: 'GET', url: '/api/household/tasks' })).json() as Task[];
const chores = async (t: TestApp) => (await t.request(alex, { method: 'GET', url: '/api/household/chores' })).json() as Array<{
  id: string; isActive: boolean; nextDueDate: string; cadence: string;
}>;

async function createDailyChore(t: TestApp, startDate = utcToday()) {
  const response = await t.request(alex, {
    method: 'POST',
    url: '/api/household/chores',
    payload: { title: 'Dishes', cadence: 'daily', startDate, assignedToMemberId: sam },
  });
  assert.equal(response.statusCode, 201);
  return response.json() as { id: string; choreId: string };
}

test('creating a chore creates its first task and validates the weekday rules', async () => {
  const t = await createTestApp();
  const bad = await t.request(alex, {
    method: 'POST', url: '/api/household/chores',
    payload: { title: 'Weekly', cadence: 'weekly', startDate: utcToday() },
  });
  assert.equal(bad.statusCode, 400);

  const outsider = await t.request(alex, {
    method: 'POST', url: '/api/household/chores',
    payload: { title: 'Dishes', cadence: 'daily', startDate: utcToday(), assignedToMemberId: 'member-outsider' },
  });
  assert.equal(outsider.statusCode, 400);

  const created = await createDailyChore(t);
  const [task] = await tasks(t);
  assert.equal(task?.id, created.id);
  assert.equal(task?.choreActive, true);
  assert.equal(task?.dueDate, utcToday());
  assert.equal((await chores(t))[0]?.nextDueDate, utcToday());
  await t.close();
});

test('completing a chore task advances the chore and creates the next occurrence once', async () => {
  const t = await createTestApp();
  const created = await createDailyChore(t);
  const done = await t.request(alex, {
    method: 'PATCH', url: `/api/household/tasks/${created.id}/status`, payload: { status: 'done' },
  });
  assert.equal(done.statusCode, 204);

  const afterDone = await tasks(t);
  assert.equal(afterDone.length, 2);
  const next = afterDone.find((task) => task.status === 'todo');
  assert.equal(next?.dueDate, addDays(utcToday(), 1));
  assert.equal((await chores(t))[0]?.nextDueDate, addDays(utcToday(), 1));

  await t.request(alex, { method: 'PATCH', url: `/api/household/tasks/${created.id}/status`, payload: { status: 'done' } });
  assert.equal((await tasks(t)).length, 2, 're-completing an old occurrence does not duplicate the next one');
  await t.close();
});

test('missed periods are skipped rather than backfilled', async () => {
  const t = await createTestApp();
  const created = await createDailyChore(t, addDays(utcToday(), -10));
  await t.request(alex, { method: 'PATCH', url: `/api/household/tasks/${created.id}/status`, payload: { status: 'done' } });
  const next = (await tasks(t)).find((task) => task.status === 'todo');
  assert.equal(next?.dueDate, addDays(utcToday(), 1));
  await t.close();
});

test('pausing a chore keeps it listed and resuming restores a single open task', async () => {
  const t = await createTestApp();
  const created = await createDailyChore(t);

  const paused = await t.request(alex, { method: 'PATCH', url: `/api/household/chores/${created.choreId}`, payload: { active: false } });
  assert.equal(paused.statusCode, 204);
  assert.equal((await chores(t))[0]?.isActive, false);
  assert.equal((await tasks(t)).find((task) => task.id === created.id)?.choreActive, false);

  await t.request(alex, { method: 'PATCH', url: `/api/household/tasks/${created.id}/status`, payload: { status: 'done' } });
  assert.equal((await tasks(t)).length, 1, 'a paused chore does not spawn a new task');

  const resumed = await t.request(alex, { method: 'PATCH', url: `/api/household/chores/${created.choreId}`, payload: { active: true } });
  assert.equal(resumed.statusCode, 204);
  const open = (await tasks(t)).filter((task) => task.status !== 'done');
  assert.equal(open.length, 1);
  assert.equal(open[0]?.dueDate, addDays(utcToday(), 1));

  await t.request(alex, { method: 'PATCH', url: `/api/household/chores/${created.choreId}`, payload: { active: true } });
  assert.equal((await tasks(t)).filter((task) => task.status !== 'done').length, 1, 'resuming twice stays idempotent');

  const missing = await t.request(alex, { method: 'PATCH', url: '/api/household/chores/nope', payload: { active: true } });
  assert.equal(missing.statusCode, 404);
  await t.close();
});

test('archiving a chore occurrence advances the chore; restoring brings the task back', async () => {
  const t = await createTestApp();
  const created = await createDailyChore(t);

  const archived = await t.request(alex, { method: 'PATCH', url: `/api/household/tasks/${created.id}/archive`, payload: { archived: true } });
  assert.equal(archived.statusCode, 204);
  const active = await tasks(t);
  assert.deepEqual(active.map((task) => task.dueDate), [addDays(utcToday(), 1)]);

  const archive = (await t.request(alex, { method: 'GET', url: '/api/household/tasks/archive' })).json() as Array<{ id: string; archivedAt: string }>;
  assert.equal(archive.length, 1);
  assert.equal(archive[0]?.id, created.id);
  assert.match(archive[0]!.archivedAt, /^\d{4}-\d{2}-\d{2}T.*Z$/);

  const archivedUpdate = await t.request(alex, {
    method: 'PUT', url: `/api/household/tasks/${created.id}`, payload: { title: 'x', dueDate: utcToday() },
  });
  assert.equal(archivedUpdate.statusCode, 404);

  await t.request(alex, { method: 'PATCH', url: `/api/household/tasks/${created.id}/archive`, payload: { archived: false } });
  assert.equal((await tasks(t)).length, 2);
  await t.close();
});

test('editing a chore occurrence updates the chore and refuses duplicate dates', async () => {
  const t = await createTestApp();
  const created = await createDailyChore(t);
  await t.request(alex, { method: 'PATCH', url: `/api/household/tasks/${created.id}/status`, payload: { status: 'done' } });
  const next = (await tasks(t)).find((task) => task.status === 'todo')!;

  const noDate = await t.request(alex, { method: 'PUT', url: `/api/household/tasks/${next.id}`, payload: { title: 'Dishes' } });
  assert.equal(noDate.statusCode, 400);

  const duplicate = await t.request(alex, {
    method: 'PUT', url: `/api/household/tasks/${next.id}`, payload: { title: 'Dishes', dueDate: utcToday() },
  });
  assert.equal(duplicate.statusCode, 409);

  const moved = addDays(utcToday(), 3);
  const updated = await t.request(alex, {
    method: 'PUT', url: `/api/household/tasks/${next.id}`, payload: { title: 'Dishes!', dueDate: moved, assignedToMemberId: alex },
  });
  assert.equal(updated.statusCode, 204);
  assert.equal((await chores(t))[0]?.nextDueDate, moved);
  assert.equal(get<{ title: string }>(t.db, 'SELECT title FROM household_chores')?.title, 'Dishes!');
  await t.close();
});

test('deleting a chore keeps its tasks as plain tasks', async () => {
  const t = await createTestApp();
  const created = await createDailyChore(t);
  const removed = await t.request(alex, { method: 'DELETE', url: `/api/household/chores/${created.choreId}` });
  assert.equal(removed.statusCode, 204);
  const [task] = await tasks(t);
  assert.equal(task?.choreId, null);
  assert.equal(all(t.db, 'SELECT id FROM household_chores').length, 0);
  assert.equal((await t.request(alex, { method: 'DELETE', url: `/api/household/chores/${created.choreId}` })).statusCode, 404);
  await t.close();
});

test('weekly chores land on their weekday', async () => {
  const t = await createTestApp();
  const response = await t.request(alex, {
    method: 'POST', url: '/api/household/chores',
    payload: { title: 'Trash', cadence: 'weekly', weekday: 3, startDate: '2026-12-14' },
  });
  assert.equal(response.statusCode, 201);
  assert.equal((await chores(t))[0]?.nextDueDate, '2026-12-16');
  await t.close();
});

test('editing a chore schedule updates its open task and keeps finished occurrences', async () => {
  const t = await createTestApp();
  const created = await createDailyChore(t);
  await t.request(alex, { method: 'PATCH', url: `/api/household/tasks/${created.id}/status`, payload: { status: 'done' } });
  const open = (await tasks(t)).find((task) => task.status === 'todo')!;
  await t.request(alex, { method: 'PATCH', url: `/api/household/tasks/${open.id}/status`, payload: { status: 'in_progress' } });

  const weekdayOf = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();
  const target = addDays(utcToday(), 10);
  const response = await t.request(alex, {
    method: 'PUT',
    url: `/api/household/chores/${created.choreId}`,
    payload: {
      title: 'Vacuum', description: 'Whole house', cadence: 'weekly', weekday: weekdayOf(target),
      nextDueDate: target, assignedToMemberId: null,
    },
  });
  assert.equal(response.statusCode, 204);

  const all = await tasks(t);
  const edited = all.find((task) => task.id === open.id)!;
  assert.deepEqual([edited.title, edited.dueDate, edited.status], ['Vacuum', target, 'in_progress']);
  const finished = all.find((task) => task.id === created.id)!;
  assert.deepEqual([finished.title, finished.dueDate, finished.status], ['Dishes', utcToday(), 'done']);
  const [chore] = await chores(t);
  assert.deepEqual([chore?.cadence, chore?.nextDueDate], ['weekly', target]);

  const shifted = addDays(target, 1);
  const snapped = await t.request(alex, {
    method: 'PUT',
    url: `/api/household/chores/${created.choreId}`,
    payload: { title: 'Vacuum', cadence: 'weekly', weekday: weekdayOf(target), nextDueDate: shifted },
  });
  assert.equal(snapped.statusCode, 204);
  assert.equal((await chores(t))[0]?.nextDueDate, addDays(target, 7), 'a weekly date snaps forward to its weekday');
  await t.close();
});

test('editing a chore validates its input, household and date clashes', async () => {
  const t = await createTestApp();
  const created = await createDailyChore(t);
  const url = `/api/household/chores/${created.choreId}`;
  const valid = { title: 'Dishes', cadence: 'daily', weekday: null, nextDueDate: utcToday() };

  assert.equal((await t.request(alex, { method: 'PUT', url, payload: { ...valid, title: '  ' } })).statusCode, 400);
  assert.equal((await t.request(alex, { method: 'PUT', url, payload: { ...valid, cadence: 'weekly' } })).statusCode, 400);
  assert.equal((await t.request(alex, { method: 'PUT', url, payload: { ...valid, weekday: 2 } })).statusCode, 400);
  assert.equal((await t.request(alex, { method: 'PUT', url, payload: { ...valid, nextDueDate: '2025-02-30' } })).statusCode, 400);
  assert.equal((await t.request(alex, { method: 'PUT', url, payload: { ...valid, assignedToMemberId: olive } })).statusCode, 400);
  assert.equal((await t.request(alex, { method: 'PUT', url: '/api/household/chores/nope', payload: valid })).statusCode, 404);
  assert.equal((await t.request(olive, { method: 'PUT', url, payload: valid })).statusCode, 404);

  await t.request(alex, { method: 'PATCH', url: `/api/household/tasks/${created.id}/status`, payload: { status: 'done' } });
  const clash = await t.request(alex, { method: 'PUT', url, payload: { ...valid, nextDueDate: utcToday() } });
  assert.equal(clash.statusCode, 409, 'moving the next due date onto an existing occurrence is refused');
  await t.close();
});
