import { ChevronRight, LayoutGrid, Play, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { post, type CaseList } from "../api";
import { useAuth } from "../auth";
import { caseKey, caseUrl, DueBadge, listPath, readFilter, signText, type View } from "../components/cases";
import { Empty, ErrorNote, KIND_ICON, Loading, PageHead, Status, Tabs, useToast } from "../components/ui";
import { KIND, money, setServerNow } from "../format";
import { useAction, useApi, useDebounced, usePoll } from "../hooks";

const MAX = 25;

export default function Cases() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const toast = useToast();
  const filter = readFilter(params);
  const [q, setQ] = useState(filter.q);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const list = useRef<HTMLTableSectionElement>(null);
  const start = useAction();
  const term = useDebounced(q, 200);
  const { data, stale, error, reload } = useApi<CaseList>(listPath({ ...filter, q: term }));
  const shown = data ?? (stale as CaseList | null);
  const rows = useMemo(() => shown?.rows ?? [], [shown]);
  useEffect(() => { if (data) setServerNow(data.now); }, [data]);
  usePoll(reload, 2_000, rows.some((r) => r.status === "running"));
  usePoll(reload, 30_000, true);

  const set = (name: string, value: string) => setParams((now) => {
    const next = new URLSearchParams(now);
    if (value) next.set(name, value); else next.delete(name);
    return next;
  }, { replace: true });
  // The search is part of the address, so that a case opened from here can come back to it.
  useEffect(() => { if (term !== filter.q) set("q", term); }, [term]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setPicked(new Set()), [filter.view, filter.kind, term]);
  const search = params.size ? `?${params}` : "";

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement).closest("input, textarea, select, [contenteditable]")) return;
      if (e.key === "/") { e.preventDefault(); document.getElementById("case-search")?.focus(); }
      if (e.key !== "j" && e.key !== "k") return;
      e.preventDefault();
      const links = [...(list.current?.querySelectorAll<HTMLElement>("a[data-case]") ?? [])], at = links.indexOf(document.activeElement as HTMLElement);
      links[Math.max(0, Math.min(links.length - 1, at + (e.key === "j" ? 1 : -1)))]?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const startPicked = () => start.run(async () => {
    const items = [...picked].slice(0, MAX).map((k) => ({ workflow: k.split("/")[0], subject_id: k.split("/").slice(1).join("/") }));
    const res = await post<{ started: string[]; skipped: string[] }>("/api/workflows/bulk", { items });
    toast(`${res.started.length} started${res.skipped.length ? `, ${res.skipped.length} already taken` : ""}`);
    setPicked(new Set());
    await reload();
  });
  const pick = (k: string) => setPicked((s) => { const n = new Set(s); if (!n.delete(k)) n.add(k); return n; });
  const pickable = can("workflows:start") ? rows.filter((r) => r.status === "new") : [];
  const every = shown ? Object.values(shown.kinds).reduce((a, b) => a + b, 0) : null;

  return (
    <div className="grid gap-5">
      <PageHead title="Cases">
        <Tabs<View> label="View" value={filter.view} onChange={(v) => set("view", v === "open" ? "" : v)}
          items={[["open", "Open", shown?.counts.open], ["mine", "To sign", shown?.counts.mine], ["done", "Closed", shown?.counts.done]]} />
      </PageHead>
      <div role="group" aria-label="Type" className="-mx-4 flex gap-3 overflow-x-auto px-4 py-1 [scrollbar-width:none] md:mx-0 md:grid md:grid-cols-5 md:px-0">
        {[["", "All", LayoutGrid, every] as const, ...Object.entries(KIND).map(([k, text]) => [k, `${text}s`, KIND_ICON[k], shown?.kinds[k]] as const)].map(([k, text, Icon, count]) => {
          const on = filter.kind === k;
          return (
            <button key={k} aria-pressed={on} onClick={() => set("kind", k)} className={`flex shrink-0 items-center gap-3 rounded-[16px] border p-3 pr-5 text-left shadow-card transition ${on ? "border-accent/50 bg-soft" : "border-line bg-card hover:border-accent/30"}`}>
              <span className={`grid size-10 place-items-center rounded-xl max-lg:md:hidden ${on ? "bg-(image:--coin) text-white" : "bg-soft text-accent"}`}><Icon className="size-4.5" aria-hidden /></span>
              <span><span className="block text-xs text-mute">{text}</span><span className="block text-lg leading-5 font-semibold">{count ?? "–"}</span></span>
            </button>
          );
        })}
      </div>
      {error && <ErrorNote error={error} retry={reload} />}
      {!shown && !error && <Loading lines={10} />}
      {shown && (
        <section className="card flush" aria-label="Cases">
          <div className="card-head">
            <label className="relative w-full sm:w-72"><Search className="absolute top-2.5 left-3 size-4.5 text-mute" aria-hidden />
              <input id="case-search" type="search" className="field pl-10" placeholder="Search" aria-label="Search cases" title="Press / to search, j and k to move" value={q} onChange={(e) => setQ(e.target.value)} /></label>
            {pickable.length > 0 && (
              <div className="ml-auto flex items-center gap-2 max-sm:ml-0">
                {picked.size > 0 && <button className="btn btn-sm" onClick={() => setPicked(new Set())}>Clear</button>}
                {picked.size < Math.min(MAX, pickable.length) && <button className="btn btn-sm" onClick={() => setPicked(new Set(pickable.slice(0, MAX).map(caseKey)))}>Select {pickable.length > MAX ? `first ${MAX}` : "all new"}</button>}
                {picked.size > 0 && <button className="btn btn-sm btn-primary" disabled={start.busy || picked.size > MAX} onClick={startPicked}><Play className="size-3.5" aria-hidden />{picked.size > MAX ? `${MAX} at most` : `Start ${picked.size}`}</button>}
              </div>
            )}
          </div>
          {start.error && <div className="p-4"><ErrorNote error={start.error} /></div>}
          {!rows.length ? <Empty>{term ? "No case matches" : filter.view === "mine" ? "Nothing to sign" : "No cases"}</Empty> : (
            <table className="table">
              <thead className="max-md:hidden"><tr><th>Case</th><th className="r">Amount</th><th>Status</th><th className="max-lg:hidden">Due</th><th><span className="sr-only">Open</span></th></tr></thead>
              <tbody ref={list}>
                {rows.map((r) => {
                  const Icon = KIND_ICON[r.kind], k = caseKey(r), can = pickable.includes(r);
                  return (
                    <tr key={k} className={`relative ${picked.has(k) ? "bg-soft" : ""}`}>
                      <td className="w-full max-w-0 min-w-0">
                        <div className="flex items-center gap-3.5">
                          {can ? <input type="checkbox" className="relative z-10 mx-[11px]" checked={picked.has(k)} onChange={() => pick(k)} aria-label={`Select ${r.subject_id}`} />
                            : <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-soft text-accent max-sm:hidden"><Icon className="size-4.5" aria-hidden /></span>}
                          <div className="min-w-0 flex-1">
                            <div className="flex justify-between gap-3"><Link to={caseUrl(r, search)} data-case={k} className="block truncate font-medium after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:rounded-lg focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-accent">{r.title}</Link><span className="font-medium md:hidden">{money(r.amount)}</span></div>
                            <div className="truncate text-xs text-mute">{KIND[r.kind]} {r.subject_id}{r.detail && r.detail !== r.subject_id && `, ${r.detail}`}</div>
                            <div className="mt-2 flex flex-wrap gap-1.5 md:hidden"><Status value={r.status} text={signText(r)} tone={r.can_sign ? "accent" : undefined} /><DueBadge due={r.due} /></div>
                          </div>
                        </div>
                      </td>
                      <td className="r font-medium max-md:hidden">{money(r.amount)}</td>
                      <td className="max-md:hidden"><span className="flex items-center gap-2"><Status value={r.status} text={signText(r)} tone={r.can_sign ? "accent" : undefined} />{r.signatures && r.signatures[1] > 1 && <span className="text-xs whitespace-nowrap text-mute">{r.signatures[0]} of {r.signatures[1]} signed</span>}</span></td>
                      <td className="max-lg:hidden"><DueBadge due={r.due} /></td>
                      <td className="w-10 max-md:hidden"><ChevronRight className="size-4 text-mute" aria-hidden /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </section>
      )}
    </div>
  );
}
