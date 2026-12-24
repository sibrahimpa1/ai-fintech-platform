/** The demo bank: read-only files exported by the backend, plus what this visitor changed.
 *
 * Rows are never edited in place, so a request can be undone, and only changed rows are kept in
 * the browser. A handler runs in one go; if it needs a file that is not loaded yet, everything it
 * did is undone, the file is fetched and the handler starts over.
 */
import { addBusinessDays, canonical, iso, sha256, time } from "./py.ts";
import type { AuditEvent, Constants, Principal, Tables, Txn } from "./types.ts";

export class HttpError extends Error {
  status: number;
  detail: unknown;
  /** What was written before the refusal stays: a denied signature is itself recorded. */
  keep: boolean;
  constructor(status: number, detail: unknown, keep = false) {
    super(typeof detail === "string" ? detail : "invalid");
    this.status = status;
    this.detail = detail;
    this.keep = keep;
  }
}
export function fail(status: number, detail: unknown, keep = false): never {
  throw new HttpError(status, detail, keep);
}
export class Missing extends Error {
  file: string;
  constructor(file: string) { super(file); this.file = file; }
}

type Name = keyof Tables;
type Key = string | number;
const KEY: Partial<Record<Name, string>> = { users: "email", policies: "version", audit: "seq" };
const SHARDS = 16;
const files = new Map<string, any>();
let tables = {} as { [N in Name]: Map<Key, Tables[N]> };
let undo: [Name, Key, unknown, boolean][] = [];
let dirty = new Map<Name, Set<Key>>();
let head = { seq: 0, hash: "" };
let headBefore = head;

// ---- files

export function file<T = any>(name: string): T {
  if (!files.has(name)) throw new Missing(name);
  return files.get(name);
}
export const provide = (name: string, data: unknown) => { files.set(name, data); };
export const constants = () => file("core").constants as Constants;

const inflate = (t: any): any[] => (Array.isArray(t) ? t : t.rows.map((r: unknown[]) => Object.fromEntries(t.cols.map((c: string, i: number) => [c, r[i]]))));

/** Start from the exported bank, then put this visitor's rows on top. */
export interface Saved { rows: Record<string, unknown[]>; head: typeof head }
export function open(saved?: Saved | null, prepare?: () => void) {
  const core = file("core");
  const names: Name[] = ["users", "customers", "accounts", "holds", "vendors", "purchase_orders", "invoices", "loans", "transfers", "alerts",
    "transactions", "grants", "policies", "exclusions", "payments", "runs", "approvals", "audit", "answers"];
  tables = {} as typeof tables;
  dirty = new Map();
  undo = [];
  for (const name of names) {
    const rows = name === "audit" ? [] : inflate(core[name] ?? []);
    (tables as any)[name] = new Map(rows.map((r) => [r[KEY[name] ?? "id"], r]));
  }
  head = headBefore = core.audit;
  prepare?.();
  if (!saved) return;
  for (const [name, rows] of Object.entries(saved.rows) as [Name, any[]][])
    for (const r of rows) {
      const id = r[KEY[name] ?? "id"];
      (tables[name] as Map<Key, unknown>).set(id, r);
      mark(name, id);
    }
  head = headBefore = saved.head;
}
export function changes() {
  const rows: Record<string, unknown[]> = {};
  for (const [name, ids] of dirty) rows[name] = [...tables[name].entries()].filter(([id]) => ids.has(id)).map(([, r]) => r);
  return { rows, head };
}

// ---- rows

export const get = <N extends Name>(name: N, id: Key | null | undefined) => (id == null ? undefined : tables[name].get(id));
export const all = <N extends Name>(name: N): Tables[N][] => [...tables[name].values()];
const mark = (name: Name, id: Key) => { if (!dirty.has(name)) dirty.set(name, new Set()); dirty.get(name)!.add(id); };

export function put<N extends Name>(name: N, row: Tables[N]): Tables[N] {
  const id = (row as any)[KEY[name] ?? "id"] as Key, table = tables[name] as Map<Key, unknown>;
  undo.push([name, id, table.get(id), dirty.get(name)?.has(id) ?? false]);
  table.set(id, row);
  mark(name, id);
  return row;
}
export function patch<N extends Name>(name: N, id: Key, fields: Partial<Tables[N]>): Tables[N] {
  const now = name === "runs" ? { updated_at: iso(clock.now()) } : {};
  return put(name, { ...tables[name].get(id)!, ...now, ...fields });
}
export function commit() { undo = []; headBefore = head; }
export function rollback() {
  for (const [name, id, before, was] of undo.reverse()) {
    const table = tables[name] as Map<Key, unknown>;
    if (before === undefined) table.delete(id); else table.set(id, before);
    if (!was) dirty.get(name)?.delete(id);
  }
  undo = [];
  head = headBefore;
}
export const newId = () => [...crypto.getRandomValues(new Uint8Array(6))].map((b) => b.toString(16).padStart(2, "0")).join("");

// ---- clock: starts where the demo bank starts and runs while the page is open

let base = 0, since = 0, frozen: number | null = null;
export const clock = {
  now: () => frozen ?? base + (Date.now() - since),
  set: (ms: number) => { base = ms; since = Date.now(); },
  freeze: (ms: number | null) => { frozen = ms; },
};
export const inBusinessDays = (days: number) => iso(addBusinessDays(clock.now(), days));

// ---- transactions

function decode(shard: any, customer: string): Txn[] {
  const c = shard.customers[customer];
  if (!c) return [];
  let at = shard.start;
  return c.id.map((id: string, i: number): Txn => {
    at += c.ts[i];
    const f = c.flags[i], name = (k: string) => shard.names[k][c[k][i]];
    return {
      id, customer_id: customer, ts: iso(at), amount: c.cents[i] / 100, fraud_score: c.score[i] == null ? null : c.score[i] / 10_000,
      direction: f & 1 ? "credit" : "debit", new_device: !!(f & 2), nsf: !!(f & 4), is_fraud: !!(f & 8),
      merchant: name("merchant"), category: name("category"), channel: name("channel"), country: name("country"),
    };
  });
}
const decoded = new Map<string, Txn[]>();
/** Every transaction of a customer, oldest first. */
export function transactionsOf(customer: string): Txn[] {
  if (!decoded.has(customer)) decoded.set(customer, decode(file(`transactions-${Number(customer.slice(2)) % SHARDS}`), customer));
  const added = all("transactions").filter((t) => t.customer_id === customer);
  return added.length ? [...decoded.get(customer)!, ...added].sort((a, b) => time(a.ts) - time(b.ts)) : decoded.get(customer)!;
}
export const shardNames = Array.from({ length: SHARDS }, (_, i) => `transactions-${i}`);

// ---- audit log

interface Entry { actor: string; role: string; action: string; resource_type: string; resource_id?: string | null; details?: object; outcome?: string }
const hash = (previous: string, e: Omit<AuditEvent, "hash">) => {
  const { details, ...rest } = e;
  // The details go in as text: they were already canonical when they were written.
  const [before, after] = canonical({ ...rest, ts: rest.ts.replace("Z", ""), v: 2, details: "@" }).split('"@"');
  return sha256(previous + before + details + after);
};
export function record(e: Entry) {
  const row = { seq: head.seq + 1, ts: iso(clock.now()).replace("Z", "000Z"), ip: null, outcome: "success", ...e, resource_id: e.resource_id ?? null, details: canonical(e.details ?? {}) };
  const event = { ...row, hash: hash(head.hash, row) };
  put("audit", event);
  head = { seq: event.seq, hash: event.hash };
}
export const by = (user: Principal) => ({ actor: user.email, role: user.role });
export const SYSTEM = { actor: "workflow-engine", role: "system" };

export function auditLog(): AuditEvent[] {
  const seeded = file<any[][]>("audit").map(([ts, actor, role, action, resource_type, resource_id, outcome, details, ip, h], i): AuditEvent =>
    ({ seq: i + 1, ts: `${ts}Z`, actor, role, action, resource_type, resource_id, outcome, details, ip, hash: h }));
  return [...seeded, ...all("audit")];
}
export function verifyAudit(log: AuditEvent[]): { valid: boolean; checked: number; broken_at?: number; problem?: string; head_hash?: string } {
  let previous = "0".repeat(64), checked = 0;
  for (const { hash: stored, ...e } of log) {
    const problem = e.seq !== checked + 1 ? `gap in sequence: expected ${checked + 1}, found ${e.seq}`
      : stored !== hash(previous, e) ? "event content does not match its hash" : null;
    if (problem) return { valid: false, checked, broken_at: e.seq, problem };
    previous = stored;
    checked++;
  }
  return { valid: true, checked, head_hash: previous };
}
