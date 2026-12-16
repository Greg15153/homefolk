import type { Scope } from './scopes.js';

export interface EventStreamResponse {
  write(chunk: string): boolean;
  end(): void;
  readonly destroyed: boolean;
  readonly writableEnded: boolean;
}

interface Subscriber {
  memberId: string;
  displayName: string;
  clientId: string | null;
  response: EventStreamResponse;
}

const invalidationEvent = (scopes: readonly Scope[]): string =>
  `event: invalidate\ndata: ${JSON.stringify({ scopes })}\n\n`;

export class HouseholdEventHub {
  private readonly subscribers = new Map<string, Set<Subscriber>>();

  subscribe(
    householdId: string,
    memberId: string,
    displayName: string,
    clientId: string | null,
    response: EventStreamResponse,
  ): () => void {
    const householdSubscribers = this.subscribers.get(householdId) ?? new Set<Subscriber>();
    const subscriber = { memberId, displayName, clientId, response };
    householdSubscribers.add(subscriber);
    this.subscribers.set(householdId, householdSubscribers);
    this.publishPresence(householdSubscribers);

    let unsubscribed = false;
    return () => {
      if (unsubscribed) return;
      unsubscribed = true;
      householdSubscribers.delete(subscriber);
      if (householdSubscribers.size > 0) {
        this.publishPresence(householdSubscribers);
      } else if (this.subscribers.get(householdId) === householdSubscribers) {
        this.subscribers.delete(householdId);
      }
    };
  }

  publish(householdId: string, sourceClientId: string | null, scopes: readonly Scope[]): void {
    const householdSubscribers = this.subscribers.get(householdId);
    if (!householdSubscribers || scopes.length === 0) return;
    const event = invalidationEvent(scopes);

    for (const subscriber of householdSubscribers) {
      if (subscriber.clientId === sourceClientId && sourceClientId !== null) continue;
      if (subscriber.response.destroyed || subscriber.response.writableEnded) continue;
      subscriber.response.write(event);
    }
  }

  private publishPresence(householdSubscribers: Set<Subscriber>): void {
    const members = new Map<string, string>();
    for (const subscriber of householdSubscribers) {
      if (!subscriber.response.destroyed && !subscriber.response.writableEnded) {
        members.set(subscriber.memberId, subscriber.displayName);
      }
    }

    for (const subscriber of householdSubscribers) {
      if (subscriber.response.destroyed || subscriber.response.writableEnded) continue;
      const otherMembers = [...members]
        .filter(([memberId]) => memberId !== subscriber.memberId)
        .map(([, displayName]) => displayName);
      subscriber.response.write(`event: presence\ndata: ${JSON.stringify({ members: otherMembers })}\n\n`);
    }
  }

  disconnectMember(householdId: string, memberId: string): void {
    const householdSubscribers = this.subscribers.get(householdId);
    if (!householdSubscribers) return;
    for (const subscriber of [...householdSubscribers]) {
      if (subscriber.memberId !== memberId) continue;
      if (!subscriber.response.destroyed && !subscriber.response.writableEnded) subscriber.response.end();
    }
  }

  close(): void {
    for (const householdSubscribers of this.subscribers.values()) {
      for (const subscriber of householdSubscribers) {
        if (!subscriber.response.destroyed && !subscriber.response.writableEnded) {
          subscriber.response.end();
        }
      }
    }
    this.subscribers.clear();
  }
}
