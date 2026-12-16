import { html, nothing, type TemplateResult } from 'lit';
import { repeat } from 'lit/directives/repeat.js';
import { LightElement } from './light-element.js';
import { confirmAction } from './confirm-dialog.js';
import type { RecipeDialog } from './recipe-dialog.js';
import { loadError, loadingStatus, photoOrPlaceholder } from './templates.js';
import './recipe-dialog.js';
import { request } from '../api-client.js';
import type { Meal } from '../portal-models.js';
import { mealScopes, store } from '../portal-store.js';
import { ResourceController } from '../resource.js';
import { errorMessage, formatQuantity, safeHttpUrl } from '../portal-view-helpers.js';

export class RecipesPage extends LightElement {
  constructor() {
    super();
    new ResourceController(this, () => [store.meals]);
  }

  openRecipeDialog(meal?: Meal): void {
    void this.querySelector<RecipeDialog>('recipe-dialog')?.open(meal);
  }

  protected override render(): TemplateResult {
    const resource = store.meals;
    return html`<section class="recipe-library" id="recipes" aria-labelledby="recipe-library-heading">
      <div class="recipe-heading"><div><p class="eyebrow">YOUR RECIPE BOX</p><h2 id="recipe-library-heading">Meals to make again</h2></div><button type="button" class="secondary add-recipe" @click=${() => this.openRecipeDialog()}><span aria-hidden="true">＋</span> Add recipe</button></div>
      ${loadError([resource])}
      ${loadingStatus([resource])}
      <div class="recipe-grid">${repeat(resource.data ?? [], (meal) => meal.id, (meal) => this.renderCard(meal))}</div>
    </section>
    <recipe-dialog></recipe-dialog>`;
  }

  private renderCard(meal: Meal): TemplateResult {
    const sourceUrl = safeHttpUrl(meal.sourceUrl);
    return html`<article class="recipe-card" data-meal-id=${meal.id}>
      <div class="recipe-thumb">${photoOrPlaceholder(meal.photoUrl, html`<span aria-hidden="true">✳</span>`)}</div>
      <div class="recipe-card-content">
        <div class="recipe-card-title"><h3>${meal.name}</h3><div class="recipe-actions"><button type="button" class="recipe-action edit-recipe" aria-label="Edit ${meal.name}" @click=${() => this.openRecipeDialog(meal)}>Edit</button><button type="button" class="recipe-action archive-recipe" aria-label="Archive ${meal.name}" @click=${() => void this.archive(meal)}>Archive</button></div></div>
        <p>${meal.description || 'A household favorite.'}</p>
        <small>${meal.servings} servings <span>·</span> ${meal.caloriesPerServing} cal / serving</small>
        <div class="rating-summary"><span class="rating-value">${meal.averageRating === null ? 'No ratings yet' : `★ ${meal.averageRating} / 5`}</span> <span class="rating-count">(${meal.ratingCount})</span></div>
      </div>
      <details class="recipe-details">
        <summary>Ingredients &amp; directions</summary>
        <h4>Ingredients</h4>
        <ul>${meal.ingredients.map((ingredient) => html`<li>${formatQuantity(ingredient.quantity)} ${ingredient.unit} ${ingredient.name}${ingredient.variant ? `, ${ingredient.variant}` : ''}</li>`)}</ul>
        ${meal.steps?.length
          ? html`<h4>Directions</h4><ol>${meal.steps.map((step, index) => html`<li><span>${index + 1}.</span> ${step}</li>`)}</ol>`
          : html`<p class="recipe-no-steps">No directions added yet.</p>`}
        ${sourceUrl ? html`<a href=${sourceUrl} target="_blank" rel="noopener noreferrer">Original recipe ↗</a>` : nothing}
      </details>
    </article>`;
  }

  private async archive(meal: Meal): Promise<void> {
    const confirmed = await confirmAction({
      heading: `Archive "${meal.name}"?`,
      message: 'It will leave the recipe box, but past meal history will be kept.',
      confirmLabel: 'Archive recipe',
      danger: true,
    });
    if (!confirmed) return;
    try {
      await request(`/api/meals/${encodeURIComponent(meal.id)}`, { method: 'DELETE' });
      store.refresh(mealScopes);
      store.toast('Recipe archived. Planned meal history is preserved.');
    } catch (error) {
      store.toast(errorMessage(error, 'Recipe could not be archived.'));
    }
  }
}

customElements.define('recipes-page', RecipesPage);
