import { useState } from "react";
import type { Approval } from "../api";
import ApprovalCard from "../components/ApprovalCard";
import { Empty, ErrorNote, PageHeader, Spinner } from "../components/ui";
import { useApi } from "../hooks";

export default function Approvals() {
  const [status, setStatus] = useState("pending");
  const { data, error, reload } = useApi<Approval[]>(`/api/approvals?status=${status}`);
  return (
    <div className="fade-in">
      <PageHeader
        title="Approvals inbox"
        subtitle="High-risk actions the agents stopped on. Each one shows the policy reason and links to the full evidence trail."
        actions={
          <div className="flex rounded-lg border border-slate-200 bg-white p-0.5 text-sm">
            {["pending", "approved", "rejected"].map((s) => (
              <button key={s} onClick={() => setStatus(s)} className={`rounded-md px-3 py-1.5 capitalize ${status === s ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-50"}`}>{s}</button>
            ))}
          </div>
        }
      />
      <ErrorNote error={error} />
      {!data ? <Spinner /> : data.length === 0 ? <div className="card"><Empty>Nothing here.</Empty></div> : (
        <div className="grid gap-4 xl:grid-cols-2">
          {data.map((a) => <ApprovalCard key={a.id} approval={a} onDone={reload} />)}
        </div>
      )}
    </div>
  );
}
