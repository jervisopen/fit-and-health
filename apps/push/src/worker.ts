/**
 * fit&health push sender (Cloudflare Worker + D1). Optional: the app works fully without it.
 *
 * The phone works out its own upcoming reminders and uploads them here; every minute a cron run
 * sends the ones that are due. Stored per phone: its push address and the reminder texts/times.
 * No diary, no account, no IP log.
 */
import { b64urlEncode, isPushEndpoint, sendPush, vapidAuthorization, type PushSubscriptionKeys, type VapidKeys } from "./webpush.ts";

// Minimal D1 types (the full ones come from @cloudflare/workers-types, not needed here).
export interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<unknown>;
}
export interface D1Database {
  prepare(sql: string): D1Statement;
  batch(statements: D1Statement[]): Promise<unknown>;
}
export type Env = {
  DB: D1Database;
  ALLOWED_ORIGINS: string;
  VAPID_PUBLIC_KEY: string;
  /** Secret: the private key as JWK JSON (from `npm run keys`). */
  VAPID_PRIVATE_JWK: string;
  VAPID_SUBJECT: string;
};
type Ctx = { waitUntil(p: Promise<unknown>): void };

const MAX_JOBS = 400;
const MAX_AHEAD = 15 * 24 * 3_600_000;
/** Free Workers allow 50 outgoing requests per run; the cron runs every minute. */
const SEND_PER_RUN = 45;
/** A reminder more than this late is dropped instead of sent. */
const STALE_MS = 30 * 60_000;
const FORGET_AFTER = 60 * 24 * 3_600_000;

export type Job = {
  at: number; kind: string; title: string; body: string; tag: string; url: string;
  actions?: { action: string; title: string }[]; urgent?: boolean;
};

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

const str = (v: unknown, max: number, name: string): string => {
  if (typeof v !== "string" || v.length > max) throw new HttpError(400, `Invalid ${name}`);
  return v;
};

export function validateJob(j: unknown, now: number): Job {
  if (!j || typeof j !== "object") throw new HttpError(400, "Invalid job");
  const o = j as Record<string, unknown>;
  const at = o.at;
  if (typeof at !== "number" || !Number.isFinite(at) || at < now - 3_600_000 || at > now + MAX_AHEAD) throw new HttpError(400, "Invalid job time");
  const url = str(o.url, 300, "url");
  if (!url.startsWith("/") || url.startsWith("//")) throw new HttpError(400, "Invalid url");
  let actions: Job["actions"];
  if (o.actions !== undefined) {
    if (!Array.isArray(o.actions) || o.actions.length > 2) throw new HttpError(400, "Invalid actions");
    actions = o.actions.map((a: unknown) => {
      const x = (a ?? {}) as Record<string, unknown>;
      return { action: str(x.action, 20, "action"), title: str(x.title, 30, "action title") };
    });
  }
  return {
    at: Math.round(at), kind: str(o.kind, 30, "kind"), title: str(o.title, 120, "title"), body: str(o.body, 300, "body"),
    tag: str(o.tag, 100, "tag"), url, ...(actions ? { actions } : {}), ...(o.urgent === true ? { urgent: true } : {}),
  };
}

function validateSubscription(s: unknown): PushSubscriptionKeys {
  const o = (s ?? {}) as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  const endpoint = str(o.endpoint, 1000, "subscription");
  if (!isPushEndpoint(endpoint)) throw new HttpError(400, "Unsupported push service");
  const p256dh = str(o.keys?.p256dh, 200, "subscription key");
  const auth = str(o.keys?.auth, 100, "subscription key");
  return { endpoint, p256dh, auth };
}

async function sha256Hex(s: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  return Array.from(d, (b) => b.toString(16).padStart(2, "0")).join("");
}

const vapidOf = (env: Env): VapidKeys => ({ publicKey: env.VAPID_PUBLIC_KEY, privateJwk: env.VAPID_PRIVATE_JWK, subject: env.VAPID_SUBJECT });

function cors(req: Request, env: Env): Record<string, string> {
  const origin = req.headers.get("Origin");
  const allowed = env.ALLOWED_ORIGINS.split(",").map((s) => s.trim().replace(/\/$/, "")).filter(Boolean);
  if (!origin || !allowed.includes(origin)) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

const json = (data: unknown, status: number, headers: Record<string, string>) =>
  new Response(data === null ? null : JSON.stringify(data), { status, headers: { ...headers, ...(data === null ? {} : { "Content-Type": "application/json" }) } });

async function readJson(req: Request): Promise<Record<string, unknown>> {
  const text = await req.text();
  if (text.length > 256 * 1024) throw new HttpError(413, "Too large");
  try { return JSON.parse(text || "{}") as Record<string, unknown>; } catch { throw new HttpError(400, "Invalid JSON"); }
}

async function authDevice(req: Request, env: Env, id: string, now: number) {
  const secret = req.headers.get("Authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  const row = await env.DB.prepare("SELECT id, secret_hash, endpoint, p256dh, auth FROM devices WHERE id = ?").bind(id)
    .first<{ id: string; secret_hash: string; endpoint: string; p256dh: string; auth: string }>();
  if (!row || !secret || row.secret_hash !== (await sha256Hex(secret))) throw new HttpError(404, "Unknown device");
  await env.DB.prepare("UPDATE devices SET last_seen = ? WHERE id = ?").bind(now, id).run();
  return row;
}

function jobInserts(env: Env, deviceId: string, jobs: Job[]): D1Statement[] {
  return jobs.map((j) => env.DB.prepare("INSERT INTO jobs (device_id, at, payload) VALUES (?, ?, ?)").bind(deviceId, j.at, JSON.stringify(j)));
}

async function handle(req: Request, env: Env, now: number, headers: Record<string, string>): Promise<Response> {
  const url = new URL(req.url);
  const parts = url.pathname.split("/").filter(Boolean); // ["v1", "devices", id, action]
  if (req.method === "GET" && parts.length === 0) return json({ ok: true, publicKey: env.VAPID_PUBLIC_KEY }, 200, headers);
  if (parts[0] !== "v1" || parts[1] !== "devices") throw new HttpError(404, "Not found");
  const id = parts[2];
  const action = parts[3];

  if (req.method === "POST" && !id) {
    const body = await readJson(req);
    const sub = validateSubscription(body.subscription);
    const newId = b64urlEncode(crypto.getRandomValues(new Uint8Array(12)));
    const secret = b64urlEncode(crypto.getRandomValues(new Uint8Array(32)));
    await env.DB.prepare("INSERT INTO devices (id, secret_hash, endpoint, p256dh, auth, created_at, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(newId, await sha256Hex(secret), sub.endpoint, sub.p256dh, sub.auth, now, now).run();
    return json({ id: newId, secret }, 201, headers);
  }
  if (!id || !/^[\w-]{8,40}$/.test(id)) throw new HttpError(404, "Not found");

  if (req.method === "PUT" && !action) {
    await authDevice(req, env, id, now);
    const body = await readJson(req);
    if (!Array.isArray(body.jobs) || body.jobs.length > MAX_JOBS) throw new HttpError(400, "Invalid jobs");
    const jobs = body.jobs.map((j) => validateJob(j, now));
    const stmts: D1Statement[] = [];
    if (body.subscription !== undefined) {
      const sub = validateSubscription(body.subscription);
      stmts.push(env.DB.prepare("UPDATE devices SET endpoint = ?, p256dh = ?, auth = ? WHERE id = ?").bind(sub.endpoint, sub.p256dh, sub.auth, id));
    }
    stmts.push(env.DB.prepare("DELETE FROM jobs WHERE device_id = ?").bind(id), ...jobInserts(env, id, jobs));
    await env.DB.batch(stmts);
    return json({ jobs: jobs.length }, 200, headers);
  }
  if (req.method === "POST" && action === "snooze") {
    await authDevice(req, env, id, now);
    const body = await readJson(req);
    const minutes = typeof body.minutes === "number" ? Math.min(120, Math.max(5, Math.round(body.minutes))) : 10;
    const job = validateJob({ ...(body.job as object), at: now }, now);
    await env.DB.batch(jobInserts(env, id, [{ ...job, at: now + minutes * 60_000 }]));
    return json({ at: now + minutes * 60_000 }, 200, headers);
  }
  if (req.method === "POST" && action === "test") {
    const dev = await authDevice(req, env, id, now);
    const status = await sendPush(dev, {
      kind: "test", title: "Notifications are working 🎉", body: "fit&health can now remind you, even when the app is closed.", tag: "test", url: "/me/notifications",
    }, vapidOf(env), { urgency: "high", ttl: 600 });
    if (status === 404 || status === 410) await forget(env, id);
    return json({ status }, status < 300 ? 200 : 502, headers);
  }
  if (req.method === "DELETE" && !action) {
    await authDevice(req, env, id, now);
    await forget(env, id);
    return json(null, 204, headers);
  }
  throw new HttpError(404, "Not found");
}

async function forget(env: Env, id: string) {
  await env.DB.batch([env.DB.prepare("DELETE FROM jobs WHERE device_id = ?").bind(id), env.DB.prepare("DELETE FROM devices WHERE id = ?").bind(id)]);
}

/** Send what's due. Exported for tests. */
export async function sendDue(env: Env, now: number): Promise<{ sent: number; dropped: number; failed: number }> {
  const rows = (await env.DB.prepare(
    "SELECT j.id, j.at, j.payload, d.id AS device_id, d.endpoint, d.p256dh, d.auth FROM jobs j JOIN devices d ON d.id = j.device_id WHERE j.at <= ? ORDER BY j.at LIMIT ?",
  ).bind(now, SEND_PER_RUN).all<{ id: number; at: number; payload: string; device_id: string; endpoint: string; p256dh: string; auth: string }>()).results;

  const vapid = vapidOf(env);
  const tokens = new Map<string, Promise<string>>(); // one VAPID token per push service per run
  const done: number[] = [];
  const gone = new Set<string>();
  let sent = 0, dropped = 0, failed = 0;

  await Promise.all(rows.map(async (r) => {
    if (r.at < now - STALE_MS) { dropped++; done.push(r.id); return; }
    const aud = new URL(r.endpoint).origin;
    if (!tokens.has(aud)) tokens.set(aud, vapidAuthorization(r.endpoint, vapid, now));
    const job = JSON.parse(r.payload) as Job;
    try {
      const status = await sendPush(r, { kind: job.kind, title: job.title, body: job.body, tag: job.tag, url: job.url, actions: job.actions, at: job.at },
        vapid, { authorization: await tokens.get(aud)!, urgency: job.urgent ? "high" : "normal", ttl: 1800 });
      if (status === 404 || status === 410) gone.add(r.device_id);
      if (status < 300) sent++; else failed++;
      // Retry next minute only when the push service is busy or down.
      if (!(status === 429 || status >= 500)) done.push(r.id);
    } catch {
      failed++;
    }
  }));

  const stmts = done.map((id) => env.DB.prepare("DELETE FROM jobs WHERE id = ?").bind(id));
  for (const d of gone) stmts.push(env.DB.prepare("DELETE FROM jobs WHERE device_id = ?").bind(d), env.DB.prepare("DELETE FROM devices WHERE id = ?").bind(d));
  // Phones that haven't checked in for two months are forgotten.
  stmts.push(env.DB.prepare("DELETE FROM jobs WHERE device_id IN (SELECT id FROM devices WHERE last_seen < ?)").bind(now - FORGET_AFTER),
    env.DB.prepare("DELETE FROM devices WHERE last_seen < ?").bind(now - FORGET_AFTER));
  await env.DB.batch(stmts);
  return { sent, dropped, failed };
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const headers = cors(req, env);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
    try {
      return await handle(req, env, Date.now(), headers);
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      return json({ error: e instanceof HttpError ? e.message : "Server error" }, status, headers);
    }
  },
  async scheduled(_controller: unknown, env: Env, ctx: Ctx): Promise<void> {
    ctx.waitUntil(sendDue(env, Date.now()));
  },
};
