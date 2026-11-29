import { Check, ChevronRight, Flame, Target, Timer, Trophy } from "lucide-react";
import type { ReactNode } from "react";
import {
  computeStreaks, FASTING_STAGES, fastedHoursByDay, stageAt, type FastingLogDTO, type FastingPlanDTO,
} from "../../../../../packages/shared/src/fasting.ts";
import { addDaysIso, dateInZone, formatDuration, HOUR } from "../../../../../packages/shared/src/time.ts";
import { Card, cx } from "../../components/ui.tsx";
import { browserTimeZone, clockTime } from "./hooks.ts";
import { stageIcon } from "./stageIcons.tsx";

/** What the body is doing right now, and how far it is to the next stage. */
export function CurrentStageCard({ elapsedMs }: { elapsedMs: number }) {
  const { current, next, msToNext } = stageAt(elapsedMs);
  const Icon = stageIcon(current.key);
  const NextIcon = next ? stageIcon(next.key) : null;
  const span = next ? (next.fromHours - current.fromHours) * HOUR : 1;
  const pct = next ? Math.min(100, Math.max(0, ((span - msToNext!) / span) * 100)) : 100;
  return (
    <Card className="p-4">
      <div className="flex gap-3.5">
        <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-fast text-fast-ink shadow-card">
          <Icon size={24} strokeWidth={2.2} />
        </span>
        <div className="min-w-0">
          <p className="text-xs font-medium uppercase tracking-wider text-fast">Current stage</p>
          <h2 className="text-lg font-bold leading-tight">{current.name}</h2>
        </div>
      </div>
      <p className="mt-3 text-sm leading-relaxed text-ink-2">{current.description}</p>
      {next && NextIcon && (
        <div className="mt-4">
          <div className="h-2.5 overflow-hidden rounded-full bg-surface-2">
            <div className="h-full rounded-full bg-fast transition-[width] duration-1000" style={{ width: `${pct}%` }} />
          </div>
          <p className="mt-2 flex items-center gap-1.5 text-xs text-ink-3">
            <NextIcon size={14} className="text-fast" />
            <span><b className="font-semibold text-ink-2">{next.name}</b> in {formatDuration(msToNext!)}</span>
          </p>
        </div>
      )}
    </Card>
  );
}

/** All stages as a timeline, with the ones already reached in this fast filled in. */
export function StagesCard({ elapsedMs }: { elapsedMs: number | null }) {
  const hours = elapsedMs === null ? -1 : elapsedMs / HOUR;
  return (
    <Card className="p-4">
      <h2 className="font-semibold">Fasting stages</h2>
      <ol className="mt-4">
        {FASTING_STAGES.map((s, i) => {
          const next = FASTING_STAGES[i + 1];
          const reached = hours >= s.fromHours;
          const current = reached && (!next || hours < next.fromHours);
          const Icon = stageIcon(s.key);
          return (
            <li key={s.key} className="relative flex gap-3.5 pb-5 last:pb-0">
              {next && (
                <span aria-hidden="true" className={cx("absolute left-[17px] top-9 h-[calc(100%-2.25rem)] w-0.5 rounded-full",
                  hours >= next.fromHours ? "bg-fast" : "bg-line")} />
              )}
              <span className={cx("relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-colors",
                current ? "bg-fast text-fast-ink ring-4 ring-fast-soft" : reached ? "bg-fast-soft text-fast" : "bg-surface-2 text-ink-3")}>
                {reached && !current ? <Check size={17} strokeWidth={2.6} /> : <Icon size={17} />}
              </span>
              <div className="min-w-0 pt-0.5">
                <p className="flex items-center gap-2 text-sm font-semibold">
                  <span className={cx(current && "text-fast")}>{s.name}</span>
                  <span className={cx("rounded-full px-2 py-0.5 text-[11px] font-semibold",
                    reached ? "bg-fast-soft text-fast" : "bg-surface-2 text-ink-3")}>{s.fromHours} h</span>
                </p>
                <p className="mt-0.5 text-xs leading-relaxed text-ink-3">{s.description}</p>
              </div>
            </li>
          );
        })}
      </ol>
      <p className="mt-4 rounded-xl bg-surface-2 p-3 text-[11px] leading-relaxed text-ink-3">
        General information, not medical advice. Timings vary with your last meal, activity and metabolism.
        Check with a doctor before fasting if you're pregnant, diabetic, underweight or on medication.
      </p>
    </Card>
  );
}

function Stat({ icon, tone, label, value }: { icon: ReactNode; tone: "fast" | "food" | "water" | "brand"; label: string; value: string }) {
  const tones = {
    fast: "bg-fast-soft text-fast", food: "bg-food-soft text-food", water: "bg-water-soft text-water", brand: "bg-brand-soft text-brand",
  };
  return (
    <Card className="flex items-center gap-3 p-3.5">
      <span className={cx("flex h-10 w-10 shrink-0 items-center justify-center rounded-xl", tones[tone])}>{icon}</span>
      <div className="min-w-0">
        <p className="num text-lg font-bold leading-tight">{value}</p>
        <p className="truncate text-xs text-ink-3">{label}</p>
      </div>
    </Card>
  );
}

export function StatsCard({ logs, plan }: { logs: FastingLogDTO[]; plan: FastingPlanDTO | null }) {
  const tz = plan?.timezone ?? browserTimeZone();
  const today = dateInZone(Date.now(), tz);
  const { current, longest } = computeStreaks(logs, tz, today);
  const week = logs.filter((l) => l.endedAt && l.endedAt > Date.now() - 7 * 24 * HOUR);
  const avg = week.length ? week.reduce((s, l) => s + (l.endedAt! - l.startedAt), 0) / week.length : 0;
  const met = logs.filter((l) => l.isGoalMet).length;
  const days = (n: number) => `${n} day${n === 1 ? "" : "s"}`;
  return (
    <div className="grid grid-cols-2 gap-3">
      <Stat icon={<Flame size={20} />} tone="food" label="Current streak" value={days(current)} />
      <Stat icon={<Trophy size={20} />} tone="brand" label="Longest streak" value={days(longest)} />
      <Stat icon={<Timer size={20} />} tone="water" label="Average, 7 days" value={avg ? formatDuration(avg) : "–"} />
      <Stat icon={<Target size={20} />} tone="fast" label="Goals met" value={`${met}/${logs.length}`} />
    </div>
  );
}

/** Hours fasted on each of the last 7 days against the plan's goal. */
export function WeekChart({ logs, plan }: { logs: FastingLogDTO[]; plan: FastingPlanDTO | null }) {
  const tz = plan?.timezone ?? browserTimeZone();
  const today = dateInZone(Date.now(), tz);
  const dates = Array.from({ length: 7 }, (_, i) => addDaysIso(today, i - 6));
  const days = fastedHoursByDay(logs, tz, dates);
  const goal = plan?.fastingHours ?? 16;
  const max = Math.max(goal + 4, ...days.map((d) => d.hours));
  const H = 132;
  const fmt = new Intl.DateTimeFormat(undefined, { weekday: "narrow", timeZone: "UTC" });
  const total = days.reduce((s, d) => s + d.hours, 0);
  const metDays = days.filter((d) => d.goalMet).length;

  return (
    <Card className="p-4">
      <div className="flex items-start justify-between">
        <div>
          <h2 className="font-semibold">Last 7 days</h2>
          <p className="text-xs text-ink-3">{Math.round(total)} h fasted · goal met {metDays} of 7 days</p>
        </div>
        <span className="rounded-full bg-fast-soft px-2.5 py-1 text-xs font-semibold text-fast">Goal {goal} h</span>
      </div>
      <div className="relative mt-4" style={{ height: H }}>
        <div className="absolute inset-x-0 border-t-2 border-dashed border-fast/40" style={{ bottom: (goal / max) * H }} aria-hidden="true" />
        <ol className="absolute inset-0 grid grid-cols-7 gap-2.5">
          {days.map((d) => (
            <li key={d.date} className="relative flex h-full justify-center">
              <div className="relative h-full w-full max-w-7 overflow-hidden rounded-full bg-surface-2"
                title={`${d.date}: ${d.hours.toFixed(1)} h`} aria-label={`${d.date}: ${d.hours.toFixed(1)} hours`}>
                <div className="absolute inset-x-0 bottom-0 rounded-full transition-[height] duration-700"
                  style={{ height: d.hours ? Math.max((d.hours / max) * H, 10) : 0, background: d.goalMet ? "var(--fast)" : "var(--food)" }} />
              </div>
            </li>
          ))}
        </ol>
      </div>
      <ol className="mt-2 grid grid-cols-7 gap-2.5 text-center text-[11px] text-ink-3">
        {days.map((d) => (
          <li key={d.date}>
            <span className={cx("inline-flex h-6 w-6 items-center justify-center rounded-full", d.date === today && "bg-ink font-bold text-bg")}>
              {fmt.format(new Date(`${d.date}T12:00:00Z`))}
            </span>
          </li>
        ))}
      </ol>
      <div className="mt-3 flex justify-center gap-4 text-[11px] text-ink-3">
        <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-fast" /> Goal met</span>
        <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-food" /> Shorter</span>
      </div>
    </Card>
  );
}

export function HistoryList({ logs, onOpen }: { logs: FastingLogDTO[]; onOpen: (l: FastingLogDTO) => void }) {
  const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short" });
  if (!logs.length) return null;
  return (
    <Card className="overflow-hidden">
      <h2 className="px-4 pt-4 font-semibold">History</h2>
      <ul className="mt-2 divide-y divide-line">
        {logs.map((l) => (
          <li key={l.id}>
            <button type="button" onClick={() => onOpen(l)} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-surface-2">
              <span className={cx("flex h-10 w-10 shrink-0 items-center justify-center rounded-xl",
                l.isGoalMet ? "bg-fast-soft text-fast" : "bg-food-soft text-food")}>
                {l.isGoalMet ? <Check size={18} strokeWidth={2.6} /> : <Timer size={18} />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold">{dayFmt.format(l.endedAt!)}</span>
                <span className="block text-xs text-ink-3">
                  {clockTime(l.startedAt, l.endedAt!)} → {clockTime(l.endedAt!, l.endedAt!)}{l.origin === "auto" ? " · auto" : ""}
                </span>
              </span>
              <span className={cx("num rounded-full px-2.5 py-1 text-sm font-semibold", l.isGoalMet ? "bg-fast-soft text-fast" : "bg-surface-2 text-ink-2")}>
                {formatDuration(l.endedAt! - l.startedAt)}
              </span>
              <ChevronRight size={16} className="shrink-0 text-ink-3" />
            </button>
          </li>
        ))}
      </ul>
    </Card>
  );
}
