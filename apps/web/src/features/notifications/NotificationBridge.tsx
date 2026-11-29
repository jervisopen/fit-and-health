import { useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useToast } from "../../components/Toast.tsx";
import { api } from "../../lib/api.ts";
import { today } from "../../lib/dates.ts";
import { loadNotify, syncNotifications } from "../../lib/push.ts";

/**
 * Keeps push reminders in step with the diary, and carries out notification buttons:
 *   - re-plans on open, when the app comes back to the screen, and shortly after any change;
 *   - the service worker asks the open app to show a page (no reload);
 *   - `?do=water` adds a glass, `?do=taken` records a dose (`?do=end` is handled by the Fasting page).
 */
export function NotificationBridge() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const toast = useToast();

  useEffect(() => {
    void syncNotifications();
    let t: ReturnType<typeof setTimeout> | undefined;
    const soon = () => {
      if (!loadNotify().enabled) return;
      clearTimeout(t);
      t = setTimeout(() => void syncNotifications(), 3000);
    };
    const visible = () => { if (document.visibilityState === "visible") void syncNotifications(); };
    document.addEventListener("visibilitychange", visible);
    // Every change in the app ends by refreshing (invalidating) the data it touched.
    const unsub = qc.getQueryCache().subscribe((e) => { if (e.type === "updated" && e.action.type === "invalidate") soon(); });
    return () => { clearTimeout(t); unsub(); document.removeEventListener("visibilitychange", visible); };
  }, [qc]);

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const onMessage = (e: MessageEvent) => {
      const d = e.data as { type?: string; url?: unknown } | null;
      if (d?.type === "fh-open" && typeof d.url === "string" && d.url.startsWith("/")) navigate(d.url);
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    return () => navigator.serviceWorker.removeEventListener("message", onMessage);
  }, [navigate]);

  const handled = useRef("");
  useEffect(() => {
    const p = new URLSearchParams(location.search);
    const act = p.get("do");
    if ((act !== "water" && act !== "taken") || handled.current === location.key) return;
    handled.current = location.key;
    const med = p.get("med"), date = p.get("date"), time = Number(p.get("time"));
    for (const k of ["do", "med", "date", "time"]) p.delete(k);
    navigate({ pathname: location.pathname, search: p.size ? `?${p}` : "" }, { replace: true });
    void (async () => {
      try {
        if (act === "water") {
          const day = await api.trackerDay(today());
          await api.addWater({ date: today(), ml: day.water.glassMl });
          toast(`Added a glass of water (${day.water.glassMl} ml)`);
        } else if (med && date && Number.isFinite(time)) {
          await api.recordDose({ medicineId: med, date, timeMin: time, status: "taken" });
          toast("Marked as taken 💊");
        }
        await qc.invalidateQueries();
      } catch (e) {
        toast(e instanceof Error ? e.message : "Couldn't do that");
      }
    })();
  }, [location, navigate, qc, toast]);

  return null;
}
