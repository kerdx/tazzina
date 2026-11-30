import { describe, expect, it, vi } from 'vitest';
import {
  base64urlOf,
  browserPushDeps,
  subscribeThisDevice,
  vapidKeyBytes,
} from './pushSubscribe';
import type { PushSubscriptionKeys, SubscribeDeps } from './pushSubscribe';

describe('vapidKeyBytes', () => {
  it('decodes base64url without padding', () => {
    // "hello" in base64url is `aGVsbG8`, no `=`.
    expect(Array.from(vapidKeyBytes('aGVsbG8'))).toEqual([104, 101, 108, 108, 111]);
  });

  it('maps the url alphabet back onto base64', () => {
    // 0xfb 0xff → `-_8` in base64url, `+/8` in base64.
    expect(Array.from(vapidKeyBytes('-_8'))).toEqual([0xfb, 0xff]);
  });

  it('pads to a multiple of four', () => {
    expect(vapidKeyBytes('aGVsbG8').length).toBe(5);
    expect(vapidKeyBytes('aGVsbG8=').length).toBe(5);
  });
});

describe('base64urlOf', () => {
  it('round-trips through vapidKeyBytes', () => {
    const bytes = new Uint8Array([0xfb, 0xff, 0x01, 0x02]);
    const text = base64urlOf(bytes.buffer);
    expect(text).not.toContain('=');
    expect(Array.from(vapidKeyBytes(text))).toEqual([0xfb, 0xff, 0x01, 0x02]);
  });

  it('answers empty for a missing key, which is a subscription without one', () => {
    expect(base64urlOf(null)).toBe('');
  });
});

const keys: PushSubscriptionKeys = { endpoint: 'https://push.example/1', p256dh: 'p', auth: 'a' };

function deps(over: Partial<SubscribeDeps> = {}): SubscribeDeps {
  return {
    vapidKey: async () => 'aGVsbG8',
    permission: async () => 'granted',
    register: async () => ({}) as ServiceWorkerRegistration,
    subscribe: async () => keys,
    send: async () => {},
    ...over,
  };
}

describe('subscribeThisDevice', () => {
  it('asks first, and a «no» stops there', async () => {
    const send = vi.fn(async () => {});
    const result = await subscribeThisDevice(deps({ permission: async () => 'denied', send }));
    expect(result).toEqual({ ok: false, reason: 'denied' });
    expect(send).not.toHaveBeenCalled();
  });

  it('walks the three steps in order and registers what subscribe answered', async () => {
    const order: string[] = [];
    const result = await subscribeThisDevice(
      deps({
        permission: async () => {
          order.push('permission');
          return 'granted';
        },
        vapidKey: async () => {
          order.push('key');
          return 'aGVsbG8';
        },
        register: async () => {
          order.push('register');
          return {} as ServiceWorkerRegistration;
        },
        subscribe: async () => {
          order.push('subscribe');
          return keys;
        },
        send: async (sent) => {
          order.push('send');
          expect(sent).toEqual(keys);
        },
      }),
    );
    expect(result).toEqual({ ok: true, keys });
    expect(order).toEqual(['permission', 'key', 'register', 'subscribe', 'send']);
  });

  it('reports the server failure in its own words', async () => {
    const result = await subscribeThisDevice(
      deps({
        send: async () => {
          throw new Error('404 not_found');
        },
      }),
    );
    expect(result).toEqual({ ok: false, reason: 'failed', detail: '404 not_found' });
  });

  it('treats a refused key as a failure, not as a granted subscription', async () => {
    const result = await subscribeThisDevice(
      deps({
        subscribe: async () => {
          throw new Error('InvalidAccessError');
        },
      }),
    );
    expect(result).toEqual({ ok: false, reason: 'failed', detail: 'InvalidAccessError' });
  });
});

describe('browserPushDeps', () => {
  const api = { vapidKey: async () => 'aGVsbG8', send: async () => {} };

  it('answers null when the shell is not a browser', () => {
    expect(browserPushDeps(api, {})).toBeNull();
  });

  it('answers null on a plain-HTTP origin, where subscribe cannot work', () => {
    const global = {
      isSecureContext: false,
      navigator: { serviceWorker: { register: async () => ({}) } },
      Notification: { requestPermission: async () => 'granted' },
      PushManager: {},
    };
    expect(browserPushDeps(api, global)).toBeNull();
  });

  it('answers null when the browser has no PushManager', () => {
    const global = {
      isSecureContext: true,
      navigator: { serviceWorker: { register: async () => ({}) } },
      Notification: { requestPermission: async () => 'granted' },
    };
    expect(browserPushDeps(api, global)).toBeNull();
  });

  it('registers the worker at the root, which is the scope a push needs', async () => {
    const register = vi.fn(async () => ({}) as ServiceWorkerRegistration);
    const global = {
      isSecureContext: true,
      navigator: { serviceWorker: { register } },
      Notification: { requestPermission: async () => 'granted' as NotificationPermission },
      PushManager: {},
    };
    const real = browserPushDeps(api, global);
    expect(real).not.toBeNull();
    await real?.register();
    expect(register).toHaveBeenCalledWith('/sw.js');
    expect(await real?.permission()).toBe('granted');
  });

  it('extracts both keys from the subscription the browser hands back', async () => {
    const point = new Uint8Array([1, 2, 3]).buffer;
    const secret = new Uint8Array([4, 5]).buffer;
    const global = {
      isSecureContext: true,
      navigator: { serviceWorker: { register: async () => ({}) } },
      Notification: { requestPermission: async () => 'granted' as NotificationPermission },
      PushManager: {},
    };
    const registration = {
      pushManager: {
        subscribe: async () => ({
          endpoint: 'https://push.example/9',
          getKey: (name: 'p256dh' | 'auth') => (name === 'p256dh' ? point : secret),
        }),
      },
    } as unknown as ServiceWorkerRegistration;
    const real = browserPushDeps(api, global);
    const got = await real?.subscribe(registration, new Uint8Array([9]));
    expect(got).toEqual({
      endpoint: 'https://push.example/9',
      p256dh: 'AQID',
      auth: 'BAU',
    });
  });
});
