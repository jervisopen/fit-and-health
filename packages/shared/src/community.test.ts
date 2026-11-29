import { test } from "node:test";
import assert from "node:assert/strict";
import { checkSubmission, cleanTerm, per100g, requestKey } from "./community.ts";

test("request keys ignore case, spacing and punctuation", () => {
  assert.equal(requestKey("  Methi   Thepla! "), "methi thepla");
  assert.equal(requestKey("Sabudana-khichdi"), "sabudana khichdi");
  assert.equal(requestKey("ढोकला"), "ढोकला");
  assert.equal(cleanTerm("a"), null);
  assert.equal(cleanTerm(" poha  upma "), "poha upma");
});

test("values per serving become values per 100 g", () => {
  assert.deepEqual(per100g({ servingWeightG: 40, perServing: { energy_kcal: 120, protein_g: 3, carbs_g: 16, fat_g: 5, sodium_mg: 150 } }),
    { energy_kcal: 300, protein_g: 7.5, carbs_g: 40, fat_g: 12.5, sodium_mg: 375 });
});

test("submissions are cleaned, and odd values get a warning or a refusal", () => {
  const base = { name: "  Khakhra ", servingName: "piece", servingWeightG: 20, perServing: { energy_kcal: 90, protein_g: 2.5, carbs_g: 13, fat_g: 3.2 }, source: "label" };
  const ok = checkSubmission(base);
  assert.ok(ok.ok);
  assert.equal(ok.ok && ok.food.name, "Khakhra");
  assert.deepEqual(ok.ok && ok.warnings, []);

  const off = checkSubmission({ ...base, perServing: { ...base.perServing, energy_kcal: 300 } });
  assert.ok(!off.ok, "300 kcal in 20 g is more than pure fat");
  const mismatch = checkSubmission({ ...base, servingWeightG: 100, perServing: { ...base.perServing, energy_kcal: 200 } });
  assert.ok(mismatch.ok && mismatch.warnings[0]!.includes("don't match"));
  assert.ok(!checkSubmission({ ...base, source: "magic" }).ok);
  assert.ok(!checkSubmission({ ...base, perServing: { energy_kcal: 90 } }).ok);
});
