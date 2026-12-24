import { Check, CircleDashed, Phone, Play, RotateCcw, Scale, ShieldCheck, X } from "lucide-react";
import { useState } from "react";
import { post, type Approval, type CaseFacts, type Condition, type Run } from "../api";
import { useAuth } from "../auth";
import { names, person, when, plain } from "../format";
import { useAction } from "../hooks";
import { Badge, ErrorNote, Label, Mark, Status, useToast } from "./ui";

export default function DecisionPanel({ facts, run, approval, onChange }: { facts: CaseFacts; run: Run | null; approval: Approval | null; onChange: () => void }) {
  const { can } = useAuth();
  const { busy, error, run: act } = useAction();
  const mayStart = can("workflows:start");
  if (!run && facts.settled) return <section className="card"><Status value={facts.settled} text={facts.settled[0].toUpperCase() + facts.settled.slice(1)} /></section>;
  if (!run) return (
    <section className="hero">
      <span className="badge bg-white/18">Not started</span>
      <h2 className="mt-4 text-xl">Run the checks</h2>
      {facts.previous && <p className="mt-1.5 text-white/90">{names(plain(facts.previous))}</p>}
      {error && <div className="mt-4"><ErrorNote error={error} /></div>}
      {mayStart
        ? <button className="btn mt-5 w-full border-0 text-accent" disabled={busy} onClick={() => act(async () => { await post("/api/workflows", { workflow: facts.kind, subject_id: facts.subject_id }); onChange(); })}><Play className="size-4" aria-hidden />Start case</button>
        : <p className="mt-3 text-white/90">Your role cannot start cases</p>}
    </section>
  );
  if (approval?.status === "pending") return <Pending approval={approval} onChange={onChange} />;
  return (
    <section className="card grid gap-5">
      <div><Status value={run.status} />{run.summary && <p className="mt-3 text-lg leading-6 font-medium break-words">{names(plain(run.summary))}</p>}</div>
      {run.status === "failed" && mayStart && (
        <><ErrorNote error={error} /><button className="btn btn-primary w-full" disabled={busy} onClick={() => act(async () => { await post(`/api/workflows/${run.id}/retry`); onChange(); })}><RotateCcw className="size-4" aria-hidden />Continue from failed step</button></>
      )}
      {approval && <Stages approval={approval} />}
    </section>
  );
}

/** Everyone who has to sign, in order. */
function Stages({ approval }: { approval: Approval }) {
  return (
    <ol className="grid">
      {approval.stages.map((s, i) => {
        const g = s.signature, last = i === approval.stages.length - 1;
        return (
          <li key={i} className="relative flex gap-3 pb-4 last:pb-0">
            {!last && <span aria-hidden className={`absolute top-8 bottom-0 left-[13px] w-0.5 rounded ${g ? "bg-accent-2" : "bg-line"}`} />}
            {g ? <Mark status={g.decision === "approved" ? "ok" : "fail"} size="size-7" /> : <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-full bg-ink/6 text-mute"><CircleDashed className="size-4" /></span>}
            <div className="min-w-0 pt-0.5">
              <div className="font-medium">{s.label}</div>
              {g
                ? <div className="text-sm text-mute">{person(g.signer)}{g.acting_for && ` for ${person(g.acting_for)}`}, {when(g.signed_at)}{g.comment && <p className="mt-1.5 rounded-xl bg-well px-3 py-2 break-words text-ink">{g.comment}</p>}</div>
                : approval.status === "pending" && <div className="text-sm text-mute">{s.holders.length ? s.holders.join(", ") : "Nobody has this authority"}</div>}
            </div>
          </li>
        );
      })}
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
    <section className="card flush">
      <div className="hero rounded-none!">
        <span className="badge bg-white/18"><ShieldCheck className="size-3.5" aria-hidden />{a.can_sign ? "You can sign" : `Needs ${a.stages.find((s) => !s.signature)?.label}`}</span>
        <h2 className="mt-3.5 text-lg leading-6">{a.action.replace(/-(?=\d)/g, "-\u2060")}</h2>
      </div>
      <div className="grid gap-5 p-6 max-sm:p-4.5">
        <ul className="grid gap-2.5">{a.reasons.map((r) => <li key={r} className="flex gap-2.5 text-sm"><Mark status="warn" /><span className="min-w-0 break-words">{plain(r)}</span></li>)}</ul>
        {a.conditions.map((c) => <ConditionBox key={c.key} approval={a} condition={c} onChange={onChange} />)}
        <Stages approval={a} />
        {a.can_sign ? (
          <div className="grid gap-3 border-t border-line pt-5">
            {a.signing_for && <div><Badge tone="accent">You are signing for {person(a.signing_for)}</Badge></div>}
            <Label text="Comment (required to reject)"><textarea className="field" rows={2} maxLength={1000} value={comment} onChange={(e) => setComment(e.target.value)} /></Label>
            <ErrorNote error={error} />
            {blocked && <p className="rounded-xl bg-warn-soft px-3 py-2 text-sm text-warn">{blocked}</p>}
            <div className="grid grid-cols-2 gap-2.5">
              <button className="btn" disabled={busy || !comment.trim()} onClick={() => decide("rejected")}><X className="size-4" aria-hidden />Reject</button>
              <button className="btn btn-primary" disabled={busy || !!blocked} onClick={() => decide("approved")}><Check className="size-4" aria-hidden />Approve</button>
            </div>
          </div>
        ) : !a.why_not?.startsWith("Needs the") && <p className="well text-sm text-mute">{a.why_not}</p>}
      </div>
    </section>
  );
}

function ConditionBox({ approval, condition: c, onChange }: { approval: Approval; condition: Condition; onChange: () => void }) {
  const { can } = useAuth();
  const { busy, error, run } = useAction();
  const [contact, setContact] = useState("");
  const locked = !can("workflows:start") || approval.stages.some((s) => s.signature);
  const save = (path: string, body: object) => run(async () => { await post(`/api/approvals/${approval.id}/${path}`, body); onChange(); });
  const Icon = c.key === "callback" ? Phone : Scale;
  return (
    <fieldset className="well min-w-0" disabled={busy || locked}>
      <legend className="sr-only">{c.label}</legend>
      <div aria-hidden className="mb-3 flex items-center gap-2.5 font-medium"><Icon className="size-4 text-accent" />{c.label}<span className="ml-auto"><Mark status={c.done ? "ok" : c.confirmed === false ? "fail" : "warn"} /></span></div>
      <div className="grid gap-2.5">
        {c.key === "callback" && (
          <>
            <div className="text-lg font-semibold">{c.phone}</div>
            {c.at && <div className="text-sm text-mute">{c.contact} {c.confirmed ? "confirmed" : "did not confirm"}. {person(c.by)}, {when(c.at)}</div>}
            {!c.done && !locked && (
              <form className="grid gap-2.5" onSubmit={(e) => { e.preventDefault(); void save("callback", { contact, confirmed: true }); }}>
                <Label text="Who confirmed the change"><input className="field" required minLength={2} maxLength={120} value={contact} onChange={(e) => setContact(e.target.value)} /></Label>
                <div className="grid grid-cols-2 gap-2">
                  <button type="button" className="btn btn-sm px-2" disabled={contact.trim().length < 2} onClick={() => save("callback", { contact, confirmed: false })}>Not confirmed</button>
                  <button className="btn btn-sm btn-primary px-2" disabled={contact.trim().length < 2}>Confirmed</button>
                </div>
              </form>
            )}
          </>
        )}
        {c.key === "factor" && c.options?.map((o) => (
          <label key={o.key} className={`flex gap-3 rounded-xl border p-3 transition ${c.value === o.key ? "border-accent/50 bg-soft" : "border-line bg-card"} ${o.ok ? "" : "text-mute"}`}>
            <input type="radio" name={`factor-${approval.id}`} className="mt-0.5" disabled={!o.ok} checked={c.value === o.key} onChange={() => save("factor", { factor: o.key })} />
            <span className="min-w-0 text-sm font-medium">{o.label}<span className="block text-xs font-normal text-mute">{o.ok ? "" : "Not met: "}{o.detail}</span></span>
          </label>
        ))}
        <ErrorNote error={error} />
      </div>
    </fieldset>
  );
}
