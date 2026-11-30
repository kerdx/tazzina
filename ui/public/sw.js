/* eslint-disable no-undef */
/**
 * The service worker.
 *
 * A shell without one cannot be pushed to: the push service posts to the
 * *browser*, and this file is what turns that post into a notification. It is
 * plain JS in `public/` on purpose — it is not part of the bundle, it outlives any
 * page, and a build step between it and the browser would only add a way for it to
 * be wrong.
 *
 * The payload is grappa's (`Grappa.Push.Sender`): `{title, body, tag?, url?}`,
 * AES-encrypted end to end by the push service, so a missing body is a push that
 * carried nothing readable — the notification then says so rather than showing an
 * empty line.
 */

self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch (why) {
    payload = { body: event.data ? event.data.text() : '' };
  }
  const title = typeof payload.title === 'string' && payload.title !== '' ? payload.title : 'tazzina';
  const body = typeof payload.body === 'string' ? payload.body : '';
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      tag: typeof payload.tag === 'string' ? payload.tag : undefined,
      data: { url: typeof payload.url === 'string' ? payload.url : '/' },
    }),
  );
});

/**
 * A click opens the client that is already there, or one at all.
 *
 * `openWindow` is the only way to bring a page up from here, and it is not
 * guaranteed (the browser may refuse): falling back to `openWindow('/')` is the
 * same request without the target.
 */
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if (client.url.startsWith(self.registration.scope) && 'focus' in client) return client.focus();
      }
      return self.clients.openWindow(url);
    }),
  );
});

// A new worker takes over without waiting for every tab to close: the alternative
// is a stale notifier for as long as the reader keeps a window open.
self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});
