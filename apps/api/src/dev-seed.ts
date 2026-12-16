import { run, transaction, type Db } from './db.js';

export function seedDevelopmentData(db: Db): void {
  transaction(db, () => {
    run(db, "INSERT OR IGNORE INTO households (id, name) VALUES ('household-demo', 'Our Household')");

    const members: Array<[string, string, string]> = [
      ['member-one', 'Alex', 'owner'],
      ['member-two', 'Sam', 'member'],
    ];
    for (const [id, name, role] of members) {
      run(
        db,
        `INSERT OR IGNORE INTO household_members (id, household_id, display_name, daily_calorie_target, role)
         VALUES (?, 'household-demo', ?, 2000, ?)`,
        id, name, role,
      );
    }

    const meals: Array<[string, string, string, number, number]> = [
      ['meal-eggs', 'Egg sandwiches', 'A quick, filling breakfast for busy mornings.', 2, 410],
      ['meal-tacos', 'Black bean tacos', 'Crispy tacos with black beans, avocado, and lime.', 4, 520],
      ['meal-soup', 'Tomato soup', 'A cozy tomato soup with crusty bread.', 4, 360],
    ];
    for (const [id, name, description, servings, calories] of meals) {
      run(
        db,
        `INSERT OR IGNORE INTO meals (id, household_id, name, description, servings, calories_per_serving)
         VALUES (?, 'household-demo', ?, ?, ?, ?)`,
        id, name, description, servings, calories,
      );
    }

    const ingredients: Array<[string, string, string, number, string]> = [
      ['ing-eggs-egg', 'meal-eggs', 'eggs', 4, 'each'],
      ['ing-eggs-bread', 'meal-eggs', 'bread', 4, 'slices'],
      ['ing-eggs-cheese', 'meal-eggs', 'cheddar', 2, 'slices'],
      ['ing-tacos-beans', 'meal-tacos', 'black beans', 2, 'cans'],
      ['ing-tacos-tortillas', 'meal-tacos', 'tortillas', 8, 'each'],
      ['ing-tacos-avocado', 'meal-tacos', 'avocado', 2, 'each'],
      ['ing-soup-tomatoes', 'meal-soup', 'crushed tomatoes', 2, 'cans'],
      ['ing-soup-bread', 'meal-soup', 'bread', 1, 'loaf'],
    ];
    for (const [id, mealId, name, quantity, unit] of ingredients) {
      run(
        db,
        `INSERT OR IGNORE INTO meal_ingredients (id, meal_id, name, normalized_name, quantity, unit)
         VALUES (?, ?, ?, ?, ?, ?)`,
        id, mealId, name, name, quantity, unit,
      );
    }
  });
}
