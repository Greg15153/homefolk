import { Pool } from 'pg';
import { createApi } from './api-app.js';
import { migrateDatabase } from './database.js';
import { seedDevelopmentData } from './dev-seed.js';

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL must be provided by the Aspire AppHost.');
}

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const app = createApi(pool);

async function start(): Promise<void> {
  await migrateDatabase(pool);
  const authMode = process.env.AUTH_MODE ?? (process.env.NODE_ENV === 'production' ? 'oidc' : 'development');
  if (authMode === 'development') {
    await seedDevelopmentData(pool);
  }
  if (authMode === 'oidc' && process.env.NODE_ENV !== 'production'
    && process.env.HOUSEHOLD_SETUP_CODE_GENERATED === 'true') {
    const household = await pool.query('SELECT 1 FROM household_members WHERE oidc_issuer IS NOT NULL LIMIT 1');
    if (!household.rowCount) {
      app.log.warn(
        { setupCode: process.env.HOUSEHOLD_SETUP_CODE },
        'Use this one-time code to create the first household owner.',
      );
    }
  }
  await app.listen({ host: '0.0.0.0', port: Number(process.env.PORT ?? 3001) });
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void app.close()
      .then(() => pool.end())
      .catch((error: unknown) => {
        app.log.error(error);
        process.exitCode = 1;
      });
  });
}

start().catch(async (error: unknown) => {
  app.log.error(error);
  await pool.end();
  process.exitCode = 1;
});
