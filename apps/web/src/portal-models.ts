export type Slot = 'breakfast' | 'lunch' | 'dinner';
export type TaskStatus = 'todo' | 'in_progress' | 'done';
export type ChoreCadence = 'daily' | 'weekly';
export type WorkoutWeightUnit = 'lb' | 'kg';
export type PortalPage = 'planner' | 'history' | 'board' | 'chores' | 'my-day' | 'workouts' | 'workout-history';
export type PortalSection = 'planner' | 'recipes' | 'shopping' | 'history' | 'board' | 'chores' | 'my-day' | 'workouts' | 'workout-history';
export type ThemePreference = 'system' | 'light' | 'dark';

export interface HouseholdTask {
  id: string;
  title: string;
  description: string;
  dueDate: string | null;
  status: TaskStatus;
  createdByMemberId: string | null;
  createdByDisplayName: string | null;
  assignedToMemberId: string | null;
  assignedToDisplayName: string | null;
  choreId?: string | null;
  choreCadence?: ChoreCadence | null;
  choreWeekday?: number | null;
  choreActive?: boolean | null;
  choreNextDueDate?: string | null;
  archivedAt?: string | null;
}

export interface HouseholdChore {
  id: string;
  title: string;
  description: string;
  cadence: ChoreCadence;
  weekday: number | null;
  nextDueDate: string;
  createdByMemberId: string;
  createdByDisplayName: string | null;
  assignedToMemberId: string | null;
  assignedToDisplayName: string | null;
  isActive: boolean;
}

export interface WorkoutExercise {
  id: string;
  name: string;
  sets: number;
  reps: number;
  weight: number;
  focusTags: string[];
}

export interface WorkoutRoutine {
  id: string;
  name: string;
  memberId: string;
  memberName: string;
  scheduleDays: number[];
  weightUnit: WorkoutWeightUnit;
  isActive: boolean;
  exercises: WorkoutExercise[];
}

export interface WorkoutCompletionExercise extends Omit<WorkoutExercise, 'id'> {
  weightUnit: WorkoutWeightUnit;
}

export interface WorkoutCompletion {
  id: string;
  routineId: string | null;
  memberName: string;
  routineName: string;
  date: string;
  completedAt: string;
  exercises: WorkoutCompletionExercise[];
}

export interface WorkoutHistoryPage {
  entries: WorkoutCompletion[];
  nextCursor: { beforeDate: string; beforeId: string } | null;
}

export interface Member {
  id: string;
  displayName: string;
  dailyCalorieTarget: number;
}

export interface Ingredient {
  name: string;
  variant: string;
  quantity: number;
  unit: string;
}

export interface Meal {
  id: string;
  name: string;
  description: string;
  photoUrl: string | null;
  sourceUrl: string | null;
  servings: number;
  caloriesPerServing: number;
  ingredients: Ingredient[];
  steps?: string[];
  averageRating: number | null;
  ratingCount: number;
}

export interface HistoryEntry {
  id: string;
  mealId: string;
  date: string;
  slot: Slot;
  servings: number;
  mealName: string;
  photoUrl: string | null;
  caloriesPerServing: number;
  portions: { memberId: string; displayName: string; servings: number; calories: number }[];
  ratings: { memberId: string; displayName: string; rating: number }[];
  averageRating: number | null;
  ratingCount: number;
}

export interface HistoryPage {
  entries: HistoryEntry[];
  nextCursor: { beforeDate: string; beforeId: string } | null;
}

export interface Portion {
  memberId: string;
  servings: number;
}

export interface PlanEntry {
  id: string;
  mealId: string;
  date: string;
  slot: Slot;
  servings: number;
  portions: Portion[];
}

export interface ShoppingItem {
  key: string;
  name: string;
  variant: string;
  unit: string;
  quantity: number;
  sources: string[];
  checked: boolean;
}

export interface PortalData {
  household: { id: string; name: string; memberId: string; members: Member[] };
  meals: Meal[];
  entries: PlanEntry[];
  shoppingItems: ShoppingItem[];
  tasks: HouseholdTask[];
  chores: HouseholdChore[];
  workoutRoutines: WorkoutRoutine[];
  todayWorkoutCompletions: string[];
}

export interface PortalSession {
  authenticated: boolean;
  authMode: 'development' | 'oidc';
  timeZone?: string;
  householdId?: string;
  householdName?: string;
  memberId?: string;
  displayName?: string;
  role?: 'owner' | 'member';
  csrfToken?: string | null;
  loginUrl?: string;
  setupRequired?: boolean;
  setupDisplayName?: string;
  setupEmail?: string;
  error?: string;
}
