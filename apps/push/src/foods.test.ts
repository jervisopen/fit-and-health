import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker from "./worker.ts";
import type { D1Database, D1Statement, Env } from "./http.ts";

function d1(db: DatabaseSync): D1Database {
  const stmt = (sql: string, params: unknown[] = []): D1Statement => ({
    bind: (...p) => stmt(sql, p),
    first: async <T>() => (db.prepare(sql).get(...(params as never[])) ?? null) as T | null,
    all: async <T>() => ({ results: db.prepare(sql).all(...(params as never[])) as T[] }),
    run: async () => db.prepare(sql).run(...(params as never[])),
  });
  return {
    prepare: (sql) => stmt(sql),
    batch: async (stmts) => { db.exec("BEGIN"); try { for (const s of stmts) await s.run(); db.exec("COMMIT"); } catch (e) { db.exec("ROLLBACK"); throw e; } return []; },
  };
}

function makeEnv(admin = "a-long-admin-password-123") {
  const db = new DatabaseSync(":memory:");
  for (const m of ["0001_init.sql", "0002_foods.sql"]) db.exec(readFileSync(new URL(`../migrations/${m}`, import.meta.url), "utf8"));
  const env: Env = { DB: d1(db), ALLOWED_ORIGINS: "https://fit.example.app", VAPID_PUBLIC_KEY: "x", VAPID_PRIVATE_JWK: "{}", VAPID_SUBJECT: "x", ADMIN_TOKEN: admin };
  return { db, env };
}

const call = async (env: Env, method: string, path: string, body?: unknown, auth?: string, extra: Record<string, string> = {}) => {
  const res = await worker.fetch(new Request(`https://push.example.workers.dev${path}`, {
    method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: { Origin: "https://fit.example.app", ...(auth ? { Authorization: `Bearer ${auth}` } : {}), ...extra },
  }), env);
  return { status: res.status, headers: res.headers, body: res.status === 204 || res.status === 304 ? null : await res.json().catch(() => null) as any };
};

const A = "voter-aaaaaaaaaaaaaaaa", B = "voter-bbbbbbbbbbbbbbbb";
const thepla = {
  name: "Methi thepla", brand: null, isVeg: true, servingName: "thepla", servingWeightG: 40,
  perServing: { energy_kcal: 120, protein_g: 3, carbs_g: 16, fat_g: 5, fibre_g: 2 }, source: "recipe", sourceNote: "Home recipe",
};

test("requests count each person once, whatever the spelling", async () => {
  const { env } = makeEnv();
  assert.equal((await call(env, "POST", "/v1/foods/requests", { term: "Thepla", voter: A })).body.voters, 1);
  assert.equal((await call(env, "POST", "/v1/foods/requests", { term: " thepla ", voter: A })).body.already, true);
  const r = await call(env, "POST", "/v1/foods/requests", { term: "THEPLA!", voter: B });
  assert.equal(r.body.voters, 2);
  assert.equal(r.headers.get("Access-Control-Allow-Origin"), "https://fit.example.app");
  assert.equal((await call(env, "POST", "/v1/foods/requests", { term: "x", voter: A })).status, 400);
  assert.equal((await call(env, "POST", "/v1/foods/requests", { term: "dosa", voter: "short" })).status, 400);
});

test("shared foods wait for review; approving puts them in everyone's list", async () => {
  const { env } = makeEnv();
  await call(env, "POST", "/v1/foods/requests", { term: "methi thepla", voter: B });
  assert.equal((await call(env, "POST", "/v1/foods/submissions", { food: thepla, voter: A })).status, 400, "consent needed");
  const sub = await call(env, "POST", "/v1/foods/submissions", { food: thepla, voter: A, consent: true });
  assert.equal(sub.status, 201);

  // Not public until approved.
  assert.deepEqual((await call(env, "GET", "/v1/foods/community")).body.foods, []);

  // Review needs the password.
  assert.equal((await call(env, "GET", "/v1/admin/overview")).status, 401);
  assert.equal((await call(env, "GET", "/v1/admin/overview", undefined, "wrong-password-xxxxxx")).status, 401);
  const ov = await call(env, "GET", "/v1/admin/overview", undefined, "a-long-admin-password-123");
  assert.equal(ov.body.submissions[0].status, "pending");
  assert.deepEqual(ov.body.submissions[0].warnings, []);

  // Approve with a correction (the reviewer fixes the serving weight).
  const ok = await call(env, "POST", `/v1/admin/submissions/${sub.body.id}`, { action: "approve", food: { ...thepla, servingWeightG: 45 } }, "a-long-admin-password-123");
  assert.equal(ok.status, 200);
  const file = await call(env, "GET", "/v1/foods/community");
  assert.equal(file.body.foods.length, 1);
  assert.equal(file.body.foods[0].name, "Methi thepla");
  assert.equal(file.body.foods[0].per100g.energy_kcal, 267); // 120 kcal per 45 g
  const etag = file.headers.get("ETag")!;
  assert.equal((await call(env, "GET", "/v1/foods/community", undefined, undefined, { "If-None-Match": etag })).status, 304);

  // The matching request is marked as added.
  const after = await call(env, "GET", "/v1/admin/overview", undefined, "a-long-admin-password-123");
  assert.equal(after.body.requests.find((r: { key: string }) => r.key === "methi thepla").status, "added");

  // Removing it changes the version, so apps pick that up.
  assert.equal((await call(env, "DELETE", `/v1/admin/community/${sub.body.id}`, undefined, "a-long-admin-password-123")).status, 204);
  const gone = await call(env, "GET", "/v1/foods/community", undefined, undefined, { "If-None-Match": etag });
  assert.equal(gone.status, 200);
  assert.deepEqual(gone.body.foods, []);
});

test("impossible values are refused with a clear reason", async () => {
  const { env } = makeEnv();
  const bad = await call(env, "POST", "/v1/foods/submissions", { food: { ...thepla, perServing: { ...thepla.perServing, energy_kcal: 1200 } }, voter: A, consent: true });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /900 kcal/);
  const heavy = await call(env, "POST", "/v1/foods/submissions", { food: { ...thepla, perServing: { ...thepla.perServing, protein_g: 60 } }, voter: A, consent: true });
  assert.match(heavy.body.error, /more than the serving weighs/);
});

test("the review page works only with ADMIN_TOKEN set, and is served as HTML", async () => {
  const { env } = makeEnv("");
  assert.equal((await call(env, "GET", "/v1/admin/overview", undefined, "anything-long-enough")).status, 503);
  const res = await worker.fetch(new Request("https://push.example.workers.dev/admin"), env);
  assert.equal(res.headers.get("Content-Type"), "text/html; charset=utf-8");
  assert.match(await res.text(), /Food review/);
});

test("people can share at most 10 foods a day", async () => {
  const { env } = makeEnv();
  for (let i = 0; i < 10; i++) assert.equal((await call(env, "POST", "/v1/foods/submissions", { food: { ...thepla, name: `Food ${i}` }, voter: A, consent: true })).status, 201);
  assert.equal((await call(env, "POST", "/v1/foods/submissions", { food: thepla, voter: A, consent: true })).status, 429);
});
