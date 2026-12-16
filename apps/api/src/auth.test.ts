import assert from 'node:assert/strict';
import { createSign, generateKeyPairSync, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from 'fastify';
import * as oidc from 'openid-client';
import { createApi, redactUrl } from './api-app.js';
import { createOidcDiscoveryOptions, registerAuth } from './auth.js';
import { parseTrustProxy, resolveAuthMode, shouldPrintSetupCodeHint } from './config.js';
import { all, get, isoAfter, run, type Db } from './db.js';
import { HouseholdEventHub } from './realtime.js';
import { alex, createTestApp, memoryDatabase, withEnv } from './test-support.js';
import { hashToken } from './tokens.js';
import Fastify from 'fastify';

const setupCode = 'x'.repeat(40);
const origin = 'http://localhost:5173';

class FakeProvider {
  readonly issuer: string;
  private readonly key = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  private readonly codes = new Map<string, { nonce: string; claims: Record<string, unknown> }>();
  tokenRequests = 0;

  private constructor(private readonly server: Server, port: number) {
    this.issuer = `http://127.0.0.1:${port}/`;
  }

  static async start(): Promise<FakeProvider> {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const provider = new FakeProvider(server, (server.address() as AddressInfo).port);
    server.on('request', (request, response) => void provider.handle(request, response));
    return provider;
  }

  issueCode(nonce: string, claims: Record<string, unknown>): string {
    const code = randomBytes(8).toString('hex');
    this.codes.set(code, { nonce, claims });
    return code;
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  private sign(claims: Record<string, unknown>): string {
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const input = `${encode({ alg: 'ES256', kid: 'k1', typ: 'JWT' })}.${encode(claims)}`;
    const signature = createSign('sha256').update(input).sign({ key: this.key.privateKey, dsaEncoding: 'ieee-p1363' });
    return `${input}.${signature.toString('base64url')}`;
  }

  private async handle(request: import('node:http').IncomingMessage, response: import('node:http').ServerResponse) {
    const url = new URL(request.url ?? '/', this.issuer);
    const send = (status: number, body: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    if (url.pathname === '/.well-known/openid-configuration') {
      return send(200, {
        issuer: this.issuer,
        authorization_endpoint: `${this.issuer}authorize`,
        token_endpoint: `${this.issuer}token`,
        jwks_uri: `${this.issuer}jwks`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['ES256'],
        token_endpoint_auth_methods_supported: ['none'],
        code_challenge_methods_supported: ['S256'],
      });
    }
    if (url.pathname === '/jwks') {
      return send(200, { keys: [{ ...this.key.publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig', alg: 'ES256' }] });
    }
    if (url.pathname === '/token') {
      this.tokenRequests += 1;
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      const form = new URLSearchParams(Buffer.concat(chunks).toString());
      const grant = this.codes.get(form.get('code') ?? '');
      if (!grant || !form.get('code_verifier')) return send(400, { error: 'invalid_grant' });
      this.codes.delete(form.get('code')!);
      const now = Math.floor(Date.now() / 1000);
      return send(200, {
        access_token: 'access', token_type: 'Bearer', expires_in: 3600,
        id_token: this.sign({ iss: this.issuer, aud: 'household-portal', iat: now, exp: now + 300, nonce: grant.nonce, ...grant.claims }),
      });
    }
    return send(404, {});
  }
}

class CookieJar {
  private readonly cookies = new Map<string, string>();
  absorb(response: LightMyRequestResponse): void {
    for (const cookie of response.cookies) {
      if (cookie.value === '') this.cookies.delete(cookie.name);
      else this.cookies.set(cookie.name, cookie.value);
    }
  }
  get header(): string {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
  }
  has(name: string): boolean {
    return this.cookies.has(name);
  }
}

interface OidcHarness {
  app: FastifyInstance;
  db: Db;
  hub: HouseholdEventHub;
  provider: FakeProvider;
  send(jar: CookieJar, options: InjectOptions): Promise<LightMyRequestResponse>;
  signIn(jar: CookieJar, claims: Record<string, unknown>, invite?: string): Promise<LightMyRequestResponse>;
  csrf(jar: CookieJar): Promise<string>;
  close(): Promise<void>;
}

async function startOidcApp(extra: Record<string, string | undefined> = {}, trustProxy = false): Promise<OidcHarness> {
  const provider = await FakeProvider.start();
  const db = memoryDatabase();
  const hub = new HouseholdEventHub();
  const app = await withEnv({
    AUTH_MODE: 'oidc',
    NODE_ENV: 'test',
    PUBLIC_BASE_URL: origin,
    OIDC_ISSUER: provider.issuer,
    OIDC_CLIENT_ID: 'household-portal',
    OIDC_REDIRECT_URI: `${origin}/auth/callback`,
    HOUSEHOLD_SETUP_CODE: setupCode,
    HOUSEHOLD_TIME_ZONE: 'UTC',
    ...extra,
  }, () => createApi(db, { logger: false, eventHub: hub, trustProxy }));

  const send = async (jar: CookieJar, options: InjectOptions) => {
    const response = await app.inject({ ...options, headers: { ...options.headers, cookie: jar.header } });
    jar.absorb(response);
    return response;
  };
  const signIn = async (jar: CookieJar, claims: Record<string, unknown>, invite?: string) => {
    const login = await send(jar, { method: 'GET', url: invite ? `/auth/login?invite=${invite}` : '/auth/login' });
    assert.equal(login.statusCode, 302, login.body);
    const authorization = new URL(String(login.headers.location));
    assert.equal(authorization.searchParams.get('code_challenge_method'), 'S256');
    assert.ok(authorization.searchParams.get('code_challenge'));
    const code = provider.issueCode(authorization.searchParams.get('nonce')!, claims);
    return send(jar, { method: 'GET', url: `/auth/callback?code=${code}&state=${authorization.searchParams.get('state')}` });
  };
  const csrf = async (jar: CookieJar) =>
    ((await send(jar, { method: 'GET', url: '/api/session' })).json() as { csrfToken: string }).csrfToken;

  return {
    app, db, hub, provider, send, signIn, csrf,
    close: async () => { await app.close(); db.close(); await provider.stop(); },
  };
}

const identity = (subject: string, email: string, name = 'Alex Example') => ({
  sub: subject, email, email_verified: true, name,
});

async function onboardOwner(h: OidcHarness, jar = new CookieJar()): Promise<CookieJar> {
  const callback = await h.signIn(jar, identity('owner-sub', 'Owner@Example.test'));
  assert.equal(callback.statusCode, 302);
  const setup = await h.send(jar, {
    method: 'POST', url: '/api/household-setup', headers: { origin }, payload: { code: setupCode, householdName: 'The Example Home' },
  });
  assert.equal(setup.statusCode, 201, setup.body);
  return jar;
}

test('AUTH_MODE defaults to oidc and development is never allowed in production', () => {
  assert.equal(resolveAuthMode({ NODE_ENV: 'development' }), 'oidc');
  assert.equal(resolveAuthMode({}), 'oidc');
  assert.equal(resolveAuthMode({ AUTH_MODE: 'development', NODE_ENV: 'test' }), 'development');
  assert.throws(() => resolveAuthMode({ AUTH_MODE: 'development', NODE_ENV: 'production' }), /production/);
  assert.throws(() => resolveAuthMode({ AUTH_MODE: 'basic' }), /must be "local", "oidc" or "development"/);
});

test('an unconfigured server starts in oidc mode and asks for OIDC settings', async () => {
  await withEnv({
    AUTH_MODE: undefined, NODE_ENV: 'development', PUBLIC_BASE_URL: undefined, OIDC_ISSUER: undefined,
    OIDC_CLIENT_ID: undefined, OIDC_REDIRECT_URI: undefined,
  }, async () => {
    await assert.rejects(() => registerAuth(Fastify(), memoryDatabase()), /OIDC mode requires/);
  });
});

test('TRUST_PROXY parsing and the setup-code hint', () => {
  assert.equal(parseTrustProxy(undefined), false);
  assert.equal(parseTrustProxy('false'), false);
  assert.equal(parseTrustProxy('true'), true);
  assert.deepEqual(parseTrustProxy('10.0.0.0/8, 172.16.0.1'), ['10.0.0.0/8', '172.16.0.1']);

  const base = { AUTH_MODE: 'oidc', HOUSEHOLD_SETUP_CODE: setupCode, HOUSEHOLD_SETUP_CODE_GENERATED: 'true' };
  assert.equal(shouldPrintSetupCodeHint({ ...base, NODE_ENV: 'development' }), true);
  assert.equal(shouldPrintSetupCodeHint({ ...base, NODE_ENV: 'production' }), false);
  assert.equal(shouldPrintSetupCodeHint({ ...base, NODE_ENV: 'test', HOUSEHOLD_SETUP_CODE_GENERATED: undefined }), false);
});

test('OIDC allows HTTP only when explicitly enabled for local development', () => {
  assert.deepEqual(createOidcDiscoveryOptions('http://identity.test/', true).execute, [oidc.allowInsecureRequests]);
  assert.equal(createOidcDiscoveryOptions('http://identity.test/', false).execute, undefined);
  assert.equal(createOidcDiscoveryOptions('https://identity.test/', true).execute, undefined);
});

test('development session exposes the selected household member', async () => {
  const t = await createTestApp();
  const response = await t.request('member-two', { method: 'GET', url: '/api/session' });
  assert.equal(response.statusCode, 200);
  const body = response.json();
  const { householdId, ...rest } = body;
  assert.equal(householdId, 'household-demo');
  assert.deepEqual(
    rest,
    {
      authenticated: true, householdName: 'Our Household', timeZone: 'UTC', memberId: 'member-two',
      displayName: 'Sam', email: null, role: 'member', csrfToken: null, authMode: 'development',
    },
  );
  await t.close();
});

test('development HEAD and GET requests receive their household context', async () => {
  const t = await createTestApp();
  const head = await t.request(alex, { method: 'HEAD', url: '/api/members' });
  assert.equal(head.statusCode, 200);
  assert.equal((await t.request('member-two', { method: 'GET', url: '/api/members' })).statusCode, 200);
  await t.close();
});

test('login and callback are rate limited per client', async () => {
  const t = await createTestApp();
  const statuses: number[] = [];
  for (let attempt = 0; attempt < 22; attempt += 1) {
    statuses.push((await t.app.inject({ method: 'GET', url: '/auth/login' })).statusCode);
  }
  assert.deepEqual(new Set(statuses.slice(0, 20)), new Set([404]));
  assert.deepEqual(statuses.slice(20), [429, 429]);
  const callbacks: number[] = [];
  for (let attempt = 0; attempt < 21; attempt += 1) {
    callbacks.push((await t.app.inject({ method: 'GET', url: '/auth/callback' })).statusCode);
  }
  assert.deepEqual(new Set(callbacks.slice(0, 20)), new Set([404]));
  assert.equal(callbacks[20], 429);
  await t.close();
});

test('first sign-in goes through the one-time setup code and creates an owner session', async () => {
  const h = await startOidcApp();
  const jar = new CookieJar();
  const callback = await h.signIn(jar, identity('owner-sub', 'Owner@Example.test'));
  assert.equal(callback.statusCode, 302);
  assert.equal(callback.headers.location, `${origin}/`);

  const pending = (await h.send(jar, { method: 'GET', url: '/api/session' })).json();
  assert.deepEqual(pending, {
    authenticated: false, authMode: 'oidc', setupRequired: true,
    setupDisplayName: 'Alex Example', setupEmail: 'owner@example.test',
  });

  const wrongOrigin = await h.send(jar, {
    method: 'POST', url: '/api/household-setup', headers: { origin: 'https://evil.test' }, payload: { code: setupCode, householdName: 'Home' },
  });
  assert.equal(wrongOrigin.statusCode, 403);
  const wrongCode = await h.send(jar, {
    method: 'POST', url: '/api/household-setup', headers: { origin }, payload: { code: 'incorrect-code', householdName: 'Home' },
  });
  assert.equal(wrongCode.statusCode, 403);
  assert.equal(all(h.db, 'SELECT id FROM households').length, 0);

  const created = await h.send(jar, {
    method: 'POST', url: '/api/household-setup', headers: { origin }, payload: { code: setupCode, householdName: 'The Example Home' },
  });
  assert.equal(created.statusCode, 201);
  const sessionCookie = created.cookies.find((cookie) => cookie.name === 'household_portal_session');
  assert.equal(sessionCookie?.httpOnly, true);
  assert.equal(sessionCookie?.sameSite, 'Lax');
  assert.equal(sessionCookie?.secure, undefined, 'not Secure outside production');

  const session = (await h.send(jar, { method: 'GET', url: '/api/session' })).json();
  assert.equal(session.authenticated, true);
  assert.equal(session.role, 'owner');
  assert.equal(session.householdName, 'The Example Home');
  assert.equal(typeof session.csrfToken, 'string');
  assert.equal(all(h.db, 'SELECT * FROM oidc_pending_setups').length, 0);

  const replay = await h.send(new CookieJar(), {
    method: 'POST', url: '/api/household-setup', headers: { origin }, payload: { code: setupCode, householdName: 'Again' },
  });
  assert.equal(replay.statusCode, 401);
  await h.close();
});

test('session cookies are Secure in production', async () => {
  const h = await startOidcApp();
  const jar = await withEnv({ NODE_ENV: 'production' }, async () => {
    const result = new CookieJar();
    const callback = await h.signIn(result, identity('owner-sub', 'owner@example.test'));
    assert.equal(callback.cookies.find((cookie) => cookie.name === 'household_portal_setup')?.secure, true);
    return result;
  });
  assert.ok(jar.has('household_portal_setup'));
  await h.close();
});

test('API calls need a session and a matching CSRF token', async () => {
  const h = await startOidcApp();
  assert.equal((await h.send(new CookieJar(), { method: 'GET', url: '/api/members' })).statusCode, 401);

  const jar = await onboardOwner(h);
  assert.equal((await h.send(jar, { method: 'GET', url: '/api/members' })).statusCode, 200);

  const noToken = await h.send(jar, { method: 'POST', url: '/api/household/tasks', payload: { title: 'x' } });
  assert.equal(noToken.statusCode, 403);
  const wrongToken = await h.send(jar, {
    method: 'POST', url: '/api/household/tasks', headers: { 'x-csrf-token': 'nope' }, payload: { title: 'x' },
  });
  assert.equal(wrongToken.statusCode, 403);
  const token = await h.csrf(jar);
  const ok = await h.send(jar, {
    method: 'POST', url: '/api/household/tasks', headers: { 'x-csrf-token': token }, payload: { title: 'x' },
  });
  assert.equal(ok.statusCode, 201);

  run(h.db, 'UPDATE portal_sessions SET expires_at = ?', isoAfter(-1000));
  assert.equal((await h.send(jar, { method: 'GET', url: '/api/members' })).statusCode, 401);
  await h.close();
});

test('logout ends one session, logout-all ends every session of the caller', async () => {
  const h = await startOidcApp();
  const first = await onboardOwner(h);
  const second = new CookieJar();
  assert.equal((await h.signIn(second, identity('owner-sub', 'owner@example.test'))).statusCode, 302);
  assert.equal(all(h.db, 'SELECT * FROM portal_sessions').length, 2);

  assert.equal((await h.send(first, { method: 'POST', url: '/auth/logout' })).statusCode, 403, 'logout needs the CSRF token');
  const firstToken = await h.csrf(first);
  assert.equal((await h.send(first, { method: 'POST', url: '/auth/logout', headers: { 'x-csrf-token': firstToken } })).statusCode, 204);
  assert.equal(all(h.db, 'SELECT * FROM portal_sessions').length, 1);
  assert.equal((await h.send(first, { method: 'GET', url: '/api/members' })).statusCode, 401);

  const third = new CookieJar();
  await h.signIn(third, identity('owner-sub', 'owner@example.test'));
  assert.equal(all(h.db, 'SELECT * FROM portal_sessions').length, 2);

  assert.equal((await h.send(new CookieJar(), { method: 'POST', url: '/auth/logout-all' })).statusCode, 401);
  assert.equal((await h.send(second, { method: 'POST', url: '/auth/logout-all' })).statusCode, 403);
  const token = await h.csrf(second);
  const all204 = await h.send(second, { method: 'POST', url: '/auth/logout-all', headers: { 'x-csrf-token': token } });
  assert.equal(all204.statusCode, 204);
  assert.equal(all(h.db, 'SELECT * FROM portal_sessions').length, 0);
  assert.equal((await h.send(third, { method: 'GET', url: '/api/members' })).statusCode, 401);
  await h.close();
});

test('invitations let a new member join once, notify the household and respect the invited email', async () => {
  const h = await startOidcApp();
  const owner = await onboardOwner(h);
  const token = await h.csrf(owner);
  const events: string[] = [];
  h.hub.subscribe(
    String(get<{ id: string }>(h.db, 'SELECT id FROM households')?.id), 'owner', 'Owner', null,
    { destroyed: false, writableEnded: false, write: (chunk) => (events.push(chunk), true), end: () => undefined },
  );

  const invalid = await h.send(owner, { method: 'POST', url: '/api/invitations', headers: { 'x-csrf-token': token }, payload: { email: 'nope' } });
  assert.equal(invalid.statusCode, 400);
  const invite = await h.send(owner, {
    method: 'POST', url: '/api/invitations', headers: { 'x-csrf-token': token }, payload: { email: 'Guest@Example.test' },
  });
  assert.equal(invite.statusCode, 201);
  const { id, inviteUrl } = invite.json() as { id: string; inviteUrl: string };
  assert.ok(id);
  const inviteToken = new URL(inviteUrl).searchParams.get('invite')!;
  assert.equal(new URL(inviteUrl).origin, origin);
  assert.ok(get(h.db, 'SELECT 1 AS found FROM household_invitations WHERE token_hash = ?', hashToken(inviteToken)));
  assert.equal(get(h.db, 'SELECT token_hash FROM household_invitations WHERE token_hash = ?', inviteToken), undefined, 'tokens are stored hashed');

  const mismatch = await h.signIn(new CookieJar(), identity('imposter', 'imposter@example.test'), inviteToken);
  assert.equal(mismatch.statusCode, 403);

  const guest = new CookieJar();
  const joined = await h.signIn(guest, identity('guest-sub', 'guest@example.test', 'Guest'), inviteToken);
  assert.equal(joined.statusCode, 302);
  const guestSession = (await h.send(guest, { method: 'GET', url: '/api/session' })).json();
  assert.equal(guestSession.role, 'member');
  assert.equal(guestSession.displayName, 'Guest');
  assert.ok(events.some((event) => event.includes('"scopes":["members","invitations"]')));

  const reuse = await h.send(new CookieJar(), { method: 'GET', url: `/auth/login?invite=${inviteToken}` });
  assert.equal(reuse.statusCode, 400);

  const members = (await h.send(owner, { method: 'GET', url: '/api/members' })).json() as Array<{ displayName: string; email: string | null }>;
  assert.deepEqual(members.map((member) => member.email), ['owner@example.test', 'guest@example.test']);
  const guestView = (await h.send(guest, { method: 'GET', url: '/api/members' })).json() as Array<{ email: string | null }>;
  assert.deepEqual(guestView.map((member) => member.email), [null, null]);
  assert.equal((await h.send(guest, {
    method: 'POST', url: '/api/invitations', headers: { 'x-csrf-token': await h.csrf(guest) }, payload: {},
  })).statusCode, 403);

  const returning = new CookieJar();
  assert.equal((await h.signIn(returning, identity('guest-sub', 'guest@example.test'))).statusCode, 302);
  assert.equal(all(h.db, 'SELECT * FROM household_members').length, 2);

  const stranger = await h.signIn(new CookieJar(), identity('stranger', 'stranger@example.test'));
  assert.equal(stranger.statusCode, 403, 'unknown identities need an invitation once a household exists');
  await h.close();
});

test('removing a member signs them out immediately', async () => {
  const h = await startOidcApp();
  const owner = await onboardOwner(h);
  const ownerToken = await h.csrf(owner);
  const invite = (await h.send(owner, {
    method: 'POST', url: '/api/invitations', headers: { 'x-csrf-token': ownerToken }, payload: {},
  })).json() as { inviteUrl: string };
  const guest = new CookieJar();
  await h.signIn(guest, identity('guest-sub', 'guest@example.test', 'Guest'), new URL(invite.inviteUrl).searchParams.get('invite')!);
  const guestId = (await h.send(guest, { method: 'GET', url: '/api/session' })).json().memberId as string;

  const removed = await h.send(owner, { method: 'DELETE', url: `/api/members/${guestId}`, headers: { 'x-csrf-token': ownerToken } });
  assert.equal(removed.statusCode, 204);
  assert.equal((await h.send(guest, { method: 'GET', url: '/api/members' })).statusCode, 401);
  await h.close();
});

test('callback failures are mapped to 400 JSON, never 500', async () => {
  const h = await startOidcApp();
  const noCookie = await h.send(new CookieJar(), { method: 'GET', url: '/auth/callback?code=abc&state=def' });
  assert.equal(noCookie.statusCode, 400);
  assert.equal(typeof noCookie.json().error, 'string');

  const badCode = new CookieJar();
  const login = await h.send(badCode, { method: 'GET', url: '/auth/login' });
  const state = new URL(String(login.headers.location)).searchParams.get('state');
  const rejected = await h.send(badCode, { method: 'GET', url: `/auth/callback?code=not-a-code&state=${state}` });
  assert.equal(rejected.statusCode, 400);
  assert.equal(typeof rejected.json().error, 'string');
  assert.equal(h.provider.tokenRequests, 1);

  const denied = new CookieJar();
  const second = await h.send(denied, { method: 'GET', url: '/auth/login' });
  const deniedState = new URL(String(second.headers.location)).searchParams.get('state');
  const providerError = await h.send(denied, { method: 'GET', url: `/auth/callback?error=access_denied&state=${deniedState}` });
  assert.equal(providerError.statusCode, 400);

  const wrongState = new CookieJar();
  const third = await h.send(wrongState, { method: 'GET', url: '/auth/login' });
  const thirdUrl = new URL(String(third.headers.location));
  const code = h.provider.issueCode(thirdUrl.searchParams.get('nonce')!, identity('s', 'a@example.test'));
  const mismatch = await h.send(wrongState, { method: 'GET', url: `/auth/callback?code=${code}&state=tampered` });
  assert.equal(mismatch.statusCode, 400);

  const replayJar = new CookieJar();
  const replayLogin = await h.send(replayJar, { method: 'GET', url: '/auth/login' });
  const replayUrl = new URL(String(replayLogin.headers.location));
  const replayCode = h.provider.issueCode(replayUrl.searchParams.get('nonce')!, identity('s2', 'b@example.test'));
  const callbackUrl = `/auth/callback?code=${replayCode}&state=${replayUrl.searchParams.get('state')}`;
  const stateCookie = replayJar.header;
  assert.equal((await h.send(replayJar, { method: 'GET', url: callbackUrl })).statusCode, 302);
  const replayed = await h.send(new CookieJar(), { method: 'GET', url: callbackUrl, headers: { cookie: stateCookie } });
  assert.equal(replayed.statusCode, 400, 'a consumed login attempt cannot be replayed');
  await h.close();
});

test('the unverified-email case is refused', async () => {
  const h = await startOidcApp();
  const callback = await h.signIn(new CookieJar(), { sub: 'x', email: 'x@example.test', email_verified: false });
  assert.equal(callback.statusCode, 403);
  await h.close();
});

test('setup-code attempts are limited per real client IP', async () => {
  const h = await startOidcApp({}, true);
  const attempt = (ip: string, code: string) => h.app.inject({
    method: 'POST', url: '/api/household-setup',
    headers: { origin, 'x-forwarded-for': ip, cookie: 'household_portal_setup=missing' },
    payload: { code, householdName: 'Home' },
  });

  for (let index = 0; index < 5; index += 1) assert.equal((await attempt('203.0.113.1', 'wrong')).statusCode, 403);
  assert.equal((await attempt('203.0.113.1', 'wrong')).statusCode, 429);
  assert.equal((await attempt('203.0.113.1', setupCode)).statusCode, 429);
  assert.equal((await attempt('203.0.113.2', 'wrong')).statusCode, 403);
  await h.close();
});

test('log URLs hide one-time OIDC secrets', () => {
  assert.equal(redactUrl('/auth/callback?code=secret&state=s'), '/auth/callback?[redacted]');
  assert.equal(redactUrl('/auth/login?invite=token'), '/auth/login?[redacted]');
  assert.equal(redactUrl('/api/history?beforeDate=2026-01-01'), '/api/history?beforeDate=2026-01-01');
});
