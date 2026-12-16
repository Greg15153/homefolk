import { run, nowIso, type Db } from './db.js';
import { purgeReminderLog } from './reminders.js';

const hour = 60 * 60 * 1000;

const expiringTables = [
  'portal_sessions',
  'oidc_login_attempts',
  'oidc_pending_setups',
  'household_invitations',
] as const;

export interface MaintenanceLogger {
  info(object: object, message: string): void;
  error(object: object, message: string): void;
}

export function purgeExpired(db: Db, now = new Date()): number {
  const cutoff = nowIso(now);
  let removed = 0;
  for (const table of expiringTables) {
    removed += run(db, `DELETE FROM ${table} WHERE expires_at <= ?`, cutoff).changes;
  }
  return removed + purgeReminderLog(db, now);
}

/** Purges expired rows now and then hourly. The returned function stops the timer. */
export function startMaintenance(db: Db, log: MaintenanceLogger, intervalMs = hour): () => void {
  const purge = (): void => {
    try {
      const removed = purgeExpired(db);
      if (removed > 0) log.info({ removed }, 'Purged expired rows.');
    } catch (error) {
      log.error({ err: error }, 'Purging expired rows failed.');
    }
  };
  purge();
  const timer = setInterval(purge, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
