import { html, nothing, type TemplateResult } from 'lit';
import { repeat } from 'lit/directives/repeat.js';
import { LightElement } from './light-element.js';
import { loadError, loadingStatus, resourcesReady } from './templates.js';
import { confirmAction } from './confirm-dialog.js';
import { request } from '../api-client.js';
import type { Invitation, Member, MemberRole } from '../portal-models.js';
import { store, StoreController } from '../portal-store.js';
import { ResourceController } from '../resource.js';
import { errorMessage, memberInitials } from '../portal-view-helpers.js';

const timeZones = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
const expiryDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

export class MembersPage extends LightElement {
  static override properties = {
    inviteUrl: { state: true },
    inviting: { state: true },
    savingSettings: { state: true },
    settingsError: { state: true },
    addingMember: { state: true },
    addMemberError: { state: true },
  };

  declare inviteUrl: string;
  declare inviting: boolean;
  declare savingSettings: boolean;
  declare settingsError: string;
  declare addingMember: boolean;
  declare addMemberError: string;

  constructor() {
    super();
    this.inviteUrl = '';
    this.inviting = false;
    this.savingSettings = false;
    this.settingsError = '';
    this.addingMember = false;
    this.addMemberError = '';
    new StoreController(this, ['session']);
    new ResourceController(this, () => [store.members, store.isOwner && !store.isLocal ? store.invitations : null]);
  }

  protected override render(): TemplateResult {
    const owner = store.isOwner;
    const invites = owner && !store.isLocal;
    const required = invites ? [store.members, store.invitations] : [store.members];
    const members = store.members.data ?? [];
    return html`<section class="members-view" id="members" aria-labelledby="members-heading">
      <div class="history-heading"><div><p class="eyebrow">THE PEOPLE AT YOUR TABLE</p><h1 id="members-heading">Household <span>members.</span></h1><p class="subheading">${store.isLocal ? 'Everyone on your home network can add themselves from the sign-in screen, or you can add someone here.' : owner ? 'Manage who belongs to this household and who can join.' : 'Everyone who shares this household.'}</p></div></div>
      ${loadError(required)}
      ${loadingStatus(required)}
      ${store.members.data ? html`<section class="panel members-panel" aria-labelledby="members-list-heading">
        <div class="panel-heading"><div><p class="eyebrow">AROUND THE TABLE</p><h2 id="members-list-heading">Members <span class="count-pill">${members.length}</span></h2></div></div>
        <ul class="member-list">${repeat(members, (member) => member.id, (member) => this.renderMember(member, owner))}</ul>
      </section>` : nothing}
      ${store.isLocal ? this.renderAddMember() : nothing}
      ${invites && resourcesReady(required) ? this.renderInvitations(store.invitations.data!) : nothing}
      ${owner ? this.renderHouseholdSettings() : nothing}
    </section>`;
  }

  private renderMember(member: Member, owner: boolean): TemplateResult {
    const self = member.id === store.session?.memberId;
    return html`<li class="member-row">
      <span class="task-avatar task-avatar-creator" aria-hidden="true">${memberInitials(member.displayName)}</span>
      <div class="member-details"><span class="member-name"><strong>${member.displayName}</strong>${self ? html` <span class="member-you">(you)</span>` : nothing}</span>${member.email ? html`<small class="member-email">${member.email}</small>` : nothing}</div>
      ${owner
    ? html`<select class="member-role-select" aria-label="Role for ${member.displayName}" @change=${(event: Event) => void this.changeRole(member, event.currentTarget as HTMLSelectElement)}>
          <option value="owner" ?selected=${member.role === 'owner'}>Owner</option>
          <option value="member" ?selected=${member.role === 'member'}>Member</option>
        </select>
        ${self ? nothing : html`<button type="button" class="secondary member-remove" aria-label="Remove ${member.displayName}" @click=${() => void this.removeMember(member)}>Remove</button>`}`
    : html`<span class="role-badge ${member.role === 'owner' ? 'is-owner' : ''}">${member.role === 'owner' ? 'Owner' : 'Member'}</span>`}
    </li>`;
  }

  private renderAddMember(): TemplateResult {
    return html`<section class="panel add-member-panel" aria-labelledby="add-member-heading">
      <div class="panel-heading"><div><p class="eyebrow">ROOM AT THE TABLE</p><h2 id="add-member-heading">Add a household member</h2></div></div>
      <form class="household-settings-form" @submit=${this.addMember}>
        <label>Name<input name="displayName" maxlength="120" autocomplete="off" required placeholder="e.g. Sam"></label>
        ${this.addMemberError ? html`<p class="form-error" role="alert">${this.addMemberError}</p>` : nothing}
        <button type="submit" class="primary add-member" ?disabled=${this.addingMember}>Add member</button>
      </form>
    </section>`;
  }

  private readonly addMember = async (event: SubmitEvent): Promise<void> => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const displayName = String(new FormData(form).get('displayName') ?? '').trim();
    this.addingMember = true;
    this.addMemberError = '';
    try {
      await request('/api/members', { method: 'POST', body: JSON.stringify({ displayName }) });
      form.reset();
      store.toast(`${displayName} was added to the household.`);
      store.refresh(['members']);
    } catch (error) {
      this.addMemberError = errorMessage(error, 'The member could not be added.');
    }
    this.addingMember = false;
  };

  private renderHouseholdSettings(): TemplateResult {
    const session = store.session;
    return html`<section class="panel household-settings-panel" aria-labelledby="household-settings-heading">
      <div class="panel-heading"><div><p class="eyebrow">THE BASICS</p><h2 id="household-settings-heading">Household settings</h2></div></div>
      <form class="household-settings-form" @submit=${this.saveHouseholdSettings}>
        <label>Household name<input name="name" maxlength="120" required .value=${session?.householdName ?? ''}></label>
        <label>Time zone <span>(decides when "today" starts for chores, workouts and meals)</span><input name="timeZone" list="household-time-zones" required maxlength="64" .value=${session?.timeZone ?? ''}></label>
        <datalist id="household-time-zones">${timeZones.map((zone) => html`<option value=${zone}></option>`)}</datalist>
        ${this.settingsError ? html`<p class="form-error" role="alert">${this.settingsError}</p>` : nothing}
        <button type="submit" class="primary save-household-settings" ?disabled=${this.savingSettings}>Save settings</button>
      </form>
    </section>`;
  }

  private readonly saveHouseholdSettings = async (event: Event): Promise<void> => {
    event.preventDefault();
    const data = new FormData(event.currentTarget as HTMLFormElement);
    this.savingSettings = true;
    this.settingsError = '';
    try {
      await request('/api/household', {
        method: 'PATCH',
        body: JSON.stringify({ name: String(data.get('name') ?? '').trim(), timeZone: String(data.get('timeZone') ?? '').trim() }),
      });
      store.toast('Household settings saved.');
      store.refresh(['members']);
    } catch (error) {
      this.settingsError = errorMessage(error, 'The household settings could not be saved.');
    } finally {
      this.savingSettings = false;
    }
  };

  private renderInvitations(invitations: Invitation[]): TemplateResult {
    return html`<section class="panel invitations-panel" aria-labelledby="invitations-heading">
      <div class="panel-heading"><div><p class="eyebrow">ROOM AT THE TABLE</p><h2 id="invitations-heading">Invitations <span class="count-pill">${invitations.length}</span></h2></div></div>
      <form class="invite-form" @submit=${this.createInvitation}>
        <label>Email <span>(optional, restricts who can use the link)</span><input name="email" type="email" maxlength="254" autocomplete="off" placeholder="friend@example.com"></label>
        <button type="submit" class="primary create-invitation" ?disabled=${this.inviting}>Create invitation</button>
      </form>
      ${this.inviteUrl ? html`<div class="invite-result" role="status">
        <label for="invite-link">One-time invitation link <span>(expires in 7 days)</span></label>
        <div class="invite-link-row"><input id="invite-link" class="invite-link" type="text" readonly .value=${this.inviteUrl}><button type="button" class="secondary copy-invitation" @click=${() => void this.copyInvitation()}>Copy link</button></div>
      </div>` : nothing}
      ${invitations.length
    ? html`<ul class="invitation-list">${repeat(invitations, (invitation) => invitation.id, (invitation) => html`<li class="invitation-row">
          <div class="member-details"><strong>${invitation.email ?? 'Anyone with the link'}</strong><small>Expires ${expiryDate.format(new Date(invitation.expiresAt))}${invitation.createdByDisplayName ? ` · Invited by ${invitation.createdByDisplayName}` : ''}</small></div>
          <button type="button" class="secondary invitation-revoke" aria-label="Revoke invitation for ${invitation.email ?? 'anyone with the link'}" @click=${() => void this.revokeInvitation(invitation)}>Revoke</button>
        </li>`)}</ul>`
    : html`<p class="panel-note">No pending invitations.</p>`}
    </section>`;
  }

  private async changeRole(member: Member, select: HTMLSelectElement): Promise<void> {
    const role: MemberRole = select.value === 'owner' ? 'owner' : 'member';
    const promote = role === 'owner';
    const confirmed = await confirmAction({
      heading: promote ? `Make ${member.displayName} an owner?` : `Make ${member.displayName} a regular member?`,
      message: promote
        ? 'Owners can invite and remove members and change roles.'
        : 'They will no longer be able to invite or remove members or change roles.',
      confirmLabel: promote ? 'Make owner' : 'Make member',
    });
    if (!confirmed) {
      select.value = member.role;
      return;
    }
    try {
      await request(`/api/members/${encodeURIComponent(member.id)}`, { method: 'PATCH', body: JSON.stringify({ role }) });
      store.toast(`${member.displayName} is now ${promote ? 'an owner' : 'a member'}.`);
    } catch (error) {
      select.value = member.role;
      store.toast(errorMessage(error, 'The role could not be changed.'));
    }
    store.refresh(['members']);
  }

  private async removeMember(member: Member): Promise<void> {
    const confirmed = await confirmAction({
      heading: `Remove ${member.displayName}?`,
      message: `${member.displayName} will be signed out and lose access to this household. Their personal workout plans will be deleted, and tasks they created or were assigned will become unassigned.`,
      confirmLabel: 'Remove member',
      danger: true,
    });
    if (!confirmed) return;
    try {
      await request(`/api/members/${encodeURIComponent(member.id)}`, { method: 'DELETE' });
      store.toast(`${member.displayName} was removed from the household.`);
    } catch (error) {
      store.toast(errorMessage(error, 'The member could not be removed.'));
    }
    store.refresh(['members', 'tasks', 'chores', 'workouts']);
  }

  private readonly createInvitation = async (event: SubmitEvent): Promise<void> => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const email = String(new FormData(form).get('email') ?? '').trim();
    this.inviting = true;
    try {
      const result = await request<{ id: string; inviteUrl: string }>('/api/invitations', {
        method: 'POST',
        body: JSON.stringify(email ? { email } : {}),
      });
      this.inviteUrl = result.inviteUrl;
      form.reset();
      store.refresh(['invitations']);
      await this.copyInvitation();
    } catch (error) {
      store.toast(errorMessage(error, 'The invitation could not be created.'));
    }
    this.inviting = false;
  };

  private async copyInvitation(): Promise<void> {
    try {
      await navigator.clipboard.writeText(this.inviteUrl);
      store.toast('Invitation link copied. It expires in 7 days and can only be used once.');
    } catch {
      this.querySelector<HTMLInputElement>('.invite-link')?.select();
      store.toast('Select the invitation link and copy it manually.');
    }
  }

  private async revokeInvitation(invitation: Invitation): Promise<void> {
    const confirmed = await confirmAction({
      heading: 'Revoke this invitation?',
      message: `${invitation.email ?? 'The invitation link'} will no longer be able to join the household.`,
      confirmLabel: 'Revoke invitation',
      danger: true,
    });
    if (!confirmed) return;
    try {
      await request(`/api/invitations/${encodeURIComponent(invitation.id)}`, { method: 'DELETE' });
      store.toast('Invitation revoked.');
    } catch (error) {
      store.toast(errorMessage(error, 'The invitation could not be revoked.'));
    }
    store.refresh(['invitations']);
  }

}

customElements.define('members-page', MembersPage);
