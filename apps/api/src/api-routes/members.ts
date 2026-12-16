import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { AuthMode } from '../config.js';
import { isValidTimeZone, requireAuth, requireOwner } from '../context.js';
import { all, get, isoAfter, nowIso, run, transaction, type Db } from '../db.js';
import { HttpError } from '../errors.js';
import { createLocalMember, duplicateNameMessage, isDisplayNameTaken } from '../household.js';
import type { HouseholdEventHub } from '../realtime.js';
import { householdSettingsInput, idParams, invitationInput, memberCreateInput, memberRoleInput, profileInput } from '../schemas.js';
import { hashToken, newToken } from '../tokens.js';

const invitationDurationMs = 1000 * 60 * 60 * 24 * 7;

function ownerCount(db: Db, householdId: string): number {
  return Number(get<{ total: number }>(
    db,
    "SELECT count(*) AS total FROM household_members WHERE household_id = ? AND role = 'owner'",
    householdId,
  )?.total ?? 0);
}

export interface MemberRouteOptions {
  authMode: AuthMode;
  publicBaseUrl: string | undefined;
}

export function registerMemberRoutes(
  app: FastifyInstance,
  db: Db,
  eventHub: HouseholdEventHub,
  options: MemberRouteOptions,
): void {
  app.get('/api/members', async (request) => {
    const context = requireAuth(request);
    return all<{ email: string | null } & Record<string, unknown>>(
      db,
      `SELECT id, display_name AS displayName, daily_calorie_target AS dailyCalorieTarget, role, email
       FROM household_members
       WHERE household_id = ?
       ORDER BY display_name COLLATE NOCASE, id`,
      context.householdId,
    ).map((member) => ({ ...member, email: context.role === 'owner' ? member.email : null }));
  });

  const loadProfile = (memberId: string, householdId: string) => get<Record<string, unknown>>(
    db,
    `SELECT id, display_name AS displayName, email, role,
            daily_calorie_target AS dailyCalorieTarget, default_weight_unit AS defaultWeightUnit
     FROM household_members
     WHERE id = ? AND household_id = ?`,
    memberId,
    householdId,
  );

  app.get('/api/profile', async (request, reply) => {
    const { memberId, householdId } = requireAuth(request);
    const profile = loadProfile(memberId, householdId);
    if (!profile) return reply.code(404).send({ error: 'Household member not found.' });
    return profile;
  });

  app.patch('/api/profile', async (request, reply) => {
    const { memberId, householdId } = requireAuth(request);
    const body = profileInput.safeParse(request.body);
    if (!body.success) {
      return reply.code(400).send({ error: body.error.issues[0]?.message ?? 'Check your profile details.' });
    }
    const { displayName, dailyCalorieTarget, defaultWeightUnit } = body.data;
    if (displayName !== undefined && options.authMode === 'local'
      && isDisplayNameTaken(db, householdId, displayName, memberId)) {
      return reply.code(409).send({ error: duplicateNameMessage });
    }
    const result = run(
      db,
      `UPDATE household_members
       SET display_name = COALESCE(?, display_name),
           daily_calorie_target = COALESCE(?, daily_calorie_target),
           default_weight_unit = COALESCE(?, default_weight_unit)
       WHERE id = ? AND household_id = ?`,
      displayName ?? null,
      dailyCalorieTarget ?? null,
      defaultWeightUnit ?? null,
      memberId,
      householdId,
    );
    if (!result.changes) return reply.code(404).send({ error: 'Household member not found.' });
    return reply.code(204).send();
  });

  app.patch('/api/household', async (request, reply) => {
    const { householdId } = requireOwner(request, 'Only household owners can change household settings.');
    const body = householdSettingsInput.safeParse(request.body);
    if (!body.success) {
      return reply.code(400).send({ error: body.error.issues[0]?.message ?? 'Check the household settings.' });
    }
    if (body.data.timeZone !== undefined && !isValidTimeZone(body.data.timeZone)) {
      return reply.code(400).send({ error: 'Choose a valid IANA time zone, such as America/New_York.' });
    }
    run(
      db,
      'UPDATE households SET name = COALESCE(?, name), time_zone = COALESCE(?, time_zone) WHERE id = ?',
      body.data.name ?? null,
      body.data.timeZone ?? null,
      householdId,
    );
    return reply.code(204).send();
  });

  app.post('/api/members', async (request, reply) => {
    const { householdId } = requireAuth(request);
    if (options.authMode !== 'local') return reply.code(404).send({ error: 'Members are added by invitation.' });
    const body = memberCreateInput.safeParse(request.body);
    if (!body.success) {
      return reply.code(400).send({ error: body.error.issues[0]?.message ?? 'Enter a name.' });
    }
    const id = transaction(db, () => {
      if (isDisplayNameTaken(db, householdId, body.data.displayName)) throw new HttpError(409, duplicateNameMessage);
      return createLocalMember(db, householdId, body.data.displayName);
    });
    return reply.code(201).send({ id });
  });

  app.patch('/api/members/:id', async (request, reply) => {
    const context = requireOwner(request, 'Only household owners can change roles.');
    const params = idParams.safeParse(request.params);
    const body = memberRoleInput.safeParse(request.body);
    if (!params.success || !body.success) {
      return reply.code(400).send({ error: 'Choose owner or member.' });
    }

    transaction(db, () => {
      const target = get<{ role: string }>(
        db,
        'SELECT role FROM household_members WHERE id = ? AND household_id = ?',
        params.data.id,
        context.householdId,
      );
      if (!target) throw new HttpError(404, 'Household member not found.');
      if (target.role === 'owner' && body.data.role === 'member' && ownerCount(db, context.householdId) <= 1) {
        throw new HttpError(409, 'A household needs at least one owner.');
      }
      run(
        db,
        'UPDATE household_members SET role = ? WHERE id = ? AND household_id = ?',
        body.data.role,
        params.data.id,
        context.householdId,
      );
    });
    return reply.code(204).send();
  });

  app.delete('/api/members/:id', async (request, reply) => {
    const context = requireOwner(request, 'Only household owners can remove members.');
    const params = idParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: 'A member ID is required.' });
    if (params.data.id === context.memberId) {
      return reply.code(409).send({ error: 'You cannot remove yourself from the household.' });
    }

    transaction(db, () => {
      const target = get<{ role: string }>(
        db,
        'SELECT role FROM household_members WHERE id = ? AND household_id = ?',
        params.data.id,
        context.householdId,
      );
      if (!target) throw new HttpError(404, 'Household member not found.');
      if (target.role === 'owner' && ownerCount(db, context.householdId) <= 1) {
        throw new HttpError(409, 'A household needs at least one owner.');
      }
      run(db, 'DELETE FROM portal_sessions WHERE member_id = ?', params.data.id);
      run(db, 'DELETE FROM household_members WHERE id = ? AND household_id = ?', params.data.id, context.householdId);
    });
    eventHub.disconnectMember(context.householdId, params.data.id);
    return reply.code(204).send();
  });

  app.get('/api/invitations', async (request) => {
    const context = requireOwner(request, 'Only household owners can manage invitations.');
    if (options.authMode === 'local') return [];
    return all(
      db,
      `SELECT i.id, i.email, i.created_at AS createdAt, i.expires_at AS expiresAt,
              creator.display_name AS createdByDisplayName
       FROM household_invitations i
       LEFT JOIN household_members creator ON creator.id = i.created_by_member_id
       WHERE i.household_id = ? AND i.accepted_at IS NULL AND i.expires_at > ?
       ORDER BY i.created_at DESC, i.id`,
      context.householdId,
      nowIso(),
    );
  });

  app.post('/api/invitations', async (request, reply) => {
    const context = requireOwner(request, 'Only household owners can invite members.');
    if (options.authMode !== 'oidc') {
      return reply.code(409).send({
        error: options.authMode === 'local'
          ? 'Invitations are only used with Google sign-in.'
          : 'Invitations require OIDC authentication.',
      });
    }
    const parsed = invitationInput.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: 'Enter a valid email address.' });

    const token = newToken();
    const id = randomUUID();
    run(
      db,
      `INSERT INTO household_invitations (id, token_hash, household_id, created_by_member_id, email, expires_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      id,
      hashToken(token),
      context.householdId,
      context.memberId,
      parsed.data.email?.toLowerCase() ?? null,
      isoAfter(invitationDurationMs),
    );
    const inviteUrl = new URL('/auth/login', options.publicBaseUrl!);
    inviteUrl.searchParams.set('invite', token);
    return reply.code(201).send({ id, inviteUrl: inviteUrl.href });
  });

  app.delete('/api/invitations/:id', async (request, reply) => {
    const context = requireOwner(request, 'Only household owners can manage invitations.');
    const params = idParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: 'An invitation ID is required.' });
    const result = run(
      db,
      'DELETE FROM household_invitations WHERE id = ? AND household_id = ?',
      params.data.id,
      context.householdId,
    );
    if (!result.changes) return reply.code(404).send({ error: 'Invitation not found.' });
    return reply.code(204).send();
  });
}
