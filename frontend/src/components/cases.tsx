import { Clock3 } from "lucide-react";
import type { CaseRow } from "../api";
import { due } from "../format";
import { Badge } from "./ui";

export const caseKey = (r: { kind: string; subject_id: string }) => `${r.kind}/${r.subject_id}`;
export const caseUrl = (r: { kind: string; subject_id: string }, search = "") => `/cases/${caseKey(r)}${search}`;

/** Which cases a page shows, from its address. The list and an opened case read it the same way. */
export type View = "open" | "mine" | "done";
export function readFilter(params: URLSearchParams) {
  const wanted = params.get("view") ?? "", view = (["open", "mine", "done"].includes(wanted) ? wanted : "open") as View;
  return { view, kind: params.get("kind") ?? "", q: params.get("q") ?? "" };
}
export const listPath = ({ view, kind, q }: ReturnType<typeof readFilter>) =>
  `/api/cases?${new URLSearchParams({ view, limit: "300", ...(kind && { kind }), ...(q && { q }) })}`;

export function DueBadge({ due: iso }: { due: string | null | undefined }) {
  const d = due(iso);
  if (!d) return null;
  return <Badge tone={d.late ? "bad" : d.soon ? "warn" : "mute"}><Clock3 className="size-3.5" aria-hidden />{d.text}</Badge>;
}
export const signText = (r: CaseRow) => (r.status !== "awaiting_approval" ? undefined : r.can_sign ? "You can sign" : r.waiting_on ? `Needs ${r.waiting_on}` : undefined);
