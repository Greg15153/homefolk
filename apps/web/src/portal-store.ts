import type { ReactiveController, ReactiveControllerHost } from 'lit';
import { createHouseholdEventSource, request, setCsrfToken } from './api-client.js';
import type {
  HistoryEntry,
  HouseholdChore,
  HouseholdTask,
  Invitation,
  Meal,
  Member,
  PlanEntry,
  PortalSession,
  Profile,
  RemindersResponse,
  Scope,
  ShoppingItem,
  ThemePreference,
  WorkoutCompletion,
  WorkoutRoutinesResponse,
} from './portal-models.js';
import {
  readMyDayMemberId,
  readThemePreference,
  saveMyDayMemberId,
  themeOptions,
  themeStorageKey,
} from './portal-preferences.js';
import { dateKey, errorMessage, mondayOf } from './portal-view-helpers.js';
import { PagedResource, Resource, ResourceFamily } from './resource.js';

export type StoreTopic = 'session' | 'theme' | 'presence' | 'toast' | 'my-day';

const allScopes: readonly Scope[] = [
  'members', 'invitations', 'meals', 'plan', 'shopping', 'tasks', 'chores', 'workouts', 'history',
];

export const mealScopes: readonly Scope[] = ['meals', 'plan', 'shopping', 'history'];
export const planScopes: readonly Scope[] = ['plan', 'shopping', 'history'];
export const taskScopes: readonly Scope[] = ['tasks', 'chores'];

function parseScopes(event: Event): Scope[] | null {
  if (!(event instanceof MessageEvent) || typeof event.data !== 'string') return null;
  try {
    const payload = JSON.parse(event.data) as unknown;
    if (typeof payload !== 'object' || payload === null || !('scopes' in payload) || !Array.isArray(payload.scopes)) return null;
    return payload.scopes.filter((scope): scope is Scope => allScopes.includes(scope as Scope));
  } catch {
    return null;
  }
}

function parsePresence(event: Event): string[] | null {
  if (!(event instanceof MessageEvent) || typeof event.data !== 'string') return null;
  try {
    const payload = JSON.parse(event.data) as unknown;
    if (typeof payload === 'object' && payload !== null && 'members' in payload && Array.isArray(payload.members)
      && payload.members.every((member: unknown) => typeof member === 'string')) {
      return payload.members as string[];
    }
  } catch (error) {
    console.error('Could not parse a household presence event.', error);
    return null;
  }
  console.error('Received an invalid household presence payload.');
  return null;
}

class PortalStore extends EventTarget {
  session: PortalSession | null = null;
  sessionError = '';
  themePreference: ThemePreference = readThemePreference();
  myDayMemberId = readMyDayMemberId();
  realtimeConnected = false;
  presenceMembers: string[] = [];
  toastMessage = '';
  toastSerial = 0;
  editingGuard: () => boolean = () => false;

  readonly profile = new Resource<Profile>('members', () => request('/api/profile'), 'Your profile could not be loaded.');
  readonly reminders = new Resource<RemindersResponse>('members', () => request('/api/reminders'), 'Reminder settings could not be loaded.');
  readonly members = new Resource<Member[]>('members', () => request('/api/members'), 'Household members could not be loaded.');
  readonly meals = new Resource<Meal[]>('meals', () => request('/api/meals'), 'Recipes could not be loaded.');
  readonly plan = new ResourceFamily<PlanEntry[]>((week) => new Resource<PlanEntry[]>(
    'plan', () => request(`/api/plan-entries?weekStart=${week}`), 'The meal plan could not be loaded.'));
  readonly shopping = new ResourceFamily<ShoppingItem[]>((week) => new Resource<ShoppingItem[]>(
    'shopping', () => request(`/api/shopping-list?weekStart=${week}`), 'The shopping list could not be loaded.'));
  readonly tasks = new Resource<HouseholdTask[]>('tasks', () => request('/api/household/tasks'), 'The household board could not be loaded.');
  readonly archive = new Resource<HouseholdTask[]>('tasks', () => request('/api/household/tasks/archive'), 'Archived items could not be loaded.');
  readonly chores = new Resource<HouseholdChore[]>('chores', () => request('/api/household/chores'), 'Chores could not be loaded.');
  readonly workouts = new Resource<WorkoutRoutinesResponse>('workouts', () => request('/api/workout-routines'), 'Workout plans could not be loaded.');
  readonly invitations = new Resource<Invitation[]>('invitations', () => request('/api/invitations'), 'Invitations could not be loaded.');
  readonly history = new PagedResource<HistoryEntry>('history', '/api/history', 'History could not be loaded.');
  readonly workoutHistory = new PagedResource<WorkoutCompletion>('workouts', '/api/workouts/history', 'Workout history could not be loaded.');

  private readonly systemThemeQuery = window.matchMedia('(prefers-color-scheme: dark)');
  private started = false;
  private accountThemeLoaded = false;
  private sessionSequence = 0;
  private eventSource: EventSource | null = null;
  private needsResync = false;
  private flushPending = false;
  private noticePending = false;
  private sessionDirty = false;
  private flushTimer: number | null = null;

  get authenticated(): boolean {
    return this.session?.authenticated === true;
  }

  get isOidc(): boolean {
    return this.session?.authMode === 'oidc';
  }

  get isLocal(): boolean {
    return this.session?.authMode === 'local';
  }

  /** Identity comes from the signed-in session (Google or pick-your-name) rather than a development profile switcher. */
  get hasAccounts(): boolean {
    return this.isOidc || this.isLocal;
  }

  get isOwner(): boolean {
    return this.session?.role === 'owner';
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.applyTheme();
    this.systemThemeQuery.addEventListener('change', () => {
      if (this.themePreference === 'system') this.applyTheme();
    });
    void this.loadSession();
  }

  today(): Date {
    const now = new Date();
    const timeZone = this.session?.timeZone;
    if (!timeZone) return new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12);
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(now);
    const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
    return new Date(Number(values.year), Number(values.month) - 1, Number(values.day), 12);
  }

  todayKey(): string {
    return dateKey(this.today());
  }

  currentWeekKey(): string {
    return dateKey(mondayOf(this.today()));
  }

  async loadSession(): Promise<void> {
    const sequence = ++this.sessionSequence;
    try {
      const session = await request<PortalSession>('/api/session');
      if (sequence !== this.sessionSequence) return;
      setCsrfToken(session.csrfToken ?? null);
      this.session = session;
      this.sessionError = session.authenticated ? '' : session.error ?? '';
      if (session.authenticated) {
        if (session.authMode !== 'development' && session.memberId) {
          this.myDayMemberId = session.memberId;
          if (!this.accountThemeLoaded) {
            this.themePreference = readThemePreference(`${themeStorageKey}:${session.memberId}`);
            this.accountThemeLoaded = true;
            this.applyTheme();
            this.emit('theme');
          }
        }
        this.connectRealtime();
      } else {
        this.disconnectRealtime();
        this.resetResources();
      }
    } catch (error) {
      if (sequence !== this.sessionSequence) return;
      if (!this.session) this.sessionError = errorMessage(error, 'The household portal could not be loaded.');
    }
    this.emit('session');
  }

  retrySession(): void {
    this.sessionError = '';
    this.emit('session');
    void this.loadSession();
  }

  async signOut(everywhere = false): Promise<void> {
    await request(everywhere ? '/auth/logout-all' : '/auth/logout', { method: 'POST' });
    setCsrfToken(null);
    this.session = null;
    this.disconnectRealtime();
    this.resetResources();
    this.emit('session');
    await this.loadSession();
  }

  /** Refetches visible resources for scopes this tab changed itself and marks the rest stale. */
  refresh(scopes: readonly Scope[]): void {
    for (const resource of this.resources()) {
      if (!scopes.includes(resource.scope)) continue;
      resource.markStale();
      if (resource.active) void resource.load();
    }
    if (scopes.includes('members')) void this.loadSession();
  }

  toast(message: string): void {
    this.toastMessage = message;
    this.toastSerial++;
    this.emit('toast');
  }

  setTheme(value: string): void {
    const option = themeOptions.find((candidate) => candidate.value === value);
    if (!option) {
      this.toast('Choose a supported color theme.');
      return;
    }
    this.themePreference = option.value;
    this.applyTheme();
    this.emit('theme');
    try {
      window.localStorage.setItem(this.themeKey(), option.value);
    } catch (error) {
      console.warn('Could not save the color theme.', error);
      this.toast('Theme changed for now, but could not be saved in this browser.');
    }
  }

  setMyDayMember(id: string): void {
    if (this.hasAccounts && id !== this.session?.memberId) {
      this.toast('My Day is personal to your signed-in account.');
      return;
    }
    if (!this.members.data?.some((member) => member.id === id)) {
      this.toast('Choose a household member to personalize My Day.');
      return;
    }
    this.myDayMemberId = id;
    let persistenceError = false;
    try {
      saveMyDayMemberId(id);
    } catch (error) {
      console.warn('Could not save the My Day profile.', error);
      persistenceError = true;
    }
    this.emit('my-day');
    if (!this.hasAccounts) {
      void this.loadSession();
      this.profile.markStale();
      if (this.profile.active) void this.profile.load();
    }
    if (persistenceError) this.toast('Profile changed for now, but could not be saved in this browser.');
  }

  /** Runs a deferred remote refresh once the user is no longer editing. */
  flushIfIdle(): void {
    if (this.flushPending) window.setTimeout(() => this.flush(), 0);
  }

  private emit(topic: StoreTopic): void {
    this.dispatchEvent(new Event(topic));
  }

  private applyTheme(): void {
    const effectiveTheme = this.themePreference === 'system'
      ? this.systemThemeQuery.matches ? 'dark' : 'light'
      : this.themePreference;
    document.documentElement.dataset.theme = effectiveTheme;
    const background = getComputedStyle(document.documentElement).getPropertyValue('--app-background').trim();
    if (background) document.querySelector('meta[name="theme-color"]')?.setAttribute('content', background);
  }

  private themeKey(): string {
    return this.hasAccounts && this.session?.memberId ? `${themeStorageKey}:${this.session.memberId}` : themeStorageKey;
  }

  private resources(): Resource<unknown>[] {
    return [
      this.profile, this.reminders, this.members, this.meals, ...this.plan.all(), ...this.shopping.all(), this.tasks, this.archive,
      this.chores, this.workouts, this.invitations, this.history, this.workoutHistory,
    ];
  }

  private resetResources(): void {
    this.plan.clear();
    this.shopping.clear();
    for (const resource of this.resources()) resource.reset();
  }

  private connectRealtime(): void {
    if (this.eventSource) return;
    const source = createHouseholdEventSource();
    this.eventSource = source;
    source.addEventListener('invalidate', this.handleInvalidate);
    source.addEventListener('open', this.handleOpen);
    source.addEventListener('error', this.handleError);
    source.addEventListener('presence', this.handlePresence);
  }

  private disconnectRealtime(): void {
    if (this.eventSource) {
      this.eventSource.removeEventListener('invalidate', this.handleInvalidate);
      this.eventSource.removeEventListener('open', this.handleOpen);
      this.eventSource.removeEventListener('error', this.handleError);
      this.eventSource.removeEventListener('presence', this.handlePresence);
      this.eventSource.close();
      this.eventSource = null;
    }
    if (this.flushTimer !== null) window.clearTimeout(this.flushTimer);
    this.flushTimer = null;
    this.flushPending = false;
    this.noticePending = false;
    this.sessionDirty = false;
    this.needsResync = false;
    this.realtimeConnected = false;
    this.presenceMembers = [];
    this.emit('presence');
  }

  private readonly handleInvalidate = (event: Event): void => {
    const scopes = parseScopes(event);
    for (const resource of this.resources()) {
      if (!scopes || scopes.includes(resource.scope)) resource.markStale();
    }
    if (!scopes || scopes.includes('members')) this.sessionDirty = true;
    this.scheduleFlush(true);
  };

  private readonly handleOpen = (): void => {
    this.realtimeConnected = true;
    this.emit('presence');
    if (!this.needsResync) return;
    this.needsResync = false;
    for (const resource of this.resources()) {
      if (!resource.loading) resource.markStale();
    }
    this.sessionDirty = true;
    this.scheduleFlush(false);
  };

  private readonly handleError = (): void => {
    this.needsResync = true;
    this.realtimeConnected = false;
    this.presenceMembers = [];
    this.emit('presence');
  };

  private readonly handlePresence = (event: Event): void => {
    const members = parsePresence(event);
    if (!members) return;
    this.presenceMembers = members;
    this.emit('presence');
  };

  private scheduleFlush(notice: boolean): void {
    this.flushPending = true;
    this.noticePending ||= notice;
    if (this.flushTimer !== null) window.clearTimeout(this.flushTimer);
    this.flushTimer = window.setTimeout(() => {
      this.flushTimer = null;
      this.flush();
    }, 200);
  }

  private flush(): void {
    if (!this.flushPending) return;
    if (this.editingGuard()) {
      this.toast('Household updates are waiting. Save or close your edit to refresh.');
      return;
    }
    const notice = this.noticePending;
    this.flushPending = false;
    this.noticePending = false;
    let reloaded = false;
    for (const resource of this.resources()) {
      if (resource.stale && resource.active) {
        reloaded = true;
        void resource.load();
      }
    }
    if (this.sessionDirty) {
      this.sessionDirty = false;
      void this.loadSession();
    }
    if (notice && reloaded) this.toast('Updated with the latest household changes.');
  }
}

export const store = new PortalStore();

/** Re-renders a host whenever one of the given store topics changes. */
export class StoreController implements ReactiveController {
  private readonly listener = (): void => this.host.requestUpdate();

  constructor(private readonly host: ReactiveControllerHost, private readonly topics: readonly StoreTopic[]) {
    host.addController(this);
  }

  hostConnected(): void {
    for (const topic of this.topics) store.addEventListener(topic, this.listener);
  }

  hostDisconnected(): void {
    for (const topic of this.topics) store.removeEventListener(topic, this.listener);
  }
}
