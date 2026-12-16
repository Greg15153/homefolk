import type { HouseholdTask, Meal, PlanEntry, Slot, TaskStatus } from './portal-models.js';

export const slots: readonly Slot[] = ['breakfast', 'lunch', 'dinner'];
export const slotLabels: Record<Slot, string> = { breakfast: 'Breakfast', lunch: 'Lunch', dinner: 'Dinner' };
export const taskStatuses: readonly TaskStatus[] = ['todo', 'in_progress', 'done'];
export const taskStatusLabels: Record<TaskStatus, string> = { todo: 'To do', in_progress: 'In progress', done: 'Done' };
export const weekdayLabels = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;
export const workoutWeekdayOrder = [1, 2, 3, 4, 5, 6, 0] as const;

export function mondayOf(date: Date): Date {
  const monday = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  return monday;
}

export function addDays(date: Date, days: number): Date {
  const shifted = new Date(date);
  shifted.setDate(shifted.getDate() + days);
  return shifted;
}

export function dateKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function parseDateKey(key: string): Date {
  return new Date(`${key}T00:00:00`);
}

export function formatQuantity(quantity: number): string {
  return Number.isInteger(quantity) ? quantity.toString() : Number(quantity.toFixed(2)).toString();
}

export function formatDate(value: string, options: Intl.DateTimeFormatOptions): string {
  return parseDateKey(value).toLocaleDateString(undefined, options);
}

export function caloriesForDate(
  entries: readonly PlanEntry[],
  meals: readonly Meal[],
  memberId: string,
  date: string,
): number {
  return entries
    .filter((entry) => entry.date === date)
    .reduce((sum, entry) => {
      const meal = meals.find((item) => item.id === entry.mealId);
      const portion = entry.portions.find((item) => item.memberId === memberId);
      return sum + (meal && portion ? meal.caloriesPerServing * portion.servings : 0);
    }, 0);
}

export function taskDecoration(task: Pick<HouseholdTask, 'title' | 'description'>): string {
  const text = `${task.title} ${task.description}`.toLocaleLowerCase();
  if (/\b(laundry|washer|dryer|wash clothes|fold clothes)\b/.test(text)) return '🧺';
  if (/\b(dishes|dishwashing|sink|kitchen cleanup|wipe counters)\b/.test(text)) return '🧽';
  if (/\b(mop|sweep|vacuum|floor)\b/.test(text)) return '🧹';
  if (/\b(trash|garbage|recycl\w*)\b/.test(text)) return '♻️';
  if (/\b(shop|grocer|market)\b/.test(text)) return '🛒';
  if (/\b(plant|garden)\b/.test(text)) return '🪴';
  if (/\b(dog|cat|pet|litter)\b/.test(text)) return '🐾';
  if (/\b(repair|fix|bulb|replace|install)\b/.test(text)) return '🔧';
  if (/\b(cook|meal|dinner|recipe)\b/.test(text)) return '🍲';
  return '📌';
}

export function memberInitials(displayName: string | null): string {
  if (!displayName?.trim()) return '?';
  return displayName.trim().split(/\s+/).slice(0, 2).map((part) => part[0]!.toUpperCase()).join('');
}

export function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

export function safeHttpUrl(value: string | null): string | null {
  return value && /^https?:\/\//i.test(value) ? value : null;
}
