import type { Network } from "../api";

export interface Point { x: number; y: number }
export interface Node extends Point { id: string; kind: "customer" | "device" | "vendor"; label: string; text: Point }
export interface Edge { key: string; a: Point; b: Point; kind: string }
/** A total moved from one customer to another, drawn as a curve. `text` is the centre of its amount. */
export interface Flow { key: string; amount: number; start: Point; bend: Point; end: Point; text: Point }
export interface Layout { nodes: Node[]; edges: Edge[]; flows: Flow[] }
export interface Box { x0: number; y0: number; x1: number; y1: number }

const FONT = 12;
const RADIUS = { customer: 13, device: 10, vendor: 14 };

/** A little wider than Geist draws it, so a placement never depends on the browser. */
export function textWidth(text: string): number {
  let em = 0;
  for (const c of text) em += /[mwMW]/.test(c) ? 0.93 : /[A-Z]/.test(c) ? 0.72 : /[\d$]/.test(c) ? 0.67 : /[frt()-]/.test(c) ? 0.44 : /[ ,.'|ijl]/.test(c) ? 0.3 : 0.6;
  return em * FONT;
}
export const amountText = (n: number) => "$" + Math.round(n).toLocaleString("en-US");
export const labelBox = (text: string, at: Point): Box => {
  const w = textWidth(text) / 2 + 1;
  return { x0: at.x - w, x1: at.x + w, y0: at.y - 8, y1: at.y + 8 };
};
export const nodeBox = (n: Node): Box => around(n, RADIUS[n.kind]);
export const arrowBox = (f: Flow): Box => {
  const d = Math.hypot(f.end.x - f.bend.x, f.end.y - f.bend.y) || 1;
  return around({ x: f.end.x - ((f.end.x - f.bend.x) / d) * 3, y: f.end.y - ((f.end.y - f.bend.y) / d) * 3 }, 5);
};
const around = (p: Point, r: number): Box => ({ x0: p.x - r, x1: p.x + r, y0: p.y - r, y1: p.y + r });
export const overlap = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

export const onCurve = (f: Flow, t: number): Point => ({
  x: (1 - t) ** 2 * f.start.x + 2 * t * (1 - t) * f.bend.x + t * t * f.end.x,
  y: (1 - t) ** 2 * f.start.y + 2 * t * (1 - t) * f.bend.y + t * t * f.end.y,
});
/** Does the segment pass through the box? */
export function crosses(a: Point, b: Point, box: Box): boolean {
  let t0 = 0, t1 = 1;
  for (const [p, d, lo, hi] of [[a.x, b.x - a.x, box.x0, box.x1], [a.y, b.y - a.y, box.y0, box.y1]]) {
    if (Math.abs(d) < 1e-9) { if (p < lo || p > hi) return false; continue; }
    const u = (lo - p) / d, v = (hi - p) / d;
    t0 = Math.max(t0, Math.min(u, v)); t1 = Math.min(t1, Math.max(u, v));
  }
  return t0 < t1;
}
export function flowCrosses(f: Flow, box: Box): boolean {
  let p = f.start;
  for (let i = 1; i <= 12; i++) { const q = onCurve(f, i / 12); if (crosses(p, q, box)) return true; p = q; }
  return false;
}

/** Below this width names are cut to their first word and the drawing gets taller. */
export const WIDE = 560;
const first = (text: string) => text.split(/,? /)[0];
export const brief = (n: Network): Network => ({
  ...n, members: n.members.map((m) => ({ ...m, name: first(m.name) })), links: n.links.map((l) => ({ ...l, label: l.kind === "device" ? l.label.split(",")[0] : l.label })),
  vendors: n.vendors.map((v) => ({ ...v, name: first(v.name) })),
});

/** Same network and size, same picture. Tries a few starting positions and keeps the clearest. */
export function layout(network: Network, width: number, height: number): Layout {
  let best: Layout | null = null, least = Infinity;
  for (let turn = 0; turn < 80 && least >= 100; turn++) {
    const next = arrange(network, width, height, turn);
    const cost = place(next, width, height);
    if (cost < least) { best = next; least = cost; }
  }
  return best!;
}

function arrange(network: Network, width: number, height: number, turn: number): Layout {
  const nodes: Node[] = network.members.map((m) => ({ id: m.id, kind: "customer", label: m.name, x: 0, y: 0, text: { x: 0, y: 0 } }));
  const links: { a: string; b: string; kind: string }[] = [];
  const seen = new Set<string>();
  for (const l of network.links) {
    if (l.kind === "transfer") { links.push({ a: l.a, b: l.b, kind: "transfer" }); continue; }
    if (!nodes.some((n) => n.id === l.ref)) nodes.push({ id: l.ref, kind: "device", label: l.label, x: 0, y: 0, text: { x: 0, y: 0 } });
    for (const m of [l.a, l.b]) if (!seen.has(m + l.ref)) { seen.add(m + l.ref); links.push({ a: m, b: l.ref, kind: l.kind }); }
  }
  for (const v of network.vendors) {
    nodes.push({ id: v.id, kind: "vendor", label: v.name, x: 0, y: 0, text: { x: 0, y: 0 } });
    links.push({ a: v.id, b: v.customer_id, kind: "vendor" });
  }
  nodes.forEach((n, i) => {
    const angle = ((i * (1 + (turn % 3)) + turn * 0.29) / nodes.length) * 2 * Math.PI;
    n.x = Math.cos(angle) * (100 + i); n.y = Math.sin(angle) * 80;
  });
  const at = new Map(nodes.map((n) => [n.id, n]));
  const index = new Map(nodes.map((n, i) => [n.id, i]));
  for (let step = 0; step < 300; step++) {
    const heat = 1 - step / 300;
    const force = nodes.map(() => [0, 0]);
    const push = (i: number, j: number, dx: number, dy: number, f: number) => {
      force[i][0] += dx * f; force[i][1] += dy * f; force[j][0] -= dx * f; force[j][1] -= dy * f;
    };
    nodes.forEach((a, i) => nodes.forEach((b, j) => {
      if (i >= j) return;
      const dx = a.x - b.x || 0.1, dy = a.y - b.y || 0.1, d = Math.max(10, Math.hypot(dx, dy));
      push(i, j, dx / d, dy / d, 9000 / (d * d));
    }));
    for (const l of links) {
      const a = at.get(l.a), b = at.get(l.b);
      if (!a || !b) continue;
      const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || 1;
      push(index.get(l.a)!, index.get(l.b)!, dx / d, dy / d, (d - 90) * 0.06);
    }
    nodes.forEach((n, i) => { n.x += clamp(force[i][0], -12, 12) * heat; n.y += clamp(force[i][1], -12, 12) * heat; });
  }
  const xs = nodes.map((n) => n.x), ys = nodes.map((n) => n.y);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const side = width < WIDE ? 40 : 76;
  for (const n of nodes) {
    n.x = side + ((n.x - x0) / (x1 - x0 || 1)) * (width - 2 * side);
    n.y = 34 + ((n.y - y0) / (y1 - y0 || 1)) * (height - 68);
  }
  const totals = new Map<string, number>();
  for (const t of network.transfers) totals.set(`${t.from}>${t.to}`, (totals.get(`${t.from}>${t.to}`) ?? 0) + t.amount);
  const flows: Flow[] = [];
  for (const [key, amount] of totals) {
    const [a, b] = key.split(">").map((id) => at.get(id));
    if (!a || !b) continue;
    const d = Math.hypot(b.x - a.x, b.y - a.y) || 1, ux = (b.x - a.x) / d, uy = (b.y - a.y) / d;
    const bend = { x: (a.x + b.x) / 2 - uy * 14, y: (a.y + b.y) / 2 + ux * 14 };
    flows.push({ key, amount, start: { x: a.x + ux * 14, y: a.y + uy * 14 }, bend, end: { x: b.x - ux * 16, y: b.y - uy * 16 }, text: bend });
  }
  const edges = links.filter((l) => l.kind !== "transfer" && at.has(l.a) && at.has(l.b))
    .map((l) => ({ key: `${l.a}:${l.b}`, a: at.get(l.a)! as Point, b: at.get(l.b)! as Point, kind: l.kind }));
  return { nodes, edges, flows };
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Choose a spot for every label. Returns the cost of what is left: 1000 a collision, 100 a line through a label. */
function place(l: Layout, width: number, height: number): number {
  const shapes = l.nodes.map(nodeBox), arrows = l.flows.map(arrowBox);
  const items = [
    ...l.nodes.map((n) => {
      const side = textWidth(n.label) / 2 + RADIUS[n.kind] + 5, spots: [Point, number][] = [];
      for (const [dx, dy, c] of [[0, 24, 0], [0, -24, 1], [side, 0, 2], [-side, 0, 2], [side * 0.6, 23, 3], [-side * 0.6, 23, 3],
        [side * 0.6, -23, 3], [-side * 0.6, -23, 3], [side * 0.9, 16, 4], [-side * 0.9, 16, 4], [side * 0.9, -16, 4], [-side * 0.9, -16, 4]])
        spots.push([{ x: n.x + dx, y: n.y + dy }, c]);
      return { text: n.label, own: -1, spots, set: (p: Point) => { n.text = p; } };
    }),
    ...l.flows.map((f, own) => ({
      text: amountText(f.amount), own, set: (p: Point) => { f.text = p; },
      spots: [0.5, 0.42, 0.58, 0.34, 0.66, 0.27, 0.73, 0.2, 0.8].map((t, i): [Point, number] => [onCurve(f, t), i]),
    })),
  ].map((item) => ({
    ...item,
    options: item.spots.map(([p, preference]) => {
      const box = labelBox(item.text, p);
      let cost = preference;
      if (box.x0 < 2 || box.y0 < 2 || box.x1 > width - 2 || box.y1 > height - 2) cost += 1000;
      for (const s of shapes) if (overlap(box, s)) cost += 1000;
      for (const a of arrows) if (overlap(box, a)) cost += 1000;
      for (const e of l.edges) if (crosses(e.a, e.b, box)) cost += 100;
      l.flows.forEach((f, i) => { if (i !== item.own && flowCrosses(f, box)) cost += 100; });
      return { p, box, cost };
    }),
  }));
  const chosen = items.map((item) => item.options.reduce((a, b) => (b.cost < a.cost ? b : a)));
  const withOthers = (o: { box: Box; cost: number }, i: number) =>
    o.cost + chosen.reduce((sum, c, j) => sum + (j !== i && overlap(o.box, c.box) ? 1000 : 0), 0);
  for (let sweep = 0; sweep < 6; sweep++) {
    let moved = false;
    items.forEach((item, i) => {
      const better = item.options.reduce((a, b) => (withOthers(b, i) < withOthers(a, i) ? b : a), chosen[i]);
      if (better !== chosen[i]) { chosen[i] = better; moved = true; }
    });
    if (!moved) break;
  }
  items.forEach((item, i) => item.set(chosen[i].p));
  let cost = chosen.reduce((sum, c, i) => sum + withOthers(c, i), 0);
  // A line through somebody else's node reads as a link that is not there.
  const inner = l.nodes.map((n) => around(n, RADIUS[n.kind] - 2));
  l.nodes.forEach((n, i) => {
    for (const e of l.edges) if (e.a !== n && e.b !== n && crosses(e.a, e.b, inner[i])) cost += 300;
    for (const f of l.flows) if (!f.key.split(">").includes(n.id) && flowCrosses(f, inner[i])) cost += 300;
  });
  return cost;
}

/** Everything that touches a label and should not. Used by the tests. */
export function conflicts(l: Layout, width: number, height: number): string[] {
  const labels = [...l.nodes.map((n) => ({ text: n.label, box: labelBox(n.label, n.text), own: "" })),
    ...l.flows.map((f) => ({ text: amountText(f.amount), box: labelBox(amountText(f.amount), f.text), own: f.key }))];
  const found: string[] = [];
  labels.forEach((a, i) => {
    if (a.box.x0 < 0 || a.box.y0 < 0 || a.box.x1 > width || a.box.y1 > height) found.push(`${a.text} is cut off`);
    for (const b of labels.slice(i + 1)) if (overlap(a.box, b.box)) found.push(`${a.text} on ${b.text}`);
    for (const n of l.nodes) if (overlap(a.box, nodeBox(n))) found.push(`${a.text} on node ${n.label}`);
    for (const f of l.flows) if (overlap(a.box, arrowBox(f))) found.push(`${a.text} on arrowhead ${f.key}`);
    for (const e of l.edges) if (crosses(e.a, e.b, a.box)) found.push(`${a.text} on a ${e.kind} line`);
    for (const f of l.flows) if (f.key !== a.own && flowCrosses(f, a.box)) found.push(`${a.text} on transfer ${f.key}`);
  });
  return found;
}
