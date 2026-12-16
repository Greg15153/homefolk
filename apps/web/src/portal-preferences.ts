import type { ThemePreference } from './portal-models.js';

export const themeStorageKey = 'homefolk-color-theme';
const myDayMemberStorageKey = 'homefolk-my-day-member';

export const themeOptions = [
  { value: 'system', label: 'System default' },
  { value: 'light', label: 'Light mode' },
  { value: 'dark', label: 'Dark' },
] as const;

export function readThemePreference(storageKey = themeStorageKey): ThemePreference {
  try {
    const storedTheme = window.localStorage.getItem(storageKey);
    if (storedTheme === 'white') return 'light';
    return themeOptions.find((option) => option.value === storedTheme)?.value ?? 'system';
  } catch (error) {
    console.warn('Could not read the saved color theme.', error);
    return 'system';
  }
}

export function readMyDayMemberId(): string {
  try {
    return window.localStorage.getItem(myDayMemberStorageKey) ?? '';
  } catch (error) {
    console.warn('Could not read the saved My Day profile.', error);
    return '';
  }
}

export function saveMyDayMemberId(id: string): void {
  window.localStorage.setItem(myDayMemberStorageKey, id);
}
