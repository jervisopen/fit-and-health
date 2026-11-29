import { test } from "node:test";
import assert from "node:assert/strict";
import "./lib/seeds-node.ts";
import { openDatabase } from "../../apps/server/src/db/index.ts";
import { migrate } from "../../apps/server/src/db/migrate.ts";
import { searchFoods } from "../../apps/server/src/foods/search.ts";
import { getFoodDetail } from "../../apps/server/src/foods/repo.ts";
import { replaceCommunityFoods, writeGenericUnits, writeSynonyms } from "./build-core.ts";
import type { CommunityFile } from "../../packages/shared/src/community.ts";

function freshDb() {
  const db = openDatabase(":memory:");
  migrate(db);
  writeGenericUnits(db);
  writeSynonyms(db);
  return db;
}

const file = (version: string, foods: CommunityFile["foods"]): CommunityFile => ({ version, foods });
const vadi = {
  id: "abc123", name: "Kothimbir vadi", brand: null, isVeg: true, servingName: "piece", servingWeightG: 40,
  per100g: { energy_kcal: 238, protein_g: 7.5, carbs_g: 27.5, fat_g: 11.3, fibre_g: 5 }, addedAt: 1,
};

test("approved community foods are searchable with their serving, and updates replace them", () => {
  const db = freshDb();
  assert.equal(replaceCommunityFoods(db, file("1", [vadi])), 1);
  const hit = searchFoods(db, "kothimbir")[0]!;
  assert.equal(hit.name, "Kothimbir vadi");
  assert.equal(hit.source, "community");
  const detail = getFoodDetail(db, hit.id)!;
  assert.equal(detail.defaultMeasureId, "community:abc123:m1");
  assert.deepEqual(detail.measures.find((m) => m.kind === "food")?.name, "piece");
  assert.equal(hit.kcalPerDefault, 95);

  // A later list without it (removed by the reviewer) takes it out; the version is remembered.
  replaceCommunityFoods(db, file("2", []));
  assert.equal(searchFoods(db, "kothimbir").length, 0);
  assert.equal((db.prepare("SELECT value FROM meta WHERE key = 'community_version'").get() as { value: string }).value, "2");
});
