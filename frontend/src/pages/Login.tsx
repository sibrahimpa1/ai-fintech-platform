import { ArrowRight, FileText, Landmark, ShieldAlert, Waypoints } from "lucide-react";
import { useEffect, useState } from "react";
import { Navigate } from "react-router-dom";
import { api } from "../api";
import { useAuth, type DemoUser } from "../auth";
import { Logo, REPO } from "../components/Shell";
import { ErrorNote, initials, Label } from "../components/ui";
import { useAction } from "../hooks";

export default function Login() {
  const { user, login } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [demo, setDemo] = useState<DemoUser[]>([]);
  const { busy, error, run } = useAction();
  useEffect(() => {
    document.title = "Sign in · Ledgerline";
    api<DemoUser[]>("/api/auth/demo-users").then(setDemo).catch(() => undefined);
  }, []);
  if (user) return <Navigate to="/" replace />;
  return (
    <main className="grid min-h-dvh lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
      <div className="night m-2.5 flex flex-col justify-between gap-10 rounded-[26px] p-8 lg:p-12">
        <Logo />
        <div className="max-lg:hidden">
          <p className="max-w-md text-3xl font-semibold tracking-tight text-balance">Every case checked, every payment signed by the right person.</p>
          <div className="mt-8 flex gap-3">{[Landmark, FileText, ShieldAlert, Waypoints].map((Icon, i) => <span key={i} className="grid size-12 place-items-center rounded-2xl bg-white/10"><Icon className="size-5" aria-hidden /></span>)}</div>
        </div>
      </div>
      <div className="mx-auto grid w-full max-w-md content-center gap-6 px-5 py-10">
        <h1>Sign in</h1>
        {demo.length > 0 && (
          <section className="card flush" aria-label="Demo users">
            <ul className="rows">
              {demo.map((d) => (
                <li key={d.email}>
                  <button disabled={busy} onClick={() => run(() => login(d.email, d.password))} className="flex w-full items-center gap-3.5 px-5 py-3 text-left transition hover:bg-well -outline-offset-2">
                    <span className="avatar">{initials(d.name)}</span><span className="flex-1"><span className="block font-medium">{d.name}</span><span className="block text-xs text-mute capitalize">{d.role}</span></span><ArrowRight className="size-4 text-mute" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
        {!__DEMO__ && (
          <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); void run(() => login(email, password)); }}>
            <Label text="Email"><input className="field" type="email" required autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} /></Label>
            <Label text="Password"><input className="field" type="password" required autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></Label>
            <button className="btn btn-primary" disabled={busy}>Sign in</button>
          </form>
        )}
        <ErrorNote error={error} />
        {demo.length > 0 && <a className="link justify-self-start text-sm" href={REPO} target="_blank" rel="noreferrer">Demo data</a>}
      </div>
    </main>
  );
}
