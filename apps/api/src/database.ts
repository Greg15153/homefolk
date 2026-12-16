import type { Pool } from 'pg';
import { schema } from './schema.js';

const migrations = [
  {
    version: 1,
    sql: schema,
  },
  {
    version: 2,
    sql: `
      ALTER TABLE households
        ADD COLUMN IF NOT EXISTS time_zone text NOT NULL DEFAULT 'UTC';
      ALTER TABLE household_members
        ADD COLUMN IF NOT EXISTS email text,
        ADD COLUMN IF NOT EXISTS oidc_issuer text,
        ADD COLUMN IF NOT EXISTS oidc_subject text,
        ADD COLUMN IF NOT EXISTS role text NOT NULL DEFAULT 'member';
      ALTER TABLE household_members
        DROP CONSTRAINT IF EXISTS household_members_household_id_display_name_key;
      ALTER TABLE household_members
        DROP CONSTRAINT IF EXISTS household_members_role_check;
      ALTER TABLE household_members
        ADD CONSTRAINT household_members_role_check CHECK (role IN ('owner', 'member'));
      CREATE UNIQUE INDEX IF NOT EXISTS household_members_oidc_identity_idx
        ON household_members (oidc_issuer, oidc_subject)
        WHERE oidc_issuer IS NOT NULL AND oidc_subject IS NOT NULL;
      CREATE TABLE IF NOT EXISTS portal_sessions (
        token_hash text PRIMARY KEY,
        member_id text NOT NULL REFERENCES household_members(id) ON DELETE CASCADE,
        csrf_token text NOT NULL,
        expires_at timestamptz NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS portal_sessions_expiry_idx
        ON portal_sessions (expires_at);
      CREATE TABLE IF NOT EXISTS oidc_login_attempts (
        state_hash text PRIMARY KEY,
        nonce text NOT NULL,
        code_verifier text NOT NULL,
        invite_token_hash text,
        expires_at timestamptz NOT NULL
      );
      CREATE TABLE IF NOT EXISTS household_invitations (
        token_hash text PRIMARY KEY,
        household_id text NOT NULL REFERENCES households(id) ON DELETE CASCADE,
        created_by_member_id text REFERENCES household_members(id) ON DELETE SET NULL,
        email text,
        expires_at timestamptz NOT NULL,
        accepted_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS household_invitations_household_idx
        ON household_invitations (household_id, expires_at)
        WHERE accepted_at IS NULL;
    `,
  },
  {
    version: 3,
    sql: `
      CREATE TABLE IF NOT EXISTS oidc_pending_setups (
        token_hash text PRIMARY KEY,
        oidc_issuer text NOT NULL,
        oidc_subject text NOT NULL,
        email text NOT NULL,
        display_name text NOT NULL,
        expires_at timestamptz NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (oidc_issuer, oidc_subject)
      );
      CREATE INDEX IF NOT EXISTS oidc_pending_setups_expiry_idx
        ON oidc_pending_setups (expires_at);
    `,
  },
];

export async function migrateDatabase(pool: Pool): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(812337219)');
    await client.query(`
      CREATE TABLE IF NOT EXISTS portal_schema_migrations (
        version integer PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    for (const migration of migrations) {
      const applied = await client.query(
        'SELECT 1 FROM portal_schema_migrations WHERE version = $1',
        [migration.version],
      );
      if (applied.rowCount) continue;

      await client.query(migration.sql);
      await client.query(
        'INSERT INTO portal_schema_migrations (version) VALUES ($1)',
        [migration.version],
      );
    }

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
