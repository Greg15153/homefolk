import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { createBackup, listBackups, nextBackupTime, pruneBackups, restoreBackup, startBackupScheduler, backupFileName } from './backup.js';
import { all, closeDatabase, get, openDatabase, run } from './db.js';
import { migrateDatabase } from './migrations.js';

function workDir(): string {
  return mkdtempSync(join(process.cwd(), '.backup-test-'));
}

function seededDatabase(path: string) {
  const db = openDatabase(path);
  migrateDatabase(db);
  run(db, "INSERT INTO households (id, name) VALUES ('h1', 'Backed up')");
  return db;
}

test('backups are consistent snapshots with private permissions', () => {
  const dir = workDir();
  try {
    const db = seededDatabase(join(dir, 'live.db'));
    const path = createBackup(db, join(dir, 'backups'), new Date('2026-12-15T02:00:00Z'));
    assert.equal(path, join(dir, 'backups', 'household-20261215T020000Z.db'));
    assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.deepEqual(readdirSync(join(dir, 'backups')), ['household-20261215T020000Z.db'], 'no partial files are left behind');

    run(db, "UPDATE households SET name = 'Changed later'");
    const copy = openDatabase(path);
    assert.equal(get<{ name: string }>(copy, 'SELECT name FROM households')?.name, 'Backed up');
    closeDatabase(copy);
    closeDatabase(db);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('retention removes old backups but always keeps the newest', () => {
  const dir = workDir();
  try {
    const now = new Date('2026-12-15T12:00:00Z');
    for (const stamp of ['2026-11-01T02:00:00Z', '2026-12-01T02:00:00Z', '2026-12-02T02:00:00Z', '2026-12-14T02:00:00Z']) {
      writeFileSync(join(dir, backupFileName(new Date(stamp))), 'x');
    }
    writeFileSync(join(dir, 'notes.txt'), 'keep me');
    const removed = pruneBackups(dir, 14, now);
    assert.deepEqual(removed, ['household-20261101T020000Z.db', 'household-20261201T020000Z.db']);
    assert.deepEqual(listBackups(dir), ['household-20261202T020000Z.db', 'household-20261214T020000Z.db']);
    assert.ok(existsSync(join(dir, 'notes.txt')));

    assert.deepEqual(pruneBackups(dir, 1, new Date('2027-06-01T00:00:00Z')), ['household-20261202T020000Z.db']);
    assert.equal(listBackups(dir).length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the next backup is scheduled for the configured UTC hour', () => {
  assert.equal(nextBackupTime(new Date('2026-12-15T01:30:00Z'), 2).toISOString(), '2026-12-15T02:00:00.000Z');
  assert.equal(nextBackupTime(new Date('2026-12-15T02:00:00Z'), 2).toISOString(), '2026-12-16T02:00:00.000Z');
  assert.equal(nextBackupTime(new Date('2026-12-31T23:00:00Z'), 0).toISOString(), '2027-01-01T00:00:00.000Z');
});

test('the scheduler backs up on startup and stops cleanly', () => {
  const dir = workDir();
  try {
    const db = seededDatabase(join(dir, 'live.db'));
    const messages: string[] = [];
    const stop = startBackupScheduler({
      db, directory: join(dir, 'backups'), hourUtc: 2, retentionDays: 14,
      log: { info: (_object, message) => messages.push(message), error: (_object, message) => messages.push(message) },
    });
    assert.equal(listBackups(join(dir, 'backups')).length, 1);
    assert.deepEqual(messages, ['Database backup completed.']);
    stop();
    closeDatabase(db);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a backup that cannot be written is reported, not thrown, by the scheduler', () => {
  const dir = workDir();
  try {
    const db = seededDatabase(join(dir, 'live.db'));
    writeFileSync(join(dir, 'blocked'), 'a file where the directory should be');
    const messages: string[] = [];
    const stop = startBackupScheduler({
      db, directory: join(dir, 'blocked', 'backups'), hourUtc: 2, retentionDays: 14,
      log: { info: (_object, message) => messages.push(message), error: (_object, message) => messages.push(message) },
    });
    stop();
    assert.deepEqual(messages, ['Database backup failed.']);
    closeDatabase(db);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('backup and restore round trip', () => {
  const dir = workDir();
  try {
    const livePath = join(dir, 'live.db');
    const db = seededDatabase(livePath);
    const backup = createBackup(db, join(dir, 'backups'));
    run(db, "UPDATE households SET name = 'Lost in an accident'");
    run(db, "INSERT INTO households (id, name) VALUES ('h2', 'Extra')");
    closeDatabase(db);
    writeFileSync(`${livePath}-wal`, 'stale wal');
    writeFileSync(`${livePath}-shm`, 'stale shm');

    const { safetyCopy } = restoreBackup(backup, livePath);
    assert.equal(safetyCopy, `${livePath}.pre-restore`);
    assert.equal(existsSync(`${livePath}-wal`), false);
    assert.equal(existsSync(`${livePath}-shm`), false);
    assert.equal(existsSync(`${livePath}.restore-tmp`), false);

    const restored = openDatabase(livePath);
    assert.deepEqual(all<{ name: string }>(restored, 'SELECT name FROM households').map((row) => row.name), ['Backed up']);
    assert.equal(get<{ journal_mode: string }>(restored, 'PRAGMA journal_mode')?.journal_mode, 'wal');
    closeDatabase(restored);

    const previous = openDatabase(safetyCopy!);
    assert.equal(all(previous, 'SELECT * FROM households').length, 2);
    closeDatabase(previous);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('restore refuses missing, corrupt and too-new backups and leaves the database untouched', () => {
  const dir = workDir();
  try {
    const livePath = join(dir, 'live.db');
    const db = seededDatabase(livePath);
    closeDatabase(db);

    assert.throws(() => restoreBackup(join(dir, 'missing.db'), livePath), /does not exist/);

    const corrupt = join(dir, 'corrupt.db');
    writeFileSync(corrupt, 'this is not a sqlite database at all, just text padding'.repeat(20));
    assert.throws(() => restoreBackup(corrupt, livePath));

    const empty = join(dir, 'empty.db');
    openDatabase(empty).close();
    assert.throws(() => restoreBackup(empty, livePath), /unsupported schema version/);

    const reopened = openDatabase(livePath);
    assert.equal(all(reopened, 'SELECT * FROM households').length, 1);
    closeDatabase(reopened);
    assert.equal(existsSync(`${livePath}.restore-tmp`), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('restoring creates the database directory when it does not exist yet', () => {
  const dir = workDir();
  try {
    const db = seededDatabase(join(dir, 'live.db'));
    const backup = createBackup(db, join(dir, 'backups'));
    closeDatabase(db);
    const target = join(dir, 'fresh', 'nested', 'household.db');
    const { safetyCopy } = restoreBackup(backup, target);
    assert.equal(safetyCopy, null);
    const restored = openDatabase(target);
    assert.equal(all(restored, 'SELECT * FROM households').length, 1);
    closeDatabase(restored);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
