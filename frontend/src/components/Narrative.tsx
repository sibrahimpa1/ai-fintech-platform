import { FileText, Pencil, Plus } from "lucide-react";
import { useState } from "react";
import { put, type Approval } from "../api";
import { useAuth } from "../auth";
import { useAction } from "../hooks";
import { Badge, ErrorNote, Mark, Sample, Section } from "./ui";

/** The text to be filed, claim by claim, next to the evidence each claim rests on. */
export default function Narrative({ approval, onChange }: { approval: Approval; onChange: () => void }) {
  const draft = approval.draft!;
  const { can } = useAuth();
  const { busy, error, run, clear } = useAction();
  const [active, setActive] = useState<number | null>(null);
  const [edit, setEdit] = useState<{ text: string; evidence: string[] }[] | null>(null);
  const editable = draft.editable && approval.status === "pending" && can("workflows:start") && !approval.stages.some((s) => s.signature);
  const claims = edit ?? draft.claims;
  const cited = active == null ? null : new Set(claims[active]?.evidence);

  const change = (i: number, patch: Partial<{ text: string; evidence: string[] }>) => setEdit((e) => e!.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  const save = () => run(async () => {
    await put(`/api/approvals/${approval.id}/draft`, { version: draft.version, claims: edit!.filter((c) => c.text.trim()) });
    setEdit(null);
    onChange();
  });
  const aside = edit
    ? <><button className="btn btn-sm" onClick={() => { setEdit(null); setActive(null); clear(); }}>Cancel</button><button className="btn btn-sm btn-primary" disabled={busy} onClick={save}>Save</button></>
    : editable && <button className="btn btn-sm" onClick={() => { setEdit(draft.claims.map(({ text, evidence }) => ({ text, evidence }))); setActive(0); }}><Pencil className="size-3.5" aria-hidden />Edit</button>;

  return (
    <Section title={draft.kind === "sar" ? "Narrative" : "Notice reasons"} icon={FileText} aside={<><Sample />{!edit && <Badge tone={draft.unsupported ? "bad" : "good"}>{draft.unsupported ? `${draft.unsupported} without evidence` : "Every claim has evidence"}</Badge>}{aside}</>}>
      <ErrorNote error={error} />
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,320px)]">
        <ol className="grid content-start gap-2">
          {claims.map((c, i) => {
            const issues = edit ? [] : draft.claims[i].issues, on = active === i;
            return (
              <li key={i} className={`rounded-[14px] border transition ${on ? "border-accent/50 bg-soft" : issues.length ? "border-bad/30 bg-bad-soft/50" : "border-line hover:border-accent/30"}`}>
                {edit ? (
                  <div className="grid gap-2 p-3">
                    <textarea aria-label={`Claim ${i + 1}`} className="field" rows={3} maxLength={2000} value={c.text} onFocus={() => setActive(i)} onChange={(e) => change(i, { text: e.target.value })} />
                    <span className="flex items-center justify-between gap-3 text-xs text-mute">{c.evidence.join(", ") || "No evidence"}<button className="link" onClick={() => { setEdit(edit.filter((_, j) => j !== i)); setActive(null); }}>Remove</button></span>
                  </div>
                ) : (
                  <button className="block w-full rounded-[14px] p-3.5 text-left leading-6" aria-pressed={on} onClick={() => setActive(on ? null : i)}>
                    {draft.claims[i].code && <span className="badge mr-2 bg-ink/6 text-mute">{draft.claims[i].code}</span>}{c.text}
                    <span className="mt-1.5 flex flex-wrap gap-1">{c.evidence.slice(0, 5).map((e) => <span key={e} className={`rounded-md px-1.5 py-0.5 text-xs font-semibold ${on ? "bg-accent text-white" : "bg-soft text-accent"}`}>{e}</span>)}{c.evidence.length > 5 && <span className="py-0.5 text-xs text-mute">+{c.evidence.length - 5}</span>}</span>
                  </button>
                )}
                {issues.map((x) => <span key={x} className="flex items-center gap-2 px-3.5 pb-3 text-sm text-bad"><Mark status="fail" />{x}</span>)}
              </li>
            );
          })}
          {edit && <li><button className="btn btn-sm" onClick={() => { setEdit([...edit, { text: "", evidence: [] }]); setActive(edit.length); }}><Plus className="size-4" aria-hidden />Add claim</button></li>}
        </ol>
        <div className="well h-fit p-0">
          <h3 className="border-b border-line px-4 py-3 text-sm">Evidence</h3>
          <ul tabIndex={0} aria-label="Evidence" className="max-h-[460px] overflow-y-auto p-2">
            {draft.evidence.map((e) => {
              const on = cited?.has(e.id);
              const inner = <><span className={`mt-0.5 grid h-6 min-w-8 shrink-0 place-items-center rounded-md px-1 text-xs font-semibold transition ${on ? "bg-accent text-white" : "bg-soft text-accent"}`}>{e.id}</span><span className="min-w-0 text-sm break-words"><span className="font-medium">{e.label}</span><span className="block text-xs text-mute">{e.value}</span></span></>;
              return (
                <li key={e.id} className={`rounded-xl transition ${on ? "bg-card shadow-card" : ""}`}>
                  {edit && active != null && edit[active]
                    ? <label className="flex gap-2.5 p-2"><input type="checkbox" className="mt-1" checked={!!on} onChange={() => change(active, { evidence: on ? edit[active].evidence.filter((x) => x !== e.id) : [...edit[active].evidence, e.id] })} />{inner}</label>
                    : <div className="flex gap-2.5 p-2">{inner}</div>}
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </Section>
  );
}
