import { useState } from "react";
import { put, type Approval } from "../api";
import { useAuth } from "../auth";
import { useAction } from "../hooks";
import { ErrorNote, Mark, Section } from "./ui";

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
    ? <span className="flex gap-2"><button className="btn" onClick={() => { setEdit(null); setActive(null); clear(); }}>Cancel</button><button className="btn" disabled={busy} onClick={save}>Save</button></span>
    : editable && <button className="btn" onClick={() => { setEdit(draft.claims.map(({ text, evidence }) => ({ text, evidence }))); setActive(0); }}>Edit</button>;

  return (
    <Section title={`${draft.kind === "sar" ? "Narrative" : "Notice reasons"}${__DEMO__ ? ", sample text" : ""}`} aside={aside}>
      <ErrorNote error={error} />
      <div className="grid gap-6 md:grid-cols-[minmax(0,1fr)_minmax(0,260px)] lg:grid-cols-[minmax(0,1fr)_minmax(0,300px)]">
        <ol className="space-y-1">
          {claims.map((c, i) => {
            const issues = edit ? [] : draft.claims[i].issues;
            return (
              <li key={i} className={` p-2 ${active === i ? "marked" : ""}`}>
                {edit ? (
                  <div className="space-y-1">
                    <textarea aria-label={`Claim ${i + 1}`} className="area" rows={3} maxLength={2000} value={c.text} onFocus={() => setActive(i)} onChange={(e) => change(i, { text: e.target.value })} />
                    <span className="flex justify-between text-sm text-mute">{c.evidence.join(", ") || "No evidence"}<button className="link" onClick={() => { setEdit(edit.filter((_, j) => j !== i)); setActive(null); }}>Remove</button></span>
                  </div>
                ) : (
                  <button className="block w-full text-left" aria-pressed={active === i} onClick={() => setActive(active === i ? null : i)}>
                    {draft.claims[i].code && <span className="mr-2 font-mono text-sm">{draft.claims[i].code}</span>}
                    {c.text} <span className="whitespace-nowrap font-mono text-sm text-ink">{c.evidence.slice(0, 4).join(" ")}{c.evidence.length > 4 && ` +${c.evidence.length - 4}`}</span>
                  </button>
                )}
                {issues.map((x) => <span key={x} className="mt-1 flex gap-1.5 text-bad"><Mark status="fail" />{x}</span>)}
              </li>
            );
          })}
          {edit && <li className="p-2"><button className="btn" onClick={() => { setEdit([...edit, { text: "", evidence: [] }]); setActive(edit.length); }}>Add claim</button></li>}
        </ol>
        <div>
          <h3 className="mb-1 text-sm text-mute">Evidence</h3>
          <ul tabIndex={0} aria-label="Evidence" className="max-h-[420px] overflow-y-auto border-t border-rule">
            {draft.evidence.map((e) => {
              const on = cited?.has(e.id);
              const inner = <><span className="w-7 shrink-0 font-mono text-sm text-ink">{e.id}</span><span className="min-w-0 break-words text-sm"><span className="font-medium">{e.label}</span><br />{e.value}</span></>;
              return (
                <li key={e.id} className={` ${on ? "marked" : cited ? "opacity-60" : ""}`}>
                  {edit && active != null && edit[active]
                    ? <label className="flex gap-2 p-1.5"><input type="checkbox" checked={!!on} onChange={() => change(active, { evidence: on ? edit[active].evidence.filter((x) => x !== e.id) : [...edit[active].evidence, e.id] })} />{inner}</label>
                    : <div className="flex gap-2 p-1.5">{inner}</div>}
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </Section>
  );
}
