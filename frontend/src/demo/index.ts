/** Runs the demo server inside the page: fetches its files and keeps this visitor's changes in the browser. */
import { HttpError, Missing, changes, clock, constants, file, provide, type Saved } from "./db.ts";
import { boot, expireOverdue, handle } from "./server.ts";

const KEY = "ledgerline.demo";
const urls = import.meta.glob<string>("./data/*.json", { query: "?url", import: "default", eager: true });
interface Stored extends Saved { build: string; revision: number; now: number }

const loading = new Map<string, Promise<void>>();
function load(name: string): Promise<void> {
  if (!loading.has(name))
    loading.set(name, fetch(urls[`./data/${name}.json`]).then(async (r) => {
      if (!r.ok) throw new HttpError(r.status, "The demo data cannot be loaded");
      provide(name, await r.json());
    }).catch((e) => { loading.delete(name); throw e; }));
  return loading.get(name)!;
}

function stored(): Stored | null {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? "null") as Stored | null;
    return s?.build === file("core").build ? s : null;
  } catch {
    return null;
  }
}
let revision = -1, kept = true;
/** Take over what another tab has saved since. */
function sync() {
  if (!kept) return;
  const s = stored(), latest = s?.revision ?? 0;
  if (latest === revision) return;
  boot(s);
  if (revision < 0 || !s) clock.set(s?.now ?? Date.parse(constants().start));
  revision = latest;
}
function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify({ build: file("core").build, revision, now: clock.now(), ...changes() } satisfies Stored));
  } catch {
    kept = false; // A full or blocked store: the demo goes on in memory.
  }
}
// The bank's clock stands still while the page is closed, so nothing lapses in the meantime.
let leaving = false;
window.addEventListener("pagehide", () => { if (!leaving && kept && revision > 0 && stored()?.revision === revision) save(); });

export function reset() {
  leaving = true;
  localStorage.removeItem(KEY);
  sessionStorage.clear();
  window.location.hash = "";
  window.location.reload();
}

let queue: Promise<unknown> = Promise.resolve();
/** One request at a time, as the audit chain needs it. */
export function request(path: string, init: RequestInit, token: string | null): Promise<unknown> {
  const run = queue.then(() => answer(path, init, token));
  queue = run.catch(() => undefined);
  return run;
}
async function answer(path: string, init: RequestInit, token: string | null): Promise<unknown> {
  await load("core");
  for (;;) {
    if (init.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    sync();
    const before = changes().head.seq;
    let missing: string | null = null;
    try {
      expireOverdue();
      return handle({ method: init.method ?? "GET", path, body: init.body ? JSON.parse(init.body as string) : undefined, token });
    } catch (e) {
      if (!(e instanceof Missing)) throw e;
      missing = e.file;
    } finally {
      if (changes().head.seq !== before || path.startsWith("/api/demo/records")) { revision++; save(); }
    }
    await load(missing);
  }
}
