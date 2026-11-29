import { useMemo, useState } from "react";
import { Link } from "react-router";
import { Check, HeartHandshake, MessageSquarePlus, Plus } from "lucide-react";
import {
  checkSubmission, FOOD_VALUE_SOURCE_LABEL, FOOD_VALUE_SOURCES, SHARED_NUTRIENTS, type FoodValueSource,
} from "../../../../../packages/shared/src/community.ts";
import { Button, cx, ErrorNote, Sheet, Spinner } from "../../components/ui.tsx";
import { useToast } from "../../components/Toast.tsx";
import { communityAvailable, requestedBefore, requestFood, shareFood, sharedAt } from "../../lib/community.ts";
import { kcal } from "../../lib/format.ts";
import { useFood } from "../../lib/queries.ts";

/** Under search results: ask for a food that's missing (one vote per phone), or make it yourself. */
export function RequestFoodCard({ term, createHref, noResults }: { term: string; createHref: string; noResults: boolean }) {
  const [state, setState] = useState<{ busy?: boolean; done?: number; error?: string }>(() => (requestedBefore(term) ? { done: 0 } : {}));
  const [forTerm, setForTerm] = useState(term);
  if (forTerm !== term) { setForTerm(term); setState(requestedBefore(term) ? { done: 0 } : {}); }
  const ask = async () => {
    setState({ busy: true });
    try { const r = await requestFood(term); setState({ done: r.voters }); } catch (e) { setState({ error: (e as Error).message }); }
  };
  return (
    <div className={cx("mx-4 rounded-2xl border border-dashed border-line p-4", noResults ? "mt-2" : "mt-4")}>
      <p className="font-semibold">{noResults ? <>No match for “{term}”</> : <>Can't find “{term}”?</>}</p>
      {communityAvailable() && (
        state.done !== undefined ? (
          <p className="mt-1 flex items-center gap-1.5 text-sm text-brand">
            <Check size={16} /> Requested{state.done > 1 ? ` · ${state.done} people have asked for it` : ""}. The most-asked foods are added first.
          </p>
        ) : (
          <p className="mt-1 text-sm text-ink-2">Ask for it to be added. Foods many people ask for are added first.</p>
        )
      )}
      {state.error && <p role="alert" className="mt-1 text-sm text-over">{state.error}</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        {communityAvailable() && state.done === undefined && (
          <button type="button" onClick={() => void ask()} disabled={state.busy}
            className="inline-flex h-10 items-center gap-1.5 rounded-full bg-brand px-4 text-sm font-semibold text-brand-ink disabled:opacity-60">
            <MessageSquarePlus size={17} /> {state.busy ? "Sending…" : "Request it"}
          </button>
        )}
        <Link to={createHref} className="inline-flex h-10 items-center gap-1.5 rounded-full bg-surface-2 px-4 text-sm font-semibold text-ink-2">
          <Plus size={17} /> Add it myself
        </Link>
      </div>
    </div>
  );
}

/** Share one of your foods with everyone; it's reviewed before it reaches other people. */
export function ShareFoodSheet({ foodId, onClose }: { foodId: string | null; onClose: () => void }) {
  const food = useFood(foodId);
  const toast = useToast();
  const [source, setSource] = useState<FoodValueSource | null>(null);
  const [note, setNote] = useState("");
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const f = food.data;
  const serving = f?.measures.find((m) => m.kind === "food") ?? (f ? { name: "100 g", weightG: 100 } : null);
  const submission = useMemo(() => {
    if (!f || !serving) return null;
    const perServing: Record<string, number> = {};
    for (const k of SHARED_NUTRIENTS) {
      const v = f.per100g[k];
      if (typeof v === "number") perServing[k] = Math.round(((v * serving.weightG) / 100) * 10) / 10;
    }
    return {
      name: f.name, brand: f.brand, isVeg: f.isVeg, servingName: serving.name, servingWeightG: serving.weightG,
      perServing, source: source ?? "other", sourceNote: note.trim() || null,
    };
  }, [f, serving, source, note]);
  const check = submission ? checkSubmission(submission) : null;
  const already = foodId ? sharedAt(foodId) : null;

  const send = async () => {
    if (!foodId || !check?.ok) return;
    setBusy(true);
    setError(null);
    try {
      await shareFood(foodId, check.food);
      toast("Thank you! It reaches everyone once it's reviewed.");
      onClose();
    } catch (e) { setError(e); } finally { setBusy(false); }
  };

  return (
    <Sheet open={foodId !== null} onClose={onClose} title="Share with everyone"
      footer={f && check?.ok ? (
        <Button block onClick={() => void send()} disabled={!source || !consent || busy}>
          <HeartHandshake size={18} /> {busy ? "Sending…" : "Share this food"}
        </Button>
      ) : undefined}>
      {!f ? <Spinner /> : (
        <div className="space-y-4">
          <p className="text-sm text-ink-2">
            Others will find it in search after a quick check that the values look right. Only the food is sent: no name, no account, nothing from your diary.
          </p>
          <div className="rounded-2xl bg-surface-2 p-4">
            <p className="font-semibold">{f.name}{f.brand ? <span className="font-normal text-ink-3"> · {f.brand}</span> : null}</p>
            <p className="text-xs text-ink-3">1 {serving!.name} · {Math.round(serving!.weightG)} g</p>
            <div className="mt-3 grid grid-cols-4 gap-2 text-center">
              {([["kcal", "energy_kcal"], ["Protein", "protein_g"], ["Carbs", "carbs_g"], ["Fat", "fat_g"]] as const).map(([label, k]) => (
                <div key={k} className="rounded-xl bg-surface px-1 py-2">
                  <p className="num text-sm font-bold">{submission!.perServing[k] === undefined ? "–" : k === "energy_kcal" ? kcal(submission!.perServing[k]!) : `${submission!.perServing[k]} g`}</p>
                  <p className="text-[11px] text-ink-3">{label}</p>
                </div>
              ))}
            </div>
          </div>
          {already && <p className="rounded-xl bg-brand-soft p-3 text-sm text-brand">You shared this on {new Date(already).toLocaleDateString()}. Sharing again sends your latest values.</p>}
          {check && !check.ok ? (
            <div className="space-y-2">
              <p className="rounded-xl bg-warn-soft p-3 text-sm text-warn">{check.error}</p>
              <Link to={`/foods/edit/${encodeURIComponent(foodId!)}`} onClick={onClose} className="text-sm font-semibold text-brand">Edit this food</Link>
            </div>
          ) : (
            <>
              <div>
                <p className="mb-2 text-sm font-medium text-ink-2">Where are these values from?</p>
                <div className="flex flex-wrap gap-2" role="radiogroup">
                  {FOOD_VALUE_SOURCES.map((s) => (
                    <button key={s} type="button" role="radio" aria-checked={source === s} onClick={() => setSource(s)}
                      className={cx("rounded-full border px-3 py-1.5 text-sm", source === s ? "border-brand bg-brand-soft font-semibold text-brand" : "border-line text-ink-2")}>
                      {FOOD_VALUE_SOURCE_LABEL[s]}
                    </button>
                  ))}
                </div>
                <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={200}
                  placeholder={source === "website" ? "Link or book name (optional)" : source === "label" ? "e.g. Haldiram's 200 g pack (optional)" : "Anything that helps the review (optional)"}
                  className="input mt-2" />
              </div>
              {check?.ok && check.warnings.map((w) => <p key={w} className="rounded-xl bg-warn-soft p-3 text-sm text-warn">{w} Double-check before sharing.</p>)}
              <label className="flex items-start gap-3 text-sm text-ink-2">
                <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-0.5 h-5 w-5 accent-[var(--brand)]" />
                <span>I'm happy for this food to be shared freely, so anyone can use it (public domain, CC0).</span>
              </label>
            </>
          )}
          {error ? <ErrorNote error={error} /> : null}
        </div>
      )}
    </Sheet>
  );
}

export { communityAvailable };
