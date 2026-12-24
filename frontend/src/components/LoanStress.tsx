import { Gauge, RotateCcw, Sparkles } from "lucide-react";
import { useEffect, useState } from "react";
import { post } from "../api";
import { pct, usd } from "../format";
import { useDebounced } from "../hooks";
import { Badge, ErrorNote, Label, Mark, Section } from "./ui";

interface Cell { dti: number; residual: number; band: "pass" | "review" | "fail" }
interface Offer { amount: number; term_months: number; apr: number; tier: string; monthly_payment: number; dti: number }
interface Sim extends Offer {
  requested: { amount: number; term_months: number }; residual: number; income: number; debt: number;
  checks: { key: string; check: string; value: string; passed: boolean; hard: boolean }[];
  stress: { income_shocks: number[]; debt_shocks: number[]; grid: Cell[][]; income_drop_to_limit: number };
  best_offer: Offer | null;
}
const BAND = { pass: "bg-good-soft text-good", review: "bg-warn-soft text-warn", fail: "bg-bad-soft text-bad" };

export default function LoanStress({ id, settled }: { id: string; settled: boolean }) {
  const [sim, setSim] = useState<Sim | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [offer, setOffer] = useState<{ amount: number; term: number } | null>(null);
  const wanted = useDebounced(offer, 150);
  useEffect(() => {
    const abort = new AbortController();
    post<Sim>(`/api/loans/${id}/simulate`, wanted ? { amount: wanted.amount, term_months: wanted.term } : {}, abort.signal)
      .then((s) => { setSim(s); setError(null); })
      .catch((e: Error) => e.name !== "AbortError" && setError(e.message));
    return () => abort.abort();
  }, [id, wanted]);

  if (!sim) return <Section title="Affordability" icon={Gauge}>{error ? <ErrorNote error={error} /> : <div className="h-72 animate-pulse rounded-[14px] bg-well" />}</Section>;
  const amount = offer?.amount ?? sim.amount, term = offer?.term ?? sim.term_months;
  const changed = amount !== sim.requested.amount || term !== sim.requested.term_months;
  const failed = sim.checks.filter((c) => !c.passed && c.key !== "auto_limit");
  const best = sim.best_offer;
  const tone = sim.dti > 0.43 ? "bad" : sim.dti > 0.36 ? "warn" : "good";
  return (
    <Section title="Affordability" icon={Gauge} aside={changed && <button className="btn btn-sm" onClick={() => setOffer(null)}><RotateCcw className="size-3.5" aria-hidden />Requested terms</button>}>
      <ErrorNote error={error} />
      <div className="grid gap-6 lg:grid-cols-[250px_minmax(0,1fr)]">
        <div className="grid content-start gap-4">
          <Label text={<span className="flex justify-between">Amount<span className="text-base font-semibold text-ink">{usd(amount)}</span></span>}><input type="range" className="w-full" min={1000} max={75000} step={500} value={amount} onChange={(e) => setOffer({ amount: +e.target.value, term })} /></Label>
          <Label text="Term"><select className="field" value={term} onChange={(e) => setOffer({ amount, term: +e.target.value })}>{[...new Set([12, 24, 36, 48, 60, term])].map((t) => <option key={t} value={t}>{t} months</option>)}</select></Label>
          <dl className="grid grid-cols-2 gap-2.5">
            <div className="well p-3"><dt className="text-xs text-mute">Payment</dt><dd className="text-lg font-semibold">{usd(sim.monthly_payment)}</dd></div>
            <div className="well p-3"><dt className="text-xs text-mute">APR estimate</dt><dd className="text-lg font-semibold">{pct(sim.apr, 2)}</dd></div>
          </dl>
          <div>
            <div className="flex items-center justify-between text-sm"><span className="text-mute">Debt to income</span><Badge tone={tone}>{pct(sim.dti)}</Badge></div>
            {/* 36% is the standard, 43% the limit; the bar ends at 60%. */}
            <div className="relative mt-2 h-2.5 rounded-full bg-ink/6" aria-hidden>
              <span className={`absolute inset-y-0 left-0 rounded-full transition-[width] ${{ good: "bg-accent-2", warn: "bg-[#d97706]", bad: "bg-bad" }[tone]}`} style={{ width: `${Math.min(100, (sim.dti / 0.6) * 100)}%` }} />
              {[0.36, 0.43].map((v) => <span key={v} className="absolute -inset-y-1 w-0.5 rounded bg-ink/45" style={{ left: `${(v / 0.6) * 100}%` }} />)}
            </div>
          </div>
          <ul className="grid gap-2 text-sm">
            {failed.map((c) => <li key={c.key} className="flex gap-2.5"><Mark status={c.hard ? "fail" : "warn"} /><span>{c.check}</span></li>)}
            {!failed.length && <li className="flex gap-2.5"><Mark status="ok" />Within policy</li>}
          </ul>
          {best && !settled && (best.amount !== sim.requested.amount || best.term_months !== sim.requested.term_months) &&
            <button className="btn w-full" onClick={() => setOffer({ amount: best.amount, term: best.term_months })}><Sparkles className="size-4 text-accent" aria-hidden />Best offer: {usd(best.amount)}, {best.term_months} mo</button>}
          {!best && <p className="text-sm text-mute">No offer passes policy</p>}
        </div>
        <div className="min-w-0">
          <table className="w-full table-fixed border-separate border-spacing-1 text-center text-sm max-sm:text-xs">
            <caption className="mb-1.5 text-left text-xs text-mute">DTI if income falls (across) and other debt payments rise (down)</caption>
            <thead><tr><th className="w-11"><span className="sr-only">Debt</span></th>{sim.stress.income_shocks.map((s) => <th key={s} className="pb-1 text-xs font-medium text-mute" scope="col">{s ? `−${s * 100}%` : "0%"}</th>)}</tr></thead>
            <tbody>
              {sim.stress.grid.map((row, i) => (
                <tr key={i}><th scope="row" className="pr-1 text-right text-xs font-medium text-mute">{sim.stress.debt_shocks[i] ? `+${sim.stress.debt_shocks[i] * 100}%` : "0%"}</th>
                  {row.map((c, j) => <td key={j} className={`rounded-xl py-3.5 font-semibold transition-colors ${BAND[c.band]}`}>{pct(c.dti)}</td>)}</tr>
              ))}
            </tbody>
          </table>
          <p className="mt-3 text-sm text-mute">{sim.stress.income_drop_to_limit > 0 ? `Reaches the 43% limit if income falls ${pct(sim.stress.income_drop_to_limit)}` : "Already above the 43% limit"}</p>
        </div>
      </div>
    </Section>
  );
}
