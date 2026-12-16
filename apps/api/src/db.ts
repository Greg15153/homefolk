import { DatabaseSync, type StatementSync } from 'node:sqlite';

export type Db = DatabaseSync;
export type SqlValue = string | number | bigint | boolean | null | undefined | Uint8Array;
export type Row = Record<string, unknown>;

export interface RunResult {
  changes: number;
}

const statements = new WeakMap<Db, Map<string, StatementSync>>();
const transactionDepth = new WeakMap<Db, number>();

export function openDatabase(path: string): Db {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');
  if (path !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL');
    db.exec('PRAGMA synchronous = NORMAL');
  }
  return db;
}

export function closeDatabase(db: Db): void {
  statements.delete(db);
  try {
    db.close();
  } catch {
    // already closed
  }
}

function prepare(db: Db, sql: string): StatementSync {
  let cache = statements.get(db);
  if (!cache) {
    cache = new Map();
    statements.set(db, cache);
  }
  let statement = cache.get(sql);
  if (!statement) {
    statement = db.prepare(sql);
    cache.set(sql, statement);
  }
  return statement;
}

function bind(params: SqlValue[]): Array<string | number | bigint | null | Uint8Array> {
  return params.map((value) => {
    if (typeof value === 'boolean') return value ? 1 : 0;
    return value ?? null;
  });
}

export function all<T = Row>(db: Db, sql: string, ...params: SqlValue[]): T[] {
  return prepare(db, sql).all(...bind(params)) as T[];
}

export function get<T = Row>(db: Db, sql: string, ...params: SqlValue[]): T | undefined {
  return prepare(db, sql).get(...bind(params)) as T | undefined;
}

export function run(db: Db, sql: string, ...params: SqlValue[]): RunResult {
  const result = prepare(db, sql).run(...bind(params));
  return { changes: Number(result.changes) };
}

/**
 * Runs `fn` inside BEGIN IMMEDIATE ... COMMIT and rolls back when it throws.
 * `fn` must be synchronous: the connection is shared, so awaiting inside a
 * transaction would let unrelated requests join it.
 */
export function transaction<T>(db: Db, fn: () => T): T {
  const depth = transactionDepth.get(db) ?? 0;
  if (depth > 0) return fn();

  db.exec('BEGIN IMMEDIATE');
  transactionDepth.set(db, 1);
  try {
    const result = fn();
    if (result instanceof Promise) {
      throw new TypeError('transaction() callbacks must be synchronous.');
    }
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // SQLite already rolled back after a fatal error
    }
    throw error;
  } finally {
    transactionDepth.set(db, 0);
  }
}

export const nowIso = (date = new Date()): string => date.toISOString();

export const isoAfter = (milliseconds: number, from = new Date()): string =>
  new Date(from.getTime() + milliseconds).toISOString();
