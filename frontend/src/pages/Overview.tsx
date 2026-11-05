import { AlertTriangle, BadgeCheck, Banknote, Bot, Gauge, Landmark, ScrollText, Zap } from "lucide-react";
import { Link } from "react-router-dom";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { Approval, Run } from "../api";
import { ErrorNote, PageHeader, RiskBadge, Spinner, Stat, StatusBadge } from "../components/ui";
import { ago, compact, pct, usd, WORKFLOW_LABEL } from "../format";
import { useApi } from "../hooks";

interface Overview {
  kpis: Record<string, number>;
  runs_by_day: { date: string; loan_review: number; vendor_payment: number; aml_triage: number }[];
  outcomes: { workflow: string; outcome: string; count: number }[];
  risk_mix: Record<string, number>;
  alert_score_histogram: { bucket: string; count: number }[];
}

const COLORS = { loan_review: "#6366f1", vendor_payment: "#06b6d4", aml_triage: "#f59e0b" };

export default function Overview() {
  const { data, error } = useApi<Overview>("/api/metrics/overview");
  const approvals = useApi<Approval[]>("/api/approvals");
  const runs = useApi<Run[]>("/api/workflows?limit=8");
  if (error) return <ErrorNote error={error} />;
  if (!data) return <Spinner />;
  const k = data.kpis;

  const outcomeRows = ["loan_review", "vendor_payment", "aml_triage"].map((w) => {
    const row: Record<string, string | number> = { workflow: WORKFLOW_LABEL[w] };
    data.outcomes.filter((o) => o.workflow === w).forEach((o) => (row[o.outcome] = o.count));
    return row;
  });

  return (
    <div className="fade-in">
      <PageHeader title="Operations overview" subtitle="Last 30 days across credit, payables and financial-crime workflows" />

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="Workflow runs" value={k.runs_30d} icon={<Zap className="h-4 w-4" />} hint={`${pct(k.automation_rate, 0)} straight-through, rest reviewed by a human`} />
        <Stat label="Pending approvals" value={k.pending_approvals} icon={<BadgeCheck className="h-4 w-4" />} hint={`Median time to decision ${k.median_decision_minutes} min`} />
        <Stat label="Open fraud alerts" value={k.open_alerts} icon={<AlertTriangle className="h-4 w-4" />} hint="Scored in real time by the fraud model" />
        <Stat label="Audit events" value={compact(k.audit_events)} icon={<ScrollText className="h-4 w-4" />} hint="Hash-chained, tamper-evident" />
        <Stat label="Payments released" value={usd(k.payments_released)} icon={<Banknote className="h-4 w-4" />} hint="After 3-way match and sanctions screening" />
        <Stat label="Loans booked" value={usd(k.loans_booked)} icon={<Landmark className="h-4 w-4" />} hint="Within the Consumer Credit Policy" />
        <Stat label="Questions answered" value={k.questions_answered} icon={<Bot className="h-4 w-4" />} hint={k.questions_answered ? `${pct(k.grounded_rate, 0)} passed citation checks` : "Ask one in Documents & Q&A"} />
        <Stat label="Fraud model PR-AUC" value={k.fraud_pr_auc?.toFixed(2) ?? "-"} icon={<Gauge className="h-4 w-4" />} hint={<Link to="/models" className="text-brand-600 hover:underline">Held-out evaluation vs. rules baseline</Link>} />
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-3">
        <div className="card p-5 lg:col-span-2">
          <h2 className="text-sm font-semibold text-slate-900">Workflow volume</h2>
          <div className="mt-4 h-64">
            <ResponsiveContainer>
              <BarChart data={data.runs_by_day} margin={{ left: -20, right: 8 }} barCategoryGap={3}>
                <CartesianGrid stroke="#f1f5f9" vertical={false} />
                <XAxis dataKey="date" tickFormatter={(d: string) => d.slice(5)} tick={{ fontSize: 11, fill: "#64748b" }} interval={4} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: "#64748b" }} />
                <Tooltip cursor={{ fill: "#f8fafc" }} contentStyle={{ fontSize: 12, borderRadius: 8 }} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                {(Object.keys(COLORS) as (keyof typeof COLORS)[]).map((w, i, all) => (
                  <Bar key={w} dataKey={w} name={WORKFLOW_LABEL[w]} stackId="1" fill={COLORS[w]} radius={i === all.length - 1 ? [3, 3, 0, 0] : 0} />
                ))}
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
        <div className="card p-5">
          <h2 className="text-sm font-semibold text-slate-900">Outcomes</h2>
          <div className="mt-4 h-64">
            <ResponsiveContainer>
              <BarChart data={outcomeRows} layout="vertical" margin={{ left: 10, right: 8 }}>
                <XAxis type="number" hide />
                <YAxis type="category" dataKey="workflow" width={92} tick={{ fontSize: 11, fill: "#475569" }} />
                <Tooltip contentStyle={{ fontSize: 12, borderRadius: 8 }} />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Bar dataKey="approved" stackId="a" fill="#10b981" name="Approved" />
                <Bar dataKey="paid" stackId="a" fill="#06b6d4" name="Paid" />
                <Bar dataKey="sar_filed" stackId="a" fill="#8b5cf6" name="SAR filed" />
                <Bar dataKey="closed" stackId="a" fill="#94a3b8" name="Closed" />
                <Bar dataKey="declined" stackId="a" fill="#f43f5e" name="Declined" />
                <Bar dataKey="rejected" stackId="a" fill="#fb7185" name="Rejected" />
                <Bar dataKey="awaiting_approval" stackId="a" fill="#f59e0b" name="Waiting" />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <div className="card">
          <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3">
            <h2 className="text-sm font-semibold text-slate-900">Waiting for a human</h2>
            <Link to="/approvals" className="text-xs font-medium text-brand-600 hover:underline">Open inbox</Link>
          </div>
          <ul className="divide-y divide-slate-100">
            {(approvals.data ?? []).slice(0, 5).map((a) => (
              <li key={a.id} className="px-5 py-3">
                <Link to={`/workflows/${a.run_id}`} className="block hover:text-brand-700">
                  <div className="flex items-center justify-between gap-3">
                    <span className="truncate text-sm font-medium text-slate-800">{a.action}</span>
                    <RiskBadge risk={a.risk_level} />
                  </div>
                  <div className="mt-0.5 truncate text-xs text-slate-500">{a.reasons[0]} · {ago(a.requested_at)}</div>
                </Link>
              </li>
            ))}
            {approvals.data?.length === 0 && <li className="px-5 py-6 text-sm text-slate-500">Inbox zero.</li>}
          </ul>
        </div>
        <div className="card">
          <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3">
            <h2 className="text-sm font-semibold text-slate-900">Recent runs</h2>
            <Link to="/workflows" className="text-xs font-medium text-brand-600 hover:underline">All workflows</Link>
          </div>
          <ul className="divide-y divide-slate-100">
            {(runs.data ?? []).map((r) => (
              <li key={r.id} className="px-5 py-3">
                <Link to={`/workflows/${r.id}`} className="flex items-center justify-between gap-3 hover:text-brand-700">
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium text-slate-800">{r.title}</div>
                    <div className="text-xs text-slate-500">{WORKFLOW_LABEL[r.workflow]} · {ago(r.created_at)}</div>
                  </div>
                  <StatusBadge status={r.status} />
                </Link>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}
