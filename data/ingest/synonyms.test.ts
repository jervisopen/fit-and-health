import { test } from "node:test";
import assert from "node:assert/strict";
import "./lib/seeds-node.ts";
import { openDatabase } from "../../apps/server/src/db/index.ts";
import { migrate } from "../../apps/server/src/db/migrate.ts";
import { searchFoods } from "../../apps/server/src/foods/search.ts";
import { ensureSynonyms, writeGenericUnits, writeSynonyms } from "./build-core.ts";

function dbWith(names: string[]) {
  const db = openDatabase(":memory:");
  migrate(db);
  writeGenericUnits(db);
  names.forEach((name, i) => {
    db.prepare(`INSERT INTO foods (id, source, source_ref, name, rank, default_measure_id, energy_kcal) VALUES (?, 'indb', ?, ?, 1, 'gen:g', 100)`).run(`indb:${i}`, String(i), name);
    db.prepare("INSERT INTO food_names (food_id, name, lang, is_primary) VALUES (?, ?, 'en', 1)").run(`indb:${i}`, name);
  });
  return db;
}

test("Bengali names find the foods by their other names", () => {
  const db = dbWith(["Cucumber (kheera)", "Rice kheer (Chawal ki kheer)", "Poori", "Hilsa", "Rohu", "Bengal fish curry (Bengali machli curry)", "Rasgulla", "Egg curry (Anda curry)", "Plain rice, cooked (chawal)"]);
  writeSynonyms(db);
  const top = (q: string) => searchFoods(db, q)[0]?.name;
  assert.equal(top("payesh"), "Rice kheer (Chawal ki kheer)", "a whole-word synonym beats a prefix (kheer, not kheera)");
  assert.equal(top("luchi"), "Poori");
  assert.equal(top("ilish"), "Hilsa");
  assert.equal(top("rui"), "Rohu");
  assert.equal(top("macher jhol"), "Bengal fish curry (Bengali machli curry)");
  assert.equal(top("rosogolla"), "Rasgulla");
  assert.equal(top("dimer curry"), "Egg curry (Anda curry)");
  assert.equal(top("bhaat"), "Plain rice, cooked (chawal)");
});

test("diaries made before new names were added pick them up on start", () => {
  const db = dbWith(["Hilsa"]);
  db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('search_synonyms', '{}')").run();
  assert.equal(ensureSynonyms(db), true);
  assert.equal(ensureSynonyms(db), false, "nothing to do the second time");
  assert.equal(searchFoods(db, "ilish")[0]?.name, "Hilsa");
});
