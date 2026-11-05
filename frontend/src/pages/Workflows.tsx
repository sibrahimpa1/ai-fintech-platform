import { Banknote, Landmark, Play, ShieldAlert } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { post, type Run } from "../api";
import { useAuth } from "../auth";
import { ErrorNote, PageHeader, RiskBadge, Spinner, StatusBadge } from "../components/ui";
import { ago, WORKFLOW_LABEL } from "../format";
import { useApi } from "../hooks";

type Subjects = Record<string, { id: string; label: string }[]>;

const WORKFLOWS = [
  { key: "loan_review", icon: Landmark, title: "Personal loan review", text: "Bureau pull, cash-flow analysis, DTI and policy checks, fraud screen, credit memo. Exceptions and large loans go to an approver." },
  { key: "vendor_payment", icon: Banknote, title: "Vendor invoice payment", text: "LLM field extraction, 3-way match, duplicate check, sanctions screening, bank-change controls, then the payments API." },
  { key: "aml_triage", icon: ShieldAlert, title: "Alert triage (fraud/AML)", text: "Model explanation, customer context, structuring analysis and a drafted SAR narrative. Filing always needs a human." },
];

export default function Workflows() {
  const { can } = useAuth();
  const [filter, setFilter] = useState("");
  const runs = useApi<Run[]>(`/api/workflows?limit=200${filter ? `&workflow=${filter}` : ""}`);
  const subjects = useApi<Subjects>("/api/workflows/subjects");
  const [choice, setChoice] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();

  const start = async (workflow: string) => {
    const subject_id = choice[workflow] ?? subjects.data?.[workflow]?.[0]?.id;
    if (!subject_id) return;
    try {
      const run = await post<Run>("/api/workflows", { workflow, subject_id });
      navigate(`/workflows/${run.id}`);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <div className="fade-in">
      <PageHeader title="Workflows" subtitle="Multi-step agents built with LangGraph. Every tool call, policy check and model call is recorded." />
      <ErrorNote error={error} />
      {can("workflows:start") && (
        <div className="mb-6 grid gap-4 lg:grid-cols-3">
          {WORKFLOWS.map(({ key, icon: Icon, title, text }) => (
            <div key={key} className="card flex flex-col p-5">
              <div className="flex items-center gap-2.5">
                <span className="grid h-8 w-8 place-items-center rounded-lg bg-brand-50 text-brand-600"><Icon className="h-4 w-4" /></span>
                <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
              </div>
              <p className="mt-2 flex-1 text-xs leading-relaxed text-slate-500">{text}</p>
              <div className="mt-4 flex gap-2">
                <select className="input min-w-0 flex-1 text-xs" value={choice[key] ?? ""} onChange={(e) => setChoice({ ...choice, [key]: e.target.value })}>
                  {(subjects.data?.[key] ?? []).map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
                  {subjects.data && !subjects.data[key]?.length && <option>No new cases</option>}
                </select>
                <button className="btn-primary" disabled={!subjects.data?.[key]?.length} onClick={() => start(key)}><Play className="h-3.5 w-3.5" /> Run</button>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="card overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3">
          <h2 className="text-sm font-semibold">Run history</h2>
          <select className="input w-44 py-1.5 text-xs" value={filter} onChange={(e) => setFilter(e.target.value)}>
            <option value="">All workflows</option>
            {WORKFLOWS.map((w) => <option key={w.key} value={w.key}>{WORKFLOW_LABEL[w.key]}</option>)}
          </select>
        </div>
        {!runs.data ? <Spinner /> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs text-slate-500">
                <tr><th className="px-5 py-2 font-medium">Case</th><th className="px-3 py-2 font-medium">Workflow</th><th className="px-3 py-2 font-medium">Status</th><th className="px-3 py-2 font-medium">Risk</th><th className="px-3 py-2 font-medium">Outcome</th><th className="px-5 py-2 text-right font-medium">Started</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {runs.data.map((r) => (
                  <tr key={r.id} className="hover:bg-slate-50">
                    <td className="max-w-md px-5 py-2.5"><Link to={`/workflows/${r.id}`} className="block truncate font-medium text-slate-800 hover:text-brand-700">{r.title}</Link><div className="truncate text-xs text-slate-500">{r.summary}</div></td>
                    <td className="whitespace-nowrap px-3 text-slate-600">{WORKFLOW_LABEL[r.workflow]}</td>
                    <td className="px-3"><StatusBadge status={r.status} /></td>
                    <td className="px-3"><RiskBadge risk={r.risk_level} /></td>
                    <td className="whitespace-nowrap px-3 capitalize text-slate-600">{r.outcome?.replace("_", " ") ?? "-"}</td>
                    <td className="whitespace-nowrap px-5 text-right text-xs text-slate-500">{ago(r.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
