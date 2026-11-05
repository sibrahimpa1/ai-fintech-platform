import { Link2, Search, ShieldCheck, ShieldX } from "lucide-react";
import { useState } from "react";
import { api } from "../api";
import { Badge, ErrorNote, JsonBlock, PageHeader, Spinner } from "../components/ui";
import { when } from "../format";
import { useApi } from "../hooks";

interface Event { seq: number; ts: string; actor: string; role: string; action: string; resource_type: string; resource_id: string | null; outcome: string; details: Record<string, unknown>; ip: string | null; prev_hash: string; hash: string }
interface Page { events: Event[]; total: number; actions: { action: string; count: number }[] }
interface Verify { valid: boolean; checked: number; head_hash?: string; broken_at?: number; problem?: string }

const OUTCOME: Record<string, string> = { success: "green", denied: "red", error: "red", refused: "amber" };

export default function AuditLog() {
  const [action, setAction] = useState("");
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const { data, error } = useApi<Page>(`/api/audit?limit=200${action ? `&action=${action}` : ""}${search ? `&q=${encodeURIComponent(search)}` : ""}`);
  const [verify, setVerify] = useState<Verify | null>(null);
  const [open, setOpen] = useState<number | null>(null);

  return (
    <div className="fade-in">
      <PageHeader
        title="Audit log"
        subtitle="Append-only and hash-chained: each event stores the SHA-256 of the previous one, so any edit or deletion breaks the chain."
        actions={<button className="btn-primary" onClick={async () => setVerify(await api<Verify>("/api/audit/verify"))}><ShieldCheck className="h-4 w-4" /> Verify chain</button>}
      />
      {verify && (
        <div className={`mb-4 flex items-center gap-3 rounded-xl border px-4 py-3 text-sm ${verify.valid ? "border-emerald-200 bg-emerald-50 text-emerald-900" : "border-rose-200 bg-rose-50 text-rose-900"}`}>
          {verify.valid ? <ShieldCheck className="h-5 w-5" /> : <ShieldX className="h-5 w-5" />}
          {verify.valid ? <span>Chain intact: {verify.checked} events verified. Head <span className="mono">{verify.head_hash?.slice(0, 16)}...</span></span>
            : <span>Chain broken at event #{verify.broken_at}: {verify.problem}</span>}
        </div>
      )}
      <ErrorNote error={error} />
      <div className="card overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-5 py-3">
          <form onSubmit={(e) => { e.preventDefault(); setSearch(q); }} className="relative w-64"><Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" /><input className="input pl-9 py-1.5" placeholder="Actor, action or resource" value={q} onChange={(e) => setQ(e.target.value)} /></form>
          <select className="input w-56 py-1.5 text-xs" value={action} onChange={(e) => setAction(e.target.value)}>
            <option value="">All actions</option>
            {data?.actions.map((a) => <option key={a.action} value={a.action}>{a.action} ({a.count})</option>)}
          </select>
          <span className="ml-auto text-xs text-slate-500">{data?.total ?? 0} events</span>
        </div>
        {!data ? <Spinner /> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs text-slate-500"><tr><th className="px-5 py-2 font-medium">#</th><th className="px-3 py-2 font-medium">Time</th><th className="px-3 py-2 font-medium">Actor</th><th className="px-3 py-2 font-medium">Action</th><th className="px-3 py-2 font-medium">Resource</th><th className="px-3 py-2 font-medium">Outcome</th><th className="px-5 py-2 font-medium">Hash chain</th></tr></thead>
              <tbody className="divide-y divide-slate-100">
                {data.events.map((e) => (
                  <>
                    <tr key={e.seq} onClick={() => setOpen(open === e.seq ? null : e.seq)} className="cursor-pointer hover:bg-slate-50">
                      <td className="mono px-5 py-2 text-xs text-slate-400">{e.seq}</td>
                      <td className="whitespace-nowrap px-3 text-xs text-slate-500">{when(e.ts)}</td>
                      <td className="px-3"><div className="text-xs font-medium text-slate-800">{e.actor}</div><div className="text-[11px] text-slate-400">{e.role}</div></td>
                      <td className="mono px-3 text-xs text-slate-700">{e.action}</td>
                      <td className="px-3 text-xs text-slate-600">{e.resource_type}{e.resource_id ? <span className="mono text-slate-400"> {e.resource_id}</span> : null}</td>
                      <td className="px-3"><Badge tone={OUTCOME[e.outcome] ?? "slate"}>{e.outcome}</Badge></td>
                      <td className="mono whitespace-nowrap px-5 text-[11px] text-slate-400"><Link2 className="mr-1 inline h-3 w-3" />{e.prev_hash.slice(0, 6)} → {e.hash.slice(0, 6)}</td>
                    </tr>
                    {open === e.seq && <tr key={`${e.seq}-d`}><td colSpan={7} className="bg-slate-50 px-5 py-3"><JsonBlock data={{ details: e.details, ip: e.ip, prev_hash: e.prev_hash, hash: e.hash }} /></td></tr>}
                  </>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
