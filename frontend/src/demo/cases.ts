/** The work queue and the read models around it. A port of backend/app/api/{cases,workflows,fraud,metrics}.py. */
import type { Kind } from "../api.ts";
import * as authority from "./authority.ts";
import * as bank from "./bank.ts";
import { all, auditLog, by, clock, constants, fail, file, get, record } from "./db.ts";
import { explained } from "./fraud.ts";
import * as networks from "./networks.ts";
import { DAY, addBusinessDays, date, fixed, iso, round, sum, time, usd } from "./py.ts";
import type { Alert, Approval, Principal, Run } from "./types.ts";
import { caseKey, draftOf, resultOf, settled, stepsOf } from "./workflows.ts";

const DONE = ["completed", "rejected"];

// ---- runs and approvals

export function approvalView(a: Approval, signer?: authority.Signer, withHolders = false) {
  const run = get("runs", a.run_id)!, can = signer && a.status === "pending" ? signer.check(a) : null;
  const { id, run_id, action, reasons, required_role, amount, status, requested_by, requested_at, decided_by, decided_at, comment, expires_at, conditions } = a;
  return {
    id, run_id, action, reasons, required_role, amount, status, requested_by, requested_at, decided_by, decided_at, comment, expires_at,
    workflow: run.workflow, title: run.title, risk_level: run.risk_level, conditions, draft: draftOf(a),
    stages: a.stages.map((x, i) => {
      const s = a.signatures.find((y) => y.stage === i);
      return { authority: x.authority, label: authority.label(x.authority), holders: withHolders && !s ? authority.holders(x.authority, amount) : [],
        signature: s ? { signer: s.signer, acting_for: s.acting_for, decision: s.decision, comment: s.comment, signed_at: s.signed_at } : null };
    }),
    ...(can && { can_sign: can.ok, why_not: can.reason, signing_for: can.acting_for }),
  };
}
export function runView(r: Run) {
  const { id, workflow, subject_id, title, status, risk_level, summary, provider, created_by, created_at, updated_at } = r;
  return { id, workflow, workflow_title: constants().titles[workflow], subject_id, title, status, risk_level, summary, provider, created_by, created_at, updated_at,
    outcome: r.result.outcome ?? null };
}
export function runDetail(r: Run, user: Principal) {
  const signer = new authority.Signer(user);
  return { ...runView(r), result: resultOf(r), steps: stepsOf(r), approvals: all("approvals").filter((a) => a.run_id === r.id).map((a) => approvalView(a, signer, true)) };
}

// ---- queue

interface Row {
  kind: Kind; subject_id: string; title: string; amount: number | null; detail: string; status: string; risk: string; due: string | null; opened: string | null;
  updated?: string; run_id: string | null; approval_id: string | null; waiting_on: string | null; can_sign: boolean; signatures: [number, number] | null;
}

function unstarted(): Row[] {
  const taken = new Set(all("runs").map((r) => r.case_key)), high = constants().settings.fraud_block_score, rows: Row[] = [];
  const add = (kind: Kind, subject_id: string, row: Pick<Row, "title" | "amount" | "detail" | "risk"> & { due: number | null; opened: number | null }) => {
    if (taken.has(caseKey(kind, subject_id))) return;
    rows.push({ kind, subject_id, status: "new", run_id: null, approval_id: null, waiting_on: null, can_sign: false, signatures: null, ...row,
      due: row.due === null ? null : iso(row.due), opened: row.opened === null ? null : iso(row.opened) });
  };
  for (const a of all("loans")) if (a.status === "submitted")
    add("loan_review", a.id, { title: get("customers", a.customer_id)!.name, amount: a.amount, detail: `${a.purpose}, ${a.term_months} months`, risk: "low",
      due: time(a.submitted_at) + 30 * DAY, opened: time(a.submitted_at) });
  for (const i of all("invoices")) if (i.status === "received")
    add("vendor_payment", i.id, { title: get("vendors", i.vendor_id)!.name, amount: i.amount, detail: i.invoice_number, risk: "low", due: time(i.due_date), opened: time(i.invoice_date) });
  for (const a of all("alerts")) if (a.status === "open") {
    const urgent = a.score >= high, opened = time(a.created_at);
    // AML procedures section 7: 2 business days for high priority, 5 otherwise.
    add("aml_triage", a.id, { title: `${a.transaction.merchant}, ${a.transaction.country}`, amount: Math.abs(a.transaction.amount), detail: `${a.customer_id}, score ${fixed(a.score, 2)}`,
      risk: urgent ? "high" : "medium", due: addBusinessDays(opened, urgent ? 2 : 5), opened });
  }
  for (const n of networks.detect()) if (n.score >= constants().networks.report_score)
    add("network_case", n.id, { title: `${n.members.length} linked customers`, amount: n.moved, detail: `Score ${n.score}`, risk: n.score >= 70 ? "high" : "medium", due: null, opened: null });
  return rows;
}

function started(user: Principal): Row[] {
  const signer = new authority.Signer(user), approvals = new Map(all("approvals").map((a) => [a.run_id, a]));
  return all("runs").filter((r) => r.status !== "expired").map((r) => {
    const found = approvals.get(r.id), a = found?.status === "pending" ? found : null, cut = r.title.indexOf(": "), rest = cut < 0 ? "" : r.title.slice(cut + 2);
    const alert = r.workflow === "aml_triage" ? get("alerts", r.subject_id) : null;
    return {
      kind: r.workflow, subject_id: r.subject_id, title: rest ? r.title.slice(0, cut) : r.title,
      amount: alert ? Math.abs(alert.transaction.amount) : found ? found.amount : r.result.amount ?? null,
      detail: a ? a.reasons[0] ?? a.action : r.summary || rest, status: r.status, risk: r.risk_level, due: a?.expires_at ?? null, opened: r.created_at, updated: r.updated_at, run_id: r.id,
      approval_id: a?.id ?? null, waiting_on: a && authority.label(authority.stageAuthority(a)), can_sign: !!a && signer.check(a).ok,
      signatures: a && [authority.currentStage(a), a.stages.length || 1],
    };
  });
}

const RISK: Record<string, number> = { high: 0, medium: 1 }, STATUS: Record<string, number> = { failed: 1, awaiting_approval: 2, running: 2 };
export function queue(user: Principal, view: "open" | "mine" | "done", kind: Kind | null, q: string | null, limit: number) {
  const views = { open: (r: Row) => !DONE.includes(r.status), mine: (r: Row) => r.can_sign, done: (r: Row) => DONE.includes(r.status) };
  const needle = q?.toLowerCase().trim(), ofKind = (r: Row) => !kind || r.kind === kind;
  const found = [...unstarted(), ...started(user)].filter((r) => !needle || `${r.subject_id} ${r.title} ${r.detail}`.toLowerCase().includes(needle));
  const counts = Object.fromEntries(Object.entries(views).map(([name, test]) => [name, found.filter((r) => test(r) && ofKind(r)).length]));
  const shown = found.filter(views[view]), kinds = Object.fromEntries(Object.keys(constants().titles).map((k) => [k, shown.filter((r) => r.kind === k).length]));
  const rows = shown.filter(ofKind);
  if (view === "done") rows.sort((a, b) => time(b.updated!) - time(a.updated!));
  else {
    // What this person can act on, then what is stuck, then by deadline.
    const far = clock.now() + 365 * DAY, order = (r: Row) => (r.can_sign ? 0 : STATUS[r.status] ?? 3), risk = (r: Row) => RISK[r.risk] ?? 2, due = (r: Row) => (r.due ? time(r.due) : far);
    rows.sort((a, b) => order(a) - order(b) || risk(a) - risk(b) || due(a) - due(b) || (a.subject_id < b.subject_id ? -1 : 1));
  }
  return { rows: rows.slice(0, limit), total: rows.length, counts, kinds, now: iso(clock.now()) };
}

/** The record behind a case, before or after it was started. */
export function facts(kind: string, subject_id: string) {
  const run = all("runs").filter((r) => r.workflow === kind && r.subject_id === subject_id).sort((a, b) => time(b.created_at) - time(a.created_at))[0];
  let title: string, amount: number | null, customer_id: string | null = null, rows: [string, string][] = [];
  const loan = kind === "loan_review" ? get("loans", subject_id) : null, inv = kind === "vendor_payment" ? get("invoices", subject_id) : null;
  const alert = kind === "aml_triage" ? get("alerts", subject_id) : null, net = kind === "network_case" ? networks.detect().find((n) => n.id === subject_id) : null;
  if (loan) {
    const c = get("customers", loan.customer_id)!;
    [title, amount, customer_id] = [c.name, loan.amount, c.id];
    rows = [["Applicant", c.name], ["Amount", usd(loan.amount, 0)], ["Term", `${loan.term_months} months`], ["Purpose", loan.purpose], ["Credit score", String(c.credit_score)], ["Submitted", loan.submitted_at]];
  } else if (inv) {
    const v = get("vendors", inv.vendor_id)!;
    [title, amount] = [v.name, inv.amount];
    rows = [["Vendor", `${v.name} (${v.id})`], ["Invoice", inv.invoice_number], ["Amount", usd(inv.amount)], ["Purchase order", inv.po_id || "None"], ["Invoice date", inv.invoice_date],
      ["Due", inv.due_date], ["Bank account", `ends ${v.bank_account_last4}`]];
  } else if (alert) {
    const t = alert.transaction, paid = Math.abs(t.amount);
    [title, amount, customer_id] = [`${t.merchant}, ${t.country}`, paid, alert.customer_id];
    rows = [["Customer", alert.customer_id], ["Transaction", t.id], ["Merchant", `${t.merchant} (${t.country})`], ["Amount", usd(paid)], ["Score", fixed(alert.score, 2)], ["Raised", date(time(alert.created_at))]];
  } else if (net) {
    [title, amount] = [`${net.members.length} linked customers`, net.moved];
    rows = [["Members", String(net.members.length)], ["Score", String(net.score)], ["Moved", usd(net.moved)]];
  } else if (run) [title, amount] = [run.title, null];
  else return fail(404, "case not found");
  return { kind, subject_id, title, amount, customer_id, facts: rows.map(([label, value]) => ({ label, value })),
    run_id: run && run.case_key !== null ? run.id : null, settled: run && run.case_key !== null ? null : settled(kind, subject_id), previous: run && run.case_key === null ? run.summary : null };
}

// ---- alerts and customers

export function alertView(a: Alert) {
  const { id, score, status, customer_id, workflow_run_id, created_at, transaction: t } = a;
  return { id, score, status, customer_id, workflow_run_id, created_at, contributions: a.contributions.map(explained), transaction: { ...t, amount: Math.abs(t.amount) } };
}
const lower = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());
/** Like the database: letters A to Z match in either case. */
const contains = (text: string | null, part: string) => text !== null && lower(text).includes(lower(part));

export function customers(q: string, limit: number) {
  const term = q.trim(), open = (id: string) => all("alerts").filter((a) => a.customer_id === id && (a.status === "open" || a.status === "in_review")).length;
  return all("customers").filter((c) => !term || contains(c.name, term) || contains(c.id, term)).sort((a, b) => (a.id < b.id ? -1 : 1)).slice(0, limit)
    .map((c) => ({ id: c.id, name: c.name, state: c.state, risk_rating: c.risk_rating, customer_since: c.customer_since, open_alerts: open(c.id) }));
}
export function customer(id: string, user: Principal) {
  const profile = bank.profile(id) ?? fail(404, "customer not found");
  record({ ...by(user), action: "customer.viewed", resource_type: "customer", resource_id: id });
  // run ids are random, so runs of one moment go by the loan or alert they are about
  const key = (x: { id: string; subject_id?: string }) => `${x.subject_id ?? ""} ${x.id}`;
  const newest = <T extends { id: string; created_at: string; subject_id?: string }>(xs: T[]) => xs.sort((a, b) => time(b.created_at) - time(a.created_at) || (key(a) < key(b) ? 1 : -1));
  const alerts = newest(all("alerts").filter((a) => a.customer_id === id)), found = networks.networkOf(id);
  const subjects = new Set([...all("loans").filter((l) => l.customer_id === id), ...alerts].map((x) => x.id)), accounts = new Set(profile.accounts.map((a) => a.id));
  return {
    profile, cashflow: bank.cashflow(id), alerts: alerts.map(alertView), network: found && { id: found.id, score: found.score, members: found.members.length },
    transactions: bank.transactions(id).slice(0, 150).map(({ id, ts, amount, direction, merchant, category, channel, country, fraud_score }) => ({ id, ts, amount, direction, merchant, category, channel, country, fraud_score })),
    holds: networks.activeHolds().filter((h) => accounts.has(h.account_id)).map(({ id, account_id, reason, placed_at }) => ({ id, account_id, reason, placed_at })),
    workflows: newest(all("runs").filter((r) => subjects.has(r.subject_id))).map(({ id, workflow, subject_id, title, status, created_at, summary }) => ({ id, workflow, subject_id, title, status, created_at, summary })),
  };
}

// ---- audit and metrics

export function audit(q: string | null, before: number | null, limit: number) {
  const log = auditLog(), hit = log.filter((e) => (!q || [e.action, e.actor, e.resource_id].some((x) => contains(x, q))) && (!before || e.seq < before));
  return { total: log.length, events: hit.slice(-limit).reverse().map((e) => ({ ...e, details: JSON.parse(e.details), prev_hash: log[e.seq - 2]?.hash ?? "0".repeat(64) })) };
}

const count = <T>(xs: T[], key: (x: T) => string) => {
  const out: Record<string, number> = {};
  for (const x of xs) out[key(x)] = (out[key(x)] ?? 0) + 1;
  return out;
};
/** Per day, oldest first and today last. The history is a total per day; what this visitor added comes on top. */
function cashFlow(days = 60) {
  const cents = new Map<string, number[]>();
  const add = (at: string, series: number, amount: number) => {
    const d = date(time(at)), day = cents.get(d) ?? [0, 0, 0, 0];
    cents.set(d, day.map((v, i) => (i === series ? v + Math.round(amount * 100) : v)));
  };
  for (const [d, [received, spent]] of Object.entries(file<{ flow: Record<string, number[]> }>("core").flow)) cents.set(d, [received, spent, 0, 0]);
  for (const t of all("transactions")) add(t.ts, t.direction === "credit" ? 0 : 1, Math.abs(t.amount));
  for (const r of all("runs")) if (r.status === "completed") {
    if (r.workflow === "vendor_payment" && r.result.outcome === "paid") add(r.updated_at, 2, r.result.amount ?? 0);
    if (r.workflow === "loan_review" && r.result.outcome === "approved") add(r.updated_at, 3, r.result.amount ?? 0);
  }
  return Array.from({ length: days + 1 }, (_, i) => date(clock.now() - (days - i) * DAY)).map((d) => {
    const [money_in, money_out, payments, loans] = (cents.get(d) ?? [0, 0, 0, 0]).map((c) => c / 100);
    return { date: d, money_in, money_out, payments, loans };
  });
}
function accountTotals() {
  const kinds = [...new Set(all("accounts").map((a) => a.kind))].sort();
  return kinds.map((kind) => {
    const of = all("accounts").filter((a) => a.kind === kind);
    return { kind, count: of.length, balance: round(sum(of.map((a) => a.balance)), 2) };
  });
}

export function overview() {
  const since = clock.now() - 30 * DAY, runs = all("runs").filter((r) => time(r.created_at) >= since), done = runs.filter((r) => DONE.includes(r.status));
  const approvals = all("approvals"), withPerson = new Set(approvals.map((a) => a.run_id)), alerts = all("alerts"), answers = all("answers");
  const minutes = approvals.filter((a) => a.decided_at).map((a) => (time(a.decided_at!) - time(a.requested_at)) / 60_000).sort((a, b) => a - b), mid = minutes.length >> 1;
  const total = (kind: Kind, outcome: string) => round(sum(runs.filter((r) => r.workflow === kind && r.result.outcome === outcome).map((r) => r.result.amount ?? 0)), 2);
  const perDay = count(runs, (r) => `${date(time(r.created_at))} ${r.workflow}`), outcomes = count(runs, (r) => `${r.workflow} ${r.result.outcome ?? r.status}`);
  return {
    kpis: {
      runs_30d: runs.length, automation_rate: round(done.filter((r) => !withPerson.has(r.id)).length / Math.max(1, done.length), 3),
      pending_approvals: approvals.filter((a) => a.status === "pending").length, open_alerts: alerts.filter((a) => a.status === "open").length,
      median_decision_minutes: minutes.length ? Math.trunc(minutes.length % 2 ? minutes[mid] : (minutes[mid - 1] + minutes[mid]) / 2) : 0,
      payments_released: total("vendor_payment", "paid"), loans_booked: total("loan_review", "approved"), questions_answered: answers.length,
      grounded_rate: round(answers.filter((a) => a.grounded).length / Math.max(1, answers.length), 3), audit_events: file("core").audit.seq + all("audit").length,
      fraud_pr_auc: file("quality").fraud.model.pr_auc,
    },
    cash_flow: cashFlow(), accounts: accountTotals(),
    runs_by_day: Array.from({ length: 31 }, (_, i) => date(since + i * DAY)).map((d) => ({ date: d,
      ...Object.fromEntries(["loan_review", "vendor_payment", "aml_triage"].map((w) => [w, perDay[`${d} ${w}`] ?? 0])) })),
    outcomes: Object.entries(outcomes).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, n]) => ({ workflow: k.split(" ")[0], outcome: k.split(" ")[1], count: n })),
    risk_mix: count(runs, (r) => r.risk_level),
    alert_score_histogram: [2, 3, 4, 5, 6, 7, 8, 9].map((b) => ({ bucket: fixed(b / 10, 1), count: alerts.filter((a) => a.score >= b / 10 && a.score < (b + 1) / 10).length })),
  };
}
