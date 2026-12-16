import assert from 'node:assert/strict';
import test from 'node:test';
import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from 'fastify';
import { createApi } from './api-app.js';
import { resolveAuthMode } from './config.js';
import { all, get } from './db.js';
import { memoryDatabase, withEnv } from './test-support.js';

const portalOrigin = 'http://portal.lan:8080';
const sameOrigin = { host: 'portal.lan:8080', origin: portalOrigin };

async function createLocalApp(env: Record<string, string | undefined> = {}) {
  const db = memoryDatabase();
  const app = await withEnv(
    { AUTH_MODE: 'local', NODE_ENV: 'production', TRUST_PROXY: undefined, PUBLIC_BASE_URL: undefined, OIDC_CLIENT_ID: undefined, HOUSEHOLD_SETUP_CODE: undefined, ...env },
    () => createApi(db, { logger: false }),
  );
  let cookie = '';
  let csrf = '';
  const send = (options: InjectOptions): Promise<LightMyRequestResponse> => app.inject({
    ...options,
    headers: { ...(cookie ? { cookie } : {}), ...(csrf && options.method !== 'GET' ? { 'x-csrf-token': csrf } : {}), ...options.headers },
  });
  const remember = (response: LightMyRequestResponse) => {
    const session = response.cookies.find((entry) => entry.name === 'household_portal_session');
    if (session) cookie = session.value ? `household_portal_session=${session.value}` : '';
    return response;
  };
  const post = async (url: string, payload: unknown, headers: Record<string, string> = sameOrigin) =>
    remember(await send({ method: 'POST', url, payload: payload as object, headers }));
  const refreshCsrf = async () => {
    const session = (await send({ method: 'GET', url: '/api/session' })).json();
    csrf = session.csrfToken ?? '';
    return session;
  };
  return { app, db, send, post, refreshCsrf, forgetCookie: () => { cookie = ''; csrf = ''; }, cookie: () => cookie };
}

type LocalApp = Awaited<ReturnType<typeof createLocalApp>>;

async function close(t: LocalApp): Promise<void> {
  await t.app.close();
  t.db.close();
}

async function setUpHousehold(t: LocalApp) {
  const response = await t.post('/api/local/setup', { householdName: 'The Smiths', displayName: 'Alex', timeZone: 'America/New_York' });
  assert.equal(response.statusCode, 201);
  await t.refreshCsrf();
  return response.json() as { memberId: string };
}

test('local mode needs no OIDC settings and is allowed in production', () => {
  assert.equal(resolveAuthMode({ AUTH_MODE: 'local', NODE_ENV: 'production' }), 'local');
  assert.throws(() => resolveAuthMode({ AUTH_MODE: 'nope' }), /local/);
});

test('first run asks for setup, then lists only names to unauthenticated visitors', async () => {
  const t = await createLocalApp({ HOUSEHOLD_TIME_ZONE: 'Europe/Paris' });
  const first = (await t.send({ method: 'GET', url: '/api/session' })).json();
  assert.deepEqual(first, { authenticated: false, authMode: 'local', setupRequired: true, members: [], defaultTimeZone: 'Europe/Paris' });

  const { memberId } = await setUpHousehold(t);
  t.forgetCookie();
  const later = (await t.send({ method: 'GET', url: '/api/session' })).json();
  assert.equal(later.setupRequired, false);
  assert.deepEqual(later.members, [{ id: memberId, displayName: 'Alex' }]);
  assert.deepEqual(Object.keys(later).sort(), ['authMode', 'authenticated', 'defaultTimeZone', 'members', 'setupRequired']);
  await close(t);
});

test('setup validates input, signs in over plain HTTP and only works once', async () => {
  const t = await createLocalApp();
  assert.equal((await t.post('/api/local/setup', { householdName: ' ', displayName: 'Alex' })).statusCode, 400);
  assert.equal((await t.post('/api/local/setup', { householdName: 'Home', displayName: 'Alex', timeZone: 'Mars/Base' })).statusCode, 400);

  const response = await t.post('/api/local/setup', { householdName: ' The Smiths ', displayName: ' Alex ', timeZone: 'America/New_York' });
  assert.equal(response.statusCode, 201);
  const cookie = response.cookies.find((entry) => entry.name === 'household_portal_session')!;
  assert.equal(cookie.httpOnly, true);
  assert.equal(cookie.secure, undefined, 'the cookie must work over HTTP');
  assert.equal(cookie.sameSite, 'Lax');
  assert.ok(cookie.maxAge! >= 179 * 86_400, 'local sessions last about six months');

  const session = await t.refreshCsrf();
  assert.deepEqual(
    [session.authenticated, session.authMode, session.displayName, session.householdName, session.timeZone, session.role],
    [true, 'local', 'Alex', 'The Smiths', 'America/New_York', 'owner'],
  );
  assert.ok(session.csrfToken);

  const again = await t.post('/api/local/setup', { householdName: 'Other', displayName: 'Sam' });
  assert.equal(again.statusCode, 409);
  await close(t);
});

test('picking a member, adding yourself and switching users', async () => {
  const t = await createLocalApp();
  const alex = await setUpHousehold(t);

  const created = await t.post('/api/local/sign-up', { displayName: 'Sam' });
  assert.equal(created.statusCode, 201);
  const sam = created.json() as { memberId: string };
  assert.equal((await t.refreshCsrf()).displayName, 'Sam');
  assert.equal(get<{ role: string }>(t.db, 'SELECT role FROM household_members WHERE id = ?', sam.memberId)?.role, 'owner');
  assert.equal(all(t.db, 'SELECT 1 FROM portal_sessions').length, 1, 'switching replaces the device session');

  assert.equal((await t.post('/api/local/sign-up', { displayName: ' sam ' })).json().error, 'That name is already taken.');
  assert.equal((await t.post('/api/local/sign-up', { displayName: '  ' })).statusCode, 400);

  const back = await t.post('/api/local/sign-in', { memberId: alex.memberId });
  assert.equal(back.statusCode, 204);
  assert.equal((await t.refreshCsrf()).displayName, 'Alex');
  assert.equal((await t.post('/api/local/sign-in', { memberId: 'nobody' })).statusCode, 404);

  assert.equal((await t.send({ method: 'POST', url: '/auth/logout', headers: { 'x-csrf-token': (await t.refreshCsrf()).csrfToken } })).statusCode, 204);
  t.forgetCookie();
  assert.equal((await t.send({ method: 'GET', url: '/api/session' })).json().authenticated, false);
  await close(t);
});

test('signing up before the household exists is refused', async () => {
  const t = await createLocalApp();
  const response = await t.post('/api/local/sign-up', { displayName: 'Sam' });
  assert.equal(response.statusCode, 409);
  assert.equal(response.json().error, 'Set up the household first.');
  await close(t);
});

test('adding a member from the Members page does not change who is signed in', async () => {
  const t = await createLocalApp();
  const alex = await setUpHousehold(t);
  const noCsrf = await t.app.inject({ method: 'POST', url: '/api/members', payload: { displayName: 'Kid' }, headers: { cookie: t.cookie() } });
  assert.equal(noCsrf.statusCode, 403);

  const created = await t.send({ method: 'POST', url: '/api/members', payload: { displayName: 'Kid' } });
  assert.equal(created.statusCode, 201);
  assert.equal((await t.refreshCsrf()).memberId, alex.memberId);
  assert.equal((await t.send({ method: 'POST', url: '/api/members', payload: { displayName: 'KID' } })).statusCode, 409);
  const members = (await t.send({ method: 'GET', url: '/api/members' })).json() as Array<{ displayName: string; role: string }>;
  assert.deepEqual(members.map((member) => [member.displayName, member.role]), [['Alex', 'owner'], ['Kid', 'owner']]);

  assert.equal((await t.send({ method: 'PATCH', url: '/api/profile', payload: { displayName: 'kid' } })).statusCode, 409);
  assert.equal((await t.send({ method: 'PATCH', url: '/api/profile', payload: { displayName: 'Alexander' } })).statusCode, 204);
  await close(t);
});

test('cross-origin sign-in attempts are refused', async () => {
  const t = await createLocalApp();
  const { memberId } = await setUpHousehold(t);
  const foreign = await t.post('/api/local/sign-in', { memberId }, { host: 'portal.lan:8080', origin: 'http://evil.example' });
  assert.equal(foreign.statusCode, 403);
  const garbage = await t.post('/api/local/sign-in', { memberId }, { host: 'portal.lan:8080', origin: 'not a url' });
  assert.equal(garbage.statusCode, 403);
  assert.equal((await t.post('/api/local/sign-in', { memberId }, { host: 'portal.lan:8080' })).statusCode, 204);
  assert.equal((await t.post('/api/local/sign-in', { memberId }, sameOrigin)).statusCode, 204);
  await close(t);
});

test('sign-in attempts are rate limited', async () => {
  const t = await createLocalApp();
  const statuses: number[] = [];
  for (let attempt = 0; attempt < 31; attempt += 1) {
    statuses.push((await t.post('/api/local/sign-in', { memberId: 'nobody' })).statusCode);
  }
  assert.equal(statuses[29], 404);
  assert.equal(statuses[30], 429);
  await close(t);
});

test('invitations and Google routes are unavailable in local mode', async () => {
  const t = await createLocalApp();
  await setUpHousehold(t);
  assert.deepEqual((await t.send({ method: 'GET', url: '/api/invitations' })).json(), []);
  const invite = await t.send({ method: 'POST', url: '/api/invitations', payload: {} });
  assert.equal(invite.statusCode, 409);
  assert.match(invite.json().error, /Google sign-in/);
  assert.equal((await t.send({ method: 'GET', url: '/auth/login' })).statusCode, 404);
  assert.equal((await t.send({ method: 'GET', url: '/auth/callback' })).statusCode, 404);
  assert.equal((await t.send({ method: 'POST', url: '/api/household-setup', payload: {} })).statusCode, 404);
  await close(t);
});

test('plain HTTP works: no HSTS and no upgrade-insecure-requests', async () => {
  const t = await createLocalApp();
  const response = await t.send({ method: 'GET', url: '/health' });
  assert.equal(response.headers['strict-transport-security'], undefined);
  assert.ok(!String(response.headers['content-security-policy']).includes('upgrade-insecure-requests'));
  assert.equal(response.headers['cross-origin-opener-policy'], undefined, 'browsers ignore it over HTTP and log a warning');
  await close(t);
});

test('the pick-your-name routes do not exist in Google or development mode', async () => {
  const db = memoryDatabase();
  const app: FastifyInstance = await withEnv(
    {
      AUTH_MODE: 'oidc', NODE_ENV: 'test', PUBLIC_BASE_URL: 'http://localhost:5173', OIDC_ISSUER: 'http://localhost:9/',
      OIDC_CLIENT_ID: 'id', OIDC_REDIRECT_URI: 'http://localhost:5173/auth/callback', HOUSEHOLD_SETUP_CODE: 'x'.repeat(40),
    },
    () => createApi(db, { logger: false }),
  );
  for (const [url, payload] of [['/api/local/setup', { householdName: 'H', displayName: 'A' }], ['/api/local/sign-in', { memberId: 'x' }], ['/api/local/sign-up', { displayName: 'A' }]] as const) {
    assert.equal((await app.inject({ method: 'POST', url, payload })).statusCode, 404, url);
  }
  assert.equal((await app.inject({ method: 'POST', url: '/api/members', payload: { displayName: 'A' } })).statusCode, 401);
  await app.close();
  db.close();
});
