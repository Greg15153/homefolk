import { dirname, join, resolve } from 'node:path';

export type AuthMode = 'development' | 'oidc' | 'local';
export type TrustProxy = boolean | string[];

export interface AppConfig {
  production: boolean;
  authMode: AuthMode;
  trustProxy: TrustProxy;
  databasePath: string;
  backupDir: string;
  backupHourUtc: number;
  backupRetentionDays: number;
  webDist: string;
  remindersEnabled: boolean;
  host: string;
  port: number;
}

export function resolveAuthMode(env: NodeJS.ProcessEnv = process.env): AuthMode {
  const mode = env.AUTH_MODE || 'oidc';
  if (mode !== 'development' && mode !== 'oidc' && mode !== 'local') {
    throw new Error('AUTH_MODE must be "local", "oidc" or "development".');
  }
  if (mode === 'development' && env.NODE_ENV === 'production') {
    throw new Error('Development authentication cannot be enabled in production.');
  }
  return mode;
}

/** The generated setup code may only be echoed to the log in local, non-production runs. */
export function shouldPrintSetupCodeHint(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NODE_ENV !== 'production'
    && resolveAuthMode(env) === 'oidc'
    && env.HOUSEHOLD_SETUP_CODE_GENERATED === 'true'
    && Boolean(env.HOUSEHOLD_SETUP_CODE);
}

export function parseTrustProxy(value: string | undefined): TrustProxy {
  const trimmed = value?.trim() ?? '';
  if (trimmed === '' || trimmed.toLowerCase() === 'false') return false;
  if (trimmed.toLowerCase() === 'true') return true;
  return trimmed.split(',').map((entry) => entry.trim()).filter(Boolean);
}

function integerFromEnv(value: string | undefined, fallback: number, min: number, max: number, name: string): number {
  if (value === undefined || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}.`);
  }
  return parsed;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const databasePath = env.DATABASE_PATH || './data/household.db';
  return {
    production: env.NODE_ENV === 'production',
    authMode: resolveAuthMode(env),
    trustProxy: parseTrustProxy(env.TRUST_PROXY),
    databasePath,
    backupDir: env.BACKUP_DIR || join(databasePath === ':memory:' ? '.' : dirname(resolve(databasePath)), 'backups'),
    backupHourUtc: integerFromEnv(env.BACKUP_HOUR_UTC, 2, 0, 23, 'BACKUP_HOUR_UTC'),
    backupRetentionDays: integerFromEnv(env.BACKUP_RETENTION_DAYS, 14, 1, 3650, 'BACKUP_RETENTION_DAYS'),
    webDist: resolve(env.WEB_DIST || './public'),
    remindersEnabled: env.REMINDERS_ENABLED !== 'false',
    host: env.HOST || '0.0.0.0',
    port: integerFromEnv(env.PORT, 3001, 0, 65535, 'PORT'),
  };
}
