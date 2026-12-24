/** Credit policy arithmetic. A port of backend/app/lending.py. */
import { bookedHere, cashflow, monthlyPayment, tier as tierOf } from "./bank.ts";
import { all, constants, get } from "./db.ts";
import { percent, round, sum, usd } from "./py.ts";
import type { Loan } from "./types.ts";

interface Facts { score: number; income: number; debt: number; nsf: number; employment: number; loans: number; owed: number }
export interface Base extends Facts { spend: number }

/** Every credit policy check for one offer. Income and debt are monthly. */
export function assess({ amount, term, score, income, debt, nsf, employment, loans, owed }: Facts & { amount: number; term: number }) {
  const { lending: p, settings: { loan_auto_approve_limit: limit } } = constants();
  const { tier, apr } = tierOf(score);
  const payment = monthlyPayment(amount, apr, term), dti = income > 0 ? (debt + payment) / income : 9.99;
  const share = percent(dti), money = usd(amount, 0);
  const checks = [
    { key: "amount", check: "Loan amount within $1,000-$75,000", value: money, passed: amount >= p.min_amount && amount <= p.max_amount, hard: true },
    { key: "score", check: "Credit score at least 640", value: String(score), passed: score >= p.min_score, hard: true },
    { key: "exposure", check: "At most two open loans and $75,000 together", value: `${loans + 1} ${loans ? "loans" : "loan"}, ${usd(owed + amount, 0)}`,
      passed: !loans || (loans < p.max_loans && owed + amount <= p.max_amount), hard: true },
    { key: "dti", check: "DTI at most 43%", value: share, passed: dti <= p.max_dti, hard: true },
    { key: "dti_standard", check: "DTI at most 36% (else compensating factors)", value: share, passed: dti <= p.standard_dti, hard: false,
      reason: `DTI ${share} is between 36% and 43%: compensating factors must be documented` },
    { key: "nsf", check: "No more than 3 NSF events in 90 days", value: String(nsf), passed: nsf <= p.max_nsf, hard: false,
      reason: `${nsf} NSF events in the last 90 days: manual review required` },
    { key: "employment", check: "At least 6 months continuous employment", value: `${employment} months`, passed: employment >= p.min_employment, hard: false,
      reason: `Only ${employment} months of continuous employment (policy minimum 6)` },
    { key: "term", check: "Term offered for this amount", value: `${term} months`, passed: p.terms.includes(term) && (amount > 5_000 || term <= 36), hard: false,
      reason: `${term} months is not a standard term for ${money}` },
    { key: "auto_limit", check: `Amount within automated limit (${usd(limit, 0)})`, value: money, passed: amount <= limit, hard: false,
      reason: `Loan above ${usd(limit, 0)} requires a Senior Credit Officer` },
    { key: "auto_tier", check: "Tier A or B above $25,000", value: `Tier ${tier ?? "none"}`, passed: amount <= 25_000 || amount > limit || tier === "A" || tier === "B", hard: false,
      reason: "Loans above $25,000 are approved automatically only for Tier A and B" },
  ];
  return { checks, tier, apr, monthly_payment: round(payment, 2), dti: round(dti, 4), residual: round(income - debt - payment, 2) };
}

export function inputs(app: Loan): Base {
  const c = get("customers", app.customer_id)!, cash = cashflow(app.customer_id), here = bookedHere(app);
  return { score: c.credit_score, income: cash.verified_monthly_income || c.annual_income / 12, debt: round(c.monthly_debt + here.monthly_payment, 2), loans: here.loans, owed: here.principal, nsf: cash.nsf_events,
    employment: c.employment_months, spend: cash.monthly_spend };
}

/** DTI if income falls and other debt payments rise. The loan's own payment is fixed. */
function stress(base: Base, amount: number, term: number) {
  const { income_shocks, debt_shocks, standard_dti, max_dti } = constants().lending;
  const grid = debt_shocks.map((up) => income_shocks.map((down) => {
    const r = assess({ ...base, amount, term, income: base.income * (1 - down), debt: base.debt * (1 + up) });
    return { dti: r.dti, residual: round(r.residual - base.spend, 2), band: r.dti <= standard_dti ? "pass" : r.dti <= max_dti ? "review" : "fail" };
  }));
  const room = 1 - (base.debt + assess({ ...base, amount, term }).monthly_payment) / max_dti / base.income;
  return { income_shocks, debt_shocks, grid, income_drop_to_limit: round(Math.max(0, room), 4) };
}

/** The largest amount, up to the request, that passes every check without an exception. Among terms that reach it, the shortest. */
function bestOffer(base: Base, requested: number) {
  const { terms, max_amount, min_amount } = constants().lending;
  let best: { amount: number; term_months: number; apr: number; tier: string | null; monthly_payment: number; dti: number } | null = null;
  for (const term of terms)
    for (let step = Math.trunc(Math.floor(Math.min(requested, max_amount) / 500)); step > 0; step--) {
      const amount = step * 500, r = assess({ ...base, amount, term });
      if (amount < min_amount || !r.checks.every((c) => c.passed || c.key === "auto_limit")) continue;
      if (!best || amount > best.amount) best = { amount, term_months: term, apr: r.apr, tier: r.tier, monthly_payment: r.monthly_payment, dti: r.dti };
      break;
    }
  return best;
}

/** Credit policy section 4, each with whether the bank's own records support it. */
export function compensatingFactors(customer: string, base: Base, payment: number) {
  const liquid = sum(all("accounts").filter((a) => a.customer_id === customer && (a.kind === "checking" || a.kind === "savings") && a.status === "open").map((a) => a.balance));
  const residual = base.income - base.debt - payment - base.spend;
  return [
    { key: "reserves", label: "Liquid reserves of 6 payments", ok: liquid >= 6 * payment, detail: `${usd(liquid, 0)} held, ${usd(6 * payment, 0)} needed` },
    { key: "score", label: "Credit score of 720 or higher", ok: base.score >= 720, detail: String(base.score) },
    { key: "residual", label: "Residual income of $2,000 a month", ok: residual >= 2_000,
      detail: `${residual < 0 ? "-" : ""}${usd(Math.abs(residual), 0)} after debts and average spending` },
  ];
}

export function simulate(app: Loan, wantedAmount: number | null, wantedTerm: number | null) {
  const amount = wantedAmount || app.amount, term = wantedTerm || app.term_months, base = inputs(app);
  return { amount, term_months: term, requested: { amount: app.amount, term_months: app.term_months }, income: round(base.income, 2), debt: base.debt,
    spend: base.spend, ...assess({ ...base, amount, term }), stress: stress(base, amount, term), best_offer: bestOffer(base, app.amount) };
}
