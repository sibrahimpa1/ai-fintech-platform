import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ErrorNote, PageHeader, Spinner, Stat } from "../components/ui";
import { pct } from "../format";
import { useApi } from "../hooks";

type M = Record<string, number>;
interface Models {
  rag: { split: string; retrieval: Record<string, M>; answers: M; gates: M } | null;
  fraud: {
    model_version: string; train_rows: number; test_rows: number; test_fraud_rate: number; alert_threshold: number;
    model: { roc_auc: number; pr_auc: number; at_alert_threshold: M; at_block_threshold: M; recall_at_same_alert_volume_as_rules: number };
    rules_baseline: { roc_auc: number; pr_auc: number; at_0_5: M };
    feature_importance: { feature: string; label: string; importance: number }[];
  };
}

export default function ModelQuality() {
  const { data, error } = useApi<Models>("/api/metrics/models");
  if (error) return <ErrorNote error={error} />;
  if (!data) return <Spinner />;
  const { rag, fraud } = data;
  return (
    <div className="fade-in space-y-8">
      <PageHeader title="Model quality" subtitle="Measured on held-out data. Thresholds were tuned on a separate dev split, and CI fails the build if these numbers drop below the gates." />
      {rag && (
        <section>
          <h2 className="mb-3 text-sm font-semibold text-slate-900">RAG over financial documents <span className="font-normal text-slate-500">({rag.answers.questions} test questions, {rag.answers.unanswerable} unanswerable)</span></h2>
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <Stat label="Answer has every key fact" value={pct(rag.answers.answer_accuracy)} hint={`Gate ${pct(rag.gates.answer_accuracy, 0)}`} />
            <Stat label="Citation precision" value={pct(rag.answers.citation_precision)} hint="Citations point to the right document" />
            <Stat label="Unanswerable declined" value={pct(rag.answers.abstain_unanswerable)} hint={`False refusals ${pct(rag.answers.false_refusal_rate)}`} />
            <Stat label="Passage hit@5" value={pct(rag.retrieval["hybrid + rerank"]["passage_hit@5"])} hint={`Median latency ${rag.answers.latency_p50_ms} ms`} />
          </div>
          <div className="card mt-4 overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs text-slate-500"><tr><th className="px-5 py-2 font-medium">Retrieval method</th>{["doc_recall@1", "passage_hit@1", "passage_hit@5", "mrr"].map((h) => <th key={h} className="px-3 py-2 text-right font-medium">{h}</th>)}</tr></thead>
              <tbody className="divide-y divide-slate-100">
                {Object.entries(rag.retrieval).map(([name, m]) => (
                  <tr key={name} className={name === "hybrid + rerank" ? "bg-brand-50/50 font-medium" : ""}>
                    <td className="px-5 py-2">{name}{name === "hybrid + rerank" && <span className="ml-2 text-xs text-brand-600">production</span>}</td>
                    <td className="px-3 text-right tabular-nums">{pct(m["doc_recall@1"])}</td>
                    <td className="px-3 text-right tabular-nums">{pct(m["passage_hit@1"])}</td>
                    <td className="px-3 text-right tabular-nums">{pct(m["passage_hit@5"])}</td>
                    <td className="px-3 text-right tabular-nums">{m.mrr.toFixed(3)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      <section>
        <h2 className="mb-3 text-sm font-semibold text-slate-900">Fraud model <span className="font-normal text-slate-500">({fraud.model_version}, {fraud.test_rows.toLocaleString()} held-out transactions, {pct(fraud.test_fraud_rate, 2)} fraud)</span></h2>
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <Stat label="PR-AUC" value={fraud.model.pr_auc.toFixed(3)} hint={`Rules baseline ${fraud.rules_baseline.pr_auc.toFixed(3)}`} />
          <Stat label="ROC-AUC" value={fraud.model.roc_auc.toFixed(3)} hint={`Rules baseline ${fraud.rules_baseline.roc_auc.toFixed(3)}`} />
          <Stat label="Precision / recall at alert threshold" value={`${pct(fraud.model.at_alert_threshold.precision, 0)} / ${pct(fraud.model.at_alert_threshold.recall, 0)}`} hint={`Rules: ${pct(fraud.rules_baseline.at_0_5.precision, 0)} / ${pct(fraud.rules_baseline.at_0_5.recall, 0)}`} />
          <Stat label="Recall at the rules' alert volume" value={pct(fraud.model.recall_at_same_alert_volume_as_rules, 0)} hint={`Rules catch ${pct(fraud.rules_baseline.at_0_5.recall, 0)} with the same number of alerts`} />
        </div>
        <div className="card mt-4 p-5">
          <h3 className="text-sm font-semibold">Feature importance</h3>
          <div className="mt-3 h-80">
            <ResponsiveContainer><BarChart data={fraud.feature_importance} layout="vertical" margin={{ left: 10, right: 16 }}><XAxis type="number" tick={{ fontSize: 11 }} /><YAxis type="category" dataKey="label" width={240} tick={{ fontSize: 11 }} /><Tooltip formatter={(v: number) => v.toFixed(3)} /><Bar dataKey="importance" fill="#6366f1" radius={3} /></BarChart></ResponsiveContainer>
          </div>
        </div>
      </section>
    </div>
  );
}
