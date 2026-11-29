import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, Check, Lock, Salad, Sparkles, Upload } from "lucide-react";
import {
  goalsFromProfile, weeksToGoal, type Activity, type GoalDirection, type Profile, type Sex,
} from "../../../../../packages/shared/src/goals.ts";
import { healthyWeightRange } from "../../../../../packages/shared/src/trackers.ts";
import { cx, ErrorNote } from "../../components/ui.tsx";
import { api } from "../../lib/api.ts";
import { today } from "../../lib/dates.ts";
import { localRestore, setupLocalFoods } from "../../local/client.ts";
import { UnitToggle, Wheel } from "./Wheel.tsx";

// ── Food database: downloads quietly while the questions are answered ─────────────────────────
let foodJob: Promise<void> | null = null;
let foodState: { pct: number; done: boolean; error: string | null } = { pct: 0, done: false, error: null };
const foodListeners = new Set<() => void>();
const setFood = (s: Partial<typeof foodState>) => { foodState = { ...foodState, ...s }; foodListeners.forEach((l) => l()); };

function startFoods() {
  if (foodJob && !foodState.error) return foodJob;
  setFood({ pct: 0, error: null, done: false });
  foodJob = setupLocalFoods((_stage, pct) => setFood({ pct })).then(
    () => setFood({ pct: 100, done: true }),
    (e: Error) => setFood({ error: e.message || "Download failed" }),
  );
  return foodJob;
}

function useFoodState() {
  const [, bump] = useState(0);
  useEffect(() => { const l = () => bump((n) => n + 1); foodListeners.add(l); return () => { foodListeners.delete(l); }; }, []);
  return foodState;
}

// ── Answers and steps ────────────────────────────────────────────────────────────────────────
type Answers = {
  goal: GoalDirection | null; sex: Sex | null; age: number; heightCm: number; weightKg: number;
  activity: Activity | null; targetKg: number; pace: number;
};
type StepKey = "goal" | "sex" | "age" | "height" | "weight" | "activity" | "target" | "pace" | "plan";

const GOALS: { key: GoalDirection; title: string; hint: string }[] = [
  { key: "lose", title: "Lose weight", hint: "Eat a little less than you burn" },
  { key: "maintain", title: "Stay where I am", hint: "Eat well and keep track" },
  { key: "gain", title: "Gain weight", hint: "Build up, with enough protein" },
];
const ACTIVITY: { key: Activity; title: string; hint: string }[] = [
  { key: "sedentary", title: "Mostly sitting", hint: "Desk work, little walking" },
  { key: "light", title: "Lightly active", hint: "Some walking or standing most days" },
  { key: "moderate", title: "Active", hint: "Exercise or brisk walks 3–5 days a week" },
  { key: "active", title: "Very active", hint: "Exercise or sport most days" },
  { key: "very_active", title: "Physical work", hint: "Heavy labour or hard daily training" },
];
const PACES = [0.25, 0.5, 0.75, 1];
const PACE_NOTE: Record<number, string> = {
  0.25: "Gentle. Easy to keep up.", 0.5: "Steady. A good pace for most people.",
  0.75: "Ambitious. Needs real discipline.", 1: "Very demanding. Hard to sustain.",
};

const range = (a: number, b: number, step = 1) => Array.from({ length: Math.round((b - a) / step) + 1 }, (_, i) => Math.round((a + i * step) * 10) / 10);
const AGES = range(13, 90);
const CMS = range(120, 220);
const FEET = range(4, 7);
const INCHES = range(0, 11);
const KGS = range(30, 200);
const LBS = range(66, 440);
const DECIMALS = range(0, 9);
const LB_PER_KG = 2.20462;

export const ONBOARDED_KEY = "fh.onboarded";
const KEY = ONBOARDED_KEY;
const markOnboarded = () => { try { localStorage.setItem(KEY, "1"); } catch { /* private mode */ } };

/** First-run intro and questions. `onDone` gets the food download, which may still be running. */
export default function Onboarding({ onDone: done }: { onDone: (foods: Promise<void>) => void }) {
  const onDone = () => done(startFoods());
  return <Flow onDone={onDone} />;
}

function Flow({ onDone }: { onDone: () => void }) {
  const [started, setStarted] = useState(false);
  const [a, setA] = useState<Answers>({ goal: null, sex: null, age: 28, heightCm: 165, weightKg: 65, activity: null, targetKg: 60, pace: 0.5 });
  const [i, setI] = useState(0);
  const [dir, setDir] = useState<"next" | "back">("next");
  const set = (patch: Partial<Answers>) => setA((x) => ({ ...x, ...patch }));

  const steps = useMemo<StepKey[]>(() => {
    const base: StepKey[] = ["goal", "sex", "age", "height", "weight", "activity"];
    return a.goal && a.goal !== "maintain" ? [...base, "target", "pace", "plan"] : [...base, "plan"];
  }, [a.goal]);
  const step = steps[Math.min(i, steps.length - 1)]!;

  const ready: Record<StepKey, boolean> = {
    goal: !!a.goal, sex: !!a.sex, age: true, height: true, weight: true, activity: !!a.activity,
    target: a.goal === "lose" ? a.targetKg < a.weightKg : a.targetKg > a.weightKg, pace: true, plan: true,
  };

  const go = (n: number) => { setDir(n > 0 ? "next" : "back"); setI((x) => Math.max(0, Math.min(steps.length - 1, x + n))); };

  // A sensible starting target when the goal or weight changes.
  useEffect(() => {
    if (a.goal === "lose" && a.targetKg >= a.weightKg) set({ targetKg: Math.round(a.weightKg - 5) });
    if (a.goal === "gain" && a.targetKg <= a.weightKg) set({ targetKg: Math.round(a.weightKg + 4) });
  }, [a.goal, a.weightKg]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!started) return <Intro onStart={() => { startFoods(); setStarted(true); }} onSkip={() => { startFoods(); markOnboarded(); onDone(); }} />;

  const questions = steps.length - 1; // the plan isn't a question
  return (
    <main className="safe-top mx-auto flex min-h-dvh max-w-md flex-col bg-bg [--safe-top-pad:1rem]">
      {/* Progress: one segment per question, the current one fills in. */}
      <div className="flex items-center gap-3 px-5 pt-2">
        <div className="flex flex-1 gap-1.5" aria-label={`Step ${Math.min(i + 1, questions)} of ${questions}`}>
          {Array.from({ length: questions }, (_, n) => (
            <span key={n} className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-2">
              <span className="block h-full rounded-full bg-brand transition-[width] duration-500 ease-out" style={{ width: n < i || step === "plan" ? "100%" : n === i ? "55%" : "0%" }} />
            </span>
          ))}
        </div>
        {step !== "plan" && (
          <button type="button" onClick={() => { markOnboarded(); onDone(); }} className="text-sm font-medium text-ink-3">Skip</button>
        )}
      </div>

      <div key={step} className={cx("flex flex-1 flex-col px-5 pb-28 pt-8", dir === "next" ? "ob-step-next" : "ob-step-back")}>
        {step === "goal" && (
          <Question title="What's your goal?" hint="We'll set your daily calories around it. You can change it any time.">
            <Choices items={GOALS} value={a.goal} onPick={(goal) => set({ goal })} />
          </Question>
        )}
        {step === "sex" && (
          <Question title="Your sex" hint="Used only to estimate how many calories your body burns.">
            <div className="grid grid-cols-2 gap-3">
              {(["female", "male"] as const).map((s, n) => (
                <button key={s} type="button" onClick={() => set({ sex: s })} style={{ "--d": `${200 + n * 70}ms` } as React.CSSProperties}
                  className={cx("ob-rise flex h-36 flex-col items-center justify-center gap-2 rounded-3xl border-2 bg-surface text-lg font-semibold shadow-card transition-all duration-200 active:scale-95",
                    a.sex === s ? "border-brand bg-brand-soft text-brand" : "border-transparent")}>
                  <span className={cx("text-4xl transition-transform duration-300", a.sex === s && "scale-110")} aria-hidden="true">{s === "female" ? "♀" : "♂"}</span>
                  {s === "female" ? "Female" : "Male"}
                </button>
              ))}
            </div>
          </Question>
        )}
        {step === "age" && (
          <Question title="How old are you?" hint="Your calorie needs change with age.">
            <div className="ob-rise mx-auto w-40" style={{ "--d": "200ms" } as React.CSSProperties}>
              <Wheel label="Age" values={AGES} value={a.age} onChange={(age) => set({ age })} />
              <p className="mt-2 text-center text-sm text-ink-3">years</p>
            </div>
          </Question>
        )}
        {step === "height" && <HeightStep cm={a.heightCm} onChange={(heightCm) => set({ heightCm })} />}
        {step === "weight" && (
          <WeightStep title="What do you weigh now?" hint="This is where your progress starts." kg={a.weightKg} onChange={(weightKg) => set({ weightKg })} />
        )}
        {step === "activity" && (
          <Question title="How active are you?" hint="Think of a normal week, not your best one.">
            <Choices items={ACTIVITY} value={a.activity} onPick={(activity) => set({ activity })} />
          </Question>
        )}
        {step === "target" && (
          <WeightStep title="What's your target weight?" hint="Pick something realistic. You can change it later." kg={a.targetKg}
            onChange={(targetKg) => set({ targetKg })} note={<TargetNote a={a} />} />
        )}
        {step === "pace" && <PaceStep a={a} onChange={(pace) => set({ pace })} />}
        {step === "plan" && <PlanStep a={a} onDone={onDone} onBack={() => go(-1)} />}
      </div>

      {step !== "plan" && (
        <footer className="safe-bottom fixed inset-x-0 bottom-0 z-10 bg-gradient-to-t from-bg via-bg to-transparent">
          <div className="mx-auto flex max-w-md items-center gap-3 px-5 pb-5 pt-6">
            {i > 0 && (
              <button type="button" onClick={() => go(-1)} aria-label="Back"
                className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-surface text-ink-2 shadow-card transition-transform active:scale-95">
                <ArrowLeft size={22} />
              </button>
            )}
            <button type="button" disabled={!ready[step]} onClick={() => go(1)}
              className="h-14 flex-1 rounded-full bg-brand text-base font-semibold text-brand-ink shadow-card transition-all duration-200 active:scale-[0.98] disabled:opacity-40">
              Continue
            </button>
          </div>
        </footer>
      )}
    </main>
  );
}

// ── Welcome ──────────────────────────────────────────────────────────────────────────────────
function Intro({ onStart, onSkip }: { onStart: () => void; onSkip: () => void }) {
  const file = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<unknown>(null);
  const d = (ms: number) => ({ "--d": `${ms}ms` }) as React.CSSProperties;
  const features: [ReactNode, string, string][] = [
    [<Lock size={20} />, "Your data stays on your phone", "No account, no ads, nothing uploaded."],
    [<Salad size={20} />, "Built for Indian food", "Katoris, rotis and about 9,000 foods."],
    [<Sparkles size={20} />, "Everything is free", "Macros, photo logging, fasting. Nothing locked."],
  ];
  return (
    <main className="safe-top relative mx-auto flex min-h-dvh max-w-md flex-col overflow-hidden px-6 pb-8 [--safe-top-pad:3rem]">
      {/* Slowly drifting colour in the background. */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-0">
        <div className="ob-blob absolute -left-20 -top-16 h-72 w-72 rounded-full bg-brand-soft blur-3xl" />
        <div className="ob-blob absolute -right-24 top-40 h-64 w-64 rounded-full bg-food-soft blur-3xl" style={d(-4000)} />
        <div className="ob-blob absolute -bottom-10 left-10 h-60 w-60 rounded-full bg-water-soft blur-3xl" style={d(-7000)} />
      </div>
      <div className="relative flex flex-1 flex-col">
        <img src="/icon.svg" alt="" className="ob-pop h-16 w-16 rounded-2xl shadow-card" />
        <h1 className="mt-8 text-[40px] font-bold leading-[1.05] tracking-tight">
          <span className="ob-rise block" style={d(150)}>Eat well,</span>
          <span className="ob-rise block text-brand" style={d(300)}>the Indian way.</span>
        </h1>
        <p className="ob-rise mt-4 text-lg text-ink-2" style={d(450)}>Food diary, meal photos and fasting, free forever.</p>
        <ul className="mt-10 space-y-5">
          {features.map(([icon, title, text], n) => (
            <li key={title} className="ob-rise flex gap-4" style={d(650 + n * 120)}>
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-surface text-brand shadow-card">{icon}</span>
              <span>
                <span className="block font-semibold">{title}</span>
                <span className="block text-sm text-ink-2">{text}</span>
              </span>
            </li>
          ))}
        </ul>
        <div className="mt-auto space-y-3 pt-10">
          {error ? <ErrorNote error={error} /> : null}
          <button type="button" onClick={onStart} style={d(1100)}
            className="ob-rise h-14 w-full rounded-full bg-brand text-base font-semibold text-brand-ink shadow-card transition-transform active:scale-[0.98]">
            Get started
          </button>
          <div className="ob-rise flex justify-center gap-5 text-sm" style={d(1200)}>
            <button type="button" onClick={() => file.current?.click()} className="flex items-center gap-1.5 font-medium text-ink-2">
              <Upload size={15} /> Restore a backup
            </button>
            <button type="button" onClick={onSkip} className="font-medium text-ink-3">Skip setup</button>
          </div>
        </div>
      </div>
      <input ref={file} type="file" hidden accept=".db,.sqlite,.sqlite3,application/vnd.sqlite3,application/octet-stream"
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (!f) return;
          try { await localRestore(f); markOnboarded(); location.reload(); } catch (err) { setError(err); }
        }} />
    </main>
  );
}

// ── Building blocks ──────────────────────────────────────────────────────────────────────────
function Question({ title, hint, children }: { title: string; hint: string; children: ReactNode }) {
  return (
    <>
      <h1 className="ob-rise text-[28px] font-bold leading-tight tracking-tight">{title}</h1>
      <p className="ob-rise mt-2 text-ink-2" style={{ "--d": "70ms" } as React.CSSProperties}>{hint}</p>
      <div className="mt-8">{children}</div>
    </>
  );
}

function Choices<K extends string>({ items, value, onPick }: { items: { key: K; title: string; hint: string }[]; value: K | null; onPick: (k: K) => void }) {
  return (
    <div className="space-y-3" role="radiogroup">
      {items.map((it, n) => {
        const on = value === it.key;
        return (
          <button key={it.key} type="button" role="radio" aria-checked={on} onClick={() => onPick(it.key)}
            style={{ "--d": `${180 + n * 60}ms` } as React.CSSProperties}
            className={cx("ob-rise flex w-full items-center gap-4 rounded-2xl border-2 bg-surface px-4 py-3.5 text-left shadow-card transition-all duration-200 active:scale-[0.98]",
              on ? "border-brand bg-brand-soft" : "border-transparent")}>
            <span className="min-w-0 flex-1">
              <span className={cx("block font-semibold transition-colors", on && "text-brand")}>{it.title}</span>
              <span className="block text-sm text-ink-2">{it.hint}</span>
            </span>
            <span className={cx("flex h-7 w-7 shrink-0 items-center justify-center rounded-full border-2 transition-all duration-200",
              on ? "scale-110 border-brand bg-brand text-brand-ink" : "border-line")}>
              {on && (
                <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round">
                  <path className="ob-tick" d="M5 12.5l4.5 4.5L19 7.5" />
                </svg>
              )}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function HeightStep({ cm, onChange }: { cm: number; onChange: (cm: number) => void }) {
  const [unit, setUnit] = useState<"cm" | "ft">("cm");
  const totalIn = Math.round(cm / 2.54);
  const ft = Math.min(7, Math.max(4, Math.floor(totalIn / 12)));
  const inch = Math.min(11, Math.max(0, totalIn - ft * 12));
  const fromFt = (f: number, i: number) => onChange(Math.round((f * 12 + i) * 2.54));
  return (
    <Question title="How tall are you?" hint="Used for your calories and a healthy weight range.">
      <div className="ob-rise flex flex-col items-center gap-6" style={{ "--d": "200ms" } as React.CSSProperties}>
        {unit === "cm" ? (
          <div className="w-40">
            <Wheel label="Height in centimetres" values={CMS} value={Math.min(220, Math.max(120, Math.round(cm)))} onChange={onChange} />
          </div>
        ) : (
          <div className="flex gap-3">
            <div className="w-28"><Wheel label="Feet" values={FEET} value={ft} onChange={(f) => fromFt(f, inch)} format={(v) => `${v}′`} /></div>
            <div className="w-28"><Wheel label="Inches" values={INCHES} value={inch} onChange={(i) => fromFt(ft, i)} format={(v) => `${v}″`} /></div>
          </div>
        )}
        <UnitToggle label="Height unit" options={["cm", "ft"]} value={unit} onChange={setUnit} />
      </div>
    </Question>
  );
}

function WeightStep({ title, hint, kg, onChange, note }: { title: string; hint: string; kg: number; onChange: (kg: number) => void; note?: ReactNode }) {
  const [unit, setUnit] = useState<"kg" | "lb">("kg");
  const shown = unit === "kg" ? kg : Math.round(kg * LB_PER_KG * 10) / 10;
  const whole = Math.floor(shown);
  const tenth = Math.round((shown - whole) * 10) % 10;
  const wholes = unit === "kg" ? KGS : LBS;
  const emit = (w: number, t: number) => {
    const v = w + t / 10;
    onChange(Math.round((unit === "kg" ? v : v / LB_PER_KG) * 10) / 10);
  };
  return (
    <Question title={title} hint={hint}>
      <div className="ob-rise flex flex-col items-center gap-6" style={{ "--d": "200ms" } as React.CSSProperties}>
        {note}
        <div className="flex items-center gap-1">
          <div className="w-32"><Wheel label={`${title} (whole ${unit})`} values={wholes} value={Math.min(wholes.at(-1)!, Math.max(wholes[0]!, whole))} onChange={(w) => emit(w, tenth)} /></div>
          <span className="pb-1 text-3xl font-bold text-ink-3">.</span>
          <div className="w-20"><Wheel label={`${title} (tenths)`} values={DECIMALS} value={tenth} onChange={(t) => emit(whole, t)} /></div>
        </div>
        <UnitToggle label="Weight unit" options={["kg", "lb"]} value={unit} onChange={setUnit} />
      </div>
    </Question>
  );
}

function TargetNote({ a }: { a: Answers }) {
  const r = healthyWeightRange(a.heightCm);
  if (!r) return null;
  const inside = a.targetKg >= r.minKg && a.targetKg <= r.maxKg;
  return (
    <p className={cx("w-full rounded-2xl px-4 py-3 text-center text-sm transition-colors duration-300", inside ? "bg-brand-soft text-brand" : "bg-warn-soft text-warn")}>
      {inside ? "Nice. " : ""}A healthy weight for your height is <b>{r.minKg}–{r.maxKg} kg</b>.
    </p>
  );
}

function PaceStep({ a, onChange }: { a: Answers; onChange: (p: number) => void }) {
  const options = a.goal === "gain" ? PACES.slice(0, 2) : PACES;
  const weeks = weeksToGoal(a.weightKg, a.targetKg, a.pace) ?? 0;
  const months = Math.max(1, Math.round(weeks / 4.35));
  return (
    <Question title={a.goal === "gain" ? "How fast do you want to gain?" : "How fast do you want to lose?"} hint="Slower is easier to stick with.">
      <div className="ob-rise flex flex-col items-center" style={{ "--d": "200ms" } as React.CSSProperties}>
        <p key={a.pace} className="ob-pop num text-6xl font-bold tracking-tight">{a.pace}<span className="text-3xl"> kg</span></p>
        <p className="mt-1 font-medium text-ink-2">per week</p>
        <div className="mt-10 w-full px-2">
          <input type="range" min={0} max={options.length - 1} step={1} value={Math.max(0, options.indexOf(a.pace))}
            onChange={(e) => { onChange(options[Number(e.target.value)]!); navigator.vibrate?.(4); }}
            aria-label="Pace in kg per week" className="w-full accent-[var(--brand)]" />
          <div className="mt-1 flex justify-between text-xs text-ink-3">{options.map((p) => <span key={p}>{p}</span>)}</div>
        </div>
        <p key={`note-${a.pace}`} className="ob-rise mt-6 text-center text-ink-2">{PACE_NOTE[a.pace]}</p>
        <div className="mt-8 w-full rounded-2xl bg-surface px-4 py-4 text-center shadow-card">
          <p className="text-sm text-ink-2">You'd reach <b className="text-ink">{a.targetKg} kg</b> in about</p>
          <p key={months} className="ob-pop num mt-1 text-2xl font-bold text-brand">{months} month{months === 1 ? "" : "s"}</p>
        </div>
      </div>
    </Question>
  );
}

/** Counts up from 0 to `to` with an ease-out, once. */
function useCountUp(to: number, ms = 1100) {
  const [v, setV] = useState(0);
  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) { setV(to); return; }
    let raf = 0;
    const t0 = performance.now();
    const tick = (t: number) => {
      const p = Math.min(1, (t - t0) / ms);
      setV(Math.round(to * (1 - Math.pow(1 - p, 3))));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [to, ms]);
  return v;
}

function PlanStep({ a, onDone, onBack }: { a: Answers; onDone: () => void; onBack: () => void }) {
  const food = useFoodState();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [drawn, setDrawn] = useState(false);
  const profile: Profile = {
    sex: a.sex ?? "female", age: a.age, heightCm: a.heightCm, weightKg: a.weightKg, activity: a.activity ?? "light", goal: a.goal ?? "maintain",
    ...(a.goal && a.goal !== "maintain" ? { targetWeightKg: a.targetKg, paceKgPerWeek: a.pace } : {}),
  };
  const goals = goalsFromProfile(profile);
  const kcal = useCountUp(goals.calories);
  const weeks = weeksToGoal(a.weightKg, profile.targetWeightKg, profile.paceKgPerWeek);
  useEffect(() => { const t = setTimeout(() => setDrawn(true), 60); return () => clearTimeout(t); }, []);

  const R = 70, C = 2 * Math.PI * R;
  const macros: [string, number, string, number][] = [
    ["Protein", goals.protein_g, "var(--protein)", 0.85], ["Carbs", goals.carbs_g, "var(--carbs)", 1],
    ["Fat", goals.fat_g, "var(--fat)", 0.7], ["Fibre", goals.fibre_g, "var(--fibre)", 0.55],
  ];

  const finish = async () => {
    setSaving(true);
    setError(null);
    try {
      await api.saveProfile(profile);
      await api.saveGoals(goals, today());
      await api.setWeight(today(), { kg: a.weightKg });
      if (profile.targetWeightKg) await api.updateTrackerSettings({ weight: { goalKg: profile.targetWeightKg } });
      await startFoods();
      if (foodState.error) throw new Error(foodState.error);
      markOnboarded();
      onDone();
    } catch (e) {
      setError(e);
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-1 flex-col">
      <p className="ob-rise text-sm font-semibold uppercase tracking-wide text-brand">Your plan is ready</p>
      <h1 className="ob-rise mt-1 text-[28px] font-bold leading-tight tracking-tight" style={{ "--d": "80ms" } as React.CSSProperties}>Eat about this much each day</h1>
      <div className="ob-pop relative mx-auto mt-8 h-48 w-48" style={{ "--d": "150ms" } as React.CSSProperties}>
        <svg viewBox="0 0 160 160" className="h-full w-full -rotate-90" aria-hidden="true">
          <circle cx="80" cy="80" r={R} fill="none" stroke="var(--surface-2)" strokeWidth="12" />
          <circle cx="80" cy="80" r={R} fill="none" stroke="var(--food)" strokeWidth="12" strokeLinecap="round"
            strokeDasharray={C} strokeDashoffset={drawn ? 0 : C} style={{ transition: "stroke-dashoffset 1200ms cubic-bezier(0.2,0.8,0.2,1)" }} />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span className="num text-4xl font-bold tracking-tight">{kcal.toLocaleString()}</span>
          <span className="text-sm text-ink-3">kcal a day</span>
        </div>
      </div>
      <div className="mt-8 grid grid-cols-2 gap-x-5 gap-y-4">
        {macros.map(([label, g, color, share], n) => (
          <div key={label} className="ob-rise" style={{ "--d": `${450 + n * 90}ms` } as React.CSSProperties}>
            <div className="flex justify-between text-sm"><span className="font-medium text-ink-2">{label}</span><span className="num font-semibold">{g} g</span></div>
            <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-surface-2">
              <div className="h-full rounded-full" style={{ width: drawn ? `${share * 100}%` : "0%", background: color, transition: `width 900ms cubic-bezier(0.2,0.8,0.2,1) ${500 + n * 90}ms` }} />
            </div>
          </div>
        ))}
      </div>
      <p className="ob-rise mt-8 rounded-2xl bg-surface px-4 py-3 text-center text-sm text-ink-2 shadow-card" style={{ "--d": "850ms" } as React.CSSProperties}>
        {weeks
          ? <>Reach <b className="text-ink">{profile.targetWeightKg} kg</b> in about <b className="text-ink">{Math.max(1, Math.round(weeks / 4.35))} months</b> at {profile.paceKgPerWeek} kg a week.</>
          : <>Keep your weight steady and eat well. You can change this any time in <b className="text-ink">Me → Daily goals</b>.</>}
      </p>

      <div className="mt-auto space-y-3 pt-8">
        {error ? <ErrorNote error={error} /> : null}
        {!food.done && (
          <div className="ob-rise" style={{ "--d": "950ms" } as React.CSSProperties}>
            <div className="flex justify-between text-xs text-ink-3">
              <span>{food.error ? "Couldn't download the food list" : "Getting 9,000 foods ready…"}</span>
              {!food.error && <span className="num">{Math.round(food.pct)}%</span>}
            </div>
            <div className="relative mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-2">
              <div className="h-full rounded-full bg-brand transition-[width] duration-300" style={{ width: `${food.pct}%` }} />
              <div className="ob-shimmer absolute inset-0" />
            </div>
          </div>
        )}
        <div className="flex items-center gap-3">
          <button type="button" onClick={onBack} aria-label="Back" disabled={saving}
            className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-surface text-ink-2 shadow-card transition-transform active:scale-95">
            <ArrowLeft size={22} />
          </button>
          <button type="button" onClick={() => void (food.error ? startFoods() : finish())} disabled={saving}
            className="ob-rise flex h-14 flex-1 items-center justify-center gap-2 rounded-full bg-brand text-base font-semibold text-brand-ink shadow-card transition-transform active:scale-[0.98] disabled:opacity-70"
            style={{ "--d": "1000ms" } as React.CSSProperties}>
            {food.error ? "Try the download again" : saving ? (food.done ? "Saving…" : "Almost ready…") : <><Check size={20} /> Start my diary</>}
          </button>
        </div>
      </div>
    </div>
  );
}
