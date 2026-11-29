/**
 * Push notifications (optional). The phone plans its own reminders (packages/shared notify.ts) and
 * uploads them to the push sender (apps/push), which only delivers each at its time.
 *
 * Set at build time (e.g. in Vercel's environment variables):
 *   VITE_PUSH_URL            the push sender's address, e.g. https://fit-and-health-push.<you>.workers.dev
 *   VITE_VAPID_PUBLIC_KEY    its public key (from `npm run keys --workspace=apps/push`)
 */
import {
  normalizePrefs, planNotifications, type NotifyPrefs, type PlanInput, type PushJob,
} from "../../../../packages/shared/src/notify.ts";
import { computeStreaks } from "../../../../packages/shared/src/fasting.ts";
import { dateInZone } from "../../../../packages/shared/src/time.ts";
import { api } from "./api.ts";
import { today } from "./dates.ts";

const PUSH_URL = (import.meta.env.VITE_PUSH_URL as string | undefined)?.replace(/\/$/, "") ?? "";
const VAPID_KEY = (import.meta.env.VITE_VAPID_PUBLIC_KEY as string | undefined) ?? "";

const PREFS_KEY = "fh.notify";
const SYNC_KEY = "fh.notifySync";
const BACKUP_KEY = "fh.lastBackupAt";
const DEVICE_CACHE = "fh-push";
const DEVICE_URL = "/__push-device";

type Device = { base: string; id: string; secret: string };
export type NotifyState = { enabled: boolean; prefs: NotifyPrefs; since: number };

export const pushConfigured = () => Boolean(PUSH_URL && VAPID_KEY);
export const pushSupported = () =>
  typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
export const permission = (): NotificationPermission | "unsupported" => (pushSupported() ? Notification.permission : "unsupported");

const read = <T,>(k: string): T | null => { try { const v = localStorage.getItem(k); return v ? (JSON.parse(v) as T) : null; } catch { return null; } };
const write = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } };

export function loadNotify(): NotifyState {
  const s = read<Partial<NotifyState>>(PREFS_KEY);
  // `since` is 0 until notifications are first turned on. (It must not be "now": this is read on
  // every render, and a value that changes each millisecond makes React re-render forever.)
  return { enabled: !!s?.enabled, prefs: normalizePrefs(s?.prefs), since: s?.since ?? 0 };
}
function saveNotify(s: NotifyState) {
  write(PREFS_KEY, s);
  listeners.forEach((l) => l());
}
const listeners = new Set<() => void>();
export function onNotifyChange(l: () => void) { listeners.add(l); return () => { listeners.delete(l); }; }

/** Remember backups (for the "time for a backup" reminder). */
export function markBackedUp() { write(BACKUP_KEY, Date.now()); void syncNotifications(); }

// The device id and secret live in Cache Storage so the service worker can snooze without the app.
async function getDevice(): Promise<Device | null> {
  try {
    const res = await (await caches.open(DEVICE_CACHE)).match(DEVICE_URL);
    return res ? ((await res.json()) as Device) : null;
  } catch { return null; }
}
async function setDevice(d: Device | null) {
  const c = await caches.open(DEVICE_CACHE);
  if (d) await c.put(DEVICE_URL, new Response(JSON.stringify(d), { headers: { "Content-Type": "application/json" } }));
  else await c.delete(DEVICE_URL);
}

function keyBytes(b64url: string): Uint8Array<ArrayBuffer> {
  const b64 = b64url.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function call<T>(dev: Device | null, method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${PUSH_URL}${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(dev ? { Authorization: `Bearer ${dev.secret}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    const msg = await res.json().then((j: { error?: string }) => j.error).catch(() => null);
    throw Object.assign(new Error(msg ?? `Notification service error (${res.status})`), { status: res.status });
  }
  return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
}

async function subscription(): Promise<PushSubscription> {
  const reg = await navigator.serviceWorker.ready;
  return (await reg.pushManager.getSubscription())
    ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(VAPID_KEY) }));
}

async function register(): Promise<Device> {
  const sub = await subscription();
  const { id, secret } = await call<{ id: string; secret: string }>(null, "POST", "/v1/devices", { subscription: sub.toJSON() });
  const dev = { base: PUSH_URL, id, secret };
  await setDevice(dev);
  return dev;
}

/** Ask permission, subscribe and upload the first reminders. */
export async function enableNotifications(): Promise<void> {
  if (!pushConfigured()) throw new Error("Notifications aren't set up for this site yet.");
  if (!pushSupported()) throw new Error("This browser can't show notifications.");
  const p = await Notification.requestPermission();
  if (p !== "granted") throw new Error("Notifications are blocked. Allow them for this site in your browser's settings, then try again.");
  await register();
  saveNotify({ ...loadNotify(), enabled: true, since: Date.now() });
  write(SYNC_KEY, null);
  await syncNotifications(true);
}

export async function disableNotifications(): Promise<void> {
  const dev = await getDevice();
  saveNotify({ ...loadNotify(), enabled: false });
  write(SYNC_KEY, null);
  try { if (dev) await call(dev, "DELETE", `/v1/devices/${encodeURIComponent(dev.id)}`); } catch { /* forgotten anyway after 60 days */ }
  await setDevice(null);
  try { await (await (await navigator.serviceWorker.ready).pushManager.getSubscription())?.unsubscribe(); } catch { /* ignore */ }
}

export function savePrefs(prefs: NotifyPrefs) {
  saveNotify({ ...loadNotify(), prefs });
  void syncNotifications();
}

export async function sendTestNotification(): Promise<void> {
  const dev = await getDevice();
  if (!dev) throw new Error("Turn notifications on first.");
  await call(dev, "POST", `/v1/devices/${encodeURIComponent(dev.id)}/test`);
}

/** Everything the planner needs, read from the local diary. */
async function gather(prefs: NotifyPrefs, since: number): Promise<PlanInput> {
  const now = Date.now();
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const date = today();
  const [fasting, history, settings, diary, trackers, medicines, doses] = await Promise.all([
    api.fastingStatus(), api.fastingHistory(now - 90 * 86_400_000), api.settings(date), api.diary(date), api.trackerDay(date),
    prefs.kinds.medicine ? api.medicines().catch(() => []) : Promise.resolve([]),
    prefs.kinds.medicine ? api.medicineDay(date).catch(() => null) : Promise.resolve(null),
  ]);
  const done = history.filter((l) => !l.deleted && l.endedAt !== null);
  const endsToday = (ms: number) => dateInZone(ms, tz) === date;
  return {
    now, tz, prefs, fasting,
    longestFastMs: done.reduce((m, l) => Math.max(m, l.endedAt! - l.startedAt), 0),
    streak: computeStreaks(history, tz, date).current,
    fastDoneToday: done.some((l) => l.isGoalMet && endsToday(l.endedAt!)) || (!!fasting.fast && endsToday(fasting.fast.targetEndAt)),
    meals: settings.meals.map((m) => ({ code: m.code, name: m.displayName, timeMin: m.timeMin, enabled: m.enabled })),
    loggedMealsToday: diary.meals.filter((m) => m.logs.length > 0).map((m) => m.code),
    water: { ml: trackers.water.ml, goalMl: trackers.water.goalMl },
    stepsToday: trackers.steps.steps !== null,
    sleepToday: trackers.sleep.entry !== null,
    weighedToday: trackers.weight.today !== null,
    medicines,
    dosesDoneToday: (doses?.doses ?? []).filter((d) => d.status !== "pending" && d.timeMin !== null).map((d) => `${d.medicineId}@${d.timeMin}`),
    lastBackupAt: read<number>(BACKUP_KEY) ?? (since || now),
  };
}

/** The reminders the current settings would send over the next week (works before turning on). */
export async function previewNotifications(): Promise<PushJob[]> {
  const s = loadNotify();
  return planNotifications(await gather(s.prefs, s.since));
}

let running: Promise<void> | null = null;
let again = false;

/**
 * Re-plan and upload, when something changed (or at least twice a day so the week ahead stays
 * filled). Cheap when nothing changed: the plan is compared with the last upload first.
 */
export function syncNotifications(force = false): Promise<void> {
  if (running) { again = true; return running; }
  running = (async () => {
    try {
      const s = loadNotify();
      if (!s.enabled || !pushConfigured() || !pushSupported() || Notification.permission !== "granted") return;
      const jobs: PushJob[] = planNotifications(await gather(s.prefs, s.since));
      const sub = await subscription();
      const hash = await digest(JSON.stringify({ jobs, endpoint: sub.endpoint }));
      const last = read<{ hash: string; at: number }>(SYNC_KEY);
      if (!force && last?.hash === hash && Date.now() - last.at < 12 * 3_600_000) return;
      let dev = (await getDevice()) ?? (await register());
      try {
        await call(dev, "PUT", `/v1/devices/${encodeURIComponent(dev.id)}`, { subscription: sub.toJSON(), jobs });
      } catch (e) {
        if ((e as { status?: number }).status !== 404) throw e;
        dev = await register(); // forgotten by the sender (e.g. after a long break): sign up again
        await call(dev, "PUT", `/v1/devices/${encodeURIComponent(dev.id)}`, { subscription: sub.toJSON(), jobs });
      }
      write(SYNC_KEY, { hash, at: Date.now(), count: jobs.length });
    } catch (e) {
      console.warn("Notification sync failed", e);
    } finally {
      running = null;
      if (again) { again = false; void syncNotifications(); }
    }
  })();
  return running;
}

/** How many reminders are queued (from the last upload), for the settings page. */
export const queuedCount = () => read<{ count?: number }>(SYNC_KEY)?.count ?? null;

async function digest(s: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  return Array.from(d.slice(0, 12), (b) => b.toString(16).padStart(2, "0")).join("");
}
