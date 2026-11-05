import { Activity, Play, Zap } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Bar, BarChart, Cell, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { post, type Alert, type Contribution, type Run } from "../api";
import { useAuth } from "../auth";
import { Badge, ErrorNote, PageHeader, ScoreBar, Spinner, StatusBadge } from "../components/ui";
import { usd, when } from "../format";
import { useApi } from "../hooks";

function Contributions({ items }: { items: Contribution[] }) {
  const data = items.map((c) => ({ name: c.label, value: c.contribution, text: c.text }));
  return (
    <div style={{ height: 40 + data.length * 34 }}>
      <ResponsiveContainer>
        <BarChart data={data} layout="vertical" margin={{ left: 8, right: 24 }}>
          <XAxis type="number" tick={{ fontSize: 11, fill: "#64748b" }} />
          <YAxis type="category" dataKey="name" width={190} tick={{ fontSize: 11, fill: "#334155" }} />
          <ReferenceLine x={0} stroke="#94a3b8" />
          <Tooltip formatter={(v: number) => [v.toFixed(2), "log-odds"]} labelFormatter={(_, p) => p?.[0]?.payload?.text ?? ""} contentStyle={{ fontSize: 12, borderRadius: 8, maxWidth: 320 }} />
          <Bar dataKey="value" radius={3}>
            {data.map((d) => <Cell key={d.name} fill={d.value > 0 ? "#f43f5e" : "#10b981"} />)}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

interface ScoreResult { transaction_id: string; score: number; alert_id: string | null; contributions: Contribution[] }

function Simulator() {
  const [form, setForm] = useState({ account_id: "A-1020-CA", amount: "1899", merchant: "VoltBox Electronics", category: "electronics", channel: "online", country: "RO", new_device: true });
  const [res, setRes] = useState<ScoreResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const set = (k: string, v: string | boolean) => setForm({ ...form, [k]: v });
  const submit = async () => {
    setError(null);
    try {
      setRes(await post<ScoreResult>("/api/transactions", { ...form, amount: Number(form.amount) }));
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <div className="card p-5">
      <div className="flex items-center gap-2"><Zap className="h-4 w-4 text-brand-600" /><h2 className="text-sm font-semibold">Score a transaction in real time</h2></div>
      <p className="mt-1 text-xs text-slate-500">Simulates the card processor webhook: features are computed from the customer's last 30 days, then scored and explained.</p>
      <div className="mt-4 grid grid-cols-2 gap-2 text-xs">
        <label className="col-span-2"><span className="label">Account</span><input className="input mt-1" value={form.account_id} onChange={(e) => set("account_id", e.target.value)} /></label>
        <label><span className="label">Amount</span><input className="input mt-1" value={form.amount} onChange={(e) => set("amount", e.target.value)} /></label>
        <label><span className="label">Country</span><input className="input mt-1" maxLength={2} value={form.country} onChange={(e) => set("country", e.target.value.toUpperCase())} /></label>
        <label className="col-span-2"><span className="label">Merchant</span><input className="input mt-1" value={form.merchant} onChange={(e) => set("merchant", e.target.value)} /></label>
        <label><span className="label">Category</span>
          <select className="input mt-1" value={form.category} onChange={(e) => set("category", e.target.value)}>
            {["groceries", "dining", "shopping", "electronics", "travel", "gift_cards", "crypto", "fuel", "utilities"].map((c) => <option key={c}>{c}</option>)}
          </select>
        </label>
        <label><span className="label">Channel</span>
          <select className="input mt-1" value={form.channel} onChange={(e) => set("channel", e.target.value)}>
            <option value="online">online</option><option value="card_present">card present</option><option value="atm">atm</option>
          </select>
        </label>
        <label className="col-span-2 flex items-center gap-2 text-sm text-slate-700"><input type="checkbox" checked={form.new_device} onChange={(e) => set("new_device", e.target.checked)} /> New device</label>
      </div>
      <button className="btn-primary mt-3 w-full" onClick={submit}><Activity className="h-4 w-4" /> Score</button>
      <ErrorNote error={error} />
      {res && (
        <div className="fade-in mt-4 rounded-lg border border-slate-200 p-3">
          <div className="flex items-center justify-between"><ScoreBar score={res.score} />{res.alert_id ? <Badge tone="red">Alert raised</Badge> : <Badge tone="green">No alert</Badge>}</div>
          <ul className="mt-2 space-y-0.5 text-xs text-slate-600">{res.contributions.slice(0, 4).map((c) => <li key={c.feature}>{c.text}</li>)}</ul>
        </div>
      )}
    </div>
  );
}

export default function Fraud() {
  const { can } = useAuth();
  const [status, setStatus] = useState("open");
  const { data, error } = useApi<Alert[]>(`/api/fraud/alerts?limit=150${status ? `&status=${status}` : ""}`);
  const [selected, setSelected] = useState<Alert | null>(null);
  const navigate = useNavigate();
  useEffect(() => {
    if (data?.length && !selected) setSelected(data.find((a) => a.score >= 0.8) ?? data[0]);
  }, [data, selected]);

  const triage = async (a: Alert) => {
    const run = await post<Run>("/api/workflows", { workflow: "aml_triage", subject_id: a.id });
    navigate(`/workflows/${run.id}`);
  };

  return (
    <div className="fade-in">
      <PageHeader title="Fraud & AML alerts" subtitle="Gradient-boosted model scoring every card transaction, with an exact per-feature explanation for each score." />
      <ErrorNote error={error} />
      <div className="grid gap-6 xl:grid-cols-5">
        <div className="card overflow-hidden xl:col-span-3">
          <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3">
            <h2 className="text-sm font-semibold">Alert queue</h2>
            <select className="input w-36 py-1.5 text-xs" value={status} onChange={(e) => { setStatus(e.target.value); setSelected(null); }}>
              <option value="open">Open</option><option value="in_review">In review</option><option value="sar_filed">SAR filed</option><option value="closed">Closed</option><option value="">All</option>
            </select>
          </div>
          {!data ? <Spinner /> : (
            <div className="max-h-[640px] overflow-y-auto">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-slate-50 text-left text-xs text-slate-500">
                  <tr><th className="px-5 py-2 font-medium">Score</th><th className="px-3 py-2 font-medium">Transaction</th><th className="px-3 py-2 font-medium">Customer</th><th className="px-5 py-2 text-right font-medium">When</th></tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.map((a) => (
                    <tr key={a.id} onClick={() => setSelected(a)} className={`cursor-pointer ${selected?.id === a.id ? "bg-brand-50/60" : "hover:bg-slate-50"}`}>
                      <td className="px-5 py-2.5"><ScoreBar score={a.score} /></td>
                      <td className="px-3"><div className="font-medium text-slate-800">{usd(a.transaction.amount, 2)} · {a.transaction.merchant}</div><div className="text-xs text-slate-500">{a.transaction.category.replace("_", " ")} · {a.transaction.channel.replace("_", " ")} · {a.transaction.country}</div></td>
                      <td className="px-3 text-xs"><Link onClick={(e) => e.stopPropagation()} to={`/customers/${a.customer_id}`} className="mono text-brand-700 hover:underline">{a.customer_id}</Link></td>
                      <td className="whitespace-nowrap px-5 text-right text-xs text-slate-500">{when(a.created_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
        <div className="space-y-6 xl:col-span-2">
          {selected && (
            <div className="card fade-in p-5">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="label">Alert {selected.id}</div>
                  <div className="mt-1 text-lg font-semibold">{usd(selected.transaction.amount, 2)} at {selected.transaction.merchant}</div>
                  <div className="text-xs text-slate-500">{when(selected.transaction.ts)} · {selected.transaction.country} · {selected.transaction.new_device ? "new device" : "known device"}</div>
                </div>
                <StatusBadge status={selected.status} />
              </div>
              <div className="mt-3"><ScoreBar score={selected.score} /></div>
              <h3 className="mt-5 text-xs font-semibold uppercase tracking-wide text-slate-500">Why the model flagged it</h3>
              <p className="text-[11px] text-slate-400">Red raises risk, green lowers it (log-odds). Contributions add up exactly to the score.</p>
              <Contributions items={selected.contributions} />
              <ul className="mt-2 space-y-1 text-xs text-slate-600">{selected.contributions.map((c) => <li key={c.feature}>• {c.text}</li>)}</ul>
              <div className="mt-4 flex gap-2">
                {selected.workflow_run_id ? <Link className="btn-ghost" to={`/workflows/${selected.workflow_run_id}`}>Open triage run</Link>
                  : can("workflows:start") && selected.status === "open" && <button className="btn-primary" onClick={() => triage(selected)}><Play className="h-3.5 w-3.5" /> Start triage agent</button>}
                <Link className="btn-ghost" to={`/customers/${selected.customer_id}`}>Customer 360</Link>
              </div>
            </div>
          )}
          {can("workflows:start") && <Simulator />}
        </div>
      </div>
    </div>
  );
}
