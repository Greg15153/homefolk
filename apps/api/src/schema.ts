export const schema = `
CREATE TABLE IF NOT EXISTS households (
  id text PRIMARY KEY,
  name text NOT NULL
);

CREATE TABLE IF NOT EXISTS household_members (
  id text PRIMARY KEY,
  household_id text NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  display_name text NOT NULL,
  daily_calorie_target integer NOT NULL CHECK (daily_calorie_target > 0),
  UNIQUE (household_id, display_name)
);

CREATE TABLE IF NOT EXISTS meals (
  id text PRIMARY KEY,
  household_id text NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  photo_url text,
  source_url text,
  servings numeric NOT NULL CHECK (servings > 0),
  calories_per_serving integer NOT NULL CHECK (calories_per_serving >= 0),
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE meals ADD COLUMN IF NOT EXISTS archived_at timestamptz;

CREATE TABLE IF NOT EXISTS meal_ingredients (
  id text PRIMARY KEY,
  meal_id text NOT NULL REFERENCES meals(id) ON DELETE CASCADE,
  name text NOT NULL,
  variant text NOT NULL DEFAULT '',
  normalized_name text NOT NULL,
  quantity numeric NOT NULL CHECK (quantity >= 0),
  unit text NOT NULL
);

ALTER TABLE meals ADD COLUMN IF NOT EXISTS source_url text;
ALTER TABLE meal_ingredients ADD COLUMN IF NOT EXISTS variant text NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS meal_steps (
  meal_id text NOT NULL REFERENCES meals(id) ON DELETE CASCADE,
  position integer NOT NULL CHECK (position > 0),
  instruction text NOT NULL,
  PRIMARY KEY (meal_id, position)
);

CREATE TABLE IF NOT EXISTS meal_ratings (
  meal_id text NOT NULL REFERENCES meals(id) ON DELETE CASCADE,
  member_id text NOT NULL REFERENCES household_members(id) ON DELETE CASCADE,
  rating smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (meal_id, member_id)
);

CREATE TABLE IF NOT EXISTS plan_entries (
  id text PRIMARY KEY,
  household_id text NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  meal_id text NOT NULL REFERENCES meals(id) ON DELETE CASCADE,
  scheduled_date date NOT NULL,
  meal_slot text NOT NULL CHECK (meal_slot IN ('breakfast', 'lunch', 'dinner')),
  servings numeric NOT NULL CHECK (servings > 0),
  meal_name_snapshot text,
  calories_per_serving_snapshot integer,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE plan_entries ADD COLUMN IF NOT EXISTS meal_name_snapshot text;
ALTER TABLE plan_entries ADD COLUMN IF NOT EXISTS calories_per_serving_snapshot integer;

CREATE TABLE IF NOT EXISTS plan_entry_ratings (
  plan_entry_id text NOT NULL REFERENCES plan_entries(id) ON DELETE CASCADE,
  member_id text NOT NULL REFERENCES household_members(id) ON DELETE CASCADE,
  rating smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (plan_entry_id, member_id)
);

CREATE TABLE IF NOT EXISTS plan_portions (
  plan_entry_id text NOT NULL REFERENCES plan_entries(id) ON DELETE CASCADE,
  member_id text NOT NULL REFERENCES household_members(id) ON DELETE CASCADE,
  servings numeric NOT NULL CHECK (servings >= 0),
  PRIMARY KEY (plan_entry_id, member_id)
);

CREATE TABLE IF NOT EXISTS shopping_list_checks (
  household_id text NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  week_start date NOT NULL,
  normalized_name text NOT NULL,
  unit text NOT NULL,
  checked boolean NOT NULL DEFAULT false,
  PRIMARY KEY (household_id, week_start, normalized_name, unit)
);

CREATE TABLE IF NOT EXISTS household_chores (
  id text PRIMARY KEY,
  household_id text NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  cadence text NOT NULL CHECK (cadence IN ('daily', 'weekly')),
  weekday smallint,
  next_due_date date NOT NULL,
  created_by_member_id text REFERENCES household_members(id) ON DELETE SET NULL,
  assigned_to_member_id text REFERENCES household_members(id) ON DELETE SET NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (cadence = 'daily' AND weekday IS NULL)
    OR (cadence = 'weekly' AND weekday BETWEEN 0 AND 6)
  )
);

CREATE TABLE IF NOT EXISTS household_tasks (
  id text PRIMARY KEY,
  household_id text NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  due_date date,
  status text NOT NULL DEFAULT 'todo' CHECK (status IN ('todo', 'in_progress', 'done')),
  created_by_member_id text REFERENCES household_members(id) ON DELETE SET NULL,
  assigned_to_member_id text REFERENCES household_members(id) ON DELETE SET NULL,
  chore_id text REFERENCES household_chores(id) ON DELETE SET NULL,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE household_tasks ADD COLUMN IF NOT EXISTS created_by_member_id text REFERENCES household_members(id) ON DELETE SET NULL;
ALTER TABLE household_tasks ADD COLUMN IF NOT EXISTS assigned_to_member_id text REFERENCES household_members(id) ON DELETE SET NULL;
ALTER TABLE household_tasks ADD COLUMN IF NOT EXISTS chore_id text REFERENCES household_chores(id) ON DELETE SET NULL;
ALTER TABLE household_tasks ADD COLUMN IF NOT EXISTS archived_at timestamptz;

CREATE UNIQUE INDEX IF NOT EXISTS household_tasks_chore_due_idx
  ON household_tasks (chore_id, due_date)
  WHERE chore_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS household_tasks_archived_idx
  ON household_tasks (household_id, archived_at DESC)
  WHERE archived_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS workout_routines (
  id text PRIMARY KEY,
  household_id text NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  member_id text NOT NULL REFERENCES household_members(id) ON DELETE CASCADE,
  name text NOT NULL,
  schedule_days smallint[] NOT NULL
    CHECK (cardinality(schedule_days) BETWEEN 1 AND 7
      AND schedule_days <@ ARRAY[0, 1, 2, 3, 4, 5, 6]::smallint[]),
  weight_unit text NOT NULL DEFAULT 'lb' CHECK (weight_unit IN ('lb', 'kg')),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS workout_routines_member_idx
  ON workout_routines (household_id, member_id, is_active);

CREATE TABLE IF NOT EXISTS workout_exercises (
  id text PRIMARY KEY,
  routine_id text NOT NULL REFERENCES workout_routines(id) ON DELETE CASCADE,
  position integer NOT NULL CHECK (position > 0),
  name text NOT NULL,
  sets integer NOT NULL CHECK (sets > 0),
  reps integer NOT NULL CHECK (reps > 0),
  weight numeric NOT NULL CHECK (weight >= 0),
  focus_tags text[] NOT NULL DEFAULT '{}',
  UNIQUE (routine_id, position)
);

CREATE TABLE IF NOT EXISTS workout_completions (
  id text PRIMARY KEY,
  household_id text NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  routine_id text REFERENCES workout_routines(id) ON DELETE SET NULL,
  member_id text REFERENCES household_members(id) ON DELETE SET NULL,
  member_name_snapshot text NOT NULL,
  routine_name_snapshot text NOT NULL,
  scheduled_date date NOT NULL,
  completed_at timestamptz NOT NULL DEFAULT now(),
  exercises_snapshot jsonb NOT NULL,
  UNIQUE (household_id, routine_id, scheduled_date)
);

CREATE INDEX IF NOT EXISTS workout_completions_history_idx
  ON workout_completions (household_id, scheduled_date DESC, id DESC);

`;
