import { html, type TemplateResult } from 'lit';
import { keyed } from 'lit/directives/keyed.js';
import { repeat } from 'lit/directives/repeat.js';
import { LightElement } from './light-element.js';
import { request } from '../api-client.js';
import type { Meal } from '../portal-models.js';
import { photoDataUrl } from '../portal-photo.js';
import { mealScopes, store } from '../portal-store.js';
import { errorMessage } from '../portal-view-helpers.js';

interface IngredientRow { id: number; quantity: string; unit: string; name: string; variant: string }
interface StepRow { id: number; text: string }

const units = ['each', 'g', 'kg', 'ml', 'L', 'tsp', 'tbsp', 'cup', 'oz', 'lb', 'clove', 'can', 'package', 'bunch', 'pinch', 'slice', 'to taste'];
const maxIngredients = 100;
const maxSteps = 50;
const storedPhotoPrefix = '/api/meals/';

export class RecipeDialog extends LightElement {
  static override properties = {
    meal: { state: true },
    generation: { state: true },
    ingredients: { state: true },
    steps: { state: true },
    error: { state: true },
    submitting: { state: true },
  };

  declare meal: Meal | null;
  declare generation: number;
  declare ingredients: IngredientRow[];
  declare steps: StepRow[];
  declare error: string;
  declare submitting: boolean;
  private nextRowId = 1;

  constructor() {
    super();
    this.meal = null;
    this.generation = 0;
    this.ingredients = [];
    this.steps = [];
    this.error = '';
    this.submitting = false;
  }

  async open(meal?: Meal): Promise<void> {
    this.meal = meal ?? null;
    this.ingredients = meal?.ingredients.length
      ? meal.ingredients.map((ingredient) => ({
        id: this.nextRowId++,
        quantity: String(ingredient.quantity),
        unit: ingredient.unit,
        name: ingredient.name,
        variant: ingredient.variant,
      }))
      : [this.blankIngredient()];
    this.steps = meal?.steps?.length ? meal.steps.map((text) => ({ id: this.nextRowId++, text })) : [this.blankStep()];
    this.error = '';
    this.generation++;
    await this.updateComplete;
    this.dialog?.showModal();
  }

  close(): void {
    this.dialog?.close();
  }

  private get dialog(): HTMLDialogElement | null {
    return this.querySelector('dialog');
  }

  private blankIngredient(): IngredientRow {
    return { id: this.nextRowId++, quantity: '', unit: '', name: '', variant: '' };
  }

  private blankStep(): StepRow {
    return { id: this.nextRowId++, text: '' };
  }

  protected override render(): TemplateResult {
    const meal = this.meal;
    const externalPhoto = meal?.photoUrl && !meal.photoUrl.startsWith(storedPhotoPrefix) && !meal.photoUrl.startsWith('data:')
      ? meal.photoUrl
      : '';
    return html`<dialog class="recipe-dialog" aria-labelledby="recipe-dialog-title">
      ${keyed(this.generation, html`<form class="recipe-form" @submit=${this.submit}>
        <div class="dialog-heading"><div><p class="eyebrow">SAVE IT FOR NEXT TIME</p><h2 id="recipe-dialog-title">${meal ? 'Edit recipe' : 'Add a recipe'}</h2></div><button type="button" class="icon-button close-recipe" aria-label="Close" @click=${() => this.close()}>×</button></div>
        <label>Name<input name="name" maxlength="120" required placeholder="e.g. Sunday tomato soup" .value=${meal?.name ?? ''}></label>
        <label>Description<textarea name="description" rows="2" maxlength="2000" placeholder="What makes this one a keeper?" .value=${meal?.description ?? ''}></textarea></label>
        <label>Photo<input name="photo" type="file" accept="image/*" capture="environment"><span class="form-hint">Take a photo or choose one from your device.</span></label>
        <label>Or paste a photo URL<input name="photoUrl" type="url" placeholder="https://…" .value=${externalPhoto}></label>
        <label>Recipe link <span>(optional)</span><input name="sourceUrl" type="url" maxlength="2048" placeholder="https://…" .value=${meal?.sourceUrl ?? ''}></label>
        <div class="form-row">
          <label>Recipe servings<input name="servings" type="number" min="0.5" max="100" step="0.5" .value=${String(meal?.servings ?? 2)} required></label>
          <label>Calories per serving<input name="caloriesPerServing" type="number" min="0" max="10000" .value=${String(meal?.caloriesPerServing ?? 400)} required></label>
        </div>
        <section class="recipe-editor-section">
          <div class="editor-section-heading"><div><strong>Ingredients</strong><span>Amounts scale with the planned servings.</span></div><button type="button" class="secondary add-ingredient" @click=${this.addIngredient}>＋ Add another ingredient</button></div>
          <div class="ingredient-list">${repeat(this.ingredients, (row) => row.id, (row) => html`<div class="ingredient-row">
            <label>Amount<input name="ingredient-quantity" type="number" min="0" max="10000" step="any" placeholder="1" .value=${row.quantity}></label>
            <label>Unit<input name="ingredient-unit" list="ingredient-units" maxlength="32" placeholder="can" .value=${row.unit}></label>
            <label class="ingredient-name">Ingredient<input name="ingredient-name" maxlength="120" placeholder="Tomatoes" .value=${row.name}></label>
            <label>Variation <span>(optional)</span><input name="ingredient-variant" maxlength="120" placeholder="chopped, whole…" .value=${row.variant}></label>
            <button type="button" class="row-remove" data-remove-ingredient aria-label="Remove ingredient" @click=${() => this.removeIngredient(row.id)}>×</button>
          </div>`)}</div>
          <datalist id="ingredient-units">${units.map((unit) => html`<option value=${unit}></option>`)}</datalist>
          <p class="form-hint">Use the same ingredient name and variation to combine items; e.g., tomatoes + chopped.</p>
        </section>
        <section class="recipe-editor-section">
          <div class="editor-section-heading"><div><strong>Directions</strong><span>Add the steps in the order you cook them.</span></div><button type="button" class="secondary add-step" @click=${this.addStep}>＋ Add a step</button></div>
          <div class="step-list">${repeat(this.steps, (row) => row.id, (row, index) => html`<div class="step-row"><span class="step-number">${index + 1}</span><textarea name="step" rows="2" maxlength="2000" placeholder="Describe this step…" .value=${row.text}></textarea><button type="button" class="row-remove" data-remove-step aria-label="Remove step" @click=${() => this.removeStep(row.id)}>×</button></div>`)}</div>
        </section>
        <p class="dialog-error" role="alert">${this.error}</p>
        <button class="primary submit-recipe" type="submit" ?disabled=${this.submitting}>${meal ? 'Save changes' : 'Save recipe'}</button>
      </form>`)}
    </dialog>`;
  }

  private readonly addIngredient = (): void => {
    if (this.ingredients.length >= maxIngredients) {
      store.toast(`A recipe can have up to ${maxIngredients} ingredients.`);
      return;
    }
    this.ingredients = [...this.ingredients, this.blankIngredient()];
  };

  private removeIngredient(id: number): void {
    const remaining = this.ingredients.filter((row) => row.id !== id);
    this.ingredients = remaining.length ? remaining : [this.blankIngredient()];
  }

  private readonly addStep = (): void => {
    if (this.steps.length >= maxSteps) {
      store.toast(`A recipe can have up to ${maxSteps} steps.`);
      return;
    }
    this.steps = [...this.steps, this.blankStep()];
  };

  private removeStep(id: number): void {
    this.steps = this.steps.filter((row) => row.id !== id);
  }

  private readonly submit = async (event: SubmitEvent): Promise<void> => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const formData = new FormData(form);
    const ingredients = [...form.querySelectorAll<HTMLElement>('.ingredient-row')]
      .map((row) => ({
        name: row.querySelector<HTMLInputElement>('[name="ingredient-name"]')!.value.trim(),
        variant: row.querySelector<HTMLInputElement>('[name="ingredient-variant"]')!.value.trim(),
        quantityText: row.querySelector<HTMLInputElement>('[name="ingredient-quantity"]')!.value,
        unit: row.querySelector<HTMLInputElement>('[name="ingredient-unit"]')!.value.trim(),
      }))
      .filter((ingredient) => ingredient.name || ingredient.variant || ingredient.quantityText || ingredient.unit);
    if (ingredients.length === 0 || ingredients.some((ingredient) =>
      !ingredient.name || !ingredient.unit || ingredient.quantityText === ''
      || !Number.isFinite(Number(ingredient.quantityText)) || Number(ingredient.quantityText) < 0)) {
      this.error = 'Add an ingredient name, amount, and unit to every ingredient row.';
      return;
    }

    this.submitting = true;
    this.error = '';
    const editing = this.meal;
    try {
      const photo = formData.get('photo');
      const typedUrl = String(formData.get('photoUrl') || '').trim();
      const storedPhoto = editing?.photoUrl?.startsWith(storedPhotoPrefix) ? editing.photoUrl : null;
      const photoUrl = photo instanceof File && photo.size > 0
        ? await photoDataUrl(photo)
        : typedUrl || storedPhoto || null;
      await request(editing ? `/api/meals/${encodeURIComponent(editing.id)}` : '/api/meals', {
        method: editing ? 'PUT' : 'POST',
        body: JSON.stringify({
          name: formData.get('name'),
          description: formData.get('description'),
          sourceUrl: String(formData.get('sourceUrl') || '').trim() || null,
          photoUrl,
          servings: Number(formData.get('servings')),
          caloriesPerServing: Number(formData.get('caloriesPerServing')),
          ingredients: ingredients.map((ingredient) => ({
            name: ingredient.name,
            variant: ingredient.variant,
            quantity: Number(ingredient.quantityText),
            unit: ingredient.unit,
          })),
          steps: formData.getAll('step').map((step) => String(step).trim()).filter(Boolean),
        }),
      });
      this.close();
      store.refresh(mealScopes);
      store.toast(editing ? 'Recipe changes saved.' : 'Recipe saved to your recipe box.');
    } catch (error) {
      this.error = errorMessage(error, 'The recipe could not be saved.');
    }
    this.submitting = false;
  };
}

customElements.define('recipe-dialog', RecipeDialog);
