import type { HistoryEntry, Meal, PlanEntry, PortalData, PortalSession, ShoppingItem, Slot } from '../portal-models.js';
import { dateKey, escapeHtml } from '../portal-view-helpers.js';

const slots: Slot[] = ['breakfast', 'lunch', 'dinner'];
const slotLabels: Record<Slot, string> = { breakfast: 'Breakfast', lunch: 'Lunch', dinner: 'Dinner' };

export function caloriesForDate(data: PortalData, memberId: string, date: string): number {
  return data.entries
    .filter((entry) => entry.date === date)
    .reduce((sum, entry) => {
      const meal = data.meals.find((item) => item.id === entry.mealId);
      const portion = entry.portions.find((item) => item.memberId === memberId);
      return sum + (meal && portion ? meal.caloriesPerServing * portion.servings : 0);
    }, 0);
}

function renderEntry(data: PortalData, entry: PlanEntry): string {
  const meal = data.meals.find((item) => item.id === entry.mealId);
  if (!meal) return '';
  const photo = meal.photoUrl
    ? `<img src="${escapeHtml(meal.photoUrl)}" alt="" loading="lazy">`
    : '<span class="meal-placeholder" aria-hidden="true">✳</span>';
  return `<article class="meal-card">
    <div class="meal-image">${photo}<button class="copy-entry" data-id="${entry.id}" aria-label="Copy ${escapeHtml(meal.name)} to another day" title="Copy to another day">⧉</button><button class="remove-entry" data-id="${entry.id}" aria-label="Remove ${escapeHtml(meal.name)}">×</button></div>
    <div class="meal-card-body"><h4>${escapeHtml(meal.name)}</h4><p>${meal.caloriesPerServing} cal <span>·</span> ${entry.servings} servings</p>
    <div class="portion-summary">${entry.portions.map((portion) => {
      const member = data.household.members.find((item) => item.id === portion.memberId);
      return member ? `<span>${escapeHtml(member.displayName.slice(0, 1))} ${portion.servings}</span>` : '';
    }).join('')}</div></div>
  </article>`;
}

export function renderPlannerDay(
  data: PortalData,
  date: Date,
  todayKey: string,
  formatQuantity: (quantity: number) => string,
): string {
  const key = dateKey(date);
  const todays = data.entries.filter((entry) => entry.date === key);
  const today = key === todayKey;
  const monthShort = new Intl.DateTimeFormat(undefined, { month: 'short' }).format(date);
  const accessibleDate = new Intl.DateTimeFormat(undefined, {
    weekday: 'long', month: 'long', day: 'numeric', year: 'numeric',
  }).format(date);
  const calories = data.household.members.map((member) => {
    const total = caloriesForDate(data, member.id, key);
    return `<span title="${escapeHtml(member.displayName)}: ${total} calories"><b>${escapeHtml(member.displayName.slice(0, 1))}</b> ${total}</span>`;
  }).join('');
  return `<article class="day-column ${today ? 'is-today' : ''}">
    <header class="day-heading"><h2 class="day-name" aria-label="${escapeHtml(accessibleDate)}${today ? ', today' : ''}">${new Intl.DateTimeFormat(undefined, { weekday: 'short' }).format(date)}</h2><span class="day-number">${date.getDate()}</span>${today ? '<span class="today-dot" aria-hidden="true"></span>' : `<span class="month">${monthShort}</span>`}</header>
    <div class="day-meals">${slots.map((slot) => {
      const entries = todays.filter((entry) => entry.slot === slot);
      return `<section class="meal-slot"><h3>${slotLabels[slot]}</h3>${entries.map((entry) => renderEntry(data, entry)).join('')}<button class="slot-add" data-date="${key}" data-slot="${slot}" aria-label="Add ${slotLabels[slot].toLowerCase()}">＋</button></section>`;
    }).join('')}</div>
    <div class="day-calories"><span>Personal calories</span>${calories}</div>
  </article>`;
}

export function renderRecipeCard(
  meal: Meal,
  formatQuantity: (quantity: number) => string,
): string {
  const photo = meal.photoUrl
    ? `<img src="${escapeHtml(meal.photoUrl)}" alt="" loading="lazy">`
    : '<span aria-hidden="true">✳</span>';
  const ingredients = meal.ingredients.map((ingredient) => `
    <li>${formatQuantity(ingredient.quantity)} ${escapeHtml(ingredient.unit)} ${escapeHtml(ingredient.name)}${ingredient.variant ? `, ${escapeHtml(ingredient.variant)}` : ''}</li>`).join('');
  const steps = (meal.steps ?? []).map((step, index) => `<li><span>${index + 1}.</span> ${escapeHtml(step)}</li>`).join('');
  return `<article class="recipe-card" data-meal-id="${meal.id}">
    <div class="recipe-thumb">${photo}</div>
    <div class="recipe-card-content">
      <div class="recipe-card-title"><h3>${escapeHtml(meal.name)}</h3><div class="recipe-actions"><button type="button" class="recipe-action edit-recipe" data-meal-id="${meal.id}" aria-label="Edit ${escapeHtml(meal.name)}">Edit</button><button type="button" class="recipe-action archive-recipe" data-meal-id="${meal.id}" aria-label="Archive ${escapeHtml(meal.name)}">Archive</button></div></div>
      <p>${escapeHtml(meal.description || 'A household favorite.')}</p>
      <small>${meal.servings} servings <span>·</span> ${meal.caloriesPerServing} cal / serving</small>
      <div class="rating-summary"><span class="rating-value">${meal.averageRating === null ? 'No ratings yet' : `★ ${meal.averageRating} / 5`}</span> <span class="rating-count">(${meal.ratingCount})</span></div>
    </div>
    <details class="recipe-details">
      <summary>Ingredients &amp; directions</summary>
      <h4>Ingredients</h4><ul>${ingredients}</ul>
      ${steps ? `<h4>Directions</h4><ol>${steps}</ol>` : '<p class="recipe-no-steps">No directions added yet.</p>'}
      ${meal.sourceUrl ? `<a href="${escapeHtml(meal.sourceUrl)}" target="_blank" rel="noopener noreferrer">Original recipe ↗</a>` : ''}
    </details>
  </article>`;
}

export function renderHistoryEntry(
  entry: HistoryEntry,
  session: PortalSession | null,
  formatQuantity: (quantity: number) => string,
): string {
  const date = new Date(`${entry.date}T00:00:00`);
  const photo = entry.photoUrl
    ? `<img src="${escapeHtml(entry.photoUrl)}" alt="" loading="lazy">`
    : '<span aria-hidden="true">✳</span>';
  const ratings = entry.ratings.map((member) => {
    const canRate = session?.authMode !== 'oidc' || member.memberId === session.memberId;
    return `<div class="history-rating-row"><span>${escapeHtml(member.displayName)}</span><div class="history-rating-stars" role="radiogroup" aria-label="Rate ${escapeHtml(entry.mealName)} as ${escapeHtml(member.displayName)}">${[1, 2, 3, 4, 5].map((rating) => `<button type="button" role="radio" aria-checked="${rating === member.rating}" tabindex="${canRate && rating === (member.rating || 1) ? 0 : -1}" class="${rating <= member.rating ? 'selected' : ''}" data-plan-entry-id="${entry.id}" data-member-id="${member.memberId}" data-rating="${rating}" aria-label="${rating} star${rating === 1 ? '' : 's'}" ${canRate ? '' : 'disabled'}>${rating <= member.rating ? '★' : '☆'}</button>`).join('')}</div></div>`;
  }).join('');
  return `<article class="history-card">
    <div class="history-thumb">${photo}</div>
    <div class="history-card-content">
      <div class="history-card-heading"><div><p class="eyebrow">${escapeHtml(new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }).format(date))} · ${escapeHtml(slotLabels[entry.slot])}</p><h2>${escapeHtml(entry.mealName)}</h2></div><span class="history-rating">${entry.averageRating === null ? '☆ Not rated' : `★ ${entry.averageRating} / 5`} <small>(${entry.ratingCount})</small></span></div>
      <div class="history-portions">${entry.portions.map((portion) => `<span><b>${escapeHtml(portion.displayName)}</b> ${formatQuantity(portion.servings)} servings · ${portion.calories.toLocaleString()} cal</span>`).join('')}</div>
      <small class="history-total">${formatQuantity(entry.servings)} servings planned</small>
      <div class="history-ratings"><strong>Rate this meal</strong>${ratings}</div>
    </div>
  </article>`;
}

export function renderShoppingList(
  items: ShoppingItem[],
  formatQuantity: (quantity: number) => string,
): string {
  if (items.length === 0) return '<p class="empty-list">Plan a meal to start your list.</p>';
  return `<ul class="shopping-list">${items.map((item) => `<li class="${item.checked ? 'checked' : ''}">
    <label class="shopping-item"><input type="checkbox" data-item-name="${escapeHtml(item.name)}" data-item-variant="${escapeHtml(item.variant)}" data-item-unit="${escapeHtml(item.unit)}" ${item.checked ? 'checked' : ''}><span class="checkmark"></span><span class="shopping-item-text"><strong>${escapeHtml(item.name)}${item.variant ? ` · ${escapeHtml(item.variant)}` : ''}</strong><small>${formatQuantity(item.quantity)} ${escapeHtml(item.unit)} <span>·</span> ${item.sources.map(escapeHtml).join(', ')}</small></span></label>
  </li>`).join('')}</ul>`;
}
