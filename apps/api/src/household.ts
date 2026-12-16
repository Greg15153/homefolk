import { randomUUID } from 'node:crypto';
import { get, run, type Db } from './db.js';

export const duplicateNameMessage = 'That name is already taken.';

export function isDisplayNameTaken(db: Db, householdId: string, displayName: string, exceptMemberId?: string): boolean {
  return get(
    db,
    `SELECT 1 AS found FROM household_members
     WHERE household_id = ? AND lower(display_name) = lower(?) AND id <> ?`,
    householdId,
    displayName,
    exceptMemberId ?? '',
  ) !== undefined;
}

/** Adds a member to a household without an external identity; used by the local (pick-your-name) mode. */
export function createLocalMember(db: Db, householdId: string, displayName: string): string {
  const id = randomUUID();
  run(
    db,
    `INSERT INTO household_members (id, household_id, display_name, daily_calorie_target, role)
     VALUES (?, ?, ?, 2000, 'owner')`,
    id,
    householdId,
    displayName,
  );
  return id;
}
