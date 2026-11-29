/** Shared bits for the Worker's routes. */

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
  /** Secret: the password for /admin (review requested and shared foods). Optional. */
  ADMIN_TOKEN?: string;
};

export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export const str = (v: unknown, max: number, name: string): string => {
  if (typeof v !== "string" || v.length > max) throw new HttpError(400, `Invalid ${name}`);
  return v;
};

export async function sha256Hex(s: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  return Array.from(d, (b) => b.toString(16).padStart(2, "0")).join("");
}

export const json = (data: unknown, status: number, headers: Record<string, string>) =>
  new Response(data === null ? null : JSON.stringify(data), { status, headers: { ...headers, ...(data === null ? {} : { "Content-Type": "application/json" }) } });

export async function readJson(req: Request): Promise<Record<string, unknown>> {
  const text = await req.text();
  if (text.length > 256 * 1024) throw new HttpError(413, "Too large");
  try { return JSON.parse(text || "{}") as Record<string, unknown>; } catch { throw new HttpError(400, "Invalid JSON"); }
}
