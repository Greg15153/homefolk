import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

declare global {
  interface Window {
    __householdTestEventSource?: EventTarget;
  }
}

const household = {
  household: {
    id: 'test-household',
    name: 'Test Household',
    memberId: 'member-1',
    members: [
      { id: 'member-1', displayName: 'Alex', dailyCalorieTarget: 2000, role: 'owner', email: null },
      { id: 'member-2', displayName: 'Sam', dailyCalorieTarget: 1800, role: 'member', email: null },
    ],
  },
  meals: [{
    id: 'meal-1',
    name: 'Tomato soup',
    description: 'A simple family favorite.',
    photoUrl: null,
    sourceUrl: null,
    servings: 4,
    caloriesPerServing: 300,
    ingredients: [{ name: 'Tomatoes', variant: 'chopped', quantity: 4, unit: 'each' }],
    steps: ['Chop the tomatoes.', 'Simmer until tender.'],
    averageRating: 4.5,
    ratingCount: 2,
  }],
  entries: [],
  shoppingItems: [],
  chores: [],
  workoutRoutines: [] as MockWorkoutRoutine[],
  todayWorkoutCompletions: [] as string[],
  tasks: [{
    id: 'task-1',
    title: 'Replace hallway bulb',
    description: 'Use the spare bulb from the closet.',
    dueDate: null,
    status: 'todo',
    createdByMemberId: 'member-1',
    createdByDisplayName: 'Alex',
    assignedToMemberId: 'member-2',
    assignedToDisplayName: 'Sam',
  }],
};

type MockTask = typeof household.tasks[number] & {
  choreId?: string | null;
  choreCadence?: 'daily' | 'weekly' | null;
  choreWeekday?: number | null;
  choreActive?: boolean | null;
  choreNextDueDate?: string | null;
  archivedAt?: string | null;
};

type MockChore = {
  id: string;
  title: string;
  description: string;
  cadence: 'daily' | 'weekly';
  weekday: number | null;
  nextDueDate: string;
  createdByMemberId: string;
  createdByDisplayName: string | null;
  assignedToMemberId: string | null;
  assignedToDisplayName: string | null;
  isActive: boolean;
};

type MockWorkoutExercise = {
  id: string;
  name: string;
  sets: number;
  reps: number;
  weight: number;
  focusTags: string[];
};

type MockWorkoutRoutine = {
  id: string;
  name: string;
  memberId: string;
  memberName: string;
  scheduleDays: number[];
  weightUnit: 'lb' | 'kg';
  isActive: boolean;
  exercises: MockWorkoutExercise[];
};

type MockWorkoutCompletion = {
  id: string;
  routineId: string;
  memberName: string;
  routineName: string;
  date: string;
  completedAt: string;
  exercises: Array<Omit<MockWorkoutExercise, 'id'> & { weightUnit: 'lb' | 'kg' }>;
};

const history = {
  entries: [{
    id: 'entry-1',
    mealId: 'meal-1',
    date: '2025-01-01',
    slot: 'dinner',
    servings: 2,
    mealName: 'Tomato soup',
    photoUrl: null,
    caloriesPerServing: 300,
    portions: [
      { memberId: 'member-1', displayName: 'Alex', servings: 1, calories: 300 },
      { memberId: 'member-2', displayName: 'Sam', servings: 1, calories: 300 },
    ],
    ratings: [
      { memberId: 'member-1', displayName: 'Alex', rating: 4 },
      { memberId: 'member-2', displayName: 'Sam', rating: 5 },
    ],
    averageRating: 4.5,
    ratingCount: 2,
  }],
  nextCursor: null,
};

function dateKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

async function openBoard(page: Page): Promise<void> {
  await page.locator('.main-nav [data-page="household"]').click();
}

async function openChores(page: Page): Promise<void> {
  await openBoard(page);
  await page.locator('.household-subnav [data-section="chores"]').click();
}

type MockReminderDevice = { id: string; label: string; endpoint: string; createdAt: string; lastSuccessAt: string | null };

type MockReminders = {
  pushAvailable: boolean;
  publicKey: string | null;
  timeZone: string;
  settings: {
    enabled: boolean;
    pausedUntil: string | null;
    rules: Array<{ type: string; enabled: boolean; time: string; days: number[] }>;
  };
  devices: MockReminderDevice[];
};

const allDays = [0, 1, 2, 3, 4, 5, 6];

function reminderState(overrides: Partial<MockReminders> = {}): MockReminders {
  return {
    pushAvailable: true,
    publicKey: '-__-AQID',
    timeZone: 'America/New_York',
    settings: {
      enabled: false,
      pausedUntil: null,
      rules: [
        { type: 'tasks', enabled: true, time: '08:00', days: allDays },
        { type: 'chores', enabled: true, time: '08:00', days: allDays },
        { type: 'workouts', enabled: true, time: '07:30', days: allDays },
        { type: 'meals', enabled: false, time: '16:00', days: allDays },
      ],
    },
    devices: [],
    ...overrides,
  };
}

const thisDeviceEndpoint = 'https://push.example.test/send/this-device';

function reminderDevice(overrides: Partial<MockReminderDevice> = {}): MockReminderDevice {
  return {
    id: 'device-1',
    label: 'Safari on iPhone',
    endpoint: 'https://push.example.test/send/phone',
    createdAt: '2025-03-01T15:00:00.000Z',
    lastSuccessAt: null,
    ...overrides,
  };
}

type ReminderServer = {
  state: MockReminders;
  puts: unknown[];
  posts: unknown[];
  deletes: string[];
  tests: number;
  testResponse: { status: number; json: unknown };
};

async function mockReminders(page: Page, overrides: Partial<MockReminders> = {}): Promise<ReminderServer> {
  const server: ReminderServer = {
    state: reminderState(overrides),
    puts: [],
    posts: [],
    deletes: [],
    tests: 0,
    testResponse: { status: 200, json: { sent: 1 } },
  };
  await page.route('**/api/reminders**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const method = request.method();
    if (path === '/api/reminders' && method === 'GET') {
      await route.fulfill({ json: server.state });
    } else if (path === '/api/reminders' && method === 'PUT') {
      const body = request.postDataJSON() as MockReminders['settings'];
      server.puts.push(body);
      server.state = { ...server.state, settings: body };
      await route.fulfill({ status: 204 });
    } else if (path === '/api/reminders/devices' && method === 'POST') {
      const body = request.postDataJSON() as { endpoint: string; label?: string };
      server.posts.push(body);
      server.state = {
        ...server.state,
        devices: [reminderDevice({ id: 'device-new', label: body.label ?? '', endpoint: body.endpoint }), ...server.state.devices],
      };
      await route.fulfill({ status: 201, json: { id: 'device-new' } });
    } else if (path.startsWith('/api/reminders/devices/') && method === 'DELETE') {
      const id = path.split('/').at(-1)!;
      server.deletes.push(id);
      server.state = { ...server.state, devices: server.state.devices.filter((device) => device.id !== id) };
      await route.fulfill({ status: 204 });
    } else if (path === '/api/reminders/test' && method === 'POST') {
      server.tests++;
      await route.fulfill({ status: server.testResponse.status, json: server.testResponse.json });
    } else {
      await route.fulfill({ status: 404, json: { error: 'Unexpected test request.' } });
    }
  });
  return server;
}

type PushStub = { permission: NotificationPermission; grant: boolean; subscribed: boolean };

async function stubPush(page: Page, options: PushStub): Promise<void> {
  await page.addInitScript(({ permission, grant, subscribed, endpoint }) => {
    const calls = { subscribe: [] as unknown[], unsubscribed: 0, requested: 0 };
    const testWindow = window as unknown as { __push: typeof calls };
    testWindow.__push = calls;
    class FakeNotification {
      static permission: NotificationPermission = permission;
      static requestPermission(): Promise<NotificationPermission> {
        calls.requested++;
        FakeNotification.permission = grant ? 'granted' : 'denied';
        return Promise.resolve(FakeNotification.permission);
      }
    }
    Object.defineProperty(window, 'Notification', { configurable: true, value: FakeNotification });
    let current: unknown = null;
    const subscription = {
      endpoint,
      options: { applicationServerKey: null },
      toJSON: () => ({ endpoint, keys: { p256dh: 'p256dh-key', auth: 'auth-key' } }),
      unsubscribe: () => {
        current = null;
        calls.unsubscribed++;
        return Promise.resolve(true);
      },
    };
    if (subscribed) current = subscription;
    const pushManager = {
      getSubscription: () => Promise.resolve(current),
      subscribe: (init: { userVisibleOnly: boolean; applicationServerKey: ArrayBuffer }) => {
        calls.subscribe.push({ userVisibleOnly: init.userVisibleOnly, key: Array.from(new Uint8Array(init.applicationServerKey)) });
        current = subscription;
        return Promise.resolve(subscription);
      },
    };
    Object.defineProperty(navigator.serviceWorker, 'ready', { configurable: true, get: () => Promise.resolve({ pushManager }) });
  }, { ...options, endpoint: thisDeviceEndpoint });
}

async function openProfile(page: Page): Promise<void> {
  await page.reload();
  await page.locator('.profile-link').click();
  await expect(page).toHaveURL(/#profile$/);
  await expect(page.locator('.reminders-panel')).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  let tasks: MockTask[] = household.tasks.map((task) => ({ ...task }));
  let archivedTasks: MockTask[] = [];
  let chores: MockChore[] = household.chores.map((chore) => ({ ...chore }));
  let workoutRoutines: MockWorkoutRoutine[] = household.workoutRoutines.map((routine) => ({ ...routine }));
  let todayWorkoutCompletions: string[] = [];
  let workoutCompletions: MockWorkoutCompletion[] = [];
  let profileOverrides: Record<string, unknown> = {};
  const profileWeightUnit = 'lb';
  await page.addInitScript(() => {
    class TestEventSource extends EventTarget {
      static latest: TestEventSource | null = null;

      constructor(readonly url: string) {
        super();
        TestEventSource.latest = this;
        queueMicrotask(() => this.dispatchEvent(new Event('open')));
      }

      close(): void {}
    }

    Object.defineProperty(window, 'EventSource', { configurable: true, value: TestEventSource });
    Object.defineProperty(window, '__householdTestEventSource', {
      configurable: true,
      get: () => TestEventSource.latest,
    });
  });
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/session') {
      const memberId = route.request().headers()['x-dev-member-id'] ?? 'member-1';
      const member = household.household.members.find((item) => item.id === memberId) ?? household.household.members[0]!;
      await route.fulfill({
        json: {
          authenticated: true,
          authMode: 'development',
          householdId: household.household.id,
          householdName: household.household.name,
          memberId: member.id,
          displayName: member.displayName,
          role: 'member',
          csrfToken: null,
        },
      });
    } else if (path === '/api/profile' && route.request().method() === 'GET') {
      const memberId = route.request().headers()['x-dev-member-id'] ?? 'member-1';
      const member = household.household.members.find((item) => item.id === memberId) ?? household.household.members[0]!;
      await route.fulfill({
        json: { ...member, email: null, role: 'member', defaultWeightUnit: profileWeightUnit, ...profileOverrides },
      });
    } else if (path === '/api/profile' && route.request().method() === 'PATCH') {
      profileOverrides = { ...profileOverrides, ...(route.request().postDataJSON() as Record<string, unknown>) };
      await route.fulfill({ status: 204 });
    } else if (path === '/api/reminders' && route.request().method() === 'GET') {
      await route.fulfill({ json: reminderState() });
    } else if (path === '/api/members') {
      await route.fulfill({ json: household.household.members });
    } else if (path === '/api/meals' && route.request().method() === 'GET') {
      await route.fulfill({ json: household.meals });
    } else if (path === '/api/plan-entries' && route.request().method() === 'GET') {
      await route.fulfill({ json: [] });
    } else if (path === '/api/shopping-list' && route.request().method() === 'GET') {
      await route.fulfill({ json: [] });
    } else if (path === '/api/household/tasks' && route.request().method() === 'GET') {
      await route.fulfill({ json: tasks });
    } else if (path === '/api/household/chores' && route.request().method() === 'GET') {
      await route.fulfill({ json: chores });
    } else if (path === '/api/workout-routines' && route.request().method() === 'GET') {
      await route.fulfill({ json: { routines: workoutRoutines, todayCompletions: todayWorkoutCompletions } });
    } else if (path === '/api/household/tasks/archive' && route.request().method() === 'GET') {
      await route.fulfill({ json: archivedTasks });
    } else if (path === '/api/history') {
      await route.fulfill({ json: history });
    } else if (path === '/api/workouts/history') {
      await route.fulfill({ json: { entries: workoutCompletions, nextCursor: null } });
    } else if (path === '/api/workout-routines' && route.request().method() === 'POST') {
      const body = route.request().postDataJSON() as {
        name: string;
        memberId: string;
        scheduleDays: number[];
        weightUnit: 'lb' | 'kg';
        exercises: Array<Omit<MockWorkoutExercise, 'id'>>;
      };
      const member = household.household.members.find((item) => item.id === body.memberId)!;
      const id = 'workout-1';
      workoutRoutines = [...workoutRoutines, {
        ...body,
        id,
        memberName: member.displayName,
        isActive: true,
        exercises: body.exercises.map((exercise, index) => ({ ...exercise, id: `workout-exercise-${index + 1}` })),
      }];
      await route.fulfill({ status: 201, json: { id } });
    } else if (path.startsWith('/api/workout-routines/') && path.endsWith('/completions') && route.request().method() === 'POST') {
      const routineId = path.split('/').at(-2)!;
      const { date } = route.request().postDataJSON() as { date: string };
      const routine = workoutRoutines.find((item) => item.id === routineId);
      if (routine && !workoutCompletions.some((item) => item.routineId === routineId && item.date === date)) {
        todayWorkoutCompletions = [...todayWorkoutCompletions, routineId];
        workoutCompletions = [{
          id: 'workout-completion-1',
          routineId,
          memberName: routine.memberName,
          routineName: routine.name,
          date,
          completedAt: new Date().toISOString(),
          exercises: routine.exercises.map(({ id: _id, ...exercise }) => ({ ...exercise, weightUnit: routine.weightUnit })),
        }, ...workoutCompletions];
      }
      await route.fulfill({ status: 204 });
    } else if (path.startsWith('/api/workout-routines/') && route.request().method() === 'PUT') {
      const id = path.split('/').at(-1)!;
      const body = route.request().postDataJSON() as {
        name: string;
        memberId: string;
        scheduleDays: number[];
        weightUnit: 'lb' | 'kg';
        exercises: Array<Omit<MockWorkoutExercise, 'id'>>;
      };
      const member = household.household.members.find((item) => item.id === body.memberId)!;
      workoutRoutines = workoutRoutines.map((routine) => routine.id === id
        ? {
          ...routine,
          ...body,
          memberName: member.displayName,
          exercises: body.exercises.map((exercise, index) => ({ ...exercise, id: `workout-exercise-${index + 1}` })),
        }
        : routine);
      await route.fulfill({ status: 204 });
    } else if (path.startsWith('/api/workout-routines/') && route.request().method() === 'PATCH') {
      const id = path.split('/').at(-1)!;
      const { active } = route.request().postDataJSON() as { active: boolean };
      workoutRoutines = workoutRoutines.map((routine) => routine.id === id ? { ...routine, isActive: active } : routine);
      await route.fulfill({ status: 204 });
    } else if (path.startsWith('/api/workout-routines/') && route.request().method() === 'DELETE') {
      const id = path.split('/').at(-1)!;
      workoutRoutines = workoutRoutines.filter((routine) => routine.id !== id);
      await route.fulfill({ status: 204 });
    } else if (path === '/api/household/tasks' && route.request().method() === 'POST') {
      const body = route.request().postDataJSON() as {
        title: string;
        description: string;
        dueDate: string | null;
        createdByMemberId: string;
        assignedToMemberId: string | null;
      };
      const creator = household.household.members.find((member) => member.id === body.createdByMemberId);
      const assignee = body.assignedToMemberId
        ? household.household.members.find((member) => member.id === body.assignedToMemberId)
        : undefined;
      tasks = [...tasks, {
        id: 'task-2',
        ...body,
        status: 'todo',
        createdByDisplayName: creator?.displayName ?? null,
        assignedToDisplayName: assignee?.displayName ?? null,
      }];
      await route.fulfill({ status: 201, json: { id: 'task-2' } });
    } else if (path === '/api/household/chores' && route.request().method() === 'POST') {
      const body = route.request().postDataJSON() as {
        title: string;
        description: string;
        cadence: 'daily' | 'weekly';
        weekday: number | null;
        startDate: string;
        createdByMemberId: string;
        assignedToMemberId: string | null;
      };
      const firstDue = new Date(`${body.startDate}T00:00:00Z`);
      if (body.cadence === 'weekly' && body.weekday !== null) {
        while (firstDue.getUTCDay() !== body.weekday) firstDue.setUTCDate(firstDue.getUTCDate() + 1);
      }
      const dueDate = firstDue.toISOString().slice(0, 10);
      const creator = household.household.members.find((member) => member.id === body.createdByMemberId);
      const assignee = body.assignedToMemberId
        ? household.household.members.find((member) => member.id === body.assignedToMemberId)
        : undefined;
      chores = [...chores, {
        id: 'chore-1',
        title: body.title,
        description: body.description,
        cadence: body.cadence,
        weekday: body.weekday,
        nextDueDate: dueDate,
        createdByMemberId: body.createdByMemberId,
        createdByDisplayName: creator?.displayName ?? null,
        assignedToMemberId: body.assignedToMemberId,
        assignedToDisplayName: assignee?.displayName ?? null,
        isActive: true,
      }];
      tasks = [...tasks, {
        id: 'task-chore-1',
        title: body.title,
        description: body.description,
        dueDate,
        status: 'todo',
        createdByMemberId: body.createdByMemberId,
        createdByDisplayName: creator?.displayName ?? null,
        assignedToMemberId: body.assignedToMemberId,
        assignedToDisplayName: assignee?.displayName ?? null,
        choreId: 'chore-1',
        choreCadence: body.cadence,
        choreWeekday: body.weekday,
        choreActive: true,
        choreNextDueDate: dueDate,
      }];
      await route.fulfill({ status: 201, json: { id: 'task-chore-1', choreId: 'chore-1' } });
    } else if (path === '/api/household/chores/chore-1' && route.request().method() === 'PUT') {
      const body = route.request().postDataJSON() as {
        title: string; description: string; cadence: 'daily' | 'weekly'; weekday: number | null;
        nextDueDate: string; assignedToMemberId: string | null;
      };
      const assignee = body.assignedToMemberId
        ? household.household.members.find((member) => member.id === body.assignedToMemberId)
        : undefined;
      const changes = {
        title: body.title,
        description: body.description,
        cadence: body.cadence,
        weekday: body.weekday,
        assignedToMemberId: body.assignedToMemberId,
        assignedToDisplayName: assignee?.displayName ?? null,
      };
      chores = chores.map((chore) => chore.id === 'chore-1' ? { ...chore, ...changes, nextDueDate: body.nextDueDate } : chore);
      tasks = tasks.map((task) => task.choreId === 'chore-1'
        ? {
          ...task, ...changes, dueDate: body.nextDueDate, choreCadence: body.cadence, choreWeekday: body.weekday,
          choreNextDueDate: body.nextDueDate,
        }
        : task);
      await route.fulfill({ status: 204 });
    } else if (path === '/api/household/chores/chore-1' && route.request().method() === 'PATCH') {
      const { active } = route.request().postDataJSON() as { active: boolean };
      chores = chores.map((chore) => chore.id === 'chore-1' ? { ...chore, isActive: active } : chore);
      tasks = tasks.map((task) => task.choreId === 'chore-1' ? { ...task, choreActive: active } : task);
      await route.fulfill({ status: 204 });
    } else if (path === '/api/household/chores/chore-1' && route.request().method() === 'DELETE') {
      chores = chores.filter((chore) => chore.id !== 'chore-1');
      tasks = tasks.map((task) => task.choreId === 'chore-1'
        ? { ...task, choreId: null, choreCadence: null, choreWeekday: null, choreActive: null, choreNextDueDate: null }
        : task);
      await route.fulfill({ status: 204 });
    } else if (path.startsWith('/api/household/tasks/') && path.endsWith('/archive') && route.request().method() === 'PATCH') {
      const taskId = path.split('/').at(-2);
      const { archived } = route.request().postDataJSON() as { archived: boolean };
      if (archived) {
        const task = tasks.find((item) => item.id === taskId);
        if (task) {
          archivedTasks = [{ ...task, archivedAt: new Date().toISOString() }, ...archivedTasks];
          tasks = tasks.filter((item) => item.id !== taskId);
        }
      } else {
        const task = archivedTasks.find((item) => item.id === taskId);
        if (task) {
          tasks = [...tasks, { ...task, archivedAt: null }];
          archivedTasks = archivedTasks.filter((item) => item.id !== taskId);
        }
      }
      await route.fulfill({ status: 204 });
    } else if (path === '/api/household/tasks/task-1' && route.request().method() === 'PUT') {
      const body = route.request().postDataJSON() as {
        title: string;
        description: string;
        dueDate: string | null;
        assignedToMemberId: string | null;
      };
      const assignee = body.assignedToMemberId
        ? household.household.members.find((member) => member.id === body.assignedToMemberId)
        : undefined;
      tasks = tasks.map((task) => task.id === 'task-1'
        ? { ...task, ...body, assignedToDisplayName: assignee?.displayName ?? null }
        : task);
      await route.fulfill({ status: 204 });
    } else if (path === '/api/household/tasks/task-1' && route.request().method() === 'DELETE') {
      tasks = tasks.filter((task) => task.id !== 'task-1');
      await route.fulfill({ status: 204 });
    } else if (path === '/api/household/tasks/task-1/status' && route.request().method() === 'PATCH') {
      const { status } = route.request().postDataJSON() as { status: string };
      tasks = tasks.map((task) => task.id === 'task-1' ? { ...task, status } : task);
      await route.fulfill({ status: 204 });
    } else if (path.startsWith('/api/household/tasks/task-chore-') && path.endsWith('/status') && route.request().method() === 'PATCH') {
      const { status } = route.request().postDataJSON() as { status: string };
      const taskId = path.split('/').at(-2);
      const task = tasks.find((item) => item.id === taskId);
      tasks = tasks.map((item) => item.id === taskId ? { ...item, status: status as MockTask['status'] } : item);
      if (status === 'done' && task?.choreId && task.dueDate === task.choreNextDueDate && task.choreActive) {
        const nextDate = new Date(`${task.dueDate}T00:00:00Z`);
        nextDate.setUTCDate(nextDate.getUTCDate() + (task.choreCadence === 'weekly' ? 7 : 1));
        const nextDueDate = nextDate.toISOString().slice(0, 10);
        chores = chores.map((chore) => chore.id === task.choreId ? { ...chore, nextDueDate } : chore);
        tasks = tasks.map((item) => item.choreId === task.choreId
          ? { ...item, choreNextDueDate: nextDueDate }
          : item);
        tasks = [...tasks, {
          ...task,
          id: 'task-chore-next',
          dueDate: nextDueDate,
          choreNextDueDate: nextDueDate,
          status: 'todo',
        }];
      }
      await route.fulfill({ status: 204 });
    } else {
      await route.fulfill({ status: 404, json: { error: 'Unexpected test request.' } });
    }
  });

  await page.goto('/');
  await expect(page.locator('.planner-view')).toBeVisible();
});

async function expectAccessible(page: import('@playwright/test').Page): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  const violations = results.violations.flatMap(({ id, impact, nodes }) =>
    nodes.map((node) => `${impact ?? 'unknown'} ${id}: ${node.target.join(', ')}\n${node.html}\n${node.any.map((check) => check.message).join('\n')}`));
  expect(violations, violations.join('\n')).toEqual([]);
}

test('theme selection follows system colors and persists per browser profile', async ({ page }) => {
  const appearanceMenu = page.locator('.appearance-menu');
  await appearanceMenu.locator('summary').click();
  const themeSelect = page.locator('.appearance-select');
  await expect(themeSelect).toBeVisible();
  await expect(themeSelect).toHaveValue('system');

  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(20, 27, 23)');
  await themeSelect.selectOption('light');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(246, 247, 242)');
  await appearanceMenu.locator('summary').click();
  await page.locator('.appearance-select').selectOption('dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(await page.evaluate(() => localStorage.getItem('homefolk-color-theme'))).toBe('dark');
  await openBoard(page);
  await expectAccessible(page);
  await appearanceMenu.locator('summary').click();
  await expectAccessible(page);

  await page.reload();
  await page.locator('.appearance-menu > summary').click();
  await expect(page.locator('.appearance-select')).toHaveValue('dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.locator('.appearance-select').selectOption('system');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

  await page.evaluate(() => localStorage.setItem('homefolk-color-theme', 'white'));
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.locator('.appearance-menu > summary').click();
  await expect(page.locator('.appearance-select')).toHaveValue('light');
});

test('planner and meal dialogs have no axe violations', async ({ page }) => {
  await expectAccessible(page);

  await page.locator('.add-meal').click();
  await expect(page.locator('.meal-dialog')).toBeVisible();
  await expectAccessible(page);
  await page.locator('.close-dialog').click();

  await page.locator('.add-recipe').first().click();
  await expect(page.locator('.recipe-dialog')).toBeVisible();
  await expectAccessible(page);
});

test('history and its meal ratings have no axe violations', async ({ page }) => {
  await page.locator('.meal-subnav [data-section="history"]').click();
  await expect(page.locator('.history-card')).toBeVisible();
  await expectAccessible(page);
});

test('offers OIDC account creation or sign-in when no portal session is available', async ({ page }) => {
  await page.route('**/api/session', async (route) => {
    await route.fulfill({ json: { authenticated: false, authMode: 'oidc', loginUrl: '/auth/login' } });
  });
  await page.goto('/');
  await expect(page.getByRole('link', { name: 'Get started' })).toHaveAttribute('href', '/auth/login');
});

test('first OIDC user can create the household using the one-time setup code', async ({ page }) => {
  let setupComplete = false;
  let submittedSetup: { code: string; householdName: string } | null = null;
  await page.route('**/api/session', async (route) => {
    await route.fulfill({
      json: setupComplete
        ? {
          authenticated: true,
          authMode: 'oidc',
          householdId: household.household.id,
          householdName: 'The Example Home',
          memberId: 'member-1',
          displayName: 'Alex',
          role: 'owner',
          csrfToken: 'csrf-token',
        }
        : {
          authenticated: false,
          authMode: 'oidc',
          setupRequired: true,
          setupDisplayName: 'Alex',
          setupEmail: 'alex@example.test',
        },
    });
  });
  await page.route('**/api/household-setup', async (route) => {
    submittedSetup = route.request().postDataJSON() as { code: string; householdName: string };
    setupComplete = true;
    await route.fulfill({ status: 201, json: { created: true } });
  });
  await page.goto('/');

  await expect(page.getByRole('heading', { name: 'Set up your household' })).toBeVisible();
  await page.getByLabel('Household name').fill('The Example Home');
  await page.getByLabel('One-time setup code').fill('setup-secret');
  await page.getByRole('button', { name: 'Create household' }).click();

  await expect(page.locator('.brand')).toBeVisible();
  expect(submittedSetup).toEqual({ code: 'setup-secret', householdName: 'The Example Home' });
});

test('meal history reports request failures and can retry', async ({ page }) => {
  await page.route('**/api/history', async (route) => {
    await route.fulfill({ status: 503, json: { error: 'History temporarily unavailable.' } });
  });
  await page.locator('.meal-subnav [data-section="history"]').click();
  await expect(page.locator('.history-message')).toHaveAttribute('role', 'alert');
  await expect(page.locator('.history-message')).toContainText('History temporarily unavailable.');
  await expect(page.locator('.retry-history')).toBeVisible();

  await page.unroute('**/api/history');
  await page.locator('.retry-history').click();
  await expect(page.locator('.history-card')).toBeVisible();
});

test('portal navigation supports direct links and browser history', async ({ page }) => {
  await page.locator('.main-nav [data-page="workouts"]').click();
  await expect(page).toHaveURL(/#workouts$/);
  await expect(page.locator('.workout-view')).toBeVisible();
  await page.locator('.main-nav [data-page="household"]').click();
  await expect(page).toHaveURL(/#board$/);
  await page.goBack();
  await expect(page.locator('.workout-view')).toBeVisible();
  await page.goForward();
  await expect(page.locator('.board-view')).toBeVisible();
});

const remoteTask: MockTask = {
  id: 'remote-task',
  title: 'Sam added this reminder',
  description: 'Remember to water the plants.',
  dueDate: null,
  status: 'todo',
  createdByMemberId: 'member-2',
  createdByDisplayName: 'Sam',
  assignedToMemberId: null,
  assignedToDisplayName: null,
};

async function emitEvent(page: Page, type: string, data?: unknown): Promise<void> {
  await page.evaluate(([eventType, payload]) => {
    window.__householdTestEventSource?.dispatchEvent(payload === undefined
      ? new Event(eventType as string)
      : new MessageEvent(eventType as string, { data: JSON.stringify(payload) }));
  }, [type, data]);
}

async function routeRemoteTask(page: Page): Promise<{ show: () => void }> {
  let included = false;
  await page.route((url) => url.pathname === '/api/household/tasks', async (route) => {
    if (route.request().method() !== 'GET') {
      await route.fallback();
      return;
    }
    await route.fulfill({ json: included ? [...household.tasks, remoteTask] : household.tasks });
  });
  return { show: () => { included = true; } };
}

test('refreshes the current page when a household update arrives', async ({ page }) => {
  const remote = await routeRemoteTask(page);
  await openBoard(page);
  await expect(page.locator('.presence-button')).toHaveText('✓');
  await expect(page.locator('.task-card')).toBeVisible();

  remote.show();
  await emitEvent(page, 'invalidate', { scopes: ['tasks', 'chores'] });

  await expect(page.getByText('Sam added this reminder')).toBeVisible();
  await expect(page.locator('.toast')).toContainText('latest household changes');
});

test('scoped invalidations refetch only what the visible page shows', async ({ page }) => {
  const requested: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (request.method() === 'GET' && url.pathname.startsWith('/api/')) requested.push(url.pathname);
  });
  const count = (path: string): number => requested.filter((item) => item === path).length;
  await openBoard(page);
  await expect(page.locator('.task-card')).toBeVisible();
  const before = { tasks: count('/api/household/tasks'), meals: count('/api/meals'), plan: count('/api/plan-entries'), members: count('/api/members') };

  await emitEvent(page, 'invalidate', { scopes: ['meals', 'plan', 'shopping'] });
  await page.waitForTimeout(500);
  expect(count('/api/household/tasks')).toBe(before.tasks);
  expect(count('/api/meals')).toBe(before.meals);
  expect(count('/api/plan-entries')).toBe(before.plan);

  await emitEvent(page, 'invalidate', { scopes: ['tasks'] });
  await expect.poll(() => count('/api/household/tasks')).toBe(before.tasks + 1);
  expect(count('/api/members')).toBe(before.members);

  await page.locator('.main-nav [data-page="planner"]').click();
  await expect.poll(() => count('/api/meals')).toBe(before.meals + 1);
  await expect.poll(() => count('/api/plan-entries')).toBeGreaterThan(before.plan);
});

test('a slow response never overwrites a newer refresh', async ({ page }) => {
  let calls = 0;
  await page.route((url) => url.pathname === '/api/household/tasks', async (route) => {
    if (route.request().method() !== 'GET') {
      await route.fallback();
      return;
    }
    calls += 1;
    if (calls === 1) {
      await new Promise((resolve) => setTimeout(resolve, 700));
      await route.fulfill({ json: [{ ...household.tasks[0]!, title: 'Stale board item' }] });
    } else {
      await route.fulfill({ json: [{ ...household.tasks[0]!, title: 'Fresh board item' }] });
    }
  });
  await openBoard(page);
  await expect.poll(() => calls).toBe(1);
  await emitEvent(page, 'invalidate', { scopes: ['tasks'] });
  await expect(page.getByText('Fresh board item')).toBeVisible();
  await page.waitForTimeout(800);
  await expect(page.getByText('Fresh board item')).toBeVisible();
  await expect(page.getByText('Stale board item')).toHaveCount(0);
});

test('shows live connection state and other connected household members beside the theme switcher', async ({ page }) => {
  const presenceButton = page.locator('.presence-button');
  await expect(presenceButton).toHaveText('✓');
  await expect(presenceButton).toHaveAttribute('aria-describedby', 'presence-tooltip');

  await page.evaluate(() => {
    window.__householdTestEventSource?.dispatchEvent(new MessageEvent('presence', {
      data: JSON.stringify({ members: ['Sam', 'Taylor'] }),
    }));
  });
  await presenceButton.hover();
  const tooltip = page.locator('.presence-tooltip');
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toContainText('Sam');
  await expect(tooltip).toContainText('Taylor');
  await expectAccessible(page);

  await page.evaluate(() => window.__householdTestEventSource?.dispatchEvent(new Event('error')));
  await expect(presenceButton).toHaveText('×');
  await expect(tooltip).toContainText('Not connected');
  await expect(tooltip).toContainText('No other household members are connected.');
});

test('refreshes the current page after the event stream reconnects', async ({ page }) => {
  const remote = await routeRemoteTask(page);
  await openBoard(page);
  await expect(page.locator('.presence-button')).toHaveText('✓');

  remote.show();
  await emitEvent(page, 'error');
  await expect(page.locator('.presence-button')).toHaveText('×');
  await emitEvent(page, 'open');

  await expect(page.getByText('Sam added this reminder')).toBeVisible();
  await expect(page.locator('.presence-button')).toHaveText('✓');
});

test('waits to refresh remote changes until the open editor is closed', async ({ page }) => {
  const remote = await routeRemoteTask(page);
  await openBoard(page);
  await page.locator('.add-task').click();
  const titleInput = page.locator('.task-form [name="title"]');
  await titleInput.fill('My unsaved draft');

  remote.show();
  await emitEvent(page, 'invalidate', { scopes: ['tasks'] });

  await expect(page.locator('.task-dialog')).toBeVisible();
  await expect(titleInput).toHaveValue('My unsaved draft');
  await expect(page.locator('.toast')).toContainText('waiting');
  await page.locator('.close-task').click();

  await expect(page.getByText('Sam added this reminder')).toBeVisible();

  await page.goto('/#workout-history');
  await expect(page.locator('.workout-history-view')).toBeVisible();
  await expect(page.locator('.workout-subnav')).toBeVisible();
});

test('a failed load is visible and retryable', async ({ page }) => {
  let shouldFail = true;
  await page.route((url) => url.pathname === '/api/plan-entries', async (route) => {
    if (shouldFail) {
      await route.fulfill({ status: 503, json: { error: 'Portal data temporarily unavailable.' } });
      return;
    }
    await route.fallback();
  });
  await page.locator('.next-week').click();
  await expect(page.locator('.bootstrap-error')).toContainText('Portal data temporarily unavailable.');
  shouldFail = false;
  await page.locator('.bootstrap-error .retry').click();
  await expect(page.locator('.bootstrap-error')).toHaveCount(0);
});


test('My Day shows personal meals and due tasks and remembers the selected member', async ({ page }) => {
  const shiftedDateKey = (days: number): string => {
    const date = new Date();
    date.setDate(date.getDate() + days);
    return dateKey(date);
  };
  const today = shiftedDateKey(0);
  const tasks: MockTask[] = [
    { ...household.tasks[0]!, id: 'my-today', title: 'Take out the bins', dueDate: today, assignedToMemberId: 'member-1', assignedToDisplayName: 'Alex' },
    { ...household.tasks[0]!, id: 'my-overdue', title: 'Return library books', dueDate: shiftedDateKey(-1), status: 'in_progress', assignedToMemberId: 'member-1', assignedToDisplayName: 'Alex' },
    { ...household.tasks[0]!, id: 'shared-today', title: 'Pick up groceries', dueDate: today, assignedToMemberId: null, assignedToDisplayName: null },
    { ...household.tasks[0]!, id: 'upcoming-chore', title: 'Water plants', dueDate: shiftedDateKey(3), assignedToMemberId: 'member-1', assignedToDisplayName: 'Alex', choreId: 'chore-1' },
    { ...household.tasks[0]!, id: 'other-member', title: 'Sam’s appointment', dueDate: today, assignedToMemberId: 'member-2', assignedToDisplayName: 'Sam' },
    { ...household.tasks[0]!, id: 'outside-preview', title: 'Next week task', dueDate: shiftedDateKey(8), assignedToMemberId: 'member-1', assignedToDisplayName: 'Alex' },
  ];
  let shoppingItems = [{
    key: 'tomatoes::chopped::each',
    name: 'Tomatoes',
    variant: 'chopped',
    unit: 'each',
    quantity: 4,
    sources: ['Tomato soup'],
    checked: false,
  }];
  await page.route((url) => url.pathname === '/api/household/tasks', async (route) => {
    if (route.request().method() !== 'GET') {
      await route.fallback();
      return;
    }
    await route.fulfill({ json: tasks });
  });
  await page.route((url) => url.pathname === '/api/shopping-list', async (route) => {
    await route.fulfill({ json: shoppingItems });
  });
  await page.route((url) => url.pathname === '/api/plan-entries', async (route) => {
    await route.fulfill({
      json: [{
        id: 'today-entry',
        mealId: 'meal-1',
        date: today,
        slot: 'dinner',
        servings: 2,
        portions: [
          { memberId: 'member-1', servings: 1.5 },
          { memberId: 'member-2', servings: 0.5 },
        ],
      }],
    });
  });
  await page.route('**/api/shopping-list/check', async (route) => {
    const body = route.request().postDataJSON() as { name: string; variant: string; unit: string; checked: boolean };
    shoppingItems = shoppingItems.map((item) => item.name === body.name
      && item.variant === body.variant
      && item.unit === body.unit
      ? { ...item, checked: body.checked }
      : item);
    await route.fulfill({ status: 204 });
  });
  await page.reload();
  await page.locator('.main-nav [data-page="my-day"]').click();

  const profile = page.locator('.my-day-member-select');
  await expect(profile).toHaveValue('');
  await profile.selectOption('member-1');
  await expect(page.locator('.my-day-view')).toContainText('Take out the bins');
  await expect(page.locator('.my-day-view')).toContainText('Return library books');
  await expect(page.locator('.my-day-view')).toContainText('Pick up groceries');
  await expect(page.locator('.my-day-view')).toContainText('Tomato soup');
  await expect(page.locator('.my-day-view')).toContainText('450 cal');
  await expect(page.locator('.my-day-view')).not.toContainText('Sam’s appointment');
  await expect(page.locator('.my-day-upcoming')).toContainText('Water plants');
  await expect(page.locator('.my-day-upcoming')).not.toContainText('Next week task');
  await expect(page.locator('.my-day-shopping')).toContainText('Tomatoes');
  await expect(page.locator('.my-day-shopping input')).not.toBeChecked();
  const shoppingCheckRequest = page.waitForRequest((request) =>
    request.url().endsWith('/api/shopping-list/check') && request.method() === 'PUT');
  await page.locator('.my-day-shopping .shopping-item').click();
  expect((await shoppingCheckRequest).postDataJSON()).toMatchObject({ name: 'Tomatoes', checked: true });
  await expect(page.locator('.my-day-shopping input')).toBeChecked();
  await expect(page.locator('.meal-subnav')).toBeHidden();
  await expect(page.locator('.household-subnav')).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem('homefolk-my-day-member'))).toBe('member-1');
  await expectAccessible(page);

  await page.reload();
  await page.locator('.main-nav [data-page="my-day"]').click();
  await expect(page.locator('.my-day-member-select')).toHaveValue('member-1');
});

test('workout plans support personal schedules, exercises, editing, and weight units', async ({ page }) => {
  await page.locator('.main-nav [data-page="workouts"]').click();
  await expect(page.locator('.workout-subnav')).toBeVisible();
  await expect(page.locator('.meal-subnav')).toBeHidden();
  await expect(page).toHaveURL(/#workouts$/);
  const actionAppearance = (selector: string) => page.locator(selector).evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      borderRadius: style.borderRadius,
      minHeight: style.minHeight,
      padding: style.padding,
      backgroundColor: style.backgroundColor,
      boxShadow: style.boxShadow,
      fontSize: style.fontSize,
    };
  });
  const workoutActionAppearance = await actionAppearance('.add-workout');
  await openBoard(page);
  expect(workoutActionAppearance).toEqual(await actionAppearance('.add-task'));
  await page.locator('.household-subnav [data-section="chores"]').click();
  expect(workoutActionAppearance).toEqual(await actionAppearance('.add-chore'));
  await page.locator('.main-nav [data-page="workouts"]').click();
  await page.locator('.add-workout').click();

  const form = page.locator('.workout-form');
  await expect(page.locator('.workout-dialog')).toBeVisible();
  await expect(form.locator('[name="weightUnit"]')).toHaveValue('lb');
  await form.locator('[name="name"]').fill('Leg Day');
  await form.locator('[name="memberId"]').selectOption('member-1');
  for (const day of [0, 1, 2, 3, 4, 5, 6]) {
    await form.locator(`input[name="scheduleDay"][value="${day}"]`).setChecked(day === 1 || day === 3);
  }
  await form.locator('[name="weightUnit"]').selectOption('kg');
  await form.locator('[name="workoutExerciseName"]').fill('Goblet squat');
  await form.locator('[name="workoutExerciseSets"]').fill('3');
  await form.locator('[name="workoutExerciseReps"]').fill('12');
  await form.locator('[name="workoutExerciseWeight"]').fill('20');
  await form.locator('[name="workoutExerciseFocus"]').fill('Knee, hip');

  const createRequest = page.waitForRequest((request) =>
    request.url().endsWith('/api/workout-routines') && request.method() === 'POST');
  await form.locator('.submit-workout').click();
  expect((await createRequest).postDataJSON()).toEqual({
    name: 'Leg Day',
    memberId: 'member-1',
    scheduleDays: [1, 3],
    weightUnit: 'kg',
    exercises: [{ name: 'Goblet squat', sets: 3, reps: 12, weight: 20, focusTags: ['Knee', 'hip'] }],
  });
  const plan = page.locator('.workout-plan-card');
  await expect(plan).toContainText('Leg Day');
  await expect(plan).toContainText('3 sets × 12 reps · 20 kg');
  await expect(plan).toContainText('Knee');
  await expect(page.locator('.meal-subnav')).toBeHidden();

  await plan.locator('.edit-workout').click();
  await expect(form.locator('[name="weightUnit"]')).toHaveValue('kg');
  await form.locator('[name="workoutExerciseWeight"]').fill('22.5');
  const updateRequest = page.waitForRequest((request) =>
    request.url().endsWith('/api/workout-routines/workout-1') && request.method() === 'PUT');
  await form.locator('.submit-workout').click();
  expect((await updateRequest).postDataJSON()).toMatchObject({
    name: 'Leg Day',
    weightUnit: 'kg',
    exercises: [{ weight: 22.5 }],
  });
  await expect(plan).toContainText('22.5 kg');
  await expectAccessible(page);
});

test('My Day workouts can be completed and retained in workout history', async ({ page }) => {
  const routine: MockWorkoutRoutine = {
    id: 'workout-today',
    name: 'Core',
    memberId: 'member-1',
    memberName: 'Alex',
    scheduleDays: [new Date().getDay()],
    weightUnit: 'lb',
    isActive: true,
    exercises: [{
      id: 'exercise-core',
      name: 'Plank',
      sets: 3,
      reps: 30,
      weight: 0,
      focusTags: ['core'],
    }],
  };
  let completed = false;
  const completionHistory: MockWorkoutCompletion[] = [];
  await page.route((url) => url.pathname === '/api/workout-routines', async (route) => {
    await route.fulfill({
      json: { routines: [routine], todayCompletions: completed ? [routine.id] : [] },
    });
  });
  await page.route('**/api/workout-routines/workout-today/completions', async (route) => {
    completed = true;
    completionHistory.unshift({
      id: 'completion-today',
      routineId: routine.id,
      memberName: routine.memberName,
      routineName: routine.name,
      date: dateKey(new Date()),
      completedAt: new Date().toISOString(),
      exercises: routine.exercises.map(({ id: _id, ...exercise }) => ({ ...exercise, weightUnit: routine.weightUnit })),
    });
    await route.fulfill({ status: 204 });
  });
  await page.route('**/api/workouts/history*', async (route) => {
    await route.fulfill({ json: { entries: completionHistory, nextCursor: null } });
  });
  await page.reload();
  await page.locator('.main-nav [data-page="my-day"]').click();
  await page.locator('.my-day-member-select').selectOption('member-1');
  await expect(page.locator('.my-day-workouts')).toContainText('Core');
  await expect(page.locator('.my-day-workouts')).toContainText('Plank');
  await expect(page.locator('.my-day-workouts')).toContainText('Bodyweight');

  const completionRequest = page.waitForRequest((request) =>
    request.url().endsWith('/api/workout-routines/workout-today/completions') && request.method() === 'POST');
  await page.locator('.complete-workout').click();
  expect((await completionRequest).postDataJSON()).toEqual({ date: dateKey(new Date()) });
  await expect(page.getByRole('button', { name: 'Completed' })).toBeDisabled();

  await page.locator('.main-nav [data-page="workouts"]').click();
  await page.locator('.workout-subnav [data-section="workout-history"]').click();
  await expect(page.locator('.workout-history-card')).toContainText('Core');
  await expect(page.locator('.workout-history-card')).toContainText('Plank');
  await expectAccessible(page);
});

test('board and task dialog have no axe violations', async ({ page }) => {
  await openBoard(page);
  await expect(page.locator('.meal-subnav')).toBeHidden();
  await expect(page.locator('.household-subnav')).toBeVisible();
  await expect(page.locator('.board-view .add-chore')).toHaveCount(0);
  const taskCard = page.locator('.task-card');
  await expect(taskCard).toBeVisible();
  await expect(taskCard.locator('.task-avatar-creator')).toHaveText('A');
  await expect(taskCard.locator('.task-avatar-assignee')).toHaveText('S');
  await expect(taskCard.locator('.task-watermark')).toHaveText('🔧');
  await expectAccessible(page);

  await page.locator('.add-task').click();
  await expect(page.locator('.task-dialog')).toBeVisible();
  await expectAccessible(page);
  await page.locator('.close-task').click();

  await page.locator('.household-subnav [data-section="chores"]').click();
  await expect(page.locator('.meal-subnav')).toBeHidden();
  await expect(page.locator('.household-subnav')).toBeVisible();
  await expectAccessible(page);
  await page.locator('.add-chore').click();
  await expect(page.locator('.chore-fields')).toBeVisible();
  await expectAccessible(page);
  await page.locator('.close-task').click();

  await page.locator('.main-nav [data-page="planner"]').click();
  await expect(page.locator('.meal-subnav')).toBeVisible();
  await expect(page.locator('.household-subnav')).toBeHidden();
});

test('weekly chores are managed separately from their board occurrences', async ({ page }) => {
  await openChores(page);
  await page.locator('.add-chore').click();
  await page.locator('[name="title"]').fill('Clean the kitchen');
  await page.locator('[name="createdByMemberId"]').selectOption('member-1');
  await page.locator('[name="cadence"]').selectOption('weekly');
  await page.locator('[name="weekday"]').selectOption('4');
  await page.locator('[name="startDate"]').fill('2025-01-01');

  const createRequest = page.waitForRequest((request) =>
    request.url().endsWith('/api/household/chores') && request.method() === 'POST');
  await page.locator('.submit-task').click();
  const request = await createRequest;
  expect(request.postDataJSON()).toEqual({
    title: 'Clean the kitchen',
    description: '',
    cadence: 'weekly',
    weekday: 4,
    startDate: '2025-01-01',
    createdByMemberId: 'member-1',
    assignedToMemberId: null,
  });

  const chore = page.locator('.chore-schedule-card').filter({ hasText: 'Clean the kitchen' });
  await expect(chore).toContainText('Every Thursday');
  await expect(chore).toContainText('Next due');
  await expectAccessible(page);

  await chore.locator('.chore-edit').click();
  await expect(page.locator('.task-dialog')).toBeVisible();
  await expect(page.locator('.task-dialog h2')).toHaveText('Edit recurring chore');
  await expect(page.locator('[name="title"]')).toHaveValue('Clean the kitchen');
  await expect(page.locator('[name="cadence"]')).toHaveValue('weekly');
  await expect(page.locator('[name="weekday"]')).toHaveValue('4');
  await expect(page.locator('[name="startDate"]')).toHaveValue('2025-01-02');
  await expect(page.locator('[name="createdByMemberId"]')).toHaveCount(0);
  await expectAccessible(page);
  const editRequest = page.waitForRequest((candidate) =>
    candidate.url().endsWith('/api/household/chores/chore-1') && candidate.method() === 'PUT');
  await page.locator('[name="title"]').fill('Deep clean the kitchen');
  await page.locator('[name="cadence"]').selectOption('daily');
  await page.locator('[name="assignedToMemberId"]').selectOption('member-2');
  await page.locator('.submit-task').click();
  expect((await editRequest).postDataJSON()).toEqual({
    title: 'Deep clean the kitchen',
    description: '',
    cadence: 'daily',
    weekday: null,
    nextDueDate: '2025-01-02',
    assignedToMemberId: 'member-2',
  });
  await expect(page.locator('.task-dialog')).not.toBeVisible();
  const edited = page.locator('.chore-schedule-card').filter({ hasText: 'Deep clean the kitchen' });
  await expect(edited).toContainText('Every day');
  await expect(edited).toContainText('Sam');

  await chore.locator('.chore-toggle').click();
  await expect(chore).toContainText('Paused');
  await expect(chore.locator('.chore-toggle')).toHaveText('Resume');
  await chore.locator('.chore-toggle').click();
  await expect(chore.locator('.chore-toggle')).toHaveText('Pause');

  await chore.locator('.chore-delete').click();
  await expect(page.locator('.confirm-dialog')).toBeVisible();
  await expectAccessible(page);
  await page.locator('.confirm-cancel').click();
  await expect(page.locator('.chore-schedule-card')).toHaveCount(1);
  await chore.locator('.chore-delete').click();
  await page.locator('.confirm-accept').click();
  await expect(page.locator('.chore-schedule-card')).toHaveCount(0);
  await openBoard(page);
  const occurrence = page.locator('.task-card').filter({ hasText: 'Clean the kitchen' });
  await expect(occurrence).toHaveCount(1);
  await expect(occurrence.locator('.task-kind')).toHaveCount(0);
});

test('completing a recurring chore shows its next occurrence', async ({ page }) => {
  await openChores(page);
  await page.locator('.add-chore').click();
  await page.locator('[name="title"]').fill('Water plants');
  await page.locator('[name="createdByMemberId"]').selectOption('member-2');
  await page.locator('[name="startDate"]').fill('2025-01-01');
  await page.locator('.submit-task').click();

  await openBoard(page);
  const chore = page.locator('.task-card').filter({ hasText: 'Water plants' });
  await expect(chore.locator('.task-kind')).toHaveText('Chore');
  await expect(chore.locator('.chore-toggle')).toHaveCount(0);
  await chore.locator('.task-status').selectOption('done');
  await expect(page.locator('.task-card').filter({ hasText: 'Water plants' })).toHaveCount(2);
  await expect(page.locator('.task-column-todo .task-card').filter({ hasText: 'Water plants' }).locator('.task-kind')).toHaveText('Chore');
});

test('new board item records its creator and allows no assignee', async ({ page }) => {
  await openBoard(page);
  await page.locator('.add-task').click();
  await page.locator('[name="title"]').fill('Water the plants');
  await page.locator('[name="createdByMemberId"]').selectOption('member-2');
  await expect(page.locator('.creator-picker .member-picker-avatar')).toHaveText('S');

  const createRequest = page.waitForRequest((request) =>
    request.url().endsWith('/api/household/tasks') && request.method() === 'POST');
  await page.locator('.submit-task').click();
  const request = await createRequest;

  expect(request.postDataJSON()).toEqual({
    title: 'Water the plants',
    description: '',
    dueDate: null,
    assignedToMemberId: null,
    createdByMemberId: 'member-2',
  });
  const newTask = page.locator('.task-card').filter({ hasText: 'Water the plants' });
  await expect(newTask).toContainText('Created by Sam');
  await expect(newTask).toContainText('Unassigned');
});

test('editing a task keeps its creator and updates its assignee', async ({ page }) => {
  await openBoard(page);
  await page.locator('.task-edit').click();

  const creator = page.locator('[name="createdByMemberId"]');
  await expect(creator).toBeDisabled();
  await expect(creator).toHaveValue('member-1');
  await page.locator('[name="assignedToMemberId"]').selectOption('member-1');
  await expect(page.locator('.assignee-picker .member-picker-avatar')).toHaveText('A');

  const updateRequest = page.waitForRequest((request) =>
    request.url().endsWith('/api/household/tasks/task-1') && request.method() === 'PUT');
  await page.locator('.submit-task').click();
  const request = await updateRequest;

  expect(request.postDataJSON()).toEqual({
    title: 'Replace hallway bulb',
    description: 'Use the spare bulb from the closet.',
    dueDate: null,
    assignedToMemberId: 'member-1',
  });
  const task = page.locator('.task-card').filter({ hasText: 'Replace hallway bulb' });
  await expect(task).toContainText('Created by Alex');
  await expect(task).toContainText('Assigned to Alex');
});

test('board items archive without a confirmation and can be restored from history', async ({ page }) => {
  await openBoard(page);
  let dialogOpened = false;
  page.on('dialog', async (dialog) => {
    dialogOpened = true;
    await dialog.dismiss();
  });

  const request = page.waitForRequest((candidate) =>
    candidate.url().endsWith('/api/household/tasks/task-1/archive') && candidate.method() === 'PATCH');
  const response = page.waitForResponse((candidate) =>
    candidate.url().endsWith('/api/household/tasks/task-1/archive') && candidate.request().method() === 'PATCH');
  await page.getByRole('button', { name: 'Archive Replace hallway bulb' }).click();
  const [archiveRequest, archiveResponse] = await Promise.all([request, response]);

  expect(archiveRequest.postDataJSON()).toEqual({ archived: true });
  expect(archiveResponse.status()).toBe(204);
  expect(dialogOpened).toBe(false);
  await expect(page.locator('.task-card')).toHaveCount(0);

  await page.getByRole('button', { name: 'View archive' }).click();
  const archivedTask = page.locator('.archived-task-card');
  await expect(archivedTask).toContainText('Replace hallway bulb');
  await expect(archivedTask).toContainText('Archived');
  await expectAccessible(page);

  await archivedTask.getByRole('button', { name: 'Restore' }).click();
  await expect(page.locator('.archive-message')).toContainText('No archived notes or tasks yet.');
  await page.getByRole('button', { name: 'Back to board' }).click();
  await expect(page.locator('.task-card')).toContainText('Replace hallway bulb');
});

test('dragging a board item to another column updates its status', async ({ page }) => {
  await openBoard(page);

  const statusRequest = page.waitForRequest((request) =>
    request.url().endsWith('/api/household/tasks/task-1/status') && request.method() === 'PATCH');
  await page.locator('.task-card').dragTo(page.locator('.task-column-in_progress'));
  const request = await statusRequest;

  expect(request.postDataJSON()).toEqual({ status: 'in_progress' });
  await expect(page.locator('.task-column-in_progress .task-card')).toHaveCount(1);
  await expect(page.locator('.task-column-todo .task-card')).toHaveCount(0);
});

test('meal dialog splits servings evenly until a portion is edited and posts the plan', async ({ page }) => {
  await page.locator('.add-meal').click();
  const form = page.locator('.meal-form');
  await expect(form.locator('[name="portion-member-1"]')).toHaveValue('1');
  await form.locator('[name="servings"]').fill('4');
  await expect(form.locator('[name="portion-member-1"]')).toHaveValue('2');
  await expect(form.locator('[name="portion-member-2"]')).toHaveValue('2');
  await form.locator('[name="portion-member-1"]').fill('3');
  await form.locator('[name="servings"]').fill('6');
  await expect(form.locator('[name="portion-member-2"]')).toHaveValue('2');
  await form.locator('[name="portion-member-2"]').fill('3');

  await page.route((url) => url.pathname === '/api/plan-entries', async (route) => {
    if (route.request().method() === 'POST') await route.fulfill({ status: 201, json: { id: 'entry-new' } });
    else await route.fallback();
  });
  const createRequest = page.waitForRequest((request) =>
    request.url().endsWith('/api/plan-entries') && request.method() === 'POST');
  await form.locator('[name="slot"]').selectOption('lunch');
  await form.locator('.submit-meal').click();
  expect((await createRequest).postDataJSON()).toMatchObject({
    mealId: 'meal-1',
    slot: 'lunch',
    servings: 6,
    portions: [{ memberId: 'member-1', servings: 3 }, { memberId: 'member-2', servings: 3 }],
  });
  await expect(page.locator('.meal-dialog')).not.toBeVisible();
});

test('recipe archive and workout delete use the shared confirmation dialog', async ({ page }) => {
  const deletes: string[] = [];
  let nativeDialogOpened = false;
  page.on('dialog', (dialog) => {
    nativeDialogOpened = true;
    void dialog.dismiss();
  });
  await page.route((url) => /^\/api\/(meals|workout-routines)\/[^/]+$/.test(url.pathname), async (route) => {
    if (route.request().method() !== 'DELETE') return route.fallback();
    deletes.push(new URL(route.request().url()).pathname);
    return route.fulfill({ status: 204 });
  });

  await page.route((url) => url.pathname === '/api/workout-routines', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    return route.fulfill({
      json: {
        routines: [{
          id: 'routine-1',
          name: 'Leg Day',
          memberId: 'member-1',
          memberName: 'Alex',
          scheduleDays: [1],
          weightUnit: 'lb',
          isActive: true,
          exercises: [{ id: 'exercise-1', name: 'Squat', sets: 3, reps: 5, weight: 100, focusTags: [] }],
        }],
        todayCompletions: [],
      },
    });
  });
  await page.reload();
  await page.locator('.main-nav [data-page="planner"]').click();
  await page.locator('.archive-recipe').first().click();
  await expect(page.locator('.confirm-dialog')).toBeVisible();
  await expectAccessible(page);
  await page.locator('.confirm-cancel').click();
  expect(deletes).toEqual([]);
  await page.locator('.archive-recipe').first().click();
  await page.locator('.confirm-accept').click();
  await expect.poll(() => deletes.length).toBe(1);

  await page.locator('.main-nav [data-page="workouts"]').click();
  await page.locator('.workout-delete').first().click();
  await expect(page.locator('.confirm-dialog')).toBeVisible();
  await page.locator('.confirm-accept').click();
  await expect.poll(() => deletes.length).toBe(2);
  expect(nativeDialogOpened).toBe(false);
});

test('recipe photos are downscaled on upload and kept when editing', async ({ page }) => {
  const storedMeal = { ...household.meals[0]!, photoUrl: '/api/meals/meal-1/photo?v=123' };
  await page.route((url) => url.pathname === '/api/meals/meal-1/photo', async (route) => {
    await route.fulfill({
      contentType: 'image/gif',
      body: Buffer.from('R0lGODlhAQABAAAAACwAAAAAAQABAAA=', 'base64'),
    });
  });
  await page.route((url) => url.pathname === '/api/meals', async (route) => {
    await route.fulfill({ json: [storedMeal] });
  });
  await page.route((url) => url.pathname === '/api/meals/meal-1', async (route) => {
    await route.fulfill({ status: 204 });
  });
  await page.reload();
  await expect(page.locator('.recipe-card img')).toHaveAttribute('src', '/api/meals/meal-1/photo?v=123');

  await page.locator('.edit-recipe').click();
  await expect(page.locator('.recipe-form [name="photoUrl"]')).toHaveValue('');
  const keepRequest = page.waitForRequest((request) => request.url().endsWith('/api/meals/meal-1') && request.method() === 'PUT');
  await page.locator('.submit-recipe').click();
  expect((await keepRequest).postDataJSON()).toMatchObject({ photoUrl: '/api/meals/meal-1/photo?v=123' });

  await page.locator('.edit-recipe').click();
  await page.locator('.recipe-form [name="photo"]').evaluate(async (input) => {
    const canvas = document.createElement('canvas');
    canvas.width = 3000;
    canvas.height = 1500;
    canvas.getContext('2d')!.fillRect(0, 0, 3000, 1500);
    const blob = await new Promise<Blob>((resolve) => canvas.toBlob((result) => resolve(result!), 'image/png'));
    const transfer = new DataTransfer();
    transfer.items.add(new File([blob], 'big.png', { type: 'image/png' }));
    (input as HTMLInputElement).files = transfer.files;
  });
  const uploadRequest = page.waitForRequest((request) => request.url().endsWith('/api/meals/meal-1') && request.method() === 'PUT');
  await page.locator('.submit-recipe').click();
  const { photoUrl } = (await uploadRequest).postDataJSON() as { photoUrl: string };
  expect(photoUrl.startsWith('data:image/jpeg;base64,')).toBe(true);
  const size = await page.evaluate((url) => new Promise<[number, number]>((resolve) => {
    const image = new Image();
    image.onload = () => resolve([image.naturalWidth, image.naturalHeight]);
    image.src = url;
  }), photoUrl);
  expect(size).toEqual([1280, 640]);
});

const ownerSession = {
  authenticated: true,
  authMode: 'oidc',
  householdId: 'test-household',
  householdName: 'Test Household',
  memberId: 'member-1',
  displayName: 'Alex',
  role: 'owner',
  csrfToken: 'csrf-token',
};

test('members page shows roles without management controls for non-owners', async ({ page }) => {
  await page.route((url) => url.pathname === '/api/members', async (route) => {
    await route.fulfill({
      json: household.household.members.map((member) => ({ ...member, role: member.id === 'member-1' ? 'owner' : 'member' })),
    });
  });
  await page.locator('.members-link').click();
  await expect(page).toHaveURL(/#members$/);
  await expect(page.locator('.member-row')).toHaveCount(2);
  await expect(page.locator('.member-row').first().locator('.role-badge')).toHaveText('Owner');
  await expect(page.locator('.member-row').nth(1).locator('.role-badge')).toHaveText('Member');
  await expect(page.locator('.member-remove, .member-role-select, .invite-form, .household-settings-form')).toHaveCount(0);
  await expect(page.locator('.main-nav a.active')).toHaveCount(0);
  await expectAccessible(page);
});

test('owners manage members and invitations with confirmations', async ({ page }) => {
  let signedOut = false;
  let invitations = [{
    id: 'invite-1',
    email: 'friend@example.test',
    createdAt: '2025-01-01T00:00:00Z',
    expiresAt: '2099-01-08T00:00:00Z',
    createdByDisplayName: 'Alex',
  }];
  const members = household.household.members.map((member) => ({ ...member, email: `${member.displayName.toLowerCase()}@example.test` }));
  await page.route((url) => url.pathname === '/api/session', async (route) => {
    await route.fulfill({ json: signedOut ? { authenticated: false, authMode: 'oidc', loginUrl: '/auth/login' } : ownerSession });
  });
  await page.route((url) => url.pathname === '/api/members', async (route) => {
    await route.fulfill({ json: members });
  });
  await page.route((url) => url.pathname === '/api/invitations', async (route) => {
    if (route.request().method() === 'POST') {
      invitations = [...invitations, { ...invitations[0]!, id: 'invite-2', email: 'new@example.test' }];
      await route.fulfill({ status: 201, json: { id: 'invite-2', inviteUrl: 'https://home.example.test/auth/invite/abc' } });
    } else {
      await route.fulfill({ json: invitations });
    }
  });
  await page.route((url) => url.pathname.startsWith('/api/invitations/') || url.pathname === '/api/members/member-2', async (route) => {
    await route.fulfill({ status: 204 });
  });
  await page.route('**/auth/logout-all', async (route) => {
    signedOut = true;
    await route.fulfill({ status: 204 });
  });
  await page.reload();
  await page.locator('.members-link').click();

  await expect(page.locator('.member-row').nth(1)).toContainText('sam@example.test');
  await expect(page.locator('.member-row').first().locator('.member-remove')).toHaveCount(0);
  await expectAccessible(page);

  const createRequest = page.waitForRequest((request) => request.url().endsWith('/api/invitations') && request.method() === 'POST');
  await page.locator('.invite-form [name="email"]').fill('new@example.test');
  await page.getByRole('button', { name: 'Create invitation' }).click();
  expect((await createRequest).postDataJSON()).toEqual({ email: 'new@example.test' });
  await expect(page.locator('.invite-link')).toHaveValue('https://home.example.test/auth/invite/abc');
  await expect(page.locator('.invitation-row')).toHaveCount(2);

  const revokeRequest = page.waitForRequest((request) => request.url().endsWith('/api/invitations/invite-1') && request.method() === 'DELETE');
  await page.getByRole('button', { name: 'Revoke invitation for friend@example.test' }).click();
  await expect(page.locator('.confirm-dialog')).toBeVisible();
  await expectAccessible(page);
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.locator('.confirm-dialog')).not.toBeVisible();
  await page.getByRole('button', { name: 'Revoke invitation for friend@example.test' }).click();
  await page.locator('.confirm-accept').click();
  await revokeRequest;

  const roleRequest = page.waitForRequest((request) => request.url().endsWith('/api/members/member-2') && request.method() === 'PATCH');
  await page.getByLabel('Role for Sam').selectOption('owner');
  await page.locator('.confirm-accept').click();
  expect((await roleRequest).postDataJSON()).toEqual({ role: 'owner' });

  const removeRequest = page.waitForRequest((request) => request.url().endsWith('/api/members/member-2') && request.method() === 'DELETE');
  await page.getByRole('button', { name: 'Remove Sam' }).click();
  await page.locator('.confirm-accept').click();
  await removeRequest;

  const settingsRequest = page.waitForRequest((request) => request.url().endsWith('/api/household') && request.method() === 'PATCH');
  await page.locator('.household-settings-form [name="name"]').fill('The Smiths');
  await page.locator('.household-settings-form [name="timeZone"]').fill('America/New_York');
  await page.getByRole('button', { name: 'Save settings' }).click();
  expect((await settingsRequest).postDataJSON()).toEqual({ name: 'The Smiths', timeZone: 'America/New_York' });

  await page.locator('.profile-link').click();
  await expect(page).toHaveURL(/#profile$/);
  await page.getByRole('button', { name: 'Sign out everywhere' }).click();
  await page.locator('.confirm-accept').click();
  await expect(page.getByRole('link', { name: 'Get started' })).toBeVisible();
});

test('members edit their own profile and the default workout unit follows it', async ({ page }) => {
  await page.locator('.profile-link').click();
  await expect(page).toHaveURL(/#profile$/);
  await expect(page.locator('.profile-form [name="displayName"]')).toHaveValue('Alex');
  await expect(page.locator('.profile-form [name="email"]')).toHaveAttribute('readonly', '');
  await expectAccessible(page);

  const saveRequest = page.waitForRequest((request) => request.url().endsWith('/api/profile') && request.method() === 'PATCH');
  await page.locator('.profile-form [name="displayName"]').fill('  Alexandra ');
  await page.locator('.profile-form [name="dailyCalorieTarget"]').fill('2300');
  await page.locator('.profile-form [name="defaultWeightUnit"]').selectOption('kg');
  await page.getByRole('button', { name: 'Save changes' }).click();
  expect((await saveRequest).postDataJSON()).toEqual({ displayName: 'Alexandra', dailyCalorieTarget: 2300, defaultWeightUnit: 'kg' });
  await expect(page.locator('.toast, [role="status"]').filter({ hasText: 'Profile saved.' })).toBeVisible();

  await page.locator('.main-nav [data-page="workouts"]').click();
  await page.locator('.add-workout').click();
  await expect(page.locator('.workout-form [name="weightUnit"]')).toHaveValue('kg');
});

test('reminders panel shows opt-in defaults, keeps sessions last and has no axe violations', async ({ page }) => {
  await mockReminders(page);
  await stubPush(page, { permission: 'default', grant: true, subscribed: false });
  await openProfile(page);

  const panel = page.locator('.reminders-panel');
  await expect(panel.getByRole('heading', { name: 'Reminders', level: 2 })).toBeVisible();
  await expect(panel.getByRole('checkbox', { name: 'Send me reminders' })).not.toBeChecked();
  await expect(panel.getByLabel('Pause reminders')).toHaveValue('');
  await expect(panel.getByLabel('Pause reminders')).toBeDisabled();
  await expect(panel.getByRole('button', { name: 'Enable notifications on this device' })).toBeVisible();
  await expect(panel.getByText('No devices are set up for notifications yet.')).toBeVisible();

  const cards = panel.locator('.reminder-card');
  await expect(cards).toHaveCount(4);
  await expect(cards.locator('.reminder-switch span')).toHaveText(['Tasks due', 'Chores due', 'Today’s workout', 'Today’s meals']);
  expect(await cards.locator('[type="time"]').evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value))).toEqual(['08:00', '08:00', '07:30', '16:00']);
  await expect(cards.nth(0).getByRole('checkbox', { name: 'Tasks due' })).toBeChecked();
  await expect(cards.nth(3).getByRole('checkbox', { name: 'Today’s meals' })).not.toBeChecked();
  await expect(cards.nth(0).locator('[name="tasks-days"]:checked')).toHaveCount(7);
  await expect(cards.locator('.reminder-switch input, [type="time"], [name$="-days"]').first()).toBeDisabled();
  expect(await cards.locator('input:not(:disabled)').count()).toBe(0);

  const order = await page.locator('.profile-view section[aria-labelledby]').evaluateAll((sections) => sections.map((section) => section.getAttribute('aria-labelledby')));
  expect(order.at(-1)).toBe('account-heading');
  expect(order.indexOf('reminders-heading')).toBe(order.length - 2);

  await expectAccessible(page);
  await panel.getByRole('checkbox', { name: 'Send me reminders' }).check();
  await expectAccessible(page);
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expectAccessible(page);
  await panel.getByRole('checkbox', { name: 'Send me reminders' }).uncheck();
  await expectAccessible(page);
  await page.setViewportSize({ width: 375, height: 800 });
  await expectAccessible(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('saving reminder settings sends the exact PUT body and enforces the master and type switches', async ({ page }) => {
  const server = await mockReminders(page);
  await stubPush(page, { permission: 'default', grant: true, subscribed: false });
  await openProfile(page);
  const panel = page.locator('.reminders-panel');
  const card = (type: string) => panel.locator(`.reminder-card[data-type="${type}"]`);

  await expect(card('tasks').locator('[type="time"]')).toBeDisabled();
  await panel.getByRole('checkbox', { name: 'Send me reminders' }).check();
  await expect(card('tasks').locator('[type="time"]')).toBeEnabled();
  await expect(card('tasks').locator('fieldset')).not.toHaveAttribute('disabled');
  await expect(card('meals').getByRole('checkbox', { name: 'Today’s meals' })).toBeEnabled();
  await expect(card('meals').locator('[type="time"]')).toBeDisabled();
  await expect(card('meals').locator('fieldset')).toHaveAttribute('disabled', '');
  await expect(card('meals').locator('[name="meals-days"]').first()).toBeDisabled();

  await card('tasks').getByRole('checkbox', { name: 'Tasks due' }).uncheck();
  await expect(card('tasks').locator('[type="time"]')).toBeDisabled();
  await expect(card('tasks').locator('[name="tasks-days"]').first()).toBeDisabled();
  await card('tasks').getByRole('checkbox', { name: 'Tasks due' }).check();
  await expect(card('tasks').locator('[type="time"]')).toBeEnabled();

  await card('meals').getByRole('checkbox', { name: 'Today’s meals' }).check();
  await expect(card('meals').locator('[type="time"]')).toBeEnabled();
  await card('meals').locator('[type="time"]').fill('17:45');
  await card('workouts').locator('[type="time"]').fill('06:15');
  await card('tasks').getByText('Sat', { exact: true }).click();
  await card('tasks').getByText('Sun', { exact: true }).click();
  await card('chores').getByRole('checkbox', { name: 'Chores due' }).uncheck();
  await panel.getByLabel('Pause reminders').selectOption('3d');

  const before = Date.now();
  const saveRequest = page.waitForRequest((request) => request.url().endsWith('/api/reminders') && request.method() === 'PUT');
  await panel.getByRole('button', { name: 'Save reminder settings' }).click();
  const body = (await saveRequest).postDataJSON() as { enabled: boolean; pausedUntil: string; rules: unknown };
  const pausedMs = Date.parse(body.pausedUntil) - before;
  expect(pausedMs).toBeGreaterThan(72 * 3_600_000 - 60_000);
  expect(pausedMs).toBeLessThan(72 * 3_600_000 + 60_000);
  expect(body).toEqual({
    enabled: true,
    pausedUntil: body.pausedUntil,
    rules: [
      { type: 'tasks', enabled: true, time: '08:00', days: [1, 2, 3, 4, 5] },
      { type: 'chores', enabled: false, time: '08:00', days: allDays },
      { type: 'workouts', enabled: true, time: '06:15', days: allDays },
      { type: 'meals', enabled: true, time: '17:45', days: allDays },
    ],
  });
  expect(server.puts).toHaveLength(1);
  await expect(page.locator('.toast, [role="status"]').filter({ hasText: 'Reminder settings saved.' })).toBeVisible();
  await expect(panel.getByLabel('Pause reminders')).toHaveValue('current');
  await expect(panel.getByRole('checkbox', { name: 'Send me reminders' })).toBeChecked();

  await card('workouts').locator('[name="workouts-days"]').evaluateAll((boxes) => boxes.forEach((box) => (box as HTMLInputElement).click()));
  await panel.getByRole('button', { name: 'Save reminder settings' }).click();
  await expect(panel.getByRole('alert').filter({ hasText: 'Choose at least one day for today’s workout reminders.' })).toBeVisible();
  expect(server.puts).toHaveLength(1);
});

test('reminder save failures show the server message and keep the edits', async ({ page }) => {
  await mockReminders(page);
  await page.route('**/api/reminders', async (route) => {
    if (route.request().method() === 'PUT') await route.fulfill({ status: 400, json: { error: 'time must be HH:MM' } });
    else await route.fallback();
  });
  await openProfile(page);
  const panel = page.locator('.reminders-panel');
  await panel.getByRole('checkbox', { name: 'Send me reminders' }).check();
  await panel.getByRole('button', { name: 'Save reminder settings' }).click();
  await expect(panel.getByRole('alert')).toHaveText('time must be HH:MM');
  await expect(panel.getByRole('checkbox', { name: 'Send me reminders' })).toBeChecked();
});

test('a paused reminder shows its end and can be resumed or changed', async ({ page }) => {
  const pausedUntil = new Date(Date.now() + 2 * 86_400_000).toISOString();
  const server = await mockReminders(page, { settings: { ...reminderState().settings, enabled: true, pausedUntil } });
  await openProfile(page);
  const panel = page.locator('.reminders-panel');

  await expect(panel.getByLabel('Pause reminders')).toHaveValue('current');
  await expect(panel.locator('.reminder-paused')).toContainText('Paused until');
  await panel.getByRole('button', { name: 'Resume now' }).click();
  await expect(panel.getByLabel('Pause reminders')).toHaveValue('');
  await expect(panel.locator('.reminder-paused')).toHaveCount(0);
  await panel.getByRole('button', { name: 'Save reminder settings' }).click();
  await expect.poll(() => server.puts.length).toBe(1);
  expect(server.puts[0]).toMatchObject({ enabled: true, pausedUntil: null });

  await panel.getByLabel('Pause reminders').selectOption('7d');
  await expect(panel.locator('.reminder-paused')).toContainText('Paused until');
  await panel.getByLabel('Pause reminders').selectOption('');
  await expect(panel.locator('.reminder-paused')).toHaveCount(0);
});

test('devices are listed, flagged when current and removed after confirmation', async ({ page }) => {
  const server = await mockReminders(page, {
    devices: [
      reminderDevice({ id: 'device-1', label: 'Safari on iPhone', lastSuccessAt: '2025-03-02T12:00:00.000Z' }),
      reminderDevice({ id: 'device-2', label: 'Chrome on Windows', endpoint: thisDeviceEndpoint }),
    ],
  });
  await stubPush(page, { permission: 'granted', grant: true, subscribed: true });
  await openProfile(page);
  const panel = page.locator('.reminders-panel');

  await expect(panel.getByText('Notifications are on for this device.')).toBeVisible();
  const rows = panel.locator('.device-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('Safari on iPhone');
  await expect(rows.nth(0)).toContainText('Last delivery');
  await expect(rows.nth(0).locator('.role-badge')).toHaveCount(0);
  await expect(rows.nth(1)).toContainText('No deliveries yet');
  await expect(rows.nth(1).locator('.role-badge')).toHaveText('This device');
  await expectAccessible(page);

  await panel.getByRole('button', { name: 'Remove Safari on iPhone' }).click();
  await expect(page.locator('.confirm-dialog')).toBeVisible();
  await page.getByRole('button', { name: 'Cancel' }).click();
  expect(server.deletes).toEqual([]);
  await panel.getByRole('button', { name: 'Remove Safari on iPhone' }).click();
  await page.locator('.confirm-accept').click();
  await expect(rows).toHaveCount(1);
  expect(server.deletes).toEqual(['device-1']);
  expect(await page.evaluate(() => (window as unknown as { __push: { unsubscribed: number } }).__push.unsubscribed)).toBe(0);

  await panel.getByRole('button', { name: 'Remove Chrome on Windows' }).click();
  await page.locator('.confirm-accept').click();
  await expect(panel.getByText('No devices are set up for notifications yet.')).toBeVisible();
  expect(server.deletes).toEqual(['device-1', 'device-2']);
  expect(await page.evaluate(() => (window as unknown as { __push: { unsubscribed: number } }).__push.unsubscribed)).toBe(1);
  await expect(panel.getByRole('button', { name: 'Enable notifications on this device' })).toBeVisible();
});

test('browsers without push support explain what to do', async ({ page }) => {
  await mockReminders(page);
  await page.addInitScript(() => {
    Reflect.deleteProperty(window, 'PushManager');
  });
  await openProfile(page);
  const panel = page.locator('.reminders-panel');
  await expect(panel.getByText('does not support push notifications')).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Enable notifications on this device' })).toHaveCount(0);
  await expectAccessible(page);
});

test('iPhone and iPad browsers are told to add the app to the Home Screen', async ({ page }) => {
  await mockReminders(page);
  await page.addInitScript(() => {
    Reflect.deleteProperty(window, 'PushManager');
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.4 Mobile/15E148 Safari/604.1',
    });
  });
  await openProfile(page);
  await expect(page.locator('.reminders-panel')).toContainText('add this app to your Home Screen');
  await expect(page.locator('.reminders-panel')).toContainText('iOS 16.4');
});

test('blocked notification permission is explained', async ({ page }) => {
  await mockReminders(page);
  await stubPush(page, { permission: 'denied', grant: false, subscribed: false });
  await openProfile(page);
  const panel = page.locator('.reminders-panel');
  await expect(panel.getByText('Notifications are blocked for this site.')).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Enable notifications on this device' })).toHaveCount(0);
  await expectAccessible(page);
});

test('reminders are unavailable when the server has no push keys', async ({ page }) => {
  await mockReminders(page, { pushAvailable: false, publicKey: null });
  await stubPush(page, { permission: 'default', grant: true, subscribed: false });
  await openProfile(page);
  const panel = page.locator('.reminders-panel');
  await expect(panel.getByText('Reminders are not available on this server yet.')).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Enable notifications on this device' })).toBeDisabled();
  await expectAccessible(page);
});

test('enabling notifications on this device subscribes, registers it and supports tests and turning off', async ({ page }) => {
  const server = await mockReminders(page);
  await stubPush(page, { permission: 'default', grant: true, subscribed: false });
  await openProfile(page);
  const panel = page.locator('.reminders-panel');

  const registerRequest = page.waitForRequest((request) => request.url().endsWith('/api/reminders/devices') && request.method() === 'POST');
  await panel.getByRole('button', { name: 'Enable notifications on this device' }).click();
  expect((await registerRequest).postDataJSON()).toEqual({
    endpoint: thisDeviceEndpoint,
    keys: { p256dh: 'p256dh-key', auth: 'auth-key' },
    label: expect.stringMatching(/^Chrome on /),
  });
  const calls = await page.evaluate(() => (window as unknown as { __push: { subscribe: unknown[]; requested: number } }).__push);
  expect(calls.requested).toBe(1);
  expect(calls.subscribe).toEqual([{ userVisibleOnly: true, key: [251, 255, 254, 1, 2, 3] }]);
  await expect(panel.getByText('Notifications are on for this device.')).toBeVisible();
  await expect(panel.locator('.device-row .role-badge')).toHaveText('This device');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expectAccessible(page);

  await panel.getByRole('button', { name: 'Send a test notification' }).click();
  await expect(page.locator('.toast, [role="status"]').filter({ hasText: 'Test notification sent to 1 device.' })).toBeVisible();
  expect(server.tests).toBe(1);

  server.testResponse = { status: 409, json: { error: 'Enable notifications on a device first.' } };
  await panel.getByRole('button', { name: 'Send a test notification' }).click();
  await expect(panel.getByRole('alert')).toHaveText('Enable notifications on a device first.');

  await panel.getByRole('button', { name: 'Turn off on this device' }).click();
  await expect(panel.getByRole('button', { name: 'Enable notifications on this device' })).toBeVisible();
  expect(server.deletes).toEqual(['device-new']);
  expect(await page.evaluate(() => (window as unknown as { __push: { unsubscribed: number } }).__push.unsubscribed)).toBe(1);
  await expect(panel.locator('.device-row')).toHaveCount(0);
});

test('declining the permission prompt leaves the device unregistered', async ({ page }) => {
  const server = await mockReminders(page);
  await stubPush(page, { permission: 'default', grant: false, subscribed: false });
  await openProfile(page);
  const panel = page.locator('.reminders-panel');
  await panel.getByRole('button', { name: 'Enable notifications on this device' }).click();
  await expect(panel.getByRole('alert')).toContainText('blocked');
  expect(server.posts).toEqual([]);
});

test('a browser subscription the server forgot is registered again', async ({ page }) => {
  const server = await mockReminders(page);
  await stubPush(page, { permission: 'granted', grant: true, subscribed: true });
  await openProfile(page);
  const panel = page.locator('.reminders-panel');
  await expect(panel.getByText('Notifications are off for this device.')).toBeVisible();
  await panel.getByRole('button', { name: 'Enable notifications on this device' }).click();
  await expect(panel.getByText('Notifications are on for this device.')).toBeVisible();
  expect(server.posts).toHaveLength(1);
});

interface LocalState {
  authenticated: boolean;
  setupRequired: boolean;
  members: Array<{ id: string; displayName: string }>;
  signedInAs: string;
  calls: Array<{ path: string; body: unknown }>;
  failNext: { status: number; error: string } | null;
}

async function routeLocalMode(page: Page, initial: Partial<LocalState> = {}): Promise<LocalState> {
  const state: LocalState = {
    authenticated: false,
    setupRequired: false,
    members: [{ id: 'member-1', displayName: 'Alex' }, { id: 'member-2', displayName: 'Sam' }],
    signedInAs: 'member-1',
    calls: [],
    failNext: null,
    ...initial,
  };
  await page.route((url) => url.pathname === '/api/session', async (route) => {
    if (state.authenticated) {
      const member = household.household.members.find((candidate) => candidate.id === state.signedInAs)!;
      await route.fulfill({
        json: {
          authenticated: true,
          authMode: 'local',
          householdId: 'test-household',
          householdName: 'Test Household',
          timeZone: 'America/New_York',
          memberId: member.id,
          displayName: member.displayName,
          role: 'owner',
          csrfToken: 'csrf-token',
        },
      });
      return;
    }
    await route.fulfill({
      json: {
        authenticated: false,
        authMode: 'local',
        setupRequired: state.setupRequired,
        members: state.setupRequired ? [] : state.members,
        defaultTimeZone: 'UTC',
      },
    });
  });
  await page.route((url) => url.pathname.startsWith('/api/local/'), async (route) => {
    const path = new URL(route.request().url()).pathname;
    const body = route.request().postDataJSON() as Record<string, string>;
    state.calls.push({ path, body });
    if (state.failNext) {
      const { status, error } = state.failNext;
      state.failNext = null;
      await route.fulfill({ status, json: { error } });
      return;
    }
    state.authenticated = true;
    if (path.endsWith('/sign-in')) state.signedInAs = body.memberId!;
    state.setupRequired = false;
    await route.fulfill(path.endsWith('/sign-in') ? { status: 204 } : { status: 201, json: { memberId: 'member-1' } });
  });
  await page.route('**/auth/logout', async (route) => {
    state.authenticated = false;
    await route.fulfill({ status: 204 });
  });
  await page.reload();
  return state;
}

test('first run on a home network sets up the household without any account', async ({ page }) => {
  const state = await routeLocalMode(page, { setupRequired: true });
  await expect(page.getByRole('heading', { name: 'Welcome to homefolk' })).toBeVisible();
  await expect(page.locator('body')).not.toContainText(/google|setup code|aspire/i);
  await expect(page.locator('#local-time-zone')).not.toHaveValue('');
  await expectAccessible(page);
  await page.emulateMedia({ colorScheme: 'dark' });
  await expectAccessible(page);
  await page.emulateMedia({ colorScheme: 'light' });

  await page.locator('#local-household-name').fill('  The Smiths ');
  await page.locator('#local-your-name').fill('Alex');
  await page.locator('#local-time-zone').fill('America/New_York');
  await page.getByRole('button', { name: 'Create household' }).click();
  await expect(page.locator('.main-nav')).toBeVisible();
  expect(state.calls).toEqual([{
    path: '/api/local/setup',
    body: { householdName: 'The Smiths', displayName: 'Alex', timeZone: 'America/New_York' },
  }]);
});

test('the picker lists household members and signs in as the chosen one', async ({ page }) => {
  const state = await routeLocalMode(page);
  await expect(page.getByRole('heading', { name: "Who's using homefolk?" })).toBeVisible();
  await expect(page.locator('.picker-tile')).toHaveText([/Alex/, /Sam/]);
  await expectAccessible(page);
  await page.emulateMedia({ colorScheme: 'dark' });
  await expectAccessible(page);
  await page.emulateMedia({ colorScheme: 'light' });
  await page.setViewportSize({ width: 375, height: 700 });
  await expectAccessible(page);

  await page.getByRole('button', { name: 'Sam' }).click();
  await expect(page.locator('.profile-link')).toHaveText('Sam');
  expect(state.calls).toEqual([{ path: '/api/local/sign-in', body: { memberId: 'member-2' } }]);
});

test('new people can add themselves and see errors inline', async ({ page }) => {
  const state = await routeLocalMode(page);
  state.failNext = { status: 409, error: 'That name is already taken.' };
  await page.getByLabel('New here? Add yourself').fill('Sam');
  await page.getByRole('button', { name: 'Add me' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'That name is already taken.' })).toBeVisible();
  await expect(page.locator('.picker-tile')).toHaveCount(2);

  await page.getByLabel('New here? Add yourself').fill('  Robin ');
  await page.getByRole('button', { name: 'Add me' }).click();
  await expect(page.locator('.main-nav')).toBeVisible();
  expect(state.calls.at(-1)).toEqual({ path: '/api/local/sign-up', body: { displayName: 'Robin' } });
});

test('Switch user returns to the picker and local mode hides Google-only controls', async ({ page }) => {
  await routeLocalMode(page, { authenticated: true });
  await expect(page.locator('.sign-out')).toHaveText('Switch user');

  await page.locator('.profile-link').click();
  await expect(page.locator('.profile-form [name="displayName"]')).toBeVisible();
  await expect(page.locator('.profile-form [name="email"]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Sign out everywhere' })).toHaveCount(0);

  await page.locator('.switch-user').click();
  await expect(page.getByRole('heading', { name: "Who's using homefolk?" })).toBeVisible();
});

test('local mode adds members directly and has no invitations', async ({ page }) => {
  await routeLocalMode(page, { authenticated: true });
  let added: unknown = null;
  await page.route((url) => url.pathname === '/api/members' && !!url.search === false, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    added = route.request().postDataJSON();
    return route.fulfill({ status: 201, json: { id: 'member-3' } });
  });
  await page.locator('.members-link').click();
  await expect(page.locator('.members-view')).toContainText('add themselves from the sign-in screen');
  await expect(page.locator('.invite-form, .invitations-panel')).toHaveCount(0);
  await expectAccessible(page);

  await page.locator('.add-member-panel [name="displayName"]').fill(' Robin ');
  await page.getByRole('button', { name: 'Add member' }).click();
  await expect(page.locator('.add-member-panel [name="displayName"]')).toHaveValue('');
  expect(added).toEqual({ displayName: 'Robin' });
});

test('reminders explain that they need HTTPS when the page is not a secure context', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'isSecureContext', { configurable: true, value: false });
    Reflect.deleteProperty(window, 'PushManager');
  });
  await routeLocalMode(page, { authenticated: true });
  await page.locator('.profile-link').click();
  await expect(page.locator('.reminder-device-note[role="status"]')).toContainText('secure (HTTPS) connection');
  await expect(page.locator('.enable-device')).toHaveCount(0);
});

test('the app boots over plain HTTP where crypto.randomUUID does not exist', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(crypto, 'randomUUID', { configurable: true, value: undefined });
  });
  await routeLocalMode(page, { authenticated: true });
  await expect(page.locator('.main-nav')).toBeVisible();
  const clientId = await page.evaluate(() => new URL(window.__householdTestEventSource!.url, window.location.href).searchParams.get('clientId'));
  expect(clientId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});
