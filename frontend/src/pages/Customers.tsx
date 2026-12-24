import { ArrowLeft, ArrowRight, Briefcase, ChevronDown, ChevronRight, CreditCard, Landmark, PiggyBank, Search, ShieldAlert, TrendingUp, UserRound, Users, Wallet, Waypoints } from "lucide-react";
import { useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import type { Contribution } from "../api";
import { Drivers } from "../components/CaseFile";
import { AreaChart, Legend } from "../components/charts";
import { Badge, Empty, ErrorNote, Facts, initials, KIND_ICON, Loading, PageHead, Section, Status, Tabs, type Tone } from "../components/ui";
import { compact, day, KIND, names, parse, usd, when } from "../format";
import { useApi, useDebounced } from "../hooks";

interface Row { id: string; name: string; state: string; risk_rating: string; customer_since: string; open_alerts: number }
interface Txn { id: string; ts: string; amount: number; direction: string; merchant: string; channel: string; country: string; fraud_score: number | null }
interface Account { id: string; kind: string; last4: string; balance: number }
interface Profile {
  profile: { id: string; name: string; ssn_last4: string; state: string; customer_since: string; credit_score: number; annual_income: number; monthly_debt: number; employer: string; employment_months: number; risk_rating: string; accounts: Account[] };
  cashflow: { verified_monthly_income: number; monthly_spend: number; nsf_events: number };
  network: { id: string; score: number; members: number } | null;
  holds: { id: number; account_id: string }[];
  transactions: Txn[];
  alerts: { id: string; score: number; status: string; created_at: string; contributions: Contribution[]; transaction: { merchant: string; amount: number } }[];
  workflows: { id: string; workflow: string; subject_id: string; title: string; status: string; summary: string | null; created_at: string }[];
}
const RISK: Record<string, Tone> = { low: "good", medium: "warn", high: "bad" };
const risk = (r: string) => <Badge tone={RISK[r] ?? "mute"}>{r[0].toUpperCase() + r.slice(1)} risk</Badge>;

export default function Customers() {
  const { id } = useParams();
  return id ? <Detail key={id} id={id} /> : <List />;
}

function List() {
  const [q, setQ] = useState("");
  const term = useDebounced(q, 200);
  const { data, stale, error, reload } = useApi<Row[]>(`/api/customers?limit=100&q=${encodeURIComponent(term)}`);
  const rows = data ?? stale;
  return (
    <div className="grid gap-5">
      <PageHead title="Customers">
        <label className="relative w-72 max-w-full"><Search className="absolute top-2.5 left-3 size-4.5 text-mute" aria-hidden /><input type="search" className="field pl-10" placeholder="Name or id" aria-label="Search customers" value={q} onChange={(e) => setQ(e.target.value)} /></label>
      </PageHead>
      {error && <ErrorNote error={error} retry={reload} />}
      {!rows && !error && <Loading lines={10} />}
      {rows?.length === 0 && <div className="card"><Empty icon={Users}>No customer matches</Empty></div>}
      <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {rows?.map((c) => (
          <li key={c.id}><Link to={`/customers/${c.id}`} className="card flex items-center gap-3.5 p-4! transition hover:-translate-y-0.5 hover:border-accent/40">
            <span className="avatar size-11 text-sm">{initials(c.name)}</span>
            <span className="min-w-0 flex-1"><span className="block truncate font-medium">{c.name}</span><span className="block text-xs text-mute">{c.id}, {c.state}, since {c.customer_since.slice(0, 4)}</span></span>
            {c.open_alerts > 0 ? <Badge tone="warn">{c.open_alerts} {c.open_alerts === 1 ? "alert" : "alerts"}</Badge> : c.risk_rating !== "low" ? risk(c.risk_rating) : <ChevronRight className="size-4 text-mute" aria-hidden />}
          </Link></li>
        ))}
      </ul>
    </div>
  );
}

const LOOK: Record<string, [string, typeof Wallet, string]> = {
  checking: ["Checking", Wallet, "bg-[radial-gradient(90%_90%_at_100%_0,rgb(16_185_129/0.35),transparent_60%),linear-gradient(145deg,#035a42,#047857)] text-white"],
  savings: ["Savings", PiggyBank, "bg-[radial-gradient(90%_90%_at_100%_0,rgb(16_185_129/0.3),transparent_60%),linear-gradient(145deg,#06281f,#0a3a34)] text-white"],
  card: ["Card", CreditCard, "bg-[radial-gradient(90%_90%_at_100%_0,rgb(148_163_184/0.3),transparent_60%),linear-gradient(145deg,#1c2a25,#33443d)] text-white"],
  loan: ["Loan", Landmark, "border border-line bg-[radial-gradient(90%_90%_at_100%_0,rgb(16_185_129/0.16),transparent_60%)] bg-card"],
};
function AccountCard({ account: a, held, name }: { account: Account; held: boolean; name: string }) {
  const [text, Icon, look] = LOOK[a.kind] ?? LOOK.loan;
  return (
    <li className={`relative flex min-h-44 w-72 shrink-0 flex-col overflow-hidden rounded-card p-5 shadow-[0_18px_36px_-22px_rgb(6_40_31/0.6)] sm:w-auto ${look}`}>
      <svg aria-hidden viewBox="0 0 200 120" className="absolute -right-6 -bottom-8 w-52 opacity-15" fill="none" stroke="currentColor"><circle cx="140" cy="90" r="30" /><circle cx="140" cy="90" r="52" /><circle cx="140" cy="90" r="74" /></svg>
      <div className="flex items-center justify-between"><span className="flex items-center gap-2 font-medium"><Icon className="size-4.5" aria-hidden />{text}</span>{held && <Badge tone="bad">On hold</Badge>}</div>
      <div className="mt-auto text-2xl font-semibold tracking-tight">{usd(a.balance, 2)}</div>
      <div className="mt-2 flex justify-between text-sm opacity-90"><span className="truncate">{name}</span><span className="tracking-wider"><span aria-hidden>•••• </span><span className="sr-only">ends </span>{a.last4}</span></div>
    </li>
  );
}

/** Money in and out per two periods, the usual pay period, from the oldest full one on. */
function byPeriod(transactions: Txn[]) {
  if (!transactions.length) return null;
  const SPAN = 14 * 86_400_000, at = (t: Txn) => parse(t.ts).getTime(), end = at(transactions[0]), n = Math.floor((end - at(transactions.at(-1)!)) / SPAN);
  if (n < 2) return null;
  const periods = Array.from({ length: n }, (_, i) => ({ label: day(new Date(end - (n - 1 - i) * SPAN).toISOString()), in: 0, out: 0 }));
  for (const t of transactions) {
    const w = periods[n - 1 - Math.floor((end - at(t)) / SPAN)];
    if (w) w[t.direction === "credit" ? "in" : "out"] += Math.abs(t.amount);
  }
  return periods;
}

type Tab = "transactions" | "alerts" | "cases" | "profile";
function Detail({ id }: { id: string }) {
  const { data, error, reload } = useApi<Profile>(`/api/customers/${id}`);
  const [tab, setTab] = useState<Tab>("transactions");
  const periods = useMemo(() => data && byPeriod(data.transactions), [data]);
  const back = <div><Link to="/customers" className="btn btn-sm"><ArrowLeft className="size-4" aria-hidden />Customers</Link></div>;
  if (error) return <div className="grid gap-5"><h1 className="sr-only">Customer</h1>{back}<ErrorNote error={error} retry={reload} /></div>;
  if (!data) return <div className="grid gap-5">{back}<Loading lines={9} /></div>;
  const p = data.profile, held = new Set(data.holds.map((h) => h.account_id));
  return (
    <article className="grid gap-5">
      {back}
      <header className="flex flex-wrap items-center gap-4">
        <span className="coin size-14 text-lg font-semibold">{initials(p.name)}</span>
        <div className="min-w-0 flex-1 basis-56"><h1 className="break-words">{p.name}</h1><div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-mute">{p.id}, {p.state}, since {p.customer_since} {risk(p.risk_rating)}</div></div>
        {data.network && <Link className="btn" to={`/networks/${data.network.id}`}><Waypoints className="size-4 text-accent" aria-hidden />{data.network.members} linked, score {data.network.score}<ArrowRight className="size-4" aria-hidden /></Link>}
      </header>
      <ul aria-label="Accounts" tabIndex={0} className="-mx-4 flex gap-4 overflow-x-auto px-4 pb-2 [scrollbar-width:none] sm:mx-0 sm:grid sm:grid-cols-[repeat(auto-fit,minmax(205px,1fr))] sm:px-0 sm:pb-0">{p.accounts.map((a) => <AccountCard key={a.id} account={a} held={held.has(a.id)} name={p.name} />)}</ul>
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_320px]">
        <Section title="Cash flow" icon={TrendingUp} aside={<Legend items={[["Money in", "var(--color-accent)"], ["Money out", "#64748b"]]} />}>
          {periods ? <AreaChart label="Money in and out per two periods" height={240} labels={periods.map((w) => w.label)} format={(n) => usd(n)} axis={compact}
            series={[{ name: "Money in", values: periods.map((w) => w.in), look: "area" }, { name: "Money out", values: periods.map((w) => w.out), look: "line" }]} /> : <Empty icon={TrendingUp}>Not enough history</Empty>}
        </Section>
        <section className="card grid content-between gap-4" aria-label="Capacity">
          {([["Verified income", `${usd(data.cashflow.verified_monthly_income)}`, "a month"], ["Spending", usd(data.cashflow.monthly_spend), "a month"], ["Credit score", String(p.credit_score), ""], ["NSF events", String(data.cashflow.nsf_events), "in 90 days"]] as const).map(([t, v, unit]) =>
            <div key={t} className="flex items-baseline justify-between gap-3 border-b border-line pb-3 last:border-0 last:pb-0"><span className="text-sm text-mute">{t}</span><span className="text-xl font-semibold tracking-tight">{v}{unit && <span className="ml-1.5 text-xs font-normal tracking-normal text-mute">{unit}</span>}</span></div>)}
        </section>
      </div>
      <div><Tabs<Tab> label="Section" value={tab} onChange={setTab} items={[["transactions", "Transactions"], ["alerts", "Alerts", data.alerts.length], ["cases", "Cases", data.workflows.length], ["profile", "Profile"]]} /></div>
      {tab === "transactions" && <Transactions rows={data.transactions} />}
      {tab === "alerts" && (
        <Section flush title="Alerts" icon={ShieldAlert}>{!data.alerts.length ? <Empty icon={ShieldAlert}>No alerts</Empty> : <ul className="rows">{data.alerts.map((a) => (
          <li key={a.id}><details className="group"><summary className="flex items-center gap-4 px-6 py-3.5 transition hover:bg-well">
            <Badge tone={a.score >= 0.8 ? "bad" : "warn"}>{a.score.toFixed(2)}</Badge><span className="min-w-0 flex-1 truncate font-medium">{a.transaction.merchant}</span><span className="font-medium">{usd(a.transaction.amount, 2)}</span><span className="text-sm text-mute max-sm:hidden">{day(a.created_at)}</span><ChevronDown className="size-4 text-mute transition group-open:rotate-180" aria-hidden /></summary>
            <div className="grid gap-4 px-6 pt-1 pb-5"><Drivers items={a.contributions} /><div><Link className="btn btn-sm" to={`/cases/aml_triage/${a.id}`}>Open case<ArrowRight className="size-4" aria-hidden /></Link></div></div></details></li>
        ))}</ul>}</Section>
      )}
      {tab === "cases" && (
        <Section flush title="Cases" icon={Briefcase}>{!data.workflows.length ? <Empty icon={Briefcase}>No cases</Empty> : <ul className="rows">{data.workflows.map((w) => {
          const Icon = KIND_ICON[w.workflow];
          return (
            <li key={w.id}><Link to={`/cases/${w.workflow}/${w.subject_id}`} className="flex items-center gap-3.5 px-6 py-3.5 transition hover:bg-well -outline-offset-2"><span className="grid size-10 shrink-0 place-items-center rounded-xl bg-soft text-accent"><Icon className="size-4.5" aria-hidden /></span>
              <span className="min-w-0 flex-1"><span className="block truncate font-medium">{KIND[w.workflow]}: {w.title}</span>{w.summary && <span className="block text-xs text-mute">{names(w.summary)}</span>}</span><Status value={w.status} /></Link></li>
          );
        })}</ul>}</Section>
      )}
      {tab === "profile" && (
        <Section title="Profile" icon={UserRound}><Facts items={[
          { label: "SSN", value: `ends ${p.ssn_last4}` }, { label: "Stated income", value: `${usd(p.annual_income)} a year` }, { label: "Debt payments", value: `${usd(p.monthly_debt)} a month` },
          { label: "Employer", value: p.employer }, { label: "Employed for", value: `${p.employment_months} months` }, { label: "Customer since", value: p.customer_since },
        ]} /></Section>
      )}
    </article>
  );
}

const channel = (c: string) => (/^(ach|atm)$/.test(c) ? c.toUpperCase() : c.replace("_", " ").replace(/^./, (x) => x.toUpperCase()));
function Transactions({ rows }: { rows: Txn[] }) {
  const [scored, setScored] = useState(false);
  const shown = scored ? rows.filter((t) => (t.fraud_score ?? 0) >= 0.1) : rows;
  return (
    <Section flush title="Transactions" icon={Wallet} aside={<label className="flex items-center gap-2.5 text-sm"><input type="checkbox" checked={scored} onChange={(e) => setScored(e.target.checked)} />Score 0.10 and above</label>}>
      {!shown.length ? <Empty icon={Wallet}>No transactions</Empty> : (
        <div tabIndex={0} role="region" aria-label="Transactions" className="max-h-[560px] overflow-auto -outline-offset-2"><table className="table"><thead className="sticky top-0 z-10 bg-card"><tr><th>Merchant</th><th className="max-sm:hidden">Channel</th><th className="r">Score</th><th className="r">Amount</th></tr></thead>
          <tbody>{shown.map((t) => (
            <tr key={t.id}><td><span className="font-medium">{t.merchant}</span><span className="block text-xs text-mute">{when(t.ts)}{t.country !== "US" && `, ${t.country}`}</span></td><td className="text-mute max-sm:hidden">{channel(t.channel)}</td>
              <td className="r">{t.fraud_score != null && t.fraud_score >= 0.01 && <Badge tone={t.fraud_score >= 0.8 ? "bad" : t.fraud_score >= 0.3 ? "warn" : "mute"}>{t.fraud_score.toFixed(2)}</Badge>}</td>
              <td className={`r font-medium whitespace-nowrap ${t.direction === "credit" ? "text-good" : ""}`}>{t.direction === "credit" ? "+" : ""}{usd(Math.abs(t.amount), 2)}</td></tr>
          ))}</tbody></table></div>
      )}
    </Section>
  );
}
