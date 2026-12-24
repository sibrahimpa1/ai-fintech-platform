import { useEffect, useMemo, useRef, useState } from "react";
import type { Network } from "../api";
import { day } from "../format";
import { amountText, layout, textWidth, type Node } from "./graphLayout";

export interface Selection { ref: string; label: string; ids: string[] }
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
  const { nodes, edges, flows } = useMemo(() => layout(network, W, height), [network, W, height]);
  const [upTo, setUpTo] = useState(network.transfers.length);
  const count = Math.min(upTo, network.transfers.length);
  const sent = useMemo(() => {
    const m = new Map<string, number>();
    for (const t of network.transfers.slice(0, count)) m.set(`${t.from}>${t.to}`, (m.get(`${t.from}>${t.to}`) ?? 0) + t.amount);
    return m;
  }, [network, count]);
  const max = Math.max(...flows.map((f) => f.amount), 1);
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
          {edges.map((e, i) => (
            <line key={i} x1={e.a.x} y1={e.a.y} x2={e.b.x} y2={e.b.y} stroke={`var(--color-${e.kind === "vendor" ? "bad" : "edge"})`} strokeDasharray={e.kind === "vendor" ? undefined : "3 4"} strokeWidth={e.kind === "vendor" ? 2 : 1.25} />
          ))}
          {flows.filter((f) => sent.has(f.key)).map((f) => {
            const tone = hot.has(f.key) ? "bad" : "ink";
            return (
              <path key={f.key} d={`M${f.start.x} ${f.start.y}Q${f.bend.x} ${f.bend.y} ${f.end.x} ${f.end.y}`} fill="none"
                stroke={`var(--color-${tone})`} strokeWidth={1 + (3 * sent.get(f.key)!) / max} markerEnd={`url(#arrow-${tone})`} />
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
                <circle r="20" fill="transparent" />
                {n.kind === "customer" && <circle r="11" fill={on ? "var(--color-ink)" : "var(--color-sheet)"} stroke="var(--color-ink)" strokeWidth="2.5" />}
                {n.kind === "device" && <rect x="-8" y="-8" width="16" height="16" rx="2" fill={on ? "var(--color-ink)" : "var(--color-band)"} stroke="var(--color-mute)" strokeWidth="1.5" />}
                {n.kind === "vendor" && <rect x="-9" y="-9" width="18" height="18" transform="rotate(45)" fill="var(--color-bad-soft)" stroke="var(--color-bad)" strokeWidth="2" />}
                <text data-label x={n.text.x - n.x} y={n.text.y - n.y + 4.5} textAnchor="middle" fontSize="13" fontWeight={n.kind === "customer" ? 500 : 400} fill={n.kind === "customer" ? "var(--color-ink)" : "var(--color-mute)"} stroke="var(--color-sheet)" strokeWidth="4" paintOrder="stroke">{n.label}</text>
              </g>
            );
          })}
          {flows.filter((f) => sent.has(f.key)).map((f) => {
            const text = amountText(sent.get(f.key)!), w = textWidth(text);
            return (
              <g key={f.key} className="pointer-events-none">
                <rect x={f.text.x - w / 2} y={f.text.y - 7} width={w} height="14" fill="var(--color-sheet)" />
                <text data-label x={f.text.x} y={f.text.y + 4.5} textAnchor="middle" fontSize="13" fill={`var(--color-${hot.has(f.key) ? "bad" : "ink"})`}>{text}</text>
              </g>
            );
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
