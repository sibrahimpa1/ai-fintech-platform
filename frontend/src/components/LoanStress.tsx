import { useEffect, useState } from "react";
import { post } from "../api";
import { pct, usd } from "../format";
import { useDebounced } from "../hooks";
import { ErrorNote, Label, Loading, Mark, Section } from "./ui";

interface Cell { dti: number; residual: number; band: "pass" | "review" | "fail" }
interface Offer { amount: number; term_months: number; apr: number; tier: string; monthly_payment: number; dti: number }
interface Sim extends Offer {
  requested: { amount: number; term_months: number }; residual: number; income: number; debt: number;
  checks: { key: string; check: string; value: string; passed: boolean; hard: boolean }[];
  stress: { income_shocks: number[]; debt_shocks: number[]; grid: Cell[][]; income_drop_to_limit: number };
  best_offer: Offer | null;
}
const BAND = { pass: "bg-ok-soft text-ok", review: "bg-warn-soft text-warn", fail: "bg-bad-soft text-bad" };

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

  if (!sim) return <Section title="Affordability">{error ? <ErrorNote error={error} /> : <Loading lines={4} />}</Section>;
  const amount = offer?.amount ?? sim.amount, term = offer?.term ?? sim.term_months;
  const changed = amount !== sim.requested.amount || term !== sim.requested.term_months;
  const failed = sim.checks.filter((c) => !c.passed && c.key !== "auto_limit");
  const best = sim.best_offer;
  return (
    <Section title="Affordability" aside={changed && <button className="link" onClick={() => setOffer(null)}>Back to request</button>}>
      <ErrorNote error={error} />
      <div className="grid gap-6 md:grid-cols-[220px_minmax(0,1fr)]">
        <div className="space-y-3">
          <Label text={`Amount: ${usd(amount)}`}><input type="range" className="w-full" min={1000} max={75000} step={500} value={amount} onChange={(e) => setOffer({ amount: +e.target.value, term })} /></Label>
          <Label text="Term"><select className="field" value={term} onChange={(e) => setOffer({ amount, term: +e.target.value })}>{[...new Set([12, 24, 36, 48, 60, term])].map((t) => <option key={t} value={t}>{t} months</option>)}</select></Label>
          <dl className="grid grid-cols-2 gap-y-1">
            <dt className="text-mute">Payment</dt><dd className="text-right">{usd(sim.monthly_payment, 2)}</dd>
            <dt className="text-mute">APR estimate</dt><dd className="text-right">{pct(sim.apr, 2)}</dd>
            <dt className="text-mute">DTI</dt><dd className="text-right font-medium">{pct(sim.dti)}</dd>
          </dl>
          <ul className="space-y-1">
            {failed.map((c) => <li key={c.key} className="flex gap-2"><Mark status={c.hard ? "fail" : "warn"} /><span>{c.check}</span></li>)}
            {!failed.length && <li className="flex gap-2"><Mark status="ok" />Within policy</li>}
          </ul>
          {best && !settled && (best.amount !== sim.requested.amount || best.term_months !== sim.requested.term_months) &&
            <button className="btn w-full" onClick={() => setOffer({ amount: best.amount, term: best.term_months })}>Best offer: {usd(best.amount)}, {best.term_months} mo</button>}
          {!best && <p className="text-mute">No offer passes policy</p>}
        </div>
        <div className="min-w-0">
          <table className="w-full table-fixed text-center">
            <caption className="mb-1 text-left text-sm text-mute">DTI if income falls (across) and other debt payments rise (down)</caption>
            <thead><tr><th className="w-14" /><>{sim.stress.income_shocks.map((s) => <th key={s} className="!text-center" scope="col">{s ? `−${s * 100}%` : "0%"}</th>)}</></tr></thead>
            <tbody>
              {sim.stress.grid.map((row, i) => (
                <tr key={i}><th scope="row" className="!border-0">{sim.stress.debt_shocks[i] ? `+${sim.stress.debt_shocks[i] * 100}%` : "0%"}</th>
                  {row.map((c, j) => <td key={j} className="p-0.5"><span className={`block py-2 ${BAND[c.band]}`}>{pct(c.dti)}</span></td>)}</tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2 text-mute">{sim.stress.income_drop_to_limit > 0 ? `Reaches the 43% limit if income falls ${pct(sim.stress.income_drop_to_limit)}` : "Already above the 43% limit"}</p>
        </div>
      </div>
    </Section>
  );
}
