import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import cookie from '@fastify/cookie';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import * as oidc from 'openid-client';
import { z } from 'zod';

export interface AuthContext {
  householdId: string;
  householdName: string;
  timeZone: string;
  memberId: string;
  displayName: string;
  email: string | null;
  role: 'owner' | 'member';
  csrfToken: string | null;
}

declare module 'fastify' {
  interface FastifyRequest {
    authContext: AuthContext | null;
  }
}

const sessionCookie = 'household_portal_session';
const stateCookie = 'household_portal_oidc_state';
const setupCookie = 'household_portal_setup';
const sessionDurationMs = 1000 * 60 * 60 * 24 * 14;

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function securelyEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

function validateHttpUrl(value: string, label: string, requireHttps: boolean): void {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || (requireHttps && url.protocol !== 'https:')) {
    throw new Error(`${label} must use ${requireHttps ? 'HTTPS' : 'HTTP or HTTPS'}.`);
  }
}

export function createOidcFetch(
  issuerValue: string,
  internalBaseValue: string,
  fetchImplementation: oidc.CustomFetch = (value, options) => {
    const body = options.body instanceof Uint8Array ? Buffer.from(options.body) : options.body;
    return fetch(value, { ...options, body });
  },
): oidc.CustomFetch {
  const issuer = new URL(issuerValue);
  const internalBase = new URL(internalBaseValue);
  return async (value, options) => {
    const requestUrl = new URL(value);
    if (requestUrl.origin !== issuer.origin) {
      return fetchImplementation(value, options);
    }

    requestUrl.protocol = internalBase.protocol;
    requestUrl.host = internalBase.host;
    const headers = new Headers(options.headers);
    headers.set('host', issuer.host);
    headers.set('x-forwarded-host', issuer.host);
    headers.set('x-forwarded-proto', issuer.protocol.slice(0, -1));
    return fetchImplementation(requestUrl.toString(), {
      ...options,
      headers: Object.fromEntries(headers.entries()),
    });
  };
}

export function createOidcDiscoveryOptions(
  issuerValue: string,
  internalBaseUrl: string | undefined,
  allowInsecureHttp: boolean,
): oidc.DiscoveryRequestOptions {
  const issuer = new URL(issuerValue);
  return {
    ...(internalBaseUrl
      ? { [oidc.customFetch]: createOidcFetch(issuerValue, internalBaseUrl) }
      : {}),
    ...(allowInsecureHttp && issuer.protocol === 'http:'
      ? { execute: [oidc.allowInsecureRequests] }
      : {}),
  };
}

function cookieOptions(maxAgeSeconds: number) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax' as const,
    path: '/',
    maxAge: maxAgeSeconds,
  };
}

function isValidTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

async function loadSession(pool: Pool, token: string | undefined): Promise<AuthContext | null> {
  if (!token) return null;
  const result = await pool.query<AuthContext>(
    `SELECT h.id AS "householdId", h.name AS "householdName", h.time_zone AS "timeZone",
            m.id AS "memberId", m.display_name AS "displayName", m.email,
            m.role, s.csrf_token AS "csrfToken"
     FROM portal_sessions s
     JOIN household_members m ON m.id = s.member_id
     JOIN households h ON h.id = m.household_id
     WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [hash(token)],
  );
  return result.rows[0] ?? null;
}

async function loadPendingSetup(
  pool: Pool,
  token: string | undefined,
): Promise<{ displayName: string; email: string } | null> {
  if (!token) return null;
  const result = await pool.query<{ displayName: string; email: string }>(
    `SELECT display_name AS "displayName", email
     FROM oidc_pending_setups
     WHERE token_hash = $1 AND expires_at > now()`,
    [hash(token)],
  );
  return result.rows[0] ?? null;
}

function loginRequiredError(): Error {
  return new Error('Sign in with an invited household account to continue.');
}

class HouseholdSetupError extends Error {
  constructor(readonly statusCode: number, message: string) {
    super(message);
  }
}

export function registerAuth(app: FastifyInstance, pool: Pool): void {
  const authMode = process.env.AUTH_MODE ?? (process.env.NODE_ENV === 'production' ? 'oidc' : 'development');
  const publicBaseUrl = process.env.PUBLIC_BASE_URL;
  const oidcIssuer = process.env.OIDC_ISSUER;
  const oidcClientId = process.env.OIDC_CLIENT_ID;
  const oidcRedirectUri = process.env.OIDC_REDIRECT_URI;
  const setupCodeAttempts = new Map<string, { count: number; resetAt: number }>();
  if (authMode !== 'development' && authMode !== 'oidc') {
    throw new Error('AUTH_MODE must be either "development" or "oidc".');
  }
  if (process.env.NODE_ENV === 'production' && authMode !== 'oidc') {
    throw new Error('Development authentication cannot be enabled in production.');
  }
  if (authMode === 'oidc' && (!publicBaseUrl || !oidcIssuer || !oidcClientId || !oidcRedirectUri)) {
    throw new Error('OIDC mode requires PUBLIC_BASE_URL, OIDC_ISSUER, OIDC_CLIENT_ID, and OIDC_REDIRECT_URI.');
  }
  if (process.env.NODE_ENV === 'production' && authMode === 'oidc' && !process.env.HOUSEHOLD_SETUP_CODE) {
    throw new Error('HOUSEHOLD_SETUP_CODE must be configured for first-household onboarding.');
  }
  if (authMode === 'oidc' && process.env.HOUSEHOLD_SETUP_CODE
    && Buffer.byteLength(process.env.HOUSEHOLD_SETUP_CODE) < 32) {
    throw new Error('HOUSEHOLD_SETUP_CODE must contain at least 32 bytes.');
  }
  if (publicBaseUrl) validateHttpUrl(publicBaseUrl, 'PUBLIC_BASE_URL', process.env.NODE_ENV === 'production');
  if (oidcIssuer) validateHttpUrl(oidcIssuer, 'OIDC_ISSUER', process.env.NODE_ENV === 'production');
  if (oidcRedirectUri) validateHttpUrl(oidcRedirectUri, 'OIDC_REDIRECT_URI', process.env.NODE_ENV === 'production');

  void app.register(cookie);
  app.decorateRequest('authContext', null);

  let configuration: Promise<oidc.Configuration> | null = null;
  const getConfiguration = (): Promise<oidc.Configuration> => {
    if (!configuration) {
      const metadata = process.env.OIDC_CLIENT_SECRET
        ? { client_secret: process.env.OIDC_CLIENT_SECRET }
        : undefined;
      const internalBaseUrl = process.env.OIDC_INTERNAL_BASE_URL;
      const discoveryOptions = createOidcDiscoveryOptions(
        oidcIssuer!,
        internalBaseUrl,
        process.env.NODE_ENV !== 'production',
      );
      configuration = oidc.discovery(new URL(oidcIssuer!), oidcClientId!, metadata, undefined, discoveryOptions);
    }
    return configuration;
  };

  app.addHook('preHandler', async (request, reply) => {
    const path = request.url.split('?', 1)[0];
    if (!request.url.startsWith('/api/') || path === '/api/session'
      || path === '/api/household-setup' || request.method === 'OPTIONS') return;

    if (authMode === 'development') {
      const requestedMemberId = request.headers['x-dev-member-id'];
      const memberId = typeof requestedMemberId === 'string'
        ? requestedMemberId
        : process.env.DEV_MEMBER_ID ?? 'member-one';
      const result = await pool.query<Omit<AuthContext, 'csrfToken'>>(
        `SELECT h.id AS "householdId", h.name AS "householdName", h.time_zone AS "timeZone",
                m.id AS "memberId", m.display_name AS "displayName", m.email, m.role
         FROM household_members m
         JOIN households h ON h.id = m.household_id
         WHERE m.id = $1`,
        [memberId],
      );
      const member = result.rows[0];
      if (!member) return reply.code(503).send({ error: 'The development account is not seeded.' });
      request.authContext = { ...member, csrfToken: null };
      return;
    }

    const context = await loadSession(pool, request.cookies[sessionCookie]);
    if (!context) return reply.code(401).send({ error: 'Sign in to continue.' });
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
      const csrfToken = request.headers['x-csrf-token'];
      if (!context.csrfToken || typeof csrfToken !== 'string' || !securelyEqual(csrfToken, context.csrfToken)) {
        return reply.code(403).send({ error: 'The security token is missing or expired. Refresh and try again.' });
      }
    }
    request.authContext = context;
  });

  void app.get('/api/session', async (request) => {
    if (authMode === 'development') {
      const requestedMemberId = request.headers['x-dev-member-id'];
      const memberId = typeof requestedMemberId === 'string'
        ? requestedMemberId
        : process.env.DEV_MEMBER_ID ?? 'member-one';
      const result = await pool.query(
        `SELECT h.id AS "householdId", h.name AS "householdName", h.time_zone AS "timeZone",
                m.id AS "memberId", m.display_name AS "displayName", m.email, m.role
         FROM household_members m
         JOIN households h ON h.id = m.household_id
         WHERE m.id = $1`,
        [memberId],
      );
      if (!result.rows[0]) {
        return { authenticated: false, error: 'The development account is not seeded.' };
      }
      return { authenticated: true, ...result.rows[0], csrfToken: null, authMode };
    }

    const context = await loadSession(pool, request.cookies[sessionCookie]);
    if (context) return { authenticated: true, ...context, authMode };
    const pendingSetup = await loadPendingSetup(pool, request.cookies[setupCookie]);
    return pendingSetup
      ? {
        authenticated: false,
        authMode,
        setupRequired: true,
        setupDisplayName: pendingSetup.displayName,
        setupEmail: pendingSetup.email,
      }
      : { authenticated: false, authMode, loginUrl: '/auth/login' };
  });

  void app.get('/auth/login', async (request, reply) => {
    if (authMode !== 'oidc') {
      return reply.code(404).send({ error: 'OIDC sign-in is not enabled in development mode.' });
    }
    const query = z.object({ invite: z.string().min(1).optional() }).safeParse(request.query);
    if (!query.success) return reply.code(400).send({ error: 'Invalid invitation link.' });

    let inviteTokenHash: string | null = null;
    if (query.data.invite) {
      inviteTokenHash = hash(query.data.invite);
      const invitation = await pool.query(
        `SELECT 1 FROM household_invitations
         WHERE token_hash = $1 AND accepted_at IS NULL AND expires_at > now()`,
        [inviteTokenHash],
      );
      if (!invitation.rowCount) return reply.code(400).send({ error: 'This invitation has expired or was already used.' });
    }

    const state = randomBytes(32).toString('base64url');
    const nonce = randomBytes(32).toString('base64url');
    const codeVerifier = oidc.randomPKCECodeVerifier();
    const codeChallenge = await oidc.calculatePKCECodeChallenge(codeVerifier);
    await pool.query(
      `INSERT INTO oidc_login_attempts
         (state_hash, nonce, code_verifier, invite_token_hash, expires_at)
       VALUES ($1, $2, $3, $4, now() + interval '10 minutes')`,
      [hash(state), nonce, codeVerifier, inviteTokenHash],
    );
    void reply.setCookie(stateCookie, state, cookieOptions(600));
    const authorizationUrl = oidc.buildAuthorizationUrl(await getConfiguration(), {
      redirect_uri: oidcRedirectUri!,
      response_type: 'code',
      scope: 'openid email profile',
      state,
      nonce,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
    });
    return reply.redirect(authorizationUrl.href);
  });

  void app.get('/auth/callback', async (request, reply) => {
    if (authMode !== 'oidc') return reply.code(404).send({ error: 'OIDC sign-in is not enabled.' });
    const state = request.cookies[stateCookie];
    void reply.clearCookie(stateCookie, { path: '/' });
    if (!state) return reply.code(400).send({ error: 'The sign-in request expired. Please try again.' });

    const attemptResult = await pool.query<{
      nonce: string;
      codeVerifier: string;
      inviteTokenHash: string | null;
    }>(
      `DELETE FROM oidc_login_attempts
       WHERE state_hash = $1 AND expires_at > now()
       RETURNING nonce, code_verifier AS "codeVerifier",
                 invite_token_hash AS "inviteTokenHash"`,
      [hash(state)],
    );
    const attempt = attemptResult.rows[0];
    if (!attempt) return reply.code(400).send({ error: 'The sign-in request expired. Please try again.' });

    const callbackUrl = new URL(request.url, oidcRedirectUri);
    const tokens = await oidc.authorizationCodeGrant(await getConfiguration(), callbackUrl, {
      expectedState: state,
      expectedNonce: attempt.nonce,
      pkceCodeVerifier: attempt.codeVerifier,
    });
    const claims = tokens.claims();
    if (!claims?.sub || claims.email_verified !== true || typeof claims.email !== 'string') {
      return reply.code(403).send({ error: 'The identity provider must return a verified email address.' });
    }

    const issuer = oidcIssuer!;
    const email = claims.email.toLowerCase();
    const displayName = typeof claims.name === 'string' && claims.name.trim()
      ? claims.name.trim().slice(0, 120)
      : email.slice(0, 120);
    const client = await pool.connect();
    let memberId: string | null = null;
    let pendingSetupToken: string | null = null;
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(812337220)');
      const existing = await client.query<{ id: string }>(
        'SELECT id FROM household_members WHERE oidc_issuer = $1 AND oidc_subject = $2',
        [issuer, claims.sub],
      );
      if (existing.rows[0]) {
        memberId = existing.rows[0].id;
      } else if (attempt.inviteTokenHash) {
        const invitationResult = await client.query<{
          householdId: string;
          email: string | null;
        }>(
          `SELECT household_id AS "householdId", email
           FROM household_invitations
           WHERE token_hash = $1 AND accepted_at IS NULL AND expires_at > now()
           FOR UPDATE`,
          [attempt.inviteTokenHash],
        );
        const invitation = invitationResult.rows[0];
        if (!invitation || (invitation.email && invitation.email.toLowerCase() !== email)) {
          throw loginRequiredError();
        }
        memberId = randomUUID();
        await client.query(
          `INSERT INTO household_members
             (id, household_id, display_name, daily_calorie_target, email, oidc_issuer, oidc_subject, role)
           VALUES ($1, $2, $3, 2000, $4, $5, $6, 'member')`,
          [memberId, invitation.householdId, displayName, email, issuer, claims.sub],
        );
        await client.query(
          'UPDATE household_invitations SET accepted_at = now() WHERE token_hash = $1',
          [attempt.inviteTokenHash],
        );
      } else {
        const householdExists = await client.query(
          'SELECT 1 FROM household_members WHERE oidc_issuer IS NOT NULL LIMIT 1',
        );
        if (householdExists.rowCount) throw loginRequiredError();
        await client.query('DELETE FROM oidc_pending_setups WHERE expires_at <= now()');
        pendingSetupToken = randomBytes(32).toString('base64url');
        await client.query(
          `INSERT INTO oidc_pending_setups
             (token_hash, oidc_issuer, oidc_subject, email, display_name, expires_at)
           VALUES ($1, $2, $3, $4, $5, now() + interval '30 minutes')
           ON CONFLICT (oidc_issuer, oidc_subject) DO UPDATE
           SET token_hash = EXCLUDED.token_hash,
               email = EXCLUDED.email,
               display_name = EXCLUDED.display_name,
               expires_at = EXCLUDED.expires_at,
               created_at = now()`,
          [hash(pendingSetupToken), issuer, claims.sub, email, displayName],
        );
      }
      if (memberId) {
        await client.query(
          'DELETE FROM oidc_pending_setups WHERE oidc_issuer = $1 AND oidc_subject = $2',
          [issuer, claims.sub],
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      if (error instanceof Error && error.message === loginRequiredError().message) {
        return reply.code(403).send({ error: error.message });
      }
      throw error;
    } finally {
      client.release();
    }

    if (pendingSetupToken) {
      void reply.clearCookie(sessionCookie, { path: '/' });
      void reply.setCookie(setupCookie, pendingSetupToken, cookieOptions(30 * 60));
      return reply.redirect(new URL('/', publicBaseUrl!).href);
    }

    if (!memberId) throw new Error('OIDC sign-in did not resolve to a household member or setup session.');
    const sessionToken = randomBytes(32).toString('base64url');
    const csrfToken = randomBytes(32).toString('base64url');
    await pool.query(
      `INSERT INTO portal_sessions (token_hash, member_id, csrf_token, expires_at)
       VALUES ($1, $2, $3, now() + interval '14 days')`,
      [hash(sessionToken), memberId, csrfToken],
    );
    void reply.clearCookie(setupCookie, { path: '/' });
    void reply.setCookie(sessionCookie, sessionToken, cookieOptions(sessionDurationMs / 1000));
    return reply.redirect(new URL('/', publicBaseUrl!).href);
  });

  void app.post('/api/household-setup', async (request, reply) => {
    if (authMode !== 'oidc') return reply.code(404).send({ error: 'OIDC household setup is not enabled.' });
    if (request.headers.origin !== new URL(publicBaseUrl!).origin) {
      return reply.code(403).send({ error: 'Household setup must be submitted from this portal.' });
    }

    const parsed = z.object({
      code: z.string().trim().min(1).max(128),
      householdName: z.string().trim().min(1).max(120),
    }).safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Enter a household name and the setup code.' });
    }

    const setupCode = process.env.HOUSEHOLD_SETUP_CODE;
    if (!setupCode) return reply.code(503).send({ error: 'Household setup is not configured.' });

    const now = Date.now();
    const attemptState = setupCodeAttempts.get(request.ip);
    if (attemptState && attemptState.resetAt <= now) setupCodeAttempts.delete(request.ip);
    const currentAttempts = setupCodeAttempts.get(request.ip);
    if (currentAttempts && currentAttempts.count >= 5) {
      return reply.code(429).send({ error: 'Too many setup-code attempts. Wait a few minutes and try again.' });
    }
    if (!currentAttempts && setupCodeAttempts.size >= 1000) {
      const oldestIp = setupCodeAttempts.keys().next().value;
      if (oldestIp) setupCodeAttempts.delete(oldestIp);
    }

    const submittedCodeHash = hash(parsed.data.code);
    const expectedCodeHash = hash(setupCode);
    if (!securelyEqual(submittedCodeHash, expectedCodeHash)) {
      setupCodeAttempts.set(request.ip, {
        count: (currentAttempts?.count ?? 0) + 1,
        resetAt: currentAttempts?.resetAt ?? now + 5 * 60 * 1000,
      });
      return reply.code(403).send({ error: 'The setup code is not valid.' });
    }

    const pendingToken = request.cookies[setupCookie];
    if (!pendingToken) return reply.code(401).send({ error: 'Sign in or create an account before setting up the household.' });

    const timeZone = process.env.HOUSEHOLD_TIME_ZONE ?? 'UTC';
    if (!isValidTimeZone(timeZone)) throw new Error('HOUSEHOLD_TIME_ZONE must be a valid IANA time zone.');
    const client = await pool.connect();
    let memberId: string;
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(812337220)');
      const pendingResult = await client.query<{
        issuer: string;
        subject: string;
        email: string;
        displayName: string;
      }>(
        `SELECT oidc_issuer AS issuer, oidc_subject AS subject, email,
                display_name AS "displayName"
         FROM oidc_pending_setups
         WHERE token_hash = $1 AND expires_at > now()
         FOR UPDATE`,
        [hash(pendingToken)],
      );
      const pending = pendingResult.rows[0];
      if (!pending) {
        throw new HouseholdSetupError(401, 'Your setup session expired. Sign in again to continue.');
      }

      const householdExists = await client.query(
        'SELECT 1 FROM household_members WHERE oidc_issuer IS NOT NULL LIMIT 1',
      );
      if (householdExists.rowCount) {
        throw new HouseholdSetupError(409, 'The household has already been set up. Ask its owner for an invitation.');
      }

      const householdId = randomUUID();
      await client.query(
        'INSERT INTO households (id, name, time_zone) VALUES ($1, $2, $3)',
        [householdId, parsed.data.householdName, timeZone],
      );
      memberId = randomUUID();
      await client.query(
        `INSERT INTO household_members
           (id, household_id, display_name, daily_calorie_target, email, oidc_issuer, oidc_subject, role)
         VALUES ($1, $2, $3, 2000, $4, $5, $6, 'owner')`,
        [memberId, householdId, pending.displayName, pending.email, pending.issuer, pending.subject],
      );
      await client.query('DELETE FROM oidc_pending_setups');
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      if (error instanceof HouseholdSetupError) {
        return reply.code(error.statusCode).send({ error: error.message });
      }
      throw error;
    } finally {
      client.release();
    }

    setupCodeAttempts.delete(request.ip);
    const sessionToken = randomBytes(32).toString('base64url');
    const csrfToken = randomBytes(32).toString('base64url');
    await pool.query(
      `INSERT INTO portal_sessions (token_hash, member_id, csrf_token, expires_at)
       VALUES ($1, $2, $3, now() + interval '14 days')`,
      [hash(sessionToken), memberId, csrfToken],
    );
    void reply.clearCookie(setupCookie, { path: '/' });
    void reply.setCookie(sessionCookie, sessionToken, cookieOptions(sessionDurationMs / 1000));
    return reply.code(201).send({ created: true });
  });

  void app.post('/auth/logout', async (request, reply) => {
    const token = request.cookies[sessionCookie];
    const context = await loadSession(pool, token);
    const csrfToken = request.headers['x-csrf-token'];
    if (context && (!context.csrfToken || typeof csrfToken !== 'string'
      || !securelyEqual(csrfToken, context.csrfToken))) {
      return reply.code(403).send({ error: 'The security token is missing or expired.' });
    }
    if (token) await pool.query('DELETE FROM portal_sessions WHERE token_hash = $1', [hash(token)]);
    void reply.clearCookie(sessionCookie, { path: '/' });
    return reply.code(204).send();
  });

  void app.post('/api/invitations', async (request, reply) => {
    const context = request.authContext;
    if (!context) return reply.code(401).send({ error: 'Sign in to continue.' });
    if (context.role !== 'owner') return reply.code(403).send({ error: 'Only household owners can invite members.' });
    if (authMode !== 'oidc') return reply.code(409).send({ error: 'Invitations require OIDC authentication.' });

    const parsed = z.object({ email: z.string().email().max(254).optional() }).safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Enter a valid email address.' });
    const token = randomBytes(32).toString('base64url');
    await pool.query(
      `INSERT INTO household_invitations
         (token_hash, household_id, created_by_member_id, email, expires_at)
       VALUES ($1, $2, $3, $4, now() + interval '7 days')`,
      [hash(token), context.householdId, context.memberId, parsed.data.email?.toLowerCase() ?? null],
    );
    const inviteUrl = new URL('/auth/login', publicBaseUrl!);
    inviteUrl.searchParams.set('invite', token);
    return reply.code(201).send({ inviteUrl: inviteUrl.href });
  });
}
