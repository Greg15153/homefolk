import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { HouseholdEventHub } from '../realtime.js';

const eventQuery = z.object({
  clientId: z.string().uuid().optional(),
});

export function registerRealtimeRoutes(app: FastifyInstance, eventHub: HouseholdEventHub): void {
  app.get('/api/events', async (request, reply) => {
    if (!request.authContext) return reply.code(401).send({ error: 'Sign in to continue.' });
    const query = eventQuery.safeParse(request.query);
    if (!query.success) return reply.code(400).send({ error: 'Invalid event stream request.' });

    const response = reply.raw;
    await reply.hijack();
    response.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    response.write('retry: 5000\n\n');

    const unsubscribe = eventHub.subscribe(
      request.authContext.householdId,
      request.authContext.memberId,
      request.authContext.displayName,
      query.data.clientId ?? null,
      response,
    );
    const heartbeat = setInterval(() => {
      if (!response.destroyed && !response.writableEnded) response.write(': heartbeat\n\n');
    }, 15_000);
    heartbeat.unref();

    const cleanup = (): void => {
      clearInterval(heartbeat);
      unsubscribe();
    };
    response.once('close', cleanup);
    response.once('error', cleanup);
  });
}
