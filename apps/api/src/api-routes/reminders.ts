import type { FastifyInstance } from 'fastify';
import { requireAuth } from '../context.js';
import { get, type Db } from '../db.js';
import { HttpError } from '../errors.js';
import {
  deleteDevice,
  deliverToMember,
  listDevices,
  loadReminderSettings,
  maxPauseDays,
  reminderUrl,
  saveReminderSettings,
  upsertDevice,
  type PushSender,
} from '../reminders.js';
import { idParams, pushDeviceInput, reminderSettingsInput } from '../schemas.js';

export interface ReminderRouteOptions {
  publicKey: string | null;
  sender: PushSender | null;
  now: () => Date;
}

const testRateLimit = { rateLimit: { max: 5, timeWindow: '1 minute' } };
const maxPauseMs = maxPauseDays * 24 * 60 * 60 * 1000;

export function registerReminderRoutes(app: FastifyInstance, db: Db, options: ReminderRouteOptions): void {
  const pushAvailable = options.publicKey !== null && options.sender !== null;

  app.get('/api/reminders', async (request) => {
    const { memberId, timeZone } = requireAuth(request);
    return {
      pushAvailable,
      publicKey: pushAvailable ? options.publicKey : null,
      timeZone,
      settings: loadReminderSettings(db, memberId, options.now()),
      devices: listDevices(db, memberId),
    };
  });

  app.put('/api/reminders', async (request, reply) => {
    const { memberId } = requireAuth(request);
    const parsed = reminderSettingsInput.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid reminder settings.' });
    }
    const now = options.now();
    const { enabled, pausedUntil, rules } = parsed.data;
    let pausedUntilIso: string | null = null;
    if (pausedUntil !== null) {
      const pausedAt = new Date(pausedUntil);
      if (pausedAt.getTime() <= now.getTime()) throw new HttpError(400, 'Pause time must be in the future.');
      if (pausedAt.getTime() > now.getTime() + maxPauseMs) {
        throw new HttpError(400, `Reminders can be paused for at most ${maxPauseDays} days.`);
      }
      pausedUntilIso = pausedAt.toISOString();
    }
    saveReminderSettings(
      db,
      memberId,
      {
        enabled,
        pausedUntil: pausedUntilIso,
        rules: rules.map((rule) => ({ ...rule, days: [...rule.days].sort((a, b) => a - b) })),
      },
      now,
    );
    return reply.code(204).send();
  });

  app.post('/api/reminders/devices', async (request, reply) => {
    const { memberId } = requireAuth(request);
    const parsed = pushDeviceInput.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid device.' });
    }
    const { endpoint, keys, label } = parsed.data;
    const id = upsertDevice(db, memberId, { endpoint, p256dh: keys.p256dh, auth: keys.auth, label }, options.now());
    return reply.code(201).send({ id });
  });

  app.delete('/api/reminders/devices/:id', async (request, reply) => {
    const { memberId } = requireAuth(request);
    const params = idParams.safeParse(request.params);
    if (!params.success || !deleteDevice(db, memberId, params.data.id)) {
      throw new HttpError(404, 'Device not found.');
    }
    return reply.code(204).send();
  });

  app.post('/api/reminders/test', { config: testRateLimit }, async (request, reply) => {
    const { memberId } = requireAuth(request);
    if (!pushAvailable || !options.sender) {
      return reply.code(503).send({ error: 'Reminders are not available on this server.' });
    }
    if (!get(db, 'SELECT 1 AS found FROM push_subscriptions WHERE member_id = ? LIMIT 1', memberId)) {
      throw new HttpError(409, 'Enable notifications on a device first.');
    }
    const delivery = await deliverToMember(
      db,
      memberId,
      {
        title: 'Reminders are on',
        body: 'You will get reminders like this on this device.',
        url: reminderUrl,
        tag: 'test',
      },
      options.sender,
      options.now(),
      request.log,
    );
    return { sent: delivery.ok };
  });
}
