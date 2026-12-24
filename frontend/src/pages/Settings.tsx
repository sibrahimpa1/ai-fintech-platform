import { ArrowRight, ChevronDown, FileSearch, KeyRound, ListOrdered, Search, ShieldCheck, SlidersHorizontal, Target, UserRoundCheck } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { api, del, post, put } from "../api";
import { useAuth } from "../auth";
import { Badge, Empty, ErrorNote, initials, Label, Loading, PageHead, Section, Tabs, useToast } from "../components/ui";
import { num, pct, person, usd, when } from "../format";
import { useAction, useApi, useDebounced } from "../hooks";

type Tab = "authority" | "audit" | "quality";

export default function Settings() {
  const { can } = useAuth();
  const { tab: param } = useParams();
  const navigate = useNavigate();
  const items: [Tab, string][] = [["authority", "Authority"], ["audit", "Audit"], ["quality", "Models"]];
  const tab = items.find(([t]) => t === param)?.[0] ?? "authority";
  return (
    <div className="grid gap-5">
      <PageHead title="Settings"><Tabs<Tab> label="Section" value={tab} items={items} onChange={(t) => navigate(`/settings/${t}`)} /></PageHead>
      {tab === "authority" && <Authority />}
      {tab === "audit" && (can("audit:read") ? <Audit /> : <div className="card"><Empty icon={ShieldCheck}>Only admins and auditors can read the audit log</Empty></div>)}
      {tab === "quality" && <Quality />}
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
  if (!data) return <Loading lines={9} />;
  const own = data.grants.filter((g) => !g.from), lent = data.grants.filter((g) => g.from);
  const mine = own.filter((g) => g.user_email === user?.email);
  return (
    <>
      <section aria-label="Who can sign" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {Object.entries(data.labels).map(([key, label]) => {
          const holders = own.filter((g) => g.authority === key);
          return (
            <div key={key} className="card p-5!">
              <h2 className="mb-3 flex items-center gap-2.5 text-base"><span className="grid size-8 place-items-center rounded-[10px] bg-soft text-accent"><KeyRound className="size-4" aria-hidden /></span>{label}</h2>
              <ul className="grid gap-2.5">{holders.map((g) => <li key={g.id} className="flex items-center gap-2.5"><span className="avatar size-8">{initials(g.user_name)}</span><span className="min-w-0 flex-1 truncate">{g.user_name}</span>{limitText(g) && <Badge tone={g.limit == null ? "accent" : "mute"}>{limitText(g)}</Badge>}</li>)}
                {!holders.length && <li className="text-mute">Nobody</li>}</ul>
            </div>
          );
        })}
      </section>
      <Section title="Delegations" icon={UserRoundCheck}>
        <ErrorNote error={failed} />
        {!lent.length && <p className="text-mute">None active</p>}
        {lent.length > 0 && <ul className="grid gap-2.5">{lent.map((g) => (
          <li key={g.id} className="well flex flex-wrap items-center gap-3 p-3">
            <span className="flex items-center gap-2 font-medium"><span className="avatar size-8">{initials(g.from!)}</span>{g.from}<ArrowRight className="size-4 text-mute" aria-label="to" /><span className="avatar size-8">{initials(g.user_name)}</span>{g.user_name}</span>
            <span className="min-w-0 flex-1 basis-52 text-sm text-mute">{g.label}{limitText(g) && `, ${limitText(g)}`}, until {when(g.expires_at)}{g.reason && `. ${g.reason}`}</span>
            {(g.from_email === user?.email || (can("authority:manage") && can("approvals:decide"))) && <button className="btn btn-sm" disabled={busy} onClick={() => run(async () => { await del(`/api/authority/delegations/${g.id}`); await reload(); toast("Delegation ended"); })}>End</button>}</li>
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
    <form className="mt-5 grid grid-cols-2 items-end gap-3 border-t border-line pt-5 xl:grid-cols-6" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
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
    <Section title="Change a limit" icon={SlidersHorizontal}>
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
    <section className="card flush" aria-label="Audit log">
      <div className="card-head">
        <label className="relative w-full sm:w-80"><Search className="absolute top-2.5 left-3 size-4.5 text-mute" aria-hidden /><input type="search" className="field pl-10" placeholder="Action, person or record" aria-label="Search the audit log" value={q} onChange={(e) => { setQ(e.target.value); setOlder([]); }} /></label>
        <span aria-live="polite" className="ml-auto max-sm:ml-0">{result && <Badge tone={result.valid ? "good" : "bad"}>{result.valid ? `${num(result.checked)} events intact` : `Broken: ${result.problem}`}</Badge>}</span>
        <button className="btn btn-primary" disabled={busy} onClick={() => run(async () => { setResult(await api("/api/audit/verify")); await reload(); })}><ShieldCheck className="size-4" aria-hidden />Verify</button>
      </div>
      {(error ?? failed) && <div className="p-4"><ErrorNote error={error ?? failed} /></div>}
      {!first ? <div className="h-96" role="status" aria-label="Loading" /> : !events.length ? <Empty icon={Search}>No event matches</Empty> : (
        <ul className="rows">{events.map((e) => (
          <li key={e.seq}><details className="group">
            <summary className="flex items-center gap-3.5 px-6 py-3 transition hover:bg-well -outline-offset-2 max-sm:px-4.5">
              <span className="avatar">{initials(person(e.actor))}</span>
              <span className="min-w-0 flex-1"><span className="block font-medium break-words">{ACTION[e.action] ?? e.action.replace(/[._]/g, " ").replace(/^./, (c) => c.toUpperCase())}</span><span className="block text-xs break-words text-mute">{person(e.actor)}{e.resource_id && `, ${e.resource_id}`}</span></span>
              {e.outcome !== "success" && <Badge tone="bad">{e.outcome}</Badge>}
              <span className="text-right text-xs text-mute"><span className="block whitespace-nowrap">{when(e.ts)}</span>{e.seq}</span><ChevronDown className="size-4 shrink-0 text-mute transition group-open:rotate-180" aria-hidden />
            </summary>
            <pre className="mx-6 mb-4 overflow-x-auto rounded-[14px] border border-line bg-well p-4 font-sans text-sm break-all whitespace-pre-wrap max-sm:mx-4.5">{JSON.stringify({ ...e.details, ip: e.ip, hash: e.hash }, null, 1)}</pre>
          </details></li>
        ))}</ul>
      )}
      {(first?.length ?? 0) >= 60 && <div className="border-t border-line p-4 text-center"><button className="btn btn-sm" disabled={busy || events.at(-1)?.seq === 1} onClick={more}>Older</button></div>}
    </section>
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
  if (!data) return <Loading lines={9} />;
  const { rag, fraud: f } = data, max = f.feature_importance[0].importance;
  return (
    <div className="grid items-start gap-5 xl:grid-cols-2">
      <Section title="Fraud model" icon={Target} aside={<Badge>{num(f.test_rows)} test transactions</Badge>}>
        <ul className="grid gap-5">
          <Versus name="PR-AUC" a={f.model.pr_auc} b={f.rules_baseline.pr_auc} show={(n) => n.toFixed(3)} />
          <Versus name="ROC-AUC" a={f.model.roc_auc} b={f.rules_baseline.roc_auc} show={(n) => n.toFixed(3)} />
          <Versus name="Precision" a={f.model.at_alert_threshold.precision} b={f.rules_baseline.at_0_5.precision} show={(n) => pct(n, 0)} />
          <Versus name="Recall" a={f.model.at_alert_threshold.recall} b={f.rules_baseline.at_0_5.recall} show={(n) => pct(n, 0)} />
        </ul>
      </Section>
      <Section title="What drives the score" icon={ListOrdered}>
        <ul className="grid gap-3">{f.feature_importance.map((x) => <Bar key={x.feature} text={x.label} share={x.importance / max} value={pct(x.importance, 0)} />)}</ul>
      </Section>
      {rag && <>
        <Section title="Document answers" icon={ShieldCheck} aside={<Badge>{rag.answers.questions} test questions, offline</Badge>}>
          <dl className="grid grid-cols-2 gap-3">{([["Every key fact present", "answer_accuracy"], ["Citation points to the right document", "citation_precision"], ["Unanswerable questions declined", "abstain_unanswerable"], ["Answerable questions declined", "false_refusal_rate"]] as const).map(([t, k]) =>
            <div key={k} className="well flex flex-col justify-between gap-2"><dt className="text-sm text-mute">{t}</dt><dd className="text-2xl font-semibold tracking-tight">{pct(rag.answers[k])}</dd></div>)}</dl>
        </Section>
        <Section flush title="Passage search" icon={FileSearch}>
          <div className="overflow-x-auto"><table className="table"><thead><tr><th>Method</th><th className="r">Top 1</th><th className="r">Top 5</th><th className="r">MRR</th></tr></thead><tbody>{Object.entries(rag.retrieval).map(([k, m]) => <tr key={k}><td className="font-medium">{METHOD[k] ?? k}</td><td className="r">{pct(m["passage_hit@1"])}</td><td className="r">{pct(m["passage_hit@5"])}</td><td className="r">{m.mrr.toFixed(3)}</td></tr>)}</tbody></table></div>
        </Section>
      </>}
    </div>
  );
}

function Bar({ text, share, value, plain }: { text: ReactNode; share: number; value: string; plain?: boolean }) {
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_minmax(80px,38%)_48px] items-center gap-3"><span className={`min-w-0 ${plain ? "text-mute" : ""}`}>{text}</span>
      <span aria-hidden className="h-2.5 rounded-full bg-ink/6"><span className={`block h-full rounded-full ${plain ? "bg-[#a9b7b0]" : "bg-(image:--coin)"}`} style={{ width: `${share * 100}%` }} /></span><span className="text-right text-sm font-semibold">{value}</span></li>
  );
}
const Versus = ({ name, a, b, show }: { name: string; a: number; b: number; show: (n: number) => string }) => (
  <li><h3 className="mb-1.5 text-base">{name}</h3><ul className="grid gap-1"><Bar text="Model" share={a} value={show(a)} /><Bar plain text="Rules" share={b} value={show(b)} /></ul></li>
);
