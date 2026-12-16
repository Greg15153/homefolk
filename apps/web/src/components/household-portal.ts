import { html, type PropertyValues, type TemplateResult } from 'lit';
import { LightElement } from './light-element.js';
import { store, StoreController } from '../portal-store.js';
import { defaultRoute, documentTitles, routeFromHash, type Route } from '../portal-router.js';
import './session-gate.js';
import './portal-nav.js';
import './portal-controls.js';
import './portal-toast.js';
import './confirm-dialog.js';
import './my-day-page.js';
import './meal-planner-page.js';
import './meal-history-page.js';
import './board-page.js';
import './chores-page.js';
import './workouts-page.js';
import './workout-history-page.js';
import './members-page.js';
import './profile-page.js';

export class HouseholdPortal extends LightElement {
  static override properties = { route: { state: true } };

  declare route: Route;
  private titledRoute: Route | null = null;

  constructor() {
    super();
    this.route = routeFromHash(window.location.hash, defaultRoute);
    new StoreController(this, ['session']);
  }

  override connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener('hashchange', this.handleHashChange);
    this.addEventListener('focusout', this.handleFocusOut);
    this.addEventListener('close', this.handleDialogClose, true);
    store.editingGuard = () => this.hasLocalEdits();
    store.start();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener('hashchange', this.handleHashChange);
    this.removeEventListener('focusout', this.handleFocusOut);
    this.removeEventListener('close', this.handleDialogClose, true);
  }

  protected override updated(changed: PropertyValues<this>): void {
    if (!store.authenticated) {
      this.titledRoute = null;
      return;
    }
    if (this.titledRoute === this.route && !changed.has('route')) return;
    this.titledRoute = this.route;
    document.title = documentTitles[this.route.section];
    void this.scrollToHashTarget();
  }

  protected override render(): TemplateResult {
    if (!store.authenticated) return html`<session-gate></session-gate>`;
    return html`
      <a class="skip-link" href="#main-content">Skip to main content</a>
      <portal-nav .route=${this.route}></portal-nav>
      <main class="page" id="main-content" tabindex="-1">${this.renderPage()}</main>
      <portal-controls></portal-controls>
      <portal-toast></portal-toast>
      <confirm-dialog></confirm-dialog>`;
  }

  private renderPage(): TemplateResult {
    switch (this.route.page) {
      case 'my-day': return html`<my-day-page></my-day-page>`;
      case 'history': return html`<meal-history-page></meal-history-page>`;
      case 'board': return html`<board-page></board-page>`;
      case 'chores': return html`<chores-page></chores-page>`;
      case 'workouts': return html`<workouts-page></workouts-page>`;
      case 'workout-history': return html`<workout-history-page></workout-history-page>`;
      case 'members': return html`<members-page></members-page>`;
      case 'profile': return html`<profile-page></profile-page>`;
      default: return html`<meal-planner-page></meal-planner-page>`;
    }
  }

  private readonly handleHashChange = (): void => {
    this.route = routeFromHash(window.location.hash, this.route);
  };

  private readonly handleFocusOut = (): void => store.flushIfIdle();

  private readonly handleDialogClose = (): void => store.flushIfIdle();

  private hasLocalEdits(): boolean {
    if ([...this.querySelectorAll<HTMLDialogElement>('dialog')].some((dialog) => dialog.open)) return true;
    const activeElement = document.activeElement;
    return this.contains(activeElement)
      && (activeElement instanceof HTMLInputElement
        || activeElement instanceof HTMLTextAreaElement
        || activeElement instanceof HTMLSelectElement);
  }

  private async scrollToHashTarget(): Promise<void> {
    await this.updateComplete;
    await new Promise((resolve) => window.setTimeout(resolve, 0));
    const target = window.location.hash;
    if (!target || target === '#history' || target === '#main-content') return;
    document.getElementById(target.slice(1))?.scrollIntoView({
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
      block: 'start',
    });
  }
}

customElements.define('household-portal', HouseholdPortal);
