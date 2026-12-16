import { request } from './api-client.js';
import type { ShoppingItem, TaskStatus } from './portal-models.js';
import { errorMessage } from './portal-view-helpers.js';
import { planScopes, store, taskScopes } from './portal-store.js';

export async function setTaskStatus(id: string, status: TaskStatus): Promise<void> {
  try {
    await request(`/api/household/tasks/${encodeURIComponent(id)}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
  } catch (error) {
    store.toast(errorMessage(error, 'The task status could not be updated.'));
  }
  store.refresh(taskScopes);
}

/** Returns false when the change was rejected so the caller can revert the checkbox. */
export async function setShoppingChecked(weekStart: string, item: ShoppingItem, checked: boolean): Promise<boolean> {
  try {
    await request('/api/shopping-list/check', {
      method: 'PUT',
      body: JSON.stringify({ weekStart, name: item.name, variant: item.variant, unit: item.unit, checked }),
    });
    store.refresh(['shopping']);
    return true;
  } catch (error) {
    store.toast(errorMessage(error, 'Could not update the shopping list.'));
    return false;
  }
}

export async function completeWorkout(id: string): Promise<void> {
  try {
    await request(`/api/workout-routines/${encodeURIComponent(id)}/completions`, {
      method: 'POST',
      body: JSON.stringify({ date: store.todayKey() }),
    });
    store.refresh(['workouts']);
    store.toast('Workout completed and added to your history.');
  } catch (error) {
    store.toast(errorMessage(error, 'The workout could not be completed.'));
  }
}

export async function removePlanEntry(id: string): Promise<void> {
  try {
    await request(`/api/plan-entries/${encodeURIComponent(id)}`, { method: 'DELETE' });
    store.refresh(planScopes);
  } catch (error) {
    store.toast(errorMessage(error, 'Could not remove the meal.'));
  }
}
