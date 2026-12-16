import { html, type TemplateResult } from 'lit';
import { ifDefined } from 'lit/directives/if-defined.js';
import { LightElement } from './light-element.js';
import { store, StoreController } from '../portal-store.js';
import { ResourceController } from '../resource.js';
import { navGroup, type NavGroup, type Route } from '../portal-router.js';
import { errorMessage } from '../portal-view-helpers.js';

export class PortalNav extends LightElement {
  static override properties = { route: { attribute: false } };

  declare route: Route;

  constructor() {
    super();
    new StoreController(this, ['session']);
    new ResourceController(this, () => [store.members]);
  }

  protected override render(): TemplateResult {
    const { page, section } = this.route;
    const group = navGroup(page);
    const session = store.session;
    const members = store.members.data ?? [];
    const householdName = session?.householdName ?? '';
    return html`
      <header class="topbar">
        <a class="brand" href="#"><span class="brand-mark">h</span><span>homefolk</span></a>
        <nav class="main-nav" aria-label="Main navigation">
          ${this.mainLink(group, 'my-day', 'my-day', 'My Day', '#my-day')}
          ${this.mainLink(group, 'workouts', 'workouts', 'Workouts', '#workouts')}
          ${this.mainLink(group, 'household', 'household', 'Household', '#board', 'board')}
          ${this.mainLink(group, 'planner', 'planner', 'Meal planning', '#planner')}
        </nav>
        <div class="household" role="group" aria-label="Household: ${householdName}">
          <span class="household-icon" aria-hidden="true">⌂</span><span>${householdName}</span>
          <span class="avatar-stack" aria-hidden="true">${members.map((member) => html`<span title=${member.displayName}>${member.displayName.slice(0, 1)}</span>`)}</span>
        </div>
        <div class="account-actions">
          <a class="account-name profile-link" href="#profile" title="Edit your profile" aria-current=${ifDefined(page === 'profile' ? 'page' : undefined)}>${session?.displayName ?? ''}</a>
          <a class="secondary members-link" href="#members" aria-current=${ifDefined(page === 'members' ? 'page' : undefined)}>Members</a>
          ${store.isOidc ? html`<button type="button" class="secondary sign-out" @click=${this.signOut}>Sign out</button>` : ''}
          ${store.isLocal ? html`<button type="button" class="secondary sign-out switch-user" @click=${this.signOut}>Switch user</button>` : ''}
        </div>
      </header>
      ${group === 'planner' ? html`<nav class="subnav meal-subnav" aria-label="Meal planning">
        ${this.subLink(section, 'planner', 'planner', 'Weekly planner', '#planner')}
        ${this.subLink(section, 'planner', 'recipes', 'Recipes', '#recipes')}
        ${this.subLink(section, 'planner', 'shopping', 'Shopping list', '#shopping')}
        ${this.subLink(section, 'history', 'history', 'History', '#history')}
      </nav>` : ''}
      ${group === 'household' ? html`<nav class="subnav household-subnav" aria-label="Household">
        ${this.subLink(section, 'board', 'board', 'Board', '#board')}
        ${this.subLink(section, 'chores', 'chores', 'Chores', '#chores')}
      </nav>` : ''}
      ${group === 'workouts' ? html`<nav class="subnav workout-subnav" aria-label="Workouts">
        ${this.subLink(section, 'workouts', 'workouts', 'Workout plans', '#workouts')}
        ${this.subLink(section, 'workout-history', 'workout-history', 'History', '#workout-history')}
      </nav>` : ''}`;
  }

  private mainLink(current: NavGroup | null, group: NavGroup, dataPage: string, label: string, href: string, dataSection?: string): TemplateResult {
    const active = current === group;
    return html`<a class=${active ? 'active' : ''} aria-current=${ifDefined(active ? 'page' : undefined)} data-page=${dataPage} data-section=${ifDefined(dataSection)} href=${href}>${label}</a>`;
  }

  private subLink(current: string, page: string, section: string, label: string, href: string): TemplateResult {
    const active = current === section;
    return html`<a class=${active ? 'active' : ''} aria-current=${ifDefined(active ? 'page' : undefined)} data-page=${page} data-section=${section} href=${href}>${label}</a>`;
  }

  private readonly signOut = async (): Promise<void> => {
    try {
      await store.signOut();
    } catch (error) {
      store.toast(errorMessage(error, 'Could not sign out.'));
    }
  };
}

customElements.define('portal-nav', PortalNav);
