import { ArrowDownRight, ArrowUpRight, Check, CreditCard, History, Minus, RotateCcw, SlidersHorizontal, Sparkles, X } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { del, post, type Contribution } from "../api";
import { useAuth } from "../auth";
import { Drivers } from "../components/CaseFile";
import { curve, Legend, steps, useWidth } from "../components/charts";
import { Badge, ErrorNote, Label, Loading, PageHead, Ring, Section, Status, useToast } from "../components/ui";
import { compact, day, num, pct, person, usd } from "../format";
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
  if (policy.error) return <ErrorNote error={policy.error} retry={policy.reload} />;
  if (!policy.data) return <Loading lines={10} />;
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
    <div className="grid gap-5">
      <PageHead title="Fraud policy" note={`Version ${policy.active.version} is active`}>
        {changed && <button className="btn" onClick={() => setRule(ruleOf(policy.active))}><RotateCcw className="size-4" aria-hidden />Reset</button>}
        {sim && !same(rule, sim.recommended) && <button className="btn btn-primary" onClick={() => setRule(ruleOf(sim.recommended))}><Sparkles className="size-4" aria-hidden />Use recommended</button>}
      </PageHead>
      {open && <Proposal version={open} reload={reload} />}
      <div className="grid items-start gap-5 xl:grid-cols-[320px_minmax(0,1fr)]">
        <Section title="Thresholds" icon={SlidersHorizontal}>
          <div className="grid gap-5">
            <Threshold label="Review from score" value={rule.review_threshold} max={rule.block_threshold - 0.01} onChange={(v) => set({ review_threshold: v })} />
            <Threshold label="Block from score" value={rule.block_threshold} min={rule.review_threshold + 0.01} max={0.99} onChange={(v) => set({ block_threshold: v })} />
            <Zones rule={rule} />
            <Label text="Skip reviews below, $"><Num value={rule.min_review_amount} max={100000} onChange={(v) => set({ min_review_amount: v })} /></Label>
            <fieldset className="grid grid-cols-2 gap-3 border-t border-line pt-5">
              <legend className="sr-only">Assumptions</legend>
              <Label text="Cost of a review, $"><Num value={assume.review_cost} max={1000} onChange={(v) => setAssume({ ...assume, review_cost: v })} /></Label>
              <Label text="Wrong block, $"><Num value={assume.false_block_cost} max={10000} onChange={(v) => setAssume({ ...assume, false_block_cost: v })} /></Label>
              <Label text="Reviews a day"><Num value={assume.reviews_per_day} max={5000} step={1} onChange={(v) => setAssume({ ...assume, reviews_per_day: Math.round(v) })} /></Label>
              <Label text="Caught in review, %"><Num value={Math.round(assume.review_catch_rate * 100)} max={100} step={1} onChange={(v) => setAssume({ ...assume, review_catch_rate: v / 100 })} /></Label>
            </fieldset>
            {can("workflows:start") && !open && changed && (
              <form className="enter grid gap-3 border-t border-line pt-5" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
                <Label text="Reason for the change"><textarea className="field" rows={2} required minLength={3} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} /></Label>
                <ErrorNote error={propose.error} />
                <button className="btn btn-primary w-full" disabled={propose.busy || note.trim().length < 3 || !!error}>Propose version {policy.versions[0].version + 1}</button>
              </form>
            )}
          </div>
        </Section>
        <div className="grid min-w-0 gap-5">
          <ErrorNote error={error} />
          {sim ? <Outcome sim={sim} changed={changed} /> : !error && <Loading lines={9} />}
        </div>
      </div>
      <div className="grid items-start gap-5 xl:grid-cols-2">
        <Section flush title="Versions" icon={History}>
          <div className="overflow-x-auto"><table className="table"><thead><tr><th>Version</th><th className="r">Review</th><th className="r">Block</th><th>Status</th></tr></thead><tbody>
            {policy.versions.map((v) => (
              <tr key={v.version}><td><button className="link" title="Load these thresholds" onClick={() => setRule(ruleOf(v))}>Version {v.version}</button><span className="block text-xs text-mute">{v.note && `${v.note}. `}{person(v.proposed_by)}, {day(v.activated_at ?? v.proposed_at)}</span></td><td className="r">{v.review_threshold}</td><td className="r">{v.block_threshold}</td><td><Status value={v.status} /></td></tr>
            ))}</tbody></table></div>
        </Section>
        {can("workflows:start") && <Score />}
      </div>
    </div>
  );
}

/** What happens to a payment at each score. */
function Zones({ rule }: { rule: Rule }) {
  const zones = [["Allow", rule.review_threshold, "bg-good-soft text-good"], ["Review", rule.block_threshold - rule.review_threshold, "bg-warn-soft text-warn"], ["Block", 1 - rule.block_threshold, "bg-bad-soft text-bad"]] as const;
  return <div className="flex h-8 gap-1 text-xs font-medium" aria-hidden>{zones.map(([text, share, cls]) => <span key={text} className={`grid min-w-1 place-items-center overflow-hidden rounded-lg transition-[flex-grow] ${cls}`} style={{ flex: `${share} 1 0` }}>{share > 0.17 && text}</span>)}</div>;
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
    <label className="block"><span className="mb-2 flex items-center justify-between text-sm text-mute">{label}<span className="text-xl font-semibold tracking-tight text-ink">{value.toFixed(2)}</span></span>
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
    ["Reviews a day", (r) => String(r.queue_per_day), (r) => r.queue_per_day, true],
    ["Busiest day", (r) => num(r.busiest_day), (r) => r.busiest_day, true],
    ["Reviews not reached", (r) => num(r.not_reached), (r) => r.not_reached, true],
  ];
  const better = saving.value >= 0;
  return (
    <>
      <Section title="Cost by review threshold" aside={<Legend items={[["Total cost", "var(--color-accent)"], ["Fraud lost", "#e58a9f"]]} />}>
        <div className="mb-3 flex flex-wrap items-end gap-x-3 gap-y-1">
          <span className="text-3xl font-semibold tracking-tight">{usd(c.cost)}</span>
          {changed ? <span className="mb-1.5"><Badge tone={better ? "good" : "bad"}>{better ? "Saves" : "Costs"} {usd(Math.abs(saving.value))}{!better && " more"}</Badge></span> : null}
          <span className="mb-1 text-sm text-mute">{day(sim.window.from)} to {day(sim.window.to)}{changed && `, 90% interval ${range(saving)}`}</span>
        </div>
        <Curve sim={sim} />
      </Section>
      <dl className="grid grid-cols-2 gap-4 max-sm:gap-3 lg:grid-cols-4">
        {rows.map(([name, show, value, lowerBetter]) => {
          const diff = value(c) - value(a), good = lowerBetter ? diff < 0 : diff > 0, Icon = diff === 0 ? Minus : diff > 0 ? ArrowUpRight : ArrowDownRight;
          return (
            <div key={name} className="card p-4!"><dt className="text-xs text-mute">{name}</dt>
              <dd className="mt-1 text-xl font-semibold tracking-tight">{show(c)}</dd>
              {changed && <dd className="mt-2"><Badge tone={diff === 0 ? "mute" : good ? "good" : "bad"}><Icon className="size-3" aria-hidden />from {show(a)}</Badge></dd>}</div>
          );
        })}
      </dl>
    </>
  );
}

/** Total cost by review threshold, split into fraud lost and the cost of working and blocking. */
function Curve({ sim }: { sim: Sim }) {
  const [box, width] = useWidth(260, 720), fill = useId();
  const [hover, setHover] = useState<number | null>(null);
  const H = 280, L = 48, R = 12, T = 44, B = 26, pts = sim.curve;
  const ticks = steps(Math.max(...pts.map((p) => p.cost))), top = ticks.at(-1)!;
  // The interesting thresholds are small, so the axis is logarithmic.
  const x = (v: number) => L + (Math.log(v / 0.01) / Math.log(0.9 / 0.01)) * (width - L - R);
  const y = (v: number) => T + (1 - v / top) * (H - T - B);
  const line = (f: (p: Point) => number) => curve(pts.map((p) => [x(p.review_threshold), y(f(p))]));
  const area = (f: (p: Point) => number) => `${line(f)}L${x(pts.at(-1)!.review_threshold)} ${y(0)}L${x(pts[0].review_threshold)} ${y(0)}Z`;
  const h = hover == null ? null : pts[hover];
  const mark = (v: number, text: string, color: string, up: boolean) => {
    const px = x(Math.min(0.9, Math.max(0.01, v))), w = text.length * 7 + 16, left = Math.min(width - w, Math.max(0, px - w / 2)), ty = up ? 0 : 23;
    return <g><line x1={px} x2={px} y1={ty + 20} y2={H - B} stroke={color} strokeWidth="1.75" strokeDasharray={up ? "4 4" : undefined} /><rect x={left} y={ty} width={w} height="20" rx="10" fill={color} /><text x={left + w / 2} y={ty + 14} textAnchor="middle" fontSize="12" fontWeight="600" fill="#fff">{text}</text></g>;
  };
  const changed = sim.candidate.review_threshold !== sim.current.review_threshold;
  return (
    <div ref={box} className="relative">
      <svg width={width} height={H} className="block" role="img" aria-label={`Cost by review threshold. Lowest at ${pts.reduce((a, b) => (b.cost < a.cost ? b : a)).review_threshold}.`}
        onPointerLeave={() => setHover(null)} onPointerMove={(e) => {
          const px = e.nativeEvent.offsetX;
          setHover(pts.reduce((best, p, i) => (Math.abs(x(p.review_threshold) - px) < Math.abs(x(pts[best].review_threshold) - px) ? i : best), 0));
        }}>
        <defs><linearGradient id={fill} x1="0" x2="0" y1="0" y2="1"><stop stopColor="var(--color-accent-2)" stopOpacity="0.32" /><stop offset="1" stopColor="var(--color-accent-2)" stopOpacity="0.02" /></linearGradient></defs>
        {ticks.map((t) => <g key={t}><line x1={L} x2={width - R} y1={y(t)} y2={y(t)} stroke="var(--color-line)" /><text x={L - 8} y={y(t) + 4} textAnchor="end" fontSize="12" fill="var(--color-mute)">{compact(t)}</text></g>)}
        {[0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 0.9].map((t) => <text key={t} x={x(t)} y={H - 6} textAnchor="middle" fontSize="12" fill="var(--color-mute)">{t}</text>)}
        <path d={area((p) => p.cost)} fill={`url(#${fill})`} /><path d={area((p) => p.fraud_loss)} fill="#e58a9f" fillOpacity="0.28" />
        <path d={line((p) => p.fraud_loss)} fill="none" stroke="#e58a9f" strokeWidth="1.75" /><path d={line((p) => p.cost)} fill="none" stroke="var(--color-accent)" strokeWidth="2.5" />
        {mark(sim.current.review_threshold, `Version ${sim.current.version}`, "#64756d", true)}
        {changed && mark(sim.candidate.review_threshold, "Draft", "var(--color-accent)", false)}
        {h && <circle cx={x(h.review_threshold)} cy={y(h.cost)} r="4.5" fill="var(--color-accent)" stroke="#fff" strokeWidth="2" />}
      </svg>
      {h && (
        <div className="pointer-events-none absolute top-11 z-10 rounded-xl bg-ink px-3 py-2 text-xs text-white shadow-pop" style={x(h.review_threshold) > width / 2 ? { right: width - x(h.review_threshold) + 12 } : { left: x(h.review_threshold) + 12 }}>
          <div className="text-white/75">Review from {h.review_threshold}</div><div className="font-semibold">{usd(h.cost)}</div><div>{usd(h.fraud_loss)} lost, {h.queue_per_day} reviews a day</div>
        </div>
      )}
    </div>
  );
}

function Proposal({ version: v, reload }: { version: Version; reload: () => Promise<void> }) {
  const { busy, error, run } = useAction();
  const toast = useToast();
  const settle = (approve: boolean) => run(async () => { await post(`/api/fraud/policy/${v.version}/decision`, { approve }); await reload(); toast(approve ? `Version ${v.version} is active` : "Rejected"); });
  const buttons = v.can_sign || v.can_withdraw;
  return (
    <section aria-label="Open proposal" className="hero flex flex-wrap items-center justify-between gap-5">
      <div className="min-w-0 flex-1 basis-80"><span className="badge bg-white/18">Waiting for approval</span>
        <h2 className="mt-3 text-xl">Version {v.version}: review from {v.review_threshold}, block from {v.block_threshold}</h2>
        <p className="mt-1 text-white/90">{v.note}. {person(v.proposed_by)}, {day(v.proposed_at)}{v.simulation.saving && `. Saving ${usd(v.simulation.saving.value)} in 30 days (${range(v.simulation.saving)})`}</p>
        {error && <div className="mt-3"><ErrorNote error={error} /></div>}</div>
      {buttons ? (
        <div className="flex flex-wrap gap-2.5">
          {v.can_withdraw && <button className="btn border-0 bg-white/18 text-white hover:bg-white/28" disabled={busy} onClick={() => run(async () => { await del(`/api/fraud/policy/${v.version}`); await reload(); })}>Withdraw</button>}
          {v.can_sign && <><button className="btn border-0 bg-white/18 text-white hover:bg-white/28" disabled={busy} onClick={() => settle(false)}><X className="size-4" aria-hidden />Reject</button><button className="btn border-0 text-accent" disabled={busy} onClick={() => settle(true)}><Check className="size-4" aria-hidden />Activate</button></>}
        </div>
      ) : <span className="badge h-8 bg-white/18 px-3.5">{v.why_not}</span>}
    </section>
  );
}

function Score() {
  const { busy, error, run } = useAction();
  const [form, setForm] = useState({ account_id: "A-1030-CA", amount: "1290", merchant: "VoltBox Electronics", category: "electronics", channel: "online", country: "RO", new_device: true });
  const [res, setRes] = useState<{ score: number; decision: string; on_hold: boolean; policy_version: number; contributions: Contribution[] } | null>(null);
  const tone = res?.on_hold || res?.decision === "block" ? "bad" : res?.decision === "review" ? "warn" : "good";
  const text = (k: "account_id" | "amount" | "merchant" | "country") => ({ className: "field", required: true, value: form[k], onChange: (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: k === "country" ? e.target.value.toUpperCase() : e.target.value }) });
  return (
    <Section title="Try a transaction" icon={CreditCard}>
      <form className="grid grid-cols-2 gap-3 sm:grid-cols-3" onSubmit={(e) => { e.preventDefault(); void run(async () => setRes(await post("/api/transactions", { ...form, amount: Number(form.amount) }))); }}>
        <Label text="Account"><input {...text("account_id")} maxLength={14} /></Label>
        <Label text="Amount, $"><input {...text("amount")} type="number" min={0.01} step="any" /></Label>
        <Label text="Merchant"><input {...text("merchant")} maxLength={120} /></Label>
        <Label text="Category"><select className="field" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>{["groceries", "dining", "shopping", "electronics", "travel", "gift_cards", "crypto", "cash"].map((c) => <option key={c} value={c}>{c.replace("_", " ")}</option>)}</select></Label>
        <Label text="Country"><input {...text("country")} pattern="[A-Z]{2}" maxLength={2} /></Label>
        <label className="flex items-center gap-2 min-h-10 self-end"><input type="checkbox" checked={form.new_device} onChange={(e) => setForm({ ...form, new_device: e.target.checked })} />New device</label>
        <div className="col-span-full"><button className="btn btn-primary" disabled={busy}>Score</button></div>
      </form>
      <div aria-live="polite">{error && <div className="mt-4"><ErrorNote error={error} /></div>}
        {res && (
          <div className="enter well mt-5">
            <div className="mb-4 flex items-center gap-4"><Ring value={res.score} text={res.score.toFixed(2)} tone={tone} /><div><div className="text-xl font-semibold">{{ block: "Block", review: "Review", allow: "Allow" }[res.decision]}</div><div className="text-sm text-mute">{res.on_hold ? "Account on hold" : `Policy version ${res.policy_version}`}</div></div></div>
            <Drivers items={res.contributions} />
          </div>
        )}</div>
    </Section>
  );
}
