import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_NOTIFY_PREFS, normalizePrefs, planNotifications, type NotifyPrefs, type PlanInput } from "./notify.ts";
import type { FastingPlanDTO, FastingStatusDTO } from "./fasting.ts";
import type { MedicineDTO } from "./health.ts";
import { HOUR, zonedTimeToMs } from "./time.ts";

const TZ = "Asia/Kolkata";
// Sunday 29 Nov 2026, 06:00 IST.
const NOW = zonedTimeToMs("2026-11-29", 6 * 60, TZ);
const ist = (date: string, h: number, m = 0) => zonedTimeToMs(date, h * 60 + m, TZ);

const plan: FastingPlanDTO = {
  id: "p", presetKey: "16:8", mode: "schedule", fastingHours: 16, eatingHours: 8, startsAtMin: 20 * 60,
  timezone: TZ, createdAt: NOW - 10 * 24 * HOUR, endedAt: null,
};
const fasting: FastingStatusDTO = {
  now: NOW, plan, state: "fasting",
  fast: { logId: null, startedAt: ist("2026-11-28", 20), targetEndAt: ist("2026-11-29", 12), origin: "auto" },
  eating: null, lastFast: null,
};

function input(over: Partial<PlanInput> = {}, kinds: Partial<NotifyPrefs["kinds"]> = {}): PlanInput {
  return {
    now: NOW, tz: TZ, prefs: { ...DEFAULT_NOTIFY_PREFS, kinds: { ...DEFAULT_NOTIFY_PREFS.kinds, ...kinds } },
    fasting, longestFastMs: 16 * HOUR, streak: 0, fastDoneToday: false,
    meals: [{ code: "B", name: "Breakfast", timeMin: 8 * 60, enabled: true }, { code: "L", name: "Lunch", timeMin: 13 * 60 + 30, enabled: true }],
    loggedMealsToday: [], water: { ml: 0, goalMl: 2500 }, stepsToday: false, sleepToday: false, weighedToday: false,
    medicines: [], dosesDoneToday: [], lastBackupAt: NOW, ...over,
  };
}

test("a running 16:8 fast gets 1 hour left and complete, then daily start-soon reminders", () => {
  const jobs = planNotifications(input());
  const today = jobs.filter((j) => j.at < ist("2026-11-29", 23));
  assert.deepEqual(today.map((j) => [j.kind, j.at]), [
    ["fast_hour_left", ist("2026-11-29", 11)],
    ["fast_done", ist("2026-11-29", 12)],
    ["fast_soon", ist("2026-11-29", 19, 30)],
  ]);
  // A week ahead: 7 more scheduled fasts each with soon / hour left / done.
  assert.equal(jobs.filter((j) => j.kind === "fast_soon").length, 7);
  assert.ok(jobs.every((j, i) => i === 0 || jobs[i - 1]!.at <= j.at), "sorted");
});

test("auto-tracked fasts never get the 'still fasting?' nudge, manual ones do, with an End button", () => {
  assert.equal(planNotifications(input()).filter((j) => j.kind === "fast_overdue").length, 0);
  const manual: FastingStatusDTO = { ...fasting, plan: null, fast: { ...fasting.fast!, origin: "manual" } };
  const jobs = planNotifications(input({ fasting: manual }));
  const overdue = jobs.find((j) => j.kind === "fast_overdue")!;
  assert.equal(overdue.at, ist("2026-11-29", 16));
  assert.deepEqual(overdue.actions?.map((x) => x.action), ["end", "snooze"]);
});

test("a fast longer than any before is called a record", () => {
  const done = planNotifications(input({ longestFastMs: 14 * HOUR })).find((j) => j.kind === "fast_done")!;
  assert.match(done.body, /longest fast yet/);
  const plain = planNotifications(input({ longestFastMs: 16 * HOUR })).find((j) => j.kind === "fast_done")!;
  assert.doesNotMatch(plain.body, /longest/);
});

test("meal reminders skip meals already logged today", () => {
  const jobs = planNotifications(input({ loggedMealsToday: ["B"] }, { meal: true }));
  const todays = jobs.filter((j) => j.kind === "meal" && j.tag.includes("2026-11-29"));
  assert.deepEqual(todays.map((j) => j.title), ["Lunch time 🍛"]);
  assert.ok(jobs.some((j) => j.tag === "meal-2026-11-30-B"), "tomorrow's breakfast still reminded");
});

test("quiet hours drop water at night but never fast-complete or medicines", () => {
  const med: MedicineDTO = {
    id: "m1", name: "Metformin", dose: "500 mg", times: [23 * 60], days: null, asNeeded: false,
    startDate: "2026-11-01", endDate: null, notes: null, timezone: TZ, active: true,
  };
  const prefs = { water: { fromMin: 6 * 60, toMin: 23 * 60, everyMin: 60 * 4 } };
  const jobs = planNotifications(input({ medicines: [med], prefs: { ...normalizePrefs(prefs), kinds: { ...DEFAULT_NOTIFY_PREFS.kinds, water: true } } }));
  const water = jobs.filter((j) => j.kind === "water" && j.at < ist("2026-11-30", 0));
  assert.deepEqual(water.map((j) => j.at), [ist("2026-11-29", 10), ist("2026-11-29", 14), ist("2026-11-29", 18)]);
  const meds = jobs.filter((j) => j.kind === "medicine");
  assert.equal(meds[0]!.at, ist("2026-11-29", 23));
  assert.equal(meds[0]!.title, "💊 Time for Metformin");
  assert.equal(meds.length, 7);
});

test("doses already taken today aren't reminded; water stops once the goal is reached", () => {
  const med: MedicineDTO = {
    id: "m1", name: "Vitamin D", dose: null, times: [9 * 60, 21 * 60], days: null, asNeeded: false,
    startDate: "2026-11-01", endDate: null, notes: null, timezone: TZ, active: true,
  };
  const jobs = planNotifications(input({ medicines: [med], dosesDoneToday: ["m1@540"], water: { ml: 2500, goalMl: 2500 } }, { water: true }));
  const todayMeds = jobs.filter((j) => j.kind === "medicine" && j.tag.includes("2026-11-29"));
  assert.deepEqual(todayMeds.map((j) => j.at), [ist("2026-11-29", 21)]);
  assert.equal(jobs.filter((j) => j.kind === "water" && j.at < ist("2026-11-30", 0)).length, 0);
  assert.ok(jobs.some((j) => j.kind === "water" && j.at > ist("2026-11-30", 0)));
});

test("streak reminder only when a streak is at stake today", () => {
  assert.equal(planNotifications(input({ streak: 0 })).filter((j) => j.kind === "streak").length, 0);
  assert.equal(planNotifications(input({ streak: 5, fastDoneToday: true })).filter((j) => j.kind === "streak").length, 0);
  const s = planNotifications(input({ streak: 5 })).find((j) => j.kind === "streak")!;
  assert.equal(s.at, ist("2026-11-29", 19));
  assert.match(s.title, /5-day streak/);
});

test("backup reminder 30 days after the last backup, at 10 AM", () => {
  const last = ist("2026-11-05", 15);
  const b = planNotifications(input({ lastBackupAt: last })).find((j) => j.kind === "backup")!;
  assert.equal(b.at, ist("2026-12-05", 10));
  // Overdue by more than a cycle: the next 30-day mark.
  const old = planNotifications(input({ lastBackupAt: ist("2026-09-01", 9) })).find((j) => j.kind === "backup")!;
  assert.equal(old.at, ist("2026-11-30", 10), "Oct 1, Oct 31, then Nov 30");
});

test("everything off sends nothing", () => {
  const kinds = Object.fromEntries(Object.keys(DEFAULT_NOTIFY_PREFS.kinds).map((k) => [k, false]));
  assert.deepEqual(planNotifications(input({}, kinds)), []);
});

test("normalizePrefs keeps saved choices and fills in new ones", () => {
  const p = normalizePrefs({ kinds: { water: true } as NotifyPrefs["kinds"], quiet: null });
  assert.equal(p.kinds.water, true);
  assert.equal(p.kinds.fast_done, true);
  assert.equal(p.quiet, null);
});
