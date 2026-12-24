import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import type { Contribution } from "../api";
import { Drivers } from "../components/CaseFile";
import { Empty, ErrorNote, Facts, Loading, Section, Status } from "../components/ui";
import { day, KIND, names, usd, when } from "../format";
import { useApi, useDebounced } from "../hooks";

interface Row { id: string; name: string; state: string; risk_rating: string; customer_since: string; open_alerts: number }
interface Profile {
  profile: { id: string; name: string; ssn_last4: string; state: string; customer_since: string; credit_score: number; annual_income: number; monthly_debt: number; employer: string; employment_months: number; risk_rating: string;
    accounts: { id: string; kind: string; last4: string; balance: number }[] };
  cashflow: { verified_monthly_income: number; monthly_spend: number; nsf_events: number };
  network: { id: string; score: number; members: number } | null;
  holds: { id: number; account_id: string }[];
  transactions: { id: string; ts: string; amount: number; direction: string; merchant: string; channel: string; country: string; fraud_score: number | null }[];
  alerts: { id: string; score: number; status: string; created_at: string; contributions: Contribution[]; transaction: { merchant: string; amount: number } }[];
  workflows: { id: string; workflow: string; subject_id: string; title: string; status: string; summary: string | null; created_at: string }[];
}

export default function Customers() {
  const { id } = useParams();
  const [q, setQ] = useState("");
  const term = useDebounced(q, 200);
  const { data, stale, error, reload } = useApi<Row[]>(`/api/customers?limit=100&q=${encodeURIComponent(term)}`);
  const rows = data ?? stale;
  return (
    <div className="flex h-full">
      <section aria-label="Customers" className={`flex w-full flex-col night lg:w-[300px] lg:shrink-0 ${id ? "max-lg:hidden" : ""}`}>
        <div className="p-3"><h1 className="sr-only">Customers</h1><input type="search" className="field" placeholder="Name or id" aria-label="Search customers" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <ErrorNote error={error} retry={reload} />
        <ul className="bands min-h-0 flex-1 overflow-y-auto">
          {!rows && !error && <Loading lines={12} />}
          {rows?.length === 0 && <Empty>No customer matches</Empty>}
          {rows?.map((c) => (
            <li key={c.id} className=""><Link to={`/customers/${c.id}`} aria-current={c.id === id ? "true" : undefined} className={`flex justify-between gap-3 px-3 py-2 -outline-offset-2 ${c.id === id ? "marked" : "hover:bg-sheet"}`}>
              <span className="min-w-0 truncate"><span className="font-medium">{c.name}</span><span className="block font-mono text-sm text-mute">{c.id}</span></span>
              {c.open_alerts > 0 && <span className="shrink-0 text-sm text-warn">{c.open_alerts} {c.open_alerts === 1 ? "alert" : "alerts"}</span>}</Link></li>
          ))}
        </ul>
      </section>
      <div className={`min-w-0 flex-1 overflow-y-auto ${id ? "" : "max-lg:hidden"}`}>{id ? <Detail key={id} id={id} /> : <Empty>Select a customer</Empty>}</div>
    </div>
  );
}

function Detail({ id }: { id: string }) {
  const { data, error, reload } = useApi<Profile>(`/api/customers/${id}`);
  const [scored, setScored] = useState(false);
  if (error) return <div className="p-4"><ErrorNote error={error} retry={reload} /></div>;
  if (!data) return <Loading />;
  const p = data.profile, held = new Set(data.holds.map((h) => h.account_id));
  const txns = scored ? data.transactions.filter((t) => (t.fraud_score ?? 0) >= 0.1) : data.transactions;
  return (
    <article className="mx-auto max-w-5xl px-4 py-4 lg:px-6">
      <Link to="/customers" className="link mb-3 inline-flex min-h-8 items-center lg:hidden">All customers</Link>
      <header className="mb-5"><h2 className="text-xl">{p.name}</h2><p className="text-mute"><span className="font-mono text-sm">{p.id}</span>, {p.state}, customer since {p.customer_since}</p></header>
      <Section title="Profile" aside={data.network && <Link className="link" to={`/networks/${data.network.id}`}>{data.network.members} linked customers, score {data.network.score}</Link>}>
        <Facts items={[
          { label: "Risk rating", value: <span className="capitalize">{p.risk_rating}</span> }, { label: "Credit score", value: p.credit_score }, { label: "SSN", value: `ends ${p.ssn_last4}` },
          { label: "Stated income", value: `${usd(p.annual_income)} a year` }, { label: "Verified income", value: `${usd(data.cashflow.verified_monthly_income)} a month` }, { label: "Spending", value: `${usd(data.cashflow.monthly_spend)} a month` },
          { label: "Debt payments", value: `${usd(p.monthly_debt)} a month` }, { label: "Employer", value: `${p.employer}, ${p.employment_months} months` }, { label: "NSF events, 90 days", value: data.cashflow.nsf_events },
        ]} />
      </Section>
      <Section title="Accounts">
        <table className="w-full max-w-xl"><tbody>{p.accounts.map((a) => (
          <tr key={a.id}><td className="cell capitalize">{a.kind}</td><td className="cell">ends {a.last4}</td><td className="cell text-sm font-medium text-bad">{held.has(a.id) && "On hold"}</td><td className="cell text-right">{usd(a.balance, 2)}</td></tr>
        ))}</tbody></table>
      </Section>
      {data.workflows.length > 0 && <Section title="Cases"><ul className="bands">{data.workflows.map((w) => (
        <li key={w.id} className="px-2 py-2"><div className="flex justify-between gap-3"><Link className="link min-w-0 truncate" to={`/cases/${w.workflow}/${w.subject_id}`}>{KIND[w.workflow]}: {w.title}</Link><Status value={w.status} /></div>{w.summary && <p className="text-sm text-mute">{names(w.summary)}</p>}</li>
      ))}</ul></Section>}
      {data.alerts.length > 0 && <Section title="Alerts"><ul className="bands">{data.alerts.map((a) => (
        <li key={a.id} className=""><details><summary className="flex list-none justify-between gap-3 px-2 py-2 hover:bg-rule [&::-webkit-details-marker]:hidden"><span className="min-w-0 truncate">{a.transaction.merchant}, {usd(a.transaction.amount, 2)}</span><span className="shrink-0 text-mute">{day(a.created_at)}<span className="ml-4 inline-block w-8 text-right font-medium text-ink">{a.score.toFixed(2)}</span></span></summary>
          <div className="px-2 pb-4"><Drivers items={a.contributions} /><Link className="link mt-3 inline-block" to={`/cases/aml_triage/${a.id}`}>Open case</Link></div></details></li>
      ))}</ul></Section>}
      <Section title="Transactions" aside={<label className="flex items-center gap-2"><input type="checkbox" checked={scored} onChange={(e) => setScored(e.target.checked)} />Score 0.10 and above</label>}>
        <div tabIndex={0} role="region" aria-label="Transactions" className="max-h-[480px] overflow-auto"><table className="w-full"><thead className="sticky top-0 bg-page"><tr><th>Date</th><th>Merchant</th><th className="max-sm:hidden">Channel</th><th className="!text-right">Amount</th><th className="!text-right">Score</th></tr></thead>
          <tbody>{txns.map((t) => (
            <tr key={t.id}><td className="cell whitespace-nowrap">{when(t.ts)}</td><td className="cell">{t.merchant}{t.country !== "US" && `, ${t.country}`}</td><td className="cell max-sm:hidden">{/^(ach|atm)$/.test(t.channel) ? t.channel.toUpperCase() : t.channel.replace("_", " ").replace(/^./, (c) => c.toUpperCase())}</td>
              <td className="cell text-right">{t.direction === "credit" ? "+" : ""}{usd(Math.abs(t.amount), 2)}</td><td className={`cell text-right ${(t.fraud_score ?? 0) >= 0.3 ? "font-medium text-bad" : ""}`}>{t.fraud_score == null || t.fraud_score < 0.01 ? "" : t.fraud_score.toFixed(2)}</td></tr>
          ))}</tbody></table>{!txns.length && <Empty>No transactions</Empty>}</div>
      </Section>
    </article>
  );
}
