import { useCallback, useState } from "react";
import { Link } from "react-router-dom";
import { post, type Approval, type CaseFacts, type Contribution, type Network, type Run, type Step } from "../api";
import { due, KIND, money, person, usd, when } from "../format";
import { useAction, useApi, useMedia, usePoll } from "../hooks";
import DecisionPanel from "./DecisionPanel";
import Graph from "./Graph";
import LoanStress from "./LoanStress";
import Narrative from "./Narrative";
import { ErrorNote, Facts, Loading, Mark, Section, Status, useToast } from "./ui";

export default function CaseFile({ kind, subject, back, onChange }: { kind: string; subject: string; back: string; onChange: () => void }) {
  const facts = useApi<CaseFacts>(`/api/cases/${kind}/${encodeURIComponent(subject)}`);
  const runId = facts.data?.run_id ?? null;
  const run = useApi<Run>(runId && `/api/workflows/${runId}`);
  const refresh = useCallback(() => { void facts.reload(); void run.reload(); onChange(); }, [facts.reload, run.reload, onChange]); // eslint-disable-line react-hooks/exhaustive-deps
  usePoll(refresh, 1_000, run.data?.status === "running");

  const wide = useMedia("(min-width: 1280px)");

  if (facts.error) return <div className="p-4"><ErrorNote error={facts.error} retry={facts.reload} /></div>;
  if (!facts.data || (runId && !run.data && !run.error)) return <Loading lines={10} />;
  const f = facts.data;
  const approval = run.data?.approvals.at(-1) ?? null;
  const deadline = approval?.status === "pending" ? due(approval.expires_at) : null;
  const panel = <DecisionPanel facts={f} run={run.data} approval={approval} onChange={refresh} />;
  return (
    <div className="h-full overflow-y-auto xl:flex xl:overflow-hidden">
      <article className="min-w-0 flex-1 px-4 py-4 xl:overflow-y-auto xl:px-6">
        <Link to={back} className="link mb-3 inline-flex min-h-8 items-center lg:hidden">Back to queue</Link>
        <header className="mb-5">
          <div className="flex flex-wrap items-baseline justify-between gap-x-6">
            <h1 className="min-w-0 break-words text-xl">{f.title}</h1>
            {f.amount != null && <div className="text-xl font-semibold">{money(f.amount)}</div>}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-mute">
            <span>{KIND[kind]} <span className="font-mono text-sm">{subject}</span></span>
            <Status value={run.data?.status ?? "new"} />
            {deadline && <span className={deadline.late ? "text-bad" : ""}>{deadline.text}</span>}
            {run.data && <span>Started by {person(run.data.created_by)}, {when(run.data.created_at)}</span>}
          </div>
        </header>
        <ErrorNote error={run.error} retry={run.reload} />
        {!wide && <section aria-label="Decision" className="mb-7 bg-band p-4">{panel}</section>}
        <Body facts={f} run={run.data} approval={approval} onChange={refresh} />
      </article>
      {wide && <aside aria-label="Decision" className="w-[340px] shrink-0 overflow-y-auto bg-band p-4">{panel}</aside>}
    </div>
  );
}

function Body({ facts, run, approval, onChange }: { facts: CaseFacts; run: Run | null; approval: Approval | null; onChange: () => void }) {
  const step = (node: string) => run?.steps.find((s) => s.node === node)?.data;
  // Before a case is started the evidence comes straight from the source.
  const networks = useApi<{ networks: Network[] }>(!run && facts.kind === "network_case" ? "/api/networks" : null);
  const alert = useApi<{ contributions: Contribution[] }>(!run && facts.kind === "aml_triage" ? `/api/fraud/alerts/${facts.subject_id}` : null);
  const network = (step("load_network") as Network | undefined) ?? networks.data?.networks.find((n) => n.id === facts.subject_id);
  const contributions = (step("load_alert")?.alert?.contributions ?? alert.data?.contributions ?? []) as Contribution[];
  const deposits = (step("draft_narrative")?.evidence ?? []).filter((e: { label: string }) => e.label === "Cash deposit");
  const invoice = step("load_invoice")?.invoice as { raw_text: string } | undefined;
  return (
    <>
      <Section title="Record" aside={<span className="flex gap-4">
        {__DEMO__ && approval?.status === "pending" && (facts.kind === "vendor_payment" || facts.kind === "loan_review") && <ChangeRecord facts={facts} onChange={onChange} />}
        {facts.customer_id && <Link className="link" to={`/customers/${facts.customer_id}`}>Open customer</Link>}</span>}>
        <Facts items={facts.facts} />
        {invoice && (
          <details className="mt-3"><summary className="link inline">Invoice as received</summary>
            <pre className="mt-2 overflow-x-auto bg-sheet p-3 font-mono text-sm">{invoice.raw_text}</pre></details>
        )}
      </Section>
      {network && <Section title="Network" aside={<Link className="link" to={`/networks/${network.id}`}>Open network</Link>}><Graph network={network} height={320} /></Section>}
      {approval?.draft && <Narrative key={`${approval.id}-${approval.draft.version}`} approval={approval} onChange={onChange} />}
      {facts.kind === "loan_review" && <LoanStress id={facts.subject_id} settled={!!run && run.status !== "awaiting_approval" && run.status !== "running"} />}
      {contributions.length > 0 && !deposits.length && <Section title="Score drivers"><Drivers items={contributions} /></Section>}
      {run && <Section title="Checks"><Steps steps={run.steps} running={run.status === "running"} /></Section>}
    </>
  );
}

/** Only in the demo: another system changes the record, which voids the approval waiting on it. */
function ChangeRecord({ facts, onChange }: { facts: CaseFacts; onChange: () => void }) {
  const toast = useToast();
  const { busy, run } = useAction();
  const change = () => run(async () => { toast((await post<{ changed: string }>(`/api/demo/records/${facts.kind}/${facts.subject_id}`)).changed); onChange(); });
  return <button className="link" disabled={busy} onClick={change}>{facts.kind === "vendor_payment" ? "Change bank account" : "Change monthly debt"}</button>;
}

export function Drivers({ items }: { items: Contribution[] }) {
  const max = Math.max(...items.map((c) => Math.abs(c.contribution)), 0.01);
  return (
    <ul className="space-y-1.5">
      {items.map((c) => (
        <li key={c.feature} className="grid grid-cols-[minmax(0,1fr)_96px_44px] items-center gap-3 sm:grid-cols-[minmax(0,1fr)_180px_44px]">
          <span className="min-w-0 break-words">{c.text ? c.text.replace(/ \((raises|lowers) risk.*\)$/, "") : c.label}</span>
          <span className="relative h-3 bg-rule" aria-hidden>
            <span className={`absolute inset-y-0 left-0 ${c.contribution > 0 ? "bg-bad" : "bg-ok"}`} style={{ width: `${(Math.abs(c.contribution) / max) * 100}%` }} />
          </span>
          <span className={`text-right text-sm ${c.contribution > 0 ? "text-bad" : "text-ok"}`}>{c.contribution > 0 ? "+" : "−"}{Math.abs(c.contribution).toFixed(2)}</span>
        </li>
      ))}
    </ul>
  );
}

const HIDE = new Set(["request_approval"]);
const clean = (label: string) => label.replace(/ \((LLM|RAG|[^()]*API)\)$/i, "").replace(/^Retrieve governing policy sections$|^Retrieve AML procedure sections$/, "Policy");

function Steps({ steps, running }: { steps: Step[]; running: boolean }) {
  return (
    <ol className="bands">
      {steps.filter((s) => !HIDE.has(s.node)).map((s) => <StepRow key={s.ord} step={s} />)}
      {running && <li className="py-3 text-mute" role="status">Running</li>}
    </ol>
  );
}

function StepRow({ step }: { step: Step }) {
  const [open, setOpen] = useState(false);
  const body = open ? <StepData step={step} /> : null;
  return (
    <li className="">
      <button aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full gap-3 py-2.5 text-left -outline-offset-2 hover:bg-band">
        <Mark status={step.status} />
        <span className="grid min-w-0 flex-1 gap-x-4 sm:grid-cols-[220px_minmax(0,1fr)]">
          <span className="font-medium">{clean(step.label)}{__DEMO__ && step.kind === "llm" && ", sample text"}</span><span className="min-w-0 break-words text-mute">{step.detail}</span>
        </span>
        <span aria-hidden className="w-4 shrink-0 text-center text-mute">{open ? "−" : "+"}</span>
      </button>
      {body && <div className="overflow-x-auto pb-4 pl-7">{body}</div>}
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
        <li key={i}><Link className="link" to={`/documents/library?doc=${c.document_id}`}>{c.section}{c.page ? `, page ${c.page}` : ""}</Link><p className="mt-0.5 max-w-prose whitespace-pre-line text-mute">{c.text}</p></li>
      ))}
    </ul>
  );
  if (Array.isArray(d.checks)) return (
    <table className="w-full max-w-xl"><tbody>
      {d.checks.map((c: { check: string; value: string; passed: boolean; hard: boolean }) => (
        <tr key={c.check}><td className="cell w-10"><Mark status={c.passed ? "ok" : c.hard ? "fail" : "warn"} /></td><td className="cell">{c.check}</td><td className="cell text-right">{c.value}</td></tr>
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
