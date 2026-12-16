import assert from 'node:assert/strict';
import test from 'node:test';
import { allScopes, deriveScopes } from './scopes.js';

test('meal writes refresh meals, plan, shopping and history', () => {
  for (const [method, url] of [['POST', '/api/meals'], ['PUT', '/api/meals/abc'], ['DELETE', '/api/meals/abc']] as const) {
    assert.deepEqual(deriveScopes(method, url), ['meals', 'plan', 'shopping', 'history']);
  }
});

test('ratings only refresh meals and history, other plan writes do not touch meals', () => {
  assert.deepEqual(deriveScopes('PUT', '/api/plan-entries/e1/ratings'), ['meals', 'history']);
  assert.deepEqual(deriveScopes('POST', '/api/plan-entries'), ['plan', 'shopping', 'history']);
  assert.deepEqual(deriveScopes('DELETE', '/api/plan-entries/e1'), ['plan', 'shopping', 'history']);
});

test('tasks and chores invalidate each other', () => {
  assert.deepEqual(deriveScopes('PATCH', '/api/household/tasks/t1/status'), ['tasks', 'chores']);
  assert.deepEqual(deriveScopes('PATCH', '/api/household/chores/c1'), ['chores', 'tasks']);
});

test('single-area writes map to a single scope', () => {
  assert.deepEqual(deriveScopes('PUT', '/api/shopping-list/check'), ['shopping']);
  assert.deepEqual(deriveScopes('PUT', '/api/household/members/m1/calorie-target'), ['members']);
  assert.deepEqual(deriveScopes('PATCH', '/api/members/m1'), ['members']);
  assert.deepEqual(deriveScopes('PATCH', '/api/profile'), ['members']);
  assert.deepEqual(deriveScopes('PATCH', '/api/household'), ['members']);
  assert.deepEqual(deriveScopes('POST', '/api/invitations'), ['invitations']);
  assert.deepEqual(deriveScopes('DELETE', '/api/invitations/i1'), ['invitations']);
  assert.deepEqual(deriveScopes('POST', '/api/workout-routines/r1/completions'), ['workouts']);
});

test('query strings and look-alike prefixes are handled', () => {
  assert.deepEqual(deriveScopes('POST', '/api/meals?x=1'), ['meals', 'plan', 'shopping', 'history']);
  assert.deepEqual(deriveScopes('POST', '/api/mealsfoo'), [...allScopes]);
});

test('removing a member and unknown writes refresh everything', () => {
  assert.deepEqual(deriveScopes('DELETE', '/api/members/m1'), [...allScopes]);
  assert.deepEqual(deriveScopes('POST', '/api/something-new'), [...allScopes]);
});
