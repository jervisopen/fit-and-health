/**
 * Asking for missing foods and sharing your own (reviewed before anyone else sees them). Talks to
 * the optional push sender (VITE_PUSH_URL); without it, the buttons don't show.
 * Sent: the food's name or values, and a random contributor id kept on this phone (so one person
 * counts once). No account, no diary.
 */
import { requestKey, type FoodSubmission } from "../../../../packages/shared/src/community.ts";

const BASE = (import.meta.env.VITE_PUSH_URL as string | undefined)?.replace(/\/$/, "") ?? "";
export const communityAvailable = () => Boolean(BASE);

const read = <T,>(k: string, d: T): T => { try { const v = localStorage.getItem(k); return v ? (JSON.parse(v) as T) : d; } catch { return d; } };
const write = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } };

export function contributorId(): string {
  let id = read<string | null>("fh.contributor", null);
  if (!id) {
    id = Array.from(crypto.getRandomValues(new Uint8Array(18)), (b) => b.toString(36).padStart(2, "0")).join("").slice(0, 28);
    write("fh.contributor", id);
  }
  return id;
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${BASE}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `Couldn't send it (${res.status}). Try again later.`);
  return data;
}

/** Foods this phone already asked for (so the button shows "Requested"). */
export const requestedBefore = (term: string) => read<string[]>("fh.requested", []).includes(requestKey(term));

export async function requestFood(term: string): Promise<{ voters: number; already: boolean }> {
  const r = await post<{ voters: number; already: boolean }>("/v1/foods/requests", { term, voter: contributorId() });
  write("fh.requested", [...new Set([...read<string[]>("fh.requested", []), requestKey(term)])].slice(-300));
  return r;
}

/** Custom foods this phone has shared, by food id. */
export const sharedAt = (foodId: string): number | null => read<Record<string, number>>("fh.shared", {})[foodId] ?? null;

export async function shareFood(foodId: string, food: FoodSubmission): Promise<void> {
  await post("/v1/foods/submissions", { food, voter: contributorId(), consent: true });
  write("fh.shared", { ...read<Record<string, number>>("fh.shared", {}), [foodId]: Date.now() });
}
