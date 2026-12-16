import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { LightMyRequestResponse } from 'fastify';
import { all, get, run, type Db } from './db.js';
import { migrateDatabase, latestSchemaVersion, schemaVersion } from './migrations.js';
import { purgeExpired } from './maintenance.js';
import {
  buildDigest,
  createWebPushSender,
  ensureVapidKeys,
  runReminderTick,
  vapidSubject,
  type PushOutcome,
  type PushSender,
  type PushTarget,
} from './reminders.js';
import { deriveScopes } from './scopes.js';
import { HouseholdEventHub } from './realtime.js';
import { alex, createTestApp, memoryDatabase, olive, sam, type TestApp } from './test-support.js';

const p256dh = Buffer.alloc(65, 7).toString('base64url');
const auth = Buffer.alloc(16, 9).toString('base64url');
const endpoint = (name: string): string => `https://push.example.com/send/${name}`;
const device = (name: string, label?: string) => ({ endpoint: endpoint(name), keys: { p256dh, auth }, ...(label === undefined ? {} : { label }) });

class FakeSender implements PushSender {
  readonly calls: Array<{ endpoint: string; payload: Record<string, string> }> = [];
  outcomes = new Map<string, PushOutcome>();
  fallback: PushOutcome = 'ok';

  async send(target: PushTarget, payload: string): Promise<PushOutcome> {
    this.calls.push({ endpoint: target.endpoint, payload: JSON.parse(payload) as Record<string, string> });
    return this.outcomes.get(target.endpoint) ?? this.fallback;
  }
}

interface Rule { type: string; enabled: boolean; time: string; days: number[] }
const everyDay = [0, 1, 2, 3, 4, 5, 6];
const baseRules = (): Rule[] => [
  { type: 'tasks', enabled: true, time: '08:00', days: everyDay },
  { type: 'chores', enabled: true, time: '08:00', days: everyDay },
  { type: 'workouts', enabled: true, time: '07:30', days: everyDay },
  { type: 'meals', enabled: false, time: '16:00', days: everyDay },
];
const tasksOnly = (): Rule[] => baseRules().map((rule) => ({ ...rule, enabled: rule.type === 'tasks' }));
const withRule = (type: string, patch: Partial<Rule>): Rule[] =>
  baseRules().map((rule) => (rule.type === type ? { ...rule, ...patch } : rule));

// 2026-03-04 is a Wednesday; Tokyo (UTC+9, no DST) is a fixed offset from UTC.
const tokyoAt = (time: string, date = '2026-03-04'): Date => new Date(`${date}T${time}:00+09:00`);

interface Fixture extends TestApp {
  sender: FakeSender;
  clock: { now: Date };
  put(memberId: string, body: unknown): Promise<LightMyRequestResponse>;
  get(memberId: string): Promise<LightMyRequestResponse>;
  addDevice(memberId: string, name: string, label?: string): Promise<LightMyRequestResponse>;
  tick(time: string, date?: string): ReturnType<typeof runReminderTick>;
  loggedTypes(memberId?: string): string[];
}

async function fixture(options: { timeZone?: string; enabled?: boolean } = {}): Promise<Fixture> {
  const sender = new FakeSender();
  const clock = { now: tokyoAt('06:00') };
  const t = await createTestApp({
    reminders: { enabled: options.enabled ?? true, schedule: false, sender, now: () => clock.now },
  });
  run(t.db, 'UPDATE households SET time_zone = ? WHERE id = ?', options.timeZone ?? 'Asia/Tokyo', 'household-demo');
  return {
    ...t,
    sender,
    clock,
    put: (memberId, payload) => t.request(memberId, { method: 'PUT', url: '/api/reminders', payload: payload as object }),
    get: (memberId) => t.request(memberId, { method: 'GET', url: '/api/reminders' }),
    addDevice: (memberId, name, label) => t.request(memberId, {
      method: 'POST', url: '/api/reminders/devices', payload: device(name, label),
    }),
    tick: (time, date) => {
      clock.now = tokyoAt(time, date);
      return runReminderTick(t.db, clock.now, sender);
    },
    loggedTypes: (memberId = alex) => all<{ type: string }>(
      t.db, 'SELECT type FROM reminder_log WHERE member_id = ? ORDER BY type', memberId,
    ).map((row) => row.type),
  };
}

interface TaskSeed { title: string; due?: string | null; assignee?: string; status?: string; archived?: boolean; choreId?: string }
function addTask(db: Db, seed: TaskSeed): string {
  const id = randomUUID();
  run(
    db,
    `INSERT INTO household_tasks (id, household_id, title, due_date, status, assigned_to_member_id, chore_id, archived_at)
     VALUES (?, 'household-demo', ?, ?, ?, ?, ?, ?)`,
    id, seed.title, seed.due === undefined ? '2026-03-04' : seed.due, seed.status ?? 'todo',
    seed.assignee ?? alex, seed.choreId ?? null, seed.archived ? '2026-03-01T00:00:00Z' : null,
  );
  return id;
}

function addChore(db: Db, active = true): string {
  const id = randomUUID();
  run(
    db,
    `INSERT INTO household_chores (id, household_id, title, cadence, next_due_date, assigned_to_member_id, is_active)
     VALUES (?, 'household-demo', 'Chore', 'daily', '2026-03-04', ?, ?)`,
    id, alex, active,
  );
  return id;
}

function addRoutine(db: Db, name: string, options: { days?: number[]; memberId?: string; active?: boolean } = {}): string {
  const id = randomUUID();
  run(
    db,
    `INSERT INTO workout_routines (id, household_id, member_id, name, schedule_days, is_active)
     VALUES (?, 'household-demo', ?, ?, ?, ?)`,
    id, options.memberId ?? alex, name, JSON.stringify(options.days ?? [3]), options.active ?? true,
  );
  return id;
}

function addPlan(db: Db, slot: string, mealId: string, portions: Record<string, number>, date = '2026-03-04'): void {
  const id = randomUUID();
  run(
    db,
    `INSERT INTO plan_entries (id, household_id, meal_id, scheduled_date, meal_slot, servings)
     VALUES (?, 'household-demo', ?, ?, ?, 2)`,
    id, mealId, date, slot,
  );
  for (const [memberId, servings] of Object.entries(portions)) {
    run(db, 'INSERT INTO plan_portions (plan_entry_id, member_id, servings) VALUES (?, ?, ?)', id, memberId, servings);
  }
}

test('migration 3 creates the reminder tables and re-running migrations is a no-op', () => {
  const db = memoryDatabase();
  assert.equal(schemaVersion(db), latestSchemaVersion);
  assert.ok(latestSchemaVersion >= 3);
  migrateDatabase(db);
  migrateDatabase(db);
  assert.equal(schemaVersion(db), latestSchemaVersion);
  const tables = all<{ name: string }>(db, "SELECT name FROM sqlite_master WHERE type = 'table'").map((row) => row.name);
  for (const name of ['app_settings', 'push_subscriptions', 'reminder_settings', 'reminder_rules', 'reminder_log']) {
    assert.ok(tables.includes(name), name);
  }
  db.close();
});

test('settings default to everything opt-in off and expose push availability', async () => {
  const t = await fixture();
  const body = (await t.get(alex)).json() as {
    pushAvailable: boolean; publicKey: string; timeZone: string; settings: unknown; devices: unknown[];
  };
  assert.equal(body.pushAvailable, true);
  assert.match(body.publicKey, /^[A-Za-z0-9_-]{80,}$/);
  assert.equal(body.timeZone, 'Asia/Tokyo');
  assert.deepEqual(body.settings, { enabled: false, pausedUntil: null, rules: baseRules() });
  assert.deepEqual(body.devices, []);
  await t.close();
});

test('push is unavailable when reminders are not enabled on the server', async () => {
  const t = await fixture({ enabled: false });
  const body = (await t.get(alex)).json() as { pushAvailable: boolean; publicKey: string | null };
  assert.equal(body.pushAvailable, false);
  assert.equal(body.publicKey, null);
  await t.addDevice(alex, 'a');
  const test = await t.request(alex, { method: 'POST', url: '/api/reminders/test' });
  assert.equal(test.statusCode, 503);
  await t.close();
});

test('settings validation rejects bad input with the first message', async () => {
  const t = await fixture();
  const valid = { enabled: true, pausedUntil: null, rules: baseRules() };
  assert.equal((await t.put(alex, valid)).statusCode, 204);

  const hour = 60 * 60 * 1000;
  const cases: Array<[string, unknown]> = [
    ['bad time', { ...valid, rules: withRule('tasks', { time: '25:00' }) }],
    ['bad time format', { ...valid, rules: withRule('tasks', { time: '8:00' }) }],
    ['empty days', { ...valid, rules: withRule('tasks', { days: [] }) }],
    ['duplicate days', { ...valid, rules: withRule('tasks', { days: [1, 1] }) }],
    ['day out of range', { ...valid, rules: withRule('tasks', { days: [7] }) }],
    ['missing type', { ...valid, rules: baseRules().slice(1) }],
    ['duplicate type', { ...valid, rules: [...baseRules().slice(1), baseRules()[1]] }],
    ['unknown type', { ...valid, rules: [...baseRules().slice(1), { ...baseRules()[0], type: 'laundry' }] }],
    ['past pause', { ...valid, pausedUntil: new Date(t.clock.now.getTime() - hour).toISOString() }],
    ['too far pause', { ...valid, pausedUntil: new Date(t.clock.now.getTime() + 32 * 24 * hour).toISOString() }],
    ['garbage pause', { ...valid, pausedUntil: 'tomorrow' }],
    ['missing enabled', { pausedUntil: null, rules: baseRules() }],
  ];
  for (const [name, body] of cases) {
    const response = await t.put(alex, body);
    assert.equal(response.statusCode, 400, name);
    assert.equal(typeof (response.json() as { error: string }).error, 'string', name);
  }

  const edge = new Date(t.clock.now.getTime() + 31 * 24 * hour).toISOString();
  assert.equal((await t.put(alex, { ...valid, pausedUntil: edge })).statusCode, 204);
  await t.close();
});

test('settings are saved per member with sorted days and expired pauses read as null', async () => {
  const t = await fixture();
  const pausedUntil = new Date(t.clock.now.getTime() + 3600_000).toISOString();
  const rules = withRule('workouts', { time: '06:15', days: [6, 1, 3], enabled: false });
  assert.equal((await t.put(alex, { enabled: true, pausedUntil, rules })).statusCode, 204);

  const saved = (await t.get(alex)).json() as { settings: { enabled: boolean; pausedUntil: string; rules: Rule[] } };
  assert.equal(saved.settings.enabled, true);
  assert.equal(saved.settings.pausedUntil, pausedUntil);
  assert.deepEqual(saved.settings.rules[2], { type: 'workouts', enabled: false, time: '06:15', days: [1, 3, 6] });
  assert.deepEqual(saved.settings.rules.map((rule) => rule.type), ['tasks', 'chores', 'workouts', 'meals']);

  const other = (await t.get(sam)).json() as { settings: unknown };
  assert.deepEqual(other.settings, { enabled: false, pausedUntil: null, rules: baseRules() });

  t.clock.now = new Date(t.clock.now.getTime() + 2 * 3600_000);
  const later = (await t.get(alex)).json() as { settings: { pausedUntil: string | null } };
  assert.equal(later.settings.pausedUntil, null);
  await t.close();
});

test('devices are upserted, reassigned, limited and only removable by their owner', async () => {
  const t = await fixture();
  const created = await t.addDevice(alex, 'one', '  Chrome on Android  ');
  assert.equal(created.statusCode, 201);
  const { id } = created.json() as { id: string };

  t.clock.now = new Date(t.clock.now.getTime() + 60_000);
  const again = await t.addDevice(alex, 'one');
  assert.equal((again.json() as { id: string }).id, id);
  let devices = ((await t.get(alex)).json() as { devices: Array<Record<string, unknown>> }).devices;
  assert.equal(devices.length, 1);
  assert.equal(devices[0]!.label, 'Chrome on Android', 'an omitted label keeps the existing one');
  assert.equal(devices[0]!.endpoint, endpoint('one'));
  assert.equal(devices[0]!.lastSuccessAt, null);

  const reassigned = await t.addDevice(sam, 'one', 'Sam phone');
  assert.equal((reassigned.json() as { id: string }).id, id);
  assert.equal(((await t.get(alex)).json() as { devices: unknown[] }).devices.length, 0);
  devices = ((await t.get(sam)).json() as { devices: Array<Record<string, unknown>> }).devices;
  assert.equal(devices[0]!.label, 'Sam phone');
  assert.equal((await t.request(alex, { method: 'DELETE', url: `/api/reminders/devices/${id}` })).statusCode, 404);
  assert.equal((await t.request(olive, { method: 'DELETE', url: `/api/reminders/devices/${id}` })).statusCode, 404);
  assert.equal((await t.request(sam, { method: 'DELETE', url: `/api/reminders/devices/${id}` })).statusCode, 204);
  assert.equal((await t.request(sam, { method: 'DELETE', url: `/api/reminders/devices/${id}` })).statusCode, 404);

  for (let index = 0; index < 11; index += 1) {
    t.clock.now = new Date(t.clock.now.getTime() + 60_000);
    assert.equal((await t.addDevice(alex, `many-${index}`)).statusCode, 201);
  }
  devices = ((await t.get(alex)).json() as { devices: Array<Record<string, unknown>> }).devices;
  assert.equal(devices.length, 10);
  assert.equal(devices[0]!.endpoint, endpoint('many-10'), 'newest first');
  assert.ok(!devices.some((row) => row.endpoint === endpoint('many-0')), 'the oldest device is dropped');
  await t.close();
});

test('device registration validates the endpoint, keys and label', async () => {
  const t = await fixture();
  const post = (payload: unknown) => t.request(alex, { method: 'POST', url: '/api/reminders/devices', payload: payload as object });
  const good = device('ok');
  for (const payload of [
    { ...good, endpoint: 'http://push.example.com/x' },
    { ...good, endpoint: 'https://localhost/x' },
    { ...good, endpoint: 'https://127.0.0.1/x' },
    { ...good, endpoint: 'https://user:pw@push.example.com/x' },
    { ...good, endpoint: `https://push.example.com/${'a'.repeat(2048)}` },
    { ...good, endpoint: 'not a url' },
    { ...good, keys: { p256dh: 'short', auth } },
    { ...good, keys: { p256dh, auth: 'short' } },
    { ...good, keys: { p256dh } },
    { ...good, label: 'x'.repeat(81) },
    {},
  ]) {
    assert.equal((await post(payload)).statusCode, 400, JSON.stringify(payload).slice(0, 80));
  }
  assert.equal((await post({ ...good, label: '' })).statusCode, 201);
  await t.close();
});

test('the test endpoint needs a device and push, sends the payload and ignores the master switch', async () => {
  const t = await fixture();
  const send = () => t.request(alex, { method: 'POST', url: '/api/reminders/test' });
  assert.equal((await send()).statusCode, 409);

  await t.addDevice(alex, 'a');
  await t.addDevice(alex, 'b');
  await t.addDevice(sam, 'c');
  assert.equal(((await t.get(alex)).json() as { settings: { enabled: boolean } }).settings.enabled, false);
  const response = await send();
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), { sent: 2 });
  assert.deepEqual(t.sender.calls.map((call) => call.endpoint).sort(), [endpoint('a'), endpoint('b')]);
  assert.deepEqual(t.sender.calls[0]!.payload, {
    title: 'Reminders are on',
    body: 'You will get reminders like this on this device.',
    url: '/#my-day',
    tag: 'test',
  });
  const devices = ((await t.get(alex)).json() as { devices: Array<{ lastSuccessAt: string | null }> }).devices;
  assert.ok(devices.every((row) => row.lastSuccessAt === t.clock.now.toISOString()));

  t.sender.outcomes.set(endpoint('a'), 'gone');
  t.sender.outcomes.set(endpoint('b'), 'retry');
  assert.deepEqual((await send()).json(), { sent: 0 });
  const remaining = ((await t.get(alex)).json() as { devices: Array<{ endpoint: string }> }).devices;
  assert.deepEqual(remaining.map((row) => row.endpoint), [endpoint('b')]);
  await t.close();
});

test('the test endpoint is rate limited to 5 per minute', async () => {
  const t = await fixture();
  const statuses: number[] = [];
  for (let index = 0; index < 6; index += 1) {
    statuses.push((await t.request(alex, { method: 'POST', url: '/api/reminders/test' })).statusCode);
  }
  assert.deepEqual(statuses, [409, 409, 409, 409, 409, 429]);
  await t.close();
});

test('reminder writes publish no realtime invalidation', async () => {
  assert.deepEqual(deriveScopes('PUT', '/api/reminders'), []);
  assert.deepEqual(deriveScopes('POST', '/api/reminders/devices'), []);
  assert.deepEqual(deriveScopes('DELETE', '/api/reminders/devices/x'), []);
  assert.notDeepEqual(deriveScopes('POST', '/api/remindersfoo'), []);

  const t = await fixture();
  const events: string[] = [];
  t.hub.subscribe('household-demo', sam, 'Sam', 'other-tab', {
    write: (chunk) => { events.push(chunk); return true; },
    end: () => undefined,
    destroyed: false,
    writableEnded: false,
  });
  const before = events.filter((event) => event.startsWith('event: invalidate')).length;
  await t.put(alex, { enabled: true, pausedUntil: null, rules: baseRules() });
  await t.addDevice(alex, 'a');
  assert.equal(events.filter((event) => event.startsWith('event: invalidate')).length, before);
  await t.request(alex, { method: 'POST', url: '/api/household/tasks', payload: { title: 'x' }, clientId: 'tab' });
  assert.equal(events.filter((event) => event.startsWith('event: invalidate')).length, before + 1);
  await t.close();
});

test('the event hub ignores publishes without scopes', () => {
  const hub = new HouseholdEventHub();
  const events: string[] = [];
  hub.subscribe('h', 'm1', 'One', null, {
    write: (chunk) => { events.push(chunk); return true; }, end: () => undefined, destroyed: false, writableEnded: false,
  });
  const baseline = events.length;
  hub.publish('h', null, []);
  assert.equal(events.length, baseline);
});

async function enable(t: Fixture, rules: Rule[] = baseRules(), memberId = alex, extra: Record<string, unknown> = {}): Promise<void> {
  assert.equal((await t.put(memberId, { enabled: true, pausedUntil: null, rules, ...extra })).statusCode, 204);
}

test('nothing is sent before the scheduled time and within the grace window it is sent once per day', async () => {
  const t = await fixture();
  addTask(t.db, { title: 'Pay rent' });
  await enable(t, tasksOnly());
  await t.addDevice(alex, 'a');

  assert.equal((await t.tick('07:59')).delivered, 0);
  assert.equal(t.sender.calls.length, 0);
  assert.deepEqual(t.loggedTypes(), []);

  assert.equal((await t.tick('08:00')).delivered, 1);
  assert.equal(t.sender.calls.length, 1);
  assert.deepEqual(t.loggedTypes(), ['tasks']);

  await t.tick('08:01');
  await t.tick('10:00');
  assert.equal(t.sender.calls.length, 1, 'once per day');

  await t.tick('08:00', '2026-03-05');
  assert.equal(t.sender.calls.length, 2, 'a new local day sends again');
  assert.equal(t.sender.calls[1]!.payload.title, '1 task due');
  await t.close();
});

test('the grace window ends three hours after the scheduled time', async () => {
  const t = await fixture();
  addTask(t.db, { title: 'Pay rent' });
  await enable(t, tasksOnly());
  await t.addDevice(alex, 'a');

  await t.tick('11:00');
  assert.equal(t.sender.calls.length, 0);
  await t.tick('10:59');
  assert.equal(t.sender.calls.length, 1);
  await t.close();
});

test('master off, paused, resumed, type off and wrong weekday send nothing', async () => {
  const t = await fixture();
  addTask(t.db, { title: 'Pay rent' });
  await t.addDevice(alex, 'a');

  await t.put(alex, { enabled: false, pausedUntil: null, rules: baseRules() });
  await t.tick('08:00');
  assert.equal(t.sender.calls.length, 0, 'master off');

  await enable(t, withRule('tasks', { enabled: false }));
  await t.tick('08:00');
  assert.equal(t.sender.calls.length, 0, 'type off');

  await enable(t, withRule('tasks', { days: [0, 1, 2, 4, 5, 6] }));
  await t.tick('08:00');
  assert.equal(t.sender.calls.length, 0, 'Wednesday is not selected');

  t.clock.now = tokyoAt('07:00');
  await enable(t, baseRules(), alex, { pausedUntil: tokyoAt('08:30').toISOString() });
  await t.tick('08:00');
  assert.equal(t.sender.calls.length, 0, 'paused');
  await t.tick('08:30');
  assert.equal(t.sender.calls.length, 1, 'resumed when the pause ends');
  await t.close();
});

test('members without devices and other members settings are not touched', async () => {
  const t = await fixture();
  addTask(t.db, { title: 'Alex task' });
  addTask(t.db, { title: 'Sam task', assignee: sam });
  await enable(t);
  await t.tick('08:00');
  assert.equal(t.sender.calls.length, 0, 'no devices');

  await t.addDevice(sam, 'sam');
  await t.tick('08:05');
  assert.equal(t.sender.calls.length, 0, 'Sam never enabled reminders');
  assert.deepEqual(t.loggedTypes(sam), []);
  await t.close();
});

test('the household time zone decides the local date, weekday and time', async () => {
  const t = await fixture();
  addTask(t.db, { title: 'Due Thursday in Tokyo', due: '2026-03-05' });
  await enable(t, tasksOnly().map((rule) => (rule.type === 'tasks' ? { ...rule, days: [4] } : rule)));
  await t.addDevice(alex, 'a');

  const utcInstant = new Date('2026-03-04T23:30:00Z');
  assert.equal(utcInstant.getUTCDay(), 3, 'still Wednesday in UTC');
  await runReminderTick(t.db, utcInstant, t.sender);
  assert.equal(t.sender.calls.length, 1, '08:30 Thursday in Tokyo');
  assert.equal(t.sender.calls[0]!.payload.title, '1 task due');
  assert.deepEqual(
    all<{ localDate: string }>(t.db, 'SELECT local_date AS localDate FROM reminder_log').map((row) => row.localDate),
    ['2026-03-05'],
  );

  run(t.db, "UPDATE households SET time_zone = 'UTC'");
  run(t.db, 'DELETE FROM reminder_log');
  t.sender.calls.length = 0;
  await runReminderTick(t.db, utcInstant, t.sender);
  assert.equal(t.sender.calls.length, 0, '23:30 UTC on Wednesday is outside the 08:00 window and not Thursday');
  await t.close();
});

test('an empty digest sends nothing but marks the day as handled', async () => {
  const t = await fixture();
  await enable(t);
  await t.addDevice(alex, 'a');
  await t.tick('08:00');
  assert.equal(t.sender.calls.length, 0);
  assert.deepEqual(t.loggedTypes(), ['chores', 'tasks', 'workouts']);

  addTask(t.db, { title: 'Late task' });
  await t.tick('08:30');
  assert.equal(t.sender.calls.length, 0, 'handled for the day');
  await t.close();
});

test('transient failures retry on the next tick and are only logged once a device accepts', async () => {
  const t = await fixture();
  addTask(t.db, { title: 'Pay rent' });
  await enable(t, tasksOnly());
  await t.addDevice(alex, 'a');
  await t.addDevice(alex, 'b');

  t.sender.fallback = 'retry';
  const failed = await t.tick('08:00');
  assert.equal(failed.delivered, 0);
  assert.equal(failed.failed, 2);
  assert.deepEqual(t.loggedTypes(), []);
  await t.tick('08:01');
  assert.equal(t.sender.calls.length, 4, 'retried');

  t.sender.fallback = 'ok';
  t.sender.outcomes.set(endpoint('b'), 'retry');
  await t.tick('08:02');
  assert.deepEqual(t.loggedTypes(), ['tasks'], 'one accepting device is enough');
  await t.tick('08:03');
  assert.equal(t.sender.calls.length, 6, 'no more attempts after logging');
  const devices = all<{ endpoint: string; lastSuccessAt: string | null }>(
    t.db, 'SELECT endpoint, last_success_at AS lastSuccessAt FROM push_subscriptions',
  );
  assert.equal(devices.find((row) => row.endpoint === endpoint('a'))!.lastSuccessAt, tokyoAt('08:02').toISOString());
  assert.equal(devices.find((row) => row.endpoint === endpoint('b'))!.lastSuccessAt, null);

  await t.close();
});

test('a failing sender never retries after the grace window', async () => {
  const t = await fixture();
  addTask(t.db, { title: 'Pay rent' });
  await enable(t, tasksOnly());
  await t.addDevice(alex, 'a');
  t.sender.fallback = 'retry';
  await t.tick('10:59');
  await t.tick('11:00');
  assert.equal(t.sender.calls.length, 1);
  await t.close();
});

test('devices rejected as gone are removed', async () => {
  const t = await fixture();
  addTask(t.db, { title: 'Pay rent' });
  await enable(t, tasksOnly());
  await t.addDevice(alex, 'dead');
  await t.addDevice(alex, 'alive');
  t.sender.outcomes.set(endpoint('dead'), 'gone');

  await t.tick('08:00');
  const remaining = all<{ endpoint: string }>(t.db, 'SELECT endpoint FROM push_subscriptions');
  assert.deepEqual(remaining.map((row) => row.endpoint), [endpoint('alive')]);
  assert.deepEqual(t.loggedTypes(), ['tasks']);

  addTask(t.db, { title: 'Second', due: '2026-03-03' });
  t.sender.outcomes.set(endpoint('alive'), 'gone');
  await t.tick('08:00', '2026-03-05');
  assert.equal(all(t.db, 'SELECT 1 FROM push_subscriptions').length, 0);
  assert.deepEqual(t.loggedTypes(), ['tasks'], 'nothing new is logged when no device accepted');
  await t.close();
});

test('a sender that throws is treated as a transient failure', async () => {
  const t = await fixture();
  addTask(t.db, { title: 'Pay rent' });
  await enable(t, tasksOnly());
  await t.addDevice(alex, 'a');
  const throwing: PushSender = { send: async () => { throw new Error('boom'); } };
  const result = await runReminderTick(t.db, tokyoAt('08:00'), throwing);
  assert.equal(result.failed, 1);
  assert.deepEqual(t.loggedTypes(), []);
  await t.close();
});

test('task digests list due and overdue tasks of the member and exclude chores, done, archived and others', async () => {
  const t = await fixture();
  const choreId = addChore(t.db);
  addTask(t.db, { title: 'Overdue A', due: '2026-03-01' });
  addTask(t.db, { title: 'Overdue B', due: '2026-03-02' });
  addTask(t.db, { title: 'Today C', due: '2026-03-04' });
  addTask(t.db, { title: 'Today D', due: '2026-03-04' });
  addTask(t.db, { title: 'Future', due: '2026-03-05' });
  addTask(t.db, { title: 'No date', due: null });
  addTask(t.db, { title: 'Done', status: 'done' });
  addTask(t.db, { title: 'Archived', archived: true });
  addTask(t.db, { title: 'Sam task', assignee: sam });
  addTask(t.db, { title: 'Chore task', choreId });

  const digest = buildDigest(t.db, { memberId: alex, householdId: 'household-demo' }, 'tasks', '2026-03-04');
  assert.deepEqual(digest, {
    title: '4 tasks due',
    body: 'Overdue A, Overdue B, Today C and 1 more (2 overdue)',
    url: '/#my-day',
    tag: 'tasks',
  });

  run(t.db, "DELETE FROM household_tasks WHERE title <> 'Today C' AND title <> 'Future'");
  assert.deepEqual(buildDigest(t.db, { memberId: alex, householdId: 'household-demo' }, 'tasks', '2026-03-04'), {
    title: '1 task due', body: 'Today C', url: '/#my-day', tag: 'tasks',
  });
  assert.equal(buildDigest(t.db, { memberId: sam, householdId: 'household-demo' }, 'tasks', '2026-03-04'), null);
  await t.close();
});

test('chore digests only count tasks of active chores', async () => {
  const t = await fixture();
  const active = addChore(t.db);
  const inactive = addChore(t.db, false);
  addTask(t.db, { title: 'Dishes', due: '2026-03-03', choreId: active });
  addTask(t.db, { title: 'Vacuum', due: '2026-03-04', choreId: active });
  addTask(t.db, { title: 'Paused chore', choreId: inactive });
  addTask(t.db, { title: 'Plain task' });
  addTask(t.db, { title: 'Done chore', choreId: addChore(t.db), status: 'done' });

  const member = { memberId: alex, householdId: 'household-demo' };
  assert.deepEqual(buildDigest(t.db, member, 'chores', '2026-03-04'), {
    title: '2 chores due', body: 'Dishes, Vacuum (1 overdue)', url: '/#my-day', tag: 'chores',
  });
  run(t.db, "DELETE FROM household_tasks WHERE title = 'Dishes'");
  assert.equal(buildDigest(t.db, member, 'chores', '2026-03-04')!.title, '1 chore due');
  await t.close();
});

test('workout digests list active routines scheduled today that are not completed', async () => {
  const t = await fixture();
  const member = { memberId: alex, householdId: 'household-demo' };
  addRoutine(t.db, 'Push day');
  const done = addRoutine(t.db, 'Legs');
  addRoutine(t.db, 'Rest day plan', { days: [1] });
  addRoutine(t.db, 'Paused', { active: false });
  addRoutine(t.db, 'Sam routine', { memberId: sam });
  assert.deepEqual(buildDigest(t.db, member, 'workouts', '2026-03-04'), {
    title: 'Workout today', body: 'Legs, Push day', url: '/#my-day', tag: 'workouts',
  });

  run(
    t.db,
    `INSERT INTO workout_completions
       (id, household_id, routine_id, member_id, member_name_snapshot, routine_name_snapshot, scheduled_date, exercises_snapshot)
     VALUES ('c1', 'household-demo', ?, ?, 'Alex', 'Legs', '2026-03-04', '[]')`,
    done, alex,
  );
  assert.equal(buildDigest(t.db, member, 'workouts', '2026-03-04')!.body, 'Push day');
  run(t.db, "DELETE FROM workout_routines WHERE name = 'Push day'");
  assert.equal(buildDigest(t.db, member, 'workouts', '2026-03-04'), null);
  await t.close();
});

test('meal digests only include slots where the member has a portion above zero', async () => {
  const t = await fixture();
  const member = { memberId: alex, householdId: 'household-demo' };
  assert.equal(buildDigest(t.db, member, 'meals', '2026-03-04'), null);

  addPlan(t.db, 'dinner', 'meal-soup', { [alex]: 2 });
  addPlan(t.db, 'breakfast', 'meal-eggs', { [alex]: 1, [sam]: 1 });
  addPlan(t.db, 'lunch', 'meal-tacos', { [alex]: 0, [sam]: 2 });
  addPlan(t.db, 'lunch', 'meal-tacos', {}, '2026-03-05');
  assert.deepEqual(buildDigest(t.db, member, 'meals', '2026-03-04'), {
    title: "Today's meals",
    body: 'Breakfast: Egg sandwiches · Dinner: Tomato soup',
    url: '/#my-day',
    tag: 'meals',
  });
  assert.equal(buildDigest(t.db, { memberId: sam, householdId: 'household-demo' }, 'meals', '2026-03-04')!.body,
    'Breakfast: Egg sandwiches · Lunch: Black bean tacos');
  await t.close();
});

test('the tick sends the meals and workouts payloads at their own times', async () => {
  const t = await fixture();
  addRoutine(t.db, 'Push day');
  addPlan(t.db, 'dinner', 'meal-soup', { [alex]: 1 });
  await enable(t, withRule('meals', { enabled: true }));
  await t.addDevice(alex, 'a');

  await t.tick('07:30');
  assert.deepEqual(t.sender.calls.map((call) => call.payload.tag), ['workouts']);
  await t.tick('16:00');
  assert.deepEqual(t.sender.calls.map((call) => call.payload.tag), ['workouts', 'meals']);
  assert.deepEqual(t.sender.calls[1]!.payload, {
    title: "Today's meals", body: 'Dinner: Tomato soup', url: '/#my-day', tag: 'meals',
  });
  await t.close();
});

test('VAPID keys are generated once, persisted and overridable from the environment', () => {
  const db = memoryDatabase();
  const first = ensureVapidKeys(db, {});
  assert.ok(first.publicKey.length > 60 && first.privateKey.length > 30);
  assert.deepEqual(ensureVapidKeys(db, {}), first);
  assert.equal(all(db, 'SELECT 1 FROM app_settings').length, 2);

  assert.deepEqual(
    ensureVapidKeys(db, { VAPID_PUBLIC_KEY: 'pub', VAPID_PRIVATE_KEY: 'priv' }),
    { publicKey: 'pub', privateKey: 'priv' },
  );
  assert.throws(() => ensureVapidKeys(db, { VAPID_PUBLIC_KEY: 'pub' }), /set together/);
  assert.deepEqual(ensureVapidKeys(db, {}), first, 'overrides are not persisted');
  db.close();
});

test('the VAPID key pair survives an app restart on the same database', async () => {
  const t = await fixture();
  const key = ((await t.get(alex)).json() as { publicKey: string }).publicKey;
  assert.equal(ensureVapidKeys(t.db, {}).publicKey, key);
  await t.close();
});

test('the VAPID subject falls back to a mailto address unless an https base URL is set', () => {
  assert.equal(vapidSubject({}), 'mailto:admin@localhost.invalid');
  assert.equal(vapidSubject({ PUBLIC_BASE_URL: 'http://localhost:3001' }), 'mailto:admin@localhost.invalid');
  assert.equal(vapidSubject({ PUBLIC_BASE_URL: 'https://home.example.com' }), 'https://home.example.com');
  assert.equal(vapidSubject({ PUBLIC_BASE_URL: 'https://home.example.com', VAPID_SUBJECT: 'mailto:me@example.com' }), 'mailto:me@example.com');
  assert.throws(() => vapidSubject({ VAPID_SUBJECT: 'ftp://x' }), /https: or mailto:/);
});

test('the web-push sender reports unreachable endpoints as retryable', async () => {
  const db = memoryDatabase();
  const sender = createWebPushSender(ensureVapidKeys(db, {}), vapidSubject({}));
  const outcome = await sender.send({ endpoint: 'https://127.0.0.1:1/x', p256dh, auth }, '{}');
  assert.equal(outcome, 'retry');
  db.close();
});

test('maintenance purges reminder log rows older than 14 days', async () => {
  const t = await fixture();
  const now = new Date('2026-03-20T00:00:00Z');
  run(t.db, "INSERT INTO reminder_log (member_id, type, local_date, sent_at) VALUES (?, 'tasks', '2026-03-01', '2026-03-05T00:00:00Z')", alex);
  run(t.db, "INSERT INTO reminder_log (member_id, type, local_date, sent_at) VALUES (?, 'tasks', '2026-03-10', '2026-03-10T00:00:00Z')", alex);
  assert.equal(purgeExpired(t.db, now), 1);
  assert.deepEqual(
    all<{ localDate: string }>(t.db, 'SELECT local_date AS localDate FROM reminder_log').map((row) => row.localDate),
    ['2026-03-10'],
  );
  await t.close();
});

test('removing a member removes their reminder data', async () => {
  const t = await fixture();
  await enable(t);
  await t.addDevice(alex, 'a');
  run(t.db, "INSERT INTO reminder_log (member_id, type, local_date) VALUES (?, 'tasks', '2026-03-04')", alex);
  run(t.db, 'DELETE FROM household_members WHERE id = ?', alex);
  for (const table of ['push_subscriptions', 'reminder_settings', 'reminder_rules', 'reminder_log']) {
    assert.equal(get(t.db, `SELECT 1 AS found FROM ${table} LIMIT 1`), undefined, table);
  }
  await t.close();
});
