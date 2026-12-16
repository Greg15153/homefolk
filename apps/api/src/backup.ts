import {
  chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, unlinkSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { run, type Db } from './db.js';
import { latestSchemaVersion } from './migrations.js';

const day = 24 * 60 * 60 * 1000;
const backupNamePattern = /^household-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z\.db$/;

export interface BackupLogger {
  info(object: object, message: string): void;
  error(object: object, message: string): void;
}

export function backupFileName(date: Date): string {
  const stamp = date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  return `household-${stamp}.db`;
}

function backupTimestamp(fileName: string): number | null {
  const match = backupNamePattern.exec(fileName);
  if (!match) return null;
  const [year, month, dayOfMonth, hours, minutes, seconds] = match.slice(1).map(Number) as [
    number, number, number, number, number, number,
  ];
  return Date.UTC(year, month - 1, dayOfMonth, hours, minutes, seconds);
}

function assertIntact(path: string): number {
  const copy = new DatabaseSync(path);
  try {
    const rows = copy.prepare('PRAGMA integrity_check').all() as Array<{ integrity_check: string }>;
    if (rows.length !== 1 || rows[0]?.integrity_check !== 'ok') {
      throw new Error(`Database file ${path} failed its integrity check.`);
    }
    const version = Number((copy.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
    if (version < 1 || version > latestSchemaVersion) {
      throw new Error(`Database file ${path} has unsupported schema version ${version}.`);
    }
    return version;
  } finally {
    copy.close();
  }
}

/** Writes a consistent online snapshot with VACUUM INTO and returns its path. */
export function createBackup(db: Db, directory: string, now = new Date()): string {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const target = join(directory, backupFileName(now));
  const partial = `${target}.partial`;
  rmSync(partial, { force: true });
  try {
    run(db, 'VACUUM INTO ?', partial);
    assertIntact(partial);
    chmodSync(partial, 0o600);
    renameSync(partial, target);
  } catch (error) {
    rmSync(partial, { force: true });
    throw error;
  }
  return target;
}

export function listBackups(directory: string): string[] {
  if (!existsSync(directory)) return [];
  return readdirSync(directory).filter((name) => backupNamePattern.test(name)).sort();
}

/** Deletes backups older than the retention window, always keeping the newest one. */
export function pruneBackups(directory: string, retentionDays: number, now = new Date()): string[] {
  const names = listBackups(directory);
  const removed: string[] = [];
  for (const name of names.slice(0, -1)) {
    const timestamp = backupTimestamp(name);
    if (timestamp !== null && now.getTime() - timestamp > retentionDays * day) {
      unlinkSync(join(directory, name));
      removed.push(name);
    }
  }
  return removed;
}

export function nextBackupTime(now: Date, hourUtc: number): Date {
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hourUtc));
  if (next.getTime() <= now.getTime()) next.setUTCDate(next.getUTCDate() + 1);
  return next;
}

export interface BackupSchedulerOptions {
  db: Db;
  directory: string;
  hourUtc: number;
  retentionDays: number;
  log: BackupLogger;
}

/** Backs up once immediately, then daily at `hourUtc`. The returned function stops the timer. */
export function startBackupScheduler(options: BackupSchedulerOptions): () => void {
  let timer: NodeJS.Timeout | null = null;
  let stopped = false;

  const runBackup = (): void => {
    try {
      const path = createBackup(options.db, options.directory);
      const removed = pruneBackups(options.directory, options.retentionDays);
      options.log.info({ path, pruned: removed.length }, 'Database backup completed.');
    } catch (error) {
      options.log.error({ err: error }, 'Database backup failed.');
    }
  };
  const schedule = (): void => {
    if (stopped) return;
    const delay = nextBackupTime(new Date(), options.hourUtc).getTime() - Date.now();
    timer = setTimeout(() => {
      runBackup();
      schedule();
    }, delay);
    timer.unref();
  };

  runBackup();
  schedule();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}

/**
 * Replaces the database at `databasePath` with `backupFile`.
 * The application must be stopped first. The previous database is kept as `<db>.pre-restore`.
 */
export function restoreBackup(backupFile: string, databasePath: string): { safetyCopy: string | null } {
  if (!existsSync(backupFile)) throw new Error(`Backup file ${backupFile} does not exist.`);
  mkdirSync(dirname(databasePath), { recursive: true });

  const staged = `${databasePath}.restore-tmp`;
  rmSync(staged, { force: true });
  copyFileSync(backupFile, staged);
  try {
    assertIntact(staged);
  } catch (error) {
    rmSync(staged, { force: true });
    throw error;
  }

  let safetyCopy: string | null = null;
  if (existsSync(databasePath)) {
    const candidate = `${databasePath}.pre-restore`;
    try {
      rmSync(candidate, { force: true });
      const current = new DatabaseSync(databasePath);
      try {
        current.prepare('VACUUM INTO ?').run(candidate);
        safetyCopy = candidate;
      } finally {
        current.close();
      }
    } catch {
      rmSync(candidate, { force: true });
    }
  }

  rmSync(`${databasePath}-wal`, { force: true });
  rmSync(`${databasePath}-shm`, { force: true });
  renameSync(staged, databasePath);
  return { safetyCopy };
}
