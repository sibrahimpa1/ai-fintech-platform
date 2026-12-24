import { useEffect, useMemo, useRef, useState } from "react";
import type { Network } from "../api";
import { day, usd } from "../format";

export interface Selection { ref: string; label: string; ids: string[] }
interface Node { id: string; kind: "customer" | "device" | "vendor"; label: string; x: number; y: number }
interface Edge { a: string; b: string; kind: string }

/** Deterministic force layout: same network, same picture. */
function layout(network: Network, W: number, height: number): { nodes: Node[]; edges: Edge[] } {
  const nodes: Node[] = network.members.map((m) => ({ id: m.id, kind: "customer", label: m.name, x: 0, y: 0 }));
  const edges: Edge[] = [];
  const seen = new Set<string>();
  for (const l of network.links) {
    if (l.kind === "transfer") { edges.push({ a: l.a, b: l.b, kind: "transfer" }); continue; }
    if (!nodes.some((n) => n.id === l.ref)) nodes.push({ id: l.ref, kind: "device", label: l.label, x: 0, y: 0 });
    for (const m of [l.a, l.b]) if (!seen.has(m + l.ref)) { seen.add(m + l.ref); edges.push({ a: m, b: l.ref, kind: l.kind }); }
  }
  for (const v of network.vendors) { nodes.push({ id: v.id, kind: "vendor", label: v.name, x: 0, y: 0 }); edges.push({ a: v.id, b: v.customer_id, kind: "vendor" }); }
  nodes.forEach((n, i) => {
    const angle = (i / nodes.length) * 2 * Math.PI;
    n.x = Math.cos(angle) * 100; n.y = Math.sin(angle) * 80;
  });
  const at = new Map(nodes.map((n) => [n.id, n]));
  for (let step = 0; step < 400; step++) {
    const heat = 1 - step / 400;
    const force = nodes.map(() => [0, 0]);
    nodes.forEach((a, i) => nodes.forEach((b, j) => {
      if (i >= j) return;
      const dx = a.x - b.x || 0.1, dy = a.y - b.y || 0.1, d2 = Math.max(100, dx * dx + dy * dy), f = 9000 / d2, d = Math.sqrt(d2);
      force[i][0] += (dx / d) * f; force[i][1] += (dy / d) * f; force[j][0] -= (dx / d) * f; force[j][1] -= (dy / d) * f;
    }));
    for (const e of edges) {
      const a = at.get(e.a)!, b = at.get(e.b)!, i = nodes.indexOf(a), j = nodes.indexOf(b);
      const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || 1, f = (d - 90) * 0.06;
      force[i][0] += (dx / d) * f; force[i][1] += (dy / d) * f; force[j][0] -= (dx / d) * f; force[j][1] -= (dy / d) * f;
    }
    nodes.forEach((n, i) => { n.x += Math.max(-12, Math.min(12, force[i][0])) * heat; n.y += Math.max(-12, Math.min(12, force[i][1])) * heat; });
  }
  const xs = nodes.map((n) => n.x), ys = nodes.map((n) => n.y);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  for (const n of nodes) {
    n.x = 80 + ((n.x - x0) / (x1 - x0 || 1)) * (W - 160);
    n.y = 28 + ((n.y - y0) / (y1 - y0 || 1)) * (height - 80);
  }
  return { nodes, edges };
}

export default function Graph({ network, height = 400, selected, onSelect }: {
  network: Network; height?: number; selected?: string | null; onSelect?: (s: Selection | null) => void;
}) {
  // Drawn at the real width, so labels keep their size. Narrow screens scroll sideways.
  const box = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(640);
  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setW(Math.max(560, Math.round(e.contentRect.width))));
    ro.observe(box.current!);
    return () => ro.disconnect();
  }, []);
  const { nodes, edges } = useMemo(() => layout(network, W, height), [network, W, height]);
  const at = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const [upTo, setUpTo] = useState(network.transfers.length);
  const count = Math.min(upTo, network.transfers.length);
  const flows = useMemo(() => {
    const m = new Map<string, { from: string; to: string; amount: number }>();
    for (const t of network.transfers.slice(0, count)) {
      const k = `${t.from}>${t.to}`, f = m.get(k) ?? { from: t.from, to: t.to, amount: 0 };
      f.amount += t.amount; m.set(k, f);
    }
    return [...m.values()];
  }, [network, count]);
  const max = Math.max(...network.transfers.map((t) => t.amount), 1);
  const last = network.transfers[count - 1];
  const hot = new Set(last && count < network.transfers.length ? [`${last.from}>${last.to}`] : []);

  const pick = (n: Node) => {
    if (!onSelect) return;
    const ref = n.kind === "customer" ? `customer:${n.id}` : n.id;
    onSelect(selected === ref ? null : { ref, label: n.label, ids: [n.id] });
  };
  return (
    <div>
      <div ref={box} className="overflow-x-auto bg-sheet">
        <svg width={W} height={height} className="block" role="group" aria-label={`Network ${network.id}`}>
          <defs>
            {["ink", "bad"].map((c) => <marker key={c} id={`arrow-${c}`} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse" orient="auto"><path d="M0 0L8 4L0 8z" fill={`var(--color-${c})`} /></marker>)}
          </defs>
          {edges.filter((e) => e.kind !== "transfer").map((e, i) => {
            const a = at.get(e.a)!, b = at.get(e.b)!;
            return <line key={i} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={`var(--color-${e.kind === "vendor" ? "bad" : "edge"})`} strokeDasharray={e.kind === "vendor" ? undefined : "3 4"} strokeWidth={e.kind === "vendor" ? 2 : 1.25} />;
          })}
          {flows.map((f) => {
            const a = at.get(f.from), b = at.get(f.to);
            if (!a || !b) return null;
            const d = Math.hypot(b.x - a.x, b.y - a.y) || 1, ux = (b.x - a.x) / d, uy = (b.y - a.y) / d;
            const bend = 14, mx = (a.x + b.x) / 2 - uy * bend, my = (a.y + b.y) / 2 + ux * bend, on = hot.has(`${f.from}>${f.to}`);
            return (
              <g key={`${f.from}>${f.to}`} className={on ? "text-bad" : "text-ink"}>
                <path d={`M${a.x + ux * 14} ${a.y + uy * 14}Q${mx} ${my} ${b.x - ux * 16} ${b.y - uy * 16}`} fill="none" stroke="currentColor" strokeWidth={1 + (3 * f.amount) / max} markerEnd={`url(#arrow-${on ? "bad" : "ink"})`} />
              </g>
            );
          })}
          {nodes.map((n) => {
            const ref = n.kind === "customer" ? `customer:${n.id}` : n.id, on = selected === ref;
            const act = onSelect && n.kind !== "vendor";
            return (
              <g key={n.id} transform={`translate(${n.x} ${n.y})`} {...(act && {
                role: "button", tabIndex: 0, "aria-pressed": on, "aria-label": n.label, className: "cursor-pointer", onClick: () => pick(n),
                onKeyDown: (e: React.KeyboardEvent) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(n); } },
              })}>
                <rect x="-44" y="-16" width="88" height="50" fill="transparent" />
                {n.kind === "customer" && <circle r="11" fill={on ? "var(--color-ink)" : "var(--color-sheet)"} stroke="var(--color-ink)" strokeWidth="2.5" />}
                {n.kind === "device" && <rect x="-8" y="-8" width="16" height="16" rx="2" fill={on ? "var(--color-ink)" : "var(--color-band)"} stroke="var(--color-mute)" strokeWidth="1.5" />}
                {n.kind === "vendor" && <rect x="-9" y="-9" width="18" height="18" transform="rotate(45)" fill="var(--color-bad-soft)" stroke="var(--color-bad)" strokeWidth="2" />}
                <text y="28" textAnchor="middle" fontSize="13" fontWeight={n.kind === "customer" ? 500 : 400} fill={n.kind === "customer" ? "var(--color-ink)" : "var(--color-mute)"} stroke="var(--color-sheet)" strokeWidth="4" paintOrder="stroke">{n.label}</text>
              </g>
            );
          })}
          {flows.map((f) => {
            const a = at.get(f.from), b = at.get(f.to);
            if (!a || !b) return null;
            const d = Math.hypot(b.x - a.x, b.y - a.y) || 1;
            return <text key={`${f.from}>${f.to}`} x={(a.x + b.x) / 2 - ((b.y - a.y) / d) * 14} y={(a.y + b.y) / 2 + ((b.x - a.x) / d) * 14 + 4} textAnchor="middle" fontSize="13" className="pointer-events-none" fill={`var(--color-${hot.has(`${f.from}>${f.to}`) ? "bad" : "ink"})`} stroke="var(--color-sheet)" strokeWidth="4" paintOrder="stroke">{usd(f.amount)}</text>;
          })}
        </svg>
      </div>
      {network.transfers.length > 1 && (
        <label className="mt-2 flex flex-wrap items-center gap-x-3 text-sm text-mute">
          Transfers
          <input type="range" min={1} max={network.transfers.length} value={count} onChange={(e) => setUpTo(+e.target.value)} className="w-40" aria-valuetext={`${count} of ${network.transfers.length}`} />
          {last && <span>{count} of {network.transfers.length}, through {day(last.ts)}</span>}
        </label>
      )}
    </div>
  );
}
