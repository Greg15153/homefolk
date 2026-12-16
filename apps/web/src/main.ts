import './styles.css';
import { createHouseholdEventSource, request, setCsrfToken } from './api-client.js';
import type {
  ChoreCadence,
  HistoryEntry,
  HistoryPage,
  HouseholdChore,
  HouseholdTask,
  Meal,
  Member,
  PlanEntry,
  PortalData,
  PortalPage,
  PortalSection,
  PortalSession,
  Slot,
  TaskStatus,
  ThemePreference,
  WorkoutCompletion,
  WorkoutHistoryPage,
  WorkoutRoutine,
  WorkoutWeightUnit,
} from './portal-models.js';
import {
  readMyDayMemberId,
  readThemePreference,
  saveMyDayMemberId,
  themeOptions,
  themeStorageKey,
} from './portal-preferences.js';
import {
  dateKey,
  escapeHtml,
  ingredientRow,
  memberInitials,
  mondayOf,
  stepRow,
  taskDecoration,
  workoutExerciseRow,
} from './portal-view-helpers.js';
import {
  renderArchivedTasks,
  renderChores,
  renderTaskBoard,
} from './features/household-views.js';
import {
  caloriesForDate,
  renderHistoryEntry,
  renderPlannerDay,
  renderRecipeCard,
  renderShoppingList,
} from './features/meal-views.js';
import { renderMyDay } from './features/my-day-view.js';
import {
  renderWorkoutCompletion,
  renderWorkoutPlans,
} from './features/workout-views.js';

const slots: Slot[] = ['breakfast', 'lunch', 'dinner'];
const weekdayLabels = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const workoutWeekdayOrder = [1, 2, 3, 4, 5, 6, 0];
const taskStatuses: TaskStatus[] = ['todo', 'in_progress', 'done'];
const slotLabels: Record<Slot, string> = { breakfast: 'Breakfast', lunch: 'Lunch', dinner: 'Dinner' };
const dateFormatter = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
function isPresenceMessage(value: unknown): value is { members: string[] } {
  return typeof value === 'object'
    && value !== null
    && 'members' in value
    && Array.isArray(value.members)
    && value.members.every((member: unknown) => typeof member === 'string');
}

const locationRoutes: Record<string, { page: PortalPage; section: PortalSection }> = {
  '#planner': { page: 'planner', section: 'planner' },
  '#recipes': { page: 'planner', section: 'recipes' },
  '#shopping': { page: 'planner', section: 'shopping' },
  '#history': { page: 'history', section: 'history' },
  '#board': { page: 'board', section: 'board' },
  '#chores': { page: 'chores', section: 'chores' },
  '#my-day': { page: 'my-day', section: 'my-day' },
  '#workouts': { page: 'workouts', section: 'workouts' },
  '#workout-history': { page: 'workout-history', section: 'workout-history' },
};

class HouseholdPortal extends HTMLElement {
  private themePreference = readThemePreference();
  private readonly systemThemeQuery = window.matchMedia('(prefers-color-scheme: dark)');
  private readonly handleSystemThemeChange = (): void => {
    if (this.themePreference === 'system') this.applyTheme();
  };
  private weekStart = mondayOf(new Date());
  private weekInitialized = false;
  private accountThemeLoaded = false;
  private data: PortalData | null = null;
  private session: PortalSession | null = null;
  private myDayMemberId = readMyDayMemberId();
  private archivedTasks: HouseholdTask[] = [];
  private archiveLoading = false;
  private archiveError = '';
  private showingTaskArchive = false;
  private history: HistoryEntry[] = [];
  private historyCursor: HistoryPage['nextCursor'] = null;
  private historyLoaded = false;
  private historyLoading = false;
  private historyRefreshPending = false;
  private historyError = '';
  private historyErrorAppend = false;
  private workoutHistory: WorkoutCompletion[] = [];
  private workoutHistoryCursor: WorkoutHistoryPage['nextCursor'] = null;
  private workoutHistoryLoaded = false;
  private workoutHistoryLoading = false;
  private workoutHistoryRefreshPending = false;
  private workoutHistoryError = '';
  private workoutHistoryErrorAppend = false;
  private editingMealId: string | null = null;
  private editingTaskId: string | null = null;
  private editingWorkoutId: string | null = null;
  private creatingChore = false;
  private currentPage: 'planner' | 'history' | 'board' | 'chores' | 'my-day' | 'workouts' | 'workout-history' = 'planner';
  private currentSection: 'planner' | 'recipes' | 'shopping' | 'history' | 'board' | 'chores' | 'my-day' | 'workouts' | 'workout-history' = 'planner';
  private error = '';
  private bootstrapRequestSequence = 0;
  private eventSource: EventSource | null = null;
  private realtimeConnected = false;
  private connectedMembers: string[] = [];
  private pendingRealtimeRefresh = false;
  private pendingRealtimeNotice = false;
  private realtimeRefreshTimer: number | null = null;
  private readonly handleRealtimeInvalidation = (): void => this.scheduleRealtimeRefresh(true);
  private readonly handleRealtimeOpen = (): void => {
    this.setRealtimeStatus(true);
    this.scheduleRealtimeRefresh(false);
  };
  private readonly handleRealtimeError = (): void => {
    this.setRealtimeStatus(false);
    this.connectedMembers = [];
    this.updatePresenceMembers();
  };
  private readonly handleRealtimePresence = (event: Event): void => {
    if (!(event instanceof MessageEvent)) {
      console.error('Received an invalid household presence event.');
      return;
    }

    let payload: unknown;
    try {
      payload = JSON.parse(event.data) as unknown;
    } catch (error) {
      console.error('Could not parse a household presence event.', error);
      return;
    }
    if (!isPresenceMessage(payload)) {
      console.error('Received an invalid household presence payload.');
      return;
    }
    this.connectedMembers = payload.members;
    this.updatePresenceMembers();
  };
  private readonly handleRealtimeFocusOut = (): void => {
    if (this.pendingRealtimeRefresh) {
      window.setTimeout(() => void this.refreshRemoteChanges(), 0);
    }
  };
  private readonly handleRealtimeEditorClosed = (): void => {
    if (this.pendingRealtimeRefresh) {
      window.setTimeout(() => void this.refreshRemoteChanges(), 0);
    }
  };
  private readonly handleLocationChange = (): void => {
    if (!this.data) return;
    const route = locationRoutes[window.location.hash] ?? locationRoutes['#planner']!;
    void this.showPage(route.page, route.section).then(() => {
      const target = window.location.hash;
      if (target && target !== '#history') {
        this.querySelector(target)?.scrollIntoView({
          behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
          block: 'start',
        });
      }
    });
  };

  connectedCallback(): void {
    this.applyTheme();
    this.systemThemeQuery.addEventListener('change', this.handleSystemThemeChange);
    window.addEventListener('hashchange', this.handleLocationChange);
    this.addEventListener('focusout', this.handleRealtimeFocusOut);
    void this.load().then(() => this.handleLocationChange());
  }

  disconnectedCallback(): void {
    this.systemThemeQuery.removeEventListener('change', this.handleSystemThemeChange);
    window.removeEventListener('hashchange', this.handleLocationChange);
    this.removeEventListener('focusout', this.handleRealtimeFocusOut);
    this.disconnectRealtime();
  }

  private applyTheme(): void {
    const effectiveTheme = this.themePreference === 'system'
      ? this.systemThemeQuery.matches ? 'dark' : 'light'
      : this.themePreference;
    document.documentElement.dataset.theme = effectiveTheme;
  }

  private setThemePreference(value: string): void {
    const option = themeOptions.find((candidate) => candidate.value === value);
    if (!option) {
      this.showToast('Choose a supported color theme.');
      return;
    }

    this.themePreference = option.value;
    this.applyTheme();
    const appearanceMenu = this.querySelector<HTMLDetailsElement>('.appearance-menu');
    if (appearanceMenu) appearanceMenu.open = false;
    try {
      window.localStorage.setItem(this.themeStorageKey(), option.value);
    } catch (error) {
      console.warn('Could not save the color theme.', error);
      this.showToast('Theme changed for now, but could not be saved in this browser.');
    }
  }

  private themeStorageKey(): string {
    return this.session?.authMode === 'oidc' && this.session.memberId
      ? `${themeStorageKey}:${this.session.memberId}`
      : themeStorageKey;
  }

  private householdToday(): Date {
    const now = new Date();
    const timeZone = this.session?.timeZone;
    if (!timeZone) return new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12);
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now);
    const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
    return new Date(Number(values.year), Number(values.month) - 1, Number(values.day), 12);
  }

  private householdTodayKey(): string {
    return dateKey(this.householdToday());
  }

  private setMyDayMember(id: string): void {
    if (this.session?.authMode === 'oidc' && id !== this.session.memberId) {
      this.showToast('My Day is personal to your signed-in account.');
      return;
    }
    if (!this.data!.household.members.some((member) => member.id === id)) {
      this.showToast('Choose a household member to personalize My Day.');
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
    this.render();
    if (persistenceError) this.showToast('Profile changed for now, but could not be saved in this browser.');
  }

  private async load(): Promise<void> {
    const requestSequence = ++this.bootstrapRequestSequence;
    const weekStart = dateKey(this.weekStart);
    try {
      const session = await request<PortalSession>('/api/session');
      this.session = session;
      setCsrfToken(session.csrfToken ?? null);
      if (!session.authenticated) {
        this.disconnectRealtime();
        this.data = null;
        this.error = session.error ?? '';
        this.render();
        return;
      }
      if (session.authMode === 'oidc' && session.memberId) {
        this.myDayMemberId = session.memberId;
        if (!this.accountThemeLoaded) {
          this.themePreference = readThemePreference(`${themeStorageKey}:${session.memberId}`);
          this.accountThemeLoaded = true;
          this.applyTheme();
        }
      }
      if (!this.weekInitialized) {
        this.weekStart = mondayOf(this.householdToday());
        this.weekInitialized = true;
      }
      const currentWeekStart = dateKey(this.weekStart);
      const data = await request<PortalData>(`/api/bootstrap?weekStart=${currentWeekStart}&today=${this.householdTodayKey()}`);
      if (requestSequence !== this.bootstrapRequestSequence) return;
      this.data = data;
      this.error = '';
    } catch (error) {
      if (requestSequence !== this.bootstrapRequestSequence) return;
      this.error = error instanceof Error ? error.message : 'The meal planner could not be loaded.';
    }
    this.render();
    if (this.data) this.connectRealtime();
  }

  private connectRealtime(): void {
    if (this.eventSource) return;
    this.eventSource = createHouseholdEventSource();
    this.eventSource.addEventListener('invalidate', this.handleRealtimeInvalidation);
    this.eventSource.addEventListener('open', this.handleRealtimeOpen);
    this.eventSource.addEventListener('error', this.handleRealtimeError);
    this.eventSource.addEventListener('presence', this.handleRealtimePresence);
  }

  private disconnectRealtime(): void {
    if (this.eventSource) {
      this.eventSource.removeEventListener('invalidate', this.handleRealtimeInvalidation);
      this.eventSource.removeEventListener('open', this.handleRealtimeOpen);
      this.eventSource.removeEventListener('error', this.handleRealtimeError);
      this.eventSource.removeEventListener('presence', this.handleRealtimePresence);
      this.eventSource.close();
      this.eventSource = null;
    }
    this.realtimeConnected = false;
    if (this.realtimeRefreshTimer !== null) {
      window.clearTimeout(this.realtimeRefreshTimer);
      this.realtimeRefreshTimer = null;
    }
    this.pendingRealtimeRefresh = false;
    this.pendingRealtimeNotice = false;
    this.connectedMembers = [];
    this.updatePresenceStatus();
    this.updatePresenceMembers();
  }

  private setRealtimeStatus(connected: boolean): void {
    this.realtimeConnected = connected;
    this.updatePresenceStatus();
  }

  private presenceAccessibleName(): string {
    const count = this.connectedMembers.length;
    const memberLabel = count === 1
      ? '1 other household member connected.'
      : `${count} other household members connected.`;
    return `${this.realtimeConnected ? 'Connected' : 'Not connected'} to live updates. ${memberLabel}`;
  }

  private renderPresenceMembers(): string {
    if (this.connectedMembers.length === 0) {
      return '<p class="presence-empty">No other household members are connected.</p>';
    }
    return `<ul>${this.connectedMembers.map((name) => `<li>${escapeHtml(name)}</li>`).join('')}</ul>`;
  }

  private updatePresenceStatus(): void {
    const indicator = this.querySelector<HTMLElement>('.presence-indicator');
    const button = this.querySelector<HTMLButtonElement>('.presence-button');
    const icon = this.querySelector<HTMLElement>('.presence-icon');
    const heading = this.querySelector<HTMLElement>('.presence-tooltip-heading');
    const status = this.querySelector<HTMLElement>('.presence-tooltip-status');
    if (!indicator || !button || !icon || !heading || !status) return;
    indicator.classList.toggle('is-connected', this.realtimeConnected);
    indicator.classList.toggle('is-disconnected', !this.realtimeConnected);
    icon.textContent = this.realtimeConnected ? '✓' : '×';
    button.setAttribute('aria-label', this.presenceAccessibleName());
    heading.textContent = this.realtimeConnected ? 'Connected' : 'Not connected';
    status.textContent = this.realtimeConnected
      ? 'Live household updates are active.'
      : 'Trying to reconnect to live updates.';
  }

  private updatePresenceMembers(): void {
    const members = this.querySelector<HTMLElement>('.presence-members');
    if (members) members.innerHTML = this.renderPresenceMembers();
    const button = this.querySelector<HTMLButtonElement>('.presence-button');
    if (button) button.setAttribute('aria-label', this.presenceAccessibleName());
  }

  private scheduleRealtimeRefresh(showNotice: boolean): void {
    this.pendingRealtimeRefresh = true;
    this.pendingRealtimeNotice ||= showNotice;
    if (this.realtimeRefreshTimer !== null) window.clearTimeout(this.realtimeRefreshTimer);
    this.realtimeRefreshTimer = window.setTimeout(() => {
      this.realtimeRefreshTimer = null;
      void this.refreshRemoteChanges();
    }, 200);
  }

  private hasLocalEdits(): boolean {
    if ([...this.querySelectorAll<HTMLDialogElement>('dialog')].some((dialog) => dialog.open)) return true;
    const activeElement = document.activeElement;
    return this.contains(activeElement)
      && (activeElement instanceof HTMLInputElement
        || activeElement instanceof HTMLTextAreaElement
        || activeElement instanceof HTMLSelectElement);
  }

  private async refreshRemoteChanges(): Promise<void> {
    if (!this.pendingRealtimeRefresh) return;
    if (this.hasLocalEdits()) {
      this.showToast('Household updates are waiting. Save or close your edit to refresh.');
      return;
    }

    const showNotice = this.pendingRealtimeNotice;
    const scrollPosition = window.scrollY;
    const page = this.currentPage;
    this.pendingRealtimeRefresh = false;
    this.pendingRealtimeNotice = false;
    this.historyLoaded = false;
    this.workoutHistoryLoaded = false;
    await this.load();

    if (this.data) {
      if (page === 'history') await this.loadHistory();
      if (page === 'workout-history') await this.loadWorkoutHistory();
      if (page === 'board' && this.showingTaskArchive) await this.loadArchivedTasks();
      if (showNotice) this.showToast('Updated with the latest household changes.');
    }
    window.scrollTo(0, scrollPosition);
  }

  private async createFirstHousehold(form: HTMLFormElement): Promise<void> {
    const formData = new FormData(form);
    const submitButton = form.querySelector<HTMLButtonElement>('button[type="submit"]');
    const errorMessage = form.querySelector<HTMLElement>('.household-setup-error');
    if (submitButton) submitButton.disabled = true;
    if (errorMessage) errorMessage.textContent = '';

    try {
      await request('/api/household-setup', {
        method: 'POST',
        body: JSON.stringify({
          code: formData.get('code'),
          householdName: formData.get('householdName'),
        }),
      });
      await this.load();
    } catch (error) {
      if (errorMessage) {
        errorMessage.textContent = error instanceof Error
          ? error.message
          : 'Could not set up your household. Check the code and try again.';
      }
      if (submitButton) submitButton.disabled = false;
    }
  }

  private render(): void {
    if (!this.data) {
      if (this.session?.setupRequired && this.session.authMode === 'oidc') {
        const suggestedName = this.session.setupDisplayName
          ? `${this.session.setupDisplayName}'s Household`
          : '';
        this.innerHTML = `
          <main class="loading">
            <section class="household-setup-card" aria-labelledby="household-setup-heading">
              <p class="eyebrow">A HOME OF YOUR OWN</p>
              <h1 id="household-setup-heading">Set up your household</h1>
              <p>Your account is ready${this.session.setupEmail ? ` for <strong>${escapeHtml(this.session.setupEmail)}</strong>` : ''}. Enter the one-time setup code from the Aspire startup output to become the household owner.</p>
              <form class="household-setup-form">
                <label for="household-setup-name">Household name</label>
                <input id="household-setup-name" name="householdName" type="text" maxlength="120" value="${escapeHtml(suggestedName)}" required>
                <label for="household-setup-code">One-time setup code</label>
                <input id="household-setup-code" name="code" type="password" autocomplete="one-time-code" required>
                <p class="household-setup-error error" role="alert" aria-live="polite"></p>
                <button class="primary" type="submit">Create household</button>
              </form>
            </section>
          </main>`;
        this.querySelector<HTMLFormElement>('.household-setup-form')?.addEventListener('submit', (event) => {
          event.preventDefault();
          const form = event.currentTarget;
          if (form instanceof HTMLFormElement) void this.createFirstHousehold(form);
        });
        return;
      }

      const signIn = this.session?.authenticated === false && this.session.authMode === 'oidc';
      this.innerHTML = `<main class="loading" aria-live="polite" aria-busy="${!this.error && !signIn}">${signIn ? `<p>Welcome. Create your account or sign in to get started.</p><a class="primary" href="${escapeHtml(this.session?.loginUrl ?? '/auth/login')}">Get started</a>${this.error ? `<p class="error" role="alert">${escapeHtml(this.error)}</p>` : ''}` : this.error ? `<p class="error" role="alert">${escapeHtml(this.error)}</p><button class="retry">Try again</button>` : '<span class="loader" aria-hidden="true"></span><p>Setting the table…</p>'}</main>`;
      this.querySelector('.retry')?.addEventListener('click', () => void this.load());
      return;
    }

    const weekDates = Array.from({ length: 7 }, (_, index) => {
      const date = new Date(this.weekStart);
      date.setDate(date.getDate() + index);
      return date;
    });
    const range = `${dateFormatter.format(weekDates[0]!)} – ${new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' }).format(weekDates[6]!)}`;
    this.innerHTML = `
      <a class="skip-link" href="#main-content">Skip to main content</a>
      <header class="topbar">
        <a class="brand" href="#"><span class="brand-mark">h</span><span>homefolk</span></a>
        <nav class="main-nav" aria-label="Main navigation"><a class="${this.currentPage === 'my-day' ? 'active' : ''}" ${this.currentPage === 'my-day' ? 'aria-current="page"' : ''} data-page="my-day" href="#my-day">My Day</a><a class="${this.currentPage === 'workouts' || this.currentPage === 'workout-history' ? 'active' : ''}" ${this.currentPage === 'workouts' || this.currentPage === 'workout-history' ? 'aria-current="page"' : ''} data-page="workouts" href="#workouts">Workouts</a><a class="${this.currentPage === 'board' || this.currentPage === 'chores' ? 'active' : ''}" ${this.currentPage === 'board' || this.currentPage === 'chores' ? 'aria-current="page"' : ''} data-page="household" data-section="board" href="#board">Household</a><a class="${this.currentPage !== 'board' && this.currentPage !== 'chores' && this.currentPage !== 'my-day' && this.currentPage !== 'workouts' && this.currentPage !== 'workout-history' ? 'active' : ''}" ${this.currentPage !== 'board' && this.currentPage !== 'chores' && this.currentPage !== 'my-day' && this.currentPage !== 'workouts' && this.currentPage !== 'workout-history' ? 'aria-current="page"' : ''} data-page="planner" href="#planner">Meal planning</a></nav>
        <div class="household" role="group" aria-label="Household: ${escapeHtml(this.data.household.name)}"><span class="household-icon" aria-hidden="true">⌂</span><span>${escapeHtml(this.data.household.name)}</span><span class="avatar-stack" aria-hidden="true">${this.data.household.members.map((member) => `<span title="${escapeHtml(member.displayName)}">${escapeHtml(member.displayName.slice(0, 1))}</span>`).join('')}</span></div>
        <div class="account-actions"><span class="account-name">${escapeHtml(this.session?.displayName ?? '')}</span>${this.session?.role === 'owner' && this.session.authMode === 'oidc' ? '<button type="button" class="secondary invite-member">Invite</button>' : ''}${this.session?.authMode === 'oidc' ? '<button type="button" class="secondary sign-out">Sign out</button>' : ''}</div>
      </header>
      <nav class="subnav meal-subnav" aria-label="Meal planning" ${this.currentPage === 'board' || this.currentPage === 'chores' || this.currentPage === 'my-day' || this.currentPage === 'workouts' || this.currentPage === 'workout-history' ? 'hidden' : ''}>
        <a class="${this.currentSection === 'planner' ? 'active' : ''}" ${this.currentSection === 'planner' ? 'aria-current="page"' : ''} data-page="planner" data-section="planner" href="#planner">Weekly planner</a>
        <a class="${this.currentSection === 'recipes' ? 'active' : ''}" ${this.currentSection === 'recipes' ? 'aria-current="page"' : ''} data-page="planner" data-section="recipes" href="#recipes">Recipes</a>
        <a class="${this.currentSection === 'shopping' ? 'active' : ''}" ${this.currentSection === 'shopping' ? 'aria-current="page"' : ''} data-page="planner" data-section="shopping" href="#shopping">Shopping list</a>
        <a class="${this.currentSection === 'history' ? 'active' : ''}" ${this.currentSection === 'history' ? 'aria-current="page"' : ''} data-page="history" data-section="history" href="#history">History</a>
      </nav>
      <nav class="subnav household-subnav" aria-label="Household" ${this.currentPage !== 'board' && this.currentPage !== 'chores' ? 'hidden' : ''}>
        <a class="${this.currentSection === 'board' ? 'active' : ''}" ${this.currentSection === 'board' ? 'aria-current="page"' : ''} data-page="board" data-section="board" href="#board">Board</a>
        <a class="${this.currentSection === 'chores' ? 'active' : ''}" ${this.currentSection === 'chores' ? 'aria-current="page"' : ''} data-page="chores" data-section="chores" href="#chores">Chores</a>
      </nav>
      <nav class="subnav workout-subnav" aria-label="Workouts" ${this.currentPage !== 'workouts' && this.currentPage !== 'workout-history' ? 'hidden' : ''}>
        <a class="${this.currentSection === 'workouts' ? 'active' : ''}" ${this.currentSection === 'workouts' ? 'aria-current="page"' : ''} data-page="workouts" data-section="workouts" href="#workouts">Workout plans</a>
        <a class="${this.currentSection === 'workout-history' ? 'active' : ''}" ${this.currentSection === 'workout-history' ? 'aria-current="page"' : ''} data-page="workout-history" data-section="workout-history" href="#workout-history">History</a>
      </nav>
      <main class="page" id="main-content" tabindex="-1">
        ${this.error ? `<div class="bootstrap-error error" role="alert"><span>${escapeHtml(this.error)}</span><button type="button" class="secondary retry">Retry loading</button></div>` : ''}
        <div class="planner-view" ${this.currentPage !== 'planner' ? 'hidden' : ''}>
        <section class="hero">
          <div><p class="eyebrow">YOUR HOUSEHOLD, IN SYNC</p><h1>This week, <span>at the table.</span></h1><p class="subheading">A little planning makes the whole week feel easier.</p></div>
          <div class="hero-actions"><button class="secondary add-recipe"><span aria-hidden="true">＋</span> Add a recipe</button><button class="primary add-meal"><span aria-hidden="true">＋</span> Plan a meal</button></div>
        </section>
        <section class="week-toolbar" aria-label="Week navigation">
          <div><span class="week-label">WEEK OF</span><strong>${range}</strong></div>
          <div class="week-actions"><button class="icon-button previous-week" aria-label="Previous week"><span aria-hidden="true">←</span></button><button class="today-button">Today</button><button class="icon-button next-week" aria-label="Next week"><span aria-hidden="true">→</span></button></div>
        </section>
        <section class="planner-grid" id="planner" aria-label="Weekly meal plan. On small screens, scroll horizontally to view all seven days." tabindex="0">
          ${weekDates.map((date) => renderPlannerDay(this.data!, date, this.householdTodayKey(), this.formatQuantity)).join('')}
        </section>
        <section class="recipe-library" id="recipes" aria-labelledby="recipe-library-heading">
          <div class="recipe-heading"><div><p class="eyebrow">YOUR RECIPE BOX</p><h2 id="recipe-library-heading">Meals to make again</h2></div><button class="secondary add-recipe"><span aria-hidden="true">＋</span> Add recipe</button></div>
          <div class="recipe-grid">${this.data.meals.map((meal) => renderRecipeCard(meal, this.formatQuantity)).join('')}</div>
        </section>
        <section class="bottom-grid">
          <section class="panel shopping-panel" id="shopping" aria-labelledby="shopping-heading">
            <div class="panel-heading"><div><p class="eyebrow">READY WHEN YOU ARE</p><h2 id="shopping-heading">Shopping list <span class="count-pill">${this.data.shoppingItems.filter((item) => !item.checked).length} left</span></h2></div><span class="panel-icon" aria-hidden="true">↗</span></div>
            ${renderShoppingList(this.data.shoppingItems, this.formatQuantity)}
          </section>
          <section class="panel calories-panel" aria-labelledby="calories-heading">
            <div class="panel-heading"><div><p class="eyebrow">A GENTLE CHECK-IN</p><h2 id="calories-heading">Daily calorie goals</h2></div><span class="panel-icon" aria-hidden="true">◌</span></div>
            <p class="panel-note">Planned servings, just as a guide. Your goals are personal.</p>
            <div class="calorie-members">${this.data.household.members.map((member) => {
              const calories = this.caloriesForToday(member.id);
              const percent = Math.min(100, Math.round((calories / member.dailyCalorieTarget) * 100));
              return `<div class="calorie-member"><div class="member-label"><span class="member-avatar">${escapeHtml(member.displayName.slice(0, 1))}</span><span>${escapeHtml(member.displayName)}</span><strong>${calories.toLocaleString()} <small>/ ${member.dailyCalorieTarget.toLocaleString()}</small></strong></div><label class="goal-field">Daily goal <input class="calorie-target" data-member-id="${member.id}" type="number" min="1" max="10000" step="50" value="${member.dailyCalorieTarget}" aria-label="${escapeHtml(member.displayName)} daily calorie goal" ${this.session?.authMode === 'oidc' && member.id !== this.session.memberId ? 'disabled' : ''}> kcal</label><div class="progress-track"><span style="width:${percent}%"></span></div></div>`;
            }).join('')}</div>
            <p class="calorie-footnote">Targets are personal. Planned calories are estimates, not nutrition advice.</p>
          </section>
        </section>
        <footer class="footer"><span>Made for the people around your table.</span></footer>
        </div>
        <section class="history-view" id="history" aria-labelledby="history-heading" ${this.currentPage !== 'history' ? 'hidden' : ''}>
          <div class="history-heading"><div><p class="eyebrow">GOOD MEALS, REMEMBERED</p><h1 id="history-heading">From the table, <span>before.</span></h1><p class="subheading">Your past meal plans, saved so you can find favorites again.</p></div><a class="secondary back-to-planner" href="#planner">← Back to this week</a></div>
          <div class="history-list"></div>
          <p class="history-message" role="status" aria-live="polite"></p>
          <button type="button" class="secondary retry-history" hidden>Retry loading history</button>
          <button class="secondary load-older" hidden>Load older meals</button>
        </section>
        <section class="board-view" id="board" aria-labelledby="board-heading" ${this.currentPage !== 'board' ? 'hidden' : ''}>
          <div class="history-heading"><div><p class="eyebrow">${this.showingTaskArchive ? 'A RECORD OF WHAT’S BEEN SET ASIDE' : 'LIFE, A LITTLE MORE ORGANIZED'}</p><h1 id="board-heading">Household <span>${this.showingTaskArchive ? 'archive.' : 'board.'}</span></h1><p class="subheading">${this.showingTaskArchive ? 'Archived notes and tasks stay here, ready to restore.' : 'Shared notes, reminders, and things to do.'}</p></div><div class="board-actions"><button type="button" class="secondary task-archive-toggle" aria-controls="board-content" aria-expanded="${this.showingTaskArchive}">${this.showingTaskArchive ? '← Back to board' : 'View archive'}</button>${this.showingTaskArchive ? '' : '<button type="button" class="primary section-action add-task"><span class="section-action-icon" aria-hidden="true">＋</span> Add a note or task</button>'}</div></div>
          <div id="board-content">${this.showingTaskArchive ? this.renderArchivedTasks() : this.renderTaskBoard()}</div>
        </section>
        <section class="chores-view" id="chores" aria-labelledby="chores-heading" ${this.currentPage !== 'chores' ? 'hidden' : ''}>
          <div class="history-heading"><div><p class="eyebrow">A LITTLE HELP, ON REPEAT</p><h1 id="chores-heading">Household <span>chores.</span></h1><p class="subheading">Set up recurring chores here. Their upcoming tasks stay on the Board.</p></div><button class="primary section-action add-chore"><span class="section-action-icon" aria-hidden="true">＋</span> Add a chore</button></div>
          ${this.renderChores()}
        </section>
        <section class="workout-view" id="workouts" aria-labelledby="workouts-heading" ${this.currentPage !== 'workouts' ? 'hidden' : ''}>
          <div class="history-heading"><div><p class="eyebrow">YOUR ROUTINE, YOUR PACE</p><h1 id="workouts-heading">Workout <span>plans.</span></h1><p class="subheading">Build personal routines and choose the days they repeat.</p></div><button type="button" class="primary section-action add-workout"><span class="section-action-icon" aria-hidden="true">＋</span> Add a workout</button></div>
          <div class="workout-plan-list">${this.renderWorkoutPlans()}</div>
        </section>
        <section class="workout-history-view" id="workout-history" aria-labelledby="workout-history-heading" ${this.currentPage !== 'workout-history' ? 'hidden' : ''}>
          <div class="history-heading"><div><p class="eyebrow">EFFORT, REMEMBERED</p><h1 id="workout-history-heading">Workout <span>history.</span></h1><p class="subheading">Completed sessions keep a snapshot of the plan you followed.</p></div></div>
          <div class="workout-history-list"></div>
          <p class="workout-history-message" role="status" aria-live="polite"></p>
          <button type="button" class="secondary retry-workout-history" hidden>Retry loading workout history</button>
          <button type="button" class="secondary load-older-workouts" hidden>Load older workouts</button>
        </section>
        <section class="my-day-view" id="my-day" aria-labelledby="my-day-heading" ${this.currentPage !== 'my-day' ? 'hidden' : ''}>
          ${renderMyDay(this.data, this.session, this.myDayMemberId, this.householdToday(), this.formatQuantity)}
        </section>
      </main>
      <dialog class="meal-dialog" aria-labelledby="meal-dialog-title">
        <form class="meal-form">
          <div class="dialog-heading"><div><p class="eyebrow">ADD TO THE TABLE</p><h2 id="meal-dialog-title">Plan a meal</h2></div><button type="button" class="icon-button close-dialog" aria-label="Close">×</button></div>
          <label>Meal<select name="mealId" required>${this.data.meals.map((meal) => `<option value="${meal.id}">${escapeHtml(meal.name)} · ${meal.caloriesPerServing} cal / serving</option>`).join('')}</select></label>
          <div class="form-row"><label>Day<select name="date">${weekDates.map((date) => `<option value="${dateKey(date)}">${dateFormatter.format(date)}</option>`).join('')}</select></label><label>Meal time<select name="slot">${slots.map((slot) => `<option value="${slot}">${slotLabels[slot]}</option>`).join('')}</select></label></div>
          <label>Total servings<input name="servings" type="number" min="0.5" max="100" step="0.5" value="2" required></label>
          <fieldset class="portion-fields"><legend>Split the servings</legend>${this.data.household.members.map((member) => `<label>${escapeHtml(member.displayName)}<input name="portion-${member.id}" type="number" min="0" max="100" step="0.25" value="${2 / this.data!.household.members.length}" required></label>`).join('')}</fieldset>
          <p class="form-hint">The portions should add up to the total servings. They start split evenly.</p>
          <p class="dialog-error" role="alert"></p>
          <button class="primary submit-meal" type="submit">Add to this week</button>
        </form>
      </dialog>
      <dialog class="recipe-dialog" aria-labelledby="recipe-dialog-title">
        <form class="recipe-form">
          <div class="dialog-heading"><div><p class="eyebrow">SAVE IT FOR NEXT TIME</p><h2 id="recipe-dialog-title">Add a recipe</h2></div><button type="button" class="icon-button close-recipe" aria-label="Close">×</button></div>
          <label>Name<input name="name" maxlength="120" required placeholder="e.g. Sunday tomato soup"></label>
          <label>Description<textarea name="description" rows="2" maxlength="2000" placeholder="What makes this one a keeper?"></textarea></label>
          <label>Photo<input name="photo" type="file" accept="image/*" capture="environment"><span class="form-hint">Take a photo or choose one from your device.</span></label>
          <label>Or paste a photo URL<input name="photoUrl" type="url" placeholder="https://…"></label>
          <input name="existingPhotoUrl" type="hidden">
          <label>Recipe link <span>(optional)</span><input name="sourceUrl" type="url" maxlength="2048" placeholder="https://…"></label>
          <div class="form-row"><label>Recipe servings<input name="servings" type="number" min="0.5" max="100" step="0.5" value="2" required></label><label>Calories per serving<input name="caloriesPerServing" type="number" min="0" max="10000" value="400" required></label></div>
          <section class="recipe-editor-section">
            <div class="editor-section-heading"><div><strong>Ingredients</strong><span>Amounts scale with the planned servings.</span></div><button type="button" class="secondary add-ingredient">＋ Add another ingredient</button></div>
            <div class="ingredient-list">${ingredientRow()}</div>
            <datalist id="ingredient-units"><option value="each"><option value="g"><option value="kg"><option value="ml"><option value="L"><option value="tsp"><option value="tbsp"><option value="cup"><option value="oz"><option value="lb"><option value="clove"><option value="can"><option value="package"><option value="bunch"><option value="pinch"><option value="slice"><option value="to taste"></datalist>
            <p class="form-hint">Use the same ingredient name and variation to combine items; e.g., tomatoes + chopped.</p>
          </section>
          <section class="recipe-editor-section">
            <div class="editor-section-heading"><div><strong>Directions</strong><span>Add the steps in the order you cook them.</span></div><button type="button" class="secondary add-step">＋ Add a step</button></div>
            <div class="step-list">${stepRow(1)}</div>
          </section>
          <p class="dialog-error" role="alert"></p>
          <button class="primary submit-recipe" type="submit">Save recipe</button>
        </form>
      </dialog>
      <dialog class="task-dialog" aria-labelledby="task-dialog-title">
        <form class="task-form">
          <div class="dialog-heading"><div><p class="eyebrow">A THOUGHT FOR THE HOUSE</p><h2 id="task-dialog-title">Add a note or task</h2></div><button type="button" class="icon-button close-task" aria-label="Close">×</button></div>
          <label>Title<input name="title" maxlength="160" required placeholder="e.g. Replace the hallway bulb"></label>
          <label>Details<textarea name="description" rows="4" maxlength="2000" placeholder="Add a note or a few helpful details…"></textarea></label>
          <label class="task-due-field">Reminder date <span>(optional)</span><input name="dueDate" type="date"></label>
          <fieldset class="chore-fields" hidden disabled>
            <legend>Repeat this chore</legend>
            <label>Frequency<select name="cadence" class="chore-cadence" required>
              <option value="daily">Every day</option>
              <option value="weekly">Every week</option>
            </select></label>
            <label class="chore-weekday-field" hidden>Day of week<select name="weekday">
              <option value="0">Sunday</option><option value="1">Monday</option><option value="2">Tuesday</option>
              <option value="3">Wednesday</option><option value="4">Thursday</option><option value="5">Friday</option>
              <option value="6">Saturday</option>
            </select></label>
            <label>First due date<input name="startDate" type="date" required></label>
            <p class="form-hint">Completing a chore creates its next occurrence on the Board. Manage this schedule here.</p>
          </fieldset>
          ${this.session?.authMode === 'oidc' ? '' : '<label>Created by'}
          ${this.session?.authMode === 'oidc' ? '' : `<span class="member-picker-control creator-picker"><span class="member-picker-avatar is-placeholder" aria-hidden="true">?</span><select class="member-picker-select" name="createdByMemberId" required><option value="" disabled selected>Choose a household member</option>${this.data.household.members.map((member) => `<option value="${escapeHtml(member.id)}">${escapeHtml(member.displayName)}</option>`).join('')}</select></span></label>`}
          <label>Assigned to <span>(optional)</span>
            <span class="member-picker-control assignee-picker"><span class="member-picker-avatar is-placeholder" aria-hidden="true">-</span><select class="member-picker-select" name="assignedToMemberId"><option value="">Unassigned</option>${this.data.household.members.map((member) => `<option value="${escapeHtml(member.id)}">${escapeHtml(member.displayName)}</option>`).join('')}</select></span>
          </label>
          <p class="dialog-error" role="alert"></p>
          <button class="primary submit-task" type="submit">Save to board</button>
        </form>
      </dialog>
      <dialog class="workout-dialog" aria-labelledby="workout-dialog-title">
        <form class="workout-form">
          <div class="dialog-heading"><div><p class="eyebrow">A PLAN THAT MOVES WITH YOU</p><h2 id="workout-dialog-title">Add a workout plan</h2></div><button type="button" class="icon-button close-workout" aria-label="Close">×</button></div>
          <label>Workout group name<input name="name" maxlength="120" required placeholder="e.g. Leg Day"></label>
          <label>For<select name="memberId" required>${this.data.household.members.filter((member) => this.session?.authMode !== 'oidc' || member.id === this.session.memberId).map((member) => `<option value="${escapeHtml(member.id)}">${escapeHtml(member.displayName)}</option>`).join('')}</select></label>
          <fieldset class="workout-day-fields"><legend>Repeat on</legend><div class="workout-weekday-options">${workoutWeekdayOrder.map((day) => `<label><input type="checkbox" name="scheduleDay" value="${day}"><span>${weekdayLabels[day]!.slice(0, 3)}</span></label>`).join('')}</div></fieldset>
          <label>Weight unit<select name="weightUnit"><option value="lb" selected>Pounds (lb)</option><option value="kg">Kilograms (kg)</option></select></label>
          <section class="workout-exercise-editor">
            <div class="editor-section-heading"><div><strong>Exercises</strong><span>Include sets, reps, weight, and optional focus tags.</span></div><button type="button" class="secondary add-workout-exercise">＋ Add exercise</button></div>
            <div class="workout-exercise-list">${workoutExerciseRow()}</div>
          </section>
          <p class="form-hint">A weight of 0 is useful for bodyweight exercises.</p>
          <p class="dialog-error" role="alert"></p>
          <button class="primary submit-workout" type="submit">Save workout plan</button>
        </form>
      </dialog>
      <div class="portal-controls">
        <div class="presence-indicator ${this.realtimeConnected ? 'is-connected' : 'is-disconnected'}">
          <button type="button" class="presence-button" aria-label="${escapeHtml(this.presenceAccessibleName())}" aria-describedby="presence-tooltip" aria-controls="presence-tooltip" aria-expanded="false"><span class="presence-icon" aria-hidden="true">${this.realtimeConnected ? '✓' : '×'}</span></button>
          <div class="presence-tooltip" id="presence-tooltip" role="tooltip">
            <strong class="presence-tooltip-heading">${this.realtimeConnected ? 'Connected' : 'Not connected'}</strong>
            <p class="presence-tooltip-status">${this.realtimeConnected ? 'Live household updates are active.' : 'Trying to connect to live updates.'}</p>
            <span class="presence-tooltip-label">Other household members</span>
            <div class="presence-members">${this.renderPresenceMembers()}</div>
          </div>
        </div>
        <details class="appearance-menu">
          <summary aria-label="Appearance settings" title="Appearance settings"><span aria-hidden="true">◐</span></summary>
          <div class="appearance-popover">
            <label for="appearance-select">Color theme</label>
            <select class="appearance-select" id="appearance-select" aria-label="Color theme">${themeOptions.map((option) => `<option value="${option.value}" ${this.themePreference === option.value ? 'selected' : ''}>${option.label}</option>`).join('')}</select>
          </div>
        </details>
      </div>
      <div class="toast" role="status" aria-live="polite"></div>
    `;

    this.querySelectorAll<HTMLDialogElement>('dialog').forEach((dialog) => {
      dialog.addEventListener('close', this.handleRealtimeEditorClosed);
    });
    this.bindEvents();
    if (this.workoutHistoryLoaded) this.renderWorkoutHistory();
  }

  private renderTaskBoard(): string {
    return renderTaskBoard(this.data!.tasks, this.householdTodayKey());
  }

  private renderChores(): string {
    return renderChores(this.data!.chores);
  }

  private renderWorkoutPlans(): string {
    return renderWorkoutPlans(this.data!.workoutRoutines, this.formatQuantity);
  }

  private renderWorkoutCompletion(entry: WorkoutCompletion): string {
    return renderWorkoutCompletion(entry, this.formatQuantity);
  }

  private renderWorkoutHistory(): void {
    const list = this.querySelector<HTMLElement>('.workout-history-list');
    const message = this.querySelector<HTMLElement>('.workout-history-message');
    const loadOlder = this.querySelector<HTMLButtonElement>('.load-older-workouts');
    if (!list || !message || !loadOlder) return;
    const retry = this.querySelector<HTMLButtonElement>('.retry-workout-history');
    if (!retry) return;
    list.innerHTML = this.workoutHistory.map((entry) => this.renderWorkoutCompletion(entry)).join('');
    if (this.workoutHistoryLoading) message.textContent = 'Loading workout history…';
    else if (this.workoutHistoryError) {
      message.textContent = this.workoutHistoryError;
      message.setAttribute('role', 'alert');
    } else {
      message.removeAttribute('role');
      message.textContent = this.workoutHistory.length ? '' : 'No completed workouts yet. Finished sessions will be saved here.';
    }
    retry.hidden = !this.workoutHistoryError || this.workoutHistoryLoading;
    loadOlder.hidden = !this.workoutHistoryCursor || this.workoutHistoryLoading;
  }

  private async loadWorkoutHistory(append = false): Promise<void> {
    if (this.workoutHistoryLoading) {
      if (!append) this.workoutHistoryRefreshPending = true;
      return;
    }
    this.workoutHistoryLoading = true;
    this.workoutHistoryError = '';
    this.workoutHistoryErrorAppend = append;
    this.renderWorkoutHistory();
    try {
      const query = new URLSearchParams();
      if (append && this.workoutHistoryCursor) {
        query.set('beforeDate', this.workoutHistoryCursor.beforeDate);
        query.set('beforeId', this.workoutHistoryCursor.beforeId);
      }
      const page = await request<WorkoutHistoryPage>(`/api/workouts/history${query.size ? `?${query}` : ''}`);
      this.workoutHistory = append ? [...this.workoutHistory, ...page.entries] : page.entries;
      this.workoutHistoryCursor = page.nextCursor;
      this.workoutHistoryLoaded = true;
      this.workoutHistoryError = '';
    } catch (error) {
      this.workoutHistoryError = error instanceof Error ? error.message : 'Workout history could not be loaded.';
    } finally {
      this.workoutHistoryLoading = false;
      this.renderWorkoutHistory();
      if (this.workoutHistoryRefreshPending) {
        this.workoutHistoryRefreshPending = false;
        this.workoutHistoryLoaded = false;
        void this.loadWorkoutHistory();
      }
    }
  }

  private renderArchivedTasks(): string {
    return renderArchivedTasks(this.archivedTasks, this.archiveLoading, this.archiveError);
  }

  private refreshRecipeRatingSummaries(): void {
    for (const card of this.querySelectorAll<HTMLElement>('.recipe-card')) {
      const meal = this.data!.meals.find((item) => item.id === card.dataset.mealId);
      if (!meal) continue;
      const value = card.querySelector<HTMLElement>('.rating-value');
      const count = card.querySelector<HTMLElement>('.rating-count');
      if (!value || !count) continue;
      value.textContent = meal.averageRating === null ? 'No ratings yet' : `★ ${meal.averageRating} / 5`;
      count.textContent = `(${meal.ratingCount})`;
    }
  }

  private renderHistory(): void {
    const list = this.querySelector<HTMLElement>('.history-list');
    if (!list) return;
    list.innerHTML = this.history.map((entry) => renderHistoryEntry(entry, this.session, this.formatQuantity)).join('');
    const message = this.querySelector<HTMLElement>('.history-message')!;
    const retry = this.querySelector<HTMLButtonElement>('.retry-history')!;
    if (this.historyError) {
      message.setAttribute('role', 'alert');
      message.textContent = this.historyError;
    } else {
      message.setAttribute('role', 'status');
      if (this.historyLoading) message.textContent = 'Loading past meals…';
      else if (!this.history.length) message.textContent = 'No past meals yet. Planned meals will show up here after their date.';
      else message.textContent = '';
    }
    retry.hidden = !this.historyError || this.historyLoading;
    this.querySelector<HTMLButtonElement>('.load-older')!.hidden = !this.historyCursor || this.historyLoading || Boolean(this.historyError);
  }

  private async loadHistory(append = false): Promise<void> {
    if (this.historyLoading) {
      if (!append) this.historyRefreshPending = true;
      return;
    }
    this.historyLoading = true;
    this.historyError = '';
    this.historyErrorAppend = append;
    this.renderHistory();
    try {
      const query = new URLSearchParams();
      if (append && this.historyCursor) {
        query.set('beforeDate', this.historyCursor.beforeDate);
        query.set('beforeId', this.historyCursor.beforeId);
      }
      const page = await request<HistoryPage>(`/api/history${query.size ? `?${query}` : ''}`);
      this.history = append ? [...this.history, ...page.entries] : page.entries;
      this.historyCursor = page.nextCursor;
      this.historyLoaded = true;
    } catch (error) {
      this.historyError = error instanceof Error ? error.message : 'History could not be loaded.';
    } finally {
      this.historyLoading = false;
      this.renderHistory();
      if (this.historyRefreshPending) {
        this.historyRefreshPending = false;
        this.historyLoaded = false;
        void this.loadHistory();
      }
    }
  }

  private async showPage(
    page: 'planner' | 'history' | 'board' | 'chores' | 'my-day' | 'workouts' | 'workout-history',
    section: 'planner' | 'recipes' | 'shopping' | 'history' | 'board' | 'chores' | 'my-day' | 'workouts' | 'workout-history' = page,
  ): Promise<void> {
    this.currentPage = page;
    this.currentSection = section;
    document.title = {
      planner: 'Household — Meal planner',
      recipes: 'Household — Recipes',
      shopping: 'Household — Shopping list',
      history: 'Household — Meal history',
      board: 'Household — Board',
      chores: 'Household — Chores',
      'my-day': 'Household — My Day',
      workouts: 'Household — Workout plans',
      'workout-history': 'Household — Workout history',
    }[section];
    this.querySelector<HTMLElement>('.planner-view')!.hidden = page !== 'planner';
    this.querySelector<HTMLElement>('.history-view')!.hidden = page !== 'history';
    this.querySelector<HTMLElement>('.board-view')!.hidden = page !== 'board';
    this.querySelector<HTMLElement>('.chores-view')!.hidden = page !== 'chores';
    this.querySelector<HTMLElement>('.workout-view')!.hidden = page !== 'workouts';
    this.querySelector<HTMLElement>('.workout-history-view')!.hidden = page !== 'workout-history';
    this.querySelector<HTMLElement>('.my-day-view')!.hidden = page !== 'my-day';
    this.querySelector<HTMLElement>('.meal-subnav')!.hidden = page === 'board' || page === 'chores' || page === 'my-day' || page === 'workouts' || page === 'workout-history';
    this.querySelector<HTMLElement>('.household-subnav')!.hidden = page !== 'board' && page !== 'chores';
    this.querySelector<HTMLElement>('.workout-subnav')!.hidden = page !== 'workouts' && page !== 'workout-history';
    this.querySelectorAll<HTMLElement>('.main-nav [data-page]').forEach((link) => {
      const active = link.dataset.page === 'household'
        ? page === 'board' || page === 'chores'
        : link.dataset.page === 'workouts'
          ? page === 'workouts' || page === 'workout-history'
        : link.dataset.page === 'my-day'
          ? page === 'my-day'
          : page !== 'board' && page !== 'chores' && page !== 'my-day' && page !== 'workouts' && page !== 'workout-history';
      link.classList.toggle('active', active);
      if (active) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    });
    this.querySelectorAll<HTMLElement>('.subnav [data-section]').forEach((link) => {
      const active = link.dataset.section === section;
      link.classList.toggle('active', active);
      if (active) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    });
    if (page === 'history' && !this.historyLoaded) await this.loadHistory();
    if (page === 'workout-history' && !this.workoutHistoryLoaded) await this.loadWorkoutHistory();
  }

  private formatQuantity(quantity: number): string {
    return Number.isInteger(quantity) ? quantity.toString() : Number(quantity.toFixed(2)).toString();
  }

  private caloriesForDate(memberId: string, date: string): number {
    return caloriesForDate(this.data!, memberId, date);
  }

  private caloriesForToday(memberId: string): number {
    return this.caloriesForDate(memberId, this.householdTodayKey());
  }

  private bindEvents(): void {
    const presenceButton = this.querySelector<HTMLButtonElement>('.presence-button');
    presenceButton?.addEventListener('click', () => {
      const indicator = presenceButton.closest<HTMLElement>('.presence-indicator');
      if (!indicator) return;
      const isOpen = indicator.classList.toggle('is-open');
      presenceButton.setAttribute('aria-expanded', String(isOpen));
    });
    this.querySelector<HTMLSelectElement>('.appearance-select')?.addEventListener('change', (event) => {
      this.setThemePreference((event.currentTarget as HTMLSelectElement).value);
    });
    this.querySelector('.invite-member')?.addEventListener('click', () => void this.createInvitation());
    this.querySelector('.sign-out')?.addEventListener('click', () => void this.signOut());
    this.querySelector('.previous-week')?.addEventListener('click', () => this.shiftWeek(-7));
    this.querySelector('.next-week')?.addEventListener('click', () => this.shiftWeek(7));
    this.querySelector('.today-button')?.addEventListener('click', () => {
      this.weekStart = mondayOf(this.householdToday());
      void this.load();
    });
    this.querySelector('.add-meal')?.addEventListener('click', () => this.openMealDialog());
    this.querySelector('.close-dialog')?.addEventListener('click', () => this.closeMealDialog());
    this.querySelectorAll('.add-recipe').forEach((button) => button.addEventListener('click', () => this.openRecipeDialog()));
    this.querySelector('.close-recipe')?.addEventListener('click', () => this.closeRecipeDialog());
    this.querySelectorAll<HTMLButtonElement>('.slot-add').forEach((button) => {
      button.addEventListener('click', () => this.openMealDialog(button.dataset.date, button.dataset.slot as Slot));
    });
    this.querySelectorAll<HTMLButtonElement>('.remove-entry').forEach((button) => {
      button.addEventListener('click', () => void this.removeEntry(button.dataset.id!));
    });
    this.querySelectorAll<HTMLButtonElement>('.copy-entry').forEach((button) => {
      button.addEventListener('click', () => {
        const entry = this.data!.entries.find((item) => item.id === button.dataset.id);
        if (entry) this.openMealDialog(undefined, undefined, entry);
      });
    });
    this.querySelectorAll<HTMLButtonElement>('.edit-recipe').forEach((button) => {
      button.addEventListener('click', () => {
        const meal = this.data!.meals.find((item) => item.id === button.dataset.mealId);
        if (meal) this.openRecipeDialog(meal);
      });
    });
    this.querySelectorAll<HTMLButtonElement>('.archive-recipe').forEach((button) => {
      button.addEventListener('click', () => void this.archiveRecipe(button.dataset.mealId!));
    });
    this.querySelector<HTMLElement>('.history-list')?.addEventListener('click', (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const button = target.closest<HTMLButtonElement>('.history-rating-stars button');
      if (button) void this.ratePlanEntry(button);
    });
    this.querySelector<HTMLElement>('.history-list')?.addEventListener('keydown', (event: KeyboardEvent) => {
      const target = event.target;
      if (!(target instanceof HTMLButtonElement) || !target.matches('.history-rating-stars [role="radio"]')) return;
      const radioGroup = target.closest('[role="radiogroup"]');
      if (!radioGroup) return;
      const radios = [...radioGroup.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
      const currentIndex = radios.indexOf(target);
      let nextIndex: number;
      switch (event.key) {
        case 'ArrowRight':
        case 'ArrowDown':
          nextIndex = (currentIndex + 1) % radios.length;
          break;
        case 'ArrowLeft':
        case 'ArrowUp':
          nextIndex = (currentIndex - 1 + radios.length) % radios.length;
          break;
        case 'Home':
          nextIndex = 0;
          break;
        case 'End':
          nextIndex = radios.length - 1;
          break;
        default:
          return;
      }
      event.preventDefault();
      const nextRadio = radios[nextIndex];
      if (nextRadio) {
        nextRadio.focus();
        void this.ratePlanEntry(nextRadio);
      }
    });
    this.querySelectorAll<HTMLButtonElement>('.retry').forEach((button) => {
      button.addEventListener('click', () => void this.load());
    });
    this.querySelector('.retry-history')?.addEventListener('click', () => void this.loadHistory(this.historyErrorAppend));
    this.querySelector('.retry-workout-history')?.addEventListener('click', () => void this.loadWorkoutHistory(this.workoutHistoryErrorAppend));
    this.querySelector('.load-older')?.addEventListener('click', () => void this.loadHistory(true));
    this.querySelector('.load-older-workouts')?.addEventListener('click', () => void this.loadWorkoutHistory(true));
    this.querySelectorAll<HTMLInputElement>('.shopping-item input').forEach((checkbox) => {
      checkbox.addEventListener('change', () => void this.setShoppingChecked(checkbox));
    });
    this.querySelector<HTMLFormElement>('.meal-form')?.addEventListener('submit', (event) => {
      event.preventDefault();
      void this.addPlanEntry(new FormData(event.currentTarget as HTMLFormElement));
    });
    const recipeForm = this.querySelector<HTMLFormElement>('.recipe-form')!;
    recipeForm.addEventListener('click', (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest('.add-ingredient')) {
        const list = recipeForm.querySelector('.ingredient-list')!;
        if (list.querySelectorAll('.ingredient-row').length >= 100) {
          this.showToast('A recipe can have up to 100 ingredients.');
          return;
        }
        list.insertAdjacentHTML('beforeend', ingredientRow());
      } else if (target.closest('.add-step')) {
        const list = recipeForm.querySelector('.step-list')!;
        if (list.querySelectorAll('.step-row').length >= 50) {
          this.showToast('A recipe can have up to 50 steps.');
          return;
        }
        list.insertAdjacentHTML('beforeend', stepRow(list.querySelectorAll('.step-row').length + 1));
      } else if (target.closest('[data-remove-ingredient]')) {
        const list = recipeForm.querySelector('.ingredient-list')!;
        target.closest('.ingredient-row')?.remove();
        if (!list.querySelector('.ingredient-row')) list.insertAdjacentHTML('beforeend', ingredientRow());
      } else if (target.closest('[data-remove-step]')) {
        const list = recipeForm.querySelector('.step-list')!;
        target.closest('.step-row')?.remove();
        list.querySelectorAll<HTMLElement>('.step-number').forEach((number, index) => {
          number.textContent = String(index + 1);
        });
      }
    });
    recipeForm.addEventListener('submit', (event) => {
      event.preventDefault();
      void this.saveRecipe(new FormData(event.currentTarget as HTMLFormElement));
    });
    this.querySelector('.add-task')?.addEventListener('click', () => this.openTaskDialog());
    this.querySelector('.task-archive-toggle')?.addEventListener('click', () => void this.toggleTaskArchive());
    this.querySelectorAll<HTMLButtonElement>('.retry-archive').forEach((button) => {
      button.addEventListener('click', () => void this.loadArchivedTasks());
    });
    this.querySelector('.add-chore')?.addEventListener('click', () => this.openTaskDialog(undefined, true));
    this.querySelector('.add-workout')?.addEventListener('click', () => this.openWorkoutDialog());
    this.querySelector('.close-task')?.addEventListener('click', () => this.closeTaskDialog());
    this.querySelector('.close-workout')?.addEventListener('click', () => this.closeWorkoutDialog());
    this.querySelector<HTMLSelectElement>('.chore-cadence')?.addEventListener('change', (event) => {
      const cadence = (event.currentTarget as HTMLSelectElement).value;
      const weekdayField = this.querySelector<HTMLElement>('.chore-weekday-field')!;
      const weekday = this.querySelector<HTMLSelectElement>('[name="weekday"]')!;
      weekdayField.hidden = cadence !== 'weekly';
      weekday.required = cadence === 'weekly';
    });
    this.querySelectorAll<HTMLButtonElement>('.chore-toggle').forEach((button) => {
      button.addEventListener('click', () => void this.setChoreActive(button.dataset.choreId!, button.dataset.active === 'true'));
    });
    this.querySelectorAll<HTMLButtonElement>('.chore-delete').forEach((button) => {
      button.addEventListener('click', () => void this.deleteChore(button.dataset.choreId!));
    });
    this.querySelectorAll<HTMLButtonElement>('.edit-workout').forEach((button) => {
      button.addEventListener('click', () => {
        const routine = this.data!.workoutRoutines.find((item) => item.id === button.dataset.workoutId);
        if (routine) this.openWorkoutDialog(routine);
      });
    });
    this.querySelectorAll<HTMLButtonElement>('.toggle-workout').forEach((button) => {
      button.addEventListener('click', () => void this.setWorkoutActive(button.dataset.workoutId!, button.dataset.active === 'true'));
    });
    this.querySelectorAll<HTMLButtonElement>('.workout-delete').forEach((button) => {
      button.addEventListener('click', () => void this.deleteWorkout(button.dataset.workoutId!));
    });
    this.querySelectorAll<HTMLButtonElement>('.complete-workout').forEach((button) => {
      button.addEventListener('click', () => void this.completeWorkout(button.dataset.workoutId!));
    });
    this.querySelectorAll<HTMLButtonElement>('.task-edit').forEach((button) => {
      button.addEventListener('click', () => {
        const task = this.data!.tasks.find((item) => item.id === button.dataset.taskId);
        if (task) this.openTaskDialog(task);
      });
    });
    this.querySelectorAll<HTMLButtonElement>('.task-archive').forEach((button) => {
      button.addEventListener('click', () => void this.archiveTask(button.dataset.taskId!));
    });
    this.querySelectorAll<HTMLButtonElement>('.task-restore').forEach((button) => {
      button.addEventListener('click', () => void this.restoreTask(button.dataset.taskId!));
    });
    this.querySelectorAll<HTMLSelectElement>('.task-status').forEach((select) => {
      select.addEventListener('change', () => void this.updateTaskStatus(select));
    });
    this.querySelector<HTMLSelectElement>('.my-day-member-select')?.addEventListener('change', (event) => {
      this.setMyDayMember((event.currentTarget as HTMLSelectElement).value);
    });
    this.querySelectorAll<HTMLSelectElement>('.member-picker-select').forEach((select) => {
      select.addEventListener('change', () => this.updateMemberPicker(select));
    });
    this.querySelectorAll<HTMLElement>('.task-card').forEach((card) => {
      card.addEventListener('dragstart', (event) => {
        const taskId = card.dataset.taskId;
        if (!taskId || !event.dataTransfer) {
          event.preventDefault();
          return;
        }
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', taskId);
        card.classList.add('is-dragging');
      });
      card.addEventListener('dragend', () => {
        card.classList.remove('is-dragging');
        this.querySelectorAll('.task-column').forEach((column) => column.classList.remove('is-drop-target'));
      });
    });
    this.querySelectorAll<HTMLElement>('.task-column').forEach((column) => {
      column.addEventListener('dragover', (event) => {
        if (!event.dataTransfer?.types.includes('text/plain')) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        column.classList.add('is-drop-target');
      });
      column.addEventListener('dragleave', (event) => {
        if (event.relatedTarget instanceof Node && column.contains(event.relatedTarget)) return;
        column.classList.remove('is-drop-target');
      });
      column.addEventListener('drop', (event) => {
        event.preventDefault();
        column.classList.remove('is-drop-target');
        const taskId = event.dataTransfer?.getData('text/plain');
        const status = taskStatuses.find((candidate) => candidate === column.dataset.taskStatus);
        const task = this.data!.tasks.find((item) => item.id === taskId);
        if (!taskId || !status || !task || task.status === status) return;
        void this.setTaskStatus(taskId, status);
      });
    });
    this.querySelector<HTMLFormElement>('.task-form')?.addEventListener('submit', (event) => {
      event.preventDefault();
      void this.saveTask(new FormData(event.currentTarget as HTMLFormElement));
    });
    const workoutForm = this.querySelector<HTMLFormElement>('.workout-form')!;
    workoutForm.addEventListener('click', (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const list = workoutForm.querySelector<HTMLElement>('.workout-exercise-list')!;
      if (target.closest('.add-workout-exercise')) {
        if (list.querySelectorAll('.workout-exercise-row').length >= 30) {
          this.showToast('A workout plan can have up to 30 exercises.');
          return;
        }
        list.insertAdjacentHTML('beforeend', workoutExerciseRow());
      } else if (target.closest('[data-remove-workout-exercise]')) {
        target.closest('.workout-exercise-row')?.remove();
        if (!list.querySelector('.workout-exercise-row')) list.insertAdjacentHTML('beforeend', workoutExerciseRow());
      }
    });
    workoutForm.addEventListener('submit', (event) => {
      event.preventDefault();
      void this.saveWorkoutRoutine(new FormData(event.currentTarget as HTMLFormElement));
    });
    const planForm = this.querySelector<HTMLFormElement>('.meal-form')!;
    const servingsInput = planForm.elements.namedItem('servings') as HTMLInputElement;
    let evenlySplit = true;
    planForm.querySelectorAll<HTMLInputElement>('.portion-fields input').forEach((input) => {
      input.addEventListener('input', () => { evenlySplit = false; });
    });
    servingsInput.addEventListener('input', () => {
      if (!evenlySplit) return;
      const servingsPerMember = Number(servingsInput.value) / this.data!.household.members.length;
      this.data!.household.members.forEach((member) => {
        (planForm.elements.namedItem(`portion-${member.id}`) as HTMLInputElement).value = String(servingsPerMember);
      });
    });
    this.querySelectorAll<HTMLInputElement>('.calorie-target').forEach((input) => {
      input.addEventListener('change', () => void this.updateCalorieTarget(input));
    });
  }

  private shiftWeek(days: number): void {
    this.weekStart.setDate(this.weekStart.getDate() + days);
    void this.load();
  }

  private openMealDialog(date?: string, slot?: Slot, copiedEntry?: PlanEntry): void {
    const dialog = this.querySelector<HTMLDialogElement>('.meal-dialog')!;
    const form = this.querySelector<HTMLFormElement>('.meal-form')!;
    form.reset();
    const servingsInput = form.elements.namedItem('servings') as HTMLInputElement;
    servingsInput.value = String(copiedEntry?.servings ?? 2);
    for (const member of this.data!.household.members) {
      const portionInput = form.elements.namedItem(`portion-${member.id}`) as HTMLInputElement;
      portionInput.value = String(copiedEntry?.portions.find((portion) => portion.memberId === member.id)?.servings
        ?? (Number(servingsInput.value) / this.data!.household.members.length));
    }
    if (copiedEntry) (form.elements.namedItem('mealId') as HTMLSelectElement).value = copiedEntry.mealId;
    const defaultDate = date ?? (copiedEntry ? copiedEntry.date : dateKey(this.weekStart));
    if (copiedEntry || date) (form.elements.namedItem('date') as HTMLSelectElement).value = defaultDate;
    if (date) (form.elements.namedItem('date') as HTMLSelectElement).value = date;
    if (slot || copiedEntry) (form.elements.namedItem('slot') as HTMLSelectElement).value = slot ?? copiedEntry!.slot;
    dialog.showModal();
  }

  private closeMealDialog(): void {
    this.querySelector<HTMLDialogElement>('.meal-dialog')?.close();
  }

  private openTaskDialog(task?: HouseholdTask, chore = false): void {
    const form = this.querySelector<HTMLFormElement>('.task-form')!;
    form.reset();
    this.editingTaskId = task?.id ?? null;
    this.creatingChore = chore;
    (form.elements.namedItem('title') as HTMLInputElement).value = task?.title ?? '';
    (form.elements.namedItem('description') as HTMLTextAreaElement).value = task?.description ?? '';
    (form.elements.namedItem('dueDate') as HTMLInputElement).value = task?.dueDate ?? '';
    const dueDateField = form.querySelector<HTMLElement>('.task-due-field')!;
    const choreFields = form.querySelector<HTMLFieldSetElement>('.chore-fields')!;
    const cadenceSelect = form.elements.namedItem('cadence') as HTMLSelectElement;
    const weekdaySelect = form.elements.namedItem('weekday') as HTMLSelectElement;
    dueDateField.hidden = chore;
    choreFields.hidden = !chore;
    choreFields.disabled = !chore;
    cadenceSelect.value = 'daily';
    weekdaySelect.value = String(this.householdToday().getDay());
    weekdaySelect.required = false;
    (form.elements.namedItem('startDate') as HTMLInputElement).value = this.householdTodayKey();
    form.querySelector<HTMLElement>('.chore-weekday-field')!.hidden = true;
    const creatorSelect = form.elements.namedItem('createdByMemberId') as HTMLSelectElement | null;
    if (creatorSelect) {
      creatorSelect.disabled = Boolean(task);
      creatorSelect.value = task?.createdByMemberId ?? '';
      creatorSelect.options[0]!.textContent = task && !task.createdByMemberId ? 'Creator unavailable' : 'Choose a household member';
    }
    const assignedToSelect = form.elements.namedItem('assignedToMemberId') as HTMLSelectElement;
    assignedToSelect.value = task?.assignedToMemberId ?? '';
    if (creatorSelect) this.updateMemberPicker(creatorSelect);
    this.updateMemberPicker(assignedToSelect);
    form.querySelector<HTMLElement>('.dialog-error')!.textContent = '';
    form.querySelector<HTMLHeadingElement>('.dialog-heading h2')!.textContent = task ? 'Edit note or task' : chore ? 'Add a recurring chore' : 'Add a note or task';
    form.querySelector<HTMLButtonElement>('.submit-task')!.textContent = task ? 'Save changes' : chore ? 'Create chore' : 'Save to board';
    this.querySelector<HTMLDialogElement>('.task-dialog')?.showModal();
  }

  private updateMemberPicker(select: HTMLSelectElement): void {
    const avatar = select.closest<HTMLElement>('.member-picker-control')?.querySelector<HTMLElement>('.member-picker-avatar');
    if (!avatar) return;
    const member = this.data!.household.members.find((item) => item.id === select.value);
    avatar.textContent = member?.displayName.trim().slice(0, 1).toUpperCase() ?? (select.name === 'createdByMemberId' ? '?' : '-');
    avatar.classList.toggle('is-placeholder', !member);
  }

  private closeTaskDialog(): void {
    this.querySelector<HTMLDialogElement>('.task-dialog')?.close();
    this.editingTaskId = null;
    this.creatingChore = false;
  }

  private async saveTask(formData: FormData): Promise<void> {
    const error = this.querySelector<HTMLElement>('.task-form .dialog-error')!;
    const details = {
      title: String(formData.get('title') ?? '').trim(),
      description: String(formData.get('description') ?? '').trim(),
      dueDate: String(formData.get('dueDate') ?? '').trim() || null,
      assignedToMemberId: String(formData.get('assignedToMemberId') ?? '').trim() || null,
    };
    const body = this.creatingChore
      ? {
        title: details.title,
        description: details.description,
        cadence: String(formData.get('cadence') ?? 'daily') as ChoreCadence,
        weekday: String(formData.get('cadence')) === 'weekly' ? Number(formData.get('weekday')) : null,
        startDate: String(formData.get('startDate') ?? ''),
        createdByMemberId: String(formData.get('createdByMemberId') ?? ''),
        assignedToMemberId: details.assignedToMemberId,
      }
      : this.editingTaskId
        ? details
        : { ...details, createdByMemberId: String(formData.get('createdByMemberId') ?? '') };
    try {
      await request(this.creatingChore
        ? '/api/household/chores'
        : this.editingTaskId
          ? `/api/household/tasks/${encodeURIComponent(this.editingTaskId)}`
          : '/api/household/tasks', {
        method: this.creatingChore || !this.editingTaskId ? 'POST' : 'PUT',
        body: JSON.stringify(body),
      });
      const wasEditing = Boolean(this.editingTaskId);
      const wasCreatingChore = this.creatingChore;
      this.closeTaskDialog();
      await this.load();
      this.showToast(wasEditing ? 'Board item updated.' : wasCreatingChore ? 'Recurring chore added.' : 'Added to the household board.');
    } catch (caught) {
      error.textContent = caught instanceof Error ? caught.message : 'The board item could not be saved.';
    }
  }

  private async updateTaskStatus(select: HTMLSelectElement): Promise<void> {
    const id = select.dataset.taskId;
    const status = taskStatuses.find((candidate) => candidate === select.value);
    if (!id || !status) return;
    await this.setTaskStatus(id, status);
  }

  private async setTaskStatus(id: string, status: TaskStatus): Promise<void> {
    try {
      await request(`/api/household/tasks/${encodeURIComponent(id)}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      await this.load();
    } catch (error) {
      this.showToast(error instanceof Error ? error.message : 'The task status could not be updated.');
      await this.load();
    }
  }

  private async toggleTaskArchive(): Promise<void> {
    if (this.showingTaskArchive) {
      this.showingTaskArchive = false;
      document.title = 'Household — Board';
      this.render();
      return;
    }

    this.showingTaskArchive = true;
    document.title = 'Household — Board archive';
    await this.loadArchivedTasks();
  }

  private async loadArchivedTasks(): Promise<void> {
    this.archiveLoading = true;
    this.archiveError = '';
    this.render();
    try {
      this.archivedTasks = await request<HouseholdTask[]>('/api/household/tasks/archive');
    } catch (error) {
      this.archiveError = error instanceof Error ? error.message : 'Archived items could not be loaded.';
    } finally {
      this.archiveLoading = false;
      this.render();
    }
  }

  private async archiveTask(id: string): Promise<void> {
    const task = this.data!.tasks.find((item) => item.id === id);
    if (!task) return;
    try {
      await request(`/api/household/tasks/${encodeURIComponent(id)}/archive`, {
        method: 'PATCH',
        body: JSON.stringify({ archived: true }),
      });
      await this.load();
      this.showToast('Moved to the archive.');
    } catch (error) {
      this.showToast(error instanceof Error ? error.message : 'The board item could not be archived.');
    }
  }

  private async restoreTask(id: string): Promise<void> {
    if (!this.archivedTasks.some((task) => task.id === id)) return;
    try {
      await request(`/api/household/tasks/${encodeURIComponent(id)}/archive`, {
        method: 'PATCH',
        body: JSON.stringify({ archived: false }),
      });
      await this.load();
      await this.loadArchivedTasks();
      this.showToast('Restored to the Board.');
    } catch (error) {
      this.showToast(error instanceof Error ? error.message : 'The board item could not be restored.');
    }
  }

  private async setChoreActive(id: string, active: boolean): Promise<void> {
    try {
      await request(`/api/household/chores/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ active }),
      });
      await this.load();
      this.showToast(active ? 'Chore resumed.' : 'Chore paused.');
    } catch (error) {
      this.showToast(error instanceof Error ? error.message : 'The chore could not be updated.');
      await this.load();
    }
  }

  private async deleteChore(id: string): Promise<void> {
    const chore = this.data!.chores.find((item) => item.id === id);
    if (!chore || !window.confirm(`Delete the "${chore.title}" schedule? Existing Board tasks will stay.`)) return;
    try {
      await request(`/api/household/chores/${encodeURIComponent(id)}`, { method: 'DELETE' });
      await this.load();
      this.showToast('Chore schedule deleted. Existing Board tasks were kept.');
    } catch (error) {
      this.showToast(error instanceof Error ? error.message : 'The chore schedule could not be deleted.');
    }
  }

  private openWorkoutDialog(routine?: WorkoutRoutine): void {
    const form = this.querySelector<HTMLFormElement>('.workout-form')!;
    form.reset();
    this.editingWorkoutId = routine?.id ?? null;
    (form.elements.namedItem('name') as HTMLInputElement).value = routine?.name ?? '';
    const memberSelect = form.elements.namedItem('memberId') as HTMLSelectElement;
    memberSelect.value = routine?.memberId
      ?? (this.data!.household.members.some((member) => member.id === this.myDayMemberId)
        ? this.myDayMemberId
        : this.data!.household.members[0]?.id ?? '');
    (form.elements.namedItem('weightUnit') as HTMLSelectElement).value = routine?.weightUnit ?? 'lb';
    form.querySelectorAll<HTMLInputElement>('[name="scheduleDay"]').forEach((input) => {
      input.checked = routine
        ? routine.scheduleDays.includes(Number(input.value))
        : Number(input.value) === this.householdToday().getDay();
    });
    form.querySelector<HTMLElement>('.workout-exercise-list')!.innerHTML = routine?.exercises.length
      ? routine.exercises.map((exercise) => workoutExerciseRow(exercise)).join('')
      : workoutExerciseRow();
    form.querySelector<HTMLElement>('.dialog-error')!.textContent = '';
    form.querySelector<HTMLHeadingElement>('.dialog-heading h2')!.textContent = routine ? 'Edit workout plan' : 'Add a workout plan';
    form.querySelector<HTMLButtonElement>('.submit-workout')!.textContent = routine ? 'Save changes' : 'Save workout plan';
    this.querySelector<HTMLDialogElement>('.workout-dialog')?.showModal();
  }

  private closeWorkoutDialog(): void {
    this.querySelector<HTMLDialogElement>('.workout-dialog')?.close();
    this.editingWorkoutId = null;
  }

  private async saveWorkoutRoutine(formData: FormData): Promise<void> {
    const error = this.querySelector<HTMLElement>('.workout-form .dialog-error')!;
    const scheduleDays = formData.getAll('scheduleDay').map(Number);
    if (!scheduleDays.length) {
      error.textContent = 'Choose at least one day for this workout plan.';
      return;
    }

    const names = formData.getAll('workoutExerciseName').map((value) => String(value).trim());
    const exercises = names.map((name, index) => ({
      name,
      sets: Number(formData.getAll('workoutExerciseSets')[index]),
      reps: Number(formData.getAll('workoutExerciseReps')[index]),
      weight: Number(formData.getAll('workoutExerciseWeight')[index]),
      focusTags: String(formData.getAll('workoutExerciseFocus')[index] ?? '')
        .split(',')
        .map((tag) => tag.trim())
        .filter(Boolean),
    }));
    const body = {
      name: String(formData.get('name') ?? '').trim(),
      memberId: String(formData.get('memberId') ?? ''),
      scheduleDays,
      weightUnit: String(formData.get('weightUnit') ?? 'lb') as WorkoutWeightUnit,
      exercises,
    };
    const editing = Boolean(this.editingWorkoutId);
    try {
      await request(editing
        ? `/api/workout-routines/${encodeURIComponent(this.editingWorkoutId!)}`
        : '/api/workout-routines', {
        method: editing ? 'PUT' : 'POST',
        body: JSON.stringify(body),
      });
      this.closeWorkoutDialog();
      await this.load();
      this.showToast(editing ? 'Workout plan updated.' : 'Workout plan added.');
    } catch (caught) {
      error.textContent = caught instanceof Error ? caught.message : 'The workout plan could not be saved.';
    }
  }

  private async setWorkoutActive(id: string, active: boolean): Promise<void> {
    try {
      await request(`/api/workout-routines/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ active }),
      });
      await this.load();
      this.showToast(active ? 'Workout plan resumed.' : 'Workout plan paused.');
    } catch (error) {
      this.showToast(error instanceof Error ? error.message : 'The workout plan could not be updated.');
    }
  }

  private async deleteWorkout(id: string): Promise<void> {
    const routine = this.data!.workoutRoutines.find((item) => item.id === id);
    if (!routine || !window.confirm(`Delete "${routine.name}"? Its completion history will be kept.`)) return;
    try {
      await request(`/api/workout-routines/${encodeURIComponent(id)}`, { method: 'DELETE' });
      await this.load();
      this.showToast('Workout plan deleted. Its history was kept.');
    } catch (error) {
      this.showToast(error instanceof Error ? error.message : 'The workout plan could not be deleted.');
    }
  }

  private async completeWorkout(id: string): Promise<void> {
    try {
      await request(`/api/workout-routines/${encodeURIComponent(id)}/completions`, {
        method: 'POST',
        body: JSON.stringify({ date: this.householdTodayKey() }),
      });
      await this.load();
      if (this.workoutHistoryLoaded) await this.loadWorkoutHistory();
      this.showToast('Workout completed and added to your history.');
    } catch (error) {
      this.showToast(error instanceof Error ? error.message : 'The workout could not be completed.');
    }
  }

  private openRecipeDialog(meal?: Meal): void {
    const form = this.querySelector<HTMLFormElement>('.recipe-form')!;
    form.reset();
    this.editingMealId = meal?.id ?? null;
    (form.elements.namedItem('name') as HTMLInputElement).value = meal?.name ?? '';
    (form.elements.namedItem('description') as HTMLTextAreaElement).value = meal?.description ?? '';
    (form.elements.namedItem('photoUrl') as HTMLInputElement).value = meal?.photoUrl?.startsWith('data:')
      ? ''
      : meal?.photoUrl ?? '';
    (form.elements.namedItem('existingPhotoUrl') as HTMLInputElement).value = meal?.photoUrl ?? '';
    (form.elements.namedItem('sourceUrl') as HTMLInputElement).value = meal?.sourceUrl ?? '';
    (form.elements.namedItem('servings') as HTMLInputElement).value = String(meal?.servings ?? 2);
    (form.elements.namedItem('caloriesPerServing') as HTMLInputElement).value = String(meal?.caloriesPerServing ?? 400);
    form.querySelector('.ingredient-list')!.innerHTML = meal?.ingredients.length
      ? meal.ingredients.map((ingredient) => `<div class="ingredient-row">
          <label>Amount<input name="ingredient-quantity" type="number" min="0" max="10000" step="any" value="${ingredient.quantity}" placeholder="1"></label>
          <label>Unit<input name="ingredient-unit" list="ingredient-units" maxlength="32" value="${escapeHtml(ingredient.unit)}" placeholder="can"></label>
          <label class="ingredient-name">Ingredient<input name="ingredient-name" maxlength="120" value="${escapeHtml(ingredient.name)}" placeholder="Tomatoes"></label>
          <label>Variation <span>(optional)</span><input name="ingredient-variant" maxlength="120" value="${escapeHtml(ingredient.variant)}" placeholder="chopped, whole…"></label>
          <button type="button" class="row-remove" data-remove-ingredient aria-label="Remove ingredient">×</button>
        </div>`).join('')
      : ingredientRow();
    form.querySelector('.step-list')!.innerHTML = meal?.steps?.length
      ? meal.steps.map((step, index) => `<div class="step-row"><span class="step-number">${index + 1}</span><textarea name="step" rows="2" maxlength="2000" placeholder="Describe this step…">${escapeHtml(step)}</textarea><button type="button" class="row-remove" data-remove-step aria-label="Remove step">×</button></div>`).join('')
      : stepRow(1);
    form.querySelector<HTMLElement>('.dialog-error')!.textContent = '';
    form.querySelector<HTMLHeadingElement>('.dialog-heading h2')!.textContent = meal ? 'Edit recipe' : 'Add a recipe';
    form.querySelector<HTMLButtonElement>('.submit-recipe')!.textContent = meal ? 'Save changes' : 'Save recipe';
    this.querySelector<HTMLDialogElement>('.recipe-dialog')?.showModal();
  }

  private closeRecipeDialog(): void {
    this.querySelector<HTMLDialogElement>('.recipe-dialog')?.close();
  }

  private async saveRecipe(formData: FormData): Promise<void> {
    const error = this.querySelector<HTMLElement>('.recipe-form .dialog-error')!;
    const recipeForm = this.querySelector<HTMLFormElement>('.recipe-form')!;
    const ingredientRows = [...recipeForm.querySelectorAll<HTMLElement>('.ingredient-row')];
    const ingredients = ingredientRows.map((row) => ({
      name: row.querySelector<HTMLInputElement>('[name="ingredient-name"]')!.value.trim(),
      variant: row.querySelector<HTMLInputElement>('[name="ingredient-variant"]')!.value.trim(),
      quantityText: row.querySelector<HTMLInputElement>('[name="ingredient-quantity"]')!.value,
      unit: row.querySelector<HTMLInputElement>('[name="ingredient-unit"]')!.value.trim(),
    }));
    const populatedIngredients = ingredients.filter((ingredient) =>
      ingredient.name || ingredient.variant || ingredient.quantityText || ingredient.unit);
    if (populatedIngredients.length === 0 || populatedIngredients.some((ingredient) =>
      !ingredient.name || !ingredient.unit || ingredient.quantityText === ''
      || !Number.isFinite(Number(ingredient.quantityText)) || Number(ingredient.quantityText) < 0)) {
      error.textContent = 'Add an ingredient name, amount, and unit to every ingredient row.';
      return;
    }

    try {
      const photo = formData.get('photo');
      const photoUrl = photo instanceof File && photo.size > 0
        ? await this.photoDataUrl(photo)
        : String(formData.get('photoUrl') || '').trim()
          || String(formData.get('existingPhotoUrl') || '').trim()
          || null;
      await request(this.editingMealId
        ? `/api/meals/${encodeURIComponent(this.editingMealId)}`
        : '/api/meals', {
        method: this.editingMealId ? 'PUT' : 'POST',
        body: JSON.stringify({
          name: formData.get('name'),
          description: formData.get('description'),
          sourceUrl: String(formData.get('sourceUrl') || '').trim() || null,
          photoUrl,
          servings: Number(formData.get('servings')),
          caloriesPerServing: Number(formData.get('caloriesPerServing')),
          ingredients: populatedIngredients.map((ingredient) => ({
            name: ingredient.name,
            variant: ingredient.variant,
            quantity: Number(ingredient.quantityText),
            unit: ingredient.unit,
          })),
          steps: [...recipeForm.querySelectorAll<HTMLTextAreaElement>('[name="step"]')]
            .map((input) => input.value.trim())
            .filter(Boolean),
        }),
      });
      const wasEditing = Boolean(this.editingMealId);
      this.editingMealId = null;
      this.historyLoaded = false;
      this.closeRecipeDialog();
      await this.load();
      this.showToast(wasEditing ? 'Recipe changes saved.' : 'Recipe saved to your recipe box.');
    } catch (caught) {
      error.textContent = caught instanceof Error ? caught.message : 'The recipe could not be saved.';
    }
  }

  private async photoDataUrl(file: File): Promise<string> {
    if (!file.type.startsWith('image/') || file.size > 15_000_000) {
      throw new Error('Choose an image smaller than 15 MB.');
    }
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 1200 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('This browser could not process the photo.');
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((result) => result ? resolve(result) : reject(new Error('The photo could not be processed.')), 'image/jpeg', 0.72);
    });
    if (blob.size > 650_000) throw new Error('The compressed photo is too large. Please choose another image.');
    return await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('The photo could not be read.'));
      reader.onerror = () => reject(new Error('The photo could not be read.'));
      reader.readAsDataURL(blob);
    });
  }

  private async addPlanEntry(formData: FormData): Promise<void> {
    const servings = Number(formData.get('servings'));
    const portions = this.data!.household.members.map((member) => ({
      memberId: member.id,
      servings: Number(formData.get(`portion-${member.id}`)),
    }));
    const error = this.querySelector<HTMLElement>('.dialog-error')!;
    if (Math.abs(portions.reduce((sum, portion) => sum + portion.servings, 0) - servings) > 0.001) {
      error.textContent = 'Member portions need to add up to the total servings.';
      return;
    }
    try {
      await request('/api/plan-entries', {
        method: 'POST',
        body: JSON.stringify({
          mealId: formData.get('mealId'),
          date: formData.get('date'),
          slot: formData.get('slot'),
          servings,
          portions,
        }),
      });
      this.closeMealDialog();
      await this.load();
    } catch (caught) {
      error.textContent = caught instanceof Error ? caught.message : 'The meal could not be added.';
    }
  }

  private async removeEntry(id: string): Promise<void> {
    try {
      await request(`/api/plan-entries/${encodeURIComponent(id)}`, { method: 'DELETE' });
      await this.load();
    } catch (error) {
      this.showToast(error instanceof Error ? error.message : 'Could not remove the meal.');
    }
  }

  private async archiveRecipe(id: string): Promise<void> {
    const meal = this.data!.meals.find((item) => item.id === id);
    if (!meal || !window.confirm(`Archive "${meal.name}"? It will leave the recipe box, but past meal history will be kept.`)) {
      return;
    }
    try {
      await request(`/api/meals/${encodeURIComponent(id)}`, { method: 'DELETE' });
      this.historyLoaded = false;
      await this.load();
      this.showToast('Recipe archived. Planned meal history is preserved.');
    } catch (error) {
      this.showToast(error instanceof Error ? error.message : 'Recipe could not be archived.');
    }
  }

  private async ratePlanEntry(button: HTMLButtonElement): Promise<void> {
    const planEntryId = button.dataset.planEntryId;
    const memberId = this.session?.authMode === 'oidc'
      ? this.session.memberId
      : button.dataset.memberId;
    const rating = Number(button.dataset.rating);
    if (!planEntryId || !memberId) return;
    try {
      await request(`/api/plan-entries/${encodeURIComponent(planEntryId)}/ratings`, {
        method: 'PUT',
        body: JSON.stringify({ memberId, rating }),
      });
    } catch (error) {
      this.showToast(error instanceof Error ? error.message : 'The rating could not be saved.');
      return;
    }

    const entry = this.history.find((item) => item.id === planEntryId);
    const memberRating = entry?.ratings.find((item) => item.memberId === memberId);
    if (entry && memberRating) {
      memberRating.rating = rating;
      const submittedRatings = entry.ratings.map((item) => item.rating).filter((value) => value > 0);
      entry.ratingCount = submittedRatings.length;
      entry.averageRating = submittedRatings.length
        ? Math.round((submittedRatings.reduce((sum, value) => sum + value, 0) / submittedRatings.length) * 10) / 10
        : null;
      this.renderHistory();
      const updatedButton = [...this.querySelectorAll<HTMLButtonElement>('.history-rating-stars button')].find((item) =>
        item.dataset.planEntryId === planEntryId
        && item.dataset.memberId === memberId
        && Number(item.dataset.rating) === rating);
      updatedButton?.focus({ preventScroll: true });
    }

    try {
      this.data = await request<PortalData>(`/api/bootstrap?weekStart=${dateKey(this.weekStart)}&today=${this.householdTodayKey()}`);
      this.refreshRecipeRatingSummaries();
      this.showToast('Rating saved.');
    } catch (error) {
      this.showToast(`Rating saved, but recipe averages could not be refreshed: ${error instanceof Error ? error.message : 'request failed.'}`);
    }
  }

  private async setShoppingChecked(checkbox: HTMLInputElement): Promise<void> {
    try {
      await request('/api/shopping-list/check', {
        method: 'PUT',
        body: JSON.stringify({
          weekStart: dateKey(this.weekStart),
          name: checkbox.dataset.itemName,
          variant: checkbox.dataset.itemVariant ?? '',
          unit: checkbox.dataset.itemUnit,
          checked: checkbox.checked,
        }),
      });
      await this.load();
    } catch (error) {
      checkbox.checked = !checkbox.checked;
      this.showToast(error instanceof Error ? error.message : 'Could not update the shopping list.');
    }
  }

  private async updateCalorieTarget(input: HTMLInputElement): Promise<void> {
    const memberId = input.dataset.memberId;
    if (!memberId) return;
    try {
      await request(`/api/household/members/${encodeURIComponent(memberId)}/calorie-target`, {
        method: 'PUT',
        body: JSON.stringify({ dailyCalorieTarget: Number(input.value) }),
      });
      await this.load();
    } catch (error) {
      this.showToast(error instanceof Error ? error.message : 'Could not update the calorie goal.');
      await this.load();
    }
  }

  private async createInvitation(): Promise<void> {
    const email = window.prompt('Optional: restrict this invitation to an email address.', '');
    if (email === null) return;
    try {
      const result = await request<{ inviteUrl: string }>('/api/invitations', {
        method: 'POST',
        body: JSON.stringify(email.trim() ? { email: email.trim() } : {}),
      });
      try {
        await navigator.clipboard.writeText(result.inviteUrl);
        this.showToast('Invitation link copied. It expires in 7 days and can only be used once.');
      } catch {
        window.prompt('Copy this one-time invitation link:', result.inviteUrl);
      }
    } catch (error) {
      this.showToast(error instanceof Error ? error.message : 'The invitation could not be created.');
    }
  }

  private async signOut(): Promise<void> {
    try {
      await request('/auth/logout', { method: 'POST' });
      setCsrfToken(null);
      this.session = null;
      this.data = null;
      await this.load();
    } catch (error) {
      this.showToast(error instanceof Error ? error.message : 'Could not sign out.');
    }
  }

  private showToast(message: string): void {
    const toast = this.querySelector<HTMLElement>('.toast')!;
    toast.textContent = message;
    toast.classList.add('visible');
    window.setTimeout(() => toast.classList.remove('visible'), 3200);
  }
}

customElements.define('household-portal', HouseholdPortal);
