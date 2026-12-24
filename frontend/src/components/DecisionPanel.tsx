import { useState } from "react";
import { post, type Approval, type CaseFacts, type Condition, type Run } from "../api";
import { useAuth } from "../auth";
import { names, person, when } from "../format";
import { useAction } from "../hooks";
import { ErrorNote, Label, Mark, useToast } from "./ui";

const OUTCOME: Record<string, string> = { completed: "Completed", rejected: "Rejected", failed: "Failed", running: "Running", expired: "Expired" };

export default function DecisionPanel({ facts, run, approval, onChange }: { facts: CaseFacts; run: Run | null; approval: Approval | null; onChange: () => void }) {
  const { can } = useAuth();
  const { busy, error, run: act } = useAction();
  const pending = approval?.status === "pending";
  const mayStart = can("workflows:start");
  return (
    <div className="space-y-5">
      {!run && (
        <>
          <h2 className="text-lg">Not started</h2>
          {facts.previous && <p className="text-mute">{facts.previous}</p>}
          <ErrorNote error={error} />
          {mayStart
            ? <button className="btn btn-primary w-full" disabled={busy} onClick={() => act(async () => { await post("/api/workflows", { workflow: facts.kind, subject_id: facts.subject_id }); onChange(); })}>Start case</button>
            : <p className="text-mute">Your role cannot start cases</p>}
        </>
      )}
      {run && !pending && (
        <>
          <h2 className="text-lg">{OUTCOME[run.status] ?? run.status}</h2>
          {run.summary && <p className="break-words">{names(run.summary)}</p>}
          {run.status === "failed" && mayStart && (
            <><ErrorNote error={error} /><button className="btn btn-primary w-full" disabled={busy} onClick={() => act(async () => { await post(`/api/workflows/${run.id}/retry`); onChange(); })}>Continue from failed step</button></>
          )}
          {approval && <Stages approval={approval} />}
        </>
      )}
      {pending && <Pending approval={approval} onChange={onChange} />}
    </div>
  );
}

function Stages({ approval }: { approval: Approval }) {
  return (
    <ol className="space-y-3 border-t border-rule pt-4">
      {approval.stages.map((s, i) => (
        <li key={i} className="flex gap-2">
          {s.signature ? <Mark status={s.signature.decision === "approved" ? "ok" : "fail"} /> : <span aria-hidden className="mt-1 size-3.5 shrink-0 rounded-full border-2 border-edge" />}
          <div className="min-w-0">
            <div className="font-medium">{s.label}</div>
            {s.signature
              ? <div className="text-mute">{person(s.signature.signer)}{s.signature.acting_for && ` for ${person(s.signature.acting_for)}`}, {when(s.signature.signed_at)}{s.signature.comment && <p className="break-words text-ink">{s.signature.comment}</p>}</div>
              : approval.status === "pending" && <div className="text-mute">{s.holders.length ? s.holders.join(", ") : "Nobody has this authority"}</div>}
          </div>
        </li>
      ))}
    </ol>
  );
}

function Pending({ approval: a, onChange }: { approval: Approval; onChange: () => void }) {
  const [comment, setComment] = useState("");
  const { busy, error, run } = useAction();
  const toast = useToast();
  const missing = a.conditions.filter((c) => !c.done);
  const blocked = missing.length ? missing[0].missing ?? `${missing[0].label} is missing`
    : a.draft?.unsupported ? `${a.draft.unsupported} ${a.draft.unsupported === 1 ? "claim has" : "claims have"} no evidence` : null;
  const decide = (decision: string) => run(async () => {
    try {
      const res = await post<Approval>(`/api/approvals/${a.id}/decision`, { decision, comment: comment.trim() || null, draft_version: a.draft?.version ?? null });
      toast(res.status === "pending" ? "Signed. One more signature needed." : decision === "approved" ? "Approved" : "Rejected");
    } finally {
      onChange();
    }
  });
  return (
    <>
      <div>
        <h2 className="text-lg">{a.action}</h2>
        <ul className="mt-2 space-y-1.5">{a.reasons.map((r) => <li key={r} className="flex gap-2"><Mark status="warn" /><span className="min-w-0 break-words">{r}</span></li>)}</ul>
      </div>
      {a.conditions.map((c) => <ConditionBox key={c.key} approval={a} condition={c} onChange={onChange} />)}
      <Stages approval={a} />
      {a.can_sign ? (
        <div className="space-y-3 border-t border-rule pt-4">
          {a.signing_for && <p className="text-mute">You are signing for {person(a.signing_for)}</p>}
          <Label text="Comment (required to reject)"><textarea className="area" rows={2} maxLength={1000} value={comment} onChange={(e) => setComment(e.target.value)} /></Label>
          <ErrorNote error={error} />
          {blocked && <p className="text-warn">{blocked}</p>}
          <div className="flex gap-2">
            <button className="btn btn-primary flex-1" disabled={busy || !!blocked} onClick={() => decide("approved")}>Approve</button>
            <button className="btn flex-1" disabled={busy || !comment.trim()} onClick={() => decide("rejected")}>Reject</button>
          </div>
        </div>
      ) : <p className="border-t border-rule pt-4 text-mute">{a.why_not}</p>}
    </>
  );
}

function ConditionBox({ approval, condition: c, onChange }: { approval: Approval; condition: Condition; onChange: () => void }) {
  const { can } = useAuth();
  const { busy, error, run } = useAction();
  const [contact, setContact] = useState("");
  const locked = !can("workflows:start") || approval.stages.some((s) => s.signature);
  const save = (path: string, body: object) => run(async () => { await post(`/api/approvals/${approval.id}/${path}`, body); onChange(); });
  return (
    <fieldset className="border-t border-rule pt-4" disabled={busy || locked}>
      <legend className="float-left mb-2 flex w-full gap-2 font-medium"><Mark status={c.done ? "ok" : c.confirmed === false ? "fail" : "warn"} />{c.label}</legend>
      <div className="clear-both space-y-2">
        {c.key === "callback" && (
          <>
            <div>{c.phone}</div>
            {c.at && <div className="text-mute">{c.contact} {c.confirmed ? "confirmed" : "did not confirm"}. {person(c.by)}, {when(c.at)}</div>}
            {!c.done && !locked && (
              <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); void save("callback", { contact, confirmed: true }); }}>
                <Label text="Who confirmed the change"><input className="field" required minLength={2} maxLength={120} value={contact} onChange={(e) => setContact(e.target.value)} /></Label>
                <div className="flex gap-2">
                  <button className="btn flex-1" disabled={contact.trim().length < 2}>Confirmed</button>
                  <button type="button" className="btn flex-1" disabled={contact.trim().length < 2} onClick={() => save("callback", { contact, confirmed: false })}>Not confirmed</button>
                </div>
              </form>
            )}
          </>
        )}
        {c.key === "factor" && c.options?.map((o) => (
          <label key={o.key} className={`flex gap-2 ${o.ok ? "" : "text-mute"}`}>
            <input type="radio" name={`factor-${approval.id}`} className="mt-0.5" disabled={!o.ok} checked={c.value === o.key} onChange={() => save("factor", { factor: o.key })} />
            <span className="min-w-0">{o.label}<span className="block text-sm text-mute">{o.ok ? "" : "Not met: "}{o.detail}</span></span>
          </label>
        ))}
        <ErrorNote error={error} />
      </div>
    </fieldset>
  );
}
