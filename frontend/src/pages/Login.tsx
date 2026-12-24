import { useEffect, useState } from "react";
import { Navigate } from "react-router-dom";
import { api } from "../api";
import { useAuth } from "../auth";
import { ErrorNote, Label } from "../components/ui";
import { useAction } from "../hooks";

interface DemoUser { email: string; name: string; role: string; password: string }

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
    <main className="night min-h-full"><div className="mx-auto flex min-h-screen max-w-sm flex-col justify-center gap-6 px-6 py-12">
      <h1 className="flex items-center gap-2 text-xl"><img src={`${import.meta.env.BASE_URL}favicon.svg`} alt="" className="size-6" />Ledgerline</h1>
      {demo.length > 0 && (
        <section>
          <h2 className="mb-2 flex justify-between text-base">Demo users<a className="link font-normal" href="https://github.com/sibrahimpa1/ai-fintech-platform" target="_blank" rel="noreferrer">Demo data</a></h2>
          <ul className="bands">
            {demo.map((d) => (
              <li key={d.email}>
                <button disabled={busy} onClick={() => run(() => login(d.email, d.password))} className="flex w-full justify-between px-3 py-2.5 hover:bg-band">
                  {d.name}<span className="capitalize text-mute">{d.role}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {!__DEMO__ && <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void run(() => login(email, password)); }}>
        <Label text="Email"><input className="field" type="email" required autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} /></Label>
        <Label text="Password"><input className="field" type="password" required autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></Label>
        <ErrorNote error={error} />
        <button className={`btn w-full ${demo.length ? "" : "btn-primary"}`} disabled={busy}>Sign in</button>
      </form>}
      {__DEMO__ && <ErrorNote error={error} />}
    </div></main>
  );
}
