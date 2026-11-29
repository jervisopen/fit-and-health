/*
 * Push notifications for fit&health. Loaded into the generated service worker (vite.config.ts →
 * workbox.importScripts). Messages arrive encrypted from the optional push sender (apps/push).
 */
/* eslint-disable no-restricted-globals */

self.addEventListener("push", (event) => {
  let d = {};
  try {
    d = event.data ? event.data.json() : {};
  } catch {
    d = { body: event.data ? event.data.text() : "" };
  }
  event.waitUntil(
    self.registration.showNotification(d.title || "fit&health", {
      body: d.body || "",
      tag: d.tag || undefined,
      icon: "/icon-192.png",
      badge: "/badge-96.png",
      data: d,
      actions: Array.isArray(d.actions) ? d.actions.slice(0, 2) : [],
      timestamp: d.at || Date.now(),
    }),
  );
});

/** The url to open for a tap: actions add `do=<action>` so the app performs them. */
function targetUrl(d, action) {
  const url = new URL(d.url || "/", self.location.origin);
  if (action && !url.searchParams.has("do")) url.searchParams.set("do", action);
  return url.pathname + url.search;
}

async function open(url) {
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const mine = windows.find((c) => new URL(c.url).origin === self.location.origin);
  if (mine) {
    // The app routes itself (no reload, the diary stays open).
    await mine.focus();
    mine.postMessage({ type: "fh-open", url });
    return;
  }
  await self.clients.openWindow(url);
}

/** Snooze: ask the push sender to send this one again in 10 minutes. */
async function snooze(d) {
  const cache = await caches.open("fh-push");
  const res = await cache.match("/__push-device");
  if (!res) return;
  const dev = await res.json();
  await fetch(`${dev.base}/v1/devices/${encodeURIComponent(dev.id)}/snooze`, {
    method: "POST",
    headers: { Authorization: `Bearer ${dev.secret}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      minutes: 10,
      job: { kind: d.kind || "snooze", title: d.title || "fit&health", body: d.body || "", tag: d.tag || "snooze", url: d.url || "/", actions: d.actions },
    }),
  });
}

self.addEventListener("notificationclick", (event) => {
  const n = event.notification;
  const d = n.data || {};
  n.close();
  if (event.action === "snooze") {
    event.waitUntil(snooze(d).catch(() => open(targetUrl(d))));
    return;
  }
  event.waitUntil(open(targetUrl(d, event.action)));
});
