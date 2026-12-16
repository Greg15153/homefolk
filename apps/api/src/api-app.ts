import Fastify, { type FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { registerAuth } from './auth.js';
import { registerBootstrapRoutes } from './api-routes/bootstrap.js';
import { registerHouseholdRoutes } from './api-routes/household.js';
import { registerMealRoutes } from './api-routes/meals.js';
import { registerRealtimeRoutes } from './api-routes/realtime.js';
import { registerWorkoutRoutes } from './api-routes/workouts.js';
import { HouseholdEventHub } from './realtime.js';

export function createApi(pool: Pool, eventHub = new HouseholdEventHub()): FastifyInstance {
  const app = Fastify({ logger: true });
  registerAuth(app, pool);
  registerRealtimeRoutes(app, eventHub);

  app.get('/health', async (_request, reply) => {
    await pool.query('SELECT 1');
    return reply.send({ status: 'ok' });
  });

  app.addHook('onResponse', (request, reply, done) => {
    const method = request.method.toUpperCase();
    if (request.url.startsWith('/api/')
      && !['GET', 'HEAD', 'OPTIONS'].includes(method)
      && reply.statusCode >= 200
      && reply.statusCode < 300
      && request.authContext) {
      const clientId = request.headers['x-household-client-id'];
      eventHub.publish(
        request.authContext.householdId,
        typeof clientId === 'string' ? clientId : null,
      );
    }
    done();
  });
  app.addHook('onClose', async () => eventHub.close());

  registerBootstrapRoutes(app, pool);
  registerHouseholdRoutes(app, pool);
  registerWorkoutRoutes(app, pool);
  registerMealRoutes(app, pool);

  return app;
}
