import { Pause, Play, Radar } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { Network } from "../api";
import { day } from "../format";
import { useWidth } from "./charts";
import { Badge, Section } from "./ui";
import { amountText, layout, textWidth, type Node } from "./graphLayout";

export interface Selection { ref: string; label: string; ids: string[] }
export default function Graph({ network, height = 400, selected, onSelect }: {
  network: Network; height?: number; selected?: string | null; onSelect?: (s: Selection | null) => void;
}) {
  // Drawn at the real width, so labels keep their size. Narrow screens scroll sideways.
  const [box, W] = useWidth(560);
  const { nodes, edges, flows } = useMemo(() => layout(network, W, height), [network, W, height]);
  const [upTo, setUpTo] = useState(network.transfers.length);
  const [playing, setPlaying] = useState(false);
  const count = Math.min(upTo, network.transfers.length);
  useEffect(() => {
    if (!playing) return;
    if (count >= network.transfers.length) { setPlaying(false); return; }
    const t = setTimeout(() => setUpTo(count + 1), 700);
    return () => clearTimeout(t);
  }, [playing, count, network]);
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
      <div ref={box} tabIndex={0} role="region" aria-label="Network drawing" className="overflow-x-auto rounded-[14px] border border-line bg-well bg-[radial-gradient(var(--color-edge)_1px,transparent_1px)] bg-size-[22px_22px]">
        <svg width={W} height={height} className="block" role="group" aria-label={`Network ${network.id}`}>
          <defs>
            <linearGradient id="node" x1="0" y1="0" x2="1" y2="1"><stop stopColor="#047857" /><stop offset="1" stopColor="#10b981" /></linearGradient>
            {(["accent", "bad"] as const).map((c) => <marker key={c} id={`arrow-${c}`} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient="auto"><path d="M0 0.5L8 4L0 7.5z" fill={`var(--color-${c})`} /></marker>)}
          </defs>
          {edges.map((e, i) => (
            <line key={i} x1={e.a.x} y1={e.a.y} x2={e.b.x} y2={e.b.y} stroke={e.kind === "vendor" ? "var(--color-bad)" : "#8fa39a"} strokeDasharray={e.kind === "vendor" ? undefined : "3 5"} strokeWidth={e.kind === "vendor" ? 2 : 1.5} strokeLinecap="round" />
          ))}
          {flows.filter((f) => sent.has(f.key)).map((f) => {
            const tone = hot.has(f.key) ? "bad" : "accent";
            return (
              <path key={f.key} d={`M${f.start.x} ${f.start.y}Q${f.bend.x} ${f.bend.y} ${f.end.x} ${f.end.y}`} fill="none" strokeOpacity={tone === "bad" ? 1 : 0.75}
                stroke={`var(--color-${tone})`} strokeWidth={1.5 + (3.5 * sent.get(f.key)!) / max} markerEnd={`url(#arrow-${tone})`} className="transition-[stroke,stroke-width] duration-200" />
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
                <circle r="20" fill={on ? "var(--color-accent-2)" : "transparent"} fillOpacity="0.25" />
                {n.kind === "customer" && <><circle r="13" fill="url(#node)" stroke="#fff" strokeWidth="2" /><path d="M-4.5 5.5c0-5 9-5 9 0M0-5a2.6 2.6 0 1 1 0 5.2 2.6 2.6 0 1 1 0-5.2" fill="none" stroke="#fff" strokeWidth="1.7" strokeLinecap="round" /></>}
                {n.kind === "device" && <rect x="-9" y="-9" width="18" height="18" rx="6" fill={on ? "var(--color-ink)" : "#fff"} stroke="#64756d" strokeWidth="1.75" />}
                {n.kind === "vendor" && <rect x="-8.5" y="-8.5" width="17" height="17" rx="3.5" transform="rotate(45)" fill="var(--color-bad-soft)" stroke="var(--color-bad)" strokeWidth="2" />}
                <text data-label x={n.text.x - n.x} y={n.text.y - n.y + 4} textAnchor="middle" fontSize="12" fontWeight={n.kind === "customer" ? 600 : 450} fill={n.kind === "customer" ? "var(--color-ink)" : "var(--color-mute)"} stroke="var(--color-well)" strokeWidth="4" paintOrder="stroke">{n.label}</text>
              </g>
            );
          })}
          {flows.filter((f) => sent.has(f.key)).map((f) => {
            const text = amountText(sent.get(f.key)!), w = textWidth(text), on = hot.has(f.key);
            return (
              <g key={f.key} className="pointer-events-none">
                <rect x={f.text.x - w / 2 - 1} y={f.text.y - 8} width={w + 2} height="16" rx="6" fill={on ? "var(--color-bad)" : "#fff"} stroke={on ? "none" : "var(--color-line)"} />
                <text data-label x={f.text.x} y={f.text.y + 4} textAnchor="middle" fontSize="12" fontWeight="600" fill={on ? "#fff" : "var(--color-accent)"}>{text}</text>
              </g>
            );
          })}
        </svg>
      </div>
      {network.transfers.length > 1 && (
        <div className="mt-3.5 flex flex-wrap items-center gap-x-4 gap-y-2">
          <button className="btn btn-sm btn-icon size-9" aria-label={playing ? "Pause" : "Play transfers"} onClick={() => { if (!playing && count >= network.transfers.length) setUpTo(1); setPlaying(!playing); }}>{playing ? <Pause className="size-4" aria-hidden /> : <Play className="size-4" aria-hidden />}</button>
          <input type="range" aria-label="Transfers" min={1} max={network.transfers.length} value={count} onChange={(e) => { setPlaying(false); setUpTo(+e.target.value); }} className="min-w-32 flex-1" aria-valuetext={`${count} of ${network.transfers.length}`} />
          {last && <span className="text-sm text-mute"><span className="font-semibold text-ink">{count} of {network.transfers.length}</span> transfers, through {day(last.ts)}</span>}
        </div>
      )}
    </div>
  );
}

/** Why these customers were linked, and the points each reason adds. */
export function Signals({ network: n, report = 0 }: { network: Network; report?: number }) {
  return (
    <Section title="Signals" icon={Radar} aside={<Badge tone={n.score >= 70 ? "bad" : report && n.score >= report ? "warn" : "mute"}>Score {n.score}</Badge>}>
      <ul className="grid gap-4">{n.signals.map((s) => (
        <li key={s.key}>
          <div className="flex justify-between gap-3"><span className="font-medium">{s.label}</span><span className="font-semibold">{s.points}</span></div>
          <div className="my-1.5 h-2 rounded-full bg-ink/6" aria-hidden><span className="block h-full rounded-full bg-(image:--coin)" style={{ width: `${Math.min(100, (s.points / 40) * 100)}%` }} /></div>
          <p className="text-sm text-mute">{s.detail}</p>
        </li>
      ))}</ul>
    </Section>
  );
}
