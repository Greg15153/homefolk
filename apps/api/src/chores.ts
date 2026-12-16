import { randomUUID } from 'node:crypto';
import { all, get, nowIso, run, transaction, type Db } from './db.js';
import { firstChoreDueDate, nextChoreDueDate, type ChoreCadence } from './domain.js';
import { HttpError } from './errors.js';

interface ChoreRow {
  cadence: ChoreCadence;
  weekday: number | null;
  nextDueDate: string;
  isActive: number;
}

export function householdContainsMembers(db: Db, memberIds: string[], householdId: string): boolean {
  const uniqueIds = [...new Set(memberIds)];
  if (uniqueIds.length === 0) return true;
  const placeholders = uniqueIds.map(() => '?').join(', ');
  const rows = all(
    db,
    `SELECT id FROM household_members WHERE household_id = ? AND id IN (${placeholders})`,
    householdId,
    ...uniqueIds,
  );
  return rows.length === uniqueIds.length;
}

const insertOccurrenceSql = `
  INSERT INTO household_tasks
    (id, household_id, title, description, due_date, created_by_member_id,
     assigned_to_member_id, chore_id)
  SELECT ?, c.household_id, c.title, c.description, ?,
         c.created_by_member_id, c.assigned_to_member_id, c.id
  FROM household_chores c
  WHERE c.id = ? AND c.household_id = ? AND c.is_active = 1
  ON CONFLICT (chore_id, due_date) WHERE chore_id IS NOT NULL DO NOTHING`;

/**
 * Moves a chore past a finished occurrence and creates the next task.
 * Must run inside a transaction. Returns whether a new task was created.
 */
export function advanceChore(
  db: Db,
  choreId: string,
  occurrenceDate: string,
  householdId: string,
  today: string,
): boolean {
  const chore = get<ChoreRow>(
    db,
    `SELECT cadence, weekday, next_due_date AS nextDueDate, is_active AS isActive
     FROM household_chores WHERE id = ? AND household_id = ?`,
    choreId,
    householdId,
  );
  if (!chore || !chore.isActive || chore.nextDueDate !== occurrenceDate) return false;

  const nextDueDate = nextChoreDueDate(occurrenceDate, chore.cadence, chore.weekday, today);
  const inserted = run(db, insertOccurrenceSql, randomUUID(), nextDueDate, choreId, householdId);
  run(
    db,
    'UPDATE household_chores SET next_due_date = ?, updated_at = ? WHERE id = ? AND household_id = ?',
    nextDueDate,
    nowIso(),
    choreId,
    householdId,
  );
  return inserted.changes > 0;
}

export interface NewChore {
  title: string;
  description: string;
  cadence: ChoreCadence;
  weekday: number | null;
  startDate: string;
  assignedToMemberId: string | null;
}

export function createChore(
  db: Db,
  householdId: string,
  createdByMemberId: string,
  chore: NewChore,
): { choreId: string; taskId: string } {
  const choreId = randomUUID();
  const taskId = randomUUID();
  const firstDueDate = firstChoreDueDate(chore.startDate, chore.cadence, chore.weekday);
  transaction(db, () => {
    run(
      db,
      `INSERT INTO household_chores
         (id, household_id, title, description, cadence, weekday, next_due_date,
          created_by_member_id, assigned_to_member_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      choreId, householdId, chore.title, chore.description, chore.cadence, chore.weekday,
      firstDueDate, createdByMemberId, chore.assignedToMemberId,
    );
    run(
      db,
      `INSERT INTO household_tasks
         (id, household_id, title, description, due_date, created_by_member_id,
          assigned_to_member_id, chore_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      taskId, householdId, chore.title, chore.description, firstDueDate, createdByMemberId,
      chore.assignedToMemberId, choreId,
    );
  });
  return { choreId, taskId };
}

/** Pauses or resumes a chore. Resuming guarantees an open task for its current due date. */
export function setChoreActive(
  db: Db,
  choreId: string,
  householdId: string,
  active: boolean,
  today: string,
): { createdOccurrence: boolean } {
  return transaction(db, () => {
    const chore = get<{ nextDueDate: string }>(
      db,
      'SELECT next_due_date AS nextDueDate FROM household_chores WHERE id = ? AND household_id = ?',
      choreId,
      householdId,
    );
    if (!chore) throw new HttpError(404, 'Chore not found.');

    run(
      db,
      'UPDATE household_chores SET is_active = ?, updated_at = ? WHERE id = ? AND household_id = ?',
      active,
      nowIso(),
      choreId,
      householdId,
    );
    if (!active) return { createdOccurrence: false };

    const currentTask = get<{ status: string; isArchived: number }>(
      db,
      `SELECT status, archived_at IS NOT NULL AS isArchived FROM household_tasks
       WHERE chore_id = ? AND due_date = ?`,
      choreId,
      chore.nextDueDate,
    );
    if (currentTask?.isArchived || currentTask?.status === 'done') {
      return { createdOccurrence: advanceChore(db, choreId, chore.nextDueDate, householdId, today) };
    }
    if (!currentTask) {
      const inserted = run(db, insertOccurrenceSql, randomUUID(), chore.nextDueDate, choreId, householdId);
      return { createdOccurrence: inserted.changes > 0 };
    }
    return { createdOccurrence: false };
  });
}
