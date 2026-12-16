import { html, type TemplateResult } from 'lit';
import { repeat } from 'lit/directives/repeat.js';
import { LightElement } from './light-element.js';
import { photoOrPlaceholder } from './templates.js';
import { request } from '../api-client.js';
import type { HistoryEntry } from '../portal-models.js';
import { store, StoreController } from '../portal-store.js';
import { ResourceController } from '../resource.js';
import { errorMessage, formatQuantity, parseDateKey, slotLabels } from '../portal-view-helpers.js';

const entryDate = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });

export class MealHistoryPage extends LightElement {
  constructor() {
    super();
    new StoreController(this, ['session']);
    new ResourceController(this, () => [store.history]);
  }

  protected override render(): TemplateResult {
    const history = store.history;
    const entries = history.data ?? [];
    let message = '';
    if (history.error) message = history.error;
    else if (history.loading) message = 'Loading past meals…';
    else if (history.data && !entries.length) message = 'No past meals yet. Planned meals will show up here after their date.';
    return html`<section class="history-view" id="history" aria-labelledby="history-heading">
      <div class="history-heading"><div><p class="eyebrow">GOOD MEALS, REMEMBERED</p><h1 id="history-heading">From the table, <span>before.</span></h1><p class="subheading">Your past meal plans, saved so you can find favorites again.</p></div><a class="secondary back-to-planner" href="#planner">← Back to this week</a></div>
      <div class="history-list">${repeat(entries, (entry) => entry.id, (entry) => this.renderEntry(entry))}</div>
      <p class="history-message" role=${history.error ? 'alert' : 'status'} aria-live="polite">${message}</p>
      ${history.error && !history.loading ? html`<button type="button" class="secondary retry-history" @click=${() => void history.retry()}>Retry loading history</button>` : ''}
      ${history.cursor && !history.loading && !history.error ? html`<button type="button" class="secondary load-older" @click=${() => void history.loadMore()}>Load older meals</button>` : ''}
    </section>`;
  }

  private renderEntry(entry: HistoryEntry): TemplateResult {
    return html`<article class="history-card">
      <div class="history-thumb">${photoOrPlaceholder(entry.photoUrl, html`<span aria-hidden="true">✳</span>`)}</div>
      <div class="history-card-content">
        <div class="history-card-heading"><div><p class="eyebrow">${entryDate.format(parseDateKey(entry.date))} · ${slotLabels[entry.slot]}</p><h2>${entry.mealName}</h2></div><span class="history-rating">${entry.averageRating === null ? '☆ Not rated' : `★ ${entry.averageRating} / 5`} <small>(${entry.ratingCount})</small></span></div>
        <div class="history-portions">${entry.portions.map((portion) => html`<span><b>${portion.displayName}</b> ${formatQuantity(portion.servings)} servings · ${portion.calories.toLocaleString()} cal</span>`)}</div>
        <small class="history-total">${formatQuantity(entry.servings)} servings planned</small>
        <div class="history-ratings"><strong>Rate this meal</strong>${entry.ratings.map((member) => this.renderRatingRow(entry, member))}</div>
      </div>
    </article>`;
  }

  private renderRatingRow(entry: HistoryEntry, member: HistoryEntry['ratings'][number]): TemplateResult {
    const canRate = !store.hasAccounts || member.memberId === store.session?.memberId;
    return html`<div class="history-rating-row"><span>${member.displayName}</span><div class="history-rating-stars" role="radiogroup" aria-label="Rate ${entry.mealName} as ${member.displayName}" @keydown=${(event: KeyboardEvent) => this.handleKeydown(event, entry, member.memberId)}>${[1, 2, 3, 4, 5].map((rating) => html`<button type="button" role="radio" aria-checked=${rating === member.rating ? 'true' : 'false'} tabindex=${canRate && rating === (member.rating || 1) ? 0 : -1} class=${rating <= member.rating ? 'selected' : ''} aria-label="${rating} star${rating === 1 ? '' : 's'}" ?disabled=${!canRate} @click=${() => void this.rate(entry, member.memberId, rating)}>${rating <= member.rating ? '★' : '☆'}</button>`)}</div></div>`;
  }

  private handleKeydown(event: KeyboardEvent, entry: HistoryEntry, memberId: string): void {
    const target = event.target;
    if (!(target instanceof HTMLButtonElement) || target.getAttribute('role') !== 'radio') return;
    const radios = [...(event.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    const currentIndex = radios.indexOf(target);
    let nextIndex: number;
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        nextIndex = (currentIndex + 1) % radios.length;
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
        nextIndex = (currentIndex - 1 + radios.length) % radios.length;
        break;
      case 'Home':
        nextIndex = 0;
        break;
      case 'End':
        nextIndex = radios.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    const nextRadio = radios[nextIndex];
    if (!nextRadio) return;
    nextRadio.focus();
    void this.rate(entry, memberId, nextIndex + 1);
  }

  private async rate(entry: HistoryEntry, rowMemberId: string, rating: number): Promise<void> {
    const memberId = store.hasAccounts ? store.session?.memberId : rowMemberId;
    if (!memberId) return;
    try {
      await request(`/api/plan-entries/${encodeURIComponent(entry.id)}/ratings`, {
        method: 'PUT',
        body: JSON.stringify({ memberId, rating }),
      });
    } catch (error) {
      store.toast(errorMessage(error, 'The rating could not be saved.'));
      return;
    }
    store.history.update((entries) => entries.map((item) => {
      if (item.id !== entry.id) return item;
      const ratings = item.ratings.map((memberRating) => memberRating.memberId === memberId ? { ...memberRating, rating } : memberRating);
      const submitted = ratings.map((memberRating) => memberRating.rating).filter((value) => value > 0);
      return {
        ...item,
        ratings,
        ratingCount: submitted.length,
        averageRating: submitted.length
          ? Math.round((submitted.reduce((sum, value) => sum + value, 0) / submitted.length) * 10) / 10
          : null,
      };
    }));
    store.refresh(['meals']);
    store.toast('Rating saved.');
  }
}

customElements.define('meal-history-page', MealHistoryPage);
