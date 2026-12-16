import { randomUUID } from 'node:crypto';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import * as oidc from 'openid-client';
import { z } from 'zod';
import { resolveAuthMode, type AuthMode } from './config.js';
import { isValidTimeZone, type AuthContext } from './context.js';
import { all, get, isoAfter, nowIso, run, transaction, type Db } from './db.js';
import { HttpError } from './errors.js';
import { createLocalMember, duplicateNameMessage, isDisplayNameTaken } from './household.js';
import { localSetupInput, localSignInInput, localSignUpInput, setupInput } from './schemas.js';
import { hashToken, newToken, securelyEqual } from './tokens.js';

export type { AuthContext } from './context.js';

export const sessionCookie = 'household_portal_session';
const stateCookie = 'household_portal_oidc_state';
const setupCookie = 'household_portal_setup';
const sessionDurationMs = 1000 * 60 * 60 * 24 * 14;
const localSessionDurationMs = 1000 * 60 * 60 * 24 * 180;
const loginAttemptDurationMs = 1000 * 60 * 10;
const pendingSetupDurationMs = 1000 * 60 * 30;
const setupAttemptLimit = 5;
const setupAttemptWindowMs = 5 * 60 * 1000;

export interface AuthOptions {
  onMembersChanged?: (householdId: string) => void;
}

export interface AuthSetup {
  authMode: AuthMode;
  publicBaseUrl: string | undefined;
}

function validateHttpUrl(value: string, label: string, requireHttps: boolean): void {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || (requireHttps && url.protocol !== 'https:')) {
    throw new Error(`${label} must use ${requireHttps ? 'HTTPS' : 'HTTP or HTTPS'}.`);
  }
}

export function createOidcDiscoveryOptions(
  issuerValue: string,
  allowInsecureHttp: boolean,
): oidc.DiscoveryRequestOptions {
  const issuer = new URL(issuerValue);
  return allowInsecureHttp && issuer.protocol === 'http:'
    ? { execute: [oidc.allowInsecureRequests] }
    : {};
}

function cookieOptions(maxAgeSeconds: number, secure: boolean) {
  return {
    httpOnly: true,
    secure,
    sameSite: 'lax' as const,
    path: '/',
    maxAge: maxAgeSeconds,
  };
}

function loadSession(db: Db, token: string | undefined): AuthContext | null {
  if (!token) return null;
  return get<AuthContext>(
    db,
    `SELECT h.id AS householdId, h.name AS householdName, h.time_zone AS timeZone,
            m.id AS memberId, m.display_name AS displayName, m.email,
            m.role, s.csrf_token AS csrfToken
     FROM portal_sessions s
     JOIN household_members m ON m.id = s.member_id
     JOIN households h ON h.id = m.household_id
     WHERE s.token_hash = ? AND s.expires_at > ?`,
    hashToken(token),
    nowIso(),
  ) ?? null;
}

function loadDevelopmentMember(db: Db, memberId: string): Omit<AuthContext, 'csrfToken'> | null {
  return get<Omit<AuthContext, 'csrfToken'>>(
    db,
    `SELECT h.id AS householdId, h.name AS householdName, h.time_zone AS timeZone,
            m.id AS memberId, m.display_name AS displayName, m.email, m.role
     FROM household_members m
     JOIN households h ON h.id = m.household_id
     WHERE m.id = ?`,
    memberId,
  ) ?? null;
}

function requestedDevelopmentMemberId(request: FastifyRequest): string {
  const requested = request.headers['x-dev-member-id'];
  return typeof requested === 'string' ? requested : process.env.DEV_MEMBER_ID ?? 'member-one';
}

function loadPendingSetup(db: Db, token: string | undefined): { displayName: string; email: string } | null {
  if (!token) return null;
  return get<{ displayName: string; email: string }>(
    db,
    `SELECT display_name AS displayName, email
     FROM oidc_pending_setups
     WHERE token_hash = ? AND expires_at > ?`,
    hashToken(token),
    nowIso(),
  ) ?? null;
}

function hasHouseholdOwner(db: Db): boolean {
  return get(db, 'SELECT 1 AS found FROM household_members WHERE oidc_issuer IS NOT NULL LIMIT 1') !== undefined;
}

interface SessionSettings {
  lifetimeMs: number;
  secureCookies: boolean;
}

function startSession(db: Db, reply: FastifyReply, memberId: string, settings: SessionSettings): void {
  const sessionToken = newToken();
  run(
    db,
    'INSERT INTO portal_sessions (token_hash, member_id, csrf_token, expires_at) VALUES (?, ?, ?, ?)',
    hashToken(sessionToken),
    memberId,
    newToken(),
    isoAfter(settings.lifetimeMs),
  );
  void reply.clearCookie(setupCookie, { path: '/' });
  void reply.setCookie(sessionCookie, sessionToken, cookieOptions(settings.lifetimeMs / 1000, settings.secureCookies));
}

function isSameOrigin(request: FastifyRequest): boolean {
  const origin = request.headers.origin;
  if (origin === undefined) return true;
  try {
    return new URL(origin).host === request.headers.host;
  } catch {
    return false;
  }
}

function verifyCsrf(context: AuthContext, request: FastifyRequest): boolean {
  const csrfToken = request.headers['x-csrf-token'];
  return Boolean(context.csrfToken) && typeof csrfToken === 'string' && securelyEqual(csrfToken, context.csrfToken!);
}

const authRateLimit = { rateLimit: { max: 20, timeWindow: '1 minute' } };
const localRateLimit = { rateLimit: { max: 30, timeWindow: '1 minute' } };

export async function registerAuth(
  app: FastifyInstance,
  db: Db,
  options: AuthOptions = {},
): Promise<AuthSetup> {
  const authMode = resolveAuthMode(process.env);
  const production = process.env.NODE_ENV === 'production';
  const publicBaseUrl = process.env.PUBLIC_BASE_URL;
  const oidcIssuer = process.env.OIDC_ISSUER;
  const oidcClientId = process.env.OIDC_CLIENT_ID;
  const oidcRedirectUri = process.env.OIDC_REDIRECT_URI;
  const setupCode = process.env.HOUSEHOLD_SETUP_CODE;
  const householdTimeZone = process.env.HOUSEHOLD_TIME_ZONE ?? 'UTC';
  const setupCodeAttempts = new Map<string, { count: number; resetAt: number }>();

  if (authMode === 'oidc' && (!publicBaseUrl || !oidcIssuer || !oidcClientId || !oidcRedirectUri)) {
    throw new Error('OIDC mode requires PUBLIC_BASE_URL, OIDC_ISSUER, OIDC_CLIENT_ID, and OIDC_REDIRECT_URI.');
  }
  if (production && authMode === 'oidc' && !setupCode) {
    throw new Error('HOUSEHOLD_SETUP_CODE must be configured for first-household onboarding.');
  }
  if (authMode === 'oidc' && setupCode && Buffer.byteLength(setupCode) < 32) {
    throw new Error('HOUSEHOLD_SETUP_CODE must contain at least 32 bytes.');
  }
  if ((authMode === 'oidc' || authMode === 'local') && !isValidTimeZone(householdTimeZone)) {
    throw new Error('HOUSEHOLD_TIME_ZONE must be a valid IANA time zone.');
  }
  if (authMode === 'oidc') {
    if (publicBaseUrl) validateHttpUrl(publicBaseUrl, 'PUBLIC_BASE_URL', production);
    if (oidcIssuer) validateHttpUrl(oidcIssuer, 'OIDC_ISSUER', production);
    if (oidcRedirectUri) validateHttpUrl(oidcRedirectUri, 'OIDC_REDIRECT_URI', production);
  }
  const sessionSettings: SessionSettings = {
    lifetimeMs: authMode === 'local' ? localSessionDurationMs : sessionDurationMs,
    get secureCookies() {
      return authMode === 'oidc' && process.env.NODE_ENV === 'production';
    },
  };

  await app.register(cookie);
  await app.register(rateLimit, { global: false });
  app.decorateRequest('authContext', null);

  let configuration: Promise<oidc.Configuration> | null = null;
  const getConfiguration = (): Promise<oidc.Configuration> => {
    if (!configuration) {
      const metadata = process.env.OIDC_CLIENT_SECRET
        ? { client_secret: process.env.OIDC_CLIENT_SECRET }
        : undefined;
      const discovery = oidc.discovery(
        new URL(oidcIssuer!),
        oidcClientId!,
        metadata,
        undefined,
        createOidcDiscoveryOptions(oidcIssuer!, !production),
      );
      configuration = discovery;
      discovery.catch(() => {
        if (configuration === discovery) configuration = null;
      });
    }
    return configuration;
  };

  app.addHook('preHandler', async (request, reply) => {
    const path = request.url.split('?', 1)[0];
    if (!request.url.startsWith('/api/') || path === '/api/session'
      || path === '/api/household-setup' || path?.startsWith('/api/local/') || request.method === 'OPTIONS') return;

    if (authMode === 'development') {
      const member = loadDevelopmentMember(db, requestedDevelopmentMemberId(request));
      if (!member) return reply.code(503).send({ error: 'The development account is not seeded.' });
      request.authContext = { ...member, csrfToken: null };
      return;
    }

    const context = loadSession(db, request.cookies[sessionCookie]);
    if (!context) return reply.code(401).send({ error: 'Sign in to continue.' });
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method) && !verifyCsrf(context, request)) {
      return reply.code(403).send({ error: 'The security token is missing or expired. Refresh and try again.' });
    }
    request.authContext = context;
  });

  app.get('/api/session', async (request) => {
    if (authMode === 'development') {
      const member = loadDevelopmentMember(db, requestedDevelopmentMemberId(request));
      if (!member) return { authenticated: false, error: 'The development account is not seeded.' };
      return { authenticated: true, ...member, csrfToken: null, authMode };
    }

    const context = loadSession(db, request.cookies[sessionCookie]);
    if (context) return { authenticated: true, ...context, authMode };
    if (authMode === 'local') {
      const setupRequired = get(db, 'SELECT 1 AS found FROM households LIMIT 1') === undefined;
      return {
        authenticated: false,
        authMode,
        setupRequired,
        members: setupRequired ? [] : all<{ id: string; displayName: string }>(
          db,
          'SELECT id, display_name AS displayName FROM household_members ORDER BY display_name COLLATE NOCASE, id',
        ),
        defaultTimeZone: householdTimeZone,
      };
    }
    const pendingSetup = loadPendingSetup(db, request.cookies[setupCookie]);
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

  app.get('/auth/login', { config: authRateLimit }, async (request, reply) => {
    if (authMode !== 'oidc') {
      return reply.code(404).send({ error: 'OIDC sign-in is not enabled in development mode.' });
    }
    const query = z.object({ invite: z.string().min(1).optional() }).safeParse(request.query);
    if (!query.success) return reply.code(400).send({ error: 'Invalid invitation link.' });

    let inviteTokenHash: string | null = null;
    if (query.data.invite) {
      inviteTokenHash = hashToken(query.data.invite);
      const invitation = get(
        db,
        `SELECT 1 AS found FROM household_invitations
         WHERE token_hash = ? AND accepted_at IS NULL AND expires_at > ?`,
        inviteTokenHash,
        nowIso(),
      );
      if (!invitation) return reply.code(400).send({ error: 'This invitation has expired or was already used.' });
    }

    const state = newToken();
    const nonce = newToken();
    const codeVerifier = oidc.randomPKCECodeVerifier();
    const codeChallenge = await oidc.calculatePKCECodeChallenge(codeVerifier);
    const authorizationConfiguration = await getConfiguration();
    run(
      db,
      `INSERT INTO oidc_login_attempts (state_hash, nonce, code_verifier, invite_token_hash, expires_at)
       VALUES (?, ?, ?, ?, ?)`,
      hashToken(state),
      nonce,
      codeVerifier,
      inviteTokenHash,
      isoAfter(loginAttemptDurationMs),
    );
    void reply.setCookie(stateCookie, state, cookieOptions(600, sessionSettings.secureCookies));
    const authorizationUrl = oidc.buildAuthorizationUrl(authorizationConfiguration, {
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

  app.get('/auth/callback', { config: authRateLimit }, async (request, reply) => {
    if (authMode !== 'oidc') return reply.code(404).send({ error: 'OIDC sign-in is not enabled.' });
    const state = request.cookies[stateCookie];
    void reply.clearCookie(stateCookie, { path: '/' });
    if (!state) return reply.code(400).send({ error: 'The sign-in request expired. Please try again.' });

    const attempt = get<{ nonce: string; codeVerifier: string; inviteTokenHash: string | null }>(
      db,
      `DELETE FROM oidc_login_attempts
       WHERE state_hash = ? AND expires_at > ?
       RETURNING nonce, code_verifier AS codeVerifier, invite_token_hash AS inviteTokenHash`,
      hashToken(state),
      nowIso(),
    );
    if (!attempt) return reply.code(400).send({ error: 'The sign-in request expired. Please try again.' });

    let claims: oidc.IDToken | undefined;
    try {
      const tokens = await oidc.authorizationCodeGrant(
        await getConfiguration(),
        new URL(request.url, oidcRedirectUri),
        { expectedState: state, expectedNonce: attempt.nonce, pkceCodeVerifier: attempt.codeVerifier },
      );
      claims = tokens.claims();
    } catch (error) {
      request.log.warn(
        { errorName: error instanceof Error ? error.name : 'unknown', errorCode: (error as { code?: unknown }).code },
        'OIDC callback failed.',
      );
      return reply.code(400).send({ error: 'Sign-in could not be completed. Please try again.' });
    }
    if (!claims?.sub || claims.email_verified !== true || typeof claims.email !== 'string') {
      return reply.code(403).send({ error: 'The identity provider must return a verified email address.' });
    }

    const issuer = oidcIssuer!;
    const subject = claims.sub;
    const email = claims.email.toLowerCase();
    const displayName = typeof claims.name === 'string' && claims.name.trim()
      ? claims.name.trim().slice(0, 120)
      : email.slice(0, 120);

    const outcome = transaction(db, () => {
      const existing = get<{ id: string }>(
        db,
        'SELECT id FROM household_members WHERE oidc_issuer = ? AND oidc_subject = ?',
        issuer,
        subject,
      );
      let memberId: string | null = existing?.id ?? null;
      let pendingSetupToken: string | null = null;
      let joinedHouseholdId: string | null = null;

      if (!memberId && attempt.inviteTokenHash) {
        const invitation = get<{ householdId: string; email: string | null }>(
          db,
          `SELECT household_id AS householdId, email
           FROM household_invitations
           WHERE token_hash = ? AND accepted_at IS NULL AND expires_at > ?`,
          attempt.inviteTokenHash,
          nowIso(),
        );
        if (!invitation || (invitation.email && invitation.email.toLowerCase() !== email)) {
          throw new HttpError(403, 'Sign in with an invited household account to continue.');
        }
        memberId = randomUUID();
        run(
          db,
          `INSERT INTO household_members
             (id, household_id, display_name, daily_calorie_target, email, oidc_issuer, oidc_subject, role)
           VALUES (?, ?, ?, 2000, ?, ?, ?, 'member')`,
          memberId,
          invitation.householdId,
          displayName,
          email,
          issuer,
          subject,
        );
        run(
          db,
          'UPDATE household_invitations SET accepted_at = ? WHERE token_hash = ?',
          nowIso(),
          attempt.inviteTokenHash,
        );
        joinedHouseholdId = invitation.householdId;
      } else if (!memberId) {
        if (hasHouseholdOwner(db)) {
          throw new HttpError(403, 'Sign in with an invited household account to continue.');
        }
        run(db, 'DELETE FROM oidc_pending_setups WHERE expires_at <= ?', nowIso());
        pendingSetupToken = newToken();
        run(
          db,
          `INSERT INTO oidc_pending_setups
             (token_hash, oidc_issuer, oidc_subject, email, display_name, expires_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (oidc_issuer, oidc_subject) DO UPDATE
           SET token_hash = excluded.token_hash,
               email = excluded.email,
               display_name = excluded.display_name,
               expires_at = excluded.expires_at,
               created_at = ?`,
          hashToken(pendingSetupToken),
          issuer,
          subject,
          email,
          displayName,
          isoAfter(pendingSetupDurationMs),
          nowIso(),
        );
      }
      if (memberId) {
        run(db, 'DELETE FROM oidc_pending_setups WHERE oidc_issuer = ? AND oidc_subject = ?', issuer, subject);
      }
      return { memberId, pendingSetupToken, joinedHouseholdId };
    });

    if (outcome.joinedHouseholdId) options.onMembersChanged?.(outcome.joinedHouseholdId);

    if (outcome.pendingSetupToken) {
      void reply.clearCookie(sessionCookie, { path: '/' });
      void reply.setCookie(setupCookie, outcome.pendingSetupToken, cookieOptions(pendingSetupDurationMs / 1000, sessionSettings.secureCookies));
      return reply.redirect(new URL('/', publicBaseUrl!).href);
    }

    if (!outcome.memberId) throw new Error('OIDC sign-in did not resolve to a household member or setup session.');
    startSession(db, reply, outcome.memberId, sessionSettings);
    return reply.redirect(new URL('/', publicBaseUrl!).href);
  });

  app.post('/api/household-setup', async (request, reply) => {
    if (authMode !== 'oidc') return reply.code(404).send({ error: 'OIDC household setup is not enabled.' });
    if (request.headers.origin !== new URL(publicBaseUrl!).origin) {
      return reply.code(403).send({ error: 'Household setup must be submitted from this portal.' });
    }

    const parsed = setupInput.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Enter a household name and the setup code.' });
    }
    if (!setupCode) return reply.code(503).send({ error: 'Household setup is not configured.' });

    const now = Date.now();
    const attemptState = setupCodeAttempts.get(request.ip);
    if (attemptState && attemptState.resetAt <= now) setupCodeAttempts.delete(request.ip);
    const currentAttempts = setupCodeAttempts.get(request.ip);
    if (currentAttempts && currentAttempts.count >= setupAttemptLimit) {
      return reply.code(429).send({ error: 'Too many setup-code attempts. Wait a few minutes and try again.' });
    }
    if (!currentAttempts && setupCodeAttempts.size >= 1000) {
      const oldestIp = setupCodeAttempts.keys().next().value;
      if (oldestIp) setupCodeAttempts.delete(oldestIp);
    }

    if (!securelyEqual(hashToken(parsed.data.code), hashToken(setupCode))) {
      setupCodeAttempts.set(request.ip, {
        count: (currentAttempts?.count ?? 0) + 1,
        resetAt: currentAttempts?.resetAt ?? now + setupAttemptWindowMs,
      });
      return reply.code(403).send({ error: 'The setup code is not valid.' });
    }

    const pendingToken = request.cookies[setupCookie];
    if (!pendingToken) {
      return reply.code(401).send({ error: 'Sign in or create an account before setting up the household.' });
    }

    const memberId = transaction(db, () => {
      const pending = get<{ issuer: string; subject: string; email: string; displayName: string }>(
        db,
        `SELECT oidc_issuer AS issuer, oidc_subject AS subject, email, display_name AS displayName
         FROM oidc_pending_setups
         WHERE token_hash = ? AND expires_at > ?`,
        hashToken(pendingToken),
        nowIso(),
      );
      if (!pending) throw new HttpError(401, 'Your setup session expired. Sign in again to continue.');
      if (hasHouseholdOwner(db)) {
        throw new HttpError(409, 'The household has already been set up. Ask its owner for an invitation.');
      }

      const householdId = randomUUID();
      run(
        db,
        'INSERT INTO households (id, name, time_zone) VALUES (?, ?, ?)',
        householdId,
        parsed.data.householdName,
        householdTimeZone,
      );
      const newMemberId = randomUUID();
      run(
        db,
        `INSERT INTO household_members
           (id, household_id, display_name, daily_calorie_target, email, oidc_issuer, oidc_subject, role)
         VALUES (?, ?, ?, 2000, ?, ?, ?, 'owner')`,
        newMemberId,
        householdId,
        pending.displayName,
        pending.email,
        pending.issuer,
        pending.subject,
      );
      run(db, 'DELETE FROM oidc_pending_setups');
      return newMemberId;
    });

    setupCodeAttempts.delete(request.ip);
    startSession(db, reply, memberId, sessionSettings);
    return reply.code(201).send({ created: true });
  });

  const replaceSession = (request: FastifyRequest, reply: FastifyReply, memberId: string): void => {
    const previous = request.cookies[sessionCookie];
    if (previous) run(db, 'DELETE FROM portal_sessions WHERE token_hash = ?', hashToken(previous));
    startSession(db, reply, memberId, sessionSettings);
  };

  const localOnly = (request: FastifyRequest, reply: FastifyReply): boolean => {
    if (authMode !== 'local') {
      void reply.code(404).send({ error: 'Local household sign-in is not enabled.' });
      return false;
    }
    if (!isSameOrigin(request)) {
      void reply.code(403).send({ error: 'This request must be sent from the portal itself.' });
      return false;
    }
    return true;
  };

  app.post('/api/local/setup', { config: localRateLimit }, async (request, reply) => {
    if (!localOnly(request, reply)) return reply;
    const parsed = localSetupInput.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Enter a household name and your name.' });
    }
    const timeZone = parsed.data.timeZone ?? householdTimeZone;
    if (!isValidTimeZone(timeZone)) {
      return reply.code(400).send({ error: 'Choose a valid IANA time zone, such as America/New_York.' });
    }
    const memberId = transaction(db, () => {
      if (get(db, 'SELECT 1 AS found FROM households LIMIT 1') !== undefined) {
        throw new HttpError(409, 'The household has already been set up. Choose your name from the list.');
      }
      const householdId = randomUUID();
      run(db, 'INSERT INTO households (id, name, time_zone) VALUES (?, ?, ?)', householdId, parsed.data.householdName, timeZone);
      return createLocalMember(db, householdId, parsed.data.displayName);
    });
    replaceSession(request, reply, memberId);
    return reply.code(201).send({ memberId });
  });

  app.post('/api/local/sign-in', { config: localRateLimit }, async (request, reply) => {
    if (!localOnly(request, reply)) return reply;
    const parsed = localSignInInput.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Choose who you are.' });
    const member = get<{ id: string }>(db, 'SELECT id FROM household_members WHERE id = ?', parsed.data.memberId);
    if (!member) return reply.code(404).send({ error: 'That household member was not found.' });
    replaceSession(request, reply, member.id);
    return reply.code(204).send();
  });

  app.post('/api/local/sign-up', { config: localRateLimit }, async (request, reply) => {
    if (!localOnly(request, reply)) return reply;
    const parsed = localSignUpInput.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Enter your name.' });
    }
    const { memberId, householdId } = transaction(db, () => {
      const household = get<{ id: string }>(db, 'SELECT id FROM households ORDER BY rowid LIMIT 1');
      if (!household) throw new HttpError(409, 'Set up the household first.');
      if (isDisplayNameTaken(db, household.id, parsed.data.displayName)) throw new HttpError(409, duplicateNameMessage);
      return { memberId: createLocalMember(db, household.id, parsed.data.displayName), householdId: household.id };
    });
    replaceSession(request, reply, memberId);
    options.onMembersChanged?.(householdId);
    return reply.code(201).send({ memberId });
  });

  app.post('/auth/logout', async (request, reply) => {
    const token = request.cookies[sessionCookie];
    const context = loadSession(db, token);
    if (context && !verifyCsrf(context, request)) {
      return reply.code(403).send({ error: 'The security token is missing or expired.' });
    }
    if (token) run(db, 'DELETE FROM portal_sessions WHERE token_hash = ?', hashToken(token));
    void reply.clearCookie(sessionCookie, { path: '/' });
    return reply.code(204).send();
  });

  app.post('/auth/logout-all', async (request, reply) => {
    if (authMode === 'development') return reply.code(204).send();
    const context = loadSession(db, request.cookies[sessionCookie]);
    if (!context) return reply.code(401).send({ error: 'Sign in to continue.' });
    if (!verifyCsrf(context, request)) {
      return reply.code(403).send({ error: 'The security token is missing or expired.' });
    }
    run(db, 'DELETE FROM portal_sessions WHERE member_id = ?', context.memberId);
    void reply.clearCookie(sessionCookie, { path: '/' });
    return reply.code(204).send();
  });

  return { authMode, publicBaseUrl };
}
