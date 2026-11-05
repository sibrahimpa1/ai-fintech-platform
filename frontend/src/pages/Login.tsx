import { ArrowRight, Lock, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { Navigate } from "react-router-dom";
import { api } from "../api";
import { useAuth } from "../auth";

interface DemoUser { email: string; name: string; role: string; password: string }

const ROLE_INFO: Record<string, string> = {
  analyst: "Starts workflows, asks questions, reviews alerts",
  approver: "Approves or rejects high-risk actions",
  admin: "Uploads documents, releases compliance holds",
  auditor: "Read-only access, including the audit log",
};

export default function Login() {
  const { user, login } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [demo, setDemo] = useState<DemoUser[]>([]);

  useEffect(() => {
    api<DemoUser[]>("/api/auth/demo-users").then(setDemo).catch(() => undefined);
  }, []);
  if (user) return <Navigate to={user.role === "approver" ? "/approvals" : "/"} replace />;

  const submit = async (e?: string, p?: string) => {
    setBusy(true);
    setError(null);
    try {
      await login(e ?? email, p ?? password);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid min-h-full lg:grid-cols-2">
      <div className="relative hidden overflow-hidden bg-ink-950 p-12 text-white lg:flex lg:flex-col lg:justify-between">
        <div className="absolute -right-32 -top-32 h-96 w-96 rounded-full bg-brand-600/30 blur-3xl" />
        <div className="absolute -bottom-40 left-10 h-96 w-96 rounded-full bg-cyan-500/10 blur-3xl" />
        <div className="relative flex items-center gap-3">
          <img src="/favicon.svg" className="h-10 w-10" alt="" />
          <span className="text-lg font-semibold">Ledgerline</span>
        </div>
        <div className="relative max-w-md">
          <h1 className="text-3xl font-semibold leading-tight tracking-tight">
            AI agents for financial operations, with a human in control.
          </h1>
          <ul className="mt-8 space-y-4 text-sm text-slate-300">
            {[
              "Answers grounded in your policies, with page-level citations",
              "Multi-step workflows for credit, payments and AML that stop for approval",
              "Fraud scoring with a feature-by-feature explanation for every alert",
              "Role-based access and a tamper-evident audit trail of every action",
            ].map((t) => (
              <li key={t} className="flex gap-3">
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                {t}
              </li>
            ))}
          </ul>
        </div>
        <p className="relative text-xs text-slate-500">Synthetic data for a fictional company. Not financial advice.</p>
      </div>

      <div className="flex items-center justify-center p-6 sm:p-12">
        <div className="w-full max-w-md">
          <h2 className="text-2xl font-semibold tracking-tight text-slate-900">Sign in</h2>
          <p className="mt-1 text-sm text-slate-500">Use a demo account to explore each role's permissions.</p>

          {demo.length > 0 && (
            <div className="mt-6 grid gap-2">
              {demo.map((d) => (
                <button
                  key={d.email}
                  disabled={busy}
                  onClick={() => submit(d.email, d.password)}
                  className="card group flex items-center gap-3 p-3 text-left transition hover:border-brand-300 hover:shadow-md"
                >
                  <div className="grid h-9 w-9 place-items-center rounded-full bg-brand-50 text-sm font-semibold text-brand-700">
                    {d.name.split(" ").map((p) => p[0]).join("")}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium text-slate-900">
                      {d.name} <span className="ml-1 text-xs font-normal capitalize text-slate-500">· {d.role}</span>
                    </div>
                    <div className="truncate text-xs text-slate-500">{ROLE_INFO[d.role]}</div>
                  </div>
                  <ArrowRight className="h-4 w-4 text-slate-300 transition group-hover:translate-x-0.5 group-hover:text-brand-600" />
                </button>
              ))}
            </div>
          )}

          <form
            className="mt-6 space-y-3 border-t border-slate-200 pt-6"
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            <input className="input" placeholder="Email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />
            <input className="input" placeholder="Password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
            {error && <p className="text-sm text-rose-600">{error}</p>}
            <button className="btn-primary w-full" disabled={busy || !email || !password}>
              <Lock className="h-4 w-4" /> Sign in
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
