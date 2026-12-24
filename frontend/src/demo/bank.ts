/** The bank's records and checks. A port of backend/app/bank/service.py. */
import { all, clock, constants, get, newId, patch, put, transactionsOf } from "./db.ts";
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

export const heldAccounts = (customer: string) =>
  [...new Set(all("holds").filter((h) => h.released_at === null && get("accounts", h.account_id)!.customer_id === customer).map((h) => h.account_id))].sort();

// ---- credit

export function tier(score: number) {
  const { tiers, default_apr } = constants().lending, priced = tiers.find(([least]) => score >= least);
  return { tier: priced?.[1] ?? null, apr: priced?.[2] ?? default_apr };
}
/** The customer's other open loans with us, which the bureau does not know yet. The rate is the one of today's score. */
export function bookedHere(app: Loan) {
  const { apr } = tier(get("customers", app.customer_id)!.credit_score);
  const others = all("loans").filter((l) => l.customer_id === app.customer_id && l.id !== app.id && l.status === "approved")
    .sort((a, b) => (a.id < b.id ? -1 : 1)).flatMap((l) => { const a = get("accounts", l.id.replace("LA-", "L-")); return a?.status === "open" ? [{ l, a }] : []; });
  return { loans: others.length, principal: round(sum(others.map(({ a }) => -a.balance)), 2),
    monthly_payment: round(sum(others.map(({ l }) => monthlyPayment(l.amount, apr, l.term_months))), 2) };
}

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

const paid = (i: Invoice) => i.status === "scheduled" || i.status === "paid";
/** Against what is left of the purchase order: invoices already paid on it count. */
export function threeWayMatch(inv: Invoice) {
  const po = get("purchase_orders", inv.po_id);
  if (!po) return { matched: false, reason: "no purchase order on file", po: null };
  const billed = sum(all("invoices").filter((i) => i.po_id === po.id && i.id !== inv.id && paid(i)).sort((a, b) => (a.id < b.id ? -1 : 1)).map((i) => i.amount));
  const diff = billed + inv.amount - po.amount, tolerance = Math.min(0.02 * po.amount, 250), within = Math.abs(diff) <= tolerance;
  const { id, amount, description, goods_received } = po;
  const reason = po.vendor_id !== inv.vendor_id ? `${id} belongs to another vendor`
    : !within ? billed ? `${usd(billed)} of the ${usd(amount)} on ${id} is already billed` : `amount differs from PO by ${usd(Math.abs(diff))} (tolerance ${usd(tolerance)})`
      : goods_received ? null : "goods receipt missing";
  return { matched: reason === null, po: { id, amount, description, goods_received }, billed: round(billed, 2), difference: round(diff, 2), tolerance: round(tolerance, 2),
    within_tolerance: within, reason };
}
const groups = (n: string) => n.normalize("NFKC").toUpperCase().match(/\p{Nd}+|[\p{L}\p{Nl}\p{No}]+/gu) ?? [];
/** Policy section 6: compare without spaces, dashes and leading zeros. */
const invoiceNumber = (n: string) => groups(n).map((p) => p.replace(/^0+/, "")).join("");
/** Zeros also lead inside a number written with dashes, so "2026-0118" is the same as both "2026-118" and "20260118". */
export const sameNumber = (a: string, b: string) => invoiceNumber(a) === invoiceNumber(b) || invoiceNumber(groups(a).join("")) === invoiceNumber(groups(b).join(""));
/** Of several copies the one that came first goes through, and any that was paid, blocked or turned down by a
 * person ends the matter. A copy that was itself refused as a duplicate does not count. */
export function duplicateCheck(inv: Invoice, paidOnly = false) {
  const first = (i: Invoice) => i.invoice_date < inv.invoice_date || (i.invoice_date === inv.invoice_date && i.id < inv.id);
  const others = all("invoices").filter((i) => i.vendor_id === inv.vendor_id && i.id !== inv.id && (paid(i) || (!paidOnly && i.status !== "duplicate" && (i.status !== "received" || first(i)))))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  const days = (i: Invoice) => Math.abs(time(i.invoice_date) - time(inv.invoice_date)) / DAY;
  const found = new Set([...others.filter((i) => sameNumber(i.invoice_number, inv.invoice_number)),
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
    return JSON.stringify([a.customer_id, a.amount, a.term_months, c.credit_score, c.monthly_debt, c.annual_income, c.employment_months, bookedHere(a), heldAccounts(c.id)]);
  }
  return null;
}
