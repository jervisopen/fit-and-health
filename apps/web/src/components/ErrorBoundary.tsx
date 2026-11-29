import { Component, type ReactNode } from "react";
import { TriangleAlert } from "lucide-react";

const RELOAD_KEY = "fh.chunkReloadAt";

/** A screen's code file is gone: the app updated in the background while an older copy was open. */
export function isChunkError(e: unknown): boolean {
  const msg = e instanceof Error ? `${e.name} ${e.message}` : String(e);
  return /dynamically imported module|Importing a module script failed|error loading dynamically imported|ChunkLoadError|Failed to fetch module/i.test(msg);
}

/** Reload once to pick up the new version; returns false if we just did (avoids a loop). */
export function reloadForUpdate(): boolean {
  try {
    const last = Number(sessionStorage.getItem(RELOAD_KEY) ?? 0);
    if (Date.now() - last < 15_000) return false;
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  } catch { /* private mode: still try once */ }
  location.reload();
  return true;
}

type State = { error: unknown };

/** Never a blank screen: an outdated screen reloads into the new version, anything else shows what went wrong. */
export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: unknown): State {
    return { error };
  }

  componentDidCatch(error: unknown) {
    if (isChunkError(error)) reloadForUpdate();
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (isChunkError(error)) {
      return <div className="flex min-h-[60dvh] items-center justify-center px-6 text-center text-sm text-ink-3">Updating fit&amp;health…</div>;
    }
    return (
      <main className="safe-top mx-auto flex min-h-[70dvh] max-w-md flex-col justify-center gap-4 px-6 [--safe-top-pad:2rem]">
        <h1 className="flex items-center gap-2 text-xl font-bold"><TriangleAlert size={22} className="text-warn" /> Something went wrong</h1>
        <p className="text-ink-2">This screen hit an error. Your diary is safe; nothing was lost.</p>
        <p className="break-words rounded-xl bg-surface-2 p-3 font-mono text-xs text-ink-3">{error instanceof Error ? error.message : String(error)}</p>
        <div className="flex gap-2">
          <button type="button" onClick={() => location.reload()} className="h-12 flex-1 rounded-full bg-brand font-semibold text-brand-ink">Reload</button>
          <button type="button" onClick={() => { location.href = "/"; }} className="h-12 flex-1 rounded-full bg-surface-2 font-semibold">Go to Diary</button>
        </div>
      </main>
    );
  }
}
