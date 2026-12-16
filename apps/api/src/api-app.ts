import { resolve } from 'node:path';
import helmet from '@fastify/helmet';
import Fastify, { type FastifyInstance, type FastifyRequest, type FastifyServerOptions } from 'fastify';
import { registerHouseholdRoutes } from './api-routes/household.js';
import { registerMealRoutes } from './api-routes/meals.js';
import { registerMemberRoutes } from './api-routes/members.js';
import { registerRealtimeRoutes } from './api-routes/realtime.js';
import { registerReminderRoutes } from './api-routes/reminders.js';
import { registerWorkoutRoutes } from './api-routes/workouts.js';
import { registerAuth } from './auth.js';
import { parseTrustProxy, resolveAuthMode, type TrustProxy } from './config.js';
import { get, type Db } from './db.js';
import { startMaintenance } from './maintenance.js';
import { HouseholdEventHub } from './realtime.js';
import {
  createWebPushSender,
  ensureVapidKeys,
  startReminderScheduler,
  vapidSubject,
  type PushSender,
} from './reminders.js';
import { deriveScopes } from './scopes.js';
import { registerWebApp } from './static.js';

export interface ApiOptions {
  eventHub?: HouseholdEventHub;
  logger?: boolean;
  trustProxy?: TrustProxy;
  webDist?: string;
  maintenance?: boolean;
  reminders?: ReminderOptions;
}

export interface ReminderOptions {
  /** Turns push reminders on (VAPID keys, test endpoint, scheduler). Off unless requested. */
  enabled?: boolean;
  /** Replaces the web-push sender, e.g. in tests. */
  sender?: PushSender;
  /** Set to false to skip the background timer (tests drive `runReminderTick` themselves). */
  schedule?: boolean;
  now?: () => Date;
  intervalMs?: number;
}

const contentSecurityPolicy = {
  useDefaults: false,
  directives: {
    'default-src': ["'self'"],
    'img-src': ["'self'", 'data:', 'https:', 'http:'],
    'style-src': ["'self'", "'unsafe-inline'"],
    'script-src': ["'self'"],
    'connect-src': ["'self'"],
    'frame-ancestors': ["'none'"],
    'base-uri': ["'none'"],
    'form-action': ["'self'"],
  },
};

// OIDC callback and invitation URLs carry one-time secrets in their query strings.
export function redactUrl(url: string): string {
  const [path = '', query] = url.split('?', 2);
  return query !== undefined && path.startsWith('/auth/') ? `${path}?[redacted]` : url;
}

const mutatingMethods = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export async function createApi(db: Db, options: ApiOptions = {}): Promise<FastifyInstance> {
  const eventHub = options.eventHub ?? new HouseholdEventHub();
  const production = process.env.NODE_ENV === 'production';
  const serverOptions: FastifyServerOptions = {
    logger: options.logger === false
      ? false
      : {
        serializers: {
          req: (request: FastifyRequest) => ({
            method: request.method,
            url: redactUrl(request.url),
            host: request.host,
            remoteAddress: request.ip,
          }),
        },
      },
    trustProxy: options.trustProxy ?? parseTrustProxy(process.env.TRUST_PROXY),
    bodyLimit: 1_500_000,
  };
  const app: FastifyInstance = Fastify(serverOptions);

  await app.register(helmet, {
    contentSecurityPolicy,
    strictTransportSecurity: production && resolveAuthMode(process.env) !== 'local' ? { maxAge: 15_552_000, includeSubDomains: true } : false,
    crossOriginEmbedderPolicy: false,
    ...(resolveAuthMode(process.env) === 'local' ? { crossOriginOpenerPolicy: false, originAgentCluster: false } : {}),
  });

  app.setErrorHandler((error, request, reply) => {
    const { statusCode, message } = error as { statusCode?: number; message?: string };
    if (typeof statusCode === 'number' && statusCode >= 400 && statusCode < 500) {
      return reply.code(statusCode).send({ error: message ?? 'The request could not be completed.' });
    }
    request.log.error({ err: error }, 'Unhandled request error.');
    return reply.code(500).send({ error: 'Something went wrong. Please try again.' });
  });

  const { authMode, publicBaseUrl } = await registerAuth(app, db, {
    onMembersChanged: (householdId) => eventHub.publish(householdId, null, ['members', 'invitations']),
  });
  registerRealtimeRoutes(app, eventHub);

  app.get('/health', async (_request, reply) => {
    try {
      get(db, 'SELECT 1 AS ok');
      return reply.send({ status: 'ok' });
    } catch {
      return reply.code(503).send({ status: 'unavailable' });
    }
  });

  app.addHook('onSend', async (request, reply, payload) => {
    if (request.url.startsWith('/api/') && !reply.hasHeader('cache-control')) {
      void reply.header('cache-control', 'no-store');
    }
    return payload;
  });

  app.addHook('onResponse', (request, reply, done) => {
    if (request.url.startsWith('/api/')
      && mutatingMethods.has(request.method.toUpperCase())
      && reply.statusCode >= 200
      && reply.statusCode < 300
      && request.authContext) {
      const scopes = deriveScopes(request.method, request.url);
      if (scopes.length > 0) {
        const clientId = request.headers['x-household-client-id'];
        eventHub.publish(
          request.authContext.householdId,
          typeof clientId === 'string' ? clientId : null,
          scopes,
        );
      }
    }
    done();
  });
  app.addHook('onClose', async () => eventHub.close());

  if (options.maintenance) {
    const stopMaintenance = startMaintenance(db, app.log);
    app.addHook('onClose', async () => stopMaintenance());
  }

  const reminders = options.reminders;
  const now = reminders?.now ?? (() => new Date());
  let publicKey: string | null = null;
  let sender: PushSender | null = null;
  if (reminders?.enabled) {
    const keys = ensureVapidKeys(db);
    publicKey = keys.publicKey;
    sender = reminders.sender ?? createWebPushSender(keys, vapidSubject());
    if (reminders.schedule !== false) {
      const scheduler = startReminderScheduler(db, sender, app.log, {
        now,
        ...(reminders.intervalMs === undefined ? {} : { intervalMs: reminders.intervalMs }),
      });
      app.addHook('onClose', async () => scheduler.stop());
    }
  }

  registerMemberRoutes(app, db, eventHub, { authMode, publicBaseUrl });
  registerHouseholdRoutes(app, db);
  registerWorkoutRoutes(app, db);
  registerMealRoutes(app, db);
  registerReminderRoutes(app, db, { publicKey, sender, now });

  await registerWebApp(app, options.webDist ?? resolve(process.env.WEB_DIST || './public'));
  return app;
}
