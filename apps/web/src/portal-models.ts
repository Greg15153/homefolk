export type Slot = 'breakfast' | 'lunch' | 'dinner';
export type TaskStatus = 'todo' | 'in_progress' | 'done';
export type ChoreCadence = 'daily' | 'weekly';
export type WorkoutWeightUnit = 'lb' | 'kg';
export type Scope = 'members' | 'invitations' | 'meals' | 'plan' | 'shopping' | 'tasks' | 'chores' | 'workouts' | 'history';
export type MemberRole = 'owner' | 'member';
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

export interface Page<T> {
  entries: T[];
  nextCursor: { beforeDate: string; beforeId: string } | null;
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

export interface Member {
  id: string;
  displayName: string;
  dailyCalorieTarget: number;
  role: MemberRole;
  email: string | null;
}

export interface Profile {
  id: string;
  displayName: string;
  email: string | null;
  role: MemberRole;
  dailyCalorieTarget: number;
  defaultWeightUnit: WorkoutWeightUnit;
}

export interface Invitation {
  id: string;
  email: string | null;
  createdAt: string;
  expiresAt: string;
  createdByDisplayName: string | null;
}

export interface WorkoutRoutinesResponse {
  routines: WorkoutRoutine[];
  todayCompletions: string[];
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

export interface PortalSession {
  authenticated: boolean;
  authMode: 'development' | 'oidc' | 'local';
  timeZone?: string;
  householdId?: string;
  householdName?: string;
  memberId?: string;
  displayName?: string;
  email?: string;
  role?: MemberRole;
  csrfToken?: string | null;
  loginUrl?: string;
  setupRequired?: boolean;
  setupDisplayName?: string;
  setupEmail?: string;
  members?: { id: string; displayName: string }[];
  defaultTimeZone?: string;
  error?: string;
}

export type ReminderType = 'tasks' | 'chores' | 'workouts' | 'meals';

export interface ReminderRule {
  type: ReminderType;
  enabled: boolean;
  time: string;
  days: number[];
}

export interface ReminderSettings {
  enabled: boolean;
  pausedUntil: string | null;
  rules: ReminderRule[];
}

export interface ReminderDevice {
  id: string;
  label: string;
  endpoint: string;
  createdAt: string;
  lastSuccessAt: string | null;
}

export interface RemindersResponse {
  pushAvailable: boolean;
  publicKey: string | null;
  timeZone: string;
  settings: ReminderSettings;
  devices: ReminderDevice[];
}
