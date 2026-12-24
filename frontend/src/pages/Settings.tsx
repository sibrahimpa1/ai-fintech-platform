import { useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { api, del, post, put } from "../api";
import { useAuth } from "../auth";
import { Empty, ErrorNote, Facts, Label, Loading, Mark, Section, Tabs, useToast } from "../components/ui";
import { day, KIND, num, pct, person, usd, when } from "../format";
import { useAction, useApi, useDebounced } from "../hooks";

type Tab = "authority" | "audit" | "quality" | "activity";

export default function Settings() {
  const { can } = useAuth();
  const { tab: param } = useParams();
  const navigate = useNavigate();
  const items: [Tab, string][] = [["authority", "Authority"], ["audit", "Audit"], ["quality", "Models"], ["activity", "Activity"]];
  const tab = items.find(([t]) => t === param)?.[0] ?? "authority";
  return (
    <div className="mx-auto max-w-[1120px] px-4 py-5 lg:px-6">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3"><h1 className="text-xl">Settings</h1><Tabs<Tab> label="Section" value={tab} items={items} onChange={(t) => navigate(`/settings/${t}`)} /></div>
      {tab === "authority" && <Authority />}
      {tab === "audit" && (can("audit:read") ? <Audit /> : <Empty>Only admins and auditors can read the audit log</Empty>)}
      {tab === "quality" && <Quality />}
      {tab === "activity" && <Activity />}
    </div>
  );
}

// ---------------------------------------------------------------- authority

interface Grant { id: string; user_email: string; user_name: string; authority: string; label: string; limit: number | null; from: string | null; from_email: string | null; expires_at: string | null; reason: string | null }
interface AuthorityData { grants: Grant[]; labels: Record<string, string>; signers: { email: string; name: string }[]; max_days: number }
const AMOUNTLESS = new Set(["bsa_officer", "fraud_policy"]);
const limitText = (g: Grant) => (g.limit == null ? (AMOUNTLESS.has(g.authority) ? "" : "No limit") : `up to ${usd(g.limit)}`);

function Authority() {
  const { user, can } = useAuth();
  const { data, error, reload } = useApi<AuthorityData>("/api/authority");
  const { busy, error: failed, run } = useAction();
  const toast = useToast();
  if (error) return <ErrorNote error={error} retry={reload} />;
  if (!data) return <Loading />;
  const own = data.grants.filter((g) => !g.from), lent = data.grants.filter((g) => g.from);
  const mine = own.filter((g) => g.user_email === user?.email);
  return (
    <>
      <Section title="Who can sign">
        <div className="overflow-x-auto"><table className="w-full"><thead><tr><th>Authority</th><th>People</th></tr></thead><tbody>
          {Object.entries(data.labels).map(([key, label]) => (
            <tr key={key}><td className="cell font-medium">{label}</td><td className="cell">{own.filter((g) => g.authority === key).map((g) => <div key={g.id}>{g.user_name} <span className="text-mute">{limitText(g)}</span></div>)}{!own.some((g) => g.authority === key) && <span className="text-mute">Nobody</span>}</td></tr>
          ))}</tbody></table></div>
      </Section>
      <Section title="Delegations">
        <ErrorNote error={failed} />
        {!lent.length && <p className="text-mute">None active</p>}
        {lent.length > 0 && <ul className="bands">{lent.map((g) => (
          <li key={g.id} className="px-2 flex items-start justify-between gap-3  py-2"><span>{g.user_name} signs as {g.label} for {g.from} <span className="text-mute">{limitText(g)}, until {when(g.expires_at)}{g.reason && `. ${g.reason}`}</span></span>
            {(g.from_email === user?.email || (can("authority:manage") && can("approvals:decide"))) && <button className="link" disabled={busy} onClick={() => run(async () => { await del(`/api/authority/delegations/${g.id}`); await reload(); toast("Delegation ended"); })}>End</button>}</li>
        ))}</ul>}
        {mine.length > 0 && <Delegate grants={mine} data={data} reload={reload} />}
      </Section>
      {can("authority:manage") && <SetLimit data={data} reload={reload} />}
    </>
  );
}

function Delegate({ grants, data, reload }: { grants: Grant[]; data: AuthorityData; reload: () => Promise<void> }) {
  const { user } = useAuth();
  const toast = useToast();
  const { busy, error, run } = useAction();
  const people = data.signers.filter((s) => s.email !== user?.email);
  const [form, setForm] = useState({ grant_id: grants[0].id, to_email: people[0]?.email ?? "", days: 5, limit: "", reason: "" });
  const grant = grants.find((g) => g.id === form.grant_id) ?? grants[0];
  const submit = () => run(async () => {
    const g = await post<{ id: string }>("/api/authority/delegations", { ...form, grant_id: grant.id, limit: form.limit ? Number(form.limit) : grant.limit });
    await reload();
    setForm({ ...form, limit: "", reason: "" });
    toast("Delegated", () => void del(`/api/authority/delegations/${g.id}`).then(reload));
  });
  return (
    <form className="mt-4 grid grid-cols-2 items-end gap-3 md:grid-cols-6" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <Label text="Authority"><select className="field" value={grant.id} onChange={(e) => setForm({ ...form, grant_id: e.target.value, limit: "" })}>{grants.map((g) => <option key={g.id} value={g.id}>{g.label}</option>)}</select></Label>
      <Label text="To"><select className="field" value={form.to_email} onChange={(e) => setForm({ ...form, to_email: e.target.value })}>{people.map((p) => <option key={p.email} value={p.email}>{p.name}</option>)}</select></Label>
      <Label text="Business days"><input className="field" type="number" min={1} max={data.max_days} required value={form.days} onChange={(e) => setForm({ ...form, days: +e.target.value })} /></Label>
      <Label text="Limit, $"><input className="field" type="number" min={1} max={grant.limit ?? undefined} disabled={AMOUNTLESS.has(grant.authority)} placeholder={grant.limit ? num(grant.limit) : "None"} value={form.limit} onChange={(e) => setForm({ ...form, limit: e.target.value })} /></Label>
      <Label text="Reason"><input className="field" required minLength={3} maxLength={300} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} /></Label>
      <button className="btn btn-primary" disabled={busy}>Delegate</button>
      <div className="col-span-full"><ErrorNote error={error} /></div>
    </form>
  );
}

function SetLimit({ data, reload }: { data: AuthorityData; reload: () => Promise<void> }) {
  const { user } = useAuth();
  const toast = useToast();
  const { busy, error, run } = useAction();
  const people = data.signers.filter((s) => s.email !== user?.email);
  const [form, setForm] = useState({ user_email: people[0]?.email ?? "", authority: "payments_approver", limit: "" });
  return (
    <Section title="Change a limit">
      <form className="grid grid-cols-2 items-end gap-3 md:grid-cols-4" onSubmit={(e) => { e.preventDefault(); void run(async () => { await put("/api/authority/grants", { ...form, limit: form.limit ? Number(form.limit) : null }); await reload(); toast("Saved"); }); }}>
        <Label text="Person"><select className="field" value={form.user_email} onChange={(e) => setForm({ ...form, user_email: e.target.value })}>{people.map((p) => <option key={p.email} value={p.email}>{p.name}</option>)}</select></Label>
        <Label text="Authority"><select className="field" value={form.authority} onChange={(e) => setForm({ ...form, authority: e.target.value })}>{Object.entries(data.labels).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Label>
        <Label text="Limit, $"><input className="field" type="number" min={1} required={!AMOUNTLESS.has(form.authority)} disabled={AMOUNTLESS.has(form.authority)} value={form.limit} onChange={(e) => setForm({ ...form, limit: e.target.value })} /></Label>
        <button className="btn" disabled={busy}>Save</button>
        <div className="col-span-full"><ErrorNote error={error} /></div>
      </form>
    </Section>
  );
}

// ---------------------------------------------------------------- audit

interface AuditEvent { seq: number; ts: string; actor: string; role: string; action: string; resource_type: string; resource_id: string | null; outcome: string; details: Record<string, unknown>; ip: string | null; hash: string }

const ACTION: Record<string, string> = { "auth.login": "Signed in", "llm.call": __DEMO__ ? "Sample text drafted" : "Model called", "assistant.answer": "Question answered", "agent.answer": "Assistant answered", "agent.tool_call": "Assistant looked up" };

function Audit() {
  const [q, setQ] = useState("");
  const [older, setOlder] = useState<AuditEvent[]>([]);
  const [result, setResult] = useState<{ valid: boolean; checked: number; problem?: string } | null>(null);
  const term = useDebounced(q, 250);
  const base = `/api/audit?limit=60${term ? `&q=${encodeURIComponent(term)}` : ""}`;
  const { data, stale, error, reload } = useApi<{ events: AuditEvent[]; total: number }>(base);
  const { busy, error: failed, run } = useAction();
  const first = (data ?? stale)?.events;
  const events = useMemo(() => { const last = first?.at(-1)?.seq ?? 0; return [...(first ?? []), ...older.filter((e) => e.seq < last)]; }, [first, older]);
  const more = () => run(async () => { const r = await api<{ events: AuditEvent[] }>(`${base}&before=${events.at(-1)!.seq}`); setOlder((o) => [...o, ...r.events]); });
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <input type="search" className="field max-w-72" placeholder="Action, person or record" aria-label="Search the audit log" value={q} onChange={(e) => { setQ(e.target.value); setOlder([]); }} />
        <button className="btn" disabled={busy} onClick={() => run(async () => { setResult(await api("/api/audit/verify")); await reload(); })}>Verify</button>
        <span aria-live="polite">{result && <span className={`flex gap-2 ${result.valid ? "text-ok" : "text-bad"}`}><Mark status={result.valid ? "ok" : "fail"} />{result.valid ? `${num(result.checked)} events intact` : `Broken: ${result.problem}`}</span>}</span>
      </div>
      <ErrorNote error={error ?? failed} />
      {!first ? <Loading /> : !events.length ? <Empty>No event matches</Empty> : (
        <ul className="bands">{events.map((e) => (
          <li key={e.seq} className=""><details>
            <summary className="grid list-none grid-cols-[minmax(0,1fr)_auto] gap-x-4 px-2 py-2 hover:bg-rule sm:grid-cols-[52px_110px_90px_minmax(0,1fr)_auto] [&::-webkit-details-marker]:hidden">
              <span className="text-mute max-sm:hidden">{e.seq}</span><span className="text-mute max-sm:order-3">{when(e.ts)}</span><span className="max-sm:order-4 max-sm:text-right">{person(e.actor)}</span>
              <span className="min-w-0 break-words">{ACTION[e.action] ?? e.action.replace(/[._]/g, " ").replace(/^./, (c) => c.toUpperCase())} <span className="font-mono text-sm text-mute">{e.resource_id}</span></span>
              <span className={e.outcome === "success" ? "" : "text-bad"}>{e.outcome === "success" ? "" : e.outcome}</span>
            </summary>
            <pre className="mb-3 overflow-x-auto whitespace-pre-wrap break-all bg-band p-3 font-mono text-sm">{JSON.stringify({ ...e.details, ip: e.ip, hash: e.hash }, null, 1)}</pre>
          </details></li>
        ))}</ul>
      )}
      {(first?.length ?? 0) >= 60 && <button className="btn mt-4" disabled={busy || events.at(-1)?.seq === 1} onClick={more}>Older</button>}
    </>
  );
}

// ---------------------------------------------------------------- models

type M = Record<string, number>;
interface Models {
  rag: { retrieval: Record<string, M>; answers: M } | null;
  fraud: { model_version: string; test_rows: number; test_fraud_rate: number; model: { roc_auc: number; pr_auc: number; at_alert_threshold: M; at_block_threshold: M };
    rules_baseline: { roc_auc: number; pr_auc: number; at_0_5: M }; feature_importance: { feature: string; label: string; importance: number }[] };
}
const METHOD: Record<string, string> = { bm25: "Keyword", dense: "Vector", hybrid: "Both", "hybrid + rerank": "Both, reranked (in use)" };

function Quality() {
  const { data, error, reload } = useApi<Models>("/api/metrics/models");
  if (error) return <ErrorNote error={error} retry={reload} />;
  if (!data) return <Loading />;
  const { rag, fraud: f } = data, max = f.feature_importance[0].importance;
  const row = (name: string, a: string, b: string) => <tr key={name}><td className="cell">{name}</td><td className="cell text-right font-medium">{a}</td><td className="cell text-right">{b}</td></tr>;
  return (
    <div className="grid gap-x-10 md:grid-cols-2">
      <div>
        <Section title="Fraud model" aside={<span className="text-sm text-mute">{num(f.test_rows)} test transactions</span>}>
          <table className="w-full"><thead><tr><th /><th className="!text-right">Model</th><th className="!text-right">Rules</th></tr></thead><tbody>
            {row("PR-AUC", f.model.pr_auc.toFixed(3), f.rules_baseline.pr_auc.toFixed(3))}{row("ROC-AUC", f.model.roc_auc.toFixed(3), f.rules_baseline.roc_auc.toFixed(3))}
            {row("Precision", pct(f.model.at_alert_threshold.precision, 0), pct(f.rules_baseline.at_0_5.precision, 0))}{row("Recall", pct(f.model.at_alert_threshold.recall, 0), pct(f.rules_baseline.at_0_5.recall, 0))}
          </tbody></table>
        </Section>
        <Section title="What drives the score">
          <ul className="space-y-1.5">{f.feature_importance.map((x) => <li key={x.feature} className="grid grid-cols-[minmax(0,1fr)_100px_40px] items-center gap-3"><span>{x.label}</span><span aria-hidden className="h-3 bg-band"><span className="block h-full bg-ink" style={{ width: `${(x.importance / max) * 100}%` }} /></span><span className="text-right text-sm">{pct(x.importance, 0)}</span></li>)}</ul>
        </Section>
      </div>
      {rag && <div>
        <Section title="Document answers" aside={<span className="text-sm text-mute">{rag.answers.questions} test questions, offline</span>}>
          <table className="w-full"><tbody>{([["Every key fact present", "answer_accuracy"], ["Citation points to the right document", "citation_precision"], ["Unanswerable questions declined", "abstain_unanswerable"], ["Answerable questions declined", "false_refusal_rate"]] as const).map(([t, k]) => <tr key={k}><td className="cell">{t}</td><td className="cell text-right font-medium">{pct(rag.answers[k])}</td></tr>)}</tbody></table>
        </Section>
        <Section title="Passage search">
          <div className="overflow-x-auto"><table className="w-full"><thead><tr><th>Method</th><th className="!text-right">Top 1</th><th className="!text-right">Top 5</th><th className="!text-right">MRR</th></tr></thead><tbody>{Object.entries(rag.retrieval).map(([k, m]) => <tr key={k}><td className="cell">{METHOD[k] ?? k}</td><td className="cell text-right">{pct(m["passage_hit@1"])}</td><td className="cell text-right">{pct(m["passage_hit@5"])}</td><td className="cell text-right">{m.mrr.toFixed(3)}</td></tr>)}</tbody></table></div>
        </Section>
      </div>}
    </div>
  );
}

// ---------------------------------------------------------------- activity

interface Overview { kpis: M; runs_by_day: ({ date: string } & Record<string, number | string>)[]; outcomes: { workflow: string; outcome: string; count: number }[] }

function Activity() {
  const { data, error, reload } = useApi<Overview>("/api/metrics/overview");
  if (error) return <ErrorNote error={error} retry={reload} />;
  if (!data) return <Loading />;
  const k = data.kpis;
  const days = data.runs_by_day.map((d) => ({ date: d.date, n: Object.keys(KIND).reduce((s, w) => s + Number(d[w] ?? 0), 0) }));
  const max = Math.max(...days.map((d) => d.n), 1);
  return (
    <>
      <Section title="Last 30 days">
        <Facts items={[{ label: "Cases", value: num(k.runs_30d) }, { label: "Closed without a person", value: pct(k.automation_rate, 0) }, { label: "Median time to decide", value: `${Math.round(k.median_decision_minutes)} min` },
          { label: "Payments released", value: usd(k.payments_released) }, { label: "Loans booked", value: usd(k.loans_booked) }, { label: "Waiting for a signature", value: num(k.pending_approvals) }]} />
        <div className="mt-5 flex h-24 items-end gap-0.5 border-b border-edge" role="img" aria-label={`Cases per day, at most ${max}`}>{days.map((d) => <div key={d.date} title={`${day(d.date)}: ${d.n}`} className="flex-1 bg-ink" style={{ height: `${(d.n / max) * 100}%` }} />)}</div>
        <div className="mt-1 flex justify-between text-sm text-mute"><span>{day(days[0]?.date)}</span><span>Cases per day, at most {max}</span><span>{day(days.at(-1)?.date)}</span></div>
      </Section>
      <Section title="Outcomes"><table className="w-full max-w-lg"><tbody>{data.outcomes.map((o) => <tr key={o.workflow + o.outcome}><td className="cell">{KIND[o.workflow]}</td><td className="cell">{o.outcome.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()).replace(/^Sar\b/, "SAR")}</td><td className="cell text-right">{o.count}</td></tr>)}</tbody></table></Section>
    </>
  );
}
