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

const invalidationEvent = 'event: invalidate\ndata: {"type":"household-updated"}\n\n';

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
    this.publishPresence(householdId, householdSubscribers);

    return () => {
      householdSubscribers.delete(subscriber);
      if (householdSubscribers.size === 0) {
        this.subscribers.delete(householdId);
      } else {
        this.publishPresence(householdId, householdSubscribers);
      }
    };
  }

  publish(householdId: string, sourceClientId: string | null): void {
    const householdSubscribers = this.subscribers.get(householdId);
    if (!householdSubscribers) return;

    for (const subscriber of householdSubscribers) {
      if (subscriber.clientId === sourceClientId && sourceClientId !== null) continue;
      if (subscriber.response.destroyed || subscriber.response.writableEnded) continue;
      subscriber.response.write(invalidationEvent);
    }
  }

  private publishPresence(householdId: string, householdSubscribers: Set<Subscriber>): void {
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
