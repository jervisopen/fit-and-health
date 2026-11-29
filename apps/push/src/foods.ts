/**
 * Community foods: requests ("I searched for thepla and it wasn't there"), shared foods waiting
 * for review, and the approved list every app downloads. Reviewing happens on /admin.
 */
import {
  checkSubmission, cleanTerm, requestKey, toCommunityFood, type CommunityFile, type CommunityFood, type FoodSubmission,
} from "../../../packages/shared/src/community.ts";
import { ADMIN_HTML } from "./admin.ts";
import { HttpError, json, readJson, sha256Hex, type D1Statement, type Env } from "./http.ts";

const DAY = 86_400_000;
const MAX_REQUESTS_PER_DAY = 40;
const MAX_SUBMISSIONS_PER_DAY = 10;
const MAX_PENDING = 2000;

async function voterHash(v: unknown): Promise<string> {
  if (typeof v !== "string" || !/^[\w-]{16,64}$/.test(v)) throw new HttpError(400, "Invalid contributor id");
  return sha256Hex(`fh-voter:${v}`);
}

const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(9)), (b) => b.toString(36).padStart(2, "0")).join("").slice(0, 14);

async function bumpVersion(env: Env, now: number): Promise<D1Statement> {
  return env.DB.prepare("INSERT OR REPLACE INTO kv (key, value) VALUES ('community_version', ?)").bind(String(now));
}

export async function communityFile(env: Env): Promise<CommunityFile> {
  const v = await env.DB.prepare("SELECT value FROM kv WHERE key = 'community_version'").first<{ value: string }>();
  const rows = (await env.DB.prepare("SELECT body FROM community_foods ORDER BY added_at").all<{ body: string }>()).results;
  return { version: v?.value ?? "0", foods: rows.map((r) => JSON.parse(r.body) as CommunityFood) };
}

async function requireAdmin(req: Request, env: Env) {
  const token = env.ADMIN_TOKEN ?? "";
  if (token.length < 16) throw new HttpError(503, "Set the ADMIN_TOKEN secret (16+ characters) to use the review page.");
  const given = req.headers.get("Authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if ((await sha256Hex(given)) !== (await sha256Hex(token))) throw new HttpError(401, "Wrong password");
}

/** Returns a response for /v1/foods/*, /v1/admin/* and /admin, or null for other paths. */
export async function handleFoods(req: Request, env: Env, now: number, parts: string[], headers: Record<string, string>): Promise<Response | null> {
  if (parts[0] === "admin" && parts.length === 1 && req.method === "GET") {
    return new Response(ADMIN_HTML, {
      headers: {
        "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Frame-Options": "DENY",
        "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'",
      },
    });
  }
  if (parts[0] !== "v1") return null;

  // ── Public ────────────────────────────────────────────────────────────────────────────────
  if (parts[1] === "foods") {
    if (req.method === "GET" && parts[2] === "community") {
      const file = await communityFile(env);
      // Apps send the version they have; an unchanged list costs a few bytes (and no CORS preflight).
      const since = new URL(req.url).searchParams.get("since");
      if (since && since === file.version) return json({ version: file.version, unchanged: true }, 200, { ...headers, "Cache-Control": "public, max-age=300" });
      const etag = `"${file.version}"`;
      const h = { ...headers, ETag: etag, "Cache-Control": "public, max-age=300" };
      if (req.headers.get("If-None-Match") === etag) return new Response(null, { status: 304, headers: h });
      return json(file, 200, h);
    }
    if (req.method === "POST" && parts[2] === "requests") {
      const body = await readJson(req);
      const term = cleanTerm(String(body.term ?? ""));
      if (!term) throw new HttpError(400, "Type the food's name (2 to 60 characters)");
      const voter = await voterHash(body.voter);
      const recent = await env.DB.prepare("SELECT COUNT(*) AS n FROM food_request_votes WHERE voter = ? AND at > ?").bind(voter, now - DAY).first<{ n: number }>();
      if ((recent?.n ?? 0) >= MAX_REQUESTS_PER_DAY) throw new HttpError(429, "That's a lot of requests today. Try again tomorrow.");
      const key = requestKey(term);
      const had = await env.DB.prepare("SELECT 1 AS x FROM food_request_votes WHERE key = ? AND voter = ?").bind(key, voter).first();
      if (!had) {
        await env.DB.batch([
          env.DB.prepare("INSERT INTO food_request_votes (key, voter, at) VALUES (?, ?, ?)").bind(key, voter, now),
          env.DB.prepare(`INSERT INTO food_requests (key, term, voters, first_at, last_at) VALUES (?, ?, 1, ?, ?)
                          ON CONFLICT(key) DO UPDATE SET voters = voters + 1, term = excluded.term, last_at = excluded.last_at`).bind(key, term, now, now),
        ]);
      }
      const row = await env.DB.prepare("SELECT voters, status FROM food_requests WHERE key = ?").bind(key).first<{ voters: number; status: string }>();
      return json({ voters: row?.voters ?? 1, status: row?.status ?? "open", already: !!had }, 200, headers);
    }
    if (req.method === "POST" && parts[2] === "submissions") {
      const body = await readJson(req);
      if (body.consent !== true) throw new HttpError(400, "Please agree to share the food freely");
      const checked = checkSubmission(body.food);
      if (!checked.ok) throw new HttpError(400, checked.error);
      const voter = await voterHash(body.voter);
      const recent = await env.DB.prepare("SELECT COUNT(*) AS n FROM food_submissions WHERE voter = ? AND created_at > ?").bind(voter, now - DAY).first<{ n: number }>();
      if ((recent?.n ?? 0) >= MAX_SUBMISSIONS_PER_DAY) throw new HttpError(429, "Thanks for all the foods! You can share more tomorrow.");
      const pending = await env.DB.prepare("SELECT COUNT(*) AS n FROM food_submissions WHERE status = 'pending'").first<{ n: number }>();
      if ((pending?.n ?? 0) >= MAX_PENDING) throw new HttpError(503, "The review queue is full right now. Please try again later.");
      const id = newId();
      await env.DB.prepare("INSERT INTO food_submissions (id, voter, body, created_at) VALUES (?, ?, ?, ?)").bind(id, voter, JSON.stringify(checked.food), now).run();
      return json({ id }, 201, headers);
    }
    throw new HttpError(404, "Not found");
  }

  // ── Review (password protected) ───────────────────────────────────────────────────────────
  if (parts[1] === "admin") {
    await requireAdmin(req, env);
    if (req.method === "GET" && parts[2] === "overview") {
      const requests = (await env.DB.prepare(
        "SELECT key, term, voters, status, first_at, last_at FROM food_requests ORDER BY status = 'open' DESC, voters DESC, last_at DESC LIMIT 400",
      ).all<{ key: string; term: string; voters: number; status: string; first_at: number; last_at: number }>()).results;
      const subs = (await env.DB.prepare(
        "SELECT id, status, body, created_at, reviewed_at, review_note FROM food_submissions ORDER BY status = 'pending' DESC, created_at DESC LIMIT 300",
      ).all<{ id: string; status: string; body: string; created_at: number; reviewed_at: number | null; review_note: string | null }>()).results;
      return json({
        requests: requests.map((r) => ({ key: r.key, term: r.term, voters: r.voters, status: r.status, firstAt: r.first_at, lastAt: r.last_at })),
        submissions: subs.map((s) => {
          const food = JSON.parse(s.body) as FoodSubmission;
          const c = checkSubmission(food);
          return { id: s.id, status: s.status, food, warnings: c.ok ? c.warnings : [c.error], createdAt: s.created_at, reviewedAt: s.reviewed_at, note: s.review_note };
        }),
        community: (await communityFile(env)).foods,
      }, 200, headers);
    }
    if (req.method === "POST" && parts[2] === "requests") {
      const body = await readJson(req);
      const status = String(body.status);
      if (!["open", "added", "dismissed"].includes(status)) throw new HttpError(400, "Invalid status");
      await env.DB.prepare("UPDATE food_requests SET status = ? WHERE key = ?").bind(status, String(body.key)).run();
      return json({ ok: true }, 200, headers);
    }
    if (req.method === "POST" && parts[2] === "submissions" && parts[3]) {
      const id = parts[3];
      const body = await readJson(req);
      const row = await env.DB.prepare("SELECT body, status FROM food_submissions WHERE id = ?").bind(id).first<{ body: string; status: string }>();
      if (!row) throw new HttpError(404, "No such submission");
      if (body.action === "reject") {
        await env.DB.prepare("UPDATE food_submissions SET status = 'rejected', reviewed_at = ?, review_note = ? WHERE id = ?")
          .bind(now, typeof body.note === "string" ? body.note.slice(0, 200) : null, id).run();
        return json({ ok: true }, 200, headers);
      }
      if (body.action === "approve") {
        const checked = checkSubmission(body.food ?? JSON.parse(row.body));
        if (!checked.ok) throw new HttpError(400, checked.error);
        const food = toCommunityFood(id, checked.food, now);
        await env.DB.batch([
          env.DB.prepare("UPDATE food_submissions SET status = 'approved', reviewed_at = ?, body = ? WHERE id = ?").bind(now, JSON.stringify(checked.food), id),
          env.DB.prepare("INSERT OR REPLACE INTO community_foods (id, body, added_at) VALUES (?, ?, ?)").bind(id, JSON.stringify(food), now),
          // A request for the same name is now answered.
          env.DB.prepare("UPDATE food_requests SET status = 'added' WHERE key = ? AND status = 'open'").bind(requestKey(food.name)),
          await bumpVersion(env, now),
        ]);
        return json({ ok: true, food }, 200, headers);
      }
      throw new HttpError(400, "Invalid action");
    }
    if (req.method === "DELETE" && parts[2] === "community" && parts[3]) {
      await env.DB.batch([env.DB.prepare("DELETE FROM community_foods WHERE id = ?").bind(parts[3]), await bumpVersion(env, now)]);
      return json(null, 204, headers);
    }
    throw new HttpError(404, "Not found");
  }
  return null;
}
