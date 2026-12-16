import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from 'fastify';
import { createApi, type ApiOptions } from './api-app.js';
import { openDatabase, run, type Db } from './db.js';
import { seedDevelopmentData } from './dev-seed.js';
import { migrateDatabase } from './migrations.js';
import { HouseholdEventHub } from './realtime.js';

export async function withEnv<T>(overrides: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const previous = Object.fromEntries(Object.keys(overrides).map((key) => [key, process.env[key]]));
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await fn();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

export function memoryDatabase(): Db {
  const db = openDatabase(':memory:');
  migrateDatabase(db);
  return db;
}

export function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export function utcToday(): string {
  return new Date().toISOString().slice(0, 10);
}

export function mondayOnOrBefore(date: string): string {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  return addDays(date, -((day + 6) % 7));
}

export interface TestApp {
  app: FastifyInstance;
  db: Db;
  hub: HouseholdEventHub;
  request(memberId: string, options: InjectOptions & { clientId?: string }): Promise<LightMyRequestResponse>;
  close(): Promise<void>;
}

/** Development-auth app on a seeded in-memory database: Alex (owner) and Sam (member) in household-demo. */
export async function createTestApp(options: ApiOptions = {}): Promise<TestApp> {
  const db = memoryDatabase();
  seedDevelopmentData(db);
  run(db, "INSERT INTO households (id, name) VALUES ('household-other', 'Other House')");
  run(
    db,
    `INSERT INTO household_members (id, household_id, display_name, daily_calorie_target, role)
     VALUES ('member-outsider', 'household-other', 'Olive', 1800, 'owner')`,
  );
  const hub = options.eventHub ?? new HouseholdEventHub();
  const app = await withEnv(
    { AUTH_MODE: 'development', NODE_ENV: 'test', TRUST_PROXY: undefined },
    () => createApi(db, { logger: false, ...options, eventHub: hub }),
  );
  return {
    app,
    db,
    hub,
    request: (memberId, { clientId, headers, ...rest }) => app.inject({
      ...rest,
      headers: {
        'x-dev-member-id': memberId,
        ...(clientId ? { 'x-household-client-id': clientId } : {}),
        ...headers,
      },
    }),
    close: async () => {
      await app.close();
      db.close();
    },
  };
}

export const alex = 'member-one';
export const sam = 'member-two';
export const olive = 'member-outsider';

export const sampleMeal = {
  name: 'Lentil stew',
  description: 'Hearty.',
  servings: 4,
  caloriesPerServing: 400,
  ingredients: [
    { name: 'Lentils', variant: '', quantity: 2, unit: 'cups' },
    { name: 'Carrots', variant: 'diced', quantity: 3, unit: 'each' },
  ],
  steps: ['Chop.', 'Simmer.'],
};

// 1x1 transparent PNG
export const tinyPngDataUrl =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAHDhzSQAAAABJRU5ErkJggg==';
