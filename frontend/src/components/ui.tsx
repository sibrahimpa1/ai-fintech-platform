import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from "react";

export type Tone = "ok" | "warn" | "bad" | "accent" | "mute";
const TEXT: Record<Tone, string> = { ok: "text-ok", warn: "text-warn", bad: "text-bad", accent: "text-ink", mute: "text-mute" };
const DOT: Record<Tone, string> = { ok: "bg-ok", warn: "bg-warn", bad: "bg-bad", accent: "bg-ink", mute: "bg-edge" };

export const STATUS: Record<string, [string, Tone]> = {
  new: ["New", "mute"], running: ["Running", "accent"], awaiting_approval: ["To sign", "warn"], completed: ["Completed", "ok"],
  rejected: ["Rejected", "bad"], failed: ["Failed", "bad"], expired: ["Expired", "mute"], proposed: ["Proposed", "warn"],
  active: ["Active", "ok"], retired: ["Retired", "mute"],
};

export function Status({ value, text }: { value: string; text?: string }) {
  const [label, tone] = STATUS[value] ?? [value, "mute"];
  return (
    <span className={`inline-flex items-center gap-1.5 whitespace-nowrap text-sm font-medium ${TEXT[tone]}`}>
      <span className={`size-2 rounded-full ${DOT[tone]}`} aria-hidden />{text ?? label}
    </span>
  );
}

const MARK: Record<string, [string, Tone, string]> = {
  ok: ["M3 8.5l3.2 3L13 4.5", "ok", "Passed"], warn: ["M8 3.5v5.5M8 12v.5", "warn", "Needs attention"],
  fail: ["M4 4l8 8M12 4l-8 8", "bad", "Failed"], waiting: ["M8 4v4.5l3 1.5", "accent", "Waiting"],
};
export function Mark({ status }: { status: string }) {
  const [d, tone, label] = MARK[status] ?? MARK.ok;
  return (
    <svg viewBox="0 0 16 16" className={`mt-0.5 size-4 shrink-0 ${TEXT[tone]}`} role="img" aria-label={label}>
      <path d={d} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function ErrorNote({ error, retry }: { error: string | null | undefined; retry?: () => void }) {
  if (!error) return null;
  return (
    <div role="alert" className="flex items-center justify-between gap-3 bg-bad-soft px-3 py-2 text-bad">
      <span className="min-w-0 break-words">{error}</span>
      {retry && <button className="btn" onClick={retry}>Try again</button>}
    </div>
  );
}

export const Empty = ({ children }: { children: ReactNode }) => <div className="px-4 py-10 text-center text-mute">{children}</div>;

export function Loading({ lines = 6 }: { lines?: number }) {
  return (
    <div className="space-y-3 p-4" role="status" aria-label="Loading">
      {Array.from({ length: lines }, (_, i) => <div key={i} className="h-4 bg-band" style={{ width: `${90 - (i % 3) * 18}%` }} />)}
    </div>
  );
}

export function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="pb-7">
      <div className="mb-2 flex min-h-8 border-b-2 border-ink flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h2 className="text-lg">{title}</h2>{aside}
      </div>
      {children}
    </section>
  );
}

export function Facts({ items }: { items: { label: string; value: ReactNode }[] }) {
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3">
      {items.map((f) => (
        <div key={f.label} className="min-w-0"><dt className="text-sm text-mute">{f.label}</dt><dd className="break-words">{f.value}</dd></div>
      ))}
    </dl>
  );
}

export function Label({ text, children, className = "" }: { text: string; children: ReactNode; className?: string }) {
  return <label className={`block min-w-0 ${className}`}><span className="mb-1 block text-sm text-mute">{text}</span>{children}</label>;
}

export function Tabs<T extends string>({ value, items, onChange, label }: { value: T; items: [T, string, number?][]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="flex" role="group" aria-label={label}>
      {items.map(([key, text, count]) => (
        <button key={key} aria-pressed={value === key} onClick={() => onChange(key)}
          className={`h-8 px-3 max-md:h-10 ${value === key ? "marked font-medium" : "text-mute hover:bg-band hover:text-ink"}`}>
          {text}{count != null && <span className="ml-1.5 opacity-75">{count}</span>}
        </button>
      ))}
    </div>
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
      <div aria-live="polite" className="pointer-events-none fixed inset-x-4 bottom-14 max-md:bottom-24 z-50 flex justify-center">
        {toast && (
          <div className="pointer-events-auto flex items-center gap-4 night px-4 py-2.5">
            {toast.text}
            {toast.undo && <button className="font-medium underline underline-offset-2" onClick={() => { toast.undo?.(); setToast(null); }}>Undo</button>}
          </div>
        )}
      </div>
    </ToastContext.Provider>
  );
}
