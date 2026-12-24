/** The bank's records and checks. A port of backend/app/bank/service.py. */
import { all, clock, get, newId, patch, put, transactionsOf } from "./db.ts";
import { DAY, date, iso, round, sha256, sum, time, usd } from "./py.ts";
import type { Invoice, Loan, Run, Txn, Vendor } from "./types.ts";

export function profile(id: string) {
  const c = get("customers", id);
  if (!c) return null;
  const { shared: _, ...rest } = c;
  return { ...rest, accounts: all("accounts").filter((a) => a.customer_id === id)
    .map((a) => ({ id: a.id, kind: a.kind, last4: a.number_last4, balance: round(a.balance, 2), status: a.status })) };
}
/** The last `days` of a customer, newest first. */
export function transactions(customer: string, days = 90): Txn[] {
  const since = clock.now() - days * DAY;
  return transactionsOf(customer).filter((t) => time(t.ts) >= since).reverse();
}
export function cashflow(customer: string, days = 90) {
  const txns = transactions(customer, days), spent = txns.filter((t) => t.direction === "debit"), months = days / 30;
  const categories = new Map<string, number>();
  for (const t of spent) categories.set(t.category, (categories.get(t.category) ?? 0) + t.amount);
  return {
    days, transactions: txns.length,
    verified_monthly_income: round(sum(txns.filter((t) => t.direction === "credit" && t.category === "income").map((t) => -t.amount)) / months, 2),
    monthly_spend: round(sum(spent.map((t) => t.amount)) / months, 2), nsf_events: txns.filter((t) => t.nsf).length,
    top_categories: [...categories].map(([category, v]) => ({ category, amount: round(v, 2) })).sort((a, b) => b.amount - a.amount).slice(0, 5),
  };
}

// ---- credit

export function monthlyPayment(amount: number, apr: number, months: number) {
  const r = apr / 12;
  return (amount * r) / (1 - (1 + r) ** -months);
}
export function bookLoan(app: Loan, apr: number) {
  const id = `L-${app.id.replace(/^LA-/, "")}`;
  if (!get("accounts", id)) {
    const digits = BigInt(`0x${sha256(`loan:${app.id}`)}`) % 10_000_000_000n;
    put("accounts", { id, customer_id: app.customer_id, kind: "loan", number_last4: String(digits).padStart(10, "0").slice(-4), balance: -app.amount, status: "open" });
  }
  patch("loans", app.id, { status: "approved" });
  return { loan_account: id, amount: app.amount, apr, term_months: app.term_months,
    monthly_payment: round(monthlyPayment(app.amount, apr, app.term_months), 2), disbursement: "scheduled to checking account" };
}

// ---- payables

export function threeWayMatch(inv: Invoice) {
  const po = get("purchase_orders", inv.po_id);
  if (!po) return { matched: false, reason: "no purchase order on file", po: null };
  const diff = inv.amount - po.amount, tolerance = Math.min(0.02 * po.amount, 250), within = Math.abs(diff) <= tolerance;
  const { id, amount, description, goods_received } = po;
  return {
    matched: within && goods_received, po: { id, amount, description, goods_received }, difference: round(diff, 2), tolerance: round(tolerance, 2),
    within_tolerance: within, reason: within && goods_received ? null : within ? "goods receipt missing"
      : `amount differs from PO by ${usd(Math.abs(diff))} (tolerance ${usd(tolerance)})`,
  };
}
/** Policy section 6: compare without spaces, dashes and leading zeros. */
const invoiceNumber = (n: string) => n.toUpperCase().split(/[^A-Z0-9]+/).map((p) => p.replace(/^0+/, "")).join("");
export function duplicateCheck(inv: Invoice) {
  const others = all("invoices").filter((i) => i.vendor_id === inv.vendor_id && i.id !== inv.id);
  const days = (i: Invoice) => Math.abs(time(i.invoice_date) - time(inv.invoice_date)) / DAY;
  const found = new Set([...others.filter((i) => invoiceNumber(i.invoice_number) === invoiceNumber(inv.invoice_number)),
    ...others.filter((i) => Math.abs(i.amount - inv.amount) < 0.01 && days(i) <= 7)]);
  return { duplicate: found.size > 0, matches: [...found].map(({ id, invoice_number, amount, status }) => ({ id, invoice_number, amount, status })) };
}
export function bankChange(v: Vendor) {
  const changed = v.bank_account_changed_at;
  return { bank_account_last4: v.bank_account_last4, changed_at: changed,
    changed_recently: !!changed && (time(date(clock.now())) - time(changed)) / DAY <= 30, callback_verified: v.callback_verified };
}
/** One payment per invoice, however often this is called. */
export function schedulePayment(inv: Invoice, hold: boolean) {
  const p = all("payments").find((x) => x.invoice_id === inv.id) ?? put("payments", {
    id: newId(), invoice_id: inv.id, amount: inv.amount, status: hold ? "held" : "scheduled",
    scheduled_for: date(clock.now() + (hold ? DAY : 0)), reference: `ACH-${newId().slice(0, 8).toUpperCase()}`,
  });
  patch("invoices", inv.id, { status: "scheduled" });
  return { payment_id: p.id, reference: p.reference, amount: p.amount, status: p.status, scheduled_for: p.scheduled_for };
}

// ---- AML

export function amlPatterns(customer: string) {
  const txns = transactions(customer, 30), cash = txns.filter((t) => t.category === "cash_deposit");
  const near = cash.filter((t) => -t.amount >= 8_000 && -t.amount < 10_000).length;
  return {
    window_days: 30, cash_deposits: cash.length, cash_deposits_8k_to_10k: near, cash_deposit_total: round(sum(cash.map((t) => -t.amount)), 2),
    structuring_suspected: near >= 3, foreign_transactions: txns.filter((t) => t.country !== "US").length,
    high_risk_merchant_spend: round(sum(txns.filter((t) => t.category === "crypto" || t.category === "gift_cards").map((t) => t.amount)), 2),
  };
}
export function fileSar(subjects: string[], narrative: string) {
  const now = clock.now();
  return { filing_id: `SAR-${new Date(now).getUTCFullYear()}-${newId().slice(0, 6).toUpperCase()}`, status: "submitted", customer_id: subjects[0], subjects,
    narrative_sha256: sha256(narrative), submitted_at: iso(now) };
}

/** The records an approver is relying on. If they differ at signing, the approval was given for something else. */
export function fingerprint({ workflow, subject_id }: Pick<Run, "workflow" | "subject_id">): string | null {
  if (workflow === "vendor_payment") {
    const i = get("invoices", subject_id)!, v = get("vendors", i.vendor_id)!;
    return JSON.stringify([i.vendor_id, i.po_id, i.invoice_number, i.amount, v.name, v.country, v.bank_account_last4, v.bank_account_changed_at, v.bank_account_id]);
  }
  if (workflow === "loan_review") {
    const a = get("loans", subject_id)!, c = get("customers", a.customer_id)!;
    return JSON.stringify([a.customer_id, a.amount, a.term_months, c.credit_score, c.monthly_debt, c.annual_income, c.employment_months]);
  }
  return null;
}
