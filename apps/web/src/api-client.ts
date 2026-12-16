import { readMyDayMemberId } from './portal-preferences.js';

let csrfToken: string | null = null;
/** randomUUID only exists on secure pages; the portal is often opened over plain HTTP on a home network. */
function createClientId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const householdClientId = createClientId();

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
