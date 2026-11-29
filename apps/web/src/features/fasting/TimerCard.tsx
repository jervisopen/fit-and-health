import { Play, Square } from "lucide-react";
import { FASTING_STAGES, stageAt, type FastingStatusDTO } from "../../../../../packages/shared/src/fasting.ts";
import { formatClock, formatDuration, HOUR } from "../../../../../packages/shared/src/time.ts";
import { Card, cx } from "../../components/ui.tsx";
import { clockTime } from "./hooks.ts";
import { stageIcon } from "./stageIcons.tsx";

const SIZE = 272;
const STROKE = 18;
const R = (SIZE - STROKE) / 2 - 14; // room outside the ring for the stage badges
const C = 2 * Math.PI * R;
const TICKS = 48;

function point(fraction: number, radius = R) {
  const a = fraction * 2 * Math.PI - Math.PI / 2;
  return { x: SIZE / 2 + radius * Math.cos(a), y: SIZE / 2 + radius * Math.sin(a) };
}

const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: "short" });
const timeFmt = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
/** "Today" / "Tomorrow" / "Yesterday" / "Thu". */
function dayName(ms: number, now: number) {
  const d = (x: number) => { const t = new Date(x); return new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime(); };
  const diff = Math.round((d(ms) - d(now)) / 86_400_000);
  return diff === 0 ? "Today" : diff === 1 ? "Tomorrow" : diff === -1 ? "Yesterday" : dayFmt.format(ms);
}

/** The big ring: fasting progress toward the goal with a badge for each stage, or the eating window. */
export function TimerCard({ status, now, onStart, onEnd }: {
  status: FastingStatusDTO; now: number; onStart: () => void; onEnd: () => void;
}) {
  const fast = status.fast;
  const fasting = status.state === "fasting" && fast;

  let fraction = 0;
  let color = "var(--food)";
  let pill: string;
  let caption: string;
  let big: string;
  let foot: string;
  let left: [string, number | null];
  let right: [string, number | null];

  if (fasting) {
    const elapsed = now - fast.startedAt;
    const target = fast.targetEndAt - fast.startedAt;
    const done = elapsed >= target;
    fraction = Math.min(elapsed / target, 1);
    color = "var(--fast)";
    pill = done ? "Goal reached" : "You're fasting";
    caption = "Elapsed time";
    big = formatClock(elapsed);
    foot = done ? `+${formatDuration(elapsed - target)} past goal` : `${Math.floor(fraction * 100)}% · ${formatDuration(target - elapsed)} left`;
    left = ["Started", fast.startedAt];
    right = [done ? "Goal was" : "Goal", fast.targetEndAt];
  } else {
    const since = status.eating?.since ?? null;
    const next = status.eating?.nextFastAt ?? null;
    pill = status.state === "idle" ? "Ready when you are" : "Eating window";
    if (next && since) fraction = Math.min(Math.max((now - since) / (next - since), 0), 1);
    else if (since && status.plan) fraction = Math.min((now - since) / (status.plan.eatingHours * HOUR), 1);
    caption = next ? "Fast starts in" : since ? "Since last fast" : "No fast running";
    big = next ? formatClock(Math.max(next - now, 0)) : since ? formatClock(now - since) : "00:00:00";
    foot = next ? `at ${clockTime(next, now)}` : "Start whenever you like";
    left = ["Last fast ended", since];
    right = ["Next fast", next];
  }

  const target = fasting ? fast.targetEndAt - fast.startedAt : 0;
  const hours = fasting ? (now - fast.startedAt) / HOUR : -1;
  const badges = fasting
    ? FASTING_STAGES.filter((s) => s.fromHours > 0 && s.fromHours * HOUR < target).map((s) => ({ ...s, ...point((s.fromHours * HOUR) / target) }))
    : [];
  const current = fasting ? stageAt(now - fast.startedAt).current : null;
  const knob = point(fraction);
  const gradId = fasting ? "ring-fast" : "ring-eat";

  return (
    <Card className="relative overflow-hidden px-5 pb-5 pt-4">
      {/* Soft glow behind the ring in the phase's colour. */}
      <div aria-hidden="true" className="pointer-events-none absolute left-1/2 top-24 h-64 w-64 -translate-x-1/2 rounded-full opacity-60 blur-3xl"
        style={{ background: fasting ? "var(--fast-soft)" : "var(--food-soft)" }} />

      <div className="relative flex justify-center">
        <span className={cx("inline-flex items-center gap-2 rounded-full px-3 py-1 text-xs font-semibold",
          fasting ? "bg-fast-soft text-fast" : "bg-food-soft text-food")}>
          <span className="relative flex h-2 w-2">
            {fasting && <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-fast opacity-60 motion-reduce:hidden" />}
            <span className="relative inline-flex h-2 w-2 rounded-full" style={{ background: color }} />
          </span>
          {pill}
        </span>
      </div>

      <div className="relative mx-auto mt-2" style={{ width: SIZE, height: SIZE }}>
        <svg width={SIZE} height={SIZE} aria-hidden="true" className="overflow-visible">
          <defs>
            <linearGradient id={gradId} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity={0.45} />
              <stop offset="100%" stopColor={color} />
            </linearGradient>
          </defs>
          {/* Clock-face ticks inside the ring. */}
          {Array.from({ length: TICKS }, (_, i) => {
            const major = i % 6 === 0;
            const a = point(i / TICKS, R - STROKE / 2 - 8);
            const b = point(i / TICKS, R - STROKE / 2 - (major ? 16 : 12));
            const lit = i / TICKS <= fraction;
            return <line key={i} x1={a.x} y1={a.y} x2={b.x} y2={b.y} strokeLinecap="round" strokeWidth={major ? 2 : 1.25}
              stroke={lit ? color : "var(--ink-3)"} opacity={lit ? 0.9 : 0.3} />;
          })}
          <circle cx={SIZE / 2} cy={SIZE / 2} r={R} fill="none" stroke="var(--surface-2)" strokeWidth={STROKE} />
          <circle cx={SIZE / 2} cy={SIZE / 2} r={R} fill="none" stroke={`url(#${gradId})`} strokeWidth={STROKE} strokeLinecap="round"
            strokeDasharray={C} strokeDashoffset={C * (1 - fraction)} transform={`rotate(-90 ${SIZE / 2} ${SIZE / 2})`}
            style={{ transition: "stroke-dashoffset 900ms linear" }} />
          {fraction > 0 && (
            <g style={{ filter: `drop-shadow(0 0 6px ${color})` }}>
              <circle cx={knob.x} cy={knob.y} r={STROKE / 2 + 3} fill={color} stroke="var(--surface)" strokeWidth={3} />
              <circle cx={knob.x} cy={knob.y} r={3.5} fill="var(--surface)" />
            </g>
          )}
        </svg>

        {/* Stage badges sit on the ring; reached ones fill in, the current one glows. */}
        {badges.map((b) => {
          const Icon = stageIcon(b.key);
          const reached = hours >= b.fromHours;
          const now_ = current?.key === b.key;
          return (
            <span key={b.key} title={`${b.name} · ${b.fromHours} h`}
              className={cx("absolute flex h-8 w-8 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 shadow-card transition-colors duration-500",
                reached ? "border-fast bg-fast text-fast-ink" : "border-line bg-surface text-ink-3", now_ && "ring-4 ring-fast-soft")}
              style={{ left: b.x, top: b.y }}>
              <Icon size={15} strokeWidth={2.4} />
            </span>
          );
        })}

        <div className="absolute inset-0 flex flex-col items-center justify-center text-center" aria-live="off">
          <span className="text-xs font-medium uppercase tracking-wider text-ink-3">{caption}</span>
          <span className="num mt-1 text-[44px] font-bold leading-none tracking-tight">{big}</span>
          <span className="mt-2 rounded-full bg-surface-2 px-2.5 py-1 text-xs font-medium text-ink-2">{foot}</span>
        </div>
      </div>

      <div className="relative mt-3 grid grid-cols-2 divide-x divide-line rounded-2xl bg-surface-2/70 py-3">
        {[left, right].map(([label, at]) => (
          <div key={label} className="px-3 text-center">
            <p className="text-xs text-ink-3">{label}{at ? ` · ${dayName(at, now)}` : ""}</p>
            <p className="num mt-0.5 text-lg font-bold">{at ? timeFmt.format(at) : "–"}</p>
          </div>
        ))}
      </div>
      {fasting && fast.origin === "auto" && <p className="relative mt-2 text-center text-xs text-ink-3">Auto-tracked from your schedule</p>}

      <button type="button" onClick={fasting ? onEnd : onStart}
        className={cx("relative mt-4 flex h-14 w-full items-center justify-center gap-2 rounded-full text-base font-semibold shadow-card transition-transform active:scale-[0.98]",
          fasting ? "border-2 border-fast bg-surface text-fast" : "bg-fast text-fast-ink")}>
        {fasting ? <><Square size={18} fill="currentColor" /> End fast</> : <><Play size={18} fill="currentColor" /> {status.eating?.nextFastAt ? "Start fast early" : "Start fast"}</>}
      </button>
    </Card>
  );
}
