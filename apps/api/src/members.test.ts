import assert from 'node:assert/strict';
import test from 'node:test';
import { all, get, isoAfter, run } from './db.js';
import { hashToken } from './tokens.js';
import { alex, createTestApp, olive, sam } from './test-support.js';

interface Member { id: string; displayName: string; role: string; email: string | null; dailyCalorieTarget: number }

const members = async (t: Awaited<ReturnType<typeof createTestApp>>, memberId: string) =>
  (await t.request(memberId, { method: 'GET', url: '/api/members' })).json() as Member[];

test('members are ordered by name and only owners see email addresses', async () => {
  const t = await createTestApp();
  run(t.db, "UPDATE household_members SET email = 'alex@example.test' WHERE id = ?", alex);
  run(t.db, "UPDATE household_members SET email = 'sam@example.test' WHERE id = ?", sam);

  const asOwner = await members(t, alex);
  assert.deepEqual(asOwner.map((member) => [member.displayName, member.role, member.email]), [
    ['Alex', 'owner', 'alex@example.test'],
    ['Sam', 'member', 'sam@example.test'],
  ]);
  const asMember = await members(t, sam);
  assert.deepEqual(asMember.map((member) => member.email), [null, null]);
  assert.equal(asMember[0]?.dailyCalorieTarget, 2000);
  await t.close();
});

test('calorie targets can only be changed for yourself', async () => {
  const t = await createTestApp();
  const other = await t.request(sam, { method: 'PUT', url: `/api/household/members/${alex}/calorie-target`, payload: { dailyCalorieTarget: 1500 } });
  assert.equal(other.statusCode, 403);
  const own = await t.request(sam, { method: 'PUT', url: `/api/household/members/${sam}/calorie-target`, payload: { dailyCalorieTarget: 1500 } });
  assert.equal(own.statusCode, 204);
  assert.equal((await members(t, sam)).find((member) => member.id === sam)?.dailyCalorieTarget, 1500);
  assert.equal((await t.request(sam, { method: 'PUT', url: `/api/household/members/${sam}/calorie-target`, payload: { dailyCalorieTarget: 0 } })).statusCode, 400);
  await t.close();
});

test('only owners can change roles, and the last owner cannot be demoted', async () => {
  const t = await createTestApp();
  const asMember = await t.request(sam, { method: 'PATCH', url: `/api/members/${sam}`, payload: { role: 'owner' } });
  assert.equal(asMember.statusCode, 403);

  const lastOwner = await t.request(alex, { method: 'PATCH', url: `/api/members/${alex}`, payload: { role: 'member' } });
  assert.equal(lastOwner.statusCode, 409);

  assert.equal((await t.request(alex, { method: 'PATCH', url: `/api/members/${sam}`, payload: { role: 'owner' } })).statusCode, 204);
  assert.equal((await t.request(sam, { method: 'PATCH', url: `/api/members/${alex}`, payload: { role: 'member' } })).statusCode, 204);
  assert.equal((await members(t, sam)).find((member) => member.id === alex)?.role, 'member');

  assert.equal((await t.request(sam, { method: 'PATCH', url: `/api/members/${sam}`, payload: { role: 'member' } })).statusCode, 409);
  assert.equal((await t.request(sam, { method: 'PATCH', url: `/api/members/${alex}`, payload: { role: 'admin' } })).statusCode, 400);
  assert.equal((await t.request(sam, { method: 'PATCH', url: `/api/members/${olive}`, payload: { role: 'member' } })).statusCode, 404);
  await t.close();
});

test('removing members: owner only, never yourself, cascading personal data', async () => {
  const t = await createTestApp();
  await t.request(sam, { method: 'POST', url: '/api/workout-routines', payload: {
    name: 'Sam routine', scheduleDays: [1], exercises: [{ name: 'Squat', sets: 1, reps: 1, weight: 1 }],
  } });
  await t.request(sam, { method: 'POST', url: '/api/household/tasks', payload: { title: 'Sam task', assignedToMemberId: sam } });
  run(t.db, 'INSERT INTO portal_sessions (token_hash, member_id, csrf_token, expires_at) VALUES (?, ?, ?, ?)', 's1', sam, 'c', isoAfter(60_000));

  assert.equal((await t.request(sam, { method: 'DELETE', url: `/api/members/${alex}` })).statusCode, 403);
  assert.equal((await t.request(alex, { method: 'DELETE', url: `/api/members/${alex}` })).statusCode, 409);
  assert.equal((await t.request(alex, { method: 'DELETE', url: `/api/members/${olive}` })).statusCode, 404);

  assert.equal((await t.request(alex, { method: 'DELETE', url: `/api/members/${sam}` })).statusCode, 204);
  assert.deepEqual((await members(t, alex)).map((member) => member.id), [alex]);
  assert.equal(all(t.db, 'SELECT * FROM workout_routines').length, 0);
  assert.equal(all(t.db, 'SELECT * FROM portal_sessions').length, 0);
  const task = get<{ assigned: string | null; creator: string | null }>(
    t.db, "SELECT assigned_to_member_id AS assigned, created_by_member_id AS creator FROM household_tasks WHERE title = 'Sam task'",
  );
  assert.deepEqual({ ...task }, { assigned: null, creator: null });
  await t.close();
});

test('invitations are listed, created and revoked by owners only', async () => {
  const t = await createTestApp();
  // Development auth cannot create invitations, but the admin list/revoke rules still apply.
  assert.equal((await t.request(sam, { method: 'GET', url: '/api/invitations' })).statusCode, 403);
  assert.equal((await t.request(sam, { method: 'DELETE', url: '/api/invitations/x' })).statusCode, 403);
  assert.equal((await t.request(alex, { method: 'POST', url: '/api/invitations', payload: {} })).statusCode, 409);

  run(t.db, `INSERT INTO household_invitations (id, token_hash, household_id, created_by_member_id, email, expires_at)
             VALUES ('inv-live', ?, 'household-demo', ?, 'new@example.test', ?)`, hashToken('a'), alex, isoAfter(60_000));
  run(t.db, `INSERT INTO household_invitations (id, token_hash, household_id, expires_at)
             VALUES ('inv-expired', ?, 'household-demo', ?)`, hashToken('b'), isoAfter(-60_000));
  run(t.db, `INSERT INTO household_invitations (id, token_hash, household_id, expires_at, accepted_at)
             VALUES ('inv-used', ?, 'household-demo', ?, ?)`, hashToken('c'), isoAfter(60_000), isoAfter(-1000));
  run(t.db, `INSERT INTO household_invitations (id, token_hash, household_id, expires_at)
             VALUES ('inv-other', ?, 'household-other', ?)`, hashToken('d'), isoAfter(60_000));

  const list = (await t.request(alex, { method: 'GET', url: '/api/invitations' })).json() as Array<Record<string, unknown>>;
  assert.equal(list.length, 1);
  assert.equal(list[0]?.id, 'inv-live');
  assert.equal(list[0]?.email, 'new@example.test');
  assert.equal(list[0]?.createdByDisplayName, 'Alex');
  assert.match(String(list[0]?.expiresAt), /Z$/);
  assert.ok(list[0] && 'createdAt' in list[0]);

  assert.equal((await t.request(alex, { method: 'DELETE', url: '/api/invitations/inv-other' })).statusCode, 404);
  assert.equal((await t.request(alex, { method: 'DELETE', url: '/api/invitations/inv-live' })).statusCode, 204);
  assert.equal((await t.request(alex, { method: 'GET', url: '/api/invitations' })).json().length, 0);
  await t.close();
});

test('members can view and update only their own profile', async () => {
  const t = await createTestApp();
  const before = (await t.request(sam, { method: 'GET', url: '/api/profile' })).json();
  assert.equal(before.id, sam);
  assert.equal(before.defaultWeightUnit, 'lb');

  const updated = await t.request(sam, {
    method: 'PATCH',
    url: '/api/profile',
    payload: { displayName: '  Samantha  ', dailyCalorieTarget: 1800, defaultWeightUnit: 'kg' },
  });
  assert.equal(updated.statusCode, 204);
  const after = (await t.request(sam, { method: 'GET', url: '/api/profile' })).json();
  assert.deepEqual([after.displayName, after.dailyCalorieTarget, after.defaultWeightUnit], ['Samantha', 1800, 'kg']);
  assert.equal((await members(t, alex)).find((member) => member.id === alex)?.displayName, 'Alex');

  await t.request(sam, { method: 'PATCH', url: '/api/profile', payload: { defaultWeightUnit: 'lb' } });
  const partial = (await t.request(sam, { method: 'GET', url: '/api/profile' })).json();
  assert.deepEqual([partial.displayName, partial.dailyCalorieTarget, partial.defaultWeightUnit], ['Samantha', 1800, 'lb']);

  for (const payload of [{}, { displayName: '   ' }, { displayName: 'x'.repeat(121) }, { dailyCalorieTarget: 0 }, { defaultWeightUnit: 'stone' }]) {
    assert.equal((await t.request(sam, { method: 'PATCH', url: '/api/profile', payload })).statusCode, 400, JSON.stringify(payload));
  }
  await t.close();
});

test('only owners change the household name and time zone', async () => {
  const t = await createTestApp();
  assert.equal((await t.request(sam, { method: 'PATCH', url: '/api/household', payload: { name: 'Mine' } })).statusCode, 403);
  assert.equal((await t.request(alex, { method: 'PATCH', url: '/api/household', payload: { timeZone: 'Mars/Base' } })).statusCode, 400);
  assert.equal((await t.request(alex, { method: 'PATCH', url: '/api/household', payload: {} })).statusCode, 400);

  const changed = await t.request(alex, { method: 'PATCH', url: '/api/household', payload: { name: ' The Smiths ', timeZone: 'America/New_York' } });
  assert.equal(changed.statusCode, 204);
  const row = get<{ name: string; time_zone: string }>(t.db, 'SELECT name, time_zone FROM households LIMIT 1');
  assert.deepEqual([row?.name, row?.time_zone], ['The Smiths', 'America/New_York']);
  await t.close();
});
