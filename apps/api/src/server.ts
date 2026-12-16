import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createApi } from './api-app.js';
import { startBackupScheduler } from './backup.js';
import { loadConfig, shouldPrintSetupCodeHint } from './config.js';
import { closeDatabase, get, openDatabase } from './db.js';
import { seedDevelopmentData } from './dev-seed.js';
import { migrateDatabase } from './migrations.js';

const shutdownTimeoutMs = 10_000;

async function main(): Promise<void> {
  const config = loadConfig();
  if (config.databasePath !== ':memory:') mkdirSync(dirname(resolve(config.databasePath)), { recursive: true });

  const db = openDatabase(config.databasePath);
  migrateDatabase(db);
  if (config.authMode === 'development') seedDevelopmentData(db);

  const app = await createApi(db, {
    trustProxy: config.trustProxy,
    webDist: config.webDist,
    maintenance: true,
    reminders: { enabled: config.remindersEnabled },
  });

  if (config.authMode === 'local') {
    app.log.warn('Local household mode: anyone who can reach this server can sign in as any member. Do not expose it to the internet.');
  }

  const stopBackups = config.databasePath === ':memory:'
    ? () => undefined
    : startBackupScheduler({
      db,
      directory: config.backupDir,
      hourUtc: config.backupHourUtc,
      retentionDays: config.backupRetentionDays,
      log: app.log,
    });

  let shuttingDown = false;
  const shutdown = async (): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    const forceExit = setTimeout(() => process.exit(1), shutdownTimeoutMs);
    forceExit.unref();
    try {
      stopBackups();
      await app.close();
    } catch (error) {
      app.log.error(error);
      process.exitCode = 1;
    } finally {
      closeDatabase(db);
    }
  };
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => void shutdown());
  }

  try {
    if (shouldPrintSetupCodeHint()
      && !get(db, 'SELECT 1 AS found FROM household_members WHERE oidc_issuer IS NOT NULL LIMIT 1')) {
      app.log.warn(
        { setupCode: process.env.HOUSEHOLD_SETUP_CODE },
        'Use this one-time code to create the first household owner.',
      );
    }
    await app.listen({ host: config.host, port: config.port });
  } catch (error) {
    app.log.error(error);
    await shutdown();
    process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
