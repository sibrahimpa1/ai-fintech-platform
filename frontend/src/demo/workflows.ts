/** The four workflows and their approvals. A port of backend/app/workflows. Each run goes through its
 * steps in one go, stops when a signature is needed, and continues from the kept state once it is signed.
 *
 * Nothing calls a model here: the texts come from the same fixed templates the backend uses
 * without an API key, and the interface marks them as samples. */
import type { Claim, Condition, Contribution, EvidenceItem, Kind } from "../api.ts";
import * as authority from "./authority.ts";
import * as bank from "./bank.ts";
import { SYSTEM, all, by, clock, constants, fail, file, get, inBusinessDays, newId, patch, put, record } from "./db.ts";
import { Evidence, draft, narrative } from "./evidence.ts";
import { describe } from "./fraud.ts";
import * as lending from "./lending.ts";
import * as networks from "./networks.ts";
import { DAY, date, fixed, iso, percent, round, sum, time, usd } from "./py.ts";
import type { Approval, Decision, Principal, Run, State, StoredDraft } from "./types.ts";

type StepRow = NonNullable<Run["steps"]>[number];
type Outcome = { status: string; detail?: string; data?: Record<string, any> };

// ---- stored detail of seeded runs, fetched when it is needed

interface Seeded { steps: StepRow[]; result: Record<string, any>; state?: State; draft?: StoredDraft }
const seeded = (r: Run): Seeded => file(r.status === "awaiting_approval" ? "runs-open" : "runs-closed")[r.id];
const citations = (kind: Kind) => file("core").citations[kind] as { text: string }[];
export function stepsOf(r: Run): StepRow[] {
  return (r.steps ?? seeded(r).steps).map((s) => (s.kind === "rag" ? { ...s, data: { citations: citations(r.workflow) } } : s));
}
export const resultOf = (r: Run) => (r.steps ? r.result : seeded(r).result);
export const draftOf = (a: Approval) => a.draft ?? (get("runs", a.run_id)!.steps ? null : seeded(get("runs", a.run_id)!).draft ?? null);
export const approvalOf = (run_id: string) => all("approvals").find((a) => a.run_id === run_id);

// ---- one run in progress

class Work {
  run: Run;
  state: State;
  decision: Decision | null;
  constructor(id: string, decision: Decision | null = null) {
    const run = get("runs", id)!;
    // From here on the run is this visitor's: its steps and state move into the changed rows.
    this.run = run.steps ? run : patch("runs", id, { steps: seeded(run).steps, state: seeded(run).state });
    this.state = structuredClone(this.run.state ?? { ctx: {}, flags: [], blockers: [], recommendation: "" });
    this.decision = decision;
  }
  get ctx() { return this.state.ctx; }
  step(node: string, label: string, kind: string, { status, detail, data = {} }: Outcome) {
    const steps = get("runs", this.run.id)!.steps!;
    patch("runs", this.run.id, { steps: [...steps, { ord: steps.length, node, label, kind, status, detail: detail ?? null, data: structuredClone(data), duration_ms: 0, created_at: iso(clock.now()) }] });
  }
  /** A drafting step leaves the same audit event as on the server, naming the offline templates. */
  drafted(task: string) {
    record({ actor: this.run.created_by, role: this.run.created_role ?? "analyst", action: "llm.call", resource_type: "llm", resource_id: this.run.id,
      details: { task, provider: "mock", model: "offline-mock" } });
  }
  cite(label: string, document: string) {
    this.step("policy_citations", label, "rag", { status: "ok", detail: `${citations(this.run.workflow).length} passages from the ${document}` });
  }
  finish(status: string, summary: string, result: Record<string, any>, risk: string, reopen = false) {
    patch("runs", this.run.id, { status, summary, result, risk_level: risk, state: null, ...(reopen && { case_key: null }) });
    const shown = Object.fromEntries(Object.entries(result).filter(([k]) => !["memo", "narrative", "notice", "claims"].includes(k)));
    record({ ...SYSTEM, action: `workflow.${status}`, resource_type: "workflow_run", resource_id: this.run.id, details: { summary: [...summary].slice(0, 300).join(""), ...shown } });
  }
  request(req: { action: string; amount: number | null; stages: { authority: string }[]; conditions?: Condition[]; draft?: StoredDraft; days?: number }) {
    const { run, state: { flags, blockers } } = this, required_role = req.stages[0].authority === "compliance" ? "admin" : "approver", reasons = [...flags, ...blockers];
    const a = put("approvals", {
      id: newId(), run_id: run.id, action: req.action, reasons, required_role, amount: req.amount, status: "pending", stages: req.stages,
      conditions: req.conditions ?? [], draft: req.draft ? structuredClone(req.draft) : null, fingerprint: bank.fingerprint(run),
      expires_at: inBusinessDays(req.days ?? constants().settings.approval_days), requested_by: run.created_by, requested_at: iso(clock.now()),
      decided_by: null, decided_role: null, decided_at: null, comment: null, signatures: [],
    });
    patch("runs", run.id, { status: "awaiting_approval", risk_level: blockers.length || required_role === "admin" ? "high" : "medium", state: this.state });
    record({ ...SYSTEM, action: "approval.requested", resource_type: "workflow_run", resource_id: run.id,
      details: { approval_id: a.id, action: a.action, stages: req.stages.map((s) => s.authority), reasons } });
    this.step("request_approval", "Human approval required", "approval", { status: "waiting", data: { approval_id: a.id, reasons, required_role },
      detail: `${a.action} (${req.stages.map((s) => authority.label(s.authority)).join(", then ")})` });
  }
}

const WORKFLOWS: Record<Kind, { check: (w: Work) => boolean; close: (w: Work) => void }> = {
  loan_review: { check: reviewLoan, close: closeLoan },
  vendor_payment: { check: checkInvoice, close: closeInvoice },
  aml_triage: { check: triageAlert, close: closeAlert },
  network_case: { check: investigate, close: closeNetwork },
};
const title = (word: string) => word[0].toUpperCase() + word.slice(1);

/** Run the checks; without a reason to ask a person, close the case at once. */
function begin(id: string) {
  const w = new Work(id);
  if (!WORKFLOWS[w.run.workflow].check(w)) WORKFLOWS[w.run.workflow].close(w);
}
function resume(a: Approval) {
  const decision = { decision: a.status, by: a.signatures.filter((s) => s.decision === a.status).map((s) => s.signer).join(" and "), role: a.decided_role!, comment: a.comment };
  const w = new Work(a.run_id, decision);
  patch("runs", a.run_id, { steps: w.run.steps!.map((s) => (s.node !== "request_approval" ? s : {
    ...s, status: a.status === "approved" ? "ok" : "warn", data: { ...s.data, decision },
    detail: `${title(a.status)} by ${decision.by}${a.comment ? `: ${a.comment}` : ""}`,
  })) });
  WORKFLOWS[w.run.workflow].close(w);
}

// ---- loan review

function reviewLoan(w: Work): boolean {
  const app = get("loans", w.run.subject_id)!, { flags, blockers } = w.state, cust = bank.profile(app.customer_id)!;
  const application = { id: app.id, amount: app.amount, term_months: app.term_months, purpose: app.purpose, submitted_at: app.submitted_at };
  const { id, name, ssn_last4, state, customer_since, employer, employment_months, annual_income } = cust;
  const customer = { id, name, ssn_last4, state, customer_since, employer, employment_months, annual_income };
  w.step("fetch_application", "Load application and customer (core banking API)", "tool", { status: "ok", data: { application, customer },
    detail: `${name} (${id}) requests ${usd(app.amount, 0)} over ${app.term_months} months` });

  const bureau = { bureau: "Simulated Bureau", score: cust.credit_score, monthly_debt_obligations: cust.monthly_debt, pulled_at: iso(clock.now()) };
  const cashflow = bank.cashflow(id), booked_here = bank.bookedHere(app);
  w.step("bureau_and_cashflow", "Credit bureau pull + 90-day cash-flow analysis", "tool", { status: "ok", data: { bureau, cashflow, booked_here },
    detail: `Score ${bureau.score}; verified income ${usd(cashflow.verified_monthly_income, 0)}/mo; ${cashflow.nsf_events} NSF events in 90 days${booked_here.loans ? `; ${usd(booked_here.monthly_payment)}/mo on loans booked here` : ""}` });

  // Income verified from payroll deposits; stated income only if none were found.
  const result = lending.assess({ amount: app.amount, term: app.term_months, score: bureau.score, income: cashflow.verified_monthly_income || annual_income / 12,
    debt: round(bureau.monthly_debt_obligations + booked_here.monthly_payment, 2), nsf: cashflow.nsf_events, employment: employment_months,
    loans: booked_here.loans, owed: booked_here.principal });
  const { checks, tier, apr, monthly_payment, dti } = result, failed = checks.filter((c) => !c.passed);
  blockers.push(...failed.filter((c) => c.hard).map((c) => `Failed: ${c.check} (actual ${c.value})`));
  flags.push(...failed.filter((c) => !c.hard).map((c) => c.reason!));
  w.step("credit_checks", "Consumer Credit Policy checks", "policy", { status: blockers.length ? "fail" : flags.length ? "warn" : "ok", data: result,
    detail: `Tier ${tier || "none"}, est. APR ${percent(apr, 2)}, payment ${usd(monthly_payment)}/mo, DTI ${percent(dti)}` });

  const scored = bank.transactions(id, 30).filter((t) => t.fraud_score !== null), block = constants().settings.fraud_block_score;
  const top = scored.reduce<(typeof scored)[number] | null>((best, t) => (best && best.fraud_score! >= t.fraud_score! ? best : t), null), worst = top?.fraud_score ?? 0, held = bank.heldAccounts(id);
  w.step("fraud_screen", "Fraud model: recent account activity", "tool", { status: worst >= block || held.length ? "warn" : "ok",
    data: { max_score_30d: worst, transaction: top?.id ?? null, scored_transactions: scored.length, held_accounts: held },
    detail: `Highest fraud score in 30 days: ${fixed(worst, 2)} (block threshold ${fixed(block, 2)})${held.length ? `; ${held.join(", ")} on hold` : ""}` });
  if (worst >= block) flags.push(`Fraud model score ${fixed(worst, 2)} blocks automated approval`);
  if (held.length) flags.push(`${held.join(", ")} on hold: no automated approval`);
  w.cite("Retrieve governing policy sections (RAG)", "Consumer Credit Policy");

  const strengths: string[] = [];
  if (bureau.score >= 700) strengths.push(`Credit score ${bureau.score} (Tier ${tier})`);
  if (dti <= 0.36) strengths.push(`DTI ${percent(dti)} is within the 36% standard`);
  if (employment_months >= 24) strengths.push(`${employment_months} months with ${employer}`);
  if (cashflow.nsf_events === 0) strengths.push("No NSF events in the last 90 days");
  const memo = {
    summary: `${name} requests ${usd(app.amount, 0)} over ${app.term_months} months for ${app.purpose.toLowerCase()}. Estimated payment ${usd(monthly_payment)}/month at ${percent(apr, 2)} APR brings DTI to ${percent(dti)}.`,
    strengths, concerns: [...blockers, ...flags], recommendation: blockers.length ? "decline" : flags.length ? "approve_with_review" : "approve",
  };
  w.drafted("loan_review.credit_memo");
  w.step("credit_memo", "Draft credit memo (LLM)", "llm", { status: "ok", data: memo, detail: memo.summary });
  Object.assign(w.ctx, { application, customer, bureau, cashflow, booked_here, checks, tier, apr, monthly_payment, dti, memo });
  if (!blockers.length && !flags.length) return false;

  const req = { amount: app.amount, stages: authority.loanStages(app.amount) };
  if (blockers.length) w.request({ ...req, action: `Decline application ${app.id} and send adverse action notice`, draft: adverseActionNotice(w.ctx) });
  else {
    const conditions: Condition[] = failed.some((c) => c.key === "dti_standard")
      ? [{ key: "factor", label: "Compensating factor", options: lending.compensatingFactors(id, lending.inputs(app), monthly_payment), done: false,
        missing: "Select the compensating factor that supports a DTI above 36%" }] : [];
    w.request({ ...req, action: `Approve and book ${usd(app.amount, 0)} loan for ${name}`, conditions });
  }
  return true;
}

/** The principal reasons, from the approved code library, each tied to the check that failed. */
function adverseActionNotice(ctx: State["ctx"]): StoredDraft {
  const codes = constants().lending.reason_codes, ev = new Evidence(), claims: { code: string; text: string; evidence: string[] }[] = [];
  const failed = (ctx.checks as { key: string; check: string; value: string; passed: boolean; hard: boolean }[]).filter((c) => !c.passed);
  for (const c of failed.sort((a, b) => Number(b.hard) - Number(a.hard))) {
    const [code, text] = codes[c.key.startsWith("dti") ? "dti" : c.key] ?? [];
    if (!code || claims.some((x) => x.code === code)) continue;
    claims.push({ code, text, evidence: [ev.add(c.check, c.value, "Credit policy check", `credit-policy:${c.key}`)] });
  }
  const out = draft(claims.slice(0, 4), ev.items);
  return { ...out, claims: out.claims.map((c, i): Claim => ({ ...c, code: claims[i].code })), kind: "adverse_action", editable: false, bureau: ctx.bureau.bureau };
}

function closeLoan(w: Work) {
  const { ctx, decision, state: { blockers, flags } } = w, loan = get("loans", ctx.application.id)!;
  let booking: ReturnType<typeof bank.bookLoan> | null = null, notice = null, outcome = "approved", status = "completed", summary: string;
  if (!decision) {
    booking = bank.bookLoan(loan, ctx.apr);
    summary = `Auto-approved within policy: ${usd(loan.amount, 0)} at ${percent(ctx.apr, 2)} APR, ${usd(booking.monthly_payment)}/mo`;
  } else if (blockers.length && decision.decision === "approved") {
    patch("loans", loan.id, { status: "declined" });
    const due = date(clock.now() + 30 * DAY);
    outcome = "declined";
    notice = { codes: adverseActionNotice(ctx).claims.map((c) => c.code), due };
    summary = `Declined (${blockers.join("; ")}). Adverse action notice due by ${due}.`;
  } else if (blockers.length) {
    [outcome, status] = ["returned", "rejected"];
    summary = `Decline not confirmed by ${decision.by}; returned to analyst`;
  } else if (decision.decision === "approved") {
    booking = bank.bookLoan(loan, ctx.apr);
    summary = `Approved by ${decision.by}: ${usd(loan.amount, 0)} booked as ${booking.loan_account}`;
  } else {
    patch("loans", loan.id, { status: "declined" });
    [outcome, status] = ["declined", "rejected"];
    summary = `Rejected by ${decision.by}: ${decision.comment || "no comment"}`;
  }
  w.step("finalize", "Book loan / record decision (core banking API)", "action", { status: "ok", detail: summary, data: { outcome, booking } });
  w.finish(status, summary, { outcome, booking, memo: ctx.memo, notice, dti: ctx.dti, tier: ctx.tier, amount: ctx.application.amount },
    blockers.length ? "high" : flags.length ? "medium" : "low", outcome === "returned");
}

// ---- vendor payment

function readInvoice(text: string) {
  const find = (pattern: RegExp, none = "") => text.match(pattern)?.[1].trim() ?? none;
  return { vendor_name: find(/From:\s*(.+)/i), invoice_number: find(/Invoice No:\s*(\S+)/i), invoice_date: find(/Date:\s*(\S+)/i), po_reference: find(/PO Reference:\s*(\S+)/i),
    amount_due: Number(find(/Amount Due:\s*\$?([\d,]+\.\d{2})/i, "0").replaceAll(",", "")), payment_terms: find(/Terms:\s*(.+)/i) };
}

function checkInvoice(w: Work): boolean {
  const inv = get("invoices", w.run.subject_id)!, v = get("vendors", inv.vendor_id)!, { flags, blockers } = w.state;
  const invoice = { id: inv.id, number: inv.invoice_number, amount: inv.amount, invoice_date: inv.invoice_date, due_date: inv.due_date, po_id: inv.po_id, raw_text: inv.raw_text };
  const vendor = { id: v.id, name: v.name, country: v.country };
  w.step("load_invoice", "Load invoice, vendor and PO (ERP API)", "tool", { status: "ok", data: { invoice, vendor }, detail: `${v.name}: invoice ${inv.invoice_number} for ${usd(inv.amount)}` });

  const extracted = readInvoice(inv.raw_text), mismatches: string[] = [];
  w.drafted("vendor_payment.extract");
  if (Math.abs(extracted.amount_due - inv.amount) > 0.005) mismatches.push(`amount on document ${usd(extracted.amount_due)} != ERP ${usd(inv.amount)}`);
  if (extracted.invoice_number !== inv.invoice_number) mismatches.push(`invoice number on document ${extracted.invoice_number} != ERP ${inv.invoice_number}`);
  if ((extracted.po_reference || "n/a") !== (inv.po_id || "n/a")) mismatches.push("PO reference differs from ERP record");
  if (extracted.vendor_name.toLowerCase() !== v.name.toLowerCase()) mismatches.push("vendor name differs from vendor master");
  w.step("extract_fields", "Extract invoice fields from the received document (LLM)", "llm", { status: mismatches.length ? "warn" : "ok", data: { extracted, mismatches },
    detail: mismatches.length ? mismatches.join("; ") : "All fields match the ERP record" });
  flags.push(...mismatches.map((m) => `Document mismatch: ${m}`));

  const match = bank.threeWayMatch(inv);
  w.step("three_way_match", "3-way match: PO, goods receipt, invoice", "policy", { status: match.matched ? "ok" : "warn", data: match, detail: match.matched ? "Matched within tolerance" : match.reason! });
  if (!match.matched) flags.push(`3-way match exception: ${match.reason}`);

  const duplicate = bank.duplicateCheck(inv);
  w.step("duplicate_check", "Duplicate invoice check", "policy", { status: duplicate.duplicate ? "fail" : "ok", data: duplicate,
    detail: duplicate.duplicate ? `Possible duplicate of ${duplicate.matches.map((m) => m.id).join(", ")}` : "No duplicate found" });
  if (duplicate.duplicate) blockers.push("Duplicate invoice (same vendor and invoice number or amount within 7 days)");

  const s = v.sanctions;
  w.step("sanctions_screen", "Sanctions screening of payee", "tool", { status: s.potential_hit || s.prohibited_country ? "fail" : "ok", data: s,
    detail: s.prohibited_country ? `Payments to ${s.prohibited_country} are prohibited` : s.unreadable ? "The name cannot be compared with the list" : s.potential_hit ? `Potential hit: ${s.best_match!.name} (${s.best_match!.program}), score ${fixed(s.match_score, 2)}`
      : `No match at or above ${fixed(s.threshold, 2)} (best ${fixed(s.match_score, 2)})` });

  const change = bank.bankChange(v);
  w.step("bank_details_check", "Vendor bank account change check", "policy", { status: change.changed_recently ? "warn" : "ok", data: change,
    detail: change.changed_recently ? `Bank account changed on ${change.changed_at}; callback ${change.callback_verified ? "verified" : "not verified"}; first payment held 24h`
      : "No recent bank account change" });
  if (change.changed_recently) flags.push("Vendor bank account changed in the last 30 days (callback verification and approver sign-off)");

  const link = networks.payeeLink(v);
  let owner = "Not one of our customers' accounts";
  if (link.customer_account) {
    owner = `The vendor's bank account belongs to customer ${link.customer_id}`;
    if (link.network) owner += `, a member of ${link.network} (score ${link.network_score})`;
    flags.push(owner);
    if (link.held) flags.push("The payee account is on hold");
  }
  w.step("payee_link_check", "Payee account against our own customers", "tool", { status: link.network ? "fail" : link.customer_account ? "warn" : "ok", data: link, detail: owner });
  w.cite("Retrieve governing policy sections (RAG)", "Accounts Payable & Vendor Payments Policy");

  const { invoice_approval_limit: limit, approval_days, sanctions_approval_days } = constants().settings;
  if (inv.amount > limit) flags.push(`Invoice above ${usd(limit, 0)} requires a Payments Approver`);
  const path = s.prohibited_country ? "prohibited" : s.potential_hit ? "blocked" : blockers.length ? "rejected" : flags.length ? "approval" : "straight_through";
  const [status, detail] = {
    blocked: ["fail", "Payment blocked pending Compliance review (sanctions)"], rejected: ["fail", "Invoice rejected: duplicate"],
    approval: ["warn", `Human approval required (${flags.length} reasons)`], straight_through: ["ok", "Within policy: straight-through processing"],
    prohibited: ["fail", `Payments to ${s.prohibited_country} are prohibited`],
  }[path];
  w.step("assess", "Decide the control path", "policy", { status, detail, data: { path, flags, blockers } });
  if (path === "blocked") blockers.push("Sanctions screening potential hit: payment blocked pending Compliance review");
  w.state.recommendation = path;
  Object.assign(w.ctx, { invoice, vendor, extracted, match, duplicate, sanctions: s, bank: change, payee_link: link });
  if (path === "prohibited" || path === "rejected" || path === "straight_through") return false;

  w.request({
    action: path === "blocked" ? `Release ${usd(inv.amount)} payment to ${v.name} after Compliance clears the sanctions alert` : `Pay ${usd(inv.amount)} to ${v.name} (invoice ${inv.invoice_number})`,
    amount: inv.amount, stages: authority.paymentStages(inv.amount, path === "blocked", !!link.network), days: path === "blocked" ? sanctions_approval_days : approval_days,
    conditions: change.changed_recently && !change.callback_verified
      ? [{ key: "callback", label: "Callback to the number on file", done: false, phone: v.phone, missing: "The bank account change has not been confirmed by callback" }] : [],
  });
  return true;
}

function closeInvoice(w: Work) {
  const { ctx, decision, state: { recommendation: path } } = w, inv = get("invoices", ctx.invoice.id)!, vendor = get("vendors", ctx.vendor.id)!;
  const cleared = path !== "prohibited" && path !== "rejected" && (!decision || decision.decision === "approved");
  // Check again at the moment of release (policy sections 6 and 7).
  const stopped = !cleared ? null : path !== "blocked" && vendor.sanctions.potential_hit ? "a new sanctions match" : networks.payeeLink(vendor).held ? "a hold on the payee account"
    : bank.duplicateCheck(inv, true).duplicate ? "a duplicate of this invoice was paid" : ctx.match.matched && !bank.threeWayMatch(inv).matched ? "the purchase order was billed by another invoice" : null;
  let payment: ReturnType<typeof bank.schedulePayment> | null = null, outcome = "rejected", status = "rejected", summary: string;
  if (stopped) {
    outcome = "stopped";
    summary = `Stopped at release: ${stopped}. No payment made. The case can be started again.`;
  } else if (path === "prohibited") {
    patch("invoices", inv.id, { status: "blocked" });
    summary = `Rejected automatically: payments to ${ctx.vendor.country} are prohibited. No payment made.`;
  } else if (path === "rejected") {
    patch("invoices", inv.id, { status: "duplicate" });
    summary = "Rejected automatically: duplicate invoice. No payment made.";
  } else if (decision && decision.decision !== "approved") {
    patch("invoices", inv.id, { status: path === "blocked" ? "blocked" : "rejected" });
    summary = `Rejected by ${decision.by}: ${decision.comment || "no comment"}`;
  } else {
    payment = bank.schedulePayment(inv, ctx.bank.changed_recently);
    [outcome, status] = ["paid", "completed"];
    summary = `Payment ${payment.reference} for ${usd(ctx.invoice.amount)} to ${ctx.vendor.name} ${payment.status} for ${payment.scheduled_for} (${decision ? `approved by ${decision.by}` : "straight-through"})`;
  }
  w.step("execute", "Schedule payment / record outcome (payments API)", "action", { status: "ok", detail: summary, data: { outcome, payment } });
  w.finish(status, summary, { outcome, payment, path, amount: ctx.invoice.amount }, stopped || path === "prohibited" || path === "blocked" || path === "rejected" ? "high" : path === "approval" ? "medium" : "low", !!stopped);
}

// ---- alert triage

const describeAll = (cs: Omit<Contribution, "text">[]) => {
  const known = cs.filter((c) => Object.hasOwn(constants().features.labels, c.feature)).map(describe);
  return known.length ? known : cs.map((c) => c.label);
};

function triageAlert(w: Work): boolean {
  const row = get("alerts", w.run.subject_id)!, t = row.transaction, { flags } = w.state;
  const alert = { id: row.id, score: row.score, contributions: row.contributions, reasons: describeAll(row.contributions) };
  const transaction = { id: t.id, ts: t.ts, amount: Math.abs(t.amount), merchant: t.merchant, category: t.category, channel: t.channel, country: t.country, direction: t.direction };
  patch("alerts", row.id, { status: "in_review", workflow_run_id: w.run.id });
  w.step("load_alert", "Load alert and model explanation", "tool", { status: "ok", data: { alert, transaction, customer_id: row.customer_id },
    detail: `Score ${fixed(row.score, 2)} on ${usd(transaction.amount)} at ${t.merchant} (${t.country})` });

  const { id, name, risk_rating, pep, customer_since, state } = bank.profile(row.customer_id)!, customer = { id, name, risk_rating, pep, customer_since, state };
  w.step("customer_context", "Customer profile and KYC risk rating (core banking API)", "tool", { status: "ok", data: customer, detail: `${name}, risk rating ${risk_rating}, customer since ${customer_since}` });

  const patterns = bank.amlPatterns(id), month = bank.transactions(id, 30);
  const recent = month.filter((x) => (x.fraud_score ?? 0) >= 0.3).slice(0, 10).map((x) => ({ ts: x.ts, amount: Math.abs(x.amount), merchant: x.merchant, country: x.country, score: x.fraud_score }));
  w.step("activity_patterns", "30-day activity and structuring analysis", "tool", { status: patterns.structuring_suspected ? "warn" : "ok", data: { patterns, other_high_score_transactions: recent },
    detail: patterns.structuring_suspected ? `${patterns.cash_deposits_8k_to_10k} cash deposits between $8,000 and $10,000 (structuring suspected)`
      : `${recent.length} other elevated-score transactions in 30 days` });
  if (patterns.structuring_suspected) flags.push("Multiple cash deposits just under $10,000 (structuring red flag)");
  if (row.score >= constants().settings.fraud_block_score) flags.push(`Fraud model score ${fixed(row.score, 2)} is high priority`);
  if (recent.length >= 3) flags.push(`${recent.length} elevated-score transactions in 30 days`);
  w.cite("Retrieve AML procedure sections (RAG)", "BSA/AML and KYC Procedures");

  const ev = new Evidence(), day = transaction.ts.slice(0, 10);
  const alertId = ev.add("Alert", `${alert.id}, score ${fixed(alert.score, 2)}`, "Transaction monitoring", alert.id);
  const customerId = ev.add("Customer", `${id}, risk rating ${risk_rating}, customer since ${customer_since}`, "Core banking", id);
  const paymentId = ev.add("Transaction", `${t.id}: ${usd(transaction.amount)} at ${t.merchant} (${t.country}, ${t.channel.replaceAll("_", " ")}) on ${day}`, "Core banking", t.id);
  const deposits = month.filter((d) => d.category === "cash_deposit" && -d.amount >= 8_000 && -d.amount < 10_000), total = usd(sum(deposits.map((d) => -d.amount)));
  const depositIds = [...deposits].sort((a, b) => time(a.ts) - time(b.ts)).map((d) => ev.add("Cash deposit", `${d.id}: ${usd(-d.amount)} on ${date(time(d.ts))}`, "Core banking", d.id));
  const totalId = deposits.length ? ev.add("Deposits of $8,000 to $10,000", `${deposits.length} in ${patterns.window_days} days, ${total} in total`, "Structuring rule", "aml-kyc-procedures") : "";
  const drivers = alert.reasons.slice(0, 3).map((reason) => ({ reason, id: ev.add("Score driver", reason, "Fraud model", alert.id) }));
  const otherId = recent.length ? ev.add("Other elevated scores", `${recent.length} transactions in 30 days`, "Fraud model", id) : "";

  const claims: [string, string[]][] = [[`Alert ${alert.id} was raised on ${day} for customer ${id}, who has a ${risk_rating} risk rating.`, [alertId, customerId, paymentId]]];
  if (patterns.structuring_suspected)
    claims.push([`The customer made ${deposits.length} cash deposits of $8,000 to $10,000 totalling ${total}.`, [totalId, ...depositIds]],
      ["Each deposit was below the $10,000 reporting threshold, a pattern consistent with structuring.", [totalId]]);
  else {
    claims.push([`The payment of ${usd(transaction.amount)} at ${t.merchant} (${t.country}) scored ${fixed(alert.score, 2)}.`, [alertId, paymentId]]);
    claims.push(...drivers.map((d): [string, string[]] => [`Score driver: ${d.reason}.`, [d.id]]));
    if (recent.length) claims.push([`There were ${recent.length} elevated scores in 30 days.`, [otherId]]);
  }
  Object.assign(w.ctx, { alert, transaction, customer_id: id, customer, patterns, recent });
  writeNarrative(w, "aml_triage.narrative", "Draft investigation narrative (LLM)", ev.items, claims, flags.length ? "file_sar" : "close");
  if (!flags.length) return false;
  w.request({ action: `File SAR for customer ${id} (alert ${alert.id})`, amount: null, stages: [{ authority: "bsa_officer" }], draft: sarDraft(w) });
  return true;
}

function writeNarrative(w: Work, task: string, label: string, evidence: EvidenceItem[], claims: [string, string[]][], recommendation: string) {
  w.drafted(task);
  const out = { ...draft(claims.map(([text, evidence]) => ({ text, evidence })), evidence), recommendation }, text = narrative(out);
  w.ctx.narrative = { ...out, narrative: text };
  w.state.recommendation = recommendation;
  w.step("draft_narrative", label, "llm", { status: "ok", data: w.ctx.narrative, detail: [...text].slice(0, 240).join("") });
}
function sarDraft(w: Work): StoredDraft {
  const { version, claims, evidence, edited_by, unsupported } = w.ctx.narrative;
  return { version, claims, evidence, edited_by, unsupported, kind: "sar", editable: true };
}
/** The text the approver signed, which may differ from the first draft. */
function signedNarrative(w: Work): string | null {
  const a = approvalOf(w.run.id), d = a && draftOf(a);
  return d ? narrative(d) : null;
}

function closeAlert(w: Work) {
  const { ctx, decision, state: { flags } } = w, text = signedNarrative(w) || ctx.narrative.narrative;
  let filing: ReturnType<typeof bank.fileSar> | null = null, outcome = "closed", status = "completed", summary = "Closed as not suspicious after automated review";
  if (decision?.decision === "approved") {
    filing = bank.fileSar([ctx.customer.id], text);
    outcome = "sar_filed";
    summary = `SAR ${filing.filing_id} filed, approved by ${decision.by}`;
  } else if (decision) {
    status = "rejected";
    summary = `SAR not filed; closed by ${decision.by}: ${decision.comment || ""}`.trim();
  }
  patch("alerts", ctx.alert.id, { status: outcome });
  w.step("close_out", "File SAR / close alert (regulatory filing API)", "action", { status: "ok", detail: summary, data: { outcome, filing } });
  w.finish(status, summary, { outcome, filing, score: ctx.alert.score, narrative: text }, flags.length ? "high" : "low");
}

// ---- network case

function investigate(w: Work): boolean {
  const found = networks.detect().find((n) => n.id === w.run.subject_id)!;
  const { id, score, signals, patterns, members, links, transfers, vendors, moved } = found, network = { id, score, signals, patterns, members, links, transfers, vendors, moved };
  w.step("load_network", "Load network and its signals", "tool", { status: "warn", data: network, detail: `${members.length} customers, score ${score}, ${usd(moved)} moved between them` });
  w.state.flags.push(...signals.map((x) => `${x.label}: ${x.detail}`));

  const rows = members.map((m) => ({ id: m.id, name: m.name, customer_since: m.customer_since, monthly_income: bank.cashflow(m.id, 30).verified_monthly_income }));
  w.step("profile_members", "Profiles and cash flow of the members", "tool", { status: "ok", data: { members: rows }, detail: `${rows.length} profiles` });
  w.cite("Retrieve AML procedure sections (RAG)", "BSA/AML and KYC Procedures");

  const ev = new Evidence(), names = members.map((m) => m.id).join(", "), refs = new Map<string, string>();
  const memberId = ev.add("Members", `${members.length} customers: ${names}`, "Network detection", id);
  for (const t of transfers) refs.set(t.id, ev.add("Transfer", `${t.id}: ${usd(t.amount)} from ${t.from} to ${t.to} on ${t.ts.slice(0, 10)}`, "Core banking", t.id));
  for (const x of signals) refs.set(x.key, ev.add(x.label, x.detail, "Network detection", id));
  const cite = (key: string, ids: string[]) => [refs.get(key)!, ...ids.filter((t) => refs.has(t)).map((t) => refs.get(t)!)];

  const { pass_through: pt, round_trip: rt } = patterns, claims: [string, string[]][] = [[`${members.length} customers acted together: ${names}.`, [memberId]]];
  if (refs.has("shared_device")) claims.push(["Members signed in from the same devices.", cite("shared_device", [])]);
  if (pt) claims.push([`${pt.customer} received ${usd(pt.received)} from ${pt.senders.length} customers and sent on ${usd(pt.sent)} between ${pt.from} and ${pt.to}.`, cite("pass_through", pt.transfers)]);
  if (rt) claims.push([`${usd(rt.started_with)} left ${rt.path[0]} on ${rt.from} and ${usd(rt.returned)} came back on ${rt.to}.`, cite("round_trip", rt.transfers)]);
  for (const v of vendors) claims.push([`Payments to vendor ${v.id} go to the account of ${v.customer_id}.`, cite("vendor_payee", [])]);
  Object.assign(w.ctx, { network, members: rows });
  writeNarrative(w, "network_case.narrative", "Draft joint narrative (LLM)", ev.items, claims, "file_sar");
  w.request({ action: `File a joint SAR on ${members.length} customers and hold their accounts`, amount: null, stages: [{ authority: "bsa_officer" }], draft: sarDraft(w) });
  return true;
}

function closeNetwork(w: Work) {
  const { ctx: { network: net }, run, decision } = w, members = (net.members as { id: string }[]).map((m) => m.id), text = signedNarrative(w)!;
  let filing: ReturnType<typeof bank.fileSar> | null = null, held: string[] = [], outcome = "closed", status = "rejected", summary = `No filing; closed by ${decision!.by}: ${decision!.comment || ""}`.trim();
  if (decision!.decision === "approved") {
    filing = bank.fileSar(members, text);
    held = networks.placeHolds(run.id, members, `${net.id}: ${filing.filing_id}`);
    [outcome, status] = ["sar_filed", "completed"];
    summary = `Joint SAR ${filing.filing_id} filed on ${members.length} customers, ${held.length} accounts on hold. Approved by ${decision!.by}`;
  }
  w.step("close_out", "File SAR and place holds", "action", { status: "ok", detail: summary, data: { outcome, filing, held_accounts: held } });
  w.finish(status, summary, { outcome, filing, held_accounts: held, score: net.score, narrative: text }, "high");
}

// ---- starting

export const caseKey = (kind: Kind, subject: string) => `${kind}:${subject}`;
function titleOf(kind: Kind, subject: string): string | null {
  if (kind === "loan_review") {
    const a = get("loans", subject);
    return a ? `${get("customers", a.customer_id)!.name}: ${usd(a.amount, 0)} personal loan` : null;
  }
  if (kind === "vendor_payment") {
    const i = get("invoices", subject);
    return i ? `${get("vendors", i.vendor_id)!.name}: invoice ${i.invoice_number} (${usd(i.amount)})` : null;
  }
  if (kind === "network_case") {
    const n = networks.detect().find((x) => x.id === subject);
    return n ? `${n.members.length} linked customers, score ${n.score}` : null;
  }
  const a = get("alerts", subject);
  return a ? `${a.transaction.merchant}, ${a.transaction.country}: score ${fixed(a.score, 2)} for ${a.customer_id}` : null;
}
/** What became of a record that no longer needs a case: paid, approved, closed. */
export function settled(kind: string, subject: string): string | null {
  const [row, waiting] = kind === "loan_review" ? [get("loans", subject), "submitted"] : kind === "vendor_payment" ? [get("invoices", subject), "received"]
    : kind === "aml_triage" ? [get("alerts", subject), "open"] : [undefined, ""];
  if (!row || row.status === waiting) return null;
  return row.status === "duplicate" ? "rejected as a duplicate" : row.status === "sar_filed" ? "filed" : row.status.replaceAll("_", " ");
}
/** Take the case. Returns the new run, or why it cannot be started. */
export function create(user: Principal, kind: Kind, subject: string): Run | string {
  const name = titleOf(kind, subject), key = caseKey(kind, subject), now = iso(clock.now());
  if (name === null) return "case not found";
  if (all("runs").some((r) => r.case_key === key)) return "this case already has a workflow run";
  const done = settled(kind, subject);
  if (done) return `this case is already ${done}`;
  const run = put("runs", { id: newId(), workflow: kind, subject_id: subject, title: name, status: "running", risk_level: "low", summary: null, provider: "mock",
    created_by: user.email, created_role: user.role, case_key: key, created_at: now, updated_at: now, result: {}, steps: [], state: null });
  record({ ...by(user), action: "workflow.started", resource_type: "workflow_run", resource_id: run.id, details: { workflow: kind, subject_id: subject } });
  return run;
}
export { begin };

// ---- decisions

/** Close an approval nobody can act on and give the case back to the queue. */
function close(a: Approval, status: "expired" | "void", why: string) {
  const run = get("runs", a.run_id)!, now = iso(clock.now());
  const { steps, state } = run.steps ? run : { steps: seeded(run).steps, state: null };
  patch("approvals", a.id, { status, comment: why, decided_at: now });
  patch("runs", run.id, { status: "expired", summary: `${why}. The case can be started again.`, case_key: null, steps, state });
  if (run.workflow === "aml_triage" && get("alerts", run.subject_id)?.status === "in_review") patch("alerts", run.subject_id, { status: "open", workflow_run_id: null });
  record({ ...SYSTEM, action: `approval.${status}`, resource_type: "approval", resource_id: a.id, details: { run_id: run.id, reason: why } });
}
const overdue = (a: Approval) => a.expires_at !== null && time(a.expires_at) <= clock.now();
export function expireOverdue() {
  for (const a of all("approvals")) if (a.status === "pending" && overdue(a)) close(a, "expired", "Not decided in time");
}
function pending(id: string): Approval {
  const a = get("approvals", id);
  if (!a) return fail(404, "approval not found");
  if (a.status !== "pending") fail(409, `approval already ${a.status}`);
  if (overdue(a)) {
    close(a, "expired", "Not decided in time");
    fail(409, "This approval has expired. Start the case again.", true);
  }
  return a;
}
function readyToApprove(a: Approval, version: number | null) {
  if (a.fingerprint && a.fingerprint !== bank.fingerprint(get("runs", a.run_id)!)) {
    close(a, "void", "The records changed after approval was requested");
    fail(409, "The records changed after this approval was requested. Start the case again.", true);
  }
  for (const c of a.conditions) if (!c.done) fail(422, c.missing || `${c.label} is missing`);
  if (a.draft?.unsupported) fail(422, "The narrative has claims without evidence");
  if (a.draft && version !== null && version !== a.draft.version) fail(409, "The narrative was edited after you opened it. Read it again.");
}

/** Record one person's signature. The run continues once the last stage is signed or anyone rejects. */
export function decide(id: string, user: Principal, decision: string, comment: string | null, version: number | null) {
  const a = pending(id), can = new authority.Signer(user).check(a);
  if (!can.ok) {
    record({ ...by(user), action: "approval.denied", resource_type: "approval", resource_id: id, outcome: "denied", details: { reason: can.reason } });
    fail(403, can.reason, true);
  }
  if (decision === "rejected" && !comment?.trim()) fail(422, "a comment is required when rejecting");
  if (decision === "approved") readyToApprove(a, version);
  const now = iso(clock.now()), of = a.stages.length || 1, final = decision === "rejected" || can.stage + 1 >= of;
  const signatures = [...a.signatures, { stage: can.stage, authority: can.authority, signer: user.email, acting_for: can.acting_for, decision, comment,
    draft_version: a.draft?.version ?? null, signed_at: now }];
  const signed = patch("approvals", id, final ? { signatures, status: decision, decided_by: user.email, decided_role: user.role, decided_at: now, comment }
    : { signatures, required_role: a.stages[can.stage + 1].authority === "compliance" ? "admin" : "approver" });
  record({ ...by(user), action: final ? `approval.${decision}` : "approval.signed", resource_type: "approval", resource_id: id,
    details: { run_id: a.run_id, action: a.action, comment, amount: a.amount, authority: can.authority, acting_for: can.acting_for, stage: can.stage + 1, of } });
  if (final) resume(signed);
}

// ---- conditions and narrative edits

function change(id: string, user: Principal, action: string, edit: (a: Approval) => [Partial<Approval>, object]) {
  const a = pending(id);
  if (a.signatures.length) fail(409, "This has already been signed once and can no longer change");
  const [fields, details] = edit(a);
  patch("approvals", id, fields);
  record({ ...by(user), action, resource_type: "approval", resource_id: id, details });
}
function replace(a: Approval, key: string, fields: Partial<Condition>): Condition[] {
  if (!a.conditions.some((c) => c.key === key)) fail(404, "This approval has no such condition");
  return a.conditions.map((c) => (c.key === key ? { ...c, ...fields } : c));
}
export const recordCallback = (id: string, user: Principal, contact: string, confirmed: boolean) => change(id, user, "approval.callback_recorded", (a) => {
  const conditions = replace(a, "callback", { done: confirmed, by: user.email, contact, confirmed, at: iso(clock.now()), missing: confirmed ? null : "The vendor did not confirm the new bank account" });
  return [{ conditions }, { phone: conditions.find((c) => c.key === "callback")!.phone, contact, confirmed }];
});
export const setFactor = (id: string, user: Principal, factor: string) => change(id, user, "approval.factor_selected", (a) => {
  const option = a.conditions.find((c) => c.key === "factor")?.options?.find((o) => o.key === factor);
  if (!option?.ok) return fail(422, "The records do not support this factor");
  return [{ conditions: replace(a, "factor", { done: true, value: factor, selected_by: user.email, at: iso(clock.now()) } as Partial<Condition>) }, { factor, detail: option.detail }];
});
export const editDraft = (id: string, user: Principal, version: number, claims: { text: string; evidence: string[] }[]) => change(id, user, "approval.narrative_edited", (a) => {
  const d = a.draft;
  if (!d?.editable) return fail(409, "This text cannot be edited");
  if (d.version !== version) fail(409, "Someone else edited this text. Reload to see their version.");
  const kept = claims.filter((c) => c.text.trim());
  if (!kept.length) fail(422, "The narrative cannot be empty");
  const next = { ...d, ...draft(kept, d.evidence, version + 1, [...new Set([...d.edited_by, user.email])]) };
  return [{ draft: next }, { version: version + 1, claims: next.claims.length, unsupported: next.unsupported }];
});
