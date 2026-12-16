import { html, type TemplateResult } from 'lit';
import { LightElement } from './light-element.js';
import { shoppingList } from './shopping-list.js';
import { loadError, loadingStatus } from './templates.js';
import { store } from '../portal-store.js';
import { ResourceController } from '../resource.js';

export class ShoppingPage extends LightElement {
  static override properties = { weekStart: { type: String, attribute: 'week-start' } };

  declare weekStart: string;

  constructor() {
    super();
    this.weekStart = store.currentWeekKey();
    new ResourceController(this, () => [store.shopping.get(this.weekStart)]);
  }

  protected override render(): TemplateResult {
    const resource = store.shopping.get(this.weekStart);
    const items = resource.data ?? [];
    return html`<section class="panel shopping-panel" id="shopping" aria-labelledby="shopping-heading">
      <div class="panel-heading"><div><p class="eyebrow">READY WHEN YOU ARE</p><h2 id="shopping-heading">Shopping list <span class="count-pill">${items.filter((item) => !item.checked).length} left</span></h2></div><span class="panel-icon" aria-hidden="true">↗</span></div>
      ${loadError([resource])}
      ${loadingStatus([resource])}
      ${resource.data ? shoppingList(items, this.weekStart) : ''}
    </section>`;
  }
}

customElements.define('shopping-page', ShoppingPage);
