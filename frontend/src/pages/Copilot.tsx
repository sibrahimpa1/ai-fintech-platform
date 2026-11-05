import { Bot, Loader2, Send, Wrench } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { post } from "../api";
import { Badge, PageHeader } from "../components/ui";

interface Msg { role: "user" | "assistant"; content: string; tools?: { name: string; args: Record<string, unknown> }[]; provider?: string }

const SUGGESTIONS = [
  "What is waiting for approval right now?",
  "Why was alert AML-STRUCT1 flagged?",
  "Give me an overview of this month's KPIs",
  "Summarize customer C-1009",
  "What does the policy say about changed vendor bank accounts?",
];

export default function Copilot() {
  const [messages, setMessages] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Braces matter: newer browsers return a Promise from smooth scrollIntoView, and an
    // effect must return nothing or a cleanup function.
    end.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, busy]);

  const send = async (text = input) => {
    if (!text.trim() || busy) return;
    const history = messages.map(({ role, content }) => ({ role, content }));
    setMessages((m) => [...m, { role: "user", content: text }]);
    setInput("");
    setBusy(true);
    try {
      const res = await post<{ answer: string; tool_calls: Msg["tools"]; provider: string }>("/api/copilot", { question: text, history });
      setMessages((m) => [...m, { role: "assistant", content: res.answer, tools: res.tool_calls, provider: res.provider }]);
    } catch (e) {
      setMessages((m) => [...m, { role: "assistant", content: `Error: ${(e as Error).message}` }]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fade-in flex h-[calc(100vh-9rem)] flex-col">
      <PageHeader title="Ops Copilot" subtitle="A LangGraph tool-calling agent with read-only access to documents, customers, alerts, workflows and metrics. Every tool call is audited." />
      <div className="card flex min-h-0 flex-1 flex-col">
        <div className="flex-1 space-y-5 overflow-y-auto p-5">
          {messages.length === 0 && (
            <div className="mx-auto max-w-lg py-10 text-center">
              <div className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-brand-50 text-brand-600"><Bot className="h-6 w-6" /></div>
              <p className="mt-3 text-sm text-slate-600">Ask about policies, alerts, customers or the approval queue.</p>
              <div className="mt-4 flex flex-wrap justify-center gap-2">{SUGGESTIONS.map((s) => <button key={s} onClick={() => send(s)} className="rounded-full border border-slate-200 px-3 py-1.5 text-xs text-slate-600 hover:border-brand-300 hover:text-brand-700">{s}</button>)}</div>
            </div>
          )}
          {messages.map((m, i) => (
            <div key={i} className={`fade-in flex ${m.role === "user" ? "justify-end" : "justify-start"}`}>
              <div className={`max-w-[80%] ${m.role === "user" ? "rounded-2xl rounded-br-md bg-brand-600 px-4 py-2.5 text-sm text-white" : ""}`}>
                {m.role === "assistant" && m.tools && m.tools.length > 0 && (
                  <div className="mb-2 flex flex-wrap gap-1.5">{m.tools.map((t, j) => <Badge key={j} tone="violet"><Wrench className="h-3 w-3" />{t.name}({Object.values(t.args).map(String).join(", ")})</Badge>)}</div>
                )}
                {m.role === "assistant" ? <div className="whitespace-pre-line rounded-2xl rounded-bl-md border border-slate-200 bg-white px-4 py-3 text-sm leading-relaxed text-slate-800">{m.content}</div> : m.content}
              </div>
            </div>
          ))}
          {busy && <div className="flex items-center gap-2 text-sm text-slate-500"><Loader2 className="h-4 w-4 animate-spin" /> Calling tools...</div>}
          <div ref={end} />
        </div>
        <form onSubmit={(e) => { e.preventDefault(); send(); }} className="flex gap-2 border-t border-slate-100 p-3">
          <input className="input flex-1" placeholder="Ask the copilot..." value={input} onChange={(e) => setInput(e.target.value)} />
          <button className="btn-primary" disabled={busy || !input.trim()}><Send className="h-4 w-4" /></button>
        </form>
      </div>
    </div>
  );
}
