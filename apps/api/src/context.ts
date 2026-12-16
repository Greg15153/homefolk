import type { FastifyRequest } from 'fastify';
import { HttpError } from './errors.js';

export interface AuthContext {
  householdId: string;
  householdName: string;
  timeZone: string;
  memberId: string;
  displayName: string;
  email: string | null;
  role: 'owner' | 'member';
  csrfToken: string | null;
}

declare module 'fastify' {
  interface FastifyRequest {
    authContext: AuthContext | null;
  }
}

export function requireAuth(request: FastifyRequest): AuthContext {
  if (!request.authContext) throw new HttpError(401, 'Sign in to continue.');
  return request.authContext;
}

export function requireOwner(request: FastifyRequest, message: string): AuthContext {
  const context = requireAuth(request);
  if (context.role !== 'owner') throw new HttpError(403, message);
  return context;
}

export function isValidTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export function householdDate(timeZone: string, date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}-${values.day}`;
}

export function householdToday(context: Pick<AuthContext, 'timeZone'>, date = new Date()): string {
  return householdDate(context.timeZone, date);
}
