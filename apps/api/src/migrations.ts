import { get, transaction, type Db } from './db.js';

const now = "(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))";

// Never edit an existing migration; append a new one to the end of the list.
const migrations: readonly string[] = [
  `
CREATE TABLE households (
  id text PRIMARY KEY,
  name text NOT NULL,
  time_zone text NOT NULL DEFAULT 'UTC'
);

CREATE TABLE household_members (
  id text PRIMARY KEY,
  household_id text NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  display_name text NOT NULL,
  daily_calorie_target integer NOT NULL CHECK (daily_calorie_target > 0),
  email text,
  oidc_issuer text,
  oidc_subject text,
  role text NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'member')),
  created_at text NOT NULL DEFAULT ${now}
);

CREATE UNIQUE INDEX household_members_oidc_identity_idx
  ON household_members (oidc_issuer, oidc_subject)
  WHERE oidc_issuer IS NOT NULL AND oidc_subject IS NOT NULL;
CREATE INDEX household_members_household_idx
  ON household_members (household_id, display_name);

CREATE TABLE portal_sessions (
  token_hash text PRIMARY KEY,
  member_id text NOT NULL REFERENCES household_members(id) ON DELETE CASCADE,
  csrf_token text NOT NULL,
  expires_at text NOT NULL,
  created_at text NOT NULL DEFAULT ${now}
);
CREATE INDEX portal_sessions_expiry_idx ON portal_sessions (expires_at);
CREATE INDEX portal_sessions_member_idx ON portal_sessions (member_id);

CREATE TABLE oidc_login_attempts (
  state_hash text PRIMARY KEY,
  nonce text NOT NULL,
  code_verifier text NOT NULL,
  invite_token_hash text,
  expires_at text NOT NULL
);
CREATE INDEX oidc_login_attempts_expiry_idx ON oidc_login_attempts (expires_at);

CREATE TABLE household_invitations (
  id text PRIMARY KEY,
  token_hash text NOT NULL UNIQUE,
  household_id text NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  created_by_member_id text REFERENCES household_members(id) ON DELETE SET NULL,
  email text,
  expires_at text NOT NULL,
  accepted_at text,
  created_at text NOT NULL DEFAULT ${now}
);
CREATE INDEX household_invitations_household_idx
  ON household_invitations (household_id, expires_at)
  WHERE accepted_at IS NULL;

CREATE TABLE oidc_pending_setups (
  token_hash text PRIMARY KEY,
  oidc_issuer text NOT NULL,
  oidc_subject text NOT NULL,
  email text NOT NULL,
  display_name text NOT NULL,
  expires_at text NOT NULL,
  created_at text NOT NULL DEFAULT ${now},
  UNIQUE (oidc_issuer, oidc_subject)
);
CREATE INDEX oidc_pending_setups_expiry_idx ON oidc_pending_setups (expires_at);

CREATE TABLE meals (
  id text PRIMARY KEY,
  household_id text NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  photo_url text,
  photo_blob blob,
  photo_mime text CHECK (photo_mime IS NULL OR photo_mime IN ('image/jpeg', 'image/png', 'image/webp')),
  photo_updated_at text,
  source_url text,
  servings real NOT NULL CHECK (servings > 0),
  calories_per_serving integer NOT NULL CHECK (calories_per_serving >= 0),
  archived_at text,
  created_at text NOT NULL DEFAULT ${now},
  CHECK (photo_blob IS NULL OR photo_url IS NULL),
  CHECK ((photo_blob IS NULL) = (photo_mime IS NULL))
);
CREATE INDEX meals_household_idx ON meals (household_id, name) WHERE archived_at IS NULL;

CREATE TABLE meal_ingredients (
  id text PRIMARY KEY,
  meal_id text NOT NULL REFERENCES meals(id) ON DELETE CASCADE,
  name text NOT NULL,
  variant text NOT NULL DEFAULT '',
  normalized_name text NOT NULL,
  quantity real NOT NULL CHECK (quantity >= 0),
  unit text NOT NULL
);
CREATE INDEX meal_ingredients_meal_idx ON meal_ingredients (meal_id);

CREATE TABLE meal_steps (
  meal_id text NOT NULL REFERENCES meals(id) ON DELETE CASCADE,
  position integer NOT NULL CHECK (position > 0),
  instruction text NOT NULL,
  PRIMARY KEY (meal_id, position)
);

CREATE TABLE plan_entries (
  id text PRIMARY KEY,
  household_id text NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  meal_id text NOT NULL REFERENCES meals(id) ON DELETE CASCADE,
  scheduled_date text NOT NULL CHECK (date(scheduled_date) = scheduled_date),
  meal_slot text NOT NULL CHECK (meal_slot IN ('breakfast', 'lunch', 'dinner')),
  servings real NOT NULL CHECK (servings > 0),
  meal_name_snapshot text,
  calories_per_serving_snapshot integer,
  created_at text NOT NULL DEFAULT ${now}
);
CREATE INDEX plan_entries_household_date_idx ON plan_entries (household_id, scheduled_date, id);
CREATE INDEX plan_entries_meal_idx ON plan_entries (meal_id);

CREATE TABLE plan_entry_ratings (
  plan_entry_id text NOT NULL REFERENCES plan_entries(id) ON DELETE CASCADE,
  member_id text NOT NULL REFERENCES household_members(id) ON DELETE CASCADE,
  rating integer NOT NULL CHECK (rating BETWEEN 1 AND 5),
  updated_at text NOT NULL DEFAULT ${now},
  PRIMARY KEY (plan_entry_id, member_id)
);
CREATE INDEX plan_entry_ratings_member_idx ON plan_entry_ratings (member_id);

CREATE TABLE plan_portions (
  plan_entry_id text NOT NULL REFERENCES plan_entries(id) ON DELETE CASCADE,
  member_id text NOT NULL REFERENCES household_members(id) ON DELETE CASCADE,
  servings real NOT NULL CHECK (servings >= 0),
  PRIMARY KEY (plan_entry_id, member_id)
);
CREATE INDEX plan_portions_member_idx ON plan_portions (member_id);

CREATE TABLE shopping_list_checks (
  household_id text NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  week_start text NOT NULL CHECK (date(week_start) = week_start),
  normalized_name text NOT NULL,
  unit text NOT NULL,
  checked integer NOT NULL DEFAULT 0 CHECK (checked IN (0, 1)),
  PRIMARY KEY (household_id, week_start, normalized_name, unit)
);

CREATE TABLE household_chores (
  id text PRIMARY KEY,
  household_id text NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  cadence text NOT NULL CHECK (cadence IN ('daily', 'weekly')),
  weekday integer,
  next_due_date text NOT NULL CHECK (date(next_due_date) = next_due_date),
  created_by_member_id text REFERENCES household_members(id) ON DELETE SET NULL,
  assigned_to_member_id text REFERENCES household_members(id) ON DELETE SET NULL,
  is_active integer NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at text NOT NULL DEFAULT ${now},
  updated_at text NOT NULL DEFAULT ${now},
  CHECK (
    (cadence = 'daily' AND weekday IS NULL)
    OR (cadence = 'weekly' AND weekday BETWEEN 0 AND 6)
  )
);
CREATE INDEX household_chores_household_idx ON household_chores (household_id);

CREATE TABLE household_tasks (
  id text PRIMARY KEY,
  household_id text NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  due_date text CHECK (due_date IS NULL OR date(due_date) = due_date),
  status text NOT NULL DEFAULT 'todo' CHECK (status IN ('todo', 'in_progress', 'done')),
  created_by_member_id text REFERENCES household_members(id) ON DELETE SET NULL,
  assigned_to_member_id text REFERENCES household_members(id) ON DELETE SET NULL,
  chore_id text REFERENCES household_chores(id) ON DELETE SET NULL,
  archived_at text,
  created_at text NOT NULL DEFAULT ${now},
  updated_at text NOT NULL DEFAULT ${now}
);
CREATE UNIQUE INDEX household_tasks_chore_due_idx
  ON household_tasks (chore_id, due_date)
  WHERE chore_id IS NOT NULL;
CREATE INDEX household_tasks_household_idx
  ON household_tasks (household_id)
  WHERE archived_at IS NULL;
CREATE INDEX household_tasks_archived_idx
  ON household_tasks (household_id, archived_at DESC)
  WHERE archived_at IS NOT NULL;

CREATE TABLE workout_routines (
  id text PRIMARY KEY,
  household_id text NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  member_id text NOT NULL REFERENCES household_members(id) ON DELETE CASCADE,
  name text NOT NULL,
  schedule_days text NOT NULL
    CHECK (json_valid(schedule_days) AND json_type(schedule_days) = 'array'
      AND json_array_length(schedule_days) BETWEEN 1 AND 7),
  weight_unit text NOT NULL DEFAULT 'lb' CHECK (weight_unit IN ('lb', 'kg')),
  is_active integer NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at text NOT NULL DEFAULT ${now},
  updated_at text NOT NULL DEFAULT ${now}
);
CREATE INDEX workout_routines_member_idx
  ON workout_routines (household_id, member_id, is_active);

-- CHECK constraints cannot contain subqueries, so the element range is enforced by triggers.
CREATE TRIGGER workout_routines_schedule_days_insert
BEFORE INSERT ON workout_routines
WHEN EXISTS (
  SELECT 1 FROM json_each(NEW.schedule_days)
  WHERE type <> 'integer' OR value NOT BETWEEN 0 AND 6
)
BEGIN
  SELECT RAISE(ABORT, 'schedule_days must contain integers between 0 and 6');
END;
CREATE TRIGGER workout_routines_schedule_days_update
BEFORE UPDATE OF schedule_days ON workout_routines
WHEN EXISTS (
  SELECT 1 FROM json_each(NEW.schedule_days)
  WHERE type <> 'integer' OR value NOT BETWEEN 0 AND 6
)
BEGIN
  SELECT RAISE(ABORT, 'schedule_days must contain integers between 0 and 6');
END;

CREATE TABLE workout_exercises (
  id text PRIMARY KEY,
  routine_id text NOT NULL REFERENCES workout_routines(id) ON DELETE CASCADE,
  position integer NOT NULL CHECK (position > 0),
  name text NOT NULL,
  sets integer NOT NULL CHECK (sets > 0),
  reps integer NOT NULL CHECK (reps > 0),
  weight real NOT NULL CHECK (weight >= 0),
  focus_tags text NOT NULL DEFAULT '[]'
    CHECK (json_valid(focus_tags) AND json_type(focus_tags) = 'array'),
  UNIQUE (routine_id, position)
);

CREATE TABLE workout_completions (
  id text PRIMARY KEY,
  household_id text NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  routine_id text REFERENCES workout_routines(id) ON DELETE SET NULL,
  member_id text REFERENCES household_members(id) ON DELETE SET NULL,
  member_name_snapshot text NOT NULL,
  routine_name_snapshot text NOT NULL,
  scheduled_date text NOT NULL CHECK (date(scheduled_date) = scheduled_date),
  completed_at text NOT NULL DEFAULT ${now},
  exercises_snapshot text NOT NULL CHECK (json_valid(exercises_snapshot)),
  UNIQUE (household_id, routine_id, scheduled_date)
);
CREATE INDEX workout_completions_history_idx
  ON workout_completions (household_id, scheduled_date DESC, id DESC);
CREATE INDEX workout_completions_member_idx
  ON workout_completions (member_id, scheduled_date DESC, id DESC);
`,
  `
ALTER TABLE household_members
  ADD COLUMN default_weight_unit text NOT NULL DEFAULT 'lb' CHECK (default_weight_unit IN ('lb', 'kg'));
`,
  `
CREATE TABLE app_settings (
  key text PRIMARY KEY,
  value text NOT NULL
);

CREATE TABLE push_subscriptions (
  id text PRIMARY KEY,
  member_id text NOT NULL REFERENCES household_members(id) ON DELETE CASCADE,
  endpoint text NOT NULL UNIQUE,
  p256dh text NOT NULL,
  auth text NOT NULL,
  label text NOT NULL DEFAULT '',
  created_at text NOT NULL DEFAULT ${now},
  last_success_at text
);
CREATE INDEX push_subscriptions_member_idx ON push_subscriptions (member_id, created_at DESC);

CREATE TABLE reminder_settings (
  member_id text PRIMARY KEY REFERENCES household_members(id) ON DELETE CASCADE,
  enabled integer NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  paused_until text,
  updated_at text NOT NULL DEFAULT ${now}
);

CREATE TABLE reminder_rules (
  member_id text NOT NULL REFERENCES household_members(id) ON DELETE CASCADE,
  type text NOT NULL CHECK (type IN ('tasks', 'chores', 'workouts', 'meals')),
  enabled integer NOT NULL CHECK (enabled IN (0, 1)),
  time_of_day text NOT NULL CHECK (time_of_day GLOB '[0-2][0-9]:[0-5][0-9]'),
  days_mask integer NOT NULL CHECK (days_mask BETWEEN 1 AND 127),
  PRIMARY KEY (member_id, type)
);

CREATE TABLE reminder_log (
  member_id text NOT NULL REFERENCES household_members(id) ON DELETE CASCADE,
  type text NOT NULL CHECK (type IN ('tasks', 'chores', 'workouts', 'meals')),
  local_date text NOT NULL,
  sent_at text NOT NULL DEFAULT ${now},
  PRIMARY KEY (member_id, type, local_date)
);
CREATE INDEX reminder_log_sent_idx ON reminder_log (sent_at);
`,
];

export const latestSchemaVersion = migrations.length;

export function schemaVersion(db: Db): number {
  return Number(get<{ user_version: number }>(db, 'PRAGMA user_version')?.user_version ?? 0);
}

export function migrateDatabase(db: Db): void {
  transaction(db, () => {
    const current = schemaVersion(db);
    if (current > latestSchemaVersion) {
      throw new Error(
        `Database schema version ${current} is newer than this application supports (${latestSchemaVersion}).`,
      );
    }
    for (let version = current + 1; version <= latestSchemaVersion; version += 1) {
      db.exec(migrations[version - 1]!);
      db.exec(`PRAGMA user_version = ${version}`);
    }
  });
}
