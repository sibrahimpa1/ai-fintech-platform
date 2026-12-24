/** The API of the demo: the same paths, permissions, limits and answers as the FastAPI backend, in the browser. */
import type { Kind } from "../api.ts";
import * as authority from "./authority.ts";
import * as bank from "./bank.ts";
import * as cases from "./cases.ts";
import * as db from "./db.ts";
import { HttpError, all, by, clock, constants, fail, file, get, newId, patch, put, record } from "./db.ts";
import * as fraud from "./fraud.ts";
import * as lending from "./lending.ts";
import * as networks from "./networks.ts";
import { date, iso } from "./py.ts";
import type { AnswerRow, Assumptions, Policy, Principal } from "./types.ts";
import * as workflows from "./workflows.ts";

export interface Request { method: string; path: string; body?: unknown; token?: string | null }

// ---- input checks, with the backend's limits

type Check = (v: unknown) => string | null;
type Field = [Check, unknown?]; // a second element is the default of an optional field
const text = (min: number, max: number, pattern?: RegExp): Check => (v) => {
  if (typeof v !== "string") return "Input should be a valid string";
  const n = [...v].length;
  if (n < min) return `String should have at least ${min} character${min === 1 ? "" : "s"}`;
  if (n > max) return `String should have at most ${max} characters`;
  return pattern && !pattern.test(v) ? `String should match pattern '${pattern.source}'` : null;
};
interface Bounds { gt?: number; ge?: number; lt?: number; le?: number; int?: boolean }
const number = ({ gt, ge, lt, le, int }: Bounds): Check => (v) =>
  typeof v !== "number" || !Number.isFinite(v) ? `Input should be a valid ${int ? "integer" : "number"}`
    : int && !Number.isInteger(v) ? "Input should be a valid integer, got a number with a fractional part"
      : gt !== undefined && !(v > gt) ? `Input should be greater than ${gt}` : ge !== undefined && !(v >= ge) ? `Input should be greater than or equal to ${ge}`
        : lt !== undefined && !(v < lt) ? `Input should be less than ${lt}` : le !== undefined && !(v <= le) ? `Input should be less than or equal to ${le}` : null;
const flag: Check = (v) => (typeof v === "boolean" ? null : "Input should be a valid boolean");
const list = (max: number): Check => (v) =>
  !Array.isArray(v) ? "Input should be a valid list" : !v.length ? "List should have at least 1 item after validation, not 0" : v.length > max ? `List should have at most ${max} items after validation, not ${v.length}` : null;
const orNull = (check: Check): Field => [(v) => (v === null ? null : check(v)), null];

type At = (string | number)[];
/** Fill in the defaults and note every field that is wrong. */
function fill(body: unknown, fields: Record<string, Field>, at: At, errors: object[]) {
  const given = (body ?? {}) as Record<string, unknown>, out: Record<string, unknown> = {};
  for (const [name, field] of Object.entries(fields)) {
    out[name] = given[name] === undefined ? field[1] : given[name];
    const msg = given[name] !== undefined ? field[0](given[name]) : field.length === 1 ? "Field required" : null;
    if (msg) errors.push({ loc: ["body", ...at, name], msg });
  }
  return out;
}
function read<T>(body: unknown, fields: Record<string, Field>, at: At = []): T {
  const errors: object[] = [], out = fill(body, fields, at, errors);
  return errors.length ? fail(422, errors) : (out as T);
}
const START: Record<string, Field> = { workflow: [text(0, 40, /^(loan_review|vendor_payment|aml_triage|network_case)$/)], subject_id: [text(3, 40)] };
const RULE: Record<string, Field> = { review_threshold: [number({ gt: 0, lt: 1 })], block_threshold: [number({ gt: 0, le: 1 })], min_review_amount: [number({ ge: 0, le: 100_000 }), 0] };
const REASON: Record<string, Field> = { reason: [text(3, 300)] };

function rule(body: any, extra: Record<string, Field> = {}) {
  const d = constants().policy.defaults, errors: object[] = [];
  const rule = fill(body, RULE, [], errors);
  const assumptions = fill(body?.assumptions, {
    review_cost: [number({ ge: 0, le: 1_000 }), d.review_cost], false_block_cost: [number({ ge: 0, le: 10_000 }), d.false_block_cost],
    reviews_per_day: [number({ ge: 0, le: 5_000, int: true }), d.reviews_per_day], review_catch_rate: [number({ ge: 0, le: 1 }), d.review_catch_rate],
  }, ["assumptions"], errors);
  const more = fill(body, extra, [], errors);
  if (errors.length) fail(422, errors);
  return { rule: rule as unknown as Pick<Policy, "review_threshold" | "block_threshold" | "min_review_amount">, assumptions: assumptions as unknown as Assumptions, note: more.note as string };
}

// ---- routes

type Handler = (c: { user: Principal; args: string[]; body: unknown; query: URLSearchParams; later: (run: () => void) => void }) => unknown;
const ROUTES: [method: string, path: RegExp, permission: string, handler: Handler][] = [];
const on = (method: string, path: string, permission: string, handler: Handler) =>
  ROUTES.push([method, new RegExp(`^/api${path.replace(/:\w+/g, "([^/]+)")}$`), permission, handler]);

on("GET", "/auth/me", "workflows:read", ({ user }) => ({ ...user, now: iso(clock.now()), demo: true,
  permissions: Object.entries(constants().permissions).filter(([, roles]) => roles.includes(user.role)).map(([p]) => p).sort() }));

on("GET", "/cases", "workflows:read", ({ user, query }) =>
  cases.queue(user, (query.get("view") ?? "open") as "open", query.get("kind") as Kind | null, query.get("q"), Number(query.get("limit") ?? 200)));
on("GET", "/cases/:kind/:subject", "workflows:read", ({ args }) => cases.facts(args[0], args[1]));
on("POST", "/loans/:id/simulate", "workflows:read", ({ args, body }) => {
  const { amount, term_months } = read<{ amount: number | null; term_months: number | null }>(body, { amount: orNull(number({ ge: 500, le: 100_000 })), term_months: orNull(number({ ge: 6, le: 84, int: true })) });
  return lending.simulate(get("loans", args[0]) ?? fail(404, "application not found"), amount, term_months);
});

on("GET", "/workflows/:id", "workflows:read", ({ user, args }) => cases.runDetail(get("runs", args[0]) ?? fail(404, "run not found"), user));
on("POST", "/workflows", "workflows:start", ({ user, body, later }) => {
  const { workflow, subject_id } = read<{ workflow: Kind; subject_id: string }>(body, START), run = workflows.create(user, workflow, subject_id);
  if (typeof run === "string") return fail(run === "case not found" ? 404 : 409, run);
  later(() => workflows.begin(run.id));
  return cases.runView(run);
});
on("POST", "/workflows/bulk", "workflows:start", ({ user, body, later }) => {
  const { items } = read<{ items: unknown[] }>(body, { items: [list(25)] }), started: string[] = [], skipped: string[] = [];
  for (const { workflow, subject_id } of items.map((x, i) => read<{ workflow: Kind; subject_id: string }>(x, START, ["items", i]))) {
    const run = workflows.create(user, workflow, subject_id);
    if (typeof run === "string") { skipped.push(subject_id); continue; }
    started.push(run.id);
    later(() => workflows.begin(run.id));
  }
  return { started, skipped };
});
on("POST", "/workflows/:id/retry", "workflows:start", ({ args }) => (get("runs", args[0]) ? fail(409, "only a failed run can be retried") : fail(404, "run not found")));

on("POST", "/approvals/:id/decision", "approvals:decide", ({ user, args: [id], body }) => {
  const b = read<{ decision: string; comment: string | null; draft_version: number | null }>(body, { decision: [text(0, 20, /^(approved|rejected)$/)], comment: orNull(text(0, 1000)), draft_version: orNull(number({ int: true })) });
  workflows.decide(id, user, b.decision, b.comment, b.draft_version);
  const a = get("approvals", id)!;
  return { ...cases.approvalView(a), run: cases.runView(get("runs", a.run_id)!) };
});
const changed = (id: string, user: Principal) => cases.approvalView(get("approvals", id)!, new authority.Signer(user), true);
on("POST", "/approvals/:id/callback", "workflows:start", ({ user, args: [id], body }) => {
  const b = read<{ contact: string; confirmed: boolean }>(body, { contact: [text(2, 120)], confirmed: [flag] });
  workflows.recordCallback(id, user, b.contact.trim(), b.confirmed);
  return changed(id, user);
});
on("POST", "/approvals/:id/factor", "workflows:start", ({ user, args: [id], body }) => {
  workflows.setFactor(id, user, read<{ factor: string }>(body, { factor: [text(0, 40)] }).factor);
  return changed(id, user);
});
on("PUT", "/approvals/:id/draft", "workflows:start", ({ user, args: [id], body }) => {
  const b = read<{ version: number; claims: unknown[] }>(body, { version: [number({ int: true })], claims: [list(40)] });
  const claims = b.claims.map((c, i) => read<{ text: string; evidence: string[] }>(c, { text: [text(0, 2_000)],
    evidence: [(v) => (Array.isArray(v) && v.length <= 60 && v.every((e) => typeof e === "string") ? null : "Input should be a valid list"), []] }, ["claims", i]));
  workflows.editDraft(id, user, b.version, claims);
  return changed(id, user);
});

on("GET", "/authority", "workflows:read", () => authority.overview());
on("POST", "/authority/delegations", "approvals:decide", ({ user, body }) => {
  const b = read<{ grant_id: string; to_email: string; days: number; limit: number | null; reason: string }>(body,
    { grant_id: [text(0, 12)], to_email: [text(0, 200)], days: [number({ ge: 1, le: 60, int: true })], limit: orNull(number({ gt: 0 })), ...REASON });
  return authority.changeGrant(user, "authority.delegated", authority.delegate(user, b.grant_id, b.to_email, b.days, b.limit, b.reason));
});
on("DELETE", "/authority/delegations/:id", "approvals:decide", ({ user, args }) => authority.changeGrant(user, "authority.delegation_ended", authority.revoke(user, args[0])));
on("PUT", "/authority/grants", "authority:manage", ({ user, body }) => {
  const b = read<{ user_email: string; authority: string; limit: number | null }>(body, { user_email: [text(0, 200)], authority: [text(0, 40)], limit: orNull(number({ gt: 0 })) });
  return authority.changeGrant(user, "authority.limit_set", authority.setLimit(user, b.user_email, b.authority, b.limit));
});

on("GET", "/networks", "fraud:read", () => ({ networks: networks.detect(), report_score: constants().networks.report_score, exclusions: networks.exclusions().map(networks.exclusionView) }));
on("GET", "/networks/:id/replay", "fraud:read", ({ args }) => networks.replay(args[0]) ?? fail(404, "network not found"));
on("POST", "/networks/exclusions", "workflows:start", ({ user, body }) => {
  const b = read<{ ref: string; reason: string }>(body, { ref: [text(0, 80, /^(device|phone|address|transfer|customer):[A-Za-z0-9:-]{1,60}$/)], ...REASON });
  return networks.exclude(user, b.ref, b.reason);
});
on("DELETE", "/networks/exclusions/:id", "workflows:start", ({ user, args }) => networks.restore(user, args[0]));
on("GET", "/holds", "fraud:read", () => networks.activeHolds().map(({ id, account_id, reason, placed_at, run_id }) => ({ id, account_id, reason, placed_at, run_id })));
on("POST", "/holds/:id/release", "approvals:decide", ({ user, args, body }) => {
  const { reason } = read<{ reason: string }>(body, REASON);
  if (!new authority.Signer(user).grants.some(([g]) => g.authority === "bsa_officer")) fail(403, "Needs the BSA Officer");
  return networks.releaseHold(user, Number(args[0]), reason);
});

on("GET", "/fraud/alerts/:id", "fraud:read", ({ args }) => cases.alertView(get("alerts", args[0]) ?? fail(404, "alert not found")));
on("POST", "/transactions", "workflows:start", ({ user, body }) => fraud.ingest(user, read(body, {
  account_id: [text(0, 14)], amount: [number({ gt: 0, lt: 1_000_000 })], merchant: [text(2, 120)], category: [text(0, 40), "shopping"], channel: [text(0, 20, /^(online|card_present|atm)$/), "online"],
  country: [text(0, 9, /^[A-Z]{2}$/), "US"], new_device: [flag, false], ts: orNull((v) => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? null : "Input should be a valid datetime")) })));
on("GET", "/fraud/policy", "fraud:read", ({ user }) => ({ active: fraud.activePolicy(), defaults: constants().policy.defaults,
  versions: all("policies").sort((a, b) => b.version - a.version).slice(0, 50).map((p) => fraud.policyView(p, user)) }));
on("POST", "/fraud/policy/simulate", "fraud:read", ({ body }) => {
  const b = rule(body);
  if (b.rule.review_threshold >= b.rule.block_threshold) fail(422, "The review threshold has to be below the block threshold");
  return fraud.simulate(b.rule, b.assumptions);
});
on("POST", "/fraud/policy", "workflows:start", ({ user, body }) => {
  const b = rule(body, { note: [text(3, 300)] });
  return fraud.policyView(fraud.propose(user, b.rule, b.assumptions, b.note), user);
});
on("POST", "/fraud/policy/:version/decision", "approvals:decide", ({ user, args, body }) => fraud.settle(user, Number(args[0]), read<{ approve: boolean }>(body, { approve: [flag] }).approve));
on("DELETE", "/fraud/policy/:version", "workflows:start", ({ user, args }) => fraud.withdraw(user, Number(args[0])));

on("GET", "/customers", "customers:read", ({ query }) => cases.customers(query.get("q") ?? "", Number(query.get("limit") ?? 50)));
on("GET", "/customers/:id", "customers:read", ({ user, args }) => cases.customer(args[0], user));

on("GET", "/audit", "audit:read", ({ query }) => cases.audit(query.get("q"), Number(query.get("before")) || null, Number(query.get("limit") ?? 100)));
on("GET", "/audit/verify", "audit:read", ({ user }) => {
  const result = db.verifyAudit(db.auditLog()), { head_hash: _, ...details } = result;
  record({ ...by(user), action: "audit.verified", resource_type: "audit_log", outcome: result.valid ? "success" : "error", details });
  return result;
});
on("GET", "/metrics/overview", "metrics:read", () => cases.overview());
on("GET", "/metrics/models", "metrics:read", () => file("quality"));

on("GET", "/documents", "documents:read", () => file<{ sections: unknown }[]>("documents").map(({ sections: _, ...d }) => d));
on("GET", "/documents/:id", "documents:read", ({ args }) => file<{ id: string }[]>("documents").find((d) => d.id === args[0]) ?? fail(404, "document not found"));

// ---- what only the demo has

/** Questions the backend answered when the demo was built. Nothing is searched or written here. */
const prepared = () => file<(Pick<AnswerRow, "question" | "answer" | "grounded" | "refused"> & { citations: unknown[] })[]>("answers");
on("GET", "/demo/questions", "documents:read", () => prepared().map((a) => a.question));
on("POST", "/ask", "assistant:ask", ({ user, body }) => {
  const { question } = read<{ question: string }>(body, { question: [text(3, 1000)] }), a = prepared().find((x) => x.question === question) ?? fail(404, "This question has no sample answer");
  const id = newId();
  put("answers", { id, question, answer: a.answer, citations: [], grounded: a.grounded, refused: a.refused, asked_by: user.email, created_at: iso(clock.now()) });
  record({ ...by(user), action: "assistant.answer", resource_type: "answer", resource_id: id, details: { refused: a.refused, grounded: a.grounded, citations: a.citations.length, provider: "sample" } });
  return { ...a, id };
});
on("GET", "/answers", "documents:read", ({ query }) => all("answers").reverse().slice(0, Number(query.get("limit") ?? 50)));

/** Stands in for the bank's other systems: a record behind a waiting case changes. */
on("POST", "/demo/records/:kind/:subject", "workflows:read", ({ args: [kind, subject] }) => {
  const invoice = kind === "vendor_payment" ? get("invoices", subject) : null, loan = kind === "loan_review" ? get("loans", subject) : null;
  if (invoice) {
    const v = get("vendors", invoice.vendor_id)!, last4 = String((Number(v.bank_account_last4) + 1117) % 10_000).padStart(4, "0");
    patch("vendors", v.id, { bank_account_last4: last4, bank_account_changed_at: date(clock.now()), callback_verified: false, bank_account_id: null });
    return { changed: `Vendor bank account now ends ${last4}` };
  }
  if (loan) {
    const c = get("customers", loan.customer_id)!;
    patch("customers", c.id, { monthly_debt: c.monthly_debt + 150 });
    return { changed: "Monthly debt is now $150 higher" };
  }
  return fail(404, "case not found");
});

// ---- requests

export function boot(saved?: db.Saved | null) {
  db.open(saved, () => {
    // Seeded approvals were requested on the records as exported.
    for (const a of all("approvals")) if (a.status === "pending") a.fingerprint = bank.fingerprint(get("runs", a.run_id)!);
  });
}

function dispatch({ method, path, body, token }: Request): unknown {
  const url = new URL(path, "http://demo"), later: (() => void)[] = [];
  if (url.pathname === "/api/auth/demo-users") return all("users").filter((u) => u.active).map(({ email, name, role }) => ({ email, name, role, password: "" }));
  if (url.pathname === "/api/auth/login") {
    const u = get("users", (body as { email: string }).email) ?? fail(401, "Invalid email or password");
    record({ ...by(u), action: "auth.login", resource_type: "session" });
    return { access_token: u.email };
  }
  const found = ROUTES.map((r) => ({ r, match: r[0] === method ? url.pathname.match(r[1]) : null })).find((x) => x.match);
  if (!found) return fail(404, "Not Found");
  const [, , permission, handler] = found.r, user = get("users", token);
  if (!user?.active) return fail(401, token ? "Invalid or expired token" : "Not authenticated");
  if (!constants().permissions[permission].includes(user.role)) fail(403, `Role '${user.role}' lacks ${permission}`);
  const { email, name, role } = user;
  const answer = structuredClone(handler({ user: { email, name, role }, args: found.match!.slice(1).map(decodeURIComponent), body, query: url.searchParams, later: (run) => later.push(run) }));
  // Like the backend: the reply is ready before the checks run.
  for (const run of later) run();
  return answer;
}

/** Answer one request, or undo everything it did. */
export function handle(request: Request): unknown {
  try {
    const answer = dispatch(request);
    db.commit();
    return answer;
  } catch (e) {
    if (e instanceof HttpError && e.keep) db.commit(); else db.rollback();
    throw e;
  }
}
export function expireOverdue() {
  workflows.expireOverdue();
  db.commit();
}
