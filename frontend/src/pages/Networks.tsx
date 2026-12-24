import { ArrowRight, Ban, Lock, Play, RotateCcw, Users, Waypoints } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { del, post, type Network } from "../api";
import { useAuth } from "../auth";
import { type Selection, Signals } from "../components/Graph";
import NetworkReplay from "../components/Replay";
import { Badge, Empty, ErrorNote, initials, Label, Loading, PageHead, Ring, Section, useToast } from "../components/ui";
import { person, usd, when } from "../format";
import { useAction, useApi } from "../hooks";

interface Exclusion { id: string; ref: string; label: string; reason: string; created_by: string; created_at: string }
interface Data { networks: Network[]; report_score: number; exclusions: Exclusion[] }
interface Hold { id: number; account_id: string; reason: string; placed_at: string }

export default function Networks() {
  const { id } = useParams();
  const { data, error, reload } = useApi<Data>("/api/networks");
  const holds = useApi<Hold[]>("/api/holds");
  const toast = useToast();
  const { can } = useAuth();
  const restoreAct = useAction();
  if (error) return <ErrorNote error={error} retry={reload} />;
  if (!data) return <Loading lines={10} />;
  const current = data.networks.find((n) => n.id === id) ?? (id ? null : data.networks[0]);
  const restore = (e: Exclusion) => restoreAct.run(async () => { await del(`/api/networks/exclusions/${e.id}`); await reload(); toast("Restored"); });
  return (
    <div className="grid gap-5">
      <PageHead title="Networks" note="Customers who act together" />
      {!data.networks.length && <div className="card"><Empty icon={Waypoints}>No linked customers</Empty></div>}
      <nav aria-label="Networks" className="-mx-4 flex gap-3 overflow-x-auto px-4 py-1 [scrollbar-width:none]">
        {data.networks.map((n) => {
          const on = n === current;
          return (
            <Link key={n.id} to={`/networks/${n.id}`} aria-current={on ? "page" : undefined} className={`flex w-60 shrink-0 items-center gap-3.5 rounded-[18px] border p-3.5 shadow-card transition ${on ? "border-accent/50 bg-soft" : "border-line bg-card hover:border-accent/30"}`}>
              <Ring value={n.score / 100} text={String(n.score)} tone={n.score >= 70 ? "bad" : n.score >= data.report_score ? "warn" : "good"} size={52} />
              <span className="min-w-0"><span className="block font-semibold">{n.members.length} customers</span><span className="block truncate text-xs text-mute">{n.id}, {usd(n.moved)}</span></span>
            </Link>
          );
        })}
      </nav>
      {current ? <Detail key={current.id} network={current} report={data.report_score} edits={data.exclusions.map((e) => e.id).join()} reload={reload} /> : <div className="card"><Empty icon={Waypoints}>This network no longer exists. <Link className="link" to="/networks">Show all</Link></Empty></div>}
      {(data.exclusions.length > 0 || !!holds.data?.length) && (
        <div className="grid items-start gap-5 lg:grid-cols-2">
          {holds.data && holds.data.length > 0 && <Holds rows={holds.data} reload={holds.reload} />}
          {data.exclusions.length > 0 && (
            <Section flush title="Ruled out" icon={Ban}>
              {restoreAct.error && <div className="p-4"><ErrorNote error={restoreAct.error} /></div>}
              <ul className="rows">{data.exclusions.map((e) => (
                <li key={e.id} className="flex items-center justify-between gap-3 px-6 py-3.5"><span className="min-w-0 break-words"><span className="font-medium">{e.label}</span><span className="block text-xs text-mute">{e.reason}. {person(e.created_by)}</span></span>
                  {can("workflows:start") && <button className="btn btn-sm" disabled={restoreAct.busy} onClick={() => restore(e)}><RotateCcw className="size-3.5" aria-hidden />Restore</button>}</li>
              ))}</ul>
            </Section>
          )}
        </div>
      )}
    </div>
  );
}

function Holds({ rows, reload }: { rows: Hold[]; reload: () => void }) {
  const { can } = useAuth();
  const { busy, error, run } = useAction();
  const [open, setOpen] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  return (
    <Section flush title="Accounts on hold" icon={Lock}>
      {error && <div className="p-4"><ErrorNote error={error} /></div>}
      <ul className="rows">{rows.map((h) => (
        <li key={h.id} className="px-6 py-3.5">
          <div className="flex items-center justify-between gap-3"><span><span className="font-medium">{h.account_id}</span><span className="block text-xs text-mute">Since {when(h.placed_at)}</span></span>
            {can("approvals:decide") && <button className="btn btn-sm" aria-expanded={open === h.id} onClick={() => { setOpen(open === h.id ? null : h.id); setReason(""); }}>Release</button>}</div>
          {open === h.id && (
            <form className="enter mt-3 flex items-end gap-2.5" onSubmit={(e) => { e.preventDefault(); void run(async () => { await post(`/api/holds/${h.id}/release`, { reason }); setOpen(null); reload(); }); }}>
              <Label text="Reason" className="flex-1"><input className="field" autoFocus required minLength={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></Label>
              <button className="btn btn-primary" disabled={busy}>Release</button>
            </form>
          )}
        </li>
      ))}</ul>
    </Section>
  );
}

function Detail({ network: n, report, edits, reload }: { network: Network; report: number; edits: string; reload: () => Promise<void> }) {
  const { can } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const [sel, setSel] = useState<Selection | null>(null);
  const [reason, setReason] = useState("");
  const { busy, error, run } = useAction();
  const exclude = () => run(async () => {
    const row = await post<Exclusion>("/api/networks/exclusions", { ref: sel!.ref, reason });
    setSel(null); setReason("");
    await reload();
    toast(`${row.label} ruled out`, () => void del(`/api/networks/exclusions/${row.id}`).then(reload));
  });
  const open = () => run(async () => {
    await post("/api/workflows", { workflow: "network_case", subject_id: n.id });
    navigate(`/cases/network_case/${n.id}`);
  });
  const taken = n.run_id && n.run_status !== "expired";
  return (
    <>
      <Section title={n.id} icon={Waypoints} aside={taken ? <Link className="btn btn-sm" to={`/cases/network_case/${n.id}`}>Open case<ArrowRight className="size-4" aria-hidden /></Link>
        : can("workflows:start") && n.score >= report && <button className="btn btn-sm btn-primary" disabled={busy} onClick={open}><Play className="size-3.5" aria-hidden />Start case</button>}>
        {error && <div className="mb-4"><ErrorNote error={error} /></div>}
        <NetworkReplay key={edits} network={n} height={400} selected={sel?.ref} onSelect={can("workflows:start") ? setSel : undefined} />
        {sel && (
          <form className="well enter mt-4 flex flex-wrap items-end gap-2.5" onSubmit={(e) => { e.preventDefault(); void exclude(); }}>
            <Label text={`Why is ${sel.label} innocent?`} className="min-w-56 flex-1"><input className="field" autoFocus required minLength={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></Label>
            <button type="button" className="btn" onClick={() => setSel(null)}>Cancel</button>
            <button className="btn btn-primary" disabled={busy || reason.trim().length < 3}>Rule out</button>
          </form>
        )}
      </Section>
      <div className="grid items-start gap-5 xl:grid-cols-2">
        <Signals network={n} report={report} />
        <Section flush title="Members" icon={Users}>
          <ul className="rows">{n.members.map((m) => (
            <li key={m.id}><Link to={`/customers/${m.id}`} className="flex items-center gap-3 px-6 py-3 transition hover:bg-well -outline-offset-2">
              <span className="avatar">{initials(m.name)}</span><span className="min-w-0 flex-1"><span className="block truncate font-medium">{m.name}</span><span className="block text-xs text-mute">{m.id}, since {m.customer_since}</span></span>
              {m.held && <Badge tone="bad">On hold</Badge>}{m.open_alerts > 0 && <Badge tone="warn">{m.open_alerts} {m.open_alerts === 1 ? "alert" : "alerts"}</Badge>}
            </Link></li>
          ))}</ul>
        </Section>
      </div>
    </>
  );
}
