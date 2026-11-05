import { Loader2 } from "lucide-react";
import type { ReactNode } from "react";

const TONES: Record<string, string> = {
  slate: "bg-slate-100 text-slate-700 ring-slate-200",
  green: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  amber: "bg-amber-50 text-amber-800 ring-amber-200",
  red: "bg-rose-50 text-rose-700 ring-rose-200",
  blue: "bg-sky-50 text-sky-700 ring-sky-200",
  brand: "bg-brand-50 text-brand-700 ring-brand-200",
  violet: "bg-violet-50 text-violet-700 ring-violet-200",
};

export function Badge({ tone = "slate", children, className = "" }: { tone?: string; children: ReactNode; className?: string }) {
  return (
    <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${TONES[tone]} ${className}`}>
      {children}
    </span>
  );
}

const STATUS: Record<string, [string, string]> = {
  running: ["blue", "Running"],
  awaiting_approval: ["amber", "Awaiting approval"],
  completed: ["green", "Completed"],
  rejected: ["red", "Rejected"],
  failed: ["red", "Failed"],
  pending: ["amber", "Pending"],
  approved: ["green", "Approved"],
  open: ["amber", "Open"],
  in_review: ["blue", "In review"],
  closed: ["slate", "Closed"],
  sar_filed: ["violet", "SAR filed"],
};

export function StatusBadge({ status }: { status: string }) {
  const [tone, label] = STATUS[status] ?? ["slate", status];
  return (
    <Badge tone={tone}>
      {status === "running" && <span className="pulse-dot h-1.5 w-1.5 rounded-full bg-sky-500" />}
      {label}
    </Badge>
  );
}

export function RiskBadge({ risk }: { risk: string }) {
  const tone = risk === "high" ? "red" : risk === "medium" ? "amber" : "green";
  return <Badge tone={tone}>{risk} risk</Badge>;
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-slate-900">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-slate-500">{subtitle}</p>}
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Stat({ label, value, hint, icon }: { label: string; value: ReactNode; hint?: ReactNode; icon?: ReactNode }) {
  return (
    <div className="card p-4">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-slate-500">{label}</span>
        {icon && <span className="text-slate-400">{icon}</span>}
      </div>
      <div className="mt-2 text-2xl font-semibold tracking-tight text-slate-900">{value}</div>
      {hint && <div className="mt-1 text-xs text-slate-500">{hint}</div>}
    </div>
  );
}

export function Spinner({ label = "Loading" }: { label?: string }) {
  return (
    <div className="flex items-center gap-2 p-6 text-sm text-slate-500">
      <Loader2 className="h-4 w-4 animate-spin" /> {label}...
    </div>
  );
}

export function ErrorNote({ error }: { error: string | null }) {
  if (!error) return null;
  return <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</div>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="p-8 text-center text-sm text-slate-500">{children}</div>;
}

export function ScoreBar({ score }: { score: number }) {
  const color = score >= 0.8 ? "bg-rose-500" : score >= 0.5 ? "bg-amber-500" : "bg-sky-500";
  return (
    <div className="flex items-center gap-2">
      <div className="h-1.5 w-20 overflow-hidden rounded-full bg-slate-100">
        <div className={`h-full ${color}`} style={{ width: `${Math.round(score * 100)}%` }} />
      </div>
      <span className="mono text-xs tabular-nums text-slate-700">{score.toFixed(2)}</span>
    </div>
  );
}

export function JsonBlock({ data }: { data: unknown }) {
  return (
    <pre className="mono max-h-80 overflow-auto rounded-lg bg-ink-950 p-3 text-[11px] leading-relaxed text-slate-200">
      {JSON.stringify(data, null, 2)}
    </pre>
  );
}
