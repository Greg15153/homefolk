import { readMyDayMemberId } from './portal-preferences.js';

let csrfToken: string | null = null;
const householdClientId = crypto.randomUUID();

export function setCsrfToken(token: string | null): void {
  csrfToken = token;
}

export function createHouseholdEventSource(): EventSource {
  const query = new URLSearchParams({ clientId: householdClientId });
  return new EventSource(`/api/events?${query}`);
}

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  const method = (init?.method ?? 'GET').toUpperCase();
  if (init?.body !== undefined && init.body !== null && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }
  if (csrfToken && !['GET', 'HEAD', 'OPTIONS'].includes(method)) {
    headers.set('x-csrf-token', csrfToken);
  }
  if (path.startsWith('/api/') && !['GET', 'HEAD', 'OPTIONS'].includes(method)) {
    headers.set('x-household-client-id', householdClientId);
  }
  const developmentMemberId = readMyDayMemberId();
  if (path.startsWith('/api/') && developmentMemberId) {
    headers.set('x-dev-member-id', developmentMemberId);
  }
  const response = await fetch(path, {
    ...init,
    headers,
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: string } | null;
    throw new Error(body?.error ?? `Request failed (${response.status}).`);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}
