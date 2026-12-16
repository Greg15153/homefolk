import { randomUUID } from 'node:crypto';
import { WebPushError, generateVAPIDKeys, sendNotification } from 'web-push';
import { all, get, nowIso, run, transaction, type Db } from './db.js';
import { failedReminders, sentReminders } from './metrics.js';

export const reminderTypes = ['tasks', 'chores', 'workouts', 'meals'] as const;
export type ReminderType = (typeof reminderTypes)[number];

export interface ReminderRule {
  type: ReminderType;
  enabled: boolean;
  time: string;
  days: number[];
}

export interface ReminderSettings {
  enabled: boolean;
  pausedUntil: string | null;
  rules: ReminderRule[];
}

export interface ReminderPayload {
  title: string;
  body: string;
  url: string;
  tag: string;
}

export interface PushTarget {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export type PushOutcome = 'ok' | 'gone' | 'retry';

export interface PushSender {
  send(subscription: PushTarget, payload: string): Promise<PushOutcome>;
}

export interface ReminderLogger {
  info(object: object, message: string): void;
  warn(object: object, message: string): void;
  error(object: object, message: string): void;
}

export interface VapidKeys {
  publicKey: string;
  privateKey: string;
}

export interface DeviceRow {
  id: string;
  label: string;
  endpoint: string;
  createdAt: string;
  lastSuccessAt: string | null;
}

export const graceWindowMinutes = 180;
export const maxDevicesPerMember = 10;
export const maxPauseDays = 31;
export const logRetentionDays = 14;
export const reminderUrl = '/#my-day';

const everyDay = [0, 1, 2, 3, 4, 5, 6];
const defaultRules: Record<ReminderType, Omit<ReminderRule, 'type' | 'days'>> = {
  tasks: { enabled: true, time: '08:00' },
  chores: { enabled: true, time: '08:00' },
  workouts: { enabled: true, time: '07:30' },
  meals: { enabled: false, time: '16:00' },
};

const silentLog: ReminderLogger = { info: () => undefined, warn: () => undefined, error: () => undefined };

const daysToMask = (days: readonly number[]): number => days.reduce((mask, day) => mask | (1 << day), 0);
const maskToDays = (mask: number): number[] => everyDay.filter((day) => (mask & (1 << day)) !== 0);

export function defaultReminderSettings(): ReminderSettings {
  return {
    enabled: false,
    pausedUntil: null,
    rules: reminderTypes.map((type) => ({ type, ...defaultRules[type], days: [...everyDay] })),
  };
}

export function loadReminderSettings(db: Db, memberId: string, now: Date): ReminderSettings {
  const settings = defaultReminderSettings();
  const row = get<{ enabled: number; pausedUntil: string | null }>(
    db,
    'SELECT enabled, paused_until AS pausedUntil FROM reminder_settings WHERE member_id = ?',
    memberId,
  );
  if (row) {
    settings.enabled = row.enabled === 1;
    settings.pausedUntil = row.pausedUntil !== null && row.pausedUntil > nowIso(now) ? row.pausedUntil : null;
  }
  const rules = all<{ type: ReminderType; enabled: number; time: string; daysMask: number }>(
    db,
    'SELECT type, enabled, time_of_day AS time, days_mask AS daysMask FROM reminder_rules WHERE member_id = ?',
    memberId,
  );
  settings.rules = settings.rules.map((fallback) => {
    const saved = rules.find((rule) => rule.type === fallback.type);
    return saved
      ? { type: saved.type, enabled: saved.enabled === 1, time: saved.time, days: maskToDays(saved.daysMask) }
      : fallback;
  });
  return settings;
}

export function saveReminderSettings(db: Db, memberId: string, settings: ReminderSettings, now: Date): void {
  const updatedAt = nowIso(now);
  transaction(db, () => {
    run(
      db,
      `INSERT INTO reminder_settings (member_id, enabled, paused_until, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(member_id) DO UPDATE SET
         enabled = excluded.enabled, paused_until = excluded.paused_until, updated_at = excluded.updated_at`,
      memberId, settings.enabled, settings.pausedUntil, updatedAt,
    );
    for (const rule of settings.rules) {
      run(
        db,
        `INSERT INTO reminder_rules (member_id, type, enabled, time_of_day, days_mask) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(member_id, type) DO UPDATE SET
           enabled = excluded.enabled, time_of_day = excluded.time_of_day, days_mask = excluded.days_mask`,
        memberId, rule.type, rule.enabled, rule.time, daysToMask(rule.days),
      );
    }
  });
}

export function listDevices(db: Db, memberId: string): DeviceRow[] {
  return all<DeviceRow>(
    db,
    `SELECT id, label, endpoint, created_at AS createdAt, last_success_at AS lastSuccessAt
     FROM push_subscriptions WHERE member_id = ? ORDER BY created_at DESC, rowid DESC`,
    memberId,
  );
}

export function upsertDevice(
  db: Db,
  memberId: string,
  device: { endpoint: string; p256dh: string; auth: string; label?: string | undefined },
  now: Date,
): string {
  return transaction(db, () => {
    const row = get<{ id: string }>(
      db,
      `INSERT INTO push_subscriptions (id, member_id, endpoint, p256dh, auth, label, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(endpoint) DO UPDATE SET
         last_success_at = CASE WHEN push_subscriptions.member_id = excluded.member_id
                                THEN push_subscriptions.last_success_at ELSE NULL END,
         member_id = excluded.member_id,
         p256dh = excluded.p256dh,
         auth = excluded.auth,
         label = CASE WHEN excluded.label = '' THEN push_subscriptions.label ELSE excluded.label END,
         created_at = excluded.created_at
       RETURNING id`,
      randomUUID(), memberId, device.endpoint, device.p256dh, device.auth, device.label ?? '', nowIso(now),
    );
    run(
      db,
      `DELETE FROM push_subscriptions
       WHERE member_id = ? AND id NOT IN (
         SELECT id FROM push_subscriptions WHERE member_id = ?
         ORDER BY created_at DESC, rowid DESC LIMIT ?
       )`,
      memberId, memberId, maxDevicesPerMember,
    );
    return row!.id;
  });
}

export function deleteDevice(db: Db, memberId: string, id: string): boolean {
  return run(db, 'DELETE FROM push_subscriptions WHERE id = ? AND member_id = ?', id, memberId).changes > 0;
}

interface DeviceTarget extends PushTarget {
  id: string;
}

function deviceTargets(db: Db, memberId: string): DeviceTarget[] {
  return all<DeviceTarget>(
    db,
    `SELECT id, endpoint, p256dh, auth FROM push_subscriptions
     WHERE member_id = ? ORDER BY created_at DESC, rowid DESC`,
    memberId,
  );
}

export interface DeliveryResult {
  ok: number;
  gone: number;
  retry: number;
}

/** Sends to every device of the member and applies the outcomes (last success, removal of dead endpoints). */
export async function deliverToMember(
  db: Db,
  memberId: string,
  payload: ReminderPayload,
  sender: PushSender,
  now: Date,
  log: ReminderLogger = silentLog,
): Promise<DeliveryResult> {
  const targets = deviceTargets(db, memberId);
  const body = JSON.stringify(payload);
  const outcomes = await Promise.all(targets.map(async (target): Promise<PushOutcome> => {
    try {
      return await sender.send(
        { endpoint: target.endpoint, p256dh: target.p256dh, auth: target.auth },
        body,
      );
    } catch (error) {
      log.warn({ err: error, deviceId: target.id }, 'Push sender threw unexpectedly.');
      return 'retry';
    }
  }));

  const result: DeliveryResult = { ok: 0, gone: 0, retry: 0 };
  for (const [index, outcome] of outcomes.entries()) {
    const target = targets[index]!;
    result[outcome] += 1;
    if (outcome === 'ok') {
      run(db, 'UPDATE push_subscriptions SET last_success_at = ? WHERE id = ?', nowIso(now), target.id);
      sentReminders.add(1, { type: payload.tag });
    } else {
      if (outcome === 'gone') run(db, 'DELETE FROM push_subscriptions WHERE id = ?', target.id);
      failedReminders.add(1, { type: payload.tag, outcome });
    }
  }
  return result;
}

function pluralize(count: number, singular: string): string {
  return `${count} ${singular}${count === 1 ? '' : 's'}`;
}

function dueDigest(
  rows: ReadonlyArray<{ title: string; dueDate: string }>,
  today: string,
  noun: string,
  tag: ReminderType,
): ReminderPayload | null {
  if (rows.length === 0) return null;
  const titles = rows.slice(0, 3).map((row) => row.title).join(', ');
  const more = rows.length > 3 ? ` and ${rows.length - 3} more` : '';
  const overdue = rows.filter((row) => row.dueDate < today).length;
  return {
    title: `${pluralize(rows.length, noun)} due`,
    body: `${titles}${more}${overdue > 0 ? ` (${overdue} overdue)` : ''}`,
    url: reminderUrl,
    tag,
  };
}

const slotLabels = [['breakfast', 'Breakfast'], ['lunch', 'Lunch'], ['dinner', 'Dinner']] as const;

/** Builds the digest for one reminder type and household-local date, or null when there is nothing to report. */
export function buildDigest(
  db: Db,
  member: { memberId: string; householdId: string },
  type: ReminderType,
  today: string,
): ReminderPayload | null {
  const { memberId, householdId } = member;
  if (type === 'tasks' || type === 'chores') {
    const rows = all<{ title: string; dueDate: string }>(
      db,
      `SELECT t.title, t.due_date AS dueDate
       FROM household_tasks t
       ${type === 'chores' ? 'JOIN household_chores c ON c.id = t.chore_id AND c.is_active = 1' : ''}
       WHERE t.household_id = ? AND t.assigned_to_member_id = ? AND t.status <> 'done'
         AND t.archived_at IS NULL AND t.due_date <= ?
         ${type === 'chores' ? '' : 'AND t.chore_id IS NULL'}
       ORDER BY t.due_date, t.title, t.id`,
      householdId, memberId, today,
    );
    return type === 'tasks' ? dueDigest(rows, today, 'task', type) : dueDigest(rows, today, 'chore', type);
  }

  if (type === 'workouts') {
    const rows = all<{ name: string }>(
      db,
      `SELECT r.name FROM workout_routines r
       WHERE r.household_id = ? AND r.member_id = ? AND r.is_active = 1
         AND CAST(strftime('%w', ?) AS INTEGER) IN (SELECT value FROM json_each(r.schedule_days))
         AND NOT EXISTS (
           SELECT 1 FROM workout_completions c WHERE c.routine_id = r.id AND c.scheduled_date = ?
         )
       ORDER BY r.name, r.id`,
      householdId, memberId, today, today,
    );
    if (rows.length === 0) return null;
    return { title: 'Workout today', body: rows.map((row) => row.name).join(', '), url: reminderUrl, tag: type };
  }

  const rows = all<{ slot: string; name: string }>(
    db,
    `SELECT e.meal_slot AS slot, COALESCE(e.meal_name_snapshot, m.name) AS name
     FROM plan_entries e
     JOIN meals m ON m.id = e.meal_id
     JOIN plan_portions p ON p.plan_entry_id = e.id AND p.member_id = ?
     WHERE e.household_id = ? AND e.scheduled_date = ? AND p.servings > 0
     ORDER BY e.created_at, e.id`,
    memberId, householdId, today,
  );
  const parts = slotLabels.flatMap(([slot, label]) => {
    const names = rows.filter((row) => row.slot === slot).map((row) => row.name);
    return names.length > 0 ? [`${label}: ${names.join(', ')}`] : [];
  });
  if (parts.length === 0) return null;
  return { title: "Today's meals", body: parts.join(' · '), url: reminderUrl, tag: type };
}

export interface LocalMoment {
  date: string;
  minutes: number;
  weekday: number;
}

export function localMoment(timeZone: string, now: Date): LocalMoment {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(now);
  const value = Object.fromEntries(parts.map(({ type, value: part }) => [type, part]));
  const date = `${value.year}-${value.month}-${value.day}`;
  return {
    date,
    minutes: Number(value.hour) * 60 + Number(value.minute),
    weekday: new Date(`${date}T00:00:00Z`).getUTCDay(),
  };
}

export function isRuleDue(rule: ReminderRule, local: LocalMoment): boolean {
  if (!rule.enabled || !rule.days.includes(local.weekday)) return false;
  const [hours, minutes] = rule.time.split(':').map(Number) as [number, number];
  const start = hours * 60 + minutes;
  return local.minutes >= start && local.minutes < start + graceWindowMinutes;
}

export interface TickResult {
  delivered: number;
  skipped: number;
  failed: number;
}

/**
 * One scheduler pass. Rules are due from their time until 3 hours later (never past local midnight);
 * a (member, type, local date) is logged once a device accepted the push or there was nothing to send.
 */
export async function runReminderTick(
  db: Db,
  now: Date,
  sender: PushSender,
  log: ReminderLogger = silentLog,
): Promise<TickResult> {
  const result: TickResult = { delivered: 0, skipped: 0, failed: 0 };
  const members = all<{ memberId: string; householdId: string; timeZone: string }>(
    db,
    `SELECT s.member_id AS memberId, m.household_id AS householdId, h.time_zone AS timeZone
     FROM reminder_settings s
     JOIN household_members m ON m.id = s.member_id
     JOIN households h ON h.id = m.household_id
     WHERE s.enabled = 1 AND (s.paused_until IS NULL OR s.paused_until <= ?)
       AND EXISTS (SELECT 1 FROM push_subscriptions p WHERE p.member_id = s.member_id)`,
    nowIso(now),
  );

  for (const member of members) {
    try {
      const local = localMoment(member.timeZone, now);
      const { rules } = loadReminderSettings(db, member.memberId, now);
      for (const rule of rules) {
        if (!isRuleDue(rule, local)) continue;
        if (get(
          db,
          'SELECT 1 AS found FROM reminder_log WHERE member_id = ? AND type = ? AND local_date = ?',
          member.memberId, rule.type, local.date,
        )) continue;

        const markHandled = (): void => {
          run(
            db,
            'INSERT OR IGNORE INTO reminder_log (member_id, type, local_date, sent_at) VALUES (?, ?, ?, ?)',
            member.memberId, rule.type, local.date, nowIso(now),
          );
        };
        const digest = buildDigest(db, member, rule.type, local.date);
        if (!digest) {
          markHandled();
          result.skipped += 1;
          continue;
        }
        const delivery = await deliverToMember(db, member.memberId, digest, sender, now, log);
        result.delivered += delivery.ok;
        result.failed += delivery.gone + delivery.retry;
        if (delivery.ok > 0) markHandled();
        else if (delivery.retry > 0) {
          log.warn({ type: rule.type, retryDevices: delivery.retry }, 'Reminder delivery failed; will retry.');
        }
      }
    } catch (error) {
      log.error({ err: error, memberId: member.memberId }, 'Processing reminders failed.');
    }
  }
  return result;
}

export function purgeReminderLog(db: Db, now: Date): number {
  const cutoff = nowIso(new Date(now.getTime() - logRetentionDays * 24 * 60 * 60 * 1000));
  return run(db, 'DELETE FROM reminder_log WHERE sent_at < ?', cutoff).changes;
}

const vapidPublicSetting = 'vapid_public_key';
const vapidPrivateSetting = 'vapid_private_key';

/** Uses VAPID_PUBLIC_KEY/VAPID_PRIVATE_KEY when both are set, otherwise generates keys once and keeps them in app_settings. */
export function ensureVapidKeys(db: Db, env: NodeJS.ProcessEnv = process.env): VapidKeys {
  const publicKey = env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = env.VAPID_PRIVATE_KEY?.trim();
  if (publicKey || privateKey) {
    if (!publicKey || !privateKey) {
      throw new Error('VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY must be set together.');
    }
    return { publicKey, privateKey };
  }

  return transaction(db, () => {
    const read = (): VapidKeys | null => {
      const rows = all<{ key: string; value: string }>(
        db,
        'SELECT key, value FROM app_settings WHERE key IN (?, ?)',
        vapidPublicSetting, vapidPrivateSetting,
      );
      const stored = Object.fromEntries(rows.map((row) => [row.key, row.value]));
      const storedPublic = stored[vapidPublicSetting];
      const storedPrivate = stored[vapidPrivateSetting];
      return storedPublic && storedPrivate ? { publicKey: storedPublic, privateKey: storedPrivate } : null;
    };
    const existing = read();
    if (existing) return existing;
    const generated = generateVAPIDKeys();
    for (const [key, value] of [[vapidPublicSetting, generated.publicKey], [vapidPrivateSetting, generated.privateKey]]) {
      run(db, 'INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)', key, value);
    }
    return generated;
  });
}

export function vapidSubject(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.VAPID_SUBJECT?.trim();
  if (configured) {
    if (!/^(https:\/\/|mailto:)/i.test(configured)) {
      throw new Error('VAPID_SUBJECT must be an https: or mailto: URL.');
    }
    return configured;
  }
  const baseUrl = env.PUBLIC_BASE_URL?.trim();
  return baseUrl && /^https:\/\//i.test(baseUrl) ? baseUrl : 'mailto:admin@localhost.invalid';
}

const pushTtlSeconds = 6 * 60 * 60;
const pushTimeoutMs = 10_000;

export function createWebPushSender(keys: VapidKeys, subject: string): PushSender {
  const vapidDetails = { subject, publicKey: keys.publicKey, privateKey: keys.privateKey };
  return {
    async send(subscription, payload) {
      try {
        await sendNotification(
          { endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } },
          payload,
          { vapidDetails, TTL: pushTtlSeconds, urgency: 'normal', timeout: pushTimeoutMs },
        );
        return 'ok';
      } catch (error) {
        const status = error instanceof WebPushError ? error.statusCode : 0;
        return status === 404 || status === 410 ? 'gone' : 'retry';
      }
    },
  };
}

export interface ReminderScheduler {
  stop(): Promise<void>;
}

/** Ticks once now and then every interval; overlapping ticks are skipped. The timer never keeps the process alive. */
export function startReminderScheduler(
  db: Db,
  sender: PushSender,
  log: ReminderLogger,
  options: { intervalMs?: number; now?: () => Date } = {},
): ReminderScheduler {
  const now = options.now ?? (() => new Date());
  let running: Promise<unknown> | null = null;
  let stopped = false;
  const tick = (): void => {
    if (stopped || running) return;
    running = runReminderTick(db, now(), sender, log)
      .catch((error: unknown) => log.error({ err: error }, 'Reminder tick failed.'))
      .finally(() => { running = null; });
  };
  tick();
  const timer = setInterval(tick, options.intervalMs ?? 60_000);
  timer.unref();
  return {
    stop: async () => {
      stopped = true;
      clearInterval(timer);
      await running;
    },
  };
}
