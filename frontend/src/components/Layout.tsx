import {
  BadgeCheck, Bot, FileText, Gauge, GitBranch, LayoutDashboard, LogOut, Menu, ScrollText, ShieldAlert, Users, X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { NavLink, Outlet, useLocation } from "react-router-dom";
import { api } from "../api";
import { useAuth } from "../auth";

const NAV = [
  { to: "/", label: "Overview", icon: LayoutDashboard, perm: "metrics:read", end: true },
  { to: "/approvals", label: "Approvals", icon: BadgeCheck, perm: "workflows:read", badge: true },
  { to: "/workflows", label: "Workflows", icon: GitBranch, perm: "workflows:read" },
  { to: "/documents", label: "Documents & Q&A", icon: FileText, perm: "documents:read" },
  { to: "/fraud", label: "Fraud alerts", icon: ShieldAlert, perm: "fraud:read" },
  { to: "/customers", label: "Customer 360", icon: Users, perm: "customers:read" },
  { to: "/copilot", label: "Ops Copilot", icon: Bot, perm: "assistant:ask" },
  { to: "/audit", label: "Audit log", icon: ScrollText, perm: "audit:read" },
  { to: "/models", label: "Model quality", icon: Gauge, perm: "metrics:read" },
];

const ROLE_TONE: Record<string, string> = {
  analyst: "bg-sky-500/15 text-sky-300", approver: "bg-emerald-500/15 text-emerald-300",
  admin: "bg-violet-500/15 text-violet-300", auditor: "bg-amber-500/15 text-amber-300",
};

export default function Layout() {
  const { user, logout, can } = useAuth();
  const [pending, setPending] = useState<number | null>(null);
  const [health, setHealth] = useState<{ llm_provider: string; database: string } | null>(null);
  const [open, setOpen] = useState(false);
  const location = useLocation();

  useEffect(() => {
    api<unknown[]>("/api/approvals").then((a) => setPending(a.length)).catch(() => undefined);
    setOpen(false);
  }, [location.pathname]);
  useEffect(() => {
    api<{ llm_provider: string; database: string }>("/api/health").then(setHealth).catch(() => undefined);
  }, []);

  const sidebar = (
    <aside className="flex h-full w-64 flex-col bg-ink-950 text-slate-300">
      <div className="flex items-center gap-2.5 px-5 py-5">
        <img src="/favicon.svg" className="h-8 w-8" alt="" />
        <div>
          <div className="text-[15px] font-semibold tracking-tight text-white">Ledgerline</div>
          <div className="text-[11px] text-slate-400">AI Financial Operations</div>
        </div>
      </div>
      <nav className="flex-1 space-y-0.5 px-3">
        {NAV.filter((n) => can(n.perm)).map(({ to, label, icon: Icon, end, badge }) => (
          <NavLink
            key={to}
            to={to}
            end={end}
            className={({ isActive }) =>
              `flex items-center gap-3 rounded-lg px-3 py-2 text-sm transition ${
                isActive ? "bg-white/10 font-medium text-white" : "hover:bg-white/5 hover:text-white"
              }`
            }
          >
            <Icon className="h-4 w-4 shrink-0" />
            <span className="flex-1">{label}</span>
            {badge && pending ? (
              <span className="rounded-full bg-amber-400 px-1.5 text-[11px] font-semibold text-ink-950">{pending}</span>
            ) : null}
          </NavLink>
        ))}
      </nav>
      <div className="m-3 rounded-lg bg-white/5 p-3 text-xs">
        <div className="flex items-center justify-between">
          <span className="text-slate-400">LLM</span>
          <span className={health?.llm_provider === "anthropic" ? "text-emerald-300" : "text-amber-300"}>
            {health?.llm_provider === "anthropic" ? "Claude" : "Offline demo"}
          </span>
        </div>
        <div className="mt-1 flex items-center justify-between">
          <span className="text-slate-400">Database</span>
          <span className="text-slate-200">{health?.database ?? "-"}</span>
        </div>
      </div>
      <div className="border-t border-white/10 p-4">
        <div className="flex items-center gap-3">
          <div className="grid h-9 w-9 place-items-center rounded-full bg-brand-600 text-sm font-semibold text-white">
            {user?.name.split(" ").map((p) => p[0]).join("")}
          </div>
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-medium text-white">{user?.name}</div>
            <span className={`mt-0.5 inline-block rounded px-1.5 text-[11px] font-medium ${ROLE_TONE[user?.role ?? "analyst"]}`}>
              {user?.role}
            </span>
          </div>
          <button onClick={logout} title="Sign out" className="rounded-md p-1.5 hover:bg-white/10 hover:text-white">
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </div>
    </aside>
  );

  return (
    <div className="flex h-full">
      <div className="hidden lg:block">{sidebar}</div>
      {open && (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div className="h-full">{sidebar}</div>
          <button className="flex-1 bg-black/40" onClick={() => setOpen(false)} aria-label="Close menu" />
        </div>
      )}
      <main className="min-w-0 flex-1 overflow-y-auto">
        <div className="sticky top-0 z-30 flex items-center gap-3 border-b border-slate-200 bg-white/90 px-4 py-3 backdrop-blur lg:hidden">
          <button onClick={() => setOpen(!open)} aria-label="Menu">{open ? <X /> : <Menu />}</button>
          <span className="font-semibold">Ledgerline</span>
        </div>
        <div className="mx-auto max-w-7xl px-4 py-6 sm:px-8 sm:py-8">
          <Outlet />
        </div>
        <footer className="px-8 pb-6 text-center text-[11px] text-slate-400">
          Demo platform with synthetic data for a fictional company. Not financial advice.
        </footer>
      </main>
    </div>
  );
}
