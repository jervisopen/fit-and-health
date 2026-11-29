/**
 * Community foods: users request foods they can't find and share foods they've made, the
 * maintainer reviews them, and approved foods reach every app. Shared by the app and the sender.
 */
import type { NutrientValues } from "./nutrients.ts";

/** Nutrients a shared food can carry (per serving as typed by the user). */
export const SHARED_NUTRIENTS = ["energy_kcal", "protein_g", "carbs_g", "fat_g", "fibre_g", "sugar_g", "sodium_mg"] as const;
export type SharedNutrient = (typeof SHARED_NUTRIENTS)[number];

export const FOOD_VALUE_SOURCES = ["label", "recipe", "website", "other"] as const;
export type FoodValueSource = (typeof FOOD_VALUE_SOURCES)[number];
export const FOOD_VALUE_SOURCE_LABEL: Record<FoodValueSource, string> = {
  label: "Packet label", recipe: "My own recipe", website: "A website or book", other: "Something else",
};

export type FoodSubmission = {
  name: string;
  brand?: string | null;
  isVeg?: boolean | null;
  servingName: string;
  servingWeightG: number;
  perServing: Partial<Record<SharedNutrient, number>>;
  source: FoodValueSource;
  /** Where exactly (a link, a book, "Haldiram's packet, 2025"). */
  sourceNote?: string | null;
};

export type CommunityFood = {
  id: string;
  name: string;
  brand: string | null;
  isVeg: boolean | null;
  servingName: string;
  servingWeightG: number;
  per100g: NutrientValues;
  addedAt: number;
};
export type CommunityFile = { version: string; foods: CommunityFood[] };

export type FoodRequestBody = { term: string; voter: string };
export type FoodSubmissionBody = { food: FoodSubmission; voter: string; consent: true };

/** One key per requested food, so "Thepla", "thepla " and "THEPLA" count together. */
export function requestKey(term: string): string {
  return term.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim().replace(/\s+/g, " ");
}

export function cleanTerm(term: string): string | null {
  const t = term.normalize("NFKC").replace(/\s+/g, " ").trim();
  const k = requestKey(t);
  return k.length >= 2 && t.length <= 60 ? t : null;
}

const round = (n: number, dp = 1) => Math.round(n * 10 ** dp) / 10 ** dp;

/** Values per 100 g from values per serving. */
export function per100g(s: Pick<FoodSubmission, "servingWeightG" | "perServing">): NutrientValues {
  const f = 100 / s.servingWeightG;
  const out: Record<string, number> = {};
  for (const k of SHARED_NUTRIENTS) {
    const v = s.perServing[k];
    if (typeof v === "number" && Number.isFinite(v)) out[k] = round(v * f, k === "sodium_mg" || k === "energy_kcal" ? 0 : 1);
  }
  return out as NutrientValues;
}

/**
 * Check a submission. Returns the cleaned food, or a message the user (or reviewer) can act on.
 * Catches typos like 1,600 kcal in a 30 g biscuit or more protein than the food weighs.
 */
export function checkSubmission(x: unknown): { ok: true; food: FoodSubmission; warnings: string[] } | { ok: false; error: string } {
  if (!x || typeof x !== "object") return { ok: false, error: "Missing food" };
  const o = x as Record<string, unknown>;
  const text = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
  const name = text(o.name, 80);
  if (name.length < 2) return { ok: false, error: "Give the food a name" };
  const servingName = text(o.servingName, 40) || "serving";
  const servingWeightG = Number(o.servingWeightG);
  if (!(servingWeightG >= 1 && servingWeightG <= 2000)) return { ok: false, error: "The serving should weigh between 1 g and 2 kg" };
  const ps = (o.perServing ?? {}) as Record<string, unknown>;
  const perServing: FoodSubmission["perServing"] = {};
  for (const k of SHARED_NUTRIENTS) {
    if (ps[k] === undefined || ps[k] === null || ps[k] === "") continue;
    const v = Number(ps[k]);
    if (!Number.isFinite(v) || v < 0) return { ok: false, error: `Check the ${k.replace(/_.*/, "")} value` };
    perServing[k] = v;
  }
  for (const k of ["energy_kcal", "protein_g", "carbs_g", "fat_g"] as const) {
    if (perServing[k] === undefined) return { ok: false, error: "Calories, protein, carbs and fat are needed" };
  }
  const source = FOOD_VALUE_SOURCES.includes(o.source as FoodValueSource) ? (o.source as FoodValueSource) : null;
  if (!source) return { ok: false, error: "Say where the values come from" };

  const g = perServing.protein_g! + perServing.carbs_g! + perServing.fat_g! + (perServing.fibre_g ?? 0);
  if (g > servingWeightG * 1.02) return { ok: false, error: "Protein, carbs, fat and fibre add up to more than the serving weighs" };
  const kcal100 = (perServing.energy_kcal! * 100) / servingWeightG;
  if (kcal100 > 902) return { ok: false, error: "That's more calories than pure fat has (900 kcal per 100 g). Check the serving weight." };

  const warnings: string[] = [];
  const estimate = 4 * perServing.protein_g! + 4 * perServing.carbs_g! + 9 * perServing.fat_g! + 2 * (perServing.fibre_g ?? 0);
  if (perServing.energy_kcal! > 20 && Math.abs(estimate - perServing.energy_kcal!) > Math.max(25, perServing.energy_kcal! * 0.25)) {
    warnings.push(`Calories (${round(perServing.energy_kcal!, 0)}) don't match the macros (about ${round(estimate, 0)} kcal).`);
  }
  return {
    ok: true,
    warnings,
    food: {
      name, brand: text(o.brand, 60) || null, isVeg: typeof o.isVeg === "boolean" ? o.isVeg : null,
      servingName, servingWeightG: round(servingWeightG), perServing, source, sourceNote: text(o.sourceNote, 200) || null,
    },
  };
}

export function toCommunityFood(id: string, s: FoodSubmission, addedAt: number): CommunityFood {
  return {
    id, name: s.name, brand: s.brand ?? null, isVeg: s.isVeg ?? null,
    servingName: s.servingName, servingWeightG: s.servingWeightG, per100g: per100g(s), addedAt,
  };
}
