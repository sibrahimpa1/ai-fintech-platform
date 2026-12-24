import { Pause, Play } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { Network, Replay } from "../api";
import { day, money, parse, usd } from "../format";
import { useApi } from "../hooks";
import { useWidth } from "./charts";
import Graph, { type Selection } from "./Graph";
import { Badge } from "./ui";

/** The drawing, and under it the score over time. Moving through time redraws the network as it was known then. */
export default function NetworkReplay({ network, height, selected, onSelect }: {
  network: Network; height?: number; selected?: string | null; onSelect?: (s: Selection | null) => void;
}) {
  const { data } = useApi<Replay>(`/api/networks/${network.id}/replay`);
  // A case keeps the network it was opened with, which may since have changed.
  const replay = data && data.frames.at(-1)!.transfers === network.transfers.length ? data : null;
  const [picked, setPicked] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const last = (replay?.frames.length ?? 1) - 1, at = Math.min(picked ?? last, last);
  useEffect(() => {
    if (!playing) return;
    if (at >= last) { setPlaying(false); return; }
    const t = setTimeout(() => setPicked(at + 1), 900);
    return () => clearTimeout(t);
  }, [playing, at, last]);
  const moment = useMemo(() => {
    const f = replay?.frames[at];
    return f ? { transfers: f.transfers, before: at < last ? replay.frames[at - 1]?.transfers ?? 0 : f.transfers, links: new Set(f.links) } : null;
  }, [replay, at, last]);

  return (
    <div>
      <Graph network={network} height={height} moment={moment} selected={selected} onSelect={onSelect} />
      {replay && last > 0 && (
        <div className="mt-4">
          <div className="flex items-center gap-3.5">
            <button className="btn btn-sm btn-icon size-10" aria-label={playing ? "Pause" : "Replay"} onClick={() => { if (!playing && at >= last) setPicked(0); setPlaying(!playing); }}>
              {playing ? <Pause className="size-4" aria-hidden /> : <Play className="size-4" aria-hidden />}</button>
            <p className="min-h-10.5 min-w-0 flex-1 content-center">{told(replay, at, network)}</p>
            <Badge tone={replay.frames[at].score >= 70 ? "bad" : replay.frames[at].score >= replay.report_score ? "warn" : "mute"}>Score {replay.frames[at].score}</Badge>
          </div>
          <Timeline replay={replay} at={at} text={told(replay, at, network)} onPick={(i) => { setPlaying(false); setPicked(i); }} />
        </div>
      )}
    </div>
  );
}

function told({ frames, raised, from }: Replay, at: number, network: Network): string {
  if (at === frames.length - 1) {
    if (!raised) return "The score was never high enough for a case.";
    const after = raised.transfers_after ? `${money(raised.moved_after)} moved after that.` : "No money moved after that.";
    return `A case was possible from ${day(raised.at)}. ${after}`;
  }
  if (!at) return `${day(from)}: ${usd(0)} moved`;
  const name = new Map(network.members.map((m) => [m.id, m.name]));
  return `${day(frames[at].at)}: ${frames[at].events.map((e) => e.replace(/\bC-\d+\b/g, (id) => name.get(id) ?? id).replace(/\.00\b/, "")).join(". ")}`;
}

function Timeline({ replay, at, text, onPick }: { replay: Replay; at: number; text: string; onPick: (i: number) => void }) {
  const [box, W] = useWidth(200);
  const { frames, raised, report_score } = replay, last = frames.length - 1;
  const H = 148, L = 30, R = 8, T = 26, B = 24, start = parse(replay.from).getTime(), span = parse(replay.to).getTime() - start || 1;
  const x = (iso: string) => L + ((parse(iso).getTime() - start) / span) * (W - L - R), y = (v: number) => T + (1 - v / 100) * (H - T - B);
  const path = (list: Replay["frames"], to: number) => list.map((f, i) => `${i ? `H${x(f.at)}V` : `M${x(f.at)} `}${y(f.score)}`).join("") + `H${to}`;
  const area = (list: Replay["frames"], to: number) => `${path(list, to)}V${y(0)}H${x(list[0].at)}Z`;
  const split = raised ? raised.frame : frames.length, mark = raised ? x(raised.at) : W - R;
  const calm = frames.slice(0, split), risen = frames.slice(split), here = x(frames[at].at);
  const near = (px: number) => frames.reduce((best, f, i) => (Math.abs(x(f.at) - px) < Math.abs(x(frames[best].at) - px) ? i : best), 0);
  const key = (e: React.KeyboardEvent) => {
    const to = ({ ArrowRight: at + 1, ArrowUp: at + 1, ArrowLeft: at - 1, ArrowDown: at - 1, Home: 0, End: last } as Record<string, number>)[e.key];
    if (to === undefined) return;
    e.preventDefault();
    onPick(Math.max(0, Math.min(last, to)));
  };
  return (
    <div ref={box} role="slider" tabIndex={0} aria-label="Moment" aria-valuemin={0} aria-valuemax={last} aria-valuenow={at} aria-valuetext={`${text} Score ${frames[at].score}`} onKeyDown={key}
      className="mt-2 cursor-pointer touch-pan-y select-none"
      onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); onPick(near(e.clientX - e.currentTarget.getBoundingClientRect().left)); }}
      onPointerMove={(e) => { if (e.buttons) onPick(near(e.clientX - e.currentTarget.getBoundingClientRect().left)); }}>
      <svg width={W} height={H} className="block" aria-hidden>
        {[0, 100].map((v) => <g key={v}><line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke="var(--color-line)" /><text x={L - 8} y={y(v) + 4} textAnchor="end" fontSize="12" fill="var(--color-mute)">{v}</text></g>)}
        {calm.length > 0 && <><path d={area(calm, mark)} fill="var(--color-accent-2)" fillOpacity="0.16" /><path d={path(calm, mark)} fill="none" stroke="var(--color-accent)" strokeWidth="2.25" /></>}
        {risen.length > 0 && <><path d={area(risen, W - R)} fill="var(--color-bad)" fillOpacity="0.12" /><path d={path(risen, W - R)} fill="none" stroke="var(--color-bad)" strokeWidth="2.25" /></>}
        <line x1={L} x2={W - R} y1={y(report_score)} y2={y(report_score)} stroke="var(--color-mute)" strokeDasharray="3 5" /><text x={L - 8} y={y(report_score) + 4} textAnchor="end" fontSize="12" fill="var(--color-mute)">{report_score}</text>
        {raised && <><line x1={mark} x2={mark} y1={T - 8} y2={y(0)} stroke="var(--color-bad)" strokeWidth="1.5" />
          <text x={mark > W * 0.55 ? mark - 7 : mark + 7} y={T - 10} textAnchor={mark > W * 0.55 ? "end" : "start"} fontSize="12" fontWeight="600" fill="var(--color-bad)">Case possible, {day(raised.at)}</text></>}
        <text x={L} y={H - 5} fontSize="12" fill="var(--color-mute)">{day(replay.from)}</text><text x={W - R} y={H - 5} textAnchor="end" fontSize="12" fill="var(--color-mute)">{day(replay.to)}</text>
        {frames.slice(1, last).map((f) => <circle key={f.at} cx={x(f.at)} cy={y(0)} r="2.5" fill="var(--color-mute)" />)}
        <line x1={here} x2={here} y1={T - 4} y2={y(0)} stroke="var(--color-ink)" strokeWidth="1.5" /><circle cx={here} cy={y(frames[at].score)} r="6" fill="var(--color-ink)" stroke="#fff" strokeWidth="2.5" />
      </svg>
    </div>
  );
}
