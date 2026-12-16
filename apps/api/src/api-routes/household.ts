import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import { firstChoreDueDate } from '../domain.js';
import { advanceChore, choreActiveInput, createChoreInput, createTaskInput, createdChores, createdTasks, getHouseholdDate, getHouseholdId, householdContainsMembers, taskArchiveInput, taskStatusInput, updateTaskInput, updatedChores, updatedTasks } from './definitions.js';

export function registerHouseholdRoutes(app: FastifyInstance, pool: Pool): void {
  app.post('/api/household/tasks', async (request, reply) => {
    const householdId = getHouseholdId(request);
    const parsed = createTaskInput.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid task.' });
    }
    const task = parsed.data;
    const memberIds = [request.authContext!.memberId, ...(task.assignedToMemberId ? [task.assignedToMemberId] : [])];
    if (!(await householdContainsMembers(pool, memberIds, householdId))) {
      return reply.code(400).send({ error: 'Assignee must belong to this household.' });
    }
    const result = await pool.query(
      `INSERT INTO household_tasks
         (id, household_id, title, description, due_date, created_by_member_id, assigned_to_member_id)
       VALUES ($1, $2, $3, $4, $5::date, $6, $7)
       RETURNING id`,
      [randomUUID(), householdId, task.title, task.description, task.dueDate, request.authContext!.memberId, task.assignedToMemberId],
    );
    createdTasks.add(1);
    return reply.code(201).send({ id: result.rows[0].id });
  });

  app.get('/api/household/tasks/archive', async (request, reply) => {
    const householdId = getHouseholdId(request);
    const result = await pool.query(
      `SELECT t.id, t.title, t.description, t.due_date::text AS "dueDate", t.status,
              t.created_by_member_id AS "createdByMemberId",
              creator.display_name AS "createdByDisplayName",
              t.assigned_to_member_id AS "assignedToMemberId",
              assignee.display_name AS "assignedToDisplayName",
              chore.id AS "choreId", chore.cadence AS "choreCadence",
              chore.weekday AS "choreWeekday",
              chore.is_active AS "choreActive",
              chore.next_due_date::text AS "choreNextDueDate",
              t.archived_at AS "archivedAt",
              t.created_at AS "createdAt", t.updated_at AS "updatedAt"
       FROM household_tasks t
       LEFT JOIN household_members creator ON creator.id = t.created_by_member_id
       LEFT JOIN household_members assignee ON assignee.id = t.assigned_to_member_id
       LEFT JOIN household_chores chore ON chore.id = t.chore_id
       WHERE t.household_id = $1 AND t.archived_at IS NOT NULL
       ORDER BY t.archived_at DESC, t.created_at DESC`,
      [householdId],
    );
    return reply.send(result.rows);
  });

  app.patch('/api/household/tasks/:id/archive', async (request, reply) => {
    const householdId = getHouseholdId(request);
    const params = z.object({ id: z.string().min(1) }).safeParse(request.params);
    const parsed = taskArchiveInput.safeParse(request.body);
    if (!params.success || !parsed.success) {
      return reply.code(400).send({ error: 'Choose whether to archive or restore this task.' });
    }
  
    const client = await pool.connect();
    let createdOccurrence = false;
    try {
      await client.query('BEGIN');
      const result = await client.query<{
        choreId: string | null;
        dueDate: string | null;
        archivedAt: string | null;
      }>(
        `SELECT chore_id AS "choreId", due_date::text AS "dueDate",
                archived_at::text AS "archivedAt"
         FROM household_tasks
         WHERE id = $1 AND household_id = $2
         FOR UPDATE`,
        [params.data.id, householdId],
      );
      const task = result.rows[0];
      if (!task) {
        await client.query('ROLLBACK');
        return reply.code(404).send({ error: 'Task not found.' });
      }
  
      if (parsed.data.archived && !task.archivedAt && task.choreId && task.dueDate) {
        const choreResult = await client.query<{ isActive: boolean; nextDueDate: string }>(
          `SELECT is_active AS "isActive", next_due_date::text AS "nextDueDate"
           FROM household_chores
           WHERE id = $1 AND household_id = $2
           FOR UPDATE`,
          [task.choreId, householdId],
        );
        const chore = choreResult.rows[0];
        if (chore?.isActive && chore.nextDueDate === task.dueDate) {
          createdOccurrence = await advanceChore(client, task.choreId, task.dueDate, householdId, getHouseholdDate(request));
        }
      }
  
      await client.query(
        `UPDATE household_tasks
         SET archived_at = CASE WHEN $1 THEN COALESCE(archived_at, now()) ELSE NULL END,
             updated_at = now()
         WHERE id = $2 AND household_id = $3`,
        [parsed.data.archived, params.data.id, householdId],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  
    if (createdOccurrence) createdTasks.add(1, { source: 'chore' });
    updatedTasks.add(1, { change: parsed.data.archived ? 'archived' : 'restored' });
    return reply.code(204).send();
  });

  app.post('/api/household/chores', async (request, reply) => {
    const householdId = getHouseholdId(request);
    const parsed = createChoreInput.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid chore.' });
    }
    const chore = parsed.data;
    if ((chore.cadence === 'weekly' && chore.weekday === null)
      || (chore.cadence === 'daily' && chore.weekday !== null)) {
      return reply.code(400).send({ error: 'Choose a weekday only for weekly chores.' });
    }
    const memberIds = [request.authContext!.memberId, ...(chore.assignedToMemberId ? [chore.assignedToMemberId] : [])];
    if (!(await householdContainsMembers(pool, memberIds, householdId))) {
      return reply.code(400).send({ error: 'Assignee must belong to this household.' });
    }
  
    const choreId = randomUUID();
    const taskId = randomUUID();
    const firstDueDate = firstChoreDueDate(chore.startDate, chore.cadence, chore.weekday);
    await pool.query(
      `WITH created_chore AS (
         INSERT INTO household_chores
           (id, household_id, title, description, cadence, weekday, next_due_date,
            created_by_member_id, assigned_to_member_id)
         VALUES ($1, $2, $3, $4, $5, $6, $9::date, $7, $8)
         RETURNING id
       )
       INSERT INTO household_tasks
         (id, household_id, title, description, due_date, created_by_member_id,
          assigned_to_member_id, chore_id)
       SELECT $10, $2, $3, $4, $9::date, $7, $8, id
       FROM created_chore`,
      [
        choreId, householdId, chore.title, chore.description, chore.cadence, chore.weekday,
        request.authContext!.memberId, chore.assignedToMemberId, firstDueDate, taskId,
      ],
    );
    createdChores.add(1, { cadence: chore.cadence });
    createdTasks.add(1, { source: 'chore' });
    return reply.code(201).send({ id: taskId, choreId });
  });

  app.patch('/api/household/chores/:id', async (request, reply) => {
    const householdId = getHouseholdId(request);
    const params = z.object({ id: z.string().min(1) }).safeParse(request.params);
    const parsed = choreActiveInput.safeParse(request.body);
    if (!params.success || !parsed.success) {
      return reply.code(400).send({ error: 'Choose a valid chore state.' });
    }
  
    const client = await pool.connect();
    let createdOccurrence = false;
    try {
      await client.query('BEGIN');
      const result = await client.query<{ nextDueDate: string }>(
        `SELECT next_due_date::text AS "nextDueDate"
         FROM household_chores
         WHERE id = $1 AND household_id = $2
         FOR UPDATE`,
        [params.data.id, householdId],
      );
      const chore = result.rows[0];
      if (!chore) {
        await client.query('ROLLBACK');
        return reply.code(404).send({ error: 'Chore not found.' });
      }
  
      await client.query(
        `UPDATE household_chores SET is_active = $1, updated_at = now()
         WHERE id = $2 AND household_id = $3`,
        [parsed.data.active, params.data.id, householdId],
      );
  
      if (parsed.data.active) {
        const currentTask = await client.query<{ status: string; isArchived: boolean }>(
          `SELECT status, archived_at IS NOT NULL AS "isArchived" FROM household_tasks
           WHERE chore_id = $1 AND due_date = $2::date
           FOR UPDATE`,
          [params.data.id, chore.nextDueDate],
        );
        if (currentTask.rows[0]?.isArchived || currentTask.rows[0]?.status === 'done') {
          createdOccurrence = await advanceChore(client, params.data.id, chore.nextDueDate, householdId, getHouseholdDate(request));
        } else if (!currentTask.rows[0]) {
          const inserted = await client.query(
            `INSERT INTO household_tasks
               (id, household_id, title, description, due_date, created_by_member_id,
                assigned_to_member_id, chore_id)
             SELECT $1, c.household_id, c.title, c.description, c.next_due_date,
                    c.created_by_member_id, c.assigned_to_member_id, c.id
             FROM household_chores c
             WHERE c.id = $2 AND c.household_id = $3 AND c.is_active
             ON CONFLICT (chore_id, due_date) WHERE chore_id IS NOT NULL DO NOTHING`,
            [randomUUID(), params.data.id, householdId],
          );
          createdOccurrence = (inserted.rowCount ?? 0) > 0;
        }
      }
  
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  
    if (createdOccurrence) createdTasks.add(1, { source: 'chore' });
    updatedChores.add(1, { action: parsed.data.active ? 'resumed' : 'paused' });
    return reply.code(204).send();
  });

  app.delete('/api/household/chores/:id', async (request, reply) => {
    const householdId = getHouseholdId(request);
    const params = z.object({ id: z.string().min(1) }).safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: 'Choose a valid chore.' });
  
    const result = await pool.query(
      'DELETE FROM household_chores WHERE id = $1 AND household_id = $2',
      [params.data.id, householdId],
    );
    if (!result.rowCount) return reply.code(404).send({ error: 'Chore not found.' });
  
    updatedChores.add(1, { action: 'deleted' });
    return reply.code(204).send();
  });

  app.put('/api/household/tasks/:id', async (request, reply) => {
    const householdId = getHouseholdId(request);
    const params = z.object({ id: z.string().min(1) }).safeParse(request.params);
    const parsed = updateTaskInput.safeParse(request.body);
    if (!params.success || !parsed.success) {
      return reply.code(400).send({ error: parsed.success ? 'A task ID is required.' : parsed.error.issues[0]?.message ?? 'Invalid task.' });
    }
    const task = parsed.data;
    if (task.assignedToMemberId && !(await householdContainsMembers(pool, [task.assignedToMemberId], householdId))) {
      return reply.code(400).send({ error: 'Assignee must belong to this household.' });
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const existing = await client.query<{
        choreId: string | null;
        dueDate: string | null;
        archivedAt: string | null;
      }>(
        `SELECT chore_id AS "choreId", due_date::text AS "dueDate",
                archived_at::text AS "archivedAt"
         FROM household_tasks
         WHERE id = $1 AND household_id = $2
         FOR UPDATE`,
        [params.data.id, householdId],
      );
      const currentTask = existing.rows[0];
      if (!currentTask || currentTask.archivedAt) {
        await client.query('ROLLBACK');
        return reply.code(404).send({ error: 'Task not found.' });
      }
      if (currentTask.choreId && !task.dueDate) {
        await client.query('ROLLBACK');
        return reply.code(400).send({ error: 'Recurring chores must have a due date.' });
      }
      if (currentTask.choreId && task.dueDate) {
        const duplicate = await client.query(
          `SELECT id FROM household_tasks
           WHERE chore_id = $1 AND due_date = $2::date AND id <> $3`,
          [currentTask.choreId, task.dueDate, params.data.id],
        );
        if (duplicate.rows.length > 0) {
          await client.query('ROLLBACK');
          return reply.code(409).send({ error: 'A chore occurrence already exists on that date.' });
        }
      }
  
      await client.query(
        `UPDATE household_tasks
         SET title = $1, description = $2, due_date = $3::date,
             assigned_to_member_id = $4, updated_at = now()
         WHERE id = $5 AND household_id = $6`,
        [task.title, task.description, task.dueDate, task.assignedToMemberId, params.data.id, householdId],
      );
      if (currentTask.choreId && currentTask.dueDate && task.dueDate) {
        await client.query(
          `UPDATE household_chores
           SET title = $1, description = $2, assigned_to_member_id = $3,
               next_due_date = $4::date,
               updated_at = now()
           WHERE id = $5 AND household_id = $6 AND next_due_date = $7::date`,
          [
            task.title, task.description, task.assignedToMemberId, task.dueDate,
            currentTask.choreId, householdId, currentTask.dueDate,
          ],
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    updatedTasks.add(1, { change: 'details' });
    return reply.code(204).send();
  });

  app.patch('/api/household/tasks/:id/status', async (request, reply) => {
    const householdId = getHouseholdId(request);
    const params = z.object({ id: z.string().min(1) }).safeParse(request.params);
    const parsed = taskStatusInput.safeParse(request.body);
    if (!params.success || !parsed.success) {
      return reply.code(400).send({ error: 'Choose a valid task status.' });
    }
    const client = await pool.connect();
    let createdOccurrence = false;
    try {
      await client.query('BEGIN');
      const result = await client.query<{
        choreId: string | null;
        dueDate: string | null;
        archivedAt: string | null;
      }>(
        `SELECT chore_id AS "choreId", due_date::text AS "dueDate",
                archived_at::text AS "archivedAt"
         FROM household_tasks
         WHERE id = $1 AND household_id = $2
         FOR UPDATE`,
        [params.data.id, householdId],
      );
      const currentTask = result.rows[0];
      if (!currentTask || currentTask.archivedAt) {
        await client.query('ROLLBACK');
        return reply.code(404).send({ error: 'Task not found.' });
      }
  
      await client.query(
        `UPDATE household_tasks SET status = $1, updated_at = now()
         WHERE id = $2 AND household_id = $3`,
        [parsed.data.status, params.data.id, householdId],
      );
      if (parsed.data.status === 'done' && currentTask.choreId && currentTask.dueDate) {
        createdOccurrence = await advanceChore(client, currentTask.choreId, currentTask.dueDate, householdId, getHouseholdDate(request));
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    if (createdOccurrence) createdTasks.add(1, { source: 'chore' });
    updatedTasks.add(1, { change: 'status' });
    return reply.code(204).send();
  });

  app.put('/api/household/members/:id/calorie-target', async (request, reply) => {
    const householdId = getHouseholdId(request);
    const parsed = z.object({
      id: z.string().min(1),
    }).safeParse(request.params);
    const body = z.object({ dailyCalorieTarget: z.number().int().positive().max(10000) }).safeParse(request.body);
    if (!parsed.success || !body.success) {
      return reply.code(400).send({ error: 'Daily calorie target must be a positive whole number.' });
    }
  
    if (parsed.data.id !== request.authContext!.memberId) {
      return reply.code(403).send({ error: 'You can only update your own calorie target.' });
    }
    const result = await pool.query(
      'UPDATE household_members SET daily_calorie_target = $1 WHERE id = $2 AND household_id = $3',
      [body.data.dailyCalorieTarget, request.authContext!.memberId, householdId],
    );
    if (result.rowCount === 0) {
      return reply.code(404).send({ error: 'Household member not found.' });
    }
    return reply.code(204).send();
  });
}
