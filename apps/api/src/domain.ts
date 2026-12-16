export type ChoreCadence = 'daily' | 'weekly';

export function isMondayDate(value: string): boolean {
  if (!isCalendarDate(value)) return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;

  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month, day));
  return date.getUTCDay() === 1;
}

export function isCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;

  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month, day));
  return date.getUTCFullYear() === year
    && date.getUTCMonth() === month
    && date.getUTCDate() === day;
}

export function isDateOnOrBefore(value: string, today: string): boolean {
  return isCalendarDate(value) && isCalendarDate(today) && value <= today;
}

export function firstChoreDueDate(startDate: string, cadence: ChoreCadence, weekday: number | null): string {
  if (!isCalendarDate(startDate)) throw new RangeError('Chore start date must be a real calendar date.');
  if (cadence === 'daily') return startDate;
  if (weekday === null || !Number.isInteger(weekday) || weekday < 0 || weekday > 6) {
    throw new RangeError('Weekly chores need a valid weekday.');
  }

  const date = new Date(`${startDate}T00:00:00Z`);
  const daysUntilWeekday = (weekday - date.getUTCDay() + 7) % 7;
  date.setUTCDate(date.getUTCDate() + daysUntilWeekday);
  return date.toISOString().slice(0, 10);
}

export function nextChoreDueDate(
  dueDate: string,
  cadence: ChoreCadence,
  weekday: number | null,
  notBeforeDate = dueDate,
): string {
  if (!isCalendarDate(dueDate) || !isCalendarDate(notBeforeDate)) {
    throw new RangeError('Chore due dates must be real calendar dates.');
  }
  const nextDate = dueDate > notBeforeDate ? dueDate : notBeforeDate;
  const date = new Date(`${nextDate}T00:00:00Z`);
  if (cadence === 'daily') {
    date.setUTCDate(date.getUTCDate() + 1);
  } else {
    if (weekday === null || !Number.isInteger(weekday) || weekday < 0 || weekday > 6) {
      throw new RangeError('Weekly chores need a valid weekday.');
    }
    date.setUTCDate(date.getUTCDate() + 1);
    while (date.getUTCDay() !== weekday) date.setUTCDate(date.getUTCDate() + 1);
  }
  return date.toISOString().slice(0, 10);
}

export function portionsMatchServings(totalServings: number, portions: readonly number[]): boolean {
  return Math.abs(portions.reduce((total, portion) => total + portion, 0) - totalServings) <= 0.001;
}

export function normalizeIngredientKey(name: string, variant = ''): string {
  const normalizedName = name.trim().toLocaleLowerCase('en');
  const normalizedVariant = variant.trim().toLocaleLowerCase('en');
  return normalizedVariant ? `${normalizedName}::${normalizedVariant}` : normalizedName;
}
