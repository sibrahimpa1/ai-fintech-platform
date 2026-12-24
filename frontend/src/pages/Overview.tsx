import { ArrowRight, ArrowUpRight, ChartColumn, CreditCard, Landmark, ListChecks, PiggyBank, PenLine, Wallet, type LucideIcon } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import type { CaseList, CaseRow } from "../api";
import { AreaChart, Legend, type Series } from "../components/charts";
import { DueBadge, caseUrl, signText } from "../components/cases";
import { Badge, Empty, ErrorNote, KIND_ICON, Loading, PageHead, Ring, Section, Status } from "../components/ui";
import { compact, day, KIND, money, now, num, pct, usd } from "../format";
import { useApi } from "../hooks";

type Flow = "money_out" | "money_in" | "payments" | "loans";
interface Data {
  kpis: Record<string, number>; cash_flow: ({ date: string } & Record<Flow, number>)[]; accounts: { kind: string; count: number; balance: number }[];
  runs_by_day: ({ date: string } & Record<string, number | string>)[]; outcomes: { workflow: string; outcome: string; count: number }[];
}
const FLOW: [Flow, string][] = [["money_out", "Customer spending"], ["money_in", "Deposits"], ["payments", "Invoices paid"], ["loans", "Loans booked"]];
export const ACCOUNT: Record<string, [string, LucideIcon]> = { checking: ["Checking", Wallet], savings: ["Savings", PiggyBank], card: ["Cards", CreditCard], loan: ["Loans", Landmark] };

export default function Overview() {
  const { data, error, reload } = useApi<Data>("/api/metrics/overview");
  const open = useApi<CaseList>("/api/cases?view=open&limit=7"), mine = useApi<CaseList>("/api/cases?view=mine&limit=50");
  const date = now().toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" });
  return (
    <div className="grid gap-5">
      <PageHead title="Overview" note={date}><Link className="btn btn-primary" to="/cases">Open cases<ArrowRight className="size-4" aria-hidden /></Link></PageHead>
      {error && <ErrorNote error={error} retry={reload} />}
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_340px]">
        {data ? <CashFlow data={data} /> : !error && <Loading lines={9} />}
        <div className="grid content-start gap-5 max-xl:md:grid-cols-2 xl:grid-rows-[1fr_auto]">
          <Next rows={mine.data?.rows} />
          {data && (
            <section className="card flex items-center gap-4">
              <Ring value={data.kpis.automation_rate} text={pct(data.kpis.automation_rate, 0)} size={72} />
              <div><h2 className="text-base">Closed without a person</h2><p className="mt-0.5 text-sm text-mute">{num(data.kpis.runs_30d)} cases in 30 days</p></div>
            </section>
          )}
        </div>
      </div>
      {data && (
        <section aria-label="Accounts" className="grid grid-cols-2 gap-5 max-sm:gap-3 xl:grid-cols-4">
          {["checking", "savings", "card", "loan"].flatMap((kind) => data.accounts.filter((a) => a.kind === kind)).map((a) => {
            const [name, Icon] = ACCOUNT[a.kind];
            return (
              <div key={a.kind} className="card relative overflow-hidden bg-[radial-gradient(9rem_7rem_at_100%_0,rgb(16_185_129/0.14),transparent_70%)] p-5!">
                <div className="flex items-center justify-between gap-2"><span className="grid size-9 place-items-center rounded-xl bg-soft text-accent"><Icon className="size-4.5" aria-hidden /></span><Badge>{num(a.count)}</Badge></div>
                <div className="mt-4 text-sm text-mute">{name}</div>
                <div className="text-2xl font-semibold tracking-tight max-sm:text-xl">{compact(Math.abs(a.balance))}</div>
                <div className="text-xs text-mute">{a.balance < 0 ? "Owed to the bank" : "On deposit"}</div>
              </div>
            );
          })}
        </section>
      )}
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Section flush title="Needs a person" icon={ListChecks} aside={<Link className="link text-sm" to="/cases">All {open.data?.counts.open ?? ""}</Link>}>
          {open.error ? <div className="p-5"><ErrorNote error={open.error} retry={open.reload} /></div> : !open.data ? <div className="h-96" /> : !open.data.rows.length ? <Empty>Nothing is waiting</Empty> : (
            <ul className="rows">{open.data.rows.map((r) => <Waiting key={r.kind + r.subject_id} row={r} />)}</ul>
          )}
        </Section>
        {data && <Activity data={data} />}
      </div>
    </div>
  );
}

function CashFlow({ data }: { data: Data }) {
  const [flow, setFlow] = useState<Flow>("money_out");
  const bank = (f: Flow) => f === "money_out" || f === "money_in";
  // What customers did is complete up to yesterday; what this desk paid counts from the moment it is paid.
  const rows = data.cash_flow, last = (f: Flow) => rows.length - (bank(f) ? 1 : 0);
  const month = (f: Flow, back = 0) => rows.slice(last(f) - 30 * (back + 1), last(f) - 30 * back).map((r) => r[f]);
  const total = (v: number[]) => v.reduce((a, b) => a + b, 0);
  const change = (f: Flow) => { const before = total(month(f, 1)); return bank(f) && before ? total(month(f)) / before - 1 : null; };
  const name = FLOW.find(([f]) => f === flow)![1], days = rows.slice(last(flow) - 30, last(flow)).map((r) => day(r.date));
  const series: Series[] = [{ name: "Last 30 days", values: month(flow), look: "area" }, ...(change(flow) != null ? [{ name: "30 days before", values: month(flow, 1), look: "ghost" as const }] : [])];
  return (
    <section className="card">
      <div className="card-head"><h2>Cash flow</h2><div className="ml-auto"><Legend items={[["Last 30 days", "var(--color-accent)"], ...(series[1] ? [["30 days before", "#c3cdc8"] as [string, string]] : [])]} /></div></div>
      <div role="group" aria-label="Series" className="mb-5 grid grid-cols-2 gap-2.5 md:grid-cols-4">
        {FLOW.map(([f, text]) => {
          const c = change(f), on = f === flow;
          return (
            <button key={f} aria-pressed={on} onClick={() => setFlow(f)} className={`min-w-0 rounded-[14px] border p-3 text-left transition ${on ? "border-accent/40 bg-soft" : "border-line hover:bg-well"}`}>
              <span className="block truncate text-sm text-mute">{text}</span>
              <span className="mt-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-1"><span className="text-xl font-semibold tracking-tight">{compact(total(month(f)))}</span>
                {c != null && <span className={`badge gap-0.5 px-1.5 ${on ? "bg-card" : "bg-soft"} text-accent`}><ArrowUpRight className={`size-3 ${c < 0 ? "rotate-90" : ""}`} aria-hidden />{pct(Math.abs(c), 0)}</span>}</span>
            </button>
          );
        })}
      </div>
      <AreaChart label={`${name} per day`} labels={days} series={series} format={(n) => usd(n)} axis={compact} height={250} />
    </section>
  );
}

function Next({ rows }: { rows?: CaseRow[] }) {
  if (!rows) return <div className="hero min-h-56" />;
  const next = rows[0], total = rows.reduce((s, r) => s + (r.amount ?? 0), 0);
  if (!next) return (
    <section className="hero flex flex-col"><span className="badge self-start bg-white/18">All clear</span><h2 className="mt-4 text-xl">Nothing needs your signature</h2><Link to="/cases" className="btn mt-auto self-start border-0 text-accent">Open cases</Link></section>
  );
  return (
    <section className="hero flex flex-col">
      <span className="badge self-start bg-white/18"><PenLine className="size-3.5" aria-hidden />{rows.length} to sign</span>
      <h2 className="mt-4 text-xl break-words">{next.title}</h2>
      <p className="mt-1 line-clamp-2 text-white/90">{next.detail}</p>
      <p className="mt-4 mb-5 text-3xl font-semibold tracking-tight">{money(next.amount)}{total > (next.amount ?? 0) && <span className="ml-2 text-base font-normal tracking-normal text-white/90">of {compact(total)}</span>}</p>
      <Link to={caseUrl(next, "?view=mine")} className="btn mt-auto self-start border-0 text-accent">Review<ArrowRight className="size-4" aria-hidden /></Link>
    </section>
  );
}

function Waiting({ row }: { row: CaseRow }) {
  const Icon = KIND_ICON[row.kind];
  return (
    <li>
      <Link to={caseUrl(row)} className="flex items-center gap-3.5 px-6 py-3.5 transition hover:bg-well -outline-offset-2 max-sm:px-4.5">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-soft text-accent"><Icon className="size-4.5" aria-hidden /></span>
        <span className="min-w-0 flex-1"><span className="block truncate font-medium">{row.title}</span><span className="block truncate text-xs text-mute">{KIND[row.kind]} {row.subject_id}{row.amount != null && `, ${money(row.amount)}`}</span></span>
        <span className="max-sm:hidden"><DueBadge due={row.due} /></span>
        <Status value={row.status} tone={row.can_sign ? "accent" : undefined} text={signText(row)} />
      </Link>
    </li>
  );
}

const TONE: Record<string, string> = { loan_review: "#047857", vendor_payment: "#34d399", aml_triage: "#94a3b8", network_case: "#0f766e" };
function Activity({ data }: { data: Data }) {
  const k = data.kpis, kinds = Object.keys(KIND).filter((w) => data.runs_by_day.some((d) => d[w]));
  const sum = (d: Data["runs_by_day"][number]) => kinds.reduce((s, w) => s + Number(d[w] ?? 0), 0), max = Math.max(...data.runs_by_day.map(sum), 1);
  return (
    <Section title="Cases per day" icon={ChartColumn} aside={<Legend items={kinds.map((w) => [`${KIND[w]}s`, TONE[w]])} />}>
      <div className="flex h-44 items-end gap-[3px]" role="img" aria-label={`Cases per day, at most ${max}`}>
        {data.runs_by_day.map((d) => (
          <div key={d.date} title={`${day(d.date)}: ${sum(d)}`} className="flex h-full flex-1 flex-col justify-end gap-px overflow-hidden rounded-md transition hover:bg-well">
            {kinds.filter((w) => d[w]).map((w) => <span key={w} className="rounded-[3px]" style={{ height: `${(Number(d[w]) / max) * 100}%`, background: TONE[w] }} />)}
          </div>
        ))}
      </div>
      <div className="mt-2 flex justify-between text-xs text-mute"><span>{day(data.runs_by_day[0]?.date)}</span><span>{day(data.runs_by_day.at(-1)?.date)}</span></div>
      <dl className="mt-5 grid grid-cols-3 gap-3">
        {[["Median decision", `${num(k.median_decision_minutes)} min`], ["Waiting to be signed", num(k.pending_approvals)], ["Open alerts", num(k.open_alerts)]].map(([t, v]) =>
          <div key={t} className="well p-3"><dt className="text-xs text-mute">{t}</dt><dd className="mt-0.5 text-lg font-semibold">{v}</dd></div>)}
      </dl>
      <h3 className="mt-5 mb-2.5 text-sm">Outcomes</h3>
      <ul className="flex flex-wrap gap-2">{data.outcomes.map((o) => <li key={o.workflow + o.outcome}><Badge>{KIND[o.workflow]}: {o.outcome.replace(/_/g, " ").replace(/^sar\b/, "SAR")} <b className="font-semibold text-ink">{o.count}</b></Badge></li>)}</ul>
    </Section>
  );
}
