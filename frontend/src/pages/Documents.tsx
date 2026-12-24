import { ArrowUp, BookOpenText, FileText, History, MessageCircleQuestion, Quote, Search, Sparkles, Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, ApiError, post } from "../api";
import { useAuth } from "../auth";
import { Badge, ErrorNote, Loading, PageHead, Section, Spinner, Tabs, useToast } from "../components/ui";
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
    <div className="grid gap-5">
      <PageHead title="Documents">{items.length > 1 && <Tabs<Tab> label="Section" value={tab} items={items} onChange={(t) => navigate(`/documents/${t}`)} />}</PageHead>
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
  const chips = EXAMPLES.filter((x) => x !== answer?.question);
  return (
    <>
      <section className="hero p-7! max-sm:p-5!">
        <h2 className="text-xl">Ask the policies</h2>
        <form className="mt-4 flex gap-2.5 max-sm:flex-col" onSubmit={(e) => { e.preventDefault(); void ask(question); }}>
          {__DEMO__ ? (
            <select className="field flex-1 border-0 text-ink max-sm:flex-none" aria-label="Question" required value={question} onChange={(e) => setQuestion(e.target.value)}>
              <option value="">Choose a question</option>{questions.data?.map((x) => <option key={x}>{x}</option>)}
            </select>
          ) : <span className="relative flex-1"><Search className="absolute top-3 left-3.5 size-4.5 text-mute" aria-hidden /><input className="field h-11 border-0 pl-11 text-ink" aria-label="Question" required minLength={3} maxLength={500} placeholder="Who approves a $14,000 invoice?" value={question} onChange={(e) => setQuestion(e.target.value)} /></span>}
          <button className="btn border-0 text-accent focus-visible:outline-white" disabled={busy}>{busy ? <Spinner /> : <Sparkles className="size-4" aria-hidden />}Ask</button>
        </form>
        <div className="mt-4 flex flex-wrap gap-2">{chips.map((x) => <button key={x} disabled={busy} onClick={() => ask(x)} className="rounded-full bg-white/15 px-3.5 py-1.5 text-left text-sm transition hover:bg-white/25 focus-visible:outline-white">{x}</button>)}</div>
      </section>
      <ErrorNote error={error} />
      {answer && (
        <div className="enter grid items-start gap-5 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]" aria-live="polite">
          <Section title={answer.question} aside={__DEMO__ && <Badge>Sample answer</Badge>}>
            <p className="text-lg leading-7">
              {answer.sentences.length ? answer.sentences.map((s, i) => (
                <span key={i} className={s.supported ? "" : "rounded bg-warn-soft"} title={s.issues.join("; ") || undefined}>{s.text} {s.citations.map((n) => <button key={n} aria-label={`Source ${n}`} aria-pressed={cite === n} onClick={() => setCite(n)} className={`mr-1 inline-grid size-6 place-items-center rounded-lg align-[1px] text-xs font-semibold transition ${cite === n ? "bg-accent text-white" : "bg-soft text-accent hover:bg-accent/20"}`}>{n}</button>)}</span>
              )) : answer.answer}
            </p>
            <div className="mt-5 flex items-center gap-2.5 text-sm">
              {answer.refused ? <Badge>No answer in the documents</Badge> : <Badge tone={answer.grounded ? "good" : "warn"}>{answer.grounded ? "Every figure matches its source" : "Marked text is not confirmed by its source"}</Badge>}
            </div>
          </Section>
          {answer.citations.length > 0 && (
            <Section title="Sources" icon={Quote}>
              <ul className="grid gap-2.5">{answer.citations.map((c) => {
                const on = c.n === cite;
                return (
                  <li key={c.n} className={`rounded-[14px] border transition ${on ? "border-accent/40 bg-soft" : "border-line"}`}>
                    <button aria-expanded={on} onClick={() => setCite(on ? null : c.n)} className="flex w-full items-center gap-3 rounded-[14px] p-3 text-left"><span className={`grid size-7 shrink-0 place-items-center rounded-lg text-xs font-semibold ${on ? "bg-accent text-white" : "bg-soft text-accent"}`}>{c.n}</span>
                      <span className="min-w-0"><span className="block font-medium">{c.document_title}</span><span className="block text-xs text-mute">{c.section}{c.page ? `, page ${c.page}` : ""}</span></span></button>
                    {on && <blockquote className="mx-3 mb-3 rounded-xl bg-card p-3.5 text-sm whitespace-pre-line">{c.text}</blockquote>}
                  </li>
                );
              })}</ul>
            </Section>
          )}
        </div>
      )}
      {!!past.data?.length && (
        <Section flush title="Earlier questions" icon={History}>
          <ul className="rows">{past.data.map((a) => (
            <li key={a.id}><button disabled={busy} onClick={() => ask(a.question)} className="flex w-full items-start gap-3.5 px-6 py-3.5 text-left transition hover:bg-well -outline-offset-2 max-sm:px-4.5">
              <MessageCircleQuestion className="mt-0.5 size-4.5 shrink-0 text-accent" aria-hidden /><span className="min-w-0 flex-1"><span className="block font-medium">{a.question}</span><span className="line-clamp-1 text-sm text-mute">{a.answer}</span></span>
              <span className="shrink-0 text-xs text-mute max-sm:hidden">{person(a.asked_by)}, {when(a.created_at)}</span></button></li>
          ))}</ul>
        </Section>
      )}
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
    <div className="grid items-start gap-5 lg:grid-cols-[320px_minmax(0,1fr)]">
      <div className="grid gap-3 lg:sticky lg:top-5">
        {!__DEMO__ && can("documents:write") && <><input ref={input} type="file" accept=".pdf,.md,.txt" className="hidden" aria-label="File" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void upload(f); }} />
          <button className="btn btn-primary w-full" disabled={busy} onClick={() => input.current?.click()}>{busy ? <Spinner /> : <Upload className="size-4" aria-hidden />}{busy ? "Uploading" : "Upload PDF or text"}</button></>}
        <ErrorNote error={error} />
        {conflict && <div className="card grid gap-3 p-4!"><p>{conflict.message}</p><div className="flex gap-2"><button className="btn btn-sm btn-primary" onClick={() => upload(conflict.file, true)}>Replace</button><button className="btn btn-sm" onClick={() => setConflict(null)}>Keep</button></div></div>}
        {!docs.data ? <Loading /> : <ul className="card grid gap-1 p-2.5! max-lg:flex max-lg:overflow-x-auto">{docs.data.map((d) => {
          const on = d.id === id;
          return (
            <li key={d.id} className="max-lg:w-60 max-lg:shrink-0"><button aria-current={on ? "true" : undefined} onClick={() => setParams({ doc: d.id })} className={`flex w-full items-center gap-3 rounded-[14px] p-2.5 text-left transition ${on ? "bg-soft" : "hover:bg-well"}`}>
              <span className={`grid size-10 shrink-0 place-items-center rounded-xl ${on ? "bg-(image:--coin) text-white" : "bg-soft text-accent"}`}><FileText className="size-4.5" aria-hidden /></span>
              <span className="min-w-0"><span className="block font-medium max-lg:truncate">{d.title}</span><span className="block truncate text-xs text-mute">{d.owner}, v{d.version}{d.source_type === "pdf" ? ", PDF" : ""}</span></span></button></li>
          );
        })}</ul>}
      </div>
      {doc.error ? <ErrorNote error={doc.error} /> : !doc.data ? <Loading lines={10} /> : (
        <article className="card">
          <header className="mb-6 flex flex-wrap items-center gap-3 border-b border-line pb-5">
            <span className="coin size-11"><BookOpenText className="size-5" aria-hidden /></span>
            <div className="min-w-0 flex-1 basis-60"><h2 className="text-xl">{doc.data.title}</h2><p className="text-sm text-mute">Effective {doc.data.effective_date}</p></div>
            <Badge tone="accent">{doc.data.classification}</Badge><Badge title={doc.data.sha256}>SHA-256 {doc.data.sha256.slice(0, 12)}</Badge>
          </header>
          <div className="grid max-w-[72ch] gap-6">{doc.data.sections.map((s) => <section key={s.id}><h3 className="mb-1.5 flex flex-wrap items-center gap-2 text-lg">{s.section}{s.page ? <Badge>Page {s.page}</Badge> : null}</h3><p className="leading-6 whitespace-pre-line">{s.text}</p></section>)}</div>
        </article>
      )}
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
    <section className="card mx-auto flex min-h-[60dvh] w-full max-w-3xl flex-col">
      <div className="flex-1 space-y-4" aria-live="polite">
        {!messages.length && <div className="grid justify-items-center gap-5 py-12 text-center"><span className="coin size-14"><Sparkles className="size-6" aria-hidden /></span><h2 className="text-xl">Ask about a case, customer or policy</h2>
          <div className="flex flex-wrap justify-center gap-2">{STARTERS.map((s) => <button key={s} className="btn btn-sm" onClick={() => send(s)}>{s}</button>)}</div></div>}
        {messages.map((m, i) => m.role === "user" ? <div key={i} className="ml-auto w-fit max-w-[85%] rounded-[18px] rounded-br-md bg-(image:--fill) px-4 py-2.5 text-white">{m.content}</div>
          : <div key={i} className={`w-fit max-w-[92%] rounded-[18px] rounded-bl-md border px-4 py-3 leading-6 break-words whitespace-pre-line ${m.failed ? "border-bad/20 bg-bad-soft text-bad" : "border-line bg-well"}`}>{m.content}{!!m.tools?.length && <div className="mt-2.5 flex flex-wrap gap-1.5">{[...new Set(m.tools.map((t) => t.name.replace(/^(get|list|search)_/, "").replace(/_/g, " ")))].map((t) => <Badge key={t} tone="accent">{t}</Badge>)}</div>}</div>)}
        {busy && <div className="flex items-center gap-2 text-mute" role="status"><Spinner />Looking it up</div>}
      </div>
      <form className="sticky bottom-0 mt-5 flex gap-2 bg-card pt-3 max-md:bottom-24" onSubmit={(e) => { e.preventDefault(); void send(input); }}>
        <input className="field" aria-label="Message" maxLength={1000} placeholder="Message" value={input} onChange={(e) => setInput(e.target.value)} /><button className="btn btn-primary btn-icon" aria-label="Send" disabled={busy || !input.trim()}><ArrowUp className="size-4.5" aria-hidden /></button>
      </form>
      <div ref={end} />
    </section>
  );
}
