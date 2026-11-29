/**
 * Local-first host: the whole API (the same Hono app the Node server runs) inside a Web Worker,
 * on SQLite WebAssembly stored in the browser's private file system (OPFS). Nothing leaves the
 * device except: the one-time food dataset download, barcode lookups (Open Food Facts) and Snap
 * photos sent to the vision provider the user configured with their own key.
 */
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { applyMigrations } from "../../../server/src/db/types.ts";
import { createApp } from "../../../server/src/app.ts";
import { setSeedLoader, type SeedFile } from "../../../../data/ingest/lib/seeds.ts";
import { ensureStaples, replaceCommunityFoods, replaceDatasetFoods, replaceUsdaFoods, usdaFoodsFrom } from "../../../../data/ingest/build-core.ts";
import type { CommunityFile } from "../../../../packages/shared/src/community.ts";
import { USDA_BULK_PATH, USDA_LICENCE, type UsdaBulkFile } from "../../../../data/ingest/sources/usda.ts";
import { IFCT_URL, ifctRecords } from "../../../../data/ingest/sources/ifct.ts";
import { INDB_URL, indbRecords } from "../../../../data/ingest/sources/indb.ts";
import genericUnits from "../../../../data/seeds/generic_units.csv?raw";
import densities from "../../../../data/seeds/densities.csv?raw";
import pieceWeights from "../../../../data/seeds/piece_weights.csv?raw";
import synonyms from "../../../../data/seeds/synonyms.csv?raw";
import staples from "../../../../data/seeds/staples.json?raw";
import { WasmDb } from "./sqlite-db.ts";
import type { FromWorker, ToWorker } from "./protocol.ts";
import { getSnapshot, listSnapshots, putSnapshot, type SnapshotReason } from "./snapshots.ts";

const SEEDS: Record<SeedFile, string> = {
  "generic_units.csv": genericUnits, "densities.csv": densities, "piece_weights.csv": pieceWeights, "synonyms.csv": synonyms,
  "staples.json": staples,
};
setSeedLoader((file) => SEEDS[file]);

const migrations = Object.entries(
  import.meta.glob("../../../server/src/db/migrations/*.sql", { query: "?raw", import: "default", eager: true }) as Record<string, string>,
).map(([file, sql]) => ({ name: file.split("/").pop()!, sql }));

const post = (msg: FromWorker, transfer: Transferable[] = []) =>
  (self as unknown as { postMessage(m: unknown, t: Transferable[]): void }).postMessage(msg, transfer);

type Sqlite3 = Awaited<ReturnType<typeof sqlite3InitModule>>;
type Pool = Awaited<ReturnType<Sqlite3["installOpfsSAHPoolVfs"]>>;
type Host = { db: WasmDb; raw: { pointer?: unknown }; app: ReturnType<typeof createApp>; persistent: boolean };

const DB_FILE = "/fit-and-health.db";
let sqlite3: Sqlite3;
let pool: Pool | null = null;

/** An in-memory database holding a copy of `bytes` (a whole SQLite file). */
function memoryDbFrom(bytes: Uint8Array) {
  const db = new sqlite3.oo1.DB(":memory:");
  const p = sqlite3.wasm.allocFromTypedArray(bytes);
  const { capi } = sqlite3;
  const rc = capi.sqlite3_deserialize(db.pointer!, "main", p, bytes.byteLength, bytes.byteLength,
    capi.SQLITE_DESERIALIZE_FREEONCLOSE | capi.SQLITE_DESERIALIZE_RESIZEABLE);
  db.checkRc(rc);
  return db;
}

// Everything the user has logged; used to never snapshot (or overwrite backups with) an empty diary.
const USER_TABLES = ["food_logs", "fasting_logs", "water_logs", "weight_logs", "workout_logs", "sleep_logs",
  "steps_logs", "glucose_logs", "vital_logs", "medicines", "snap_images"];

function userEntries(db: WasmDb): number {
  const tables = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name));
  let n = 0;
  for (const t of USER_TABLES) if (tables.has(t)) n += (db.prepare(`SELECT count(*) AS n FROM ${t}`).get() as { n: number }).n;
  if (tables.has("foods")) n += (db.prepare("SELECT count(*) AS n FROM foods WHERE source = 'custom'").get() as { n: number }).n;
  return n;
}

function pendingMigrations(db: WasmDb): number {
  const has = db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get();
  if (!has) return migrations.length;
  const done = new Set((db.prepare("SELECT name FROM schema_migrations").all() as { name: string }[]).map((r) => r.name));
  return migrations.filter((m) => !done.has(m.name)).length;
}

/** Save a snapshot unless the diary is empty. Never throws: a backup failure mustn't break the app. */
async function snapshot(db: WasmDb, raw: { pointer?: unknown }, reason: SnapshotReason): Promise<boolean> {
  try {
    const entries = userEntries(db);
    if (!entries) return false;
    await putSnapshot(exportWithoutKey(raw), reason, entries);
    return true;
  } catch (e) {
    console.warn("Automatic backup failed", e);
    return false;
  }
}

async function host(raw: InstanceType<Sqlite3["oo1"]["DB"]>, persistent: boolean): Promise<Host> {
  const db = new WasmDb(raw as never);
  db.exec("PRAGMA foreign_keys = ON;");
  // An app update that changes an existing database gets a snapshot of the data as it was first.
  const pending = pendingMigrations(db);
  if (persistent && pending > 0 && pending < migrations.length) await snapshot(db, raw, "before-update");
  applyMigrations(db, migrations);
  // Everyday staples (cooked rice, dal, eggs, milk…) are bundled, so every diary has them.
  try { ensureStaples(db); } catch (e) { console.warn("Adding staples failed", e); }
  return { db, raw, app: createApp({ db, browser: true, mode: "local" }), persistent };
}

const opfsSupported = () =>
  typeof navigator !== "undefined" && typeof navigator.storage?.getDirectory === "function" &&
  typeof FileSystemFileHandle !== "undefined" && "createSyncAccessHandle" in FileSystemFileHandle.prototype;

/**
 * Only one copy of the app may have the database open (OPFS sync handles are exclusive). Hold a
 * Web Lock for this worker's whole life: on a reload the new page waits until the old page's
 * worker is gone instead of failing; with a second tab or the installed app open, it waits until
 * that one closes.
 */
function holdDatabaseLock(): Promise<void> {
  if (!navigator.locks) return Promise.resolve();
  return new Promise((acquired, failed) => {
    const waiting = setTimeout(() => post({ kind: "status", id: 0, status: "waiting" }), 1500);
    navigator.locks.request("fit-and-health-db", { mode: "exclusive" }, () => {
      clearTimeout(waiting);
      post({ kind: "status", id: 0, status: "open" });
      acquired();
      return new Promise<never>(() => {}); // released when this worker ends
    }).catch(failed);
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function openPool(): Promise<Pool> {
  let last: unknown;
  // Handles from a page that just closed can take a moment to be released.
  for (const delay of [0, 250, 750, 1500, 3000]) {
    if (delay) await sleep(delay);
    try {
      return await sqlite3.installOpfsSAHPoolVfs({
        name: "fit-and-health",
        initialCapacity: 6,
        // The default deletes the whole pool when it can't open it. Never do that: it's the user's only copy.
        preserveOnInitFailure: true,
        ...({ forceReinitIfPreviouslyFailed: true } as object),
      });
    } catch (e) {
      last = e;
      console.warn("Opening the saved database failed, retrying", e);
    }
  }
  throw new Error(`Couldn't open your saved data (${(last as Error)?.message ?? last}). Close other fit&health tabs or windows and try again.`);
}

async function start(): Promise<Host> {
  sqlite3 = await sqlite3InitModule();
  if (!opfsSupported()) {
    // Very old browser: still usable, but nothing survives a reload (the app warns about this).
    console.warn("OPFS unavailable, using a temporary in-memory database");
    pool = null;
    return host(new sqlite3.oo1.DB(":memory:"), false);
  }
  await holdDatabaseLock();
  pool = await openPool();
  return host(new pool.OpfsSAHPoolDb(DB_FILE), true);
}

let ready = start();

/** The USDA foods file served with the site. Hosts may or may not decompress the .gz for us. */
async function fetchUsda(): Promise<UsdaBulkFile> {
  const res = await fetch(USDA_BULK_PATH);
  if (!res.ok) throw new Error(`Couldn't download the USDA foods (HTTP ${res.status})`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const gz = bytes[0] === 0x1f && bytes[1] === 0x8b;
  const text = gz
    ? await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).text()
    : new TextDecoder().decode(bytes);
  return JSON.parse(text) as UsdaBulkFile;
}

/** Diaries set up before USDA foods existed get them once, quietly, in the background. */
async function addUsdaIfMissing() {
  try {
    const h = await ready;
    const meta = (k: string) => (h.db.prepare("SELECT value FROM meta WHERE key = ?").get(k) as { value: string } | undefined)?.value;
    if (!meta("food_db_version") || meta("usda_version")) return;
    const n = replaceUsdaFoods(h.db, await fetchUsda());
    console.info(`Added ${n} USDA foods`);
  } catch (e) {
    console.warn("Adding USDA foods failed; will retry next time", e);
  }
}
setTimeout(() => void addUsdaIfMissing(), 5_000);

/**
 * Foods shared by users and approved by the maintainer, from the optional push sender. Checked at
 * most every 6 hours; an unchanged list is a tiny response.
 */
const SERVICES_URL = (import.meta.env.VITE_PUSH_URL as string | undefined)?.replace(/\/$/, "") ?? "";
async function syncCommunityFoods() {
  if (!SERVICES_URL) return;
  try {
    const h = await ready;
    const meta = (k: string) => (h.db.prepare("SELECT value FROM meta WHERE key = ?").get(k) as { value: string } | undefined)?.value;
    if (!meta("food_db_version")) return;
    if (Date.now() - Number(meta("community_checked_at") ?? 0) < 6 * 3_600_000) return;
    const have = meta("community_version") ?? "";
    const res = await fetch(`${SERVICES_URL}/v1/foods/community${have ? `?since=${encodeURIComponent(have)}` : ""}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = (await res.json()) as CommunityFile & { unchanged?: boolean };
    h.db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('community_checked_at', ?)").run(String(Date.now()));
    if (body.unchanged || body.version === have) return;
    console.info(`Community foods: ${replaceCommunityFoods(h.db, body)}`);
  } catch (e) {
    console.warn("Community foods check failed; will retry later", e);
  }
}
setTimeout(() => void syncCommunityFoods(), 9_000);

/** One snapshot a day while the app is open (checked soon after start and every 30 minutes). */
const DAY_GAP = 20 * 3_600_000;
async function dailySnapshot() {
  try {
    const h = await ready;
    if (!h.persistent) return;
    const latest = (await listSnapshots()).find((x) => x.reason === "daily");
    if (latest && Date.now() - latest.takenAt < DAY_GAP) return;
    await snapshot(h.db, h.raw, "daily");
  } catch (e) {
    console.warn("Daily backup check failed", e);
  }
}
setTimeout(() => void dailySnapshot(), 8_000);
setInterval(() => void dailySnapshot(), 30 * 60_000);

/** The whole database as a SQLite file, minus the saved vision API key. */
function backup(h: Host): Uint8Array {
  return exportWithoutKey(h.raw);
}

/** The database as a SQLite file, minus the saved vision API key. */
function exportWithoutKey(raw: { pointer?: unknown }): Uint8Array {
  const bytes = sqlite3.capi.sqlite3_js_db_export(raw.pointer as never);
  const copy = memoryDbFrom(bytes);
  try {
    // VACUUM rewrites the file so the deleted key isn't left behind in a free page.
    copy.exec("DELETE FROM meta WHERE key = 'vision_config'; VACUUM;");
    return sqlite3.capi.sqlite3_js_db_export(copy.pointer!);
  } finally {
    copy.close();
  }
}

/** Replace this device's data with a backup (from this app or a fit&health server's data/app.db). */
async function restore(h: Host, bytes: Uint8Array): Promise<{ host: Host; error?: Error }> {
  const header = new TextDecoder().decode(bytes.subarray(0, 15));
  if (header !== "SQLite format 3") throw new Error("That file isn't a fit&health backup.");
  const probe = memoryDbFrom(bytes.slice());
  try {
    const ok = probe.selectValue("SELECT count(*) FROM sqlite_master WHERE name IN ('food_logs', 'foods')");
    if (ok !== 2) throw new Error("That file isn't a fit&health backup.");
  } finally {
    probe.close();
  }
  const previous = sqlite3.capi.sqlite3_js_db_export(h.raw.pointer as never);
  await snapshot(h.db, h.raw, "before-restore");
  h.db.close();
  const load = async (b: Uint8Array) => {
    if (!pool) return host(memoryDbFrom(b), false);
    await pool.importDb(DB_FILE, b);
    return host(new pool.OpfsSAHPoolDb(DB_FILE), true);
  };
  try {
    return { host: await load(bytes) };
  } catch (e) {
    return { host: await load(previous), error: e as Error }; // put the old data back
  }
}

async function setupFoods(id: number, host: Host) {
  const progress = (stage: string, pct: number) => post({ kind: "progress", id, stage, pct });
  progress("Downloading ingredient data (IFCT 2017)…", 5);
  const ifctRes = await fetch(IFCT_URL);
  if (!ifctRes.ok) throw new Error(`Couldn't download IFCT 2017 (HTTP ${ifctRes.status})`);
  const ifctText = await ifctRes.text();
  progress("Downloading Indian recipes (INDB)…", 35);
  const indbRes = await fetch(INDB_URL);
  if (!indbRes.ok) throw new Error(`Couldn't download INDB (HTTP ${indbRes.status})`);
  const indbBytes = await indbRes.arrayBuffer();
  progress("Reading recipes…", 65);
  // The spreadsheet reader is only needed for this one-time setup, so it's loaded here.
  const { default: readXlsxFile } = await import("read-excel-file/web-worker");
  const indb = indbRecords(await readXlsxFile(indbBytes));
  const ifct = ifctRecords(ifctText);
  progress("Adding more everyday foods (USDA)…", 72);
  // Optional: if this one fails (offline, blocked), the Indian datasets still go in.
  const usda = await fetchUsda().then(usdaFoodsFrom, (e) => { console.warn("USDA foods skipped", e); return undefined; });
  progress("Building your food database…", 82);
  const fetchedAt = new Date().toISOString();
  const counts = replaceDatasetFoods(host.db, { indb, ifct, off: [], usda }, {
    indb: { url: INDB_URL, fetchedAt, licence: "INDB (Vijayakumar et al. 2024), open access" },
    ifct: { url: IFCT_URL, fetchedAt, licence: "IFCT 2017 © ICMR-NIN; packaging by nodef/ifct2017 (AGPL-3.0)" },
    ...(usda ? { usda: { url: USDA_BULK_PATH, fetchedAt, licence: USDA_LICENCE } } : {}),
  });
  progress("Done", 100);
  return counts;
}

self.addEventListener("message", async (event: MessageEvent<ToWorker>) => {
  const msg = event.data;
  let host: Host;
  try {
    host = await ready;
  } catch (e) {
    post({ kind: "error", id: msg.id, error: `The local database couldn't start: ${(e as Error).message}` });
    return;
  }
  try {
    if (msg.kind === "setup-foods") {
      const counts = await setupFoods(msg.id, host);
      post({ kind: "done", id: msg.id, result: counts });
      return;
    }
    if (msg.kind === "info") {
      post({ kind: "done", id: msg.id, result: { persistent: host.persistent, entries: userEntries(host.db) } });
      return;
    }
    if (msg.kind === "snapshots") {
      let snapshots: Awaited<ReturnType<typeof listSnapshots>> = [];
      try { snapshots = await listSnapshots(); } catch (e) { console.warn("Couldn't read automatic backups", e); }
      post({ kind: "done", id: msg.id, result: { snapshots, entries: userEntries(host.db) } });
      return;
    }
    if (msg.kind === "snapshot-now") {
      await snapshot(host.db, host.raw, "daily");
      post({ kind: "done", id: msg.id, result: null });
      return;
    }
    if (msg.kind === "snapshot-bytes" || msg.kind === "restore-snapshot") {
      const snap = await getSnapshot(msg.snapshotId);
      if (!snap) throw new Error("That automatic backup is no longer on this device.");
      if (msg.kind === "snapshot-bytes") {
        post({ kind: "done", id: msg.id, result: snap.bytes }, [snap.bytes]);
        return;
      }
      const old = host;
      const pending = restore(old, new Uint8Array(snap.bytes));
      ready = pending.then((r) => r.host, () => old);
      const { error } = await pending;
      if (error) throw new Error(`Restore failed, your data is unchanged: ${error.message}`);
      post({ kind: "done", id: msg.id, result: null });
      return;
    }
    if (msg.kind === "backup") {
      const bytes = backup(host);
      const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      post({ kind: "done", id: msg.id, result: buf }, [buf]);
      return;
    }
    if (msg.kind === "restore") {
      const old = host;
      const pending = restore(old, new Uint8Array(msg.bytes));
      ready = pending.then((r) => r.host, () => old);
      const { error } = await pending;
      if (error) throw new Error(`Restore failed, your data is unchanged: ${error.message}`);
      post({ kind: "done", id: msg.id, result: null });
      return;
    }
    const headers = new Headers(msg.headers);
    let body: BodyInit | undefined;
    if (msg.body && typeof msg.body === "object" && "form" in msg.body) {
      const form = new FormData();
      for (const [k, v] of msg.body.form) form.append(k, v);
      body = form;
      headers.delete("content-type"); // let FormData set the boundary
    } else body = msg.body ?? undefined;
    const res = await host.app.fetch(new Request(`http://local/api${msg.path}`, { method: msg.method, headers, body }));
    const buf = await res.arrayBuffer();
    post({ kind: "response", id: msg.id, status: res.status, headers: [...res.headers], body: buf }, [buf]);
  } catch (e) {
    post({ kind: "error", id: msg.id, error: (e as Error).message });
  }
});
