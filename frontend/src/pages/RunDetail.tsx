import {
  ArrowLeft, BookOpen, Brain, ChevronDown, CircleCheck, CircleX, Gavel, Hourglass, Scale, TriangleAlert, Wrench, Zap,
} from "lucide-react";
import { useCallback, useState } from "react";
import { Link, useParams } from "react-router-dom";
import type { Run, Step } from "../api";
import ApprovalCard from "../components/ApprovalCard";
import { Badge, ErrorNote, JsonBlock, RiskBadge, Spinner, StatusBadge } from "../components/ui";
import { when, WORKFLOW_LABEL } from "../format";
import { useApi, usePoll } from "../hooks";

const KIND: Record<string, { icon: typeof Wrench; label: string; tone: string }> = {
  tool: { icon: Wrench, label: "Tool call", tone: "blue" },
  rag: { icon: BookOpen, label: "Retrieval", tone: "violet" },
  llm: { icon: Brain, label: "LLM", tone: "brand" },
  policy: { icon: Scale, label: "Policy check", tone: "slate" },
  approval: { icon: Gavel, label: "Human approval", tone: "amber" },
  action: { icon: Zap, label: "Action", tone: "green" },
};

function StatusIcon({ status }: { status: string }) {
  if (status === "ok") return <CircleCheck className="h-5 w-5 text-emerald-500" />;
  if (status === "warn") return <TriangleAlert className="h-5 w-5 text-amber-500" />;
  if (status === "fail") return <CircleX className="h-5 w-5 text-rose-500" />;
  return <Hourglass className="h-5 w-5 text-amber-500" />;
}

function StepRow({ step, last }: { step: Step; last: boolean }) {
  const [open, setOpen] = useState(false);
  const kind = KIND[step.kind] ?? KIND.tool;
  const checks = step.data.checks as { check: string; value: string; passed: boolean }[] | undefined;
  return (
    <li className="relative pl-9">
      {!last && <span className="absolute left-[9px] top-6 h-full w-px bg-slate-200" />}
      <span className="absolute left-0 top-0.5 bg-white"><StatusIcon status={step.status} /></span>
      <div className="pb-5">
        <button onClick={() => setOpen(!open)} className="flex w-full items-start justify-between gap-3 text-left">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium text-slate-900">{step.label}</span>
              <Badge tone={kind.tone}><kind.icon className="h-3 w-3" /> {kind.label}</Badge>
            </div>
            {step.detail && <p className="mt-1 text-sm text-slate-600">{step.detail}</p>}
          </div>
          <span className="flex shrink-0 items-center gap-1 text-xs text-slate-400">
            {step.duration_ms} ms <ChevronDown className={`h-3.5 w-3.5 transition ${open ? "rotate-180" : ""}`} />
          </span>
        </button>
        {checks && (
          <div className="mt-3 overflow-hidden rounded-lg border border-slate-200">
            {checks.map((c) => (
              <div key={c.check} className="flex items-center justify-between gap-3 border-b border-slate-100 px-3 py-1.5 text-xs last:border-0">
                <span className="flex items-center gap-2 text-slate-700">
                  {c.passed ? <CircleCheck className="h-3.5 w-3.5 text-emerald-500" /> : <TriangleAlert className="h-3.5 w-3.5 text-amber-500" />}
                  {c.check}
                </span>
                <span className="mono text-slate-600">{c.value}</span>
              </div>
            ))}
          </div>
        )}
        {open && <div className="mt-3"><JsonBlock data={step.data} /></div>}
      </div>
    </li>
  );
}

interface PolicyCite { check: string; document_title: string; section: string; page: number | null; text: string }
interface Memo { summary?: string; strengths?: string[]; concerns?: string[]; recommendation?: string; narrative?: string }

export default function RunDetail() {
  const { id } = useParams();
  const { data: run, error, reload } = useApi<Run>(`/api/workflows/${id}`);
  const poll = useCallback(() => reload(), [reload]);
  usePoll(poll, 1200, run?.status === "running");
  if (error) return <ErrorNote error={error} />;
  if (!run) return <Spinner />;

  const steps = run.steps ?? [];
  const cites = (steps.find((s) => s.kind === "rag")?.data.citations ?? []) as PolicyCite[];
  const llmStep = steps.find((s) => s.kind === "llm" && s.node !== "extract_fields");
  const memo = llmStep?.data as Memo | undefined;
  const extract = steps.find((s) => s.node === "extract_fields")?.data as { extracted?: Record<string, unknown> } | undefined;

  return (
    <div className="fade-in">
      <Link to="/workflows" className="mb-4 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800"><ArrowLeft className="h-4 w-4" /> Workflows</Link>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="brand">{WORKFLOW_LABEL[run.workflow]}</Badge>
            <StatusBadge status={run.status} />
            <RiskBadge risk={run.risk_level} />
            <Badge>{run.provider === "anthropic" ? "Claude" : "Offline LLM"}</Badge>
          </div>
          <h1 className="mt-2 text-xl font-semibold tracking-tight text-slate-900">{run.title}</h1>
          <p className="mt-1 text-sm text-slate-500">Run <span className="mono">{run.id}</span> · started by {run.created_by} · {when(run.created_at)}</p>
        </div>
      </div>
      {run.summary && (
        <div className={`mb-6 rounded-xl border px-4 py-3 text-sm ${run.status === "completed" ? "border-emerald-200 bg-emerald-50 text-emerald-900" : run.status === "awaiting_approval" ? "border-amber-200 bg-amber-50 text-amber-900" : "border-rose-200 bg-rose-50 text-rose-900"}`}>
          {run.summary}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-5">
        <div className="card p-5 lg:col-span-3">
          <h2 className="mb-4 text-sm font-semibold text-slate-900">Evidence trail</h2>
          <ol>{steps.map((s, i) => <StepRow key={s.ord} step={s} last={i === steps.length - 1} />)}</ol>
          {run.status === "running" && <p className="flex items-center gap-2 pl-9 text-sm text-sky-700"><span className="pulse-dot h-2 w-2 rounded-full bg-sky-500" /> Agent working...</p>}
        </div>

        <div className="space-y-6 lg:col-span-2">
          {(run.approvals ?? []).map((a) => <ApprovalCard key={a.id} approval={a} onDone={reload} showLink={false} />)}

          {memo && (memo.summary || memo.narrative) && (
            <div className="card p-5">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-900">{run.workflow === "aml_triage" ? "Draft SAR narrative" : "Credit memo"}</h2>
                <Badge tone="brand"><Brain className="h-3 w-3" /> LLM draft</Badge>
              </div>
              <p className="mt-3 text-sm leading-relaxed text-slate-700">{memo.summary ?? memo.narrative}</p>
              {memo.strengths && memo.strengths.length > 0 && (
                <><div className="label mt-4">Strengths</div><ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm text-slate-700">{memo.strengths.map((s) => <li key={s}>{s}</li>)}</ul></>
              )}
              {memo.concerns && memo.concerns.length > 0 && (
                <><div className="label mt-4">Concerns</div><ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm text-slate-700">{memo.concerns.map((s) => <li key={s}>{s}</li>)}</ul></>
              )}
              {memo.recommendation && <p className="mt-4 text-xs text-slate-500">Model recommendation: <b className="text-slate-700">{memo.recommendation.replace(/_/g, " ")}</b> (final decision by policy rules and a human)</p>}
            </div>
          )}

          {extract?.extracted && (
            <div className="card p-5">
              <h2 className="text-sm font-semibold text-slate-900">Fields extracted from the invoice</h2>
              <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                {Object.entries(extract.extracted).map(([k, v]) => (
                  <div key={k}><dt className="label">{k.replace(/_/g, " ")}</dt><dd className="mono text-slate-800">{String(v)}</dd></div>
                ))}
              </dl>
            </div>
          )}

          {cites.length > 0 && (
            <div className="card p-5">
              <h2 className="text-sm font-semibold text-slate-900">Governing policy</h2>
              <p className="mt-0.5 text-xs text-slate-500">Retrieved from the document store for each control</p>
              <div className="mt-3 space-y-3">
                {cites.map((c) => (
                  <details key={c.check} className="group rounded-lg border border-slate-200 p-3">
                    <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-sm">
                      <span className="font-medium text-slate-800">{c.check}</span>
                      <span className="truncate text-xs text-slate-500">{c.section}{c.page ? `, p. ${c.page}` : ""}</span>
                    </summary>
                    <p className="mt-2 text-xs leading-relaxed text-slate-600">{c.text}</p>
                    <p className="mt-2 text-[11px] text-slate-400">{c.document_title}</p>
                  </details>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
