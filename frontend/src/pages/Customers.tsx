import { Search } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { Alert } from "../api";
import { Badge, ErrorNote, PageHeader, ScoreBar, Spinner, Stat, StatusBadge } from "../components/ui";
import { usd, when, WORKFLOW_LABEL } from "../format";
import { useApi } from "../hooks";

interface C360 {
  profile: { id: string; name: string; ssn_last4: string; state: string; customer_since: string; credit_score: number; annual_income: number; monthly_debt: number; employment_months: number; employer: string; risk_rating: string; pep: boolean; accounts: { id: string; kind: string; last4: string; balance: number; status: string }[] };
  cashflow: { verified_monthly_income: number; monthly_spend: number; nsf_events: number; transactions: number; top_categories: { category: string; amount: number }[] };
  transactions: { id: string; ts: string; amount: number; direction: string; merchant: string; category: string; channel: string; country: string; fraud_score: number | null }[];
  alerts: Alert[];
  workflows: { id: string; workflow: string; title: string; status: string; created_at: string; summary: string }[];
}

const QUICK = ["C-1009", "C-1002", "C-1004", "C-1020", "C-1033"];

export default function Customers() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [query, setQuery] = useState(id ?? "");
  const { data, error, loading } = useApi<C360>(id ? `/api/customers/${id}` : null);

  return (
    <div className="fade-in">
      <PageHeader title="Customer 360" subtitle="Masked profile, accounts, cash flow, activity, alerts and workflow history. Every view is written to the audit log." />
      <form onSubmit={(e) => { e.preventDefault(); if (query) navigate(`/customers/${query.trim().toUpperCase()}`); }} className="mb-6 flex flex-wrap items-center gap-2">
        <div className="relative w-64"><Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" /><input className="input pl-9" placeholder="Customer ID, e.g. C-1009" value={query} onChange={(e) => setQuery(e.target.value)} /></div>
        <button className="btn-primary">Open</button>
        <span className="ml-2 text-xs text-slate-500">Try:</span>
        {QUICK.map((q) => <Link key={q} to={`/customers/${q}`} className="mono rounded-full border border-slate-200 px-2 py-0.5 text-xs text-slate-600 hover:border-brand-300">{q}</Link>)}
      </form>
      <ErrorNote error={error} />
      {loading && <Spinner />}
      {data && (
        <div className="space-y-6">
          <div className="card flex flex-wrap items-center justify-between gap-4 p-5">
            <div className="flex items-center gap-4">
              <div className="grid h-12 w-12 place-items-center rounded-full bg-brand-600 text-lg font-semibold text-white">{data.profile.name.split(" ").map((p) => p[0]).join("")}</div>
              <div>
                <div className="text-lg font-semibold">{data.profile.name}</div>
                <div className="text-xs text-slate-500"><span className="mono">{data.profile.id}</span> · SSN ***-**-{data.profile.ssn_last4} · {data.profile.state} · customer since {data.profile.customer_since}</div>
              </div>
            </div>
            <div className="flex gap-2"><Badge tone={data.profile.risk_rating === "high" ? "red" : data.profile.risk_rating === "medium" ? "amber" : "green"}>KYC risk: {data.profile.risk_rating}</Badge>{data.profile.pep && <Badge tone="violet">PEP</Badge>}</div>
          </div>
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <Stat label="Credit score" value={data.profile.credit_score} hint={`${data.profile.employer}, ${data.profile.employment_months} months`} />
            <Stat label="Verified income" value={`${usd(data.cashflow.verified_monthly_income)}/mo`} hint={`Stated ${usd(data.profile.annual_income)}/yr`} />
            <Stat label="Spend" value={`${usd(data.cashflow.monthly_spend)}/mo`} hint={`${data.cashflow.transactions} transactions in 90 days`} />
            <Stat label="NSF events (90d)" value={data.cashflow.nsf_events} hint={`Debt obligations ${usd(data.profile.monthly_debt)}/mo`} />
          </div>
          <div className="grid gap-6 lg:grid-cols-3">
            <div className="card p-5">
              <h2 className="text-sm font-semibold">Accounts</h2>
              <ul className="mt-3 divide-y divide-slate-100">
                {data.profile.accounts.map((a) => <li key={a.id} className="flex items-center justify-between py-2 text-sm"><span className="capitalize">{a.kind} <span className="mono text-xs text-slate-400">••{a.last4}</span></span><span className="tabular-nums font-medium">{usd(a.balance, 2)}</span></li>)}
              </ul>
              <h2 className="mt-5 text-sm font-semibold">Top spending (90d)</h2>
              <div className="mt-2 h-40">
                <ResponsiveContainer><BarChart data={data.cashflow.top_categories} layout="vertical" margin={{ left: 0, right: 8 }}><XAxis type="number" hide /><YAxis type="category" dataKey="category" width={90} tick={{ fontSize: 11 }} /><Tooltip formatter={(v: number) => usd(v)} /><Bar dataKey="amount" fill="#6366f1" radius={3} /></BarChart></ResponsiveContainer>
              </div>
            </div>
            <div className="card overflow-hidden lg:col-span-2">
              <h2 className="border-b border-slate-100 px-5 py-3 text-sm font-semibold">Recent activity</h2>
              <div className="max-h-96 overflow-y-auto">
                <table className="w-full text-sm">
                  <tbody className="divide-y divide-slate-100">
                    {data.transactions.slice(0, 60).map((t) => (
                      <tr key={t.id}>
                        <td className="whitespace-nowrap px-5 py-2 text-xs text-slate-500">{when(t.ts)}</td>
                        <td className="px-3"><div className="text-slate-800">{t.merchant}</div><div className="text-xs text-slate-500">{t.category.replace("_", " ")} · {t.channel.replace("_", " ")} · {t.country}</div></td>
                        <td className={`px-3 text-right tabular-nums ${t.direction === "credit" ? "text-emerald-600" : ""}`}>{t.direction === "credit" ? "+" : ""}{usd(Math.abs(t.amount), 2)}</td>
                        <td className="px-5">{t.fraud_score != null && <ScoreBar score={t.fraud_score} />}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
          <div className="grid gap-6 lg:grid-cols-2">
            <div className="card">
              <h2 className="border-b border-slate-100 px-5 py-3 text-sm font-semibold">Alerts ({data.alerts.length})</h2>
              <ul className="divide-y divide-slate-100">{data.alerts.map((a) => <li key={a.id} className="flex items-center justify-between gap-3 px-5 py-2.5 text-sm"><span className="truncate">{usd(a.transaction.amount, 2)} · {a.transaction.merchant}</span><span className="flex items-center gap-3"><ScoreBar score={a.score} /><StatusBadge status={a.status} /></span></li>)}{!data.alerts.length && <li className="px-5 py-4 text-sm text-slate-500">No alerts.</li>}</ul>
            </div>
            <div className="card">
              <h2 className="border-b border-slate-100 px-5 py-3 text-sm font-semibold">Workflow history</h2>
              <ul className="divide-y divide-slate-100">{data.workflows.map((w) => <li key={w.id} className="px-5 py-2.5"><Link to={`/workflows/${w.id}`} className="flex items-center justify-between gap-3 text-sm hover:text-brand-700"><span className="truncate">{WORKFLOW_LABEL[w.workflow]}: {w.title}</span><StatusBadge status={w.status} /></Link></li>)}{!data.workflows.length && <li className="px-5 py-4 text-sm text-slate-500">No workflows.</li>}</ul>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
