import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Activity, Bell, BellOff, BellRing, Droplets, Hourglass, Moon, ShieldCheck, Utensils } from "lucide-react";
import type { NotifyKind, NotifyPrefs } from "../../../../../packages/shared/src/notify.ts";
import { Button, Card, cx, ErrorNote, PageHeader, Switch } from "../../components/ui.tsx";
import { useToast } from "../../components/Toast.tsx";
import { parseTimeInput, timeInputValue } from "../../lib/dates.ts";
import {
  disableNotifications, enableNotifications, loadNotify, onNotifyChange, permission, pushConfigured, pushSupported,
  previewNotifications, queuedCount, savePrefs, sendTestNotification, syncNotifications,
} from "../../lib/push.ts";

type Item = { kind: NotifyKind; title: string; hint: string; extra?: (p: NotifyPrefs, set: (p: NotifyPrefs) => void) => ReactNode };

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const GROUPS: { title: string; icon: ReactNode; tone: string; items: Item[] }[] = [
  {
    title: "Fasting", icon: <Hourglass size={18} />, tone: "bg-fast-soft text-fast",
    items: [
      { kind: "fast_soon", title: "Fast starting soon", hint: "30 minutes before your fast, time for a last meal" },
      { kind: "fast_hour_left", title: "1 hour left", hint: "An hour before you reach your goal" },
      { kind: "fast_done", title: "Fast complete", hint: "The moment you reach your goal" },
      { kind: "record", title: "New record", hint: "Say so when a fast beats your longest one" },
      { kind: "fast_stage", title: "Fasting stages", hint: "At 12, 16, 18 and 24 hours" },
      { kind: "fast_overdue", title: "Still fasting?", hint: "4 hours past your goal, for fasts you start and stop yourself" },
      { kind: "streak", title: "Streak reminder", hint: "7 PM, only if your streak is at stake today" },
      { kind: "week", title: "Weekly review", hint: "Sunday evening" },
    ],
  },
  {
    title: "Meals", icon: <Utensils size={18} />, tone: "bg-food-soft text-food",
    items: [
      { kind: "meal", title: "Meal reminders", hint: "At your meal times (Me → Meals), unless already logged" },
      { kind: "day_check", title: "End-of-day check", hint: "9:30 PM, if fewer than 2 meals are logged" },
    ],
  },
  {
    title: "Water, steps and sleep", icon: <Droplets size={18} />, tone: "bg-water-soft text-water",
    items: [
      {
        kind: "water", title: "Drink water", hint: "Stops for the day once you reach your goal",
        extra: (p, set) => (
          <div className="flex flex-wrap items-center gap-2 text-sm text-ink-2">
            Every
            <select value={p.water.everyMin} onChange={(e) => set({ ...p, water: { ...p.water, everyMin: Number(e.target.value) } })} className="rounded-lg border border-line bg-surface px-2 py-1.5">
              {[60, 90, 120, 180].map((m) => <option key={m} value={m}>{`${m / 60} h`}</option>)}
            </select>
            from <TimeField value={p.water.fromMin} onChange={(v) => set({ ...p, water: { ...p.water, fromMin: v } })} />
            to <TimeField value={p.water.toMin} onChange={(v) => set({ ...p, water: { ...p.water, toMin: v } })} />
          </div>
        ),
      },
      { kind: "steps", title: "Add your steps", hint: "9 PM, if you haven't added today's steps" },
      {
        kind: "bedtime", title: "Bedtime", hint: "30 minutes before bed",
        extra: (p, set) => <Labelled label="Bedtime"><TimeField value={p.bedtimeMin} onChange={(v) => set({ ...p, bedtimeMin: v })} /></Labelled>,
      },
      {
        kind: "wake", title: "Log your sleep", hint: "When you wake up, if last night isn't logged",
        extra: (p, set) => <Labelled label="Wake-up time"><TimeField value={p.wakeMin} onChange={(v) => set({ ...p, wakeMin: v })} /></Labelled>,
      },
      {
        kind: "weigh_in", title: "Weekly weigh-in", hint: "30 minutes after you wake up, once a week",
        extra: (p, set) => (
          <Labelled label="Day">
            <select value={p.weighDay} onChange={(e) => set({ ...p, weighDay: Number(e.target.value) })} className="rounded-lg border border-line bg-surface px-2 py-1.5">
              {WEEKDAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}
            </select>
          </Labelled>
        ),
      },
    ],
  },
  {
    title: "Health", icon: <Activity size={18} />, tone: "bg-brand-soft text-brand",
    items: [
      { kind: "medicine", title: "Medicines", hint: "At each dose time set in Trackers → Medicines, with a Taken button" },
      {
        kind: "glucose", title: "Blood sugar checks", hint: "At the times you choose",
        extra: (p, set) => (
          <div className="flex flex-wrap items-center gap-2">
            {p.glucoseTimes.map((t, i) => (
              <span key={i} className="flex items-center gap-1">
                <TimeField value={t} onChange={(v) => set({ ...p, glucoseTimes: p.glucoseTimes.map((x, j) => (j === i ? v : x)).sort((a, b) => a - b) })} />
                {p.glucoseTimes.length > 1 && (
                  <button type="button" aria-label="Remove time" onClick={() => set({ ...p, glucoseTimes: p.glucoseTimes.filter((_, j) => j !== i) })} className="px-1 text-ink-3">✕</button>
                )}
              </span>
            ))}
            {p.glucoseTimes.length < 4 && (
              <button type="button" onClick={() => set({ ...p, glucoseTimes: [...p.glucoseTimes, 13 * 60] })} className="text-sm font-semibold text-brand">+ Add time</button>
            )}
          </div>
        ),
      },
    ],
  },
  {
    title: "Your data", icon: <ShieldCheck size={18} />, tone: "bg-surface-2 text-ink-2",
    items: [{ kind: "backup", title: "Backup reminder", hint: "Every 30 days, until you save a backup file" }],
  },
];

const whenFmt = new Intl.DateTimeFormat(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });

/** The next few reminders the current settings would send, worked out from the diary right now. */
function ComingUp({ stateKey }: { stateKey: string }) {
  const q = useQuery({ queryKey: ["notify-preview", stateKey], queryFn: previewNotifications, staleTime: 30_000 });
  const next = q.data?.slice(0, 5) ?? [];
  return (
    <Card className="p-4">
      <h2 className="font-semibold">Coming up</h2>
      {q.isPending ? <p className="mt-2 text-sm text-ink-3">Working it out…</p>
        : q.error ? <div className="mt-2"><ErrorNote error={q.error} /></div>
        : !next.length ? <p className="mt-2 text-sm text-ink-3">Nothing in the next 7 days with these settings.</p>
        : (
          <ol className="mt-3 space-y-2.5">
            {next.map((j) => (
              <li key={`${j.tag}-${j.at}`} className="flex items-center gap-3">
                <span className="num w-[6.5rem] shrink-0 whitespace-nowrap rounded-lg bg-surface-2 px-2 py-1 text-center text-xs font-semibold text-ink-2">{whenFmt.format(j.at)}</span>
                <span className="min-w-0 flex-1 truncate text-sm">{j.title}</span>
              </li>
            ))}
          </ol>
        )}
      {q.data && q.data.length > 5 && <p className="mt-3 text-xs text-ink-3">and {q.data.length - 5} more this week</p>}
    </Card>
  );
}

function TimeField({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  return (
    <input type="time" value={timeInputValue(((value % 1440) + 1440) % 1440)} onChange={(e) => e.target.value && onChange(parseTimeInput(e.target.value))}
      className="rounded-lg border border-line bg-surface px-2 py-1 text-sm" />
  );
}

function Labelled({ label, children }: { label: string; children: ReactNode }) {
  return <label className="flex items-center gap-2 text-sm text-ink-2">{label} {children}</label>;
}

export function NotificationsPage() {
  const state = useSyncExternalStore(onNotifyChange, () => JSON.stringify(loadNotify()));
  const { enabled, prefs } = JSON.parse(state) as ReturnType<typeof loadNotify>;
  const toast = useToast();
  const [busy, setBusy] = useState<"on" | "off" | "test" | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [queued, setQueued] = useState(queuedCount);

  useEffect(() => {
    if (!enabled) return;
    void syncNotifications().then(() => setQueued(queuedCount()));
  }, [enabled, state]);

  const run = async (what: "on" | "off" | "test", fn: () => Promise<void>, done: string) => {
    setBusy(what);
    setError(null);
    try { await fn(); toast(done); setQueued(queuedCount()); } catch (e) { setError(e); } finally { setBusy(null); }
  };
  const set = (p: NotifyPrefs) => savePrefs(p);

  if (!pushConfigured() || !pushSupported()) {
    return (
      <div>
        <PageHeader title="Notifications" />
        <div className="space-y-3 px-4 pt-2">
          <Card className="p-5">
            <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-surface-2 text-ink-3"><BellOff size={24} /></span>
            <h2 className="mt-3 text-lg font-bold">{pushConfigured() ? "This browser can't show notifications" : "Not available on this site yet"}</h2>
            <p className="mt-1 text-sm text-ink-2">
              {pushConfigured()
                ? "Use Chrome on Android, or install the app to your home screen. iPhone support is coming later."
                : "Reminders need a small, free push sender connected to this site. If you run this site, see apps/push/README.md in the code."}
            </p>
            <p className="mt-3 text-sm text-ink-3">Meanwhile, fasting and medicine reminders can go in your phone's calendar from their settings.</p>
          </Card>
        </div>
      </div>
    );
  }

  const blocked = permission() === "denied";
  const on = Object.values(prefs.kinds).filter(Boolean).length;

  return (
    <div>
      <PageHeader title="Notifications" />
      <div className="space-y-3 px-4 pb-8 pt-2">
        <Card className="relative overflow-hidden p-5">
          <div aria-hidden="true" className="pointer-events-none absolute -right-10 -top-10 h-40 w-40 rounded-full bg-brand-soft opacity-70 blur-2xl" />
          <div className="relative">
            <span className={cx("flex h-12 w-12 items-center justify-center rounded-2xl", enabled ? "bg-brand text-brand-ink" : "bg-brand-soft text-brand")}>
              {enabled ? <BellRing size={24} /> : <Bell size={24} />}
            </span>
            <h2 className="mt-3 text-lg font-bold">{enabled ? "Notifications are on" : "Reminders, even when the app is closed"}</h2>
            <p className="mt-1 text-sm text-ink-2">
              {enabled
                ? `${on} kinds of reminder on${queued !== null ? ` · ${queued} queued for the next 7 days` : ""}.`
                : "Fast ending, medicine time, a glass of water: your phone tells you, at the right time."}
            </p>
            {blocked && !enabled && !error && (
              <p className="mt-3 rounded-xl bg-warn-soft p-3 text-sm text-warn">
                Notifications are blocked for this site. Tap the icon left of the address (or the app's settings), allow Notifications, then come back.
              </p>
            )}
            {error ? <div className="mt-3"><ErrorNote error={error} /></div> : null}
            <div className="mt-4 flex flex-wrap gap-2">
              {enabled ? (
                <>
                  <Button onClick={() => void run("test", sendTestNotification, "Test sent. It should arrive in a few seconds.")} disabled={busy !== null}>
                    {busy === "test" ? "Sending…" : "Send a test"}
                  </Button>
                  <Button variant="secondary" onClick={() => void run("off", disableNotifications, "Notifications turned off")} disabled={busy !== null}>
                    {busy === "off" ? "Turning off…" : "Turn off"}
                  </Button>
                </>
              ) : (
                <Button block onClick={() => void run("on", enableNotifications, "Notifications are on")} disabled={busy !== null}>
                  <Bell size={18} /> {busy === "on" ? "Turning on…" : "Turn on notifications"}
                </Button>
              )}
            </div>
          </div>
        </Card>

        <ComingUp stateKey={state} />

        {GROUPS.map((g) => (
          <Card key={g.title} className="overflow-hidden">
            <h2 className="flex items-center gap-2.5 px-4 pt-4 font-semibold">
              <span className={cx("flex h-8 w-8 items-center justify-center rounded-xl", g.tone)}>{g.icon}</span>
              {g.title}
            </h2>
            <ul className="mt-2 divide-y divide-line">
              {g.items.map((it) => {
                const checked = prefs.kinds[it.kind];
                return (
                  <li key={it.kind} className="px-4 py-3">
                    <div className="flex items-center gap-3">
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-semibold">{it.title}</p>
                        <p className="text-xs text-ink-3">{it.hint}</p>
                      </div>
                      <Switch checked={checked} label={it.title} onChange={(v) => set({ ...prefs, kinds: { ...prefs.kinds, [it.kind]: v } })} />
                    </div>
                    {checked && it.extra && <div className="mt-2.5">{it.extra(prefs, set)}</div>}
                  </li>
                );
              })}
            </ul>
          </Card>
        ))}

        <Card className="p-4">
          <div className="flex items-center gap-3">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-surface-2 text-ink-2"><Moon size={18} /></span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold">Quiet hours</p>
              <p className="text-xs text-ink-3">Nothing at night, except fast complete and medicines</p>
            </div>
            <Switch checked={!!prefs.quiet} label="Quiet hours" onChange={(v) => set({ ...prefs, quiet: v ? { from: 22 * 60, to: 7 * 60 } : null })} />
          </div>
          {prefs.quiet && (
            <div className="mt-3 flex items-center gap-2 text-sm text-ink-2">
              From <TimeField value={prefs.quiet.from} onChange={(v) => set({ ...prefs, quiet: { ...prefs.quiet!, from: v } })} />
              to <TimeField value={prefs.quiet.to} onChange={(v) => set({ ...prefs, quiet: { ...prefs.quiet!, to: v } })} />
            </div>
          )}
        </Card>

        <p className="px-1 text-xs leading-relaxed text-ink-3">
          Your phone works out each reminder and sends only its time and text to the push sender, which delivers it through
          Google's push service, encrypted. It never gets your food, calories, weight or sleep. Medicine names are included
          only if medicine reminders are on. Changes are sent next time the app is open.
        </p>
      </div>
    </div>
  );
}
