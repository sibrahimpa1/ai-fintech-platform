import { ArrowLeft, ArrowRight, BookOpen, ChevronDown, ClipboardList, FileText, Gauge, Pencil, Waypoints } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { post, type Approval, type CaseFacts, type CaseList, type Contribution, type Network, type Run, type Step } from "../api";
import { KIND, money, person, usd, when } from "../format";
import { useAction, useApi, usePoll } from "../hooks";
import { caseKey, caseUrl, DueBadge, listPath, readFilter } from "./cases";
import DecisionPanel from "./DecisionPanel";
import { Signals } from "./Graph";
import LoanStress from "./LoanStress";
import Narrative from "./Narrative";
import NetworkReplay from "./Replay";
import { Badge, ErrorNote, Facts, KIND_ICON, Loading, Mark, Sample, Section, Status, Tabs, useToast } from "./ui";

export default function CasePage() {
  const { kind = "", subject = "" } = useParams();
  return <CaseFile key={`${kind}/${subject}`} kind={kind} subject={subject} />;
}

type Tab = "summary" | "text" | "checks";

function CaseFile({ kind, subject }: { kind: string; subject: string }) {
  const [params] = useSearchParams(), search = params.size ? `?${params}` : "";
  const navigate = useNavigate();
  const [tab, setTab] = useState<Tab>("summary");
  const facts = useApi<CaseFacts>(`/api/cases/${kind}/${encodeURIComponent(subject)}`);
  const runId = facts.data?.run_id ?? null;
  const run = useApi<Run>(runId && `/api/workflows/${runId}`);
  const list = useApi<CaseList>(listPath(readFilter(params)));
  const refresh = useCallback(() => { void facts.reload(); void run.reload(); }, [facts.reload, run.reload]); // eslint-disable-line react-hooks/exhaustive-deps
  usePoll(refresh, 1_000, run.data?.status === "running");

  const rows = list.data?.rows ?? [], at = rows.findIndex((r) => caseKey(r) === `${kind}/${subject}`);
  const before = at > 0 ? caseUrl(rows[at - 1], search) : null, after = at >= 0 && at < rows.length - 1 ? caseUrl(rows[at + 1], search) : null;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement).closest("input, textarea, select, [contenteditable]")) return;
      const to = e.key === "j" ? after : e.key === "k" ? before : null;
      if (to) navigate(to, { replace: true });
      if (e.key === "/") { e.preventDefault(); navigate(`/cases${search}`); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [before, after, navigate, search]);

  const nav = (
    <div className="flex items-center justify-between gap-3">
      <Link to={`/cases${search}`} className="btn btn-sm"><ArrowLeft className="size-4" aria-hidden />Cases</Link>
      {at >= 0 && (
        <span className="flex items-center gap-2 text-sm text-mute">{at + 1} of {rows.length}
          <button className="btn btn-sm btn-icon size-9" aria-label="Previous case" title="k" disabled={!before} onClick={() => navigate(before!, { replace: true })}><ArrowLeft className="size-4" aria-hidden /></button>
          <button className="btn btn-sm btn-icon size-9" aria-label="Next case" title="j" disabled={!after} onClick={() => navigate(after!, { replace: true })}><ArrowRight className="size-4" aria-hidden /></button>
        </span>
      )}
    </div>
  );
  if (facts.error) return <div className="grid gap-5"><h1 className="sr-only">Case</h1>{nav}<ErrorNote error={facts.error} retry={facts.reload} /></div>;
  if (!facts.data || (runId && !run.data && !run.error)) return <div className="grid gap-5">{nav}<Loading lines={9} /></div>;
  const f = facts.data, approval = run.data?.approvals.at(-1) ?? null, Icon = KIND_ICON[kind] ?? FileText;
  const steps = run.data?.steps.filter((s) => !HIDE.has(s.node)) ?? [];
  const tabs: [Tab, string, number?][] = [["summary", "Summary"], ...(approval?.draft ? [["text", approval.draft.kind === "sar" ? "Narrative" : "Notice", approval.draft.unsupported || undefined] as [Tab, string, number?]] : []),
    ...(run.data ? [["checks", "Checks", steps.length] as [Tab, string, number]] : [])];
  return (
    <div className="grid gap-5">
      {nav}
      <header className="card flex flex-wrap items-center gap-x-5 gap-y-4">
        <span className="grid size-14 place-items-center rounded-2xl bg-(image:--coin) text-white shadow-[0_10px_22px_-10px_#047857] max-sm:hidden"><Icon className="size-6.5" aria-hidden /></span>
        <div className="min-w-0 flex-1 basis-64">
          <h1 className="break-words">{f.title}</h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <Badge tone="accent">{KIND[kind]} {subject}</Badge><Status value={run.data?.status ?? "new"} />
            {approval?.status === "pending" && <DueBadge due={approval.expires_at} />}
            {run.data && <span className="text-xs text-mute">{person(run.data.created_by)} started it {when(run.data.created_at)}</span>}
          </div>
        </div>
        {f.amount != null && <div className="text-3xl font-semibold tracking-tight max-sm:text-2xl">{money(f.amount)}</div>}
      </header>
      {run.error && <ErrorNote error={run.error} retry={run.reload} />}
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
        <aside aria-label="Decision" className="xl:sticky xl:top-5 xl:col-start-2 xl:row-start-1 xl:max-h-[calc(100dvh-40px)] xl:overflow-y-auto xl:rounded-card">
          <DecisionPanel facts={f} run={run.data} approval={approval} onChange={refresh} />
        </aside>
        <div className="grid min-w-0 gap-5 xl:col-start-1 xl:row-start-1">
          {tabs.length > 1 && <div><Tabs<Tab> label="Section" value={tab} items={tabs} onChange={setTab} /></div>}
          {tab === "summary" && <Summary facts={f} run={run.data} approval={approval} onChange={refresh} />}
          {tab === "text" && approval?.draft && <Narrative key={`${approval.id}-${approval.draft.version}`} approval={approval} onChange={refresh} />}
          {tab === "checks" && run.data && <Section flush title="Checks" icon={ClipboardList}><Steps steps={steps} running={run.data.status === "running"} /></Section>}
        </div>
      </div>
    </div>
  );
}

function Summary({ facts, run, approval, onChange }: { facts: CaseFacts; run: Run | null; approval: Approval | null; onChange: () => void }) {
  const step = (node: string) => run?.steps.find((s) => s.node === node)?.data;
  // Before a case is started the evidence comes straight from the source.
  const networks = useApi<{ networks: Network[] }>(!run && facts.kind === "network_case" ? "/api/networks" : null);
  const alert = useApi<{ contributions: Contribution[] }>(!run && facts.kind === "aml_triage" ? `/api/fraud/alerts/${facts.subject_id}` : null);
  const network = (step("load_network") as Network | undefined) ?? networks.data?.networks.find((n) => n.id === facts.subject_id);
  const contributions = (step("load_alert")?.alert?.contributions ?? alert.data?.contributions ?? []) as Contribution[];
  const deposits = ((step("draft_narrative")?.evidence ?? []) as { id: string; label: string; value: string }[]).filter((e) => e.label === "Cash deposit");
  const invoice = step("load_invoice")?.invoice as { raw_text: string } | undefined;
  return (
    <>
      <Section title="Record" icon={FileText} aside={<>
        {__DEMO__ && approval?.status === "pending" && (facts.kind === "vendor_payment" || facts.kind === "loan_review") && <ChangeRecord facts={facts} onChange={onChange} />}
        {facts.customer_id && <Link className="btn btn-sm" to={`/customers/${facts.customer_id}`}>Customer<ArrowRight className="size-4" aria-hidden /></Link>}</>}>
        <Facts items={facts.facts} />
        {invoice && (
          <details open className="group mt-5"><summary className="link inline-flex items-center gap-1.5">Invoice as received<ChevronDown className="size-4 transition group-open:rotate-180" aria-hidden /></summary>
            <pre className="well mt-3 overflow-x-auto font-sans text-sm leading-6">{invoice.raw_text}</pre></details>
        )}
      </Section>
      {network && <Section title="Network" icon={Waypoints} aside={<Link className="btn btn-sm" to={`/networks/${network.id}`}>Open network<ArrowRight className="size-4" aria-hidden /></Link>}><NetworkReplay network={network} height={320} /></Section>}
      {network && <Signals network={network} />}
      {facts.kind === "loan_review" && <LoanStress id={facts.subject_id} settled={!!run && run.status !== "awaiting_approval" && run.status !== "running"} />}
      {contributions.length > 0 && !deposits.length && <Section title="Score drivers" icon={Gauge}><Drivers items={contributions} /></Section>}
      {deposits.length > 0 && (
        <Section title="Cash deposits" icon={Gauge}>
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{deposits.map((d) => {
            const [, id, amount, date] = d.value.match(/^(\S+): (\S+) on (\S+)$/) ?? ["", "", d.value, ""];
            return <li key={d.id} className="well"><div className="text-lg font-semibold">{amount}</div><div className="text-xs text-mute">{date} {id}</div></li>;
          })}</ul>
        </Section>
      )}
    </>
  );
}

/** Only in the demo: another system changes the record, which voids the approval waiting on it. */
function ChangeRecord({ facts, onChange }: { facts: CaseFacts; onChange: () => void }) {
  const toast = useToast();
  const { busy, run } = useAction();
  const change = () => run(async () => { toast((await post<{ changed: string }>(`/api/demo/records/${facts.kind}/${facts.subject_id}`)).changed); onChange(); });
  return <button className="btn btn-sm" disabled={busy} onClick={change}><Pencil className="size-3.5" aria-hidden />{facts.kind === "vendor_payment" ? "Change bank account" : "Change monthly debt"}</button>;
}

/** What moved a score: to the right it raises the risk, to the left it lowers it. */
export function Drivers({ items }: { items: Contribution[] }) {
  const max = Math.max(...items.map((c) => Math.abs(c.contribution)), 0.01);
  return (
    <ul className="grid gap-3">
      {items.map((c) => {
        const up = c.contribution > 0, share = (Math.abs(c.contribution) / max) * 50;
        return (
          <li key={c.feature} className="grid grid-cols-[minmax(0,1fr)_96px_48px] items-center gap-3 sm:grid-cols-[minmax(0,1fr)_220px_52px]">
            <span className="min-w-0 break-words first-letter:uppercase">{c.text ? c.text.replace(/ \((raises|lowers) risk.*\)$/, "") : c.label}</span>
            <span className="relative h-2.5 rounded-full bg-ink/6" aria-hidden>
              <span className={`absolute inset-y-0 ${up ? "left-1/2 rounded-r-full bg-bad" : "right-1/2 rounded-l-full bg-accent-2"}`} style={{ width: `${share}%` }} /><span className="absolute -inset-y-1 left-1/2 w-px bg-edge" />
            </span>
            <span className={`text-right text-sm font-semibold ${up ? "text-bad" : "text-good"}`}>{up ? "+" : "−"}{Math.abs(c.contribution).toFixed(2)}</span>
          </li>
        );
      })}
    </ul>
  );
}

const HIDE = new Set(["request_approval"]);
const clean = (label: string) => label.replace(/ \((LLM|RAG|[^()]*API)\)$/i, "").replace(/^Retrieve governing policy sections$|^Retrieve AML procedure sections$/, "Policy");

function Steps({ steps, running }: { steps: Step[]; running: boolean }) {
  return (
    <ol className="rows">
      {steps.map((s) => <StepRow key={s.ord} step={s} />)}
      {running && <li className="px-6 py-4 text-mute" role="status">Running</li>}
    </ol>
  );
}

function StepRow({ step }: { step: Step }) {
  const [open, setOpen] = useState(false);
  return (
    <li>
      <button aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full items-center gap-4 px-6 py-3.5 text-left transition hover:bg-well -outline-offset-2 max-sm:px-4.5">
        <Mark status={step.status} size="size-7" />
        <span className="min-w-0 flex-1"><span className="flex flex-wrap items-center gap-2 font-medium">{clean(step.label)}{step.kind === "llm" && <Sample />}</span><span className="line-clamp-3 text-sm break-words text-mute">{step.detail}</span></span>
        <ChevronDown aria-hidden className={`size-4 shrink-0 text-mute transition ${open ? "rotate-180" : ""}`} />
      </button>
      {open && <div className="enter mx-6 mb-5 overflow-x-auto rounded-[14px] border border-line bg-well p-4 text-sm max-sm:mx-4.5"><StepData step={step} /></div>}
    </li>
  );
}

const label = (k: string) => k.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
const MONEY = /amount|payment|income|debt|total|difference|tolerance|spend|residual|moved|balance|disburse/;

function Value({ k, v }: { k: string; v: unknown }) {
  if (v == null || v === "") return <span className="text-mute">None</span>;
  if (typeof v === "boolean") return <>{v ? "Yes" : "No"}</>;
  if (typeof v === "number") return <>{MONEY.test(k) ? usd(v, 2) : v}</>;
  if (Array.isArray(v)) {
    if (!v.length) return <span className="text-mute">None</span>;
    return typeof v[0] === "object" ? <ul className="space-y-1">{v.map((x, i) => <li key={i}>{Object.values(x as object).filter((y) => typeof y !== "object").join(", ")}</li>)}</ul>
      : <ul>{v.map((x, i) => <li key={i}>{String(x)}</li>)}</ul>;
  }
  if (typeof v === "object") return <KeyValues data={v as Record<string, unknown>} />;
  return <span className="break-words">{String(v)}</span>;
}
function KeyValues({ data }: { data: Record<string, unknown> }) {
  return (
    <dl className="grid grid-cols-[minmax(100px,180px)_minmax(0,1fr)] gap-x-4 gap-y-1">
      {Object.entries(data).filter(([k]) => !["raw_text", "contributions"].includes(k)).map(([k, v]) => (
        <div key={k} className="contents"><dt className="text-mute">{label(k)}</dt><dd className="min-w-0"><Value k={k} v={v} /></dd></div>
      ))}
    </dl>
  );
}

function StepData({ step }: { step: Step }) {
  const d = step.data;
  if (step.kind === "rag") return (
    <ul className="space-y-3">
      {(d.citations ?? []).map((c: { chunk_id: string; document_id: string; section: string; page: number | null; text: string }, i: number) => (
        <li key={i}><Link className="link inline-flex items-center gap-1.5" to={`/documents/library?doc=${c.document_id}`}><BookOpen className="size-4" aria-hidden />{c.section}{c.page ? `, page ${c.page}` : ""}</Link><p className="mt-0.5 max-w-prose whitespace-pre-line text-mute">{c.text}</p></li>
      ))}
    </ul>
  );
  if (Array.isArray(d.checks)) return (
    <table className="w-full max-w-xl"><tbody>
      {d.checks.map((c: { check: string; value: string; passed: boolean; hard: boolean }) => (
        <tr key={c.check}><td className="w-9 py-1.5"><Mark status={c.passed ? "ok" : c.hard ? "fail" : "warn"} /></td><td className="py-1.5">{c.check}</td><td className="py-1.5 text-right font-medium">{c.value}</td></tr>
      ))}
    </tbody></table>
  );
  if (step.node === "load_network" || step.node === "draft_narrative") return <p className="max-w-prose">{d.narrative ?? step.detail}</p>;
  if (step.node === "credit_memo") return (
    <div className="max-w-prose space-y-2"><p>{d.summary}</p>
      {(["strengths", "concerns"] as const).map((k) => d[k]?.length > 0 && <div key={k}><div className="font-medium">{label(k)}</div><ul className="list-disc pl-5">{d[k].map((x: string) => <li key={x}>{x}</li>)}</ul></div>)}
    </div>
  );
  return <KeyValues data={d} />;
}
