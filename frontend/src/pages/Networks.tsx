import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { del, post, type Network } from "../api";
import { useAuth } from "../auth";
import Graph, { type Selection } from "../components/Graph";
import { Empty, ErrorNote, Label, Loading, Section, useToast } from "../components/ui";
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
  if (error) return <div className="p-4"><ErrorNote error={error} retry={reload} /></div>;
  if (!data) return <Loading />;
  const current = data.networks.find((n) => n.id === id) ?? (id ? null : data.networks[0]);
  const restore = (e: Exclusion) => restoreAct.run(async () => { await del(`/api/networks/exclusions/${e.id}`); await reload(); toast("Restored"); });
  return (
    <div className="mx-auto max-w-[1360px] px-4 py-5 lg:grid lg:grid-cols-[260px_minmax(0,1fr)] lg:gap-6 lg:px-6">
      <nav aria-label="Networks" className="mb-6">
        <h1 className="mb-2 text-xl">Networks</h1>
        {!data.networks.length && <Empty>No linked customers</Empty>}
        <ul className="bands">
          {data.networks.map((n) => (
            <li key={n.id} className="">
              <Link to={`/networks/${n.id}`} aria-current={n === current ? "page" : undefined} className={`flex justify-between gap-3 px-2 py-2.5 ${n === current ? "marked" : "hover:bg-band"}`}>
                <span className="min-w-0"><span className="font-medium">{n.members.length} customers</span><span className="block text-sm text-mute">{n.id}, {usd(n.moved)} moved</span></span>
                <span className={`text-lg font-semibold ${n.score >= data.report_score ? "text-bad" : "text-mute"}`} title="Score">{n.score}</span>
              </Link>
            </li>
          ))}
        </ul>
        {data.exclusions.length > 0 && (
          <section className="mt-6"><h2 className="mb-1 text-base">Ruled out</h2>
            <ErrorNote error={restoreAct.error} />
            <ul className="bands">{data.exclusions.map((e) => (
              <li key={e.id} className="px-2 flex items-start justify-between gap-2  py-2"><span className="min-w-0 break-words">{e.label}<span className="block text-sm text-mute">{e.reason}. {person(e.created_by)}</span></span>
                {can("workflows:start") && <button className="link" disabled={restoreAct.busy} onClick={() => restore(e)}>Restore</button>}</li>
            ))}</ul></section>
        )}
        {holds.data && holds.data.length > 0 && <Holds rows={holds.data} reload={holds.reload} />}
      </nav>
      {current ? <Detail key={current.id} network={current} report={data.report_score} reload={reload} /> : <Empty>This network no longer exists. <Link className="link" to="/networks">Show all</Link></Empty>}
    </div>
  );
}

function Holds({ rows, reload }: { rows: Hold[]; reload: () => void }) {
  const { can } = useAuth();
  const { busy, error, run } = useAction();
  const [open, setOpen] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  return (
    <section className="mt-6"><h2 className="mb-1 text-base">Accounts on hold</h2>
      <ErrorNote error={error} />
      <ul className="bands">{rows.map((h) => (
        <li key={h.id} className="px-2 py-2">
          <div className="flex justify-between gap-2"><span><span className="font-mono text-sm">{h.account_id}</span><span className="block text-sm text-mute">{when(h.placed_at)}</span></span>
            {can("approvals:decide") && <button className="link" aria-expanded={open === h.id} onClick={() => { setOpen(open === h.id ? null : h.id); setReason(""); }}>Release</button>}</div>
          {open === h.id && (
            <form className="mt-2 flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); void run(async () => { await post(`/api/holds/${h.id}/release`, { reason }); setOpen(null); reload(); }); }}>
              <Label text="Reason" className="flex-1"><input className="field" required minLength={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></Label>
              <button className="btn" disabled={busy}>Release</button>
            </form>
          )}
        </li>
      ))}</ul>
    </section>
  );
}

function Detail({ network: n, report, reload }: { network: Network; report: number; reload: () => Promise<void> }) {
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
  return (
    <div className="min-w-0">
      <header className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl">{n.id}</h2>
        {n.run_id && n.run_status !== "expired" ? <Link className="btn" to={`/cases/network_case/${n.id}`}>Open case</Link>
          : can("workflows:start") && n.score >= report && <button className="btn btn-primary" disabled={busy} onClick={open}>Start case</button>}
      </header>
      <ErrorNote error={error} />
      <Graph network={n} height={400} selected={sel?.ref} onSelect={can("workflows:start") ? setSel : undefined} />
      {sel && (
        <form className="mt-3 flex flex-wrap items-end gap-2 bg-band p-3" onSubmit={(e) => { e.preventDefault(); void exclude(); }}>
          <Label text={`Why is ${sel.label} innocent?`} className="min-w-56 flex-1"><input className="field" autoFocus required minLength={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></Label>
          <button className="btn" disabled={busy || reason.trim().length < 3}>Rule out</button>
          <button type="button" className="btn" onClick={() => setSel(null)}>Cancel</button>
        </form>
      )}
      <div className="mt-6 grid gap-x-8 xl:grid-cols-2">
        <Section title={`Score ${n.score}`}>
          <ul className="bands">{n.signals.map((s) => (
            <li key={s.key} className="px-2 flex gap-4  py-2"><span className="w-7 shrink-0 text-right font-medium">{s.points}</span><span className="min-w-0 break-words"><span className="font-medium">{s.label}</span><span className="block text-mute">{s.detail}</span></span></li>
          ))}</ul>
        </Section>
        <Section title="Members">
          <div className="overflow-x-auto"><table className="w-full"><thead><tr><th>Customer</th><th>Since</th><th className="!text-right">Open alerts</th></tr></thead>
            <tbody>{n.members.map((m) => (
              <tr key={m.id}><td className="cell"><Link className="link" to={`/customers/${m.id}`}>{m.name}</Link> <span className="font-mono text-sm text-mute">{m.id}</span>{m.held && <span className="ml-2 text-sm font-medium text-bad">On hold</span>}</td><td className="cell whitespace-nowrap">{m.customer_since}</td><td className="cell text-right">{m.open_alerts}</td></tr>
            ))}</tbody></table></div>
        </Section>
      </div>
    </div>
  );
}
