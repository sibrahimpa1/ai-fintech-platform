import { useEffect, useRef, useState } from "react";
import { del, post, type Contribution } from "../api";
import { useAuth } from "../auth";
import { Drivers } from "../components/CaseFile";
import { ErrorNote, Label, Loading, Section, Status, useToast } from "../components/ui";
import { day, num, pct, person, usd } from "../format";
import { useAction, useApi, useDebounced } from "../hooks";

interface Rule { review_threshold: number; block_threshold: number; min_review_amount: number }
interface Assume { review_cost: number; false_block_cost: number; reviews_per_day: number; review_catch_rate: number }
interface Result extends Rule { cost: number; fraud_total: number; fraud_loss: number; catch_rate: number; value_stopped_rate: number; false_blocks: number; customers_interrupted: number; queue_per_day: number; busiest_day: number; not_reached: number }
interface Range { value: number; low: number; high: number }
interface Point { review_threshold: number; cost: number; fraud_loss: number; queue_per_day: number }
interface Sim { window: { from: string; to: string }; candidate: Result; current: Result & { version: number }; saving: Range; recommended: Rule & { cost: number; saving: Range }; curve: Point[] }
interface Version extends Rule { version: number; status: string; note: string | null; proposed_by: string; proposed_at: string; activated_at: string | null; assumptions: Assume; simulation: { saving?: Range }; can_sign?: boolean; why_not?: string | null; can_withdraw?: boolean }
interface Policy { active: Version; versions: Version[]; defaults: Assume }

const ruleOf = (r: Rule): Rule => ({ review_threshold: r.review_threshold, block_threshold: r.block_threshold, min_review_amount: r.min_review_amount });
const same = (a: Rule, b: Rule) => a.review_threshold === b.review_threshold && a.block_threshold === b.block_threshold && a.min_review_amount === b.min_review_amount;
const range = (r: Range) => `${usd(r.low)} to ${usd(r.high)}`;

export default function FraudPolicy() {
  const policy = useApi<Policy>("/api/fraud/policy");
  if (policy.error) return <div className="p-4"><ErrorNote error={policy.error} retry={policy.reload} /></div>;
  if (!policy.data) return <Loading />;
  return <Desk key={policy.data.active.version} policy={policy.data} reload={policy.reload} />;
}

function Desk({ policy, reload }: { policy: Policy; reload: () => Promise<void> }) {
  const { can } = useAuth();
  const toast = useToast();
  const [rule, setRule] = useState<Rule>(ruleOf(policy.active));
  const [assume, setAssume] = useState<Assume>({ ...policy.defaults, ...policy.active.assumptions });
  const [sim, setSim] = useState<Sim | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const propose = useAction();
  const wanted = useDebounced(JSON.stringify({ ...rule, assumptions: assume }), 200);
  useEffect(() => {
    const abort = new AbortController();
    post<Sim>("/api/fraud/policy/simulate", JSON.parse(wanted), abort.signal).then((s) => { setSim(s); setError(null); })
      .catch((e: Error) => e.name !== "AbortError" && setError(e.message));
    return () => abort.abort();
  }, [wanted]);
  const open = policy.versions.find((v) => v.status === "proposed");
  const changed = !same(rule, policy.active);
  const set = (patch: Partial<Rule>) => setRule((r) => ({ ...r, ...patch }));
  const submit = () => propose.run(async () => {
    const v = await post<Version>("/api/fraud/policy", { ...rule, assumptions: assume, note });
    setNote("");
    await reload();
    toast(`Version ${v.version} proposed`, () => void del(`/api/fraud/policy/${v.version}`).then(reload));
  });
  return (
    <div className="mx-auto max-w-[1360px] px-4 py-5 lg:px-6">
      <h1 className="mb-4 text-xl">Fraud policy</h1>
      {open && <Proposal version={open} reload={reload} />}
      <div className="grid gap-8 lg:grid-cols-[280px_minmax(0,1fr)]">
        <div className="space-y-5">
          <Threshold label="Review from score" value={rule.review_threshold} max={rule.block_threshold - 0.01} onChange={(v) => set({ review_threshold: v })} />
          <Threshold label="Block from score" value={rule.block_threshold} min={rule.review_threshold + 0.01} max={0.99} onChange={(v) => set({ block_threshold: v })} />
          <Label text="Skip reviews below, $"><Num value={rule.min_review_amount} max={100000} onChange={(v) => set({ min_review_amount: v })} /></Label>
          <div className="flex flex-wrap gap-2">
            {sim && !same(rule, sim.recommended) && <button className="btn" onClick={() => setRule(ruleOf(sim.recommended))}>Use recommended</button>}
            {changed && <button className="btn" onClick={() => setRule(ruleOf(policy.active))}>Reset</button>}
          </div>
          <fieldset className="grid grid-cols-2 gap-3 border-t border-rule pt-4">
            <legend className="sr-only">Assumptions</legend>
            <Label text="Cost of a review, $"><Num value={assume.review_cost} max={1000} onChange={(v) => setAssume({ ...assume, review_cost: v })} /></Label>
            <Label text="Wrong block, $"><Num value={assume.false_block_cost} max={10000} onChange={(v) => setAssume({ ...assume, false_block_cost: v })} /></Label>
            <Label text="Reviews a day"><Num value={assume.reviews_per_day} max={5000} step={1} onChange={(v) => setAssume({ ...assume, reviews_per_day: Math.round(v) })} /></Label>
            <Label text="Caught in review, %"><Num value={Math.round(assume.review_catch_rate * 100)} max={100} step={1} onChange={(v) => setAssume({ ...assume, review_catch_rate: v / 100 })} /></Label>
          </fieldset>
          {can("workflows:start") && !open && changed && (
            <form className="space-y-3 border-t border-rule pt-4" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
              <Label text="Reason for the change"><textarea className="area" rows={2} required minLength={3} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} /></Label>
              <ErrorNote error={propose.error} />
              <button className="btn btn-primary w-full" disabled={propose.busy || note.trim().length < 3 || !!error}>Propose version {policy.versions[0].version + 1}</button>
            </form>
          )}
        </div>
        <div className="min-w-0">
          <ErrorNote error={error} />
          {sim ? <Outcome sim={sim} changed={changed} /> : <Loading />}
        </div>
      </div>
      <div className="mt-8 grid gap-x-8 lg:grid-cols-2">
        <Section title="Versions">
          <div className="overflow-x-auto"><table className="w-full"><thead><tr><th>Version</th><th>Review</th><th>Block</th><th>By</th><th>Status</th></tr></thead><tbody>
            {policy.versions.map((v) => (
              <tr key={v.version}><td className="cell"><button className="link" title="Load these thresholds" onClick={() => setRule(ruleOf(v))}>{v.version}</button>{v.note && <span className="block text-sm text-mute">{v.note}</span>}</td><td className="cell">{v.review_threshold}</td><td className="cell">{v.block_threshold}</td><td className="cell">{person(v.proposed_by)}<span className="block whitespace-nowrap text-sm text-mute">{day(v.activated_at ?? v.proposed_at)}</span></td><td className="cell"><Status value={v.status} /></td></tr>
            ))}</tbody></table></div>
        </Section>
        {can("workflows:start") && <Score />}
      </div>
    </div>
  );
}

function Num({ value, onChange, max, step = "any" }: { value: number; onChange: (v: number) => void; max: number; step?: number | "any" }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText((t) => (Number(t) === value ? t : String(value))), [value]);
  return <input className="field" type="number" min={0} max={max} step={step} value={text} onBlur={() => setText(String(value))}
    onChange={(e) => { setText(e.target.value); const v = Number(e.target.value); if (e.target.value !== "" && v >= 0 && v <= max) onChange(v); }} />;
}

function Threshold({ label, value, onChange, min = 0.01, max }: { label: string; value: number; onChange: (v: number) => void; min?: number; max: number }) {
  const clamp = (v: number) => Math.round(Math.min(max, Math.max(min, v)) * 1000) / 1000;
  return (
    <label className="block"><span className="mb-1 flex justify-between text-mute">{label}<span className="font-medium text-ink">{value.toFixed(2)}</span></span>
      <input type="range" className="w-full" min={0.01} max={0.99} step={0.01} value={value} onChange={(e) => onChange(clamp(+e.target.value))} /></label>
  );
}

function Outcome({ sim, changed }: { sim: Sim; changed: boolean }) {
  const { candidate: c, current: a, saving } = sim;
  const rows: [string, (r: Result) => string, (r: Result) => number, boolean][] = [
    ["Total cost", (r) => usd(r.cost), (r) => r.cost, true],
    ["Fraud lost", (r) => usd(r.fraud_loss), (r) => r.fraud_loss, true],
    ["Fraud caught", (r) => pct(r.catch_rate), (r) => r.catch_rate, false],
    ["Fraud value stopped", (r) => pct(r.value_stopped_rate), (r) => r.value_stopped_rate, false],
    ["Good customers blocked", (r) => num(r.customers_interrupted), (r) => r.customers_interrupted, true],
    ["Reviews a day", (r) => `${r.queue_per_day}, up to ${r.busiest_day}`, (r) => r.queue_per_day, true],
    ["Reviews not reached", (r) => num(r.not_reached), (r) => r.not_reached, true],
  ];
  return (
    <>
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <h2 className="text-lg">{!changed ? `Version ${a.version}, last 30 days` : saving.value >= 0 ? `Saves ${usd(saving.value)} in 30 days` : `Costs ${usd(-saving.value)} more in 30 days`}</h2>
        <span className="text-mute">{changed && <>90% interval {range(saving)}. </>}{day(sim.window.from)} to {day(sim.window.to)}</span>
      </div>
      <Curve sim={sim} />
      <table className="mt-5 w-full"><thead><tr><th /><th className="!text-right">Version {a.version}</th>{changed && <th className="!text-right">Draft</th>}</tr></thead><tbody>
        {rows.map(([name, show, value, lowerBetter]) => {
          const diff = value(c) - value(a), good = lowerBetter ? diff < 0 : diff > 0;
          return <tr key={name}><td className="cell">{name}</td><td className="cell text-right">{show(a)}</td>{changed && <td className={`cell text-right ${diff === 0 ? "" : good ? "font-medium text-ok" : "font-medium text-bad"}`}>{show(c)}</td>}</tr>;
        })}
      </tbody></table>
    </>
  );
}

/** Total cost by review threshold, split into fraud lost and the cost of working and blocking. */
function Curve({ sim }: { sim: Sim }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(720);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(280, e.contentRect.width)));
    ro.observe(box.current!);
    return () => ro.disconnect();
  }, []);
  const H = 240, L = 52, R = 12, T = 28, B = 36, pts = sim.curve;
  const top = Math.max(...pts.map((p) => p.cost)) * 1.05;
  // The interesting thresholds are small, so the axis is logarithmic.
  const x = (v: number) => L + (Math.log(v / 0.01) / Math.log(0.9 / 0.01)) * (width - L - R);
  const y = (v: number) => T + (1 - v / top) * (H - T - B);
  const line = (f: (p: Point) => number) => pts.map((p, i) => `${i ? "L" : "M"}${x(p.review_threshold)} ${y(f(p))}`).join("");
  const area = `${line((p) => p.fraud_loss)}L${x(pts.at(-1)!.review_threshold)} ${y(0)}L${x(pts[0].review_threshold)} ${y(0)}Z`;
  const tick = 10 ** Math.floor(Math.log10(top)) / (top / 10 ** Math.floor(Math.log10(top)) < 3 ? 2 : 1);
  const ticks = Array.from({ length: Math.floor(top / tick) + 1 }, (_, i) => i * tick);
  const h = hover == null ? null : pts[hover];
  const mark = (v: number, text: string, cls: string, up: boolean) => {
    const px = x(Math.min(0.9, Math.max(0.01, v))), right = px > width - 90;
    return <g className={cls}><line x1={px} x2={px} y1={T - (up ? 14 : 2)} y2={H - B} stroke="currentColor" strokeWidth="1.5" /><text x={px + (right ? -4 : 4)} y={up ? 12 : 24} textAnchor={right ? "end" : "start"} fontSize="12" fill="currentColor">{text}</text></g>;
  };
  const changed = sim.candidate.review_threshold !== sim.current.review_threshold;
  return (
    <div ref={box} className="relative">
      <svg width={width} height={H} className="block" role="img" aria-label={`Cost by review threshold. Lowest at ${pts.reduce((a, b) => (b.cost < a.cost ? b : a)).review_threshold}.`}
        onPointerLeave={() => setHover(null)} onPointerMove={(e) => {
          const px = e.nativeEvent.offsetX;
          setHover(pts.reduce((best, p, i) => (Math.abs(x(p.review_threshold) - px) < Math.abs(x(pts[best].review_threshold) - px) ? i : best), 0));
        }}>
        {ticks.map((t) => <g key={t}><line x1={L} x2={width - R} y1={y(t)} y2={y(t)} stroke="var(--color-rule)" /><text x={L - 6} y={y(t) + 4} textAnchor="end" fontSize="12" fill="var(--color-mute)">${num(t / 1000)}k</text></g>)}
        {[0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 0.9].map((t) => <text key={t} x={x(t)} y={H - B + 16} textAnchor="middle" fontSize="12" fill="var(--color-mute)">{t}</text>)}
        <path d={area} fill="var(--color-bad-soft)" /><path d={line((p) => p.cost)} fill="none" stroke="var(--color-ink)" strokeWidth="2" />
        {mark(sim.current.review_threshold, `Version ${sim.current.version}`, "text-mute", true)}
        {changed && mark(sim.candidate.review_threshold, "Draft", "text-ink", false)}
        {h && <circle cx={x(h.review_threshold)} cy={y(h.cost)} r="4" fill="var(--color-ink)" />}
      </svg>
      <div className="flex flex-wrap justify-between gap-x-4 text-sm text-mute">
        <span className="flex gap-4"><span><span aria-hidden className="mr-1.5 inline-block h-0.5 w-4 bg-ink align-middle" />Total cost</span><span><span aria-hidden className="mr-1.5 inline-block size-3 bg-bad-soft align-middle" />Fraud lost</span></span>
        <span>{h ? `${h.review_threshold}: ${usd(h.cost)}, ${usd(h.fraud_loss)} lost, ${h.queue_per_day} reviews a day` : "Review from score"}</span>
      </div>
    </div>
  );
}

function Proposal({ version: v, reload }: { version: Version; reload: () => Promise<void> }) {
  const { busy, error, run } = useAction();
  const toast = useToast();
  const settle = (approve: boolean) => run(async () => { await post(`/api/fraud/policy/${v.version}/decision`, { approve }); await reload(); toast(approve ? `Version ${v.version} is active` : "Rejected"); });
  return (
    <section aria-label="Open proposal" className="mb-6 flex flex-wrap items-center justify-between gap-4 bg-band p-4">
      <div className="min-w-0"><h2 className="text-lg">Version {v.version}: review from {v.review_threshold}, block from {v.block_threshold}</h2>
        <p className="text-mute">{v.note}. {person(v.proposed_by)}, {day(v.proposed_at)}{v.simulation.saving && `. Saving ${usd(v.simulation.saving.value)} in 30 days (${range(v.simulation.saving)})`}</p>
        <ErrorNote error={error} /></div>
      <div className="flex gap-2">
        {v.can_sign && <><button className="btn btn-primary" disabled={busy} onClick={() => settle(true)}>Activate</button><button className="btn" disabled={busy} onClick={() => settle(false)}>Reject</button></>}
        {v.can_withdraw && <button className="btn" disabled={busy} onClick={() => run(async () => { await del(`/api/fraud/policy/${v.version}`); await reload(); })}>Withdraw</button>}
        {!v.can_sign && !v.can_withdraw && <span className="text-mute">{v.why_not}</span>}
      </div>
    </section>
  );
}

function Score() {
  const { busy, error, run } = useAction();
  const [form, setForm] = useState({ account_id: "A-1030-CA", amount: "1290", merchant: "VoltBox Electronics", category: "electronics", channel: "online", country: "RO", new_device: true });
  const [res, setRes] = useState<{ score: number; decision: string; policy_version: number; contributions: Contribution[] } | null>(null);
  const text = (k: "account_id" | "amount" | "merchant" | "country") => ({ className: "field", required: true, value: form[k], onChange: (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: k === "country" ? e.target.value.toUpperCase() : e.target.value }) });
  return (
    <Section title="Try a transaction">
      <form className="grid grid-cols-2 gap-3 sm:grid-cols-3" onSubmit={(e) => { e.preventDefault(); void run(async () => setRes(await post("/api/transactions", { ...form, amount: Number(form.amount) }))); }}>
        <Label text="Account"><input {...text("account_id")} maxLength={14} /></Label>
        <Label text="Amount, $"><input {...text("amount")} type="number" min={0.01} step="any" /></Label>
        <Label text="Merchant"><input {...text("merchant")} maxLength={120} /></Label>
        <Label text="Category"><select className="field" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>{["groceries", "dining", "shopping", "electronics", "travel", "gift_cards", "crypto", "cash"].map((c) => <option key={c} value={c}>{c.replace("_", " ")}</option>)}</select></Label>
        <Label text="Country"><input {...text("country")} pattern="[A-Z]{2}" maxLength={2} /></Label>
        <label className="flex items-center gap-2 self-end pb-1.5"><input type="checkbox" checked={form.new_device} onChange={(e) => setForm({ ...form, new_device: e.target.checked })} />New device</label>
        <div className="col-span-full"><button className="btn" disabled={busy}>Score</button></div>
      </form>
      <div className="mt-3" aria-live="polite"><ErrorNote error={error} />
        {res && <><p className="mb-2 font-medium"><span className={res.decision === "block" ? "text-bad" : res.decision === "review" ? "text-warn" : "text-ok"}>{{ block: "Block", review: "Review", allow: "Allow" }[res.decision]}</span>, score {res.score.toFixed(2)}, version {res.policy_version}</p><Drivers items={res.contributions} /></>}</div>
    </Section>
  );
}
