const REGISTRATION_TIMEOUT_MS = 4000;

export interface SubscriptionPayload {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export function pushSupported(): boolean {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

export function isAppleMobile(userAgent = navigator.userAgent): boolean {
  return /iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && navigator.maxTouchPoints > 1);
}

export function decodeBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export function deviceLabel(userAgent = navigator.userAgent): string {
  let browser = '';
  if (/Edg(e|A|iOS)?\//.test(userAgent)) browser = 'Edge';
  else if (/OPR\/|Opera/.test(userAgent)) browser = 'Opera';
  else if (/Firefox\/|FxiOS\//.test(userAgent)) browser = 'Firefox';
  else if (/Chrome\/|CriOS\//.test(userAgent)) browser = 'Chrome';
  else if (/Safari\//.test(userAgent)) browser = 'Safari';

  let system = '';
  if (/iPhone/.test(userAgent)) system = 'iPhone';
  else if (/iPad/.test(userAgent)) system = 'iPad';
  else if (/Android/.test(userAgent)) system = 'Android';
  else if (/Windows/.test(userAgent)) system = 'Windows';
  else if (/CrOS/.test(userAgent)) system = 'ChromeOS';
  else if (/Macintosh|Mac OS X/.test(userAgent)) system = isAppleMobile(userAgent) ? 'iPad' : 'Mac';
  else if (/Linux/.test(userAgent)) system = 'Linux';

  if (browser && system) return `${browser} on ${system}`;
  return browser || system || 'This device';
}

/** Resolves to null when no service worker becomes ready, for example in development builds. */
export async function getPushRegistration(timeoutMs = REGISTRATION_TIMEOUT_MS): Promise<ServiceWorkerRegistration | null> {
  if (!pushSupported()) return null;
  let timer: number | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = window.setTimeout(() => resolve(null), timeoutMs);
  });
  try {
    return await Promise.race([navigator.serviceWorker.ready, timeout]);
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

export function subscriptionPayload(subscription: PushSubscription): SubscriptionPayload | null {
  const { endpoint, keys } = subscription.toJSON();
  if (!endpoint || !keys?.p256dh || !keys.auth) return null;
  return { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } };
}

function sameKey(existing: ArrayBuffer | null | undefined, expected: Uint8Array): boolean {
  if (!existing) return true;
  const actual = new Uint8Array(existing);
  return actual.length === expected.length && actual.every((byte, index) => byte === expected[index]);
}

/** Reuses this browser's subscription when it matches the server key, otherwise replaces it. */
export async function subscribeThisDevice(
  registration: ServiceWorkerRegistration,
  publicKey: string,
): Promise<{ subscription: PushSubscription; created: boolean }> {
  const key = decodeBase64Url(publicKey);
  const existing = await registration.pushManager.getSubscription();
  if (existing && sameKey(existing.options?.applicationServerKey, key)) return { subscription: existing, created: false };
  if (existing) await existing.unsubscribe();
  const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  return { subscription, created: true };
}
