import {
  AlertTriangle, Check, CircleAlert, Clock3, FileText, Inbox, Landmark, Loader, ShieldAlert, Waypoints, X, type LucideIcon,
} from "lucide-react";
import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from "react";

export type Tone = "good" | "warn" | "bad" | "accent" | "mute";
const TONE: Record<Tone, string> = {
  good: "bg-good-soft text-good", warn: "bg-warn-soft text-warn", bad: "bg-bad-soft text-bad", accent: "bg-soft text-accent", mute: "bg-ink/6 text-mute",
};
export const KIND_ICON: Record<string, LucideIcon> = { loan_review: Landmark, vendor_payment: FileText, aml_triage: ShieldAlert, network_case: Waypoints };

export const STATUS: Record<string, [string, Tone]> = {
  new: ["New", "mute"], running: ["Running", "accent"], awaiting_approval: ["To sign", "warn"], completed: ["Completed", "good"],
  rejected: ["Rejected", "bad"], failed: ["Failed", "bad"], expired: ["Expired", "mute"], proposed: ["Proposed", "warn"],
  active: ["Active", "good"], retired: ["Retired", "mute"],
};
export const Badge = ({ tone = "mute", children, title }: { tone?: Tone; children: ReactNode; title?: string }) =>
  <span className={`badge ${TONE[tone]}`} title={title}>{children}</span>;
export function Status({ value, text, tone }: { value: string; text?: string; tone?: Tone }) {
  const [label, usual] = STATUS[value] ?? [value, "mute"];
  return <Badge tone={tone ?? usual}>{text ?? label}</Badge>;
}
/** Marks text that a model writes on the server and that is an example here. */
export const Sample = () => (__DEMO__ ? <Badge>Sample</Badge> : null);

const MARK: Record<string, [LucideIcon, Tone, string]> = {
  ok: [Check, "good", "Passed"], warn: [AlertTriangle, "warn", "Needs attention"], fail: [X, "bad", "Failed"], waiting: [Clock3, "accent", "Waiting"],
};
export function Mark({ status, size = "size-5" }: { status: string; size?: string }) {
  const [Icon, tone, label] = MARK[status] ?? MARK.ok;
  return <span role="img" aria-label={label} className={`grid shrink-0 place-items-center rounded-full ${size} ${TONE[tone]}`}><Icon className="size-[60%]" strokeWidth={2.6} aria-hidden /></span>;
}

export function ErrorNote({ error, retry }: { error: string | null | undefined; retry?: () => void }) {
  if (!error) return null;
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] bg-bad-soft px-4 py-3 text-bad">
      <span className="flex min-w-0 items-center gap-2.5 break-words"><CircleAlert className="size-4.5 shrink-0" aria-hidden />{error}</span>
      {retry && <button className="btn btn-sm" onClick={retry}>Try again</button>}
    </div>
  );
}

export const Empty = ({ children, icon: Icon = Inbox }: { children: ReactNode; icon?: LucideIcon }) => (
  <div className="grid justify-items-center gap-3 px-6 py-12 text-center text-mute">
    <span className="grid size-12 place-items-center rounded-2xl bg-soft text-accent"><Icon className="size-5.5" aria-hidden /></span><div>{children}</div>
  </div>
);

export function Loading({ lines = 5 }: { lines?: number }) {
  return (
    <div className="card space-y-4" role="status" aria-label="Loading">
      <div className="h-6 w-1/3 animate-pulse rounded-lg bg-line" />
      {Array.from({ length: lines }, (_, i) => <div key={i} className="h-4 animate-pulse rounded-lg bg-line/70" style={{ width: `${94 - (i % 3) * 16}%` }} />)}
    </div>
  );
}
export const Spinner = () => <Loader className="size-4 animate-spin" aria-hidden />;

export function PageHead({ title, note, icon: Icon, children }: { title: ReactNode; note?: ReactNode; icon?: LucideIcon; children?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-center gap-x-4 gap-y-3">
      {Icon && <span className="coin size-12 max-sm:hidden"><Icon className="size-5.5" aria-hidden /></span>}
      <div className="min-w-0 flex-1 basis-56"><h1 className="break-words">{title}</h1>{note && <p className="mt-0.5 text-mute">{note}</p>}</div>
      {children && <div className="flex max-w-full flex-wrap items-center gap-3">{children}</div>}
    </header>
  );
}

/** A titled card. `flush` lets lists and tables run to its edges. */
export function Section({ title, icon: Icon, aside, flush, className = "", children }: {
  title: ReactNode; icon?: LucideIcon; aside?: ReactNode; flush?: boolean; className?: string; children: ReactNode;
}) {
  return (
    <section className={`card ${flush ? "flush" : ""} ${className}`}>
      <div className="card-head">
        {Icon ? <h2 className="chip"><span className="coin size-6"><Icon className="size-3.5" aria-hidden /></span>{title}</h2> : <h2>{title}</h2>}
        {aside && <div className="ml-auto flex flex-wrap items-center gap-3">{aside}</div>}
      </div>
      {children}
    </section>
  );
}

export function Facts({ items }: { items: { label: string; value: ReactNode }[] }) {
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-3">
      {items.map((f) => <div key={f.label} className="min-w-0"><dt className="text-xs text-mute">{f.label}</dt><dd className="mt-0.5 font-medium break-words">{f.value}</dd></div>)}
    </dl>
  );
}

export function Label({ text, children, className = "" }: { text: ReactNode; children: ReactNode; className?: string }) {
  return <label className={`block min-w-0 ${className}`}><span className="mb-1.5 block text-xs font-medium text-mute">{text}</span>{children}</label>;
}

export function Tabs<T extends string>({ value, items, onChange, label }: { value: T; items: [T, string, number?][]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="inline-flex max-w-full gap-0.5 overflow-x-auto rounded-full bg-ink/7 p-1 [scrollbar-width:none]" role="group" aria-label={label}>
      {items.map(([key, text, count]) => (
        <button key={key} aria-pressed={value === key} onClick={() => onChange(key)}
          className={`inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-sm font-medium whitespace-nowrap transition ${value === key ? "bg-card text-ink shadow-[0_1px_3px_rgb(10_40_30/0.16)]" : "text-mute hover:text-ink"}`}>
          {text}{count != null && <span className={`text-xs ${value === key ? "text-accent" : ""}`}>{count}</span>}
        </button>
      ))}
    </div>
  );
}

export const initials = (name: string) => name.split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase();

/** A share as a ring with the number inside. */
export function Ring({ value, text, tone = "good", size = 64 }: { value: number; text: string; tone?: "good" | "warn" | "bad"; size?: number }) {
  const r = size / 2 - 5, round = 2 * Math.PI * r;
  return (
    <span className="relative inline-grid shrink-0 place-items-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="absolute inset-0 -rotate-90" aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--color-line)" strokeWidth="6" />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={`var(--color-${tone === "good" ? "accent-2" : tone})`} strokeWidth="6" strokeLinecap="round" strokeDasharray={`${Math.max(0, Math.min(1, value)) * round} ${round}`} />
      </svg>
      <span className="font-semibold" style={{ fontSize: Math.max(12, size / 4) }}>{text}</span>
    </span>
  );
}

// ---- toast, with an optional undo

interface Toast { id: number; text: string; undo?: () => void }
const ToastContext = createContext<(text: string, undo?: () => void) => void>(() => undefined);
export const useToast = () => useContext(ToastContext);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<Toast | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const show = useCallback((text: string, undo?: () => void) => {
    clearTimeout(timer.current);
    setToast({ id: Date.now(), text, undo });
    timer.current = setTimeout(() => setToast(null), undo ? 10_000 : 5_000);
  }, []);
  return (
    <ToastContext.Provider value={show}>
      {children}
      <div aria-live="polite" className="pointer-events-none fixed inset-x-4 bottom-6 z-50 flex justify-center max-md:bottom-24">
        {toast && (
          <div key={toast.id} className="enter pointer-events-auto flex items-center gap-4 rounded-2xl bg-ink px-4 py-3 text-white shadow-pop">
            <Check className="size-4 shrink-0 text-accent-2" aria-hidden />{toast.text}
            {toast.undo && <button className="rounded-lg bg-white/15 px-2.5 py-1 text-sm font-medium hover:bg-white/25" onClick={() => { toast.undo?.(); setToast(null); }}>Undo</button>}
          </div>
        )}
      </div>
    </ToastContext.Provider>
  );
}
