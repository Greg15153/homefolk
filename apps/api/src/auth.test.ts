import assert from 'node:assert/strict';
import test from 'node:test';
import Fastify from 'fastify';
import type { Pool } from 'pg';
import * as oidc from 'openid-client';
import { createOidcDiscoveryOptions, createOidcFetch, registerAuth, type AuthContext } from './auth.js';

function fakePool() {
  const memberContext = (memberId: string): Omit<AuthContext, 'csrfToken'> => ({
    householdId: 'household-test',
    householdName: 'Test Household',
    timeZone: 'America/Los_Angeles',
    memberId,
    displayName: memberId === 'member-two' ? 'Sam' : 'Alex',
    email: null,
    role: 'member',
  });
  return {
    query: async (_query: string, values: unknown[] = []) => ({
      rows: [memberContext(String(values[0] ?? 'member-one'))],
      rowCount: 1,
    }),
  } as unknown as Pool;
}

function setupPool() {
  const statements: Array<{ sql: string; values: unknown[] }> = [];
  const pending = {
    issuer: 'https://identity.test/',
    subject: 'identity-user-1',
    email: 'alex@example.test',
    displayName: 'Alex',
  };
  const client = {
    query: async (sql: string, values: unknown[] = []) => {
      statements.push({ sql, values });
      if (sql.trimStart().startsWith('SELECT') && sql.includes('FROM oidc_pending_setups')) {
        return { rows: [pending], rowCount: 1 };
      }
      if (sql.trimStart().startsWith('SELECT') && sql.includes('FROM household_members')) {
        return { rows: [], rowCount: 0 };
      }
      return { rows: [], rowCount: 1 };
    },
    release: () => undefined,
  };
  const pool = {
    connect: async () => client,
    query: async (sql: string, values: unknown[] = []) => {
      statements.push({ sql, values });
      if (sql.trimStart().startsWith('SELECT') && sql.includes('FROM oidc_pending_setups')) {
        return { rows: [pending], rowCount: 1 };
      }
      if (sql.trimStart().startsWith('SELECT') && sql.includes('FROM household_members')) {
        return { rows: [], rowCount: 0 };
      }
      return { rows: [], rowCount: 1 };
    },
  };
  return { pool: pool as unknown as Pool, statements };
}

async function withOidcSetupEnvironment<T>(run: () => Promise<T>): Promise<T> {
  const environment = {
    AUTH_MODE: process.env.AUTH_MODE,
    NODE_ENV: process.env.NODE_ENV,
    PUBLIC_BASE_URL: process.env.PUBLIC_BASE_URL,
    OIDC_ISSUER: process.env.OIDC_ISSUER,
    OIDC_CLIENT_ID: process.env.OIDC_CLIENT_ID,
    OIDC_REDIRECT_URI: process.env.OIDC_REDIRECT_URI,
    HOUSEHOLD_SETUP_CODE: process.env.HOUSEHOLD_SETUP_CODE,
    HOUSEHOLD_TIME_ZONE: process.env.HOUSEHOLD_TIME_ZONE,
  };
  Object.assign(process.env, {
    AUTH_MODE: 'oidc',
    NODE_ENV: 'test',
    PUBLIC_BASE_URL: 'http://localhost:5173',
    OIDC_ISSUER: 'https://identity.test/',
    OIDC_CLIENT_ID: 'household-portal',
    OIDC_REDIRECT_URI: 'http://localhost:5173/auth/callback',
    HOUSEHOLD_SETUP_CODE: 'x'.repeat(40),
    HOUSEHOLD_TIME_ZONE: 'UTC',
  });
  try {
    return await run();
  } finally {
    for (const [key, value] of Object.entries(environment)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test('development session exposes the selected household member', async () => {
  const app = Fastify();
  registerAuth(app, fakePool());
  const response = await app.inject({
    method: 'GET',
    url: '/api/session',
    headers: { 'x-dev-member-id': 'member-two' },
  });

  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), {
    authenticated: true,
    ...{
      householdId: 'household-test',
      householdName: 'Test Household',
      timeZone: 'America/Los_Angeles',
      memberId: 'member-two',
      displayName: 'Sam',
      email: null,
      role: 'member',
    },
    csrfToken: null,
    authMode: 'development',
  });
  await app.close();
});

test('pending OIDC users can claim the first household with the one-time setup code', async () => {
  await withOidcSetupEnvironment(async () => {
    const { pool, statements } = setupPool();
    const app = Fastify();
    registerAuth(app, pool);
    await app.ready();

    const session = await app.inject({
      method: 'GET',
      url: '/api/session',
      headers: { cookie: 'household_portal_setup=pending-token' },
    });
    assert.equal(session.statusCode, 200);
    assert.deepEqual(session.json(), {
      authenticated: false,
      authMode: 'oidc',
      setupRequired: true,
      setupDisplayName: 'Alex',
      setupEmail: 'alex@example.test',
    });

    const response = await app.inject({
      method: 'POST',
      url: '/api/household-setup',
      headers: {
        cookie: 'household_portal_setup=pending-token',
        origin: 'http://localhost:5173',
      },
      payload: {
        code: 'x'.repeat(40),
        householdName: 'The Example Home',
      },
    });
    assert.equal(response.statusCode, 201);
    assert.equal(response.json().created, true);
    assert.equal(response.headers['set-cookie']?.toString().includes('household_portal_session='), true);
    assert.equal(
      statements.some(({ sql, values }) => sql.includes('INSERT INTO households')
        && values[1] === 'The Example Home'),
      true,
    );
    assert.equal(
      statements.some(({ sql, values }) => sql.includes("VALUES ($1, $2, $3, 2000, $4, $5, $6, 'owner')")
        && values[3] === 'alex@example.test'),
      true,
    );
    await app.close();
  });
});

test('invalid household setup codes do not create a household', async () => {
  await withOidcSetupEnvironment(async () => {
    const { pool, statements } = setupPool();
    const app = Fastify();
    registerAuth(app, pool);
    await app.ready();

    const response = await app.inject({
      method: 'POST',
      url: '/api/household-setup',
      headers: {
        cookie: 'household_portal_setup=pending-token',
        origin: 'http://localhost:5173',
      },
      payload: {
        code: 'incorrect-code',
        householdName: 'The Example Home',
      },
    });
    assert.equal(response.statusCode, 403);
    assert.equal(statements.some(({ sql }) => sql.includes('INSERT INTO households')), false);
    await app.close();
  });
});

test('development API requests receive their household context', async () => {
  const app = Fastify();
  registerAuth(app, fakePool());
  app.get('/api/test', async (request) => request.authContext);

  const response = await app.inject({
    method: 'GET',
    url: '/api/test',
    headers: { 'x-dev-member-id': 'member-two' },
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().memberId, 'member-two');
  assert.equal(response.json().householdId, 'household-test');
  await app.close();
});

test('HEAD API requests receive household context like GET requests', async () => {
  const app = Fastify();
  registerAuth(app, fakePool());
  let memberId: string | null = null;
  app.get('/api/test', async (request) => {
    memberId = request.authContext?.memberId ?? null;
    return { ok: true };
  });

  const response = await app.inject({
    method: 'HEAD',
    url: '/api/test',
    headers: { 'x-dev-member-id': 'member-two' },
  });

  assert.equal(response.statusCode, 200);
  assert.equal(memberId, 'member-two');
  await app.close();
});

test('OIDC backchannel requests use the internal host but retain the public issuer', async () => {
  const received: { url?: URL; headers?: Headers } = {};
  const transport = createOidcFetch(
    'https://identity.test/',
    'http://identity-provider:9000',
    async (input, init) => {
      received.url = new URL(input);
      received.headers = new Headers(init.headers);
      return new Response(null, { status: 200 });
    },
  );

  await transport(
    'https://identity.test/.well-known/openid-configuration',
    { method: 'GET', headers: {}, body: undefined, redirect: 'manual' },
  );

  assert.equal(received.url?.origin, 'http://identity-provider:9000');
  assert.equal(received.url?.pathname, '/.well-known/openid-configuration');
  assert.equal(received.headers?.get('host'), 'identity.test');
  assert.equal(received.headers?.get('x-forwarded-host'), 'identity.test');
  assert.equal(received.headers?.get('x-forwarded-proto'), 'https');
});

test('OIDC allows HTTP only when explicitly enabled for local development', () => {
  const localOptions = createOidcDiscoveryOptions(
    'http://identity.test/',
    'http://identity-provider:9000',
    true,
  );
  const productionOptions = createOidcDiscoveryOptions(
    'http://identity.test/',
    undefined,
    false,
  );

  assert.deepEqual(localOptions.execute, [oidc.allowInsecureRequests]);
  assert.equal(localOptions[oidc.customFetch] instanceof Function, true);
  assert.equal(productionOptions.execute, undefined);
});
