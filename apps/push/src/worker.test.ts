import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker, { sendDue, type D1Database, type D1Statement, type Env } from "./worker.ts";
import { b64urlDecode, b64urlEncode, concat, encryptPayload, hkdf, type KeyPair } from "./webpush.ts";

// ── D1 on node:sqlite ───────────────────────────────────────────────────────────────────────
function d1(db: DatabaseSync): D1Database {
  const stmt = (sql: string, params: unknown[] = []): D1Statement => ({
    bind: (...p) => stmt(sql, p),
    first: async <T>() => (db.prepare(sql).get(...(params as never[])) ?? null) as T | null,
    all: async <T>() => ({ results: db.prepare(sql).all(...(params as never[])) as T[] }),
    run: async () => db.prepare(sql).run(...(params as never[])),
  });
  return {
    prepare: (sql) => stmt(sql),
    batch: async (stmts) => {
      db.exec("BEGIN");
      try { for (const s of stmts) await s.run(); db.exec("COMMIT"); } catch (e) { db.exec("ROLLBACK"); throw e; }
      return [];
    },
  };
}

// ── The receiving side of RFC 8291, written straight from the spec ─────────────────────────
async function decrypt(body: Uint8Array, uaKeys: KeyPair, authSecret: Uint8Array): Promise<string> {
  const salt = body.slice(0, 16);
  const idLen = body[20]!;
  const asPublic = body.slice(21, 21 + idLen);
  const ciphertext = body.slice(21 + idLen);
  const uaPublic = new Uint8Array(await crypto.subtle.exportKey("raw", uaKeys.publicKey));
  const asKey = await crypto.subtle.importKey("raw", asPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: asKey }, uaKeys.privateKey, 256));
  const te = new TextEncoder();
  const ikm = await hkdf(authSecret, shared, concat(te.encode("WebPush: info\0"), uaPublic, asPublic), 32);
  const cek = await hkdf(salt, ikm, te.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, te.encode("Content-Encoding: nonce\0"), 12);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["decrypt"]);
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce }, key, ciphertext));
  assert.equal(plain.at(-1), 2, "last-record delimiter");
  return new TextDecoder().decode(plain.slice(0, -1));
}

async function makeEnv() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8"));
  const vapid = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const env: Env = {
    DB: d1(db),
    ALLOWED_ORIGINS: "https://fit.example.app, http://localhost:4173",
    VAPID_PUBLIC_KEY: b64urlEncode(new Uint8Array(await crypto.subtle.exportKey("raw", vapid.publicKey))),
    VAPID_PRIVATE_JWK: JSON.stringify(await crypto.subtle.exportKey("jwk", vapid.privateKey)),
    VAPID_SUBJECT: "https://github.com/jervisopen/fit-and-health",
  };
  const ua = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const auth = crypto.getRandomValues(new Uint8Array(16));
  const subscription = {
    endpoint: "https://fcm.googleapis.com/fcm/send/abc123",
    keys: { p256dh: b64urlEncode(new Uint8Array(await crypto.subtle.exportKey("raw", ua.publicKey))), auth: b64urlEncode(auth) },
  };
  return { db, env, vapid, ua, auth, subscription };
}

const call = (env: Env, method: string, path: string, body?: unknown, secret?: string) =>
  worker.fetch(new Request(`https://push.example.workers.dev${path}`, {
    method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: { Origin: "https://fit.example.app", ...(secret ? { Authorization: `Bearer ${secret}` } : {}) },
  }), env);

let sentRequests: { url: string; headers: Headers; body: Uint8Array }[] = [];
let pushStatus = 201;
const realFetch = globalThis.fetch;
beforeEach(() => {
  sentRequests = [];
  pushStatus = 201;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    sentRequests.push({ url: String(input), headers: new Headers(init?.headers), body: new Uint8Array(init?.body as ArrayBuffer) });
    return new Response(null, { status: pushStatus });
  }) as typeof fetch;
});
afterEach(() => { globalThis.fetch = realFetch; });

test("encryption round-trips with the receiver's keys (RFC 8291)", async () => {
  const { ua, auth, subscription } = await makeEnv();
  const body = await encryptPayload(subscription.keys, new TextEncoder().encode('{"title":"Hi 🎉"}'));
  assert.equal(new DataView(body.buffer).getUint32(16), 4096);
  assert.equal(await decrypt(body, ua, auth), '{"title":"Hi 🎉"}');
});

test("register, upload reminders, and the cron sends only what's due, encrypted and signed", async () => {
  const { env, ua, auth, subscription, vapid, db } = await makeEnv();
  const reg = await call(env, "POST", "/v1/devices", { subscription });
  assert.equal(reg.status, 201);
  assert.equal(reg.headers.get("Access-Control-Allow-Origin"), "https://fit.example.app");
  const { id, secret } = await reg.json() as { id: string; secret: string };

  const now = Date.now();
  const jobs = [
    { at: now + 60_000, kind: "fast_done", title: "🎉 Fast complete: 16 h", body: "Well done.", tag: "fast-1", url: "/fasting", urgent: true },
    { at: now + 3_600_000, kind: "water", title: "Water", body: "Drink", tag: "water", url: "/trackers/water", actions: [{ action: "water", title: "+1 glass" }] },
  ];
  const put = await call(env, "PUT", `/v1/devices/${id}`, { jobs }, secret);
  assert.equal(put.status, 200);

  // Nothing due yet.
  assert.deepEqual(await sendDue(env, now), { sent: 0, dropped: 0, failed: 0 });
  // A minute later the first one goes out.
  assert.deepEqual(await sendDue(env, now + 61_000), { sent: 1, dropped: 0, failed: 0 });
  const req = sentRequests[0]!;
  assert.equal(req.url, subscription.endpoint);
  assert.equal(req.headers.get("Content-Encoding"), "aes128gcm");
  assert.equal(req.headers.get("Urgency"), "high");
  const payload = JSON.parse(await decrypt(req.body, ua, auth));
  assert.equal(payload.title, "🎉 Fast complete: 16 h");
  assert.equal(payload.url, "/fasting");

  // VAPID: a valid ES256 signature by our key, for the push service's origin.
  const [, t, k] = /^vapid t=([^,]+), k=(.+)$/.exec(req.headers.get("Authorization")!)!;
  assert.equal(k, env.VAPID_PUBLIC_KEY);
  const [h, c, s] = t!.split(".");
  const claims = JSON.parse(new TextDecoder().decode(b64urlDecode(c!)));
  assert.equal(claims.aud, "https://fcm.googleapis.com");
  assert.ok(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, vapid.publicKey, b64urlDecode(s!), new TextEncoder().encode(`${h}.${c}`)));

  // Sent jobs are gone; the later one remains.
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM jobs").get() as { n: number }).n, 1);
});

test("uploading again replaces the list; unknown or wrong secrets are refused", async () => {
  const { env, subscription, db } = await makeEnv();
  const { id, secret } = await (await call(env, "POST", "/v1/devices", { subscription })).json() as { id: string; secret: string };
  const now = Date.now();
  const job = { at: now + 600_000, kind: "meal", title: "Lunch", body: "Log it", tag: "m", url: "/" };
  await call(env, "PUT", `/v1/devices/${id}`, { jobs: [job, job, job] }, secret);
  await call(env, "PUT", `/v1/devices/${id}`, { jobs: [job] }, secret);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM jobs").get() as { n: number }).n, 1);
  assert.equal((await call(env, "PUT", `/v1/devices/${id}`, { jobs: [] }, "wrong")).status, 404);
  assert.equal((await call(env, "DELETE", `/v1/devices/${id}`, undefined, secret)).status, 204);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM devices").get() as { n: number }).n, 0);
});

test("refuses non-push endpoints, bad urls and far-future times", async () => {
  const { env, subscription } = await makeEnv();
  const evil = await call(env, "POST", "/v1/devices", { subscription: { ...subscription, endpoint: "https://evil.example.com/x" } });
  assert.equal(evil.status, 400);
  const { id, secret } = await (await call(env, "POST", "/v1/devices", { subscription })).json() as { id: string; secret: string };
  const now = Date.now();
  const bad = [
    { at: now + 60_000, kind: "x", title: "t", body: "b", tag: "t", url: "https://evil.example.com" },
    { at: now + 60 * 24 * 3_600_000, kind: "x", title: "t", body: "b", tag: "t", url: "/" },
  ];
  for (const j of bad) assert.equal((await call(env, "PUT", `/v1/devices/${id}`, { jobs: [j] }, secret)).status, 400);
});

test("a subscription the push service says is gone (410) is forgotten; stale jobs are dropped", async () => {
  const { env, subscription, db } = await makeEnv();
  const { id, secret } = await (await call(env, "POST", "/v1/devices", { subscription })).json() as { id: string; secret: string };
  const now = Date.now();
  await call(env, "PUT", `/v1/devices/${id}`, { jobs: [
    { at: now - 50 * 60_000, kind: "x", title: "old", body: "b", tag: "a", url: "/" },
    { at: now, kind: "x", title: "now", body: "b", tag: "b", url: "/" },
  ] }, secret);
  pushStatus = 410;
  const r = await sendDue(env, now + 1000);
  assert.deepEqual(r, { sent: 0, dropped: 1, failed: 1 });
  assert.equal(sentRequests.length, 1);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM devices").get() as { n: number }).n, 0);
});

test("other sites can't read responses (no CORS header for unknown origins)", async () => {
  const { env } = await makeEnv();
  const res = await worker.fetch(new Request("https://push.example.workers.dev/", { headers: { Origin: "https://other.example" } }), env);
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), null);
});
