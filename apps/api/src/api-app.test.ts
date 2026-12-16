import assert from 'node:assert/strict';
import test from 'node:test';
import type { Pool } from 'pg';
import { createApi } from './api-app.js';
import { HouseholdEventHub, type EventStreamResponse } from './realtime.js';

test('workout completion endpoint rejects future dates before writing', async () => {
  const pool = {
    query: async (query: string) => {
      if (query.includes('FROM household_members m') && query.includes('WHERE m.id = $1')) {
        return {
          rows: [{
            householdId: 'household-test',
            householdName: 'Test Household',
            timeZone: 'UTC',
            memberId: 'member-test',
            displayName: 'Alex',
            email: null,
            role: 'member',
          }],
          rowCount: 1,
        };
      }
      throw new Error(`Unexpected database query during date validation: ${query}`);
    },
  } as unknown as Pool;
  const app = createApi(pool);
  const tomorrow = new Date();
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  const futureDate = tomorrow.toISOString().slice(0, 10);

  const response = await app.inject({
    method: 'POST',
    url: '/api/workout-routines/routine-test/completions',
    payload: { date: futureDate },
  });

  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error, 'A future workout cannot be marked complete.');
  await app.close();
});

test('successful household writes notify other clients in the same household only', async () => {
  const pool = {
    query: async (query: string) => {
      if (query.includes('FROM household_members m') && query.includes('WHERE m.id = $1')) {
        return {
          rows: [{
            householdId: 'household-test',
            householdName: 'Test Household',
            timeZone: 'UTC',
            memberId: 'member-test',
            displayName: 'Alex',
            email: null,
            role: 'member',
          }],
          rowCount: 1,
        };
      }
      if (query.includes('SELECT id FROM household_members WHERE household_id = $1')) {
        return { rows: [{ id: 'member-test' }], rowCount: 1 };
      }
      if (query.includes('INSERT INTO household_tasks')) {
        return { rows: [{ id: 'task-test' }], rowCount: 1 };
      }
      throw new Error(`Unexpected database query during realtime notification test: ${query}`);
    },
  } as unknown as Pool;
  const eventHub = new HouseholdEventHub();
  const eventsForOtherClient: string[] = [];
  const eventsForSourceClient: string[] = [];
  const eventsForSourceSecondTab: string[] = [];
  const eventsForOtherHousehold: string[] = [];
  const makeResponse = (events: string[]): EventStreamResponse => ({
    destroyed: false,
    writableEnded: false,
    write: (chunk) => {
      events.push(chunk);
      return true;
    },
    end: () => undefined,
  });
  eventHub.subscribe('household-test', 'member-other', 'Sam', 'client-other', makeResponse(eventsForOtherClient));
  eventHub.subscribe('household-test', 'member-test', 'Alex', 'client-source', makeResponse(eventsForSourceClient));
  eventHub.subscribe('household-test', 'member-test', 'Alex', 'client-source-second-tab', makeResponse(eventsForSourceSecondTab));
  eventHub.subscribe('household-other', 'member-third', 'Taylor', 'client-other-household', makeResponse(eventsForOtherHousehold));
  const app = createApi(pool, eventHub);
  const invalidations = (events: string[]) => events.filter((event) => event.startsWith('event: invalidate'));

  assert.ok(eventsForOtherClient.some((event) => event.includes('data: {"members":["Alex"]}')));
  assert.ok(eventsForOtherClient.every((event) => !event.includes('Alex","Alex')));
  assert.ok(eventsForSourceClient.some((event) => event.includes('data: {"members":["Sam"]}')));
  assert.ok(eventsForOtherHousehold.every((event) => !event.includes('Alex') && !event.includes('Sam')));

  const invalidResponse = await app.inject({
    method: 'POST',
    url: '/api/household/tasks',
    headers: {
      'x-dev-member-id': 'member-test',
      'x-household-client-id': 'client-source',
    },
    payload: { title: '' },
  });
  assert.equal(invalidResponse.statusCode, 400);
  assert.equal(invalidations(eventsForOtherClient).length, 0);

  const response = await app.inject({
    method: 'POST',
    url: '/api/household/tasks',
    headers: {
      'x-dev-member-id': 'member-test',
      'x-household-client-id': 'client-source',
    },
    payload: { title: 'Test task', description: '' },
  });

  assert.equal(response.statusCode, 201);
  assert.equal(invalidations(eventsForOtherClient).length, 1);
  assert.doesNotMatch(invalidations(eventsForOtherClient)[0]!, /Test task/);
  assert.equal(invalidations(eventsForSourceClient).length, 0);
  assert.equal(invalidations(eventsForSourceSecondTab).length, 1);
  assert.equal(invalidations(eventsForOtherHousehold).length, 0);
  await app.close();
});
