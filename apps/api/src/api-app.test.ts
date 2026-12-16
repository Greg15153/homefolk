import assert from 'node:assert/strict';
import test from 'node:test';
import { HouseholdEventHub, type EventStreamResponse } from './realtime.js';
import { alex, createTestApp, memoryDatabase, olive, sam } from './test-support.js';
import { createApi } from './api-app.js';

function streamRecorder(): { events: string[]; response: EventStreamResponse } {
  const events: string[] = [];
  return {
    events,
    response: { destroyed: false, writableEnded: false, write: (chunk) => (events.push(chunk), true), end: () => undefined },
  };
}

const invalidations = (events: string[]) => events.filter((event) => event.startsWith('event: invalidate'));

test('health check queries the database', async () => {
  const t = await createTestApp();
  const response = await t.app.inject({ method: 'GET', url: '/health' });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), { status: 'ok' });
  await t.close();
});

test('workout completion rejects future dates before writing', async () => {
  const t = await createTestApp();
  const tomorrow = new Date();
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 2);
  const response = await t.request(alex, {
    method: 'POST',
    url: '/api/workout-routines/routine-test/completions',
    payload: { date: tomorrow.toISOString().slice(0, 10) },
  });
  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error, 'A future workout cannot be marked complete.');
  await t.close();
});

test('API responses are not cacheable and carry the security headers', async () => {
  const t = await createTestApp();
  const response = await t.request(alex, { method: 'GET', url: '/api/members' });
  assert.equal(response.headers['cache-control'], 'no-store');

  const csp = String(response.headers['content-security-policy']);
  for (const directive of [
    "default-src 'self'",
    "img-src 'self' data: https: http:",
    "style-src 'self' 'unsafe-inline'",
    "script-src 'self'",
    "connect-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'self'",
  ]) {
    assert.ok(csp.split(';').includes(directive), directive);
  }
  assert.equal(response.headers['x-content-type-options'], 'nosniff');
  assert.ok(response.headers['referrer-policy']);
  await t.close();
});

test('unknown routes answer with JSON 404 and errors never leak internals', async () => {
  const t = await createTestApp();
  const missing = await t.request(alex, { method: 'GET', url: '/api/nope' });
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.json().error, 'Not found.');

  const badJson = await t.request(alex, {
    method: 'POST',
    url: '/api/household/tasks',
    headers: { 'content-type': 'application/json' },
    payload: '{not json',
  });
  assert.equal(badJson.statusCode, 400);
  assert.equal(typeof badJson.json().error, 'string');
  await t.close();
});

test('successful writes notify other clients in the same household only, with scopes', async () => {
  const hub = new HouseholdEventHub();
  const other = streamRecorder();
  const source = streamRecorder();
  const sourceSecondTab = streamRecorder();
  const otherHousehold = streamRecorder();
  hub.subscribe('household-demo', 'member-two', 'Sam', 'client-other', other.response);
  hub.subscribe('household-demo', 'member-one', 'Alex', 'client-source', source.response);
  hub.subscribe('household-demo', 'member-one', 'Alex', 'client-source-second-tab', sourceSecondTab.response);
  hub.subscribe('household-other', 'member-outsider', 'Olive', 'client-olive', otherHousehold.response);
  const t = await createTestApp({ eventHub: hub });

  assert.ok(other.events.some((event) => event.includes('data: {"members":["Alex"]}')));
  assert.ok(source.events.some((event) => event.includes('data: {"members":["Sam"]}')));
  assert.ok(otherHousehold.events.every((event) => !event.includes('Alex') && !event.includes('Sam')));

  const invalid = await t.request(alex, {
    method: 'POST', url: '/api/household/tasks', clientId: 'client-source', payload: { title: '' },
  });
  assert.equal(invalid.statusCode, 400);
  assert.equal(invalidations(other.events).length, 0);

  const created = await t.request(alex, {
    method: 'POST', url: '/api/household/tasks', clientId: 'client-source', payload: { title: 'Test task' },
  });
  assert.equal(created.statusCode, 201);
  assert.deepEqual(invalidations(other.events), ['event: invalidate\ndata: {"scopes":["tasks","chores"]}\n\n']);
  assert.equal(invalidations(source.events).length, 0, 'the sending tab is not echoed');
  assert.equal(invalidations(sourceSecondTab.events).length, 1);
  assert.equal(invalidations(otherHousehold.events).length, 0);

  const read = await t.request(alex, { method: 'GET', url: '/api/household/tasks', clientId: 'client-source' });
  assert.equal(read.statusCode, 200);
  assert.equal(invalidations(other.events).length, 1, 'reads do not notify');
  await t.close();
});

test('event hub unsubscribe is idempotent and cannot remove a newer subscriber set', () => {
  const hub = new HouseholdEventHub();
  const first = streamRecorder();
  const unsubscribeFirst = hub.subscribe('h', 'm1', 'One', 'c1', first.response);
  unsubscribeFirst();

  const second = streamRecorder();
  hub.subscribe('h', 'm2', 'Two', 'c2', second.response);
  unsubscribeFirst();

  hub.publish('h', null, ['meals']);
  assert.equal(invalidations(second.events).length, 1);
  assert.equal(invalidations(first.events).length, 0);
});

test('event hub can drop all connections of a removed member', () => {
  const hub = new HouseholdEventHub();
  let ended = 0;
  hub.subscribe('h', 'm1', 'One', null, { ...streamRecorder().response, end: () => { ended += 1; } });
  hub.subscribe('h', 'm2', 'Two', null, { ...streamRecorder().response, end: () => { ended += 10; } });
  hub.disconnectMember('h', 'm1');
  assert.equal(ended, 1);
});

test('requests without a seeded development account are refused', async () => {
  const t = await createTestApp();
  const response = await t.request('nobody', { method: 'GET', url: '/api/members' });
  assert.equal(response.statusCode, 503);
  await t.close();
});

test('household data is isolated between households', async () => {
  const t = await createTestApp();
  const own = (await t.request(alex, { method: 'GET', url: '/api/members' })).json() as Array<{ id: string }>;
  const outside = (await t.request(olive, { method: 'GET', url: '/api/members' })).json() as Array<{ id: string }>;
  assert.deepEqual(own.map((member) => member.id).sort(), [alex, sam]);
  assert.deepEqual(outside.map((member) => member.id), [olive]);
  await t.close();
});

test('createApi refuses to start in development mode under NODE_ENV=production', async () => {
  const previous = { AUTH_MODE: process.env.AUTH_MODE, NODE_ENV: process.env.NODE_ENV };
  Object.assign(process.env, { AUTH_MODE: 'development', NODE_ENV: 'production' });
  try {
    await assert.rejects(() => createApi(memoryDatabase(), { logger: false }), /cannot be enabled in production/);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('the event stream delivers scoped invalidations to other tabs but not to the sender', async () => {
  const t = await createTestApp();
  await t.app.listen({ host: '127.0.0.1', port: 0 });
  const address = t.app.server.address();
  const base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  const senderId = '11111111-1111-4111-8111-111111111111';
  const watcherId = '22222222-2222-4222-8222-222222222222';

  const open = async (memberId: string, clientId: string) => {
    const controller = new AbortController();
    const response = await fetch(`${base}/api/events?clientId=${clientId}`, {
      headers: { 'x-dev-member-id': memberId },
      signal: controller.signal,
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/);
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let received = '';
    const pump = (async () => {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) return;
          received += decoder.decode(value);
        }
      } catch {
        // aborted
      }
    })();
    return { controller, pump, get received() { return received; } };
  };

  const sender = await open(alex, senderId);
  const watcher = await open(sam, watcherId);
  const waitFor = async (predicate: () => boolean) => {
    for (let attempt = 0; attempt < 100 && !predicate(); attempt += 1) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(predicate());
  };
  await waitFor(() => watcher.received.includes('event: presence'));

  const created = await fetch(`${base}/api/shopping-list/check`, {
    method: 'PUT',
    headers: { 'x-dev-member-id': alex, 'x-household-client-id': senderId, 'content-type': 'application/json' },
    body: JSON.stringify({ weekStart: '2026-12-14', name: 'milk', unit: 'each', checked: true }),
  });
  assert.equal(created.status, 204);
  await waitFor(() => watcher.received.includes('event: invalidate'));
  assert.ok(watcher.received.includes('data: {"scopes":["shopping"]}'));
  assert.equal(sender.received.includes('event: invalidate'), false);

  sender.controller.abort();
  watcher.controller.abort();
  await Promise.all([sender.pump, watcher.pump]);
  await t.close();
});
