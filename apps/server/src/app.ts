import { Hono, type Context } from "hono";
import type { Db } from "./db/types.ts";
import { z } from "zod";
import { MEAL_CODES, type MealTypeCode } from "../../../packages/shared/src/meals.ts";
import { NUTRIENT_KEYS } from "../../../packages/shared/src/nutrients.ts";
import { searchFoods } from "./foods/search.ts";
import {
  deleteCustomFood, getFoodDetail, listCustomFoods, NotFoundError, recentFoods, upsertCustomFood, ValidationError,
} from "./foods/repo.ts";
import { lookupBarcode, type OffFetcher } from "./foods/barcode.ts";
import {
  copyMeal, createLog, daySummaries, deleteLog, getDiaryDay, getLog, getSettings, setGoals, setMealSettings,
  setProfile, updateLog,
} from "./diary/repo.ts";
import {
  activePlan, deleteFast, endFast, endPlan, getStatus, history, planIcs, setPlan, startFast, updateFast,
} from "./fasting/repo.ts";
import { isValidTimeZone } from "../../../packages/shared/src/time.ts";
import { bodyLimit } from "hono/body-limit";
import { MAX_IMAGE_BYTES, SnapService } from "./snap/repo.ts";
import { appVision, envVisionConfig, readSavedVisionConfig, saveVisionConfig, type LazyVision } from "./snap/vision/index.ts";
import { listVisionModels } from "./snap/vision/models.ts";
import { DbBlobStore, type BlobStore } from "./snap/storage.ts";
import { VisionConfigError } from "./snap/vision/types.ts";
import {
  addWater, addWorkout, deleteSleep, deleteWater, deleteWeight, deleteWorkout, getTrackerSettings, setSleep, setWeight,
  deleteSteps, recentActivities, setSteps, trackerDay, trackerHistory, updateTrackerSettings, updateWorkout,
} from "./trackers/repo.ts";
import { ACTIVITIES } from "../../../packages/shared/src/trackers.ts";
import {
  addGlucose, addVital, adherence, createMedicine, deleteDose, deleteGlucose, deleteMedicine, deleteVital, glucoseBetween,
  listMedicines, medicineDay, medicinesIcs, recordDose, updateMedicine, vitalsBetween,
} from "./trackers/health.ts";


// ── Validation ──────────────────────────────────────────────────────────────────────────────
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)), "Invalid date");
const mealType = z.enum(["B", "SM", "L", "S", "D"]) satisfies z.ZodType<MealTypeCode>;
const quantity = z.number().positive().max(10_000);
const epochMs = z.number().int().min(946_684_800_000).max(4_102_444_800_000); // 2000–2100
const nutrientShape = Object.fromEntries(NUTRIENT_KEYS.map((k) => [k, z.number().min(0).max(100_000).optional()]));

const schemas = {
  createLog: z.object({
    date: isoDate, mealType, foodId: z.string().min(1), measureId: z.string().min(1), quantity,
    source: z.enum(["search", "recent", "my_meal", "custom", "barcode", "snap", "quick_add"]).optional(),
  }),
  updateLog: z.object({ quantity: quantity.optional(), measureId: z.string().min(1).optional(), mealType: mealType.optional(), date: isoDate.optional() })
    .refine((o) => Object.keys(o).length > 0, "Nothing to update"),
  copyMeal: z.object({
    from: z.object({ date: isoDate, mealType }),
    to: z.object({ date: isoDate, mealType }),
  }),
  goals: z.object({
    calories: z.number().min(800).max(10_000),
    protein_g: z.number().min(0).max(1000),
    carbs_g: z.number().min(0).max(2000),
    fat_g: z.number().min(0).max(1000),
    fibre_g: z.number().min(0).max(300),
    effectiveFrom: isoDate,
  }),
  meals: z.object({
    effectiveFrom: isoDate,
    meals: z.array(z.object({
      code: mealType, displayName: z.string().max(40), timeMin: z.number().int().min(0).max(1439),
      enabled: z.boolean(), caloriesPct: z.number().min(0).max(100),
    })).length(MEAL_CODES.length),
  }),
  profile: z.object({
    sex: z.enum(["female", "male"]), age: z.number().int().min(13).max(110),
    heightCm: z.number().min(100).max(250), weightKg: z.number().min(25).max(350),
    activity: z.enum(["sedentary", "light", "moderate", "active", "very_active"]),
    goal: z.enum(["lose", "maintain", "gain"]),
    targetWeightKg: z.number().min(25).max(350).optional(),
    paceKgPerWeek: z.number().min(0.1).max(1.5).optional(),
  }),
  fastingPlan: z.object({
    presetKey: z.string().min(1).max(20),
    mode: z.enum(["schedule", "manual"]),
    fastingHours: z.number().min(10).max(48),
    startsAtMin: z.number().int().min(0).max(1439).nullable().optional(),
    timezone: z.string().refine(isValidTimeZone, "Unknown time zone"),
  }).refine((p) => p.mode === "manual" || (p.startsAtMin !== undefined && p.startsAtMin !== null), "A schedule needs startsAtMin"),
  fastingStart: z.object({ startedAt: z.number().int().positive().optional() }),
  fastingEnd: z.object({ endedAt: z.number().int().positive().optional(), startedAt: z.number().int().positive().optional() }),
  fastingPatch: z.object({
    startedAt: z.number().int().positive().optional(),
    endedAt: z.number().int().positive().optional(),
    note: z.string().max(500).nullable().optional(),
  }).refine((o) => Object.keys(o).length > 0, "Nothing to update"),
  visionSettings: z.object({
    provider: z.enum(["anthropic", "openai", "gemini", "openai_compatible", "mock"]),
    apiKey: z.string().max(500).optional(),
    model: z.string().max(100).optional(),
    baseURL: z.string().max(300).refine((u) => u === "" || /^https?:\/\//.test(u), "Must start with http:// or https://").optional(),
    effort: z.enum(["", "low", "medium", "high", "xhigh", "max"]).optional(),
  }),
  visionModels: z.object({
    provider: z.enum(["openai", "gemini", "openai_compatible"]),
    apiKey: z.string().max(500).optional(),
    baseURL: z.string().max(300).refine((u) => u === "" || /^https?:\/\//.test(u), "Must start with http:// or https://").optional(),
  }),
  water: z.object({ date: isoDate, ml: z.number().int().min(10).max(5000) }),
  weight: z.object({ kg: z.number().min(20).max(400), note: z.string().max(200).nullable().optional() }),
  workout: z.object({
    date: isoDate,
    activityKey: z.string().min(1).max(40),
    minutes: z.number().int().min(1).max(1440),
    name: z.string().trim().max(60).optional(),
    kcal: z.number().min(0).max(10_000).optional(),
    note: z.string().max(200).nullable().optional(),
  }),
  workoutPatch: z.object({
    minutes: z.number().int().min(1).max(1440).optional(),
    kcal: z.number().min(0).max(10_000).optional(),
    note: z.string().max(200).nullable().optional(),
  }),
  steps: z.object({ steps: z.number().int().min(0).max(200_000) }),
  sleep: z.object({
    bedAt: epochMs,
    wakeAt: epochMs,
    quality: z.number().int().min(1).max(5).nullable().optional(),
    note: z.string().max(200).nullable().optional(),
  }),
  trackerSettings: z.object({
    water: z.object({ enabled: z.boolean(), goalMl: z.number().int().min(500).max(8000).nullable(), glassMl: z.number().int().min(50).max(1000) }).partial().optional(),
    weight: z.object({ enabled: z.boolean(), goalKg: z.number().min(20).max(400).nullable(), heightCm: z.number().min(100).max(250).nullable() }).partial().optional(),
    workout: z.object({ enabled: z.boolean(), goalMin: z.number().int().min(5).max(600), addToBudget: z.boolean() }).partial().optional(),
    steps: z.object({ enabled: z.boolean(), goal: z.number().int().min(500).max(50_000) }).partial().optional(),
    sleep: z.object({ enabled: z.boolean(), goalMin: z.number().int().min(180).max(900) }).partial().optional(),
    glucose: z.object({ enabled: z.boolean(), unit: z.enum(["mg/dL", "mmol/L"]) }).partial().optional(),
    medicine: z.object({ enabled: z.boolean() }).partial().optional(),
    heart: z.object({ enabled: z.boolean() }).partial().optional(),
    breathing: z.object({ enabled: z.boolean() }).partial().optional(),
  }),
  glucose: z.object({
    date: isoDate,
    measuredAt: epochMs,
    value: z.number().positive().max(1000),
    unit: z.enum(["mg/dL", "mmol/L"]),
    tag: z.enum(["fasting", "before_meal", "after_meal", "random", "bedtime"]),
    mealType: mealType.nullable().optional(),
    note: z.string().max(200).nullable().optional(),
  }),
  vital: z.object({
    kind: z.enum(["heart", "breathing"]),
    date: isoDate,
    measuredAt: epochMs,
    value: z.number().positive().max(300),
    context: z.enum(["resting", "after_activity", "other"]),
    note: z.string().max(200).nullable().optional(),
  }),
  medicine: z.object({
    name: z.string().trim().min(1).max(80),
    dose: z.string().trim().max(60).nullable().optional(),
    times: z.array(z.number().int().min(0).max(1439)).max(12),
    days: z.array(z.number().int().min(0).max(6)).max(7).nullable().optional(),
    asNeeded: z.boolean(),
    startDate: isoDate,
    endDate: isoDate.nullable().optional(),
    notes: z.string().max(300).nullable().optional(),
    timezone: z.string().refine(isValidTimeZone, "Unknown time zone"),
    active: z.boolean().optional(),
  }),
  dose: z.object({
    medicineId: z.string().min(1),
    date: isoDate,
    timeMin: z.number().int().min(0).max(1439).nullable(),
    status: z.enum(["taken", "skipped"]),
  }),
  snapTrack: z.object({
    date: isoDate,
    mealType,
    items: z.array(z.object({
      detectionId: z.string().optional(),
      foodId: z.string().min(1),
      measureId: z.string().min(1),
      quantity,
    })).min(1).max(30),
  }),
  customFood: z.object({
    name: z.string().trim().min(2).max(120),
    brand: z.string().trim().max(80).optional(),
    isVeg: z.boolean().optional(),
    servingName: z.string().trim().min(1).max(40),
    servingWeightG: z.number().positive().max(5000),
    perServing: z.object(nutrientShape).refine((n) => n.energy_kcal !== undefined, "Calories are required"),
  }),
};

async function body<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
  let raw: unknown;
  try { raw = await c.req.json(); } catch { throw new ValidationError("Request body must be JSON"); }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new ValidationError(parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "));
  return parsed.data;
}

function param<T extends z.ZodType>(schema: T, value: unknown, name: string): z.infer<T> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new ValidationError(`${name}: ${parsed.error.issues[0]?.message ?? "invalid"}`);
  return parsed.data;
}

export function localToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export type AppDeps = {
  db: Db;
  offFetcher?: OffFetcher;
  clock?: () => number;
  /** Snap vision provider. Defaults to the settings saved in the app, then `env` (VISION_*). */
  vision?: LazyVision;
  /** Environment for vision fallback config (the Node server passes process.env; the browser passes nothing). */
  env?: Record<string, string | undefined>;
  /** Running inside a browser (lets the Claude SDK accept the user's own key there). */
  browser?: boolean;
  /** Where meal photos are kept (defaults to the database itself). */
  store?: BlobStore;
  /** Reported by /api/health so the UI knows how it is running. */
  mode?: "server" | "local";
};

export function createApp({ db, offFetcher, clock = Date.now, env = {}, browser = false, mode = "server", vision, store }: AppDeps) {
  const app = new Hono().basePath("/api");
  const visionProvider = vision ?? appVision(db, env, { browser });
  const snaps = new SnapService(db, store ?? new DbBlobStore(db), visionProvider);

  app.onError((err, c) => {
    if (err instanceof ValidationError) return c.json({ error: err.message }, 400);
    if (err instanceof NotFoundError) return c.json({ error: err.message }, 404);
    if (err instanceof VisionConfigError) return c.json({ error: err.message, code: "vision_not_configured" }, 503);
    console.error(err);
    return c.json({ error: "Internal error" }, 500);
  });

  app.get("/health", (c) => {
    const v = db.prepare("SELECT value FROM meta WHERE key = 'food_db_version'").get() as { value: string } | undefined;
    const foods = (db.prepare("SELECT count(*) AS n FROM foods WHERE deleted_at IS NULL").get() as { n: number }).n;
    return c.json({ ok: true, mode, foodDbVersion: v?.value ?? null, foods });
  });

  // ── Foods ──
  app.get("/foods/search", (c) => {
    const q = c.req.query("q") ?? "";
    const meal = c.req.query("meal");
    const limit = Number(c.req.query("limit") ?? 25);
    return c.json(searchFoods(db, q, { limit, mealType: meal ? param(mealType, meal, "meal") : undefined }));
  });
  app.get("/foods/recent", (c) => {
    const meal = c.req.query("meal");
    return c.json(recentFoods(db, meal ? param(mealType, meal, "meal") : undefined, Number(c.req.query("limit") ?? 20)));
  });
  app.get("/foods/custom", (c) => c.json(listCustomFoods(db)));
  app.post("/foods/custom", async (c) => c.json(upsertCustomFood(db, await body(c, schemas.customFood)), 201));
  app.put("/foods/custom/:id", async (c) => c.json(upsertCustomFood(db, await body(c, schemas.customFood), c.req.param("id"))));
  app.delete("/foods/custom/:id", (c) => { deleteCustomFood(db, c.req.param("id")); return c.body(null, 204); });
  app.get("/foods/barcode/:code", async (c) => {
    const food = await lookupBarcode(db, c.req.param("code"), offFetcher);
    return food ? c.json(food) : c.json({ error: "No product with nutrition facts found for this barcode" }, 404);
  });
  app.get("/foods/:id", (c) => c.json(getFoodDetail(db, c.req.param("id"))));

  // ── Diary ──
  app.get("/diary/summary", (c) => {
    const from = param(isoDate, c.req.query("from"), "from");
    const to = param(isoDate, c.req.query("to"), "to");
    return c.json(daySummaries(db, from, to));
  });
  app.get("/diary/:date", (c) => c.json(getDiaryDay(db, param(isoDate, c.req.param("date"), "date"))));
  app.post("/logs", async (c) => c.json(createLog(db, await body(c, schemas.createLog)), 201));
  app.get("/logs/:id", (c) => c.json(getLog(db, c.req.param("id"))));
  app.patch("/logs/:id", async (c) => c.json(updateLog(db, c.req.param("id"), await body(c, schemas.updateLog))));
  app.delete("/logs/:id", (c) => { deleteLog(db, c.req.param("id")); return c.body(null, 204); });
  app.post("/logs/copy-meal", async (c) => {
    const b = await body(c, schemas.copyMeal);
    return c.json(copyMeal(db, b.from, b.to), 201);
  });

  // ── Settings ──
  app.get("/settings", (c) => c.json(getSettings(db, c.req.query("date") ? param(isoDate, c.req.query("date"), "date") : localToday())));
  app.put("/settings/goals", async (c) => {
    const { effectiveFrom, ...goals } = await body(c, schemas.goals);
    setGoals(db, goals, effectiveFrom);
    return c.json(getSettings(db, effectiveFrom));
  });
  app.put("/settings/meals", async (c) => {
    const b = await body(c, schemas.meals);
    setMealSettings(db, b.meals, b.effectiveFrom);
    return c.json(getSettings(db, b.effectiveFrom));
  });
  app.put("/settings/profile", async (c) => {
    setProfile(db, await body(c, schemas.profile));
    return c.json(getSettings(db, localToday()));
  });

  // ── Trackers: water, weight, workout, sleep ──
  app.get("/trackers/settings", (c) => c.json(getTrackerSettings(db)));
  app.patch("/trackers/settings", async (c) => c.json(updateTrackerSettings(db, await body(c, schemas.trackerSettings))));
  app.get("/trackers/history", (c) => {
    const from = param(isoDate, c.req.query("from"), "from");
    const to = param(isoDate, c.req.query("to"), "to");
    if (from > to) throw new ValidationError("from must be on or before to");
    if (Date.parse(to) - Date.parse(from) > 400 * 86_400_000) throw new ValidationError("At most 400 days at a time");
    return c.json(trackerHistory(db, from, to));
  });
  app.get("/trackers/:date", (c) => c.json(trackerDay(db, param(isoDate, c.req.param("date"), "date"))));
  app.post("/water", async (c) => c.json(addWater(db, await body(c, schemas.water), clock()), 201));
  app.delete("/water/:id", (c) => { deleteWater(db, c.req.param("id")); return c.body(null, 204); });
  app.put("/weight/:date", async (c) => c.json(setWeight(db, param(isoDate, c.req.param("date"), "date"), await body(c, schemas.weight), clock())));
  app.delete("/weight/:date", (c) => { deleteWeight(db, param(isoDate, c.req.param("date"), "date")); return c.body(null, 204); });
  app.get("/workouts/activities", (c) => c.json(ACTIVITIES));
  app.get("/workouts/recent", (c) => c.json(recentActivities(db)));
  app.post("/workouts", async (c) => c.json(addWorkout(db, await body(c, schemas.workout), clock()), 201));
  app.patch("/workouts/:id", async (c) => c.json(updateWorkout(db, c.req.param("id"), await body(c, schemas.workoutPatch))));
  app.delete("/workouts/:id", (c) => { deleteWorkout(db, c.req.param("id")); return c.body(null, 204); });
  app.put("/steps/:date", async (c) => {
    const date = param(isoDate, c.req.param("date"), "date");
    setSteps(db, date, (await body(c, schemas.steps)).steps, clock());
    return c.json(trackerDay(db, date).steps);
  });
  app.delete("/steps/:date", (c) => { deleteSteps(db, param(isoDate, c.req.param("date"), "date")); return c.body(null, 204); });
  const range = (c: Context) => {
    const from = param(isoDate, c.req.query("from"), "from");
    const to = param(isoDate, c.req.query("to"), "to");
    if (from > to) throw new ValidationError("from must be on or before to");
    if (Date.parse(to) - Date.parse(from) > 400 * 86_400_000) throw new ValidationError("At most 400 days at a time");
    return { from, to };
  };
  app.get("/glucose", (c) => { const r = range(c); return c.json(glucoseBetween(db, r.from, r.to)); });
  app.post("/glucose", async (c) => c.json(addGlucose(db, await body(c, schemas.glucose)), 201));
  app.delete("/glucose/:id", (c) => { deleteGlucose(db, c.req.param("id")); return c.body(null, 204); });
  app.get("/vitals", (c) => {
    const r = range(c);
    return c.json(vitalsBetween(db, param(z.enum(["heart", "breathing"]), c.req.query("kind"), "kind"), r.from, r.to));
  });
  app.post("/vitals", async (c) => c.json(addVital(db, await body(c, schemas.vital)), 201));
  app.delete("/vitals/:id", (c) => { deleteVital(db, c.req.param("id")); return c.body(null, 204); });
  app.get("/medicines", (c) => c.json(listMedicines(db)));
  app.post("/medicines", async (c) => c.json(createMedicine(db, await body(c, schemas.medicine), clock()), 201));
  app.get("/medicines/reminders.ics", (c) => c.body(medicinesIcs(db, clock()), 200, {
    "content-type": "text/calendar; charset=utf-8",
    "content-disposition": 'attachment; filename="medicine-reminders.ics"',
  }));
  app.get("/medicines/day/:date", (c) => c.json(medicineDay(db, param(isoDate, c.req.param("date"), "date"))));
  app.get("/medicines/adherence", (c) => { const r = range(c); return c.json(adherence(db, r.from, r.to)); });
  app.post("/medicines/doses", async (c) => c.json(recordDose(db, await body(c, schemas.dose), clock()), 201));
  app.delete("/medicines/doses/:id", (c) => { deleteDose(db, c.req.param("id")); return c.body(null, 204); });
  app.put("/medicines/:id", async (c) => c.json(updateMedicine(db, c.req.param("id"), await body(c, schemas.medicine))));
  app.delete("/medicines/:id", (c) => { deleteMedicine(db, c.req.param("id"), clock()); return c.body(null, 204); });
  app.put("/sleep/:date", async (c) => c.json(setSleep(db, param(isoDate, c.req.param("date"), "date"), await body(c, schemas.sleep))));
  app.delete("/sleep/:date", (c) => { deleteSleep(db, param(isoDate, c.req.param("date"), "date")); return c.body(null, 204); });

  // ── Fasting ──
  app.get("/fasting/status", (c) => c.json(getStatus(db, clock())));
  app.put("/fasting/plan", async (c) => {
    const b = await body(c, schemas.fastingPlan);
    setPlan(db, { ...b, startsAtMin: b.startsAtMin ?? null }, clock());
    return c.json(getStatus(db, clock()));
  });
  app.delete("/fasting/plan", (c) => { endPlan(db, clock()); return c.json(getStatus(db, clock())); });
  app.post("/fasting/start", async (c) => {
    const b = await body(c, schemas.fastingStart);
    return c.json(startFast(db, b.startedAt ?? clock(), clock()));
  });
  app.post("/fasting/end", async (c) => {
    const b = await body(c, schemas.fastingEnd);
    return c.json(endFast(db, { endedAt: b.endedAt ?? clock(), startedAt: b.startedAt }, clock()));
  });
  app.get("/fasting/history", (c) => {
    const now = clock();
    const from = c.req.query("from") ? param(epochMs, Number(c.req.query("from")), "from") : now - 35 * 86_400_000;
    const to = c.req.query("to") ? param(epochMs, Number(c.req.query("to")), "to") : now;
    return c.json(history(db, from, to, now));
  });
  app.patch("/fasting/logs/:id", async (c) => c.json(updateFast(db, c.req.param("id"), await body(c, schemas.fastingPatch), clock())));
  app.delete("/fasting/logs/:id", (c) => { deleteFast(db, c.req.param("id")); return c.body(null, 204); });
  // ── Snap ──
  app.get("/snap/status", (c) => c.json(visionProvider.status()));

  // Snap AI settings. The key is stored in this app's own database and never returned.
  app.get("/settings/vision", (c) => {
    const saved = readSavedVisionConfig(db);
    return c.json({
      saved: saved ? { provider: saved.provider ?? "", model: saved.model ?? "", baseURL: saved.baseURL ?? "", effort: saved.effort ?? "", hasKey: Boolean(saved.apiKey) } : null,
      status: visionProvider.status(),
    });
  });
  app.put("/settings/vision", async (c) => {
    const b = await body(c, schemas.visionSettings);
    const previous = readSavedVisionConfig(db);
    // An omitted key keeps the saved one (so the form never has to show it); "" clears it.
    const apiKey = b.apiKey === undefined ? previous?.apiKey : b.apiKey.trim() || undefined;
    saveVisionConfig(db, { provider: b.provider, apiKey, model: b.model?.trim() || undefined, baseURL: b.baseURL?.trim() || undefined, effort: b.effort || undefined });
    return c.json({ status: visionProvider.status() });
  });
  app.post("/settings/vision/models", async (c) => {
    const b = await body(c, schemas.visionModels);
    // No key typed: use the saved one (or the server's .env) for the same provider.
    const saved = [readSavedVisionConfig(db), envVisionConfig(env)].find((x) => x?.provider === b.provider && x.apiKey);
    const apiKey = b.apiKey?.trim() || saved?.apiKey;
    try {
      return c.json({ models: await listVisionModels({ provider: b.provider, apiKey, baseURL: b.baseURL?.trim() || saved?.baseURL }) });
    } catch (e) {
      if (e instanceof VisionConfigError) throw new ValidationError(e.message);
      throw new ValidationError(`Couldn't load the model list: ${(e as Error).message}`);
    }
  });
  app.delete("/settings/vision", (c) => { saveVisionConfig(db, null); return c.json({ status: visionProvider.status() }); });
  app.get("/snap", (c) => c.json(snaps.list(Math.min(Number(c.req.query("limit") ?? 30) || 30, 100))));
  app.post("/snap", bodyLimit({ maxSize: MAX_IMAGE_BYTES + 512 * 1024, onError: (c) => c.json({ error: "Photo is larger than 8 MB" }, 413) }), async (c) => {
    const form = await c.req.parseBody();
    const file = form.image;
    if (!(file instanceof File)) throw new ValidationError("Attach the photo as the 'image' field");
    const meal = typeof form.mealType === "string" && form.mealType ? param(mealType, form.mealType, "mealType") : undefined;
    const capturedAt = typeof form.capturedAt === "string" && form.capturedAt ? param(epochMs, Number(form.capturedAt), "capturedAt") : undefined;
    const mealName = typeof form.mealName === "string" ? form.mealName.slice(0, 40) : undefined;
    const snap = await snaps.create(new Uint8Array(await file.arrayBuffer()), { mealType: meal, mealName, capturedAt });
    return c.json(snap, 201);
  });
  app.get("/snap/:id", (c) => c.json(snaps.get(c.req.param("id"))));
  app.get("/snap/:id/image", (c) => {
    const { bytes, mime } = snaps.image(c.req.param("id"));
    return c.body(new Uint8Array(bytes), 200, { "content-type": mime, "cache-control": "private, max-age=31536000, immutable" });
  });
  app.post("/snap/:id/retry", async (c) => c.json(await snaps.retry(c.req.param("id"))));
  app.post("/snap/:id/track", async (c) => c.json(snaps.track(c.req.param("id"), await body(c, schemas.snapTrack)), 201));
  app.delete("/snap/:id", (c) => { snaps.remove(c.req.param("id")); return c.body(null, 204); });

  app.get("/fasting/plan.ics", (c) => {
    const plan = activePlan(db);
    if (!plan) throw new NotFoundError("No active fasting plan");
    return c.body(planIcs(plan), 200, {
      "content-type": "text/calendar; charset=utf-8",
      "content-disposition": 'attachment; filename="fasting-schedule.ics"',
    });
  });

  return app;
}
