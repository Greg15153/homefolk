import assert from 'node:assert/strict';
import test from 'node:test';
import { all, get, isoAfter, run, transaction } from './db.js';
import { purgeExpired, startMaintenance } from './maintenance.js';
import { latestSchemaVersion, migrateDatabase, schemaVersion } from './migrations.js';
import { memoryDatabase } from './test-support.js';

test('migrations are idempotent and record the schema version', () => {
  const db = memoryDatabase();
  assert.equal(schemaVersion(db), latestSchemaVersion);
  const tables = () => all<{ name: string }>(db, "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name");
  const before = tables();
  migrateDatabase(db);
  migrateDatabase(db);
  assert.deepEqual(tables(), before);
  assert.equal(schemaVersion(db), latestSchemaVersion);
  assert.ok(before.some((table) => table.name === 'household_invitations'));
});

test('a database from a newer version is refused', () => {
  const db = memoryDatabase();
  db.exec(`PRAGMA user_version = ${latestSchemaVersion + 1}`);
  assert.throws(() => migrateDatabase(db), /newer than this application supports/);
});

test('transactions roll back on errors and reject async callbacks', () => {
  const db = memoryDatabase();
  assert.throws(() => transaction(db, () => {
    run(db, "INSERT INTO households (id, name) VALUES ('h1', 'One')");
    throw new Error('boom');
  }), /boom/);
  assert.equal(get(db, "SELECT 1 AS found FROM households WHERE id = 'h1'"), undefined);

  assert.throws(
    () => transaction(db, (() => Promise.resolve()) as unknown as () => void),
    /must be synchronous/,
  );

  const nested = transaction(db, () => transaction(db, () => {
    run(db, "INSERT INTO households (id, name) VALUES ('h2', 'Two')");
    return 'ok';
  }));
  assert.equal(nested, 'ok');
  assert.ok(get(db, "SELECT 1 AS found FROM households WHERE id = 'h2'"));
});

test('schema constraints reject invalid data', () => {
  const db = memoryDatabase();
  run(db, "INSERT INTO households (id, name) VALUES ('h1', 'One')");
  run(db, "INSERT INTO household_members (id, household_id, display_name, daily_calorie_target) VALUES ('m1', 'h1', 'A', 2000)");
  assert.throws(() => run(db, "INSERT INTO household_members (id, household_id, display_name, daily_calorie_target) VALUES ('m2', 'h1', 'B', 0)"));
  assert.throws(() => run(db, "INSERT INTO household_members (id, household_id, display_name, daily_calorie_target) VALUES ('m3', 'missing', 'C', 10)"));

  const insertRoutine = (days: string) => run(
    db,
    "INSERT INTO workout_routines (id, household_id, member_id, name, schedule_days) VALUES (?, 'h1', 'm1', 'R', ?)",
    `r-${days}`,
    days,
  );
  insertRoutine('[0,6]');
  for (const invalid of ['[]', '[7]', '[1.5]', '["1"]', '{"a":1}', 'not json']) {
    assert.throws(() => insertRoutine(invalid), Error, invalid);
  }
  assert.throws(() => run(db, "UPDATE workout_routines SET schedule_days = '[9]'"));

  assert.throws(() => run(
    db,
    `INSERT INTO plan_entries (id, household_id, meal_id, scheduled_date, meal_slot, servings)
     VALUES ('p', 'h1', 'x', '2026-02-30', 'dinner', 1)`,
  ));
});

test('meal photos cannot mix an external URL with stored bytes', () => {
  const db = memoryDatabase();
  run(db, "INSERT INTO households (id, name) VALUES ('h1', 'One')");
  assert.throws(() => run(
    db,
    `INSERT INTO meals (id, household_id, name, photo_url, photo_blob, photo_mime, servings, calories_per_serving)
     VALUES ('m', 'h1', 'Meal', 'https://x.test/a.jpg', x'FFD8FF', 'image/jpeg', 1, 1)`,
  ));
  assert.throws(() => run(
    db,
    `INSERT INTO meals (id, household_id, name, photo_blob, servings, calories_per_serving)
     VALUES ('m', 'h1', 'Meal', x'FFD8FF', 1, 1)`,
  ));
});

test('expired sessions, login attempts, pending setups and invitations are purged', () => {
  const db = memoryDatabase();
  const past = isoAfter(-60_000);
  const future = isoAfter(60_000);
  run(db, "INSERT INTO households (id, name) VALUES ('h1', 'One')");
  run(db, "INSERT INTO household_members (id, household_id, display_name, daily_calorie_target) VALUES ('m1', 'h1', 'A', 2000)");
  for (const [hash, expires] of [['old', past], ['new', future]] as const) {
    run(db, 'INSERT INTO portal_sessions (token_hash, member_id, csrf_token, expires_at) VALUES (?, ?, ?, ?)', hash, 'm1', 'c', expires);
    run(db, 'INSERT INTO oidc_login_attempts (state_hash, nonce, code_verifier, expires_at) VALUES (?, ?, ?, ?)', hash, 'n', 'v', expires);
    run(db, 'INSERT INTO oidc_pending_setups (token_hash, oidc_issuer, oidc_subject, email, display_name, expires_at) VALUES (?, ?, ?, ?, ?, ?)', hash, 'i', hash, 'e@x.test', 'E', expires);
    run(db, 'INSERT INTO household_invitations (id, token_hash, household_id, expires_at) VALUES (?, ?, ?, ?)', hash, hash, 'h1', expires);
  }

  assert.equal(purgeExpired(db), 4);
  for (const table of ['portal_sessions', 'oidc_login_attempts', 'oidc_pending_setups', 'household_invitations']) {
    const rows = all(db, `SELECT * FROM ${table}`);
    assert.equal(rows.length, 1, table);
  }
  assert.equal(purgeExpired(db), 0);
});

test('maintenance purges on start, then on a timer that can be stopped', async () => {
  const db = memoryDatabase();
  run(db, "INSERT INTO households (id, name) VALUES ('h1', 'One')");
  run(db, 'INSERT INTO oidc_login_attempts (state_hash, nonce, code_verifier, expires_at) VALUES (?, ?, ?, ?)', 'a', 'n', 'v', isoAfter(-1000));
  const messages: string[] = [];
  const stop = startMaintenance(db, { info: (_o, m) => messages.push(m), error: (_o, m) => messages.push(m) }, 20);
  assert.equal(all(db, 'SELECT * FROM oidc_login_attempts').length, 0);

  run(db, 'INSERT INTO oidc_login_attempts (state_hash, nonce, code_verifier, expires_at) VALUES (?, ?, ?, ?)', 'b', 'n', 'v', isoAfter(-1000));
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(all(db, 'SELECT * FROM oidc_login_attempts').length, 0);

  stop();
  run(db, 'INSERT INTO oidc_login_attempts (state_hash, nonce, code_verifier, expires_at) VALUES (?, ?, ?, ?)', 'c', 'n', 'v', isoAfter(-1000));
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(all(db, 'SELECT * FROM oidc_login_attempts').length, 1);
});
