/**
 * Opting this device in to push notifications.
 *
 * The dance is the browser's and has three steps nobody can skip: ask permission,
 * get the VAPID key from the server, hand it to `PushManager.subscribe` — which
 * talks to the push service and returns the `endpoint` and the two keys — and then
 * register those three values with grappa. This module owns the *order* and the
 * refusals; the globals are behind `deps` so the flow is testable without a
 * browser, and a shell that has none of it answers `unsupported` instead of
 * pretending.
 *
 * A shell that is not a browser at all (the native window) has no pushing service
 * to talk to: its `deps` says so, and the pane offers nothing.
 */

/** The three values a push subscription is, as grappa stores them. */
export interface PushSubscriptionKeys {
  endpoint: string;
  p256dh: string;
  auth: string;
}

/** What the flow needs from the world, injected so it can be tested. */
export interface SubscribeDeps {
  /** The VAPID public key, base64url, as `GET /push/vapid-public-key` answers it. */
  vapidKey: () => Promise<string>;
  /** `Notification.requestPermission()`. */
  permission: () => Promise<NotificationPermission>;
  /** `navigator.serviceWorker.register('/sw.js')`, awaited until it is active. */
  register: () => Promise<ServiceWorkerRegistration>;
  /** `registration.pushManager.subscribe({applicationServerKey})`, keys extracted. */
  subscribe: (registration: ServiceWorkerRegistration, key: Uint8Array) => Promise<PushSubscriptionKeys>;
  /** `POST /push/subscriptions` through this shell's door. */
  send: (keys: PushSubscriptionKeys) => Promise<void>;
}

export type SubscribeResult =
  | { ok: true; keys: PushSubscriptionKeys }
  | { ok: false; reason: 'denied' }
  | { ok: false; reason: 'failed'; detail: string };

/**
 * base64url → the bytes `applicationServerKey` wants.
 *
 * The wire hands out the VAPID key as base64url without padding (87 characters for
 * a 65-byte point on the local box), and `PushManager` takes a `BufferSource` or a
 * base64url **string** — the string is passed through by some browsers and refused
 * by others, so this decodes once and both halves agree on what the key is.
 *
 * Kept pure and exported because the padding rule is the only part of the dance a
 * unit test can pin: a key decoded one byte short is a subscription the push
 * service refuses, with an error that says nothing about padding.
 */
export function vapidKeyBytes(key: string): Uint8Array {
  const clean = key.trim().replace(/-/g, '+').replace(/_/g, '/');
  const padded = clean + '='.repeat((4 - (clean.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/** The two keys of a subscription, base64url and without padding. */
export function keysOf(subscription: {
  endpoint: string;
  getKey: (name: 'p256dh' | 'auth') => ArrayBuffer | null;
}): PushSubscriptionKeys {
  return {
    endpoint: subscription.endpoint,
    p256dh: base64urlOf(subscription.getKey('p256dh')),
    auth: base64urlOf(subscription.getKey('auth')),
  };
}

/** An `ArrayBuffer` as the wire writes it: base64url, no padding. */
export function base64urlOf(buffer: ArrayBuffer | null): string {
  if (buffer === null) return '';
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Ask, subscribe, register — in that order, and stop at the first refusal.
 *
 * Permission first is not decoration: `PushManager.subscribe` on a denied origin
 * throws, and the reader would see a failure where the honest answer is «you said
 * no». A failed `send` is reported with the server's own words, because a
 * subscription the server did not store is not one this device has.
 */
export async function subscribeThisDevice(deps: SubscribeDeps): Promise<SubscribeResult> {
  const permission = await deps.permission();
  if (permission !== 'granted') return { ok: false, reason: 'denied' };
  try {
    const key = vapidKeyBytes(await deps.vapidKey());
    const registration = await deps.register();
    const keys = await deps.subscribe(registration, key);
    await deps.send(keys);
    return { ok: true, keys };
  } catch (why) {
    return { ok: false, reason: 'failed', detail: why instanceof Error ? why.message : String(why) };
  }
}

/**
 * The real `deps`, or `null` when this shell cannot push at all.
 *
 * `null` covers three different absences with one answer — no `serviceWorker`, no
 * `PushManager`, no `Notification` — because the screen says the same thing for all
 * three: this window cannot be notified while it is closed. `isSecureContext` is
 * the fourth: push needs HTTPS or `localhost`, and a shell served over plain HTTP
 * from another host fails at subscribe time with a message about certificates.
 */
export function browserPushDeps(
  api: {
    vapidKey: () => Promise<string>;
    send: (keys: PushSubscriptionKeys) => Promise<void>;
  },
  global: unknown = globalThis,
): SubscribeDeps | null {
  const scope = global as {
    isSecureContext?: boolean;
    navigator?: {
      serviceWorker?: { register: (path: string) => Promise<ServiceWorkerRegistration> };
    };
    Notification?: { requestPermission: () => Promise<NotificationPermission> };
    PushManager?: unknown;
  };
  if (scope.isSecureContext === false) return null;
  const worker = scope.navigator?.serviceWorker;
  const notification = scope.Notification;
  if (worker === undefined || notification === undefined || scope.PushManager === undefined) {
    return null;
  }
  return {
    vapidKey: api.vapidKey,
    permission: () => notification.requestPermission(),
    register: () => worker.register('/sw.js'),
    subscribe: async (registration, key) => {
      const manager = (
        registration as unknown as {
          pushManager: {
            subscribe: (options: { userVisibleOnly: boolean; applicationServerKey: Uint8Array }) => Promise<{
              endpoint: string;
              getKey: (name: 'p256dh' | 'auth') => ArrayBuffer | null;
            }>;
          };
        }
      ).pushManager;
      const subscription = await manager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      return keysOf(subscription);
    },
    send: api.send,
  };
}
