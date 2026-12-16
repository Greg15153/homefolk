export type PageId =
  | 'planner' | 'history' | 'board' | 'chores' | 'my-day' | 'workouts' | 'workout-history' | 'members' | 'profile';
export type SectionId = PageId | 'recipes' | 'shopping';
export type NavGroup = 'my-day' | 'workouts' | 'household' | 'planner';

export interface Route {
  page: PageId;
  section: SectionId;
}

const routes: Record<string, Route> = {
  '#planner': { page: 'planner', section: 'planner' },
  '#recipes': { page: 'planner', section: 'recipes' },
  '#shopping': { page: 'planner', section: 'shopping' },
  '#history': { page: 'history', section: 'history' },
  '#board': { page: 'board', section: 'board' },
  '#chores': { page: 'chores', section: 'chores' },
  '#my-day': { page: 'my-day', section: 'my-day' },
  '#workouts': { page: 'workouts', section: 'workouts' },
  '#workout-history': { page: 'workout-history', section: 'workout-history' },
  '#members': { page: 'members', section: 'members' },
  '#profile': { page: 'profile', section: 'profile' },
};

export const defaultRoute: Route = { page: 'planner', section: 'planner' };

export const documentTitles: Record<SectionId, string> = {
  planner: 'Household — Meal planner',
  recipes: 'Household — Recipes',
  shopping: 'Household — Shopping list',
  history: 'Household — Meal history',
  board: 'Household — Board',
  chores: 'Household — Chores',
  'my-day': 'Household — My Day',
  workouts: 'Household — Workout plans',
  'workout-history': 'Household — Workout history',
  members: 'Household — Members',
  profile: 'Household — Your profile',
};

/** An empty hash is the planner; other unknown hashes (such as the skip link) keep the current page. */
export function routeFromHash(hash: string, current: Route): Route {
  if (!hash) return defaultRoute;
  return routes[hash] ?? current;
}

export function navGroup(page: PageId): NavGroup | null {
  switch (page) {
    case 'my-day': return 'my-day';
    case 'workouts':
    case 'workout-history': return 'workouts';
    case 'board':
    case 'chores': return 'household';
    case 'members':
    case 'profile': return null;
    default: return 'planner';
  }
}
