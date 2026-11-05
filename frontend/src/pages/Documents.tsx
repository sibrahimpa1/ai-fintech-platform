import { CircleCheck, FileText, FileType2, Loader2, Search, ShieldCheck, TriangleAlert, Upload, X } from "lucide-react";
import { useRef, useState } from "react";
import { api, post, type Answer, type Citation } from "../api";
import { useAuth } from "../auth";
import { Badge, ErrorNote, PageHeader, Spinner } from "../components/ui";
import { ago } from "../format";
import { useApi } from "../hooks";

interface Doc {
  id: string; title: string; doc_type: string; owner: string; version: string; effective_date: string;
  source_type: string; pages: number; chunks: number; classification: string; sha256: string;
}
interface DocDetail extends Doc { sections: { id: string; section: string; page: number | null; text: string }[] }
interface AnswerRow { id: string; question: string; answer: string; grounded: boolean; refused: boolean; asked_by: string; created_at: string; provider: string }

const EXAMPLES = [
  "How high can a borrower's debt be relative to income for a personal loan?",
  "Who has to approve a $14,000 vendor invoice?",
  "How long do we have to file a SAR?",
  "What was the net charge-off rate in Q3 2026?",
  "What is the fee for an international wire?",
  "What is our mortgage loan-to-value limit?",
];

function AnswerView({ answer, onCite }: { answer: Answer; onCite: (c: Citation) => void }) {
  const byN = Object.fromEntries(answer.citations.map((c) => [c.n, c]));
  return (
    <div className="card fade-in p-5">
      <div className="flex flex-wrap items-center gap-2">
        {answer.refused ? <Badge tone="slate">Declined: not in sources</Badge>
          : answer.grounded ? <Badge tone="green"><ShieldCheck className="h-3 w-3" /> Verified against sources</Badge>
          : <Badge tone="amber"><TriangleAlert className="h-3 w-3" /> Some claims not verified</Badge>}
        <Badge>{answer.provider === "anthropic" ? "Claude" : "Offline answerer"}</Badge>
        <span className="text-xs text-slate-400">{answer.latency_ms} ms</span>
      </div>
      {answer.refused ? (
        <p className="mt-3 text-[15px] leading-relaxed text-slate-700">{answer.answer}</p>
      ) : (
        <div className="mt-3 space-y-2 text-[15px] leading-relaxed text-slate-800">
          {answer.sentences.map((s, i) => (
            <p key={i} className={s.supported ? "" : "rounded bg-amber-50 px-1"}>
              {s.text}{" "}
              {s.citations.map((n) => (
                <button key={n} onClick={() => byN[n] && onCite(byN[n])} className="mx-0.5 rounded bg-brand-50 px-1.5 text-xs font-semibold text-brand-700 hover:bg-brand-100">{n}</button>
              ))}
              {!s.supported && <span className="ml-1 text-xs text-amber-700">({s.issues.join("; ")})</span>}
            </p>
          ))}
        </div>
      )}
      {answer.citations.length > 0 && (
        <div className="mt-4 grid gap-2 sm:grid-cols-2">
          {answer.citations.map((c) => (
            <button key={c.n} onClick={() => onCite(c)} className="flex items-start gap-2 rounded-lg border border-slate-200 p-2.5 text-left hover:border-brand-300 hover:bg-brand-50/40">
              <span className="grid h-5 w-5 shrink-0 place-items-center rounded bg-brand-600 text-[11px] font-semibold text-white">{c.n}</span>
              <span className="min-w-0">
                <span className="block truncate text-xs font-medium text-slate-800">{c.document_title}</span>
                <span className="block truncate text-xs text-slate-500">{c.section}{c.page ? ` · page ${c.page}` : ""}</span>
              </span>
            </button>
          ))}
        </div>
      )}
      <details className="mt-4 text-xs text-slate-500">
        <summary className="cursor-pointer">Retrieved passages ({answer.retrieval.length}) with reranker scores</summary>
        <ul className="mt-2 space-y-1">
          {answer.retrieval.map((r) => <li key={r.chunk_id} className="flex justify-between gap-3"><span className="truncate">{r.document_title} · {r.section}</span><span className="mono">{r.score.toFixed(2)}</span></li>)}
        </ul>
      </details>
    </div>
  );
}

export default function Documents() {
  const { can } = useAuth();
  const docs = useApi<Doc[]>("/api/documents");
  const answers = useApi<AnswerRow[]>("/api/answers?limit=12");
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cite, setCite] = useState<Citation | null>(null);
  const [viewer, setViewer] = useState<DocDetail | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const ask = async (q = question) => {
    if (!q.trim()) return;
    setQuestion(q);
    setBusy(true);
    setError(null);
    try {
      setAnswer(await post<Answer>("/api/ask", { question: q }));
      answers.reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const upload = async (file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    try {
      await api("/api/documents", { method: "POST", body: fd });
      docs.reload();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const openDoc = async (id: string) => setViewer(await api<DocDetail>(`/api/documents/${id}`));

  return (
    <div className="fade-in">
      <PageHeader
        title="Documents & grounded Q&A"
        subtitle="Hybrid retrieval (pgvector + BM25), cross-encoder reranking, and answers whose numbers are checked against the cited passages."
        actions={can("documents:write") && (
          <>
            <input ref={fileRef} type="file" accept=".pdf,.md,.txt" className="hidden" onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
            <button className="btn-ghost" onClick={() => fileRef.current?.click()}><Upload className="h-4 w-4" /> Upload PDF / Markdown</button>
          </>
        )}
      />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          {can("assistant:ask") ? (
            <div className="card p-4">
              <form onSubmit={(e) => { e.preventDefault(); ask(); }} className="flex gap-2">
                <div className="relative flex-1">
                  <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                  <input className="input pl-9" placeholder="Ask about a policy, procedure, fee or the quarterly report..." value={question} onChange={(e) => setQuestion(e.target.value)} />
                </div>
                <button className="btn-primary" disabled={busy}>{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : "Ask"}</button>
              </form>
              <div className="mt-3 flex flex-wrap gap-1.5">
                {EXAMPLES.map((q) => <button key={q} onClick={() => ask(q)} className="rounded-full border border-slate-200 px-2.5 py-1 text-xs text-slate-600 hover:border-brand-300 hover:text-brand-700">{q}</button>)}
              </div>
            </div>
          ) : <div className="card p-4 text-sm text-slate-500">Your role can read documents but not use the assistant.</div>}
          <ErrorNote error={error} />
          {answer && <AnswerView answer={answer} onCite={setCite} />}
          {cite && (
            <div className="card fade-in border-brand-200 p-5">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="label">Source [{cite.n}]</div>
                  <div className="mt-1 text-sm font-semibold text-slate-900">{cite.document_title}</div>
                  <div className="text-xs text-slate-500">{cite.section}{cite.page ? ` · page ${cite.page}` : ""}</div>
                </div>
                <button onClick={() => setCite(null)} className="text-slate-400 hover:text-slate-700"><X className="h-4 w-4" /></button>
              </div>
              <p className="mt-3 whitespace-pre-line border-l-2 border-brand-300 pl-3 text-sm leading-relaxed text-slate-700">{cite.text}</p>
            </div>
          )}
          <div className="card">
            <h2 className="border-b border-slate-100 px-5 py-3 text-sm font-semibold">Recent answers (review log)</h2>
            <ul className="divide-y divide-slate-100">
              {(answers.data ?? []).map((a) => (
                <li key={a.id} className="px-5 py-3">
                  <div className="flex items-center justify-between gap-3">
                    <span className="truncate text-sm font-medium text-slate-800">{a.question}</span>
                    {a.refused ? <Badge>declined</Badge> : a.grounded ? <CircleCheck className="h-4 w-4 shrink-0 text-emerald-500" /> : <TriangleAlert className="h-4 w-4 shrink-0 text-amber-500" />}
                  </div>
                  <p className="mt-0.5 line-clamp-2 text-xs text-slate-500">{a.answer}</p>
                  <p className="mt-1 text-[11px] text-slate-400">{a.asked_by} · {ago(a.created_at)}</p>
                </li>
              ))}
              {answers.data?.length === 0 && <li className="px-5 py-6 text-sm text-slate-500">No questions yet.</li>}
            </ul>
          </div>
        </div>

        <div className="card h-fit">
          <h2 className="border-b border-slate-100 px-5 py-3 text-sm font-semibold">Library ({docs.data?.length ?? 0})</h2>
          {!docs.data ? <Spinner /> : (
            <ul className="divide-y divide-slate-100">
              {docs.data.map((d) => (
                <li key={d.id}>
                  <button onClick={() => openDoc(d.id)} className="flex w-full items-start gap-3 px-5 py-3 text-left hover:bg-slate-50">
                    {d.source_type === "pdf" ? <FileType2 className="mt-0.5 h-4 w-4 shrink-0 text-rose-500" /> : <FileText className="mt-0.5 h-4 w-4 shrink-0 text-brand-500" />}
                    <span className="min-w-0">
                      <span className="block text-sm font-medium text-slate-800">{d.title}</span>
                      <span className="block text-xs text-slate-500">{d.owner} · v{d.version} · {d.chunks} passages{d.source_type === "pdf" ? ` · ${d.pages} pages` : ""}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {viewer && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/30" onClick={() => setViewer(null)}>
          <div className="fade-in h-full w-full max-w-2xl overflow-y-auto bg-white p-6 shadow-xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold">{viewer.title}</h2>
                <p className="text-xs text-slate-500">{viewer.owner} · version {viewer.version} · effective {viewer.effective_date} · {viewer.classification}</p>
                <p className="mono mt-1 truncate text-[11px] text-slate-400">sha256 {viewer.sha256}</p>
              </div>
              <button onClick={() => setViewer(null)}><X className="h-5 w-5 text-slate-400" /></button>
            </div>
            <div className="mt-6 space-y-5">
              {viewer.sections.map((s) => (
                <section key={s.id}>
                  <h3 className="text-sm font-semibold text-slate-900">{s.section}{s.page ? <span className="ml-2 text-xs font-normal text-slate-400">page {s.page}</span> : null}</h3>
                  <p className="mt-1 whitespace-pre-line text-sm leading-relaxed text-slate-600">{s.text}</p>
                </section>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
