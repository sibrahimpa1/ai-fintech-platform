import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, ApiError, post } from "../api";
import { useAuth } from "../auth";
import { Empty, ErrorNote, Loading, Mark, Section, Tabs, useToast } from "../components/ui";
import { person, when } from "../format";
import { useAction, useApi } from "../hooks";

type Tab = "ask" | "library" | "assistant";
interface Citation { n: number; chunk_id: string; document_id: string; document_title: string; section: string; page: number | null; text: string }
interface Answer { id: string | null; question: string; answer: string; sentences: { text: string; citations: number[]; supported: boolean; issues: string[] }[]; citations: Citation[]; refused: boolean; grounded: boolean }
interface Doc { id: string; title: string; owner: string; version: string; effective_date: string; source_type: string; pages: number; chunks: number; classification: string; sha256: string }
interface DocDetail extends Doc { sections: { id: string; section: string; page: number | null; text: string }[] }
interface Past { id: string; question: string; answer: string; grounded: boolean; refused: boolean; asked_by: string; created_at: string }

export default function Documents() {
  const { can } = useAuth();
  const { tab: param } = useParams();
  const navigate = useNavigate();
  const items: [Tab, string][] = can("assistant:ask") ? [["ask", "Ask"], ["library", "Library"], ...(__DEMO__ ? [] : [["assistant", "Assistant"] as [Tab, string]])] : [["library", "Library"]];
  const tab = items.find(([t]) => t === param)?.[0] ?? items[0][0];
  return (
    <div className="mx-auto max-w-[1120px] px-4 py-5 lg:px-6">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3"><h1 className="text-xl">Documents</h1><Tabs<Tab> label="Section" value={tab} items={items} onChange={(t) => navigate(`/documents/${t}`)} /></div>
      {tab === "ask" ? <Ask /> : tab === "library" ? <Library /> : <Assistant />}
    </div>
  );
}

const EXAMPLES = ["Who approves a $14,000 invoice?", "What is the maximum DTI for a personal loan?", "When must a SAR be filed?", "What was net income in Q3 2026?"];

function Ask() {
  const past = useApi<Past[]>("/api/answers?limit=12");
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [cite, setCite] = useState<number | null>(null);
  const { busy, error, run } = useAction();
  const ask = (q: string) => run(async () => { setQuestion(q); setCite(null); const a = await post<Answer>("/api/ask", { question: q }); setAnswer(a); setCite(a.citations[0]?.n ?? null); void past.reload(); });
  const questions = useApi<string[]>(__DEMO__ ? "/api/demo/questions" : null);
  const source = answer?.citations.find((c) => c.n === cite);
  return (
    <>
      <form className="mb-5 flex gap-2" onSubmit={(e) => { e.preventDefault(); void ask(question); }}>
        {__DEMO__ ? (
          <select className="field" aria-label="Question" required value={question} onChange={(e) => setQuestion(e.target.value)}>
            <option value="">Choose a question</option>{questions.data?.map((x) => <option key={x}>{x}</option>)}
          </select>
        ) : <input className="field" aria-label="Question" required minLength={3} maxLength={500} placeholder="Who approves a $14,000 invoice?" value={question} onChange={(e) => setQuestion(e.target.value)} />}
        <button className="btn btn-primary" disabled={busy}>{busy ? "Searching" : "Ask"}</button>
      </form>
      <ErrorNote error={error} />
      {answer && (
        <div className="mb-8 grid gap-6 md:grid-cols-2" aria-live="polite">
          <div>
            <h2 className="mb-2 text-lg">{answer.question}{__DEMO__ && <span className="ml-2 text-sm font-normal text-mute">Sample answer</span>}</h2>
            <p className="text-lg font-normal">
              {answer.sentences.length ? answer.sentences.map((s, i) => (
                <span key={i} className={s.supported ? "" : "bg-warn-soft"} title={s.issues.join("; ") || undefined}>{s.text} {s.citations.map((n) => <button key={n} aria-label={`Source ${n}`} aria-pressed={cite === n} onClick={() => setCite(n)} className={`mr-1 px-1.5 text-sm ${cite === n ? "bg-mark text-ink" : "bg-band text-ink"}`}>{n}</button>)}</span>
              )) : answer.answer}
            </p>
            {!answer.refused && <p className={`mt-3 flex gap-2 ${answer.grounded ? "text-ok" : "text-warn"}`}><Mark status={answer.grounded ? "ok" : "warn"} />{answer.grounded ? "Every figure matches its source" : "Marked text is not confirmed by its source"}</p>}
          </div>
          {source && <blockquote className="bg-sheet p-4"><div className="font-medium">{source.document_title}</div><div className="mb-2 text-sm text-mute">{source.section}{source.page ? `, page ${source.page}` : ""}</div><p className="whitespace-pre-line">{source.text}</p></blockquote>}
        </div>
      )}
      <Section title={past.data?.length === 0 ? "Examples" : "Earlier questions"}>
        {past.data?.length === 0 && <ul className="bands">{EXAMPLES.map((x) => <li key={x} className="px-2 py-2"><button className="link text-left" disabled={busy} onClick={() => ask(x)}>{x}</button></li>)}</ul>}
        <ul className={past.data?.length ? "bands" : ""}>{past.data?.map((a) => (
          <li key={a.id} className="px-2 py-2"><div className="flex justify-between gap-3"><button className="link min-w-0 text-left" disabled={busy} onClick={() => ask(a.question)}>{a.question}</button><span className="shrink-0 text-sm text-mute">{person(a.asked_by)}, {when(a.created_at)}</span></div>
            <p className="line-clamp-2 text-mute">{a.answer}</p></li>
        ))}</ul>
      </Section>
    </>
  );
}

function Library() {
  const { can } = useAuth();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const docs = useApi<Doc[]>("/api/documents");
  const id = params.get("doc") ?? docs.data?.[0]?.id ?? null;
  const doc = useApi<DocDetail>(id && `/api/documents/${id}`);
  const input = useRef<HTMLInputElement>(null);
  const [conflict, setConflict] = useState<{ file: File; message: string } | null>(null);
  const { busy, error, run } = useAction();
  const upload = (file: File, replace = false) => run(async () => {
    const body = new FormData();
    body.append("file", file);
    setConflict(null);
    try {
      const d = await api<Doc>(`/api/documents${replace ? "?replace=true" : ""}`, { method: "POST", body });
      await docs.reload();
      setParams({ doc: d.id });
      toast(`${d.title} added`);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) setConflict({ file, message: e.message });
      else throw e;
    }
  });
  if (docs.error) return <ErrorNote error={docs.error} retry={docs.reload} />;
  return (
    <div className="grid gap-6 md:grid-cols-[280px_minmax(0,1fr)]">
      <div className="space-y-3">
        {!__DEMO__ && can("documents:write") && <><input ref={input} type="file" accept=".pdf,.md,.txt" className="hidden" aria-label="File" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void upload(f); }} />
          <button className="btn w-full" disabled={busy} onClick={() => input.current?.click()}>{busy ? "Uploading" : "Upload PDF or text"}</button></>}
        <ErrorNote error={error} />
        {conflict && <div className="space-y-2 bg-warn-soft p-3"><p>{conflict.message}</p><div className="flex gap-2"><button className="btn" onClick={() => upload(conflict.file, true)}>Replace</button><button className="btn" onClick={() => setConflict(null)}>Keep</button></div></div>}
        {!docs.data ? <Loading /> : <ul className="bands">{docs.data.map((d) => (
          <li key={d.id} className=""><button aria-current={d.id === id ? "true" : undefined} onClick={() => setParams({ doc: d.id })} className={`w-full px-2 py-2 text-left ${d.id === id ? "marked" : "hover:bg-band"}`}>{d.title}<span className="block text-sm text-mute">{d.owner}, v{d.version}{d.source_type === "pdf" ? ", PDF" : ""}</span></button></li>
        ))}</ul>}
      </div>
      <article className="min-w-0">
        {doc.error ? <ErrorNote error={doc.error} /> : !doc.data ? <Loading /> : <>
          <h2 className="text-lg">{doc.data.title}</h2><p className="mb-4 text-sm text-mute">Effective {doc.data.effective_date}, {doc.data.classification.toLowerCase()}, <span className="font-mono" title={doc.data.sha256}>{doc.data.sha256.slice(0, 12)}</span></p>
          <div className="max-w-prose space-y-4">{doc.data.sections.map((s) => <section key={s.id}><h3>{s.section}{s.page ? <span className="ml-2 text-sm font-normal text-mute">page {s.page}</span> : null}</h3><p className="whitespace-pre-line">{s.text}</p></section>)}</div></>}
      </article>
    </div>
  );
}

interface Msg { role: "user" | "assistant"; content: string; tools?: { name: string }[]; failed?: boolean }
const STARTERS = ["What is waiting for approval?", "Why was alert AML-STRUCT1 raised?", "Summarize customer C-1009"];

function Assistant() {
  const [messages, setMessages] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { if (messages.length) end.current?.scrollIntoView({ block: "end" }); }, [messages, busy]);
  const send = async (text: string) => {
    if (!text.trim() || busy) return;
    const history = messages.filter((m) => !m.failed).map(({ role, content }) => ({ role, content: content.slice(0, 4000) })).slice(-20);
    setMessages((m) => [...m, { role: "user", content: text }]);
    setInput("");
    setBusy(true);
    try {
      const r = await post<{ answer: string; tool_calls: { name: string }[] }>("/api/copilot", { question: text, history });
      setMessages((m) => [...m, { role: "assistant", content: r.answer, tools: r.tool_calls }]);
    } catch (e) {
      setMessages((m) => [...m, { role: "assistant", content: (e as Error).message, failed: true }]);
    } finally { setBusy(false); }
  };
  return (
    <div className="max-w-3xl">
      {!messages.length && <div className="mb-5 flex flex-wrap gap-2">{STARTERS.map((s) => <button key={s} className="btn" onClick={() => send(s)}>{s}</button>)}</div>}
      <div className="space-y-5" aria-live="polite">
        {messages.map((m, i) => m.role === "user" ? <h2 key={i} className="border-t border-rule pt-4 text-lg first:border-0">{m.content}</h2>
          : <div key={i} className={`whitespace-pre-line break-words ${m.failed ? "text-bad" : ""}`}>{m.content}{!!m.tools?.length && <div className="mt-2 text-sm text-mute">Looked up: {[...new Set(m.tools.map((t) => t.name.replace(/^(get|list|search)_/, "").replace(/_/g, " ")))].join(", ")}</div>}</div>)}
        {busy && <Empty>Looking it up</Empty>}
      </div>
      <form className="sticky bottom-0 mt-5 flex gap-2 bg-page py-3" onSubmit={(e) => { e.preventDefault(); void send(input); }}>
        <input className="field" aria-label="Message" maxLength={1000} placeholder="Ask about a case, customer or policy" value={input} onChange={(e) => setInput(e.target.value)} /><button className="btn btn-primary" disabled={busy || !input.trim()}>Send</button>
      </form>
      <div ref={end} />
    </div>
  );
}
