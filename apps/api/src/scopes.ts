export const allScopes = [
  'members',
  'invitations',
  'meals',
  'plan',
  'shopping',
  'tasks',
  'chores',
  'workouts',
  'history',
] as const;

export type Scope = (typeof allScopes)[number];

function hasPrefix(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`);
}

/** Maps a successful write request to the data areas other clients must refetch. */
export function deriveScopes(method: string, url: string): Scope[] {
  const path = url.split('?', 1)[0] ?? url;
  const verb = method.toUpperCase();

  if (hasPrefix(path, '/api/reminders')) return [];
  if (verb === 'DELETE' && /^\/api\/members\/[^/]+\/?$/.test(path)) return [...allScopes];
  if (hasPrefix(path, '/api/meals')) return ['meals', 'plan', 'shopping', 'history'];
  if (verb === 'PUT' && /^\/api\/plan-entries\/[^/]+\/ratings\/?$/.test(path)) return ['meals', 'history'];
  if (hasPrefix(path, '/api/plan-entries')) return ['plan', 'shopping', 'history'];
  if (hasPrefix(path, '/api/shopping-list')) return ['shopping'];
  if (hasPrefix(path, '/api/household/tasks')) return ['tasks', 'chores'];
  if (hasPrefix(path, '/api/household/chores')) return ['chores', 'tasks'];
  if (hasPrefix(path, '/api/profile') || path === '/api/household') return ['members'];
  if (hasPrefix(path, '/api/household/members') || hasPrefix(path, '/api/members')) return ['members'];
  if (hasPrefix(path, '/api/invitations')) return ['invitations'];
  if (hasPrefix(path, '/api/workout-routines')) return ['workouts'];
  return [...allScopes];
}
