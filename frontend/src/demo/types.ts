import type { Claim, Contribution, Condition, Draft, Kind, Role, Step } from "../api.ts";

export interface User { email: string; name: string; role: Role; active: boolean }
export interface Customer {
  id: string; name: string; ssn_last4: string; state: string; credit_score: number; annual_income: number; monthly_debt: number;
  employment_months: number; employer: string; risk_rating: string; pep: boolean; customer_since: string;
  /** A reference per phone or address that another customer also has. */
  shared: { phone?: string; address?: string } | null;
}
export interface Account { id: string; customer_id: string; kind: string; number_last4: string; balance: number; status: string }
export interface Hold { id: number; account_id: string; run_id: string; reason: string; placed_at: string; released_at: string | null }
export interface Transfer { id: string; ts: string; from_customer: string; to_customer: string; amount: number }
export interface Screening { screened_name: string; best_match: { name: string; country: string; program: string } | null; match_score: number; threshold: number; potential_hit: boolean; unreadable: boolean; prohibited_country: string | null; provider: string }
export interface Vendor {
  id: string; name: string; country: string; phone: string; bank_account_last4: string; bank_account_changed_at: string | null;
  callback_verified: boolean; bank_account_id: string | null; sanctions: Screening;
}
export interface PurchaseOrder { id: string; vendor_id: string; amount: number; description: string; goods_received: boolean }
export interface Invoice { id: string; vendor_id: string; po_id: string | null; invoice_number: string; amount: number; invoice_date: string; due_date: string; raw_text: string; status: string }
export interface Loan { id: string; customer_id: string; amount: number; term_months: number; purpose: string; status: string; submitted_at: string }
export interface Txn {
  id: string; customer_id: string; ts: string; amount: number; direction: string; merchant: string; category: string; channel: string;
  country: string; new_device: boolean; nsf: boolean; is_fraud: boolean; fraud_score: number | null;
}
export type RawContribution = Omit<Contribution, "text">;
export interface Alert {
  id: string; transaction_id: string; customer_id: string; score: number; contributions: RawContribution[]; status: string;
  workflow_run_id: string | null; created_at: string;
  transaction: Pick<Txn, "id" | "ts" | "amount" | "merchant" | "category" | "channel" | "country" | "new_device" | "direction">;
}
export interface Grant {
  id: string; user_email: string; authority: string; limit: number | null; parent_id: string | null; reason: string | null;
  starts_at: string; expires_at: string | null; revoked_at: string | null; created_by: string;
}
export interface Assumptions { review_cost: number; false_block_cost: number; reviews_per_day: number; review_catch_rate: number }
export interface Policy {
  version: number; status: string; review_threshold: number; block_threshold: number; min_review_amount: number; assumptions: Assumptions;
  simulation: Record<string, unknown>; note: string | null; proposed_by: string; proposed_at: string; activated_at: string | null;
}
export interface Exclusion { id: string; ref: string; label: string; reason: string; created_by: string; created_at: string; removed_at: string | null }
export interface Payment { id: string; invoice_id: string; amount: number; status: string; scheduled_for: string; reference: string }
export interface Signature {
  stage: number; authority: string; signer: string; acting_for: string | null; decision: string; comment: string | null;
  draft_version: number | null; signed_at: string;
}
export interface Decision { decision: string; by: string; role: string; comment: string | null }
/** What the steps of a run hand to each other, kept while the run waits for a signature. */
export interface State { ctx: Record<string, any>; flags: string[]; blockers: string[]; recommendation: string }
export interface Run {
  id: string; workflow: Kind; subject_id: string; title: string; status: string; risk_level: string; summary: string | null; provider: string;
  created_by: string; created_role: string | null; case_key: string | null; created_at: string; updated_at: string;
  result: Record<string, any>; steps?: (Step & { created_at: string })[]; state?: State | null;
}
export type StoredDraft = Omit<Draft, "claims"> & { claims: Claim[]; bureau?: string };
export interface Approval {
  id: string; run_id: string; action: string; reasons: string[]; required_role: string; amount: number | null; status: string;
  stages: { authority: string }[]; conditions: Condition[]; draft: StoredDraft | null; fingerprint: string | null; expires_at: string | null;
  requested_by: string; requested_at: string; decided_by: string | null; decided_role: string | null; decided_at: string | null;
  comment: string | null; signatures: Signature[];
}
/** `details` is the exact text that was hashed. */
export interface AuditEvent {
  seq: number; ts: string; actor: string; role: string; action: string; resource_type: string; resource_id: string | null;
  outcome: string; details: string; ip: string | null; hash: string;
}
export interface AnswerRow { id: string; question: string; answer: string; citations: unknown[]; grounded: boolean; refused: boolean; asked_by: string; created_at: string }

export interface Tables {
  users: User; customers: Customer; accounts: Account; holds: Hold; vendors: Vendor; purchase_orders: PurchaseOrder; invoices: Invoice;
  loans: Loan; transfers: Transfer; alerts: Alert; transactions: Txn; grants: Grant; policies: Policy; exclusions: Exclusion; payments: Payment;
  runs: Run; approvals: Approval; audit: AuditEvent; answers: AnswerRow;
}
export interface Constants {
  start: string;
  settings: Record<"loan_auto_approve_limit" | "invoice_approval_limit" | "fraud_block_score" | "approval_days" | "sanctions_approval_days", number>;
  permissions: Record<string, Role[]>; titles: Record<Kind, string>; labels: Record<string, string>; max_delegation_days: number; signing_roles: Role[];
  lending: {
    min_amount: number; max_amount: number; terms: number[]; min_score: number; max_dti: number; standard_dti: number; max_nsf: number;
    min_employment: number; income_shocks: number[]; debt_shocks: number[]; reason_codes: Record<string, [string, string]>; tiers: [number, string, number][]; default_apr: number; max_loans: number;
  };
  networks: { hub_size: number; min_transfer_total: number; window_days: number; report_score: number };
  words: Record<string, number>; groups: Record<string, number>; scales: Record<string, number>; months: Record<string, number>;
  features: { names: string[]; labels: Record<string, string>; category_risk: Record<string, number> };
  policy: { defaults: Assumptions; holdout_days: number; review_grid: number[]; block_grid: number[]; curve: number[] };
}
/** The signed-in person. */
export type Principal = Pick<User, "email" | "name" | "role">;
