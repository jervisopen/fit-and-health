/**
 * Push reminders, worked out on the phone. The app turns the user's plan, meal times, medicines
 * and switches into a list of upcoming notifications (a week ahead) and hands that list to a tiny
 * push sender, which only delivers each one at its time. The sender never sees the diary itself.
 */
import { windowsBetween, type FastingStatusDTO } from "./fasting.ts";
import { scheduledOn, type MedicineDTO } from "./health.ts";
import type { MealTypeCode } from "./meals.ts";
import { addDaysIso, dateInZone, HOUR, MINUTE, zonedParts, zonedTimeToMs } from "./time.ts";

export const NOTIFY_KINDS = [
  "fast_soon", "fast_stage", "fast_hour_left", "fast_done", "fast_overdue",
  "meal", "day_check", "water", "steps", "bedtime", "wake", "weigh_in",
  "medicine", "glucose", "streak", "record", "week", "backup",
] as const;
export type NotifyKind = (typeof NOTIFY_KINDS)[number];

export type NotifyPrefs = {
  kinds: Record<NotifyKind, boolean>;
  /** Minutes after midnight; nothing is sent in this window except fast-complete and medicines. */
  quiet: { from: number; to: number } | null;
  bedtimeMin: number;
  wakeMin: number;
  /** 0 = Sunday. */
  weighDay: number;
  glucoseTimes: number[];
  water: { fromMin: number; toMin: number; everyMin: number };
};

export const DEFAULT_NOTIFY_PREFS: NotifyPrefs = {
  kinds: {
    fast_soon: true, fast_stage: false, fast_hour_left: true, fast_done: true, fast_overdue: true,
    meal: false, day_check: false, water: false, steps: false, bedtime: false, wake: false, weigh_in: false,
    medicine: true, glucose: false, streak: true, record: true, week: false, backup: true,
  },
  quiet: { from: 22 * 60, to: 7 * 60 },
  bedtimeMin: 23 * 60,
  wakeMin: 7 * 60,
  weighDay: 1,
  glucoseTimes: [7 * 60],
  water: { fromMin: 9 * 60, toMin: 21 * 60, everyMin: 120 },
};

/** Fill in anything missing from saved preferences (new kinds added later stay at their default). */
export function normalizePrefs(p: Partial<NotifyPrefs> | null | undefined): NotifyPrefs {
  const d = DEFAULT_NOTIFY_PREFS;
  return {
    ...d, ...p,
    kinds: { ...d.kinds, ...p?.kinds },
    water: { ...d.water, ...p?.water },
    glucoseTimes: p?.glucoseTimes ?? d.glucoseTimes,
    quiet: p?.quiet === undefined ? d.quiet : p.quiet,
  };
}

export type PushAction = { action: string; title: string };
/** Tapping an action opens the job's url with `do=<action>` added (except snooze, handled in the service worker). */
const SNOOZE: PushAction = { action: "snooze", title: "Snooze 10 min" };

/** One notification, as delivered: everything the phone needs to show it. */
export type PushJob = {
  at: number;
  kind: NotifyKind;
  title: string;
  body: string;
  /** Same tag replaces an earlier notification instead of stacking. */
  tag: string;
  /** Opened when the notification is tapped. */
  url: string;
  actions?: PushAction[];
  urgent?: boolean;
};

export type PlanInput = {
  now: number;
  tz: string;
  prefs: NotifyPrefs;
  fasting: FastingStatusDTO | null;
  /** Longest completed fast so far (ms), for "new record". */
  longestFastMs: number;
  streak: number;
  /** A goal-met fast already ended today, or one running now ends today. */
  fastDoneToday: boolean;
  meals: { code: MealTypeCode; name: string; timeMin: number; enabled: boolean }[];
  loggedMealsToday: MealTypeCode[];
  water: { ml: number; goalMl: number } | null;
  stepsToday: boolean;
  sleepToday: boolean;
  weighedToday: boolean;
  medicines: MedicineDTO[];
  /** "medicineId@timeMin" for doses already taken or skipped today. */
  dosesDoneToday: string[];
  /** Last backup file saved (or when notifications were turned on, if never). */
  lastBackupAt: number;
  horizonDays?: number;
};

const ALWAYS_THROUGH_QUIET = new Set<NotifyKind>(["fast_done", "medicine"]);
export const MAX_JOBS = 400;
const STAGES = [
  { h: 12, name: "Metabolic switch", note: "Your body is shifting to burning fat." },
  { h: 16, name: "Fat burning", note: "Fat breakdown is picking up." },
  { h: 18, name: "Ketosis", note: "Ketones are becoming a real fuel." },
  { h: 24, name: "Deep fast", note: "Stay hydrated." },
];

const fmtHours = (ms: number) => {
  const h = Math.round((ms / HOUR) * 10) / 10;
  return `${h} h`;
};

/** Everything to send in the next `horizonDays`, sorted by time. */
export function planNotifications(input: PlanInput): PushJob[] {
  const { now, tz, prefs } = input;
  const on = prefs.kinds;
  const days = input.horizonDays ?? 7;
  const end = now + days * 24 * HOUR;
  const today = dateInZone(now, tz);
  const dates = Array.from({ length: days + 1 }, (_, i) => addDaysIso(today, i));
  const at = (date: string, min: number) => zonedTimeToMs(date, ((min % 1440) + 1440) % 1440, tz);
  const out: PushJob[] = [];
  const add = (j: PushJob) => { if (j.at > now + 5_000 && j.at <= end) out.push(j); };

  // ── Fasting ────────────────────────────────────────────────────────────────────────────────
  const fastJobs = (start: number, target: number, manual: boolean) => {
    const goalMs = target - start;
    if (on.fast_stage) {
      for (const s of STAGES) {
        if (s.h * HOUR >= goalMs) continue;
        add({ at: start + s.h * HOUR, kind: "fast_stage", title: `🔥 ${s.name} (${s.h} h)`, body: s.note, tag: `stage-${start}-${s.h}`, url: "/fasting" });
      }
    }
    if (on.fast_hour_left && goalMs > 2 * HOUR) {
      add({ at: target - HOUR, kind: "fast_hour_left", title: "1 hour left in your fast", body: "You've got this. Water, tea or black coffee help.", tag: `fast-${start}`, url: "/fasting" });
    }
    if (on.fast_done) {
      const record = on.record && input.longestFastMs > 0 && goalMs > input.longestFastMs;
      add({
        at: target, kind: "fast_done", title: `🎉 Fast complete: ${fmtHours(goalMs)}`,
        body: record ? "That's your longest fast yet! Time to eat." : "Well done. Your eating window is open.",
        tag: `fast-${start}`, url: "/fasting", urgent: true,
        actions: manual ? [{ action: "end", title: "End fast" }, SNOOZE] : undefined,
      });
    }
    if (manual && on.fast_overdue) {
      add({
        at: target + 4 * HOUR, kind: "fast_overdue", title: "Still fasting?",
        body: `It's been ${fmtHours(goalMs + 4 * HOUR)}. Tap to end your fast if you've eaten.`,
        tag: `fast-${start}`, url: "/fasting?do=end", actions: [{ action: "end", title: "End fast" }, SNOOZE],
      });
    }
  };

  const f = input.fasting;
  if (f?.state === "fasting" && f.fast) fastJobs(f.fast.startedAt, f.fast.targetEndAt, f.fast.origin === "manual");
  if (f?.plan && f.plan.mode === "schedule") {
    for (const w of windowsBetween(f.plan, now, end)) {
      if (w.start <= now) continue; // the running fast is covered above
      if (on.fast_soon) {
        add({ at: w.start - 30 * MINUTE, kind: "fast_soon", title: "Your fast starts in 30 minutes", body: "Time for your last meal of the day.", tag: `soon-${w.start}`, url: "/fasting" });
      }
      fastJobs(w.start, w.end, false);
    }
  }

  // ── Every day ──────────────────────────────────────────────────────────────────────────────
  for (const date of dates) {
    const isToday = date === today;
    const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();

    if (on.meal) {
      for (const m of input.meals) {
        if (!m.enabled || (isToday && input.loggedMealsToday.includes(m.code))) continue;
        add({ at: at(date, m.timeMin), kind: "meal", title: `${m.name} time 🍛`, body: "Log what you eat in a few taps.", tag: `meal-${date}-${m.code}`, url: `/add?meal=${m.code}&date=${date}`, actions: [SNOOZE] });
      }
    }
    if (on.day_check && !(isToday && input.loggedMealsToday.length >= 2)) {
      add({ at: at(date, 21 * 60 + 30), kind: "day_check", title: "Did you log everything today?", body: "A quick check keeps your numbers right.", tag: `check-${date}`, url: "/" });
    }
    if (on.water && !(isToday && input.water && input.water.goalMl > 0 && input.water.ml >= input.water.goalMl)) {
      const { fromMin, toMin, everyMin } = prefs.water;
      for (let t = fromMin; t <= toMin && everyMin >= 30; t += everyMin) {
        add({ at: at(date, t), kind: "water", title: "Time for a glass of water 💧", body: "Tap +1 glass to log it.", tag: "water", url: "/trackers/water", actions: [{ action: "water", title: "+1 glass" }] });
      }
    }
    if (on.steps && !(isToday && input.stepsToday)) {
      add({ at: at(date, 21 * 60), kind: "steps", title: "How many steps today?", body: "Add them in a tap.", tag: `steps-${date}`, url: "/trackers/steps" });
    }
    if (on.bedtime) {
      add({ at: at(date, prefs.bedtimeMin - 30), kind: "bedtime", title: "Wind down 🌙", body: "Bedtime in 30 minutes.", tag: `bed-${date}`, url: "/" });
    }
    if (on.wake && !(isToday && input.sleepToday)) {
      add({ at: at(date, prefs.wakeMin), kind: "wake", title: "Good morning ☀️", body: "How did you sleep? Log it in a tap.", tag: `wake-${date}`, url: "/trackers/sleep" });
    }
    if (on.weigh_in && weekday === prefs.weighDay && !(isToday && input.weighedToday)) {
      add({ at: at(date, prefs.wakeMin + 30), kind: "weigh_in", title: "Weekly weigh-in ⚖️", body: "Same time, same scale, before breakfast.", tag: `weigh-${date}`, url: "/trackers/weight" });
    }
    if (on.medicine) {
      for (const m of input.medicines) {
        if (!scheduledOn(m, date)) continue;
        for (const t of m.times) {
          if (isToday && input.dosesDoneToday.includes(`${m.id}@${t}`)) continue;
          add({
            at: at(date, t), kind: "medicine", title: `💊 Time for ${m.name}`, body: m.dose ? m.dose : "Tap Taken once you've had it.",
            tag: `med-${m.id}-${date}-${t}`, url: `/trackers/medicine?med=${encodeURIComponent(m.id)}&date=${date}&time=${t}`,
            actions: [{ action: "taken", title: "Taken" }, SNOOZE], urgent: true,
          });
        }
      }
    }
    if (on.glucose) {
      for (const t of prefs.glucoseTimes) {
        add({ at: at(date, t), kind: "glucose", title: "Check your blood sugar 🩸", body: "Log the reading when you have it.", tag: `glucose-${date}-${t}`, url: "/trackers/glucose" });
      }
    }
    if (on.week && weekday === 0) {
      add({ at: at(date, 19 * 60), kind: "week", title: "Your week in review", body: "See how your fasts and meals went this week.", tag: `week-${date}`, url: "/fasting" });
    }
  }

  // Streak: only today, and only when there's a streak to lose.
  if (on.streak && input.streak > 0 && !input.fastDoneToday) {
    add({ at: at(today, 19 * 60), kind: "streak", title: `Keep your ${input.streak}-day streak going 🔥`, body: "Complete a fast today to keep it alive.", tag: `streak-${today}`, url: "/fasting" });
  }

  // Backups: every 30 days since the last one.
  if (on.backup) {
    let due = input.lastBackupAt + 30 * 24 * HOUR;
    while (due < now) due += 30 * 24 * HOUR;
    add({ at: at(dateInZone(due, tz), 10 * 60), kind: "backup", title: "Time for a backup 🔒", body: "Your diary lives only on this phone. Save a copy somewhere safe.", tag: "backup", url: "/me" });
  }

  const quiet = prefs.quiet;
  const inQuiet = (ms: number) => {
    if (!quiet) return false;
    const p = zonedParts(ms, tz);
    const m = p.hour * 60 + p.minute;
    return quiet.from <= quiet.to ? m >= quiet.from && m < quiet.to : m >= quiet.from || m < quiet.to;
  };
  return out
    .filter((j) => ALWAYS_THROUGH_QUIET.has(j.kind) || !inQuiet(j.at))
    .sort((a, b) => a.at - b.at)
    .slice(0, MAX_JOBS);
}
