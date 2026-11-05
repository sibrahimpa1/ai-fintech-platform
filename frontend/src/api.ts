// Typed API client. The access token lives in sessionStorage (cleared when the tab closes).
const TOKEN_KEY = "ledgerline.token";

export function getToken(): string | null {
  return sessionStorage.getItem(TOKEN_KEY);
}
export function setToken(token: string | null) {
  if (token) sessionStorage.setItem(TOKEN_KEY, token);
  else sessionStorage.removeItem(TOKEN_KEY);
}

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export async function api<T = unknown>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  const token = getToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (init.body && !(init.body instanceof FormData)) headers.set("Content-Type", "application/json");
  const res = await fetch(path, { ...init, headers });
  if (res.status === 401 && token) {
    setToken(null);
    window.location.assign("/login");
  }
  if (!res.ok) {
    let msg = res.statusText;
    try {
      const body = await res.json();
      msg = typeof body.detail === "string" ? body.detail : JSON.stringify(body.detail);
    } catch {
      /* not JSON */
    }
    throw new ApiError(res.status, msg);
  }
  return res.json() as Promise<T>;
}

export const post = <T,>(path: string, body: unknown) => api<T>(path, { method: "POST", body: JSON.stringify(body) });

// ---- types shared by pages
export type Role = "analyst" | "approver" | "admin" | "auditor";
export interface User { email: string; name: string; role: Role; permissions?: string[] }

export interface Citation {
  n: number; chunk_id: string; document_id: string; document_title: string; section: string;
  page: number | null; text: string; score: number;
}
export interface AnswerSentence { text: string; citations: number[]; supported: boolean; issues: string[] }
export interface Answer {
  id: string | null; question: string; answer: string; sentences: AnswerSentence[]; citations: Citation[];
  refused: boolean; grounded: boolean; support_score: number; provider: string; latency_ms: number;
  retrieval: Citation[];
}

export interface Approval {
  id: string; run_id: string; action: string; reasons: string[]; required_role: Role; amount: number | null;
  status: string; requested_by: string; requested_at: string; decided_by: string | null; decided_at: string | null;
  comment: string | null; workflow: string; title: string; risk_level: string;
}
export interface Step {
  ord: number; node: string; label: string; kind: string; status: string; detail: string | null;
  data: Record<string, unknown>; duration_ms: number; created_at: string;
}
export interface Run {
  id: string; workflow: string; workflow_title: string; subject_id: string; title: string; status: string;
  risk_level: string; summary: string | null; provider: string; created_by: string; created_at: string;
  updated_at: string; outcome: string | null; steps?: Step[]; approvals?: Approval[];
  result?: Record<string, unknown>;
}
export interface Contribution { feature: string; label: string; value: number; contribution: number; text: string }
export interface Alert {
  id: string; score: number; status: string; customer_id: string; workflow_run_id: string | null; created_at: string;
  contributions: Contribution[];
  transaction: { id: string; ts: string; amount: number; merchant: string; category: string; channel: string;
    country: string; new_device: boolean; direction: string };
}
