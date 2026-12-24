import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { post, type CaseList, type CaseRow } from "../api";
import { useAuth } from "../auth";
import CaseFile from "../components/CaseFile";
import { Empty, ErrorNote, Loading, Status, Tabs, useToast } from "../components/ui";
import { due, KIND, money, setServerNow } from "../format";
import { useAction, useApi, useDebounced, usePoll } from "../hooks";

type View = "open" | "mine" | "done";
const key = (r: { kind: string; subject_id: string }) => `${r.kind}/${r.subject_id}`;
const caseUrl = (r: CaseRow, search: string) => `/cases/${key(r)}${search}`;

function Row({ row, active, search, picked, onPick }: { row: CaseRow; active: boolean; search: string; picked: boolean; onPick?: () => void }) {
  const d = due(row.due);
  const waiting = row.status === "awaiting_approval";
  return (
    <li className={`relative flex border-b border-rule ${active ? "marked" : "hover:bg-sheet"}`}>
      <span className="flex w-9 shrink-0 justify-center pt-3">
        {onPick && <input type="checkbox" checked={picked} onChange={onPick} aria-label={`Select ${row.subject_id}`} />}
      </span>
      <Link to={caseUrl(row, search)} data-case={key(row)} aria-current={active ? "true" : undefined} className="min-w-0 flex-1 py-2 pr-3 -outline-offset-2">
        <span className="flex items-baseline justify-between gap-3">
          <span className="truncate font-medium">{row.title}</span><span className="shrink-0">{money(row.amount)}</span>
        </span>
        <span className="mt-0.5 flex items-center justify-between gap-3 text-sm text-mute">
          <span className="truncate">{KIND[row.kind]} {row.detail && row.status === "new" ? row.detail : row.subject_id}</span>
          <span className={`shrink-0 ${d?.late ? "font-medium text-bad" : d?.soon ? "text-warn" : ""}`}>{d?.text}</span>
        </span>
        {row.status !== "new" && (
          <span className="mt-1 block truncate">
            <Status value={row.status} text={waiting ? (row.can_sign ? "You can sign" : row.waiting_on ? `Needs ${row.waiting_on}` : undefined) : undefined} />
            {waiting && row.signatures && row.signatures[1] > 1 && <span className="ml-2 text-sm text-mute">{row.signatures[0]} of {row.signatures[1]} signed</span>}
          </span>
        )}
      </Link>
    </li>
  );
}

export default function Queue() {
  const { can } = useAuth();
  const { kind: openKind, subject } = useParams();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const toast = useToast();
  const [q, setQ] = useState(params.get("q") ?? "");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const list = useRef<HTMLUListElement>(null);
  const start = useAction();

  const view = (["open", "mine", "done"].includes(params.get("view") ?? "") ? params.get("view") : "open") as View;
  const kind = params.get("kind") ?? "";
  const term = useDebounced(q, 200);
  const query = new URLSearchParams({ view, limit: "300", ...(kind && { kind }), ...(term && { q: term }) });
  const { data, stale, error, reload } = useApi<CaseList>(`/api/cases?${query}`);
  const shown = data ?? (stale as CaseList | null);
  const rows = useMemo(() => shown?.rows ?? [], [shown]);
  const selected = openKind && subject ? `${openKind}/${subject}` : null;
  const search = params.size ? `?${params}` : "";

  useEffect(() => { if (data) setServerNow(data.now); }, [data]);
  usePoll(reload, 2_000, rows.some((r) => r.status === "running"));
  usePoll(reload, 30_000, true);

  const set = (name: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(name, value); else next.delete(name);
    setPicked(new Set());
    setParams(next, { replace: true });
  };

  // On a wide screen the first case is open by default.
  useEffect(() => {
    if (!selected && rows.length && window.matchMedia("(min-width: 1024px)").matches) navigate(caseUrl(rows[0], search), { replace: true });
  }, [selected, rows, navigate, search]);

  const move = useCallback((step: number) => {
    if (!rows.length) return;
    const i = rows.findIndex((r) => key(r) === selected);
    const next = rows[Math.min(rows.length - 1, Math.max(0, i + step))];
    navigate(caseUrl(next, search), { replace: true });
    list.current?.querySelector(`[data-case="${CSS.escape(key(next))}"]`)?.scrollIntoView({ block: "nearest" });
  }, [rows, selected, search, navigate]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement).closest("input, textarea, select, [contenteditable]")) return;
      if (e.key === "j" || e.key === "k") { e.preventDefault(); move(e.key === "j" ? 1 : -1); }
      if (e.key === "/") { e.preventDefault(); document.getElementById("case-search")?.focus(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [move]);

  const startPicked = () => start.run(async () => {
    const items = [...picked].slice(0, 25).map((k) => ({ workflow: k.split("/")[0], subject_id: k.split("/").slice(1).join("/") }));
    const res = await post<{ started: string[]; skipped: string[] }>("/api/workflows/bulk", { items });
    toast(`${res.started.length} started${res.skipped.length ? `, ${res.skipped.length} already taken` : ""}`);
    setPicked(new Set());
    await reload();
  });
  const pick = (k: string) => setPicked((s) => { const n = new Set(s); if (!n.delete(k)) n.add(k); return n; });
  const pickable = can("workflows:start") ? rows.filter((r) => r.status === "new") : [];

  return (
    <div className="flex h-full">
      <section aria-label="Cases" className={`flex min-h-0 w-full flex-col night lg:w-[372px] lg:shrink-0 ${selected ? "max-lg:hidden" : ""}`}>
        <div className="space-y-2 p-3">
          <div className="flex items-center justify-between gap-2">
            <h1 className="sr-only">Queue</h1>
            <Tabs<View> label="View" value={view} onChange={(v) => set("view", v === "open" ? "" : v)}
              items={[["open", "Open", shown?.counts.open], ["mine", "To sign", shown?.counts.mine], ["done", "Closed", shown?.counts.done]]} />
          </div>
          <div className="flex gap-2">
            <input id="case-search" type="search" className="field" placeholder="Search" aria-label="Search cases" title="Press / to search, j and k to move" value={q} onChange={(e) => setQ(e.target.value)} />
            <select className="field max-w-36" aria-label="Type" value={kind} onChange={(e) => set("kind", e.target.value)}>
              <option value="">All types</option>
              {Object.entries(KIND).map(([k, text]) => <option key={k} value={k}>{text}s{shown ? ` (${shown.kinds[k] ?? 0})` : ""}</option>)}
            </select>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {error && <div className="p-3"><ErrorNote error={error} retry={reload} /></div>}
          {!shown && !error && <Loading lines={12} />}
          {shown && rows.length === 0 && <Empty>{term ? "No case matches" : view === "mine" ? "Nothing to sign" : "No cases"}</Empty>}
          <ul ref={list} className="bands">
            {rows.map((r) => (
              <Row key={key(r)} row={r} active={key(r) === selected} search={search} picked={picked.has(key(r))}
                onPick={pickable.includes(r) ? () => pick(key(r)) : undefined} />
            ))}
          </ul>
        </div>
        {picked.size > 0 && (
          <div className="space-y-2 bg-sheet p-3">
            <ErrorNote error={start.error} />
            <div className="flex items-center gap-2">
              <button className="btn btn-primary flex-1" disabled={start.busy || picked.size > 25} onClick={startPicked}>{picked.size > 25 ? "25 at most" : `Start ${picked.size}`}</button>
              {pickable.length > picked.size && pickable.length <= 25 && <button className="btn" onClick={() => setPicked(new Set(pickable.map(key)))}>All {pickable.length}</button>}
              <button className="btn" onClick={() => setPicked(new Set())}>Clear</button>
            </div>
          </div>
        )}
      </section>
      <div className={`min-w-0 flex-1 ${selected ? "" : "max-lg:hidden"}`}>
        {selected && openKind && subject
          ? <CaseFile key={selected} kind={openKind} subject={subject} back={`/${search}`} onChange={reload} />
          : shown && <Empty>No case selected</Empty>}
      </div>
    </div>
  );
}
