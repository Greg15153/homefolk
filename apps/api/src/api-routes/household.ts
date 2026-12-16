import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { advanceChore, createChore, householdContainsMembers, setChoreActive, updateChore } from '../chores.js';
import { requireAuth, householdToday } from '../context.js';
import { all, get, nowIso, run, transaction, type Db } from '../db.js';
import { HttpError } from '../errors.js';
import { createdChores, createdTasks, updatedChores, updatedTasks } from '../metrics.js';
import {
  calorieTargetInput,
  choreActiveInput,
  createChoreInput,
  createTaskInput,
  idParams,
  taskArchiveInput,
  taskStatusInput,
  updateChoreInput,
  updateTaskInput,
} from '../schemas.js';

const taskSelect = `
  SELECT t.id, t.title, t.description, t.due_date AS dueDate, t.status,
         t.created_by_member_id AS createdByMemberId,
         creator.display_name AS createdByDisplayName,
         t.assigned_to_member_id AS assignedToMemberId,
         assignee.display_name AS assignedToDisplayName,
         chore.id AS choreId, chore.cadence AS choreCadence,
         chore.weekday AS choreWeekday,
         chore.is_active AS choreActive,
         chore.next_due_date AS choreNextDueDate,
         t.archived_at AS archivedAt,
         t.created_at AS createdAt, t.updated_at AS updatedAt
  FROM household_tasks t
  LEFT JOIN household_members creator ON creator.id = t.created_by_member_id
  LEFT JOIN household_members assignee ON assignee.id = t.assigned_to_member_id
  LEFT JOIN household_chores chore ON chore.id = t.chore_id`;

interface TaskRow {
  choreActive: number | null;
  archivedAt: string | null;
  [key: string]: unknown;
}

function mapTask(row: TaskRow, includeArchivedAt: boolean): Record<string, unknown> {
  const { archivedAt, choreActive, ...rest } = row;
  return {
    ...rest,
    choreActive: choreActive === null ? null : Boolean(choreActive),
    ...(includeArchivedAt ? { archivedAt } : {}),
  };
}

function ensureHouseholdMembers(db: Db, memberIds: string[], householdId: string): void {
  if (!householdContainsMembers(db, memberIds, householdId)) {
    throw new HttpError(400, 'Assignee must belong to this household.');
  }
}

export function registerHouseholdRoutes(app: FastifyInstance, db: Db): void {
  app.get('/api/household/tasks', async (request) => {
    const { householdId } = requireAuth(request);
    return all<TaskRow>(
      db,
      `${taskSelect}
       WHERE t.household_id = ? AND t.archived_at IS NULL
       ORDER BY CASE t.status WHEN 'todo' THEN 1 WHEN 'in_progress' THEN 2 ELSE 3 END,
                t.due_date IS NULL, t.due_date, t.created_at DESC`,
      householdId,
    ).map((row) => mapTask(row, false));
  });

  app.get('/api/household/tasks/archive', async (request) => {
    const { householdId } = requireAuth(request);
    return all<TaskRow>(
      db,
      `${taskSelect}
       WHERE t.household_id = ? AND t.archived_at IS NOT NULL
       ORDER BY t.archived_at DESC, t.created_at DESC`,
      householdId,
    ).map((row) => mapTask(row, true));
  });

  app.get('/api/household/chores', async (request) => {
    const { householdId } = requireAuth(request);
    return all<Record<string, unknown> & { isActive: number }>(
      db,
      `SELECT c.id, c.title, c.description, c.cadence, c.weekday,
              c.next_due_date AS nextDueDate,
              c.created_by_member_id AS createdByMemberId,
              creator.display_name AS createdByDisplayName,
              c.assigned_to_member_id AS assignedToMemberId,
              assignee.display_name AS assignedToDisplayName,
              c.is_active AS isActive
       FROM household_chores c
       LEFT JOIN household_members creator ON creator.id = c.created_by_member_id
       LEFT JOIN household_members assignee ON assignee.id = c.assigned_to_member_id
       WHERE c.household_id = ?
       ORDER BY c.is_active DESC, c.next_due_date, c.title`,
      householdId,
    ).map((row) => ({ ...row, isActive: Boolean(row.isActive) }));
  });

  app.post('/api/household/tasks', async (request, reply) => {
    const { householdId, memberId } = requireAuth(request);
    const parsed = createTaskInput.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid task.' });
    }
    const task = parsed.data;
    ensureHouseholdMembers(
      db,
      [memberId, ...(task.assignedToMemberId ? [task.assignedToMemberId] : [])],
      householdId,
    );
    const id = randomUUID();
    run(
      db,
      `INSERT INTO household_tasks
         (id, household_id, title, description, due_date, created_by_member_id, assigned_to_member_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      id, householdId, task.title, task.description, task.dueDate, memberId, task.assignedToMemberId,
    );
    createdTasks.add(1);
    return reply.code(201).send({ id });
  });

  app.patch('/api/household/tasks/:id/archive', async (request, reply) => {
    const context = requireAuth(request);
    const params = idParams.safeParse(request.params);
    const parsed = taskArchiveInput.safeParse(request.body);
    if (!params.success || !parsed.success) {
      return reply.code(400).send({ error: 'Choose whether to archive or restore this task.' });
    }
    const { householdId } = context;

    const createdOccurrence = transaction(db, () => {
      const task = get<{ choreId: string | null; dueDate: string | null; archivedAt: string | null }>(
        db,
        `SELECT chore_id AS choreId, due_date AS dueDate, archived_at AS archivedAt
         FROM household_tasks WHERE id = ? AND household_id = ?`,
        params.data.id,
        householdId,
      );
      if (!task) throw new HttpError(404, 'Task not found.');

      let created = false;
      if (parsed.data.archived && !task.archivedAt && task.choreId && task.dueDate) {
        created = advanceChore(db, task.choreId, task.dueDate, householdId, householdToday(context));
      }
      const timestamp = nowIso();
      run(
        db,
        `UPDATE household_tasks
         SET archived_at = CASE WHEN ? THEN COALESCE(archived_at, ?) ELSE NULL END,
             updated_at = ?
         WHERE id = ? AND household_id = ?`,
        parsed.data.archived, timestamp, timestamp, params.data.id, householdId,
      );
      return created;
    });

    if (createdOccurrence) createdTasks.add(1, { source: 'chore' });
    updatedTasks.add(1, { change: parsed.data.archived ? 'archived' : 'restored' });
    return reply.code(204).send();
  });

  app.post('/api/household/chores', async (request, reply) => {
    const { householdId, memberId } = requireAuth(request);
    const parsed = createChoreInput.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid chore.' });
    }
    const chore = parsed.data;
    if ((chore.cadence === 'weekly' && chore.weekday === null)
      || (chore.cadence === 'daily' && chore.weekday !== null)) {
      return reply.code(400).send({ error: 'Choose a weekday only for weekly chores.' });
    }
    ensureHouseholdMembers(
      db,
      [memberId, ...(chore.assignedToMemberId ? [chore.assignedToMemberId] : [])],
      householdId,
    );

    const { choreId, taskId } = createChore(db, householdId, memberId, chore);
    createdChores.add(1, { cadence: chore.cadence });
    createdTasks.add(1, { source: 'chore' });
    return reply.code(201).send({ id: taskId, choreId });
  });

  app.patch('/api/household/chores/:id', async (request, reply) => {
    const context = requireAuth(request);
    const params = idParams.safeParse(request.params);
    const parsed = choreActiveInput.safeParse(request.body);
    if (!params.success || !parsed.success) {
      return reply.code(400).send({ error: 'Choose a valid chore state.' });
    }

    const { createdOccurrence } = setChoreActive(
      db,
      params.data.id,
      context.householdId,
      parsed.data.active,
      householdToday(context),
    );
    if (createdOccurrence) createdTasks.add(1, { source: 'chore' });
    updatedChores.add(1, { action: parsed.data.active ? 'resumed' : 'paused' });
    return reply.code(204).send();
  });

  app.put('/api/household/chores/:id', async (request, reply) => {
    const { householdId } = requireAuth(request);
    const params = idParams.safeParse(request.params);
    const parsed = updateChoreInput.safeParse(request.body);
    if (!params.success || !parsed.success) {
      return reply.code(400).send({ error: parsed.success ? 'Choose a valid chore.' : parsed.error.issues[0]?.message ?? 'Invalid chore.' });
    }
    const chore = parsed.data;
    if ((chore.cadence === 'weekly' && chore.weekday === null)
      || (chore.cadence === 'daily' && chore.weekday !== null)) {
      return reply.code(400).send({ error: 'Choose a weekday only for weekly chores.' });
    }
    if (chore.assignedToMemberId) ensureHouseholdMembers(db, [chore.assignedToMemberId], householdId);

    updateChore(db, params.data.id, householdId, chore);
    updatedChores.add(1, { action: 'edited' });
    return reply.code(204).send();
  });

  app.delete('/api/household/chores/:id', async (request, reply) => {
    const { householdId } = requireAuth(request);
    const params = idParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: 'Choose a valid chore.' });

    const result = run(
      db,
      'DELETE FROM household_chores WHERE id = ? AND household_id = ?',
      params.data.id,
      householdId,
    );
    if (!result.changes) return reply.code(404).send({ error: 'Chore not found.' });

    updatedChores.add(1, { action: 'deleted' });
    return reply.code(204).send();
  });

  app.put('/api/household/tasks/:id', async (request, reply) => {
    const { householdId } = requireAuth(request);
    const params = idParams.safeParse(request.params);
    const parsed = updateTaskInput.safeParse(request.body);
    if (!params.success || !parsed.success) {
      return reply.code(400).send({
        error: parsed.success ? 'A task ID is required.' : parsed.error.issues[0]?.message ?? 'Invalid task.',
      });
    }
    const task = parsed.data;
    if (task.assignedToMemberId) ensureHouseholdMembers(db, [task.assignedToMemberId], householdId);

    transaction(db, () => {
      const current = get<{ choreId: string | null; dueDate: string | null; archivedAt: string | null }>(
        db,
        `SELECT chore_id AS choreId, due_date AS dueDate, archived_at AS archivedAt
         FROM household_tasks WHERE id = ? AND household_id = ?`,
        params.data.id,
        householdId,
      );
      if (!current || current.archivedAt) throw new HttpError(404, 'Task not found.');
      if (current.choreId && !task.dueDate) throw new HttpError(400, 'Recurring chores must have a due date.');
      if (current.choreId && task.dueDate) {
        const duplicate = get(
          db,
          'SELECT id FROM household_tasks WHERE chore_id = ? AND due_date = ? AND id <> ?',
          current.choreId,
          task.dueDate,
          params.data.id,
        );
        if (duplicate) throw new HttpError(409, 'A chore occurrence already exists on that date.');
      }

      const timestamp = nowIso();
      run(
        db,
        `UPDATE household_tasks
         SET title = ?, description = ?, due_date = ?, assigned_to_member_id = ?, updated_at = ?
         WHERE id = ? AND household_id = ?`,
        task.title, task.description, task.dueDate, task.assignedToMemberId, timestamp,
        params.data.id, householdId,
      );
      if (current.choreId && current.dueDate && task.dueDate) {
        run(
          db,
          `UPDATE household_chores
           SET title = ?, description = ?, assigned_to_member_id = ?, next_due_date = ?, updated_at = ?
           WHERE id = ? AND household_id = ? AND next_due_date = ?`,
          task.title, task.description, task.assignedToMemberId, task.dueDate, timestamp,
          current.choreId, householdId, current.dueDate,
        );
      }
    });
    updatedTasks.add(1, { change: 'details' });
    return reply.code(204).send();
  });

  app.patch('/api/household/tasks/:id/status', async (request, reply) => {
    const context = requireAuth(request);
    const params = idParams.safeParse(request.params);
    const parsed = taskStatusInput.safeParse(request.body);
    if (!params.success || !parsed.success) {
      return reply.code(400).send({ error: 'Choose a valid task status.' });
    }
    const { householdId } = context;

    const createdOccurrence = transaction(db, () => {
      const current = get<{ choreId: string | null; dueDate: string | null; archivedAt: string | null }>(
        db,
        `SELECT chore_id AS choreId, due_date AS dueDate, archived_at AS archivedAt
         FROM household_tasks WHERE id = ? AND household_id = ?`,
        params.data.id,
        householdId,
      );
      if (!current || current.archivedAt) throw new HttpError(404, 'Task not found.');

      run(
        db,
        'UPDATE household_tasks SET status = ?, updated_at = ? WHERE id = ? AND household_id = ?',
        parsed.data.status, nowIso(), params.data.id, householdId,
      );
      return parsed.data.status === 'done' && current.choreId && current.dueDate
        ? advanceChore(db, current.choreId, current.dueDate, householdId, householdToday(context))
        : false;
    });
    if (createdOccurrence) createdTasks.add(1, { source: 'chore' });
    updatedTasks.add(1, { change: 'status' });
    return reply.code(204).send();
  });

  app.put('/api/household/members/:id/calorie-target', async (request, reply) => {
    const { householdId, memberId } = requireAuth(request);
    const params = idParams.safeParse(request.params);
    const body = calorieTargetInput.safeParse(request.body);
    if (!params.success || !body.success) {
      return reply.code(400).send({ error: 'Daily calorie target must be a positive whole number.' });
    }
    if (params.data.id !== memberId) {
      return reply.code(403).send({ error: 'You can only update your own calorie target.' });
    }

    const result = run(
      db,
      'UPDATE household_members SET daily_calorie_target = ? WHERE id = ? AND household_id = ?',
      body.data.dailyCalorieTarget, memberId, householdId,
    );
    if (!result.changes) return reply.code(404).send({ error: 'Household member not found.' });
    return reply.code(204).send();
  });
}
