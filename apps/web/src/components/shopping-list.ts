import { html, type TemplateResult } from 'lit';
import { repeat } from 'lit/directives/repeat.js';
import { setShoppingChecked } from '../actions.js';
import type { ShoppingItem } from '../portal-models.js';
import { formatQuantity } from '../portal-view-helpers.js';

export function shoppingList(items: readonly ShoppingItem[], weekStart: string): TemplateResult {
  if (items.length === 0) return html`<p class="empty-list">Plan a meal to start your list.</p>`;
  const toggle = async (event: Event, item: ShoppingItem): Promise<void> => {
    const checkbox = event.currentTarget as HTMLInputElement;
    if (!await setShoppingChecked(weekStart, item, checkbox.checked)) checkbox.checked = !checkbox.checked;
  };
  return html`<ul class="shopping-list">${repeat(items, (item) => item.key, (item) => html`<li class=${item.checked ? 'checked' : ''}>
    <label class="shopping-item"><input type="checkbox" .checked=${item.checked} @change=${(event: Event) => void toggle(event, item)}><span class="checkmark"></span><span class="shopping-item-text"><strong>${item.name}${item.variant ? ` · ${item.variant}` : ''}</strong><small>${formatQuantity(item.quantity)} ${item.unit} <span>·</span> ${item.sources.join(', ')}</small></span></label>
  </li>`)}</ul>`;
}
