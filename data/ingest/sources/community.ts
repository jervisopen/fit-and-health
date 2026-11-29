/**
 * Community foods: shared by fit&health users and approved by the maintainer, downloaded from the
 * optional push sender (apps/push, GET /v1/foods/community). Shared freely (CC0) by their authors.
 */
import type { CommunityFile } from "../../../packages/shared/src/community.ts";
import type { FoodRecord } from "../lib/types.ts";

/** Below the bundled staples (5), above the USDA bulk (≤1). */
const COMMUNITY_RANK = 2;

export function communityRecords(file: CommunityFile): FoodRecord[] {
  return file.foods.map((f) => {
    const id = `community:${f.id}`;
    const names = [{ name: f.name, lang: "en", isPrimary: true }];
    if (f.brand) names.push({ name: `${f.brand} ${f.name}`, lang: "en", isPrimary: false });
    return {
      id, source: "community", sourceRef: f.id, name: f.name, brand: f.brand ?? undefined, category: "Shared by the community",
      isVeg: f.isVeg ?? undefined, rank: COMMUNITY_RANK, relevance: { breakfast: 0.5, lunch: 0.5, snack: 0.5, dinner: 0.5 },
      nutrients: f.per100g, names,
      measures: [{ id: `${id}:m1`, name: f.servingName, weightG: f.servingWeightG, rank: 1, isEstimated: false, source: "community" }],
      defaultMeasureId: `${id}:m1`,
    };
  });
}
