// The access token lives in sessionStorage and is cleared when the tab closes.
const TOKEN_KEY = "ledgerline.token";

export const getToken = () => sessionStorage.getItem(TOKEN_KEY);
export function setToken(token: string | null) {
  if (token) sessionStorage.setItem(TOKEN_KEY, token);
  else sessionStorage.removeItem(TOKEN_KEY);
}

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

function detail(body: unknown): string | null {
  const d = (body as { detail?: unknown })?.detail;
  if (typeof d === "string") return d.charAt(0).toUpperCase() + d.slice(1);
  if (Array.isArray(d) && d[0]?.msg) return `${(d[0].loc ?? []).slice(-1)}: ${d[0].msg}`;
  return null;
}

/** The static demo has no server: src/demo answers in the browser. */
async function demo<T>(path: string, init: RequestInit): Promise<T> {
  const { request } = await import("./demo/index.ts");
  try {
    return await request(path, init, getToken()) as T;
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    const { status, detail: reason } = e as { status?: number; detail?: unknown };
    throw new ApiError(status ?? 0, detail({ detail: reason }) ?? "The demo data cannot be loaded");
  }
}

export async function api<T = unknown>(path: string, init: RequestInit = {}): Promise<T> {
  if (__DEMO__) return demo<T>(path, init);
  const headers = new Headers(init.headers);
  const token = getToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (init.body && !(init.body instanceof FormData)) headers.set("Content-Type", "application/json");
  let res: Response;
  try {
    res = await fetch(path, { ...init, headers });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw new ApiError(0, "The server cannot be reached");
  }
  if (res.status === 401 && token) {
    setToken(null);
    window.location.assign("/login");
  }
  if (!res.ok) throw new ApiError(res.status, detail(await res.json().catch(() => null)) ?? `Request failed (${res.status})`);
  return res.json() as Promise<T>;
}

const send = (method: string) => <T,>(path: string, body: unknown = {}, signal?: AbortSignal) =>
  api<T>(path, { method, body: JSON.stringify(body), signal });
export const post = send("POST");
export const put = send("PUT");
export const del = <T,>(path: string) => api<T>(path, { method: "DELETE" });

export type Role = "analyst" | "approver" | "admin" | "auditor";
export interface User { email: string; name: string; role: Role; permissions: string[]; now: string; demo: boolean }

export type Kind = "loan_review" | "vendor_payment" | "aml_triage" | "network_case";
export interface CaseRow {
  kind: Kind; subject_id: string; title: string; amount: number | null; detail: string; status: string; risk: string;
  due: string | null; run_id: string | null; approval_id: string | null; waiting_on: string | null; can_sign: boolean;
  signatures: [number, number] | null;
}
export interface CaseList { rows: CaseRow[]; total: number; counts: Record<string, number>; kinds: Record<string, number>; now: string }
export interface CaseFacts {
  kind: Kind; subject_id: string; title: string; amount: number | null; customer_id: string | null;
  facts: { label: string; value: string }[]; run_id: string | null; previous: string | null; settled: string | null;
}

export interface EvidenceItem { id: string; label: string; value: string; source: string; ref: string | null }
export interface Claim { text: string; evidence: string[]; issues: string[]; code?: string }
export interface Draft { version: number; claims: Claim[]; evidence: EvidenceItem[]; unsupported: number; kind: string; editable: boolean; edited_by: string[] }
export interface Condition {
  key: "callback" | "factor"; label: string; done: boolean; missing?: string | null; phone?: string; by?: string; contact?: string;
  confirmed?: boolean; at?: string; value?: string; options?: { key: string; label: string; ok: boolean; detail: string }[];
}
export interface Stage {
  authority: string; label: string; holders: string[];
  signature: { signer: string; acting_for: string | null; decision: string; comment: string | null; signed_at: string } | null;
}
export interface Approval {
  id: string; run_id: string; action: string; reasons: string[]; amount: number | null; status: string; requested_by: string;
  requested_at: string; decided_by: string | null; decided_at: string | null; comment: string | null; expires_at: string | null;
  conditions: Condition[]; draft: Draft | null; stages: Stage[]; can_sign?: boolean; why_not?: string | null; signing_for?: string | null;
}
export interface Step { ord: number; node: string; label: string; kind: string; status: string; detail: string | null; data: Record<string, any>; duration_ms: number }
export interface Run {
  id: string; workflow: Kind; subject_id: string; title: string; status: string; risk_level: string; summary: string | null;
  created_by: string; created_at: string; updated_at: string; steps: Step[]; approvals: Approval[]; result?: Record<string, any>;
}
export interface Contribution { feature: string; label: string; value: number; contribution: number; text: string }

export interface Network {
  id: string; score: number; moved: number; run_id: string | null; run_status: string | null;
  signals: { key: string; points: number; label: string; detail: string; evidence: string[] }[];
  members: { id: string; name: string; risk_rating: string; customer_since: string; open_alerts: number; held: boolean }[];
  links: { a: string; b: string; kind: string; ref: string; label: string; amount: number; evidence: string[] }[];
  transfers: { id: string; ts: string; from: string; to: string; amount: number }[];
  vendors: { id: string; name: string; customer_id: string }[];
}

/** The network after each event of the last 45 days. `raised` is the first time its score was high enough for a case. */
export interface Replay {
  id: string; from: string; to: string; report_score: number;
  frames: { at: string; events: string[]; score: number; members: number; transfers: number; moved: number; links: string[]; signals: { key: string; label: string; points: number }[] }[];
  raised: { frame: number; at: string; score: number; transfers_after: number; moved_after: number } | null;
}
