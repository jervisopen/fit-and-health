import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { cx } from "../../components/ui.tsx";

const ROW = 48;
const VISIBLE = 5;

/**
 * A snapping scroll wheel (like a phone's date picker): rows shrink, fade and tilt away from the
 * centre, the centred value is the selection, and a tiny vibration marks each step on phones.
 * Styling is applied per frame directly to the rows, so scrolling never re-renders React.
 */
export function Wheel({ values, value, onChange, format = String, label, className }: {
  values: number[];
  value: number;
  onChange: (v: number) => void;
  format?: (v: number) => string;
  label: string;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const frame = useRef(0);
  const settle = useRef<ReturnType<typeof setTimeout>>(undefined);
  const lastIdx = useRef(-1);
  const [centre, setCentre] = useState(() => Math.max(0, values.indexOf(value)));

  const paint = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const mid = el.scrollTop + el.clientHeight / 2;
    for (const child of Array.from(el.children) as HTMLElement[]) {
      const d = (child.offsetTop + ROW / 2 - mid) / ROW;
      const a = Math.min(Math.abs(d), 2.6);
      child.style.transform = `rotateX(${Math.max(-60, Math.min(60, -d * 20))}deg) scale(${1 - a * 0.13})`;
      child.style.opacity = String(1 - a * 0.34);
    }
    const idx = Math.round(el.scrollTop / ROW);
    if (idx !== lastIdx.current) {
      if (lastIdx.current !== -1) navigator.vibrate?.(4);
      lastIdx.current = idx;
      setCentre(idx);
    }
  }, []);

  // Start on the current value (and follow it if it changes from outside, e.g. a unit switch).
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const i = Math.max(0, values.indexOf(value));
    if (Math.round(el.scrollTop / ROW) !== i) el.scrollTop = i * ROW;
    lastIdx.current = i;
    paint();
  }, [values, value, paint]);

  useEffect(() => () => { cancelAnimationFrame(frame.current); clearTimeout(settle.current); }, []);

  const onScroll = () => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(paint);
    clearTimeout(settle.current);
    settle.current = setTimeout(() => {
      const el = ref.current;
      if (!el) return;
      const i = Math.max(0, Math.min(values.length - 1, Math.round(el.scrollTop / ROW)));
      if (values[i] !== value) onChange(values[i]!);
    }, 120);
  };

  const step = (n: number) => {
    const el = ref.current;
    if (!el) return;
    const i = Math.max(0, Math.min(values.length - 1, Math.round(el.scrollTop / ROW) + n));
    el.scrollTo({ top: i * ROW, behavior: "smooth" });
  };

  return (
    <div className={cx("relative", className)} style={{ height: ROW * VISIBLE }}>
      {/* Selection band behind the centre row. */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-1/2 -translate-y-1/2 rounded-2xl bg-surface shadow-card"
        style={{ height: ROW }} />
      <div ref={ref} role="listbox" aria-label={label} aria-activedescendant={`${label}-${centre}`} tabIndex={0}
        onScroll={onScroll}
        onKeyDown={(e) => {
          if (e.key === "ArrowUp") { e.preventDefault(); step(-1); }
          if (e.key === "ArrowDown") { e.preventDefault(); step(1); }
        }}
        className="no-scrollbar relative h-full snap-y snap-mandatory overflow-y-scroll overscroll-contain outline-none [perspective:600px]"
        style={{ paddingBlock: ROW * 2 }}>
        {values.map((v, i) => (
          <div key={v} id={`${label}-${i}`} role="option" aria-selected={i === centre}
            onClick={() => ref.current?.scrollTo({ top: i * ROW, behavior: "smooth" })}
            className={cx("num flex snap-center items-center justify-center text-[28px] leading-none transition-colors will-change-transform",
              i === centre ? "font-bold text-ink" : "font-medium text-ink-3")}
            style={{ height: ROW }}>
            {format(v)}
          </div>
        ))}
      </div>
      {/* Soft fade at the top and bottom edges. */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-14 bg-gradient-to-b from-bg to-transparent" />
      <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t from-bg to-transparent" />
    </div>
  );
}

/** A two-option switch whose highlight slides across (kg / lb, cm / ft). */
export function UnitToggle<T extends string>({ options, value, onChange, label }: {
  options: [T, T]; value: T; onChange: (v: T) => void; label: string;
}) {
  const right = value === options[1];
  return (
    <div role="radiogroup" aria-label={label} className="relative inline-grid grid-cols-2 rounded-full bg-surface-2 p-1">
      <span aria-hidden="true" className="absolute inset-y-1 left-1 w-[calc(50%-4px)] rounded-full bg-brand shadow-card transition-transform duration-300 ease-out"
        style={{ transform: right ? "translateX(100%)" : "none" }} />
      {options.map((o) => (
        <button key={o} type="button" role="radio" aria-checked={value === o} onClick={() => onChange(o)}
          className={cx("relative z-10 min-w-16 rounded-full px-4 py-1.5 text-sm font-semibold transition-colors duration-300",
            value === o ? "text-brand-ink" : "text-ink-2")}>
          {o}
        </button>
      ))}
    </div>
  );
}
