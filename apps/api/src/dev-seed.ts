import type { Pool } from 'pg';

export async function seedDevelopmentData(pool: Pool): Promise<void> {
  await pool.query(`
    INSERT INTO households (id, name)
    VALUES ('household-demo', 'Our Household')
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO household_members (id, household_id, display_name, daily_calorie_target)
    VALUES
      ('member-one', 'household-demo', 'Alex', 2000),
      ('member-two', 'household-demo', 'Sam', 2000)
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO meals (id, household_id, name, description, photo_url, servings, calories_per_serving)
    VALUES
      ('meal-eggs', 'household-demo', 'Egg sandwiches', 'A quick, filling breakfast for busy mornings.', NULL, 2, 410),
      ('meal-tacos', 'household-demo', 'Black bean tacos', 'Crispy tacos with black beans, avocado, and lime.', NULL, 4, 520),
      ('meal-soup', 'household-demo', 'Tomato soup', 'A cozy tomato soup with crusty bread.', NULL, 4, 360)
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO meal_ingredients (id, meal_id, name, normalized_name, quantity, unit)
    VALUES
      ('ing-eggs-egg', 'meal-eggs', 'eggs', 'eggs', 4, 'each'),
      ('ing-eggs-bread', 'meal-eggs', 'bread', 'bread', 4, 'slices'),
      ('ing-eggs-cheese', 'meal-eggs', 'cheddar', 'cheddar', 2, 'slices'),
      ('ing-tacos-beans', 'meal-tacos', 'black beans', 'black beans', 2, 'cans'),
      ('ing-tacos-tortillas', 'meal-tacos', 'tortillas', 'tortillas', 8, 'each'),
      ('ing-tacos-avocado', 'meal-tacos', 'avocado', 'avocado', 2, 'each'),
      ('ing-soup-tomatoes', 'meal-soup', 'crushed tomatoes', 'crushed tomatoes', 2, 'cans'),
      ('ing-soup-bread', 'meal-soup', 'bread', 'bread', 1, 'loaf')
    ON CONFLICT (id) DO NOTHING;
  `);
}
