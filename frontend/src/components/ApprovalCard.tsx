import { Check, ShieldAlert, X } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { post, type Approval } from "../api";
import { useAuth } from "../auth";
import { ago, usd, WORKFLOW_LABEL } from "../format";
import { Badge, RiskBadge, StatusBadge } from "./ui";

export default function ApprovalCard({ approval, onDone, showLink = true }: { approval: Approval; onDone: () => void; showLink?: boolean }) {
  const { user, can } = useAuth();
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const a = approval;
  const ownRequest = a.requested_by === user?.email;
  const roleOk = a.required_role === "admin" ? user?.role === "admin" : can("approvals:decide");
  const canDecide = a.status === "pending" && roleOk && !ownRequest;

  const decide = async (decision: "approved" | "rejected") => {
    setBusy(true);
    setError(null);
    try {
      await post(`/api/approvals/${a.id}/decision`, { decision, comment: comment || null });
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`card overflow-hidden ${a.required_role === "admin" && a.status === "pending" ? "ring-1 ring-rose-200" : ""}`}>
      <div className="flex items-start justify-between gap-4 p-5">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="brand">{WORKFLOW_LABEL[a.workflow]}</Badge>
            <RiskBadge risk={a.risk_level} />
            {a.required_role === "admin" && <Badge tone="red"><ShieldAlert className="h-3 w-3" /> Compliance hold</Badge>}
            {a.status !== "pending" && <StatusBadge status={a.status} />}
          </div>
          <h3 className="mt-2 text-[15px] font-semibold text-slate-900">{a.action}</h3>
          <p className="mt-0.5 text-xs text-slate-500">
            {a.title} · requested by {a.requested_by} {ago(a.requested_at)}
          </p>
        </div>
        {a.amount != null && <div className="shrink-0 text-right"><div className="label">Amount</div><div className="text-lg font-semibold tabular-nums">{usd(a.amount, 2)}</div></div>}
      </div>
      <div className="border-t border-slate-100 bg-slate-50/60 px-5 py-3">
        <div className="label mb-1.5">Why a human is needed</div>
        <ul className="space-y-1">
          {a.reasons.map((r) => (
            <li key={r} className="flex gap-2 text-sm text-slate-700"><span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" />{r}</li>
          ))}
        </ul>
      </div>
      {a.status === "pending" ? (
        <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 px-5 py-3">
          {canDecide ? (
            <>
              <input className="input min-w-48 flex-1" placeholder="Comment (required to reject)" value={comment} onChange={(e) => setComment(e.target.value)} />
              <button className="btn-danger" disabled={busy} onClick={() => decide("rejected")}><X className="h-4 w-4" /> Reject</button>
              <button className="btn-success" disabled={busy} onClick={() => decide("approved")}><Check className="h-4 w-4" /> Approve</button>
            </>
          ) : (
            <span className="text-sm text-slate-500">
              {ownRequest ? "You started this run, so someone else must approve it (segregation of duties)."
                : `Requires the ${a.required_role} role. You are signed in as ${user?.role}.`}
            </span>
          )}
          {showLink && <Link to={`/workflows/${a.run_id}`} className="ml-auto text-xs font-medium text-brand-600 hover:underline">View evidence trail</Link>}
          {error && <p className="w-full text-sm text-rose-600">{error}</p>}
        </div>
      ) : (
        <div className="border-t border-slate-100 px-5 py-3 text-sm text-slate-600">
          {a.status === "approved" ? "Approved" : "Rejected"} by <b>{a.decided_by}</b> {ago(a.decided_at)}
          {a.comment && <>: <i>"{a.comment}"</i></>}
        </div>
      )}
    </div>
  );
}
