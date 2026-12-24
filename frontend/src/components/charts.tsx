import { useEffect, useId, useRef, useState } from "react";

/** The width of an element, kept up to date. */
export function useWidth(least: number, start = 640) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(start);
  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(least, Math.round(e.contentRect.width))));
    ro.observe(box.current!);
    return () => ro.disconnect();
  }, [least]);
  return [box, width] as const;
}

/** Round axis steps from 0 to at least `top`. */
export function steps(top: number, about = 4): number[] {
  const raw = top / about || 1, unit = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * unit).find((s) => s >= raw)!;
  return Array.from({ length: Math.ceil(top / step) + 1 }, (_, i) => i * step);
}

/** A curve through every point that never swings past one (monotone cubic). */
export function curve(p: [number, number][]): string {
  if (p.length < 3) return p.map(([x, y], i) => `${i ? "L" : "M"}${x} ${y}`).join("");
  const slope = p.slice(1).map(([x, y], i) => (y - p[i][1]) / (x - p[i][0]));
  const tangent = p.map((_, i) => {
    const a = slope[i - 1], b = slope[i];
    return a === undefined ? b : b === undefined ? a : a * b <= 0 ? 0 : (2 * a * b) / (a + b);
  });
  return `M${p[0][0]} ${p[0][1]}` + p.slice(1).map(([x, y], i) => {
    const [x0, y0] = p[i], d = (x - x0) / 3;
    return `C${x0 + d} ${y0 + tangent[i] * d} ${x - d} ${y - tangent[i + 1] * d} ${x} ${y}`;
  }).join("");
}

export interface Series { name: string; values: number[]; look: "area" | "line" | "ghost" }

/** Values over time: the areas filled with a gradient, the comparison in grey, the values under the pointer. */
export function AreaChart({ series, labels, format, axis, height = 260, label }: {
  series: Series[]; labels: string[]; format: (n: number) => string; axis: (n: number) => string; height?: number; label: string;
}) {
  const [box, width] = useWidth(240);
  const [at, setAt] = useState<number | null>(null);
  const id = useId();
  const L = 48, R = 12, T = 12, B = 28, n = labels.length;
  const ticks = steps(Math.max(1, ...series.flatMap((s) => s.values))), top = ticks.at(-1)!;
  const x = (i: number) => L + (n < 2 ? 0 : (i / (n - 1)) * (width - L - R)), y = (v: number) => T + (1 - v / top) * (height - T - B);
  const every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor((width - L) / 90))));
  const line = (s: Series) => curve(s.values.map((v, i) => [x(i), y(v)]));
  const move = (px: number) => setAt(Math.max(0, Math.min(n - 1, Math.round(((px - L) / (width - L - R)) * (n - 1)))));
  const color = { area: "var(--color-accent)", line: "#64748b", ghost: "#c3cdc8" };
  return (
    <div ref={box} className="relative">
      <svg width={width} height={height} className="block touch-pan-y rounded-lg" role="img" aria-label={label} tabIndex={0}
        onPointerMove={(e) => move(e.nativeEvent.offsetX)} onPointerLeave={() => setAt(null)} onBlur={() => setAt(null)}
        onKeyDown={(e) => { const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0; if (d) { e.preventDefault(); setAt((i) => Math.max(0, Math.min(n - 1, (i ?? n - 1 - d) + d))); } }}>
        <defs><linearGradient id={id} x1="0" x2="0" y1="0" y2="1"><stop stopColor="var(--color-accent-2)" stopOpacity="0.34" /><stop offset="1" stopColor="var(--color-accent-2)" stopOpacity="0" /></linearGradient></defs>
        {ticks.map((t) => <g key={t}><line x1={L} x2={width - R} y1={y(t)} y2={y(t)} stroke="var(--color-line)" /><text x={L - 10} y={y(t) + 4} textAnchor="end" fontSize="12" fill="var(--color-mute)">{axis(t)}</text></g>)}
        {labels.map((l, i) => i % every === 0 && <text key={i} x={x(i)} y={height - 6} textAnchor={i === 0 ? "start" : i > n - 1 - every / 2 ? "end" : "middle"} fontSize="12" fill="var(--color-mute)">{l}</text>)}
        {[...series].reverse().map((s) => (
          <g key={s.name}>
            {s.look === "area" && <path d={`${line(s)}L${x(n - 1)} ${y(0)}L${x(0)} ${y(0)}Z`} fill={`url(#${id})`} />}
            <path d={line(s)} fill="none" stroke={color[s.look]} strokeWidth={s.look === "area" ? 2.5 : 1.75} strokeLinecap="round" strokeDasharray={s.look === "ghost" ? "4 5" : undefined} />
          </g>
        ))}
        {at != null && <><line x1={x(at)} x2={x(at)} y1={T} y2={height - B} stroke="var(--color-edge)" />{series.map((s) => <circle key={s.name} cx={x(at)} cy={y(s.values[at])} r="4.5" fill={s.look === "ghost" ? "#93a39b" : color[s.look]} stroke="#fff" strokeWidth="2" />)}</>}
      </svg>
      {at != null && (
        <div className="pointer-events-none absolute top-0 z-10 rounded-xl bg-ink px-3 py-2 text-xs text-white shadow-pop" style={x(at) > width / 2 ? { right: width - x(at) + 12 } : { left: x(at) + 12 }}>
          <div className="mb-0.5 text-white/75">{labels[at]}</div>
          {series.map((s) => <div key={s.name} className="flex justify-between gap-4 whitespace-nowrap"><span>{s.name}</span><span className="font-semibold">{format(s.values[at])}</span></div>)}
        </div>
      )}
    </div>
  );
}
export const Legend = ({ items }: { items: [string, string][] }) => (
  <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-mute">{items.map(([name, color]) => <span key={name} className="flex items-center gap-1.5"><span aria-hidden className="h-1 w-4 rounded-full" style={{ background: color }} />{name}</span>)}</div>
);
