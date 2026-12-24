/** Customers who act together. A port of backend/app/networks.py. */
import type { Network, Replay } from "../api.ts";
import { all, by, clock, constants, fail, file, get, newId, patch, put, record } from "./db.ts";
import { DAY, date, iso, round, sum, time, usd } from "./py.ts";
import type { Exclusion, Principal, Transfer, Vendor } from "./types.ts";

type Link = Network["links"][number] & { evidence: string[] };
type Payee = { id: string; name: string; customer_id: string; account_id: string };

const group = <T, K>(rows: T[], key: (row: T) => K) => {
  const out = new Map<K, T[]>();
  for (const r of rows) (out.get(key(r)) ?? out.set(key(r), []).get(key(r))!).push(r);
  return out;
};
const pairs = <T>(xs: T[]) => xs.flatMap((a, i) => xs.slice(i + 1).map((b) => [a, b] as const));
export const exclusions = () => all("exclusions").filter((e) => e.removed_at === null);

const signIns = () => file("core") as { devices: { rows: [string, string][] }; logins: { rows: [string, string, string][] } };

function findLinks(transfers: Transfer[]): Link[] {
  const { hub_size } = constants().networks;
  const { devices, logins } = signIns();
  const labels = new Map(devices.rows), linked = (ids: unknown[]) => ids.length >= 2 && ids.length <= hub_size;
  const out: Link[] = [];
  for (const [device, rows] of group(logins.rows, ([d]) => d))
    if (linked(rows)) for (const [[, a], [, b]] of pairs(rows)) out.push({ a, b, kind: "device", ref: `device:${device}`, label: labels.get(device)!, amount: 0, evidence: [device] });
  for (const kind of ["phone", "address"] as const)
    for (const [ref, rows] of group(all("customers").filter((c) => c.shared?.[kind]), (c) => c.shared![kind]!))
      if (linked(rows)) for (const [a, b] of pairs(rows)) out.push({ a: a.id, b: b.id, kind, ref, label: `Same ${kind}`, amount: 0, evidence: [] });
  return [...out, ...transferLinks(transfers)];
}
function transferLinks(transfers: Transfer[]): Link[] {
  const { min_transfer_total } = constants().networks;
  return [...group(transfers, (t) => [t.from_customer, t.to_customer].sort().join(":"))].flatMap(([pair, ts]) => {
    const [a, b] = pair.split(":"), total = sum(ts.map((t) => t.amount));
    return total < min_transfer_total ? [] : [{ a, b, kind: "transfer", ref: `transfer:${pair}`, label: `${ts.length} transfers`, amount: round(total, 2), evidence: ts.map((t) => t.id) }];
  });
}

function components(ids: string[], links: Link[]): string[][] {
  const parent = new Map(ids.map((i) => [i, i]));
  const find = (x: string): string => (parent.get(x) === x ? x : find(parent.get(x)!));
  for (const l of links) parent.set(find(l.a), find(l.b));
  return [...group([...ids].sort(), find).values()].filter((g) => g.length > 1);
}

/** Money from 3 or more people collected within 3 days and sent on within 2. */
function passThrough(transfers: Transfer[]) {
  let best: { customer: string; senders: string[]; received: number; sent: number; from: string; to: string; transfers: string[] } | null = null;
  const outbound = group(transfers, (t) => t.from_customer);
  for (const [who, received] of group(transfers, (t) => t.to_customer))
    for (const first of received) {
      const start = time(first.ts), batch = received.filter((t) => time(t.ts) >= start && time(t.ts) <= start + 3 * DAY);
      const senders = [...new Set(batch.map((t) => t.from_customer))].sort();
      if (senders.length < 3) continue;
      const last = Math.max(...batch.map((t) => time(t.ts)));
      const sent = (outbound.get(who) ?? []).filter((t) => time(t.ts) > start && time(t.ts) <= last + 2 * DAY);
      const got = sum(batch.map((t) => t.amount)), gone = sum(sent.map((t) => t.amount));
      if (gone >= 0.7 * got && (!best || got > best.received))
        best = { customer: who, senders, received: round(got, 2), sent: round(gone, 2), from: date(start), to: date(Math.max(...sent.map((t) => time(t.ts)))),
          transfers: [...batch, ...sent].map((t) => t.id) };
    }
  return best;
}

/** Money that comes back to where it started, each hop later than the one before and of a similar amount. */
function roundTrip(transfers: Transfer[], maxHops = 5) {
  const ordered = [...transfers].sort((a, b) => time(a.ts) - time(b.ts)), bySender = group(ordered, (t) => t.from_customer);
  const walk = (path: Transfer[]): Transfer[] | null => {
    const last = path.at(-1)!;
    if (last.to_customer === path[0].from_customer) return path.length >= 3 ? path : null;
    if (path.length === maxHops) return null;
    const visited = new Set([...path.slice(1).map((t) => t.from_customer), last.to_customer]);
    for (const t of bySender.get(last.to_customer) ?? []) {
      const gap = time(t.ts) - time(last.ts), ratio = t.amount / last.amount;
      if (gap > 0 && gap <= 5 * DAY && ratio >= 0.5 && ratio <= 1.2 && !visited.has(t.to_customer)) {
        const found = walk([...path, t]);
        if (found) return found;
      }
    }
    return null;
  };
  for (const t of ordered) {
    const found = walk([t]);
    if (found) {
      const last = found.at(-1)!;
      return { path: [...found.map((x) => x.from_customer), last.to_customer], started_with: round(t.amount, 2), returned: round(last.amount, 2),
        from: date(time(t.ts)), to: date(time(last.ts)), transfers: found.map((x) => x.id) };
    }
  }
  return null;
}

function score(members: string[], links: Link[], transfers: Transfer[], vendors: Payee[], alerts: Map<string, string[]>) {
  const signals: Network["signals"] = [], devices = [...group(links.filter((l) => l.kind === "device"), (l) => l.ref)]
    .map(([ref, ls]) => ({ ref, label: ls[0].label, size: new Set(ls.flatMap((l) => [l.a, l.b])).size }));
  if (devices.length)
    signals.push({ key: "shared_device", points: Math.min(25, 5 * Math.max(...devices.map((d) => d.size)) + 5 * (devices.length - 1)), label: "Shared devices",
      detail: devices.map((d) => `${d.label}: ${d.size} customers`).join(", "), evidence: devices.map((d) => d.ref.replace(/^device:/, "")) });
  const pt = passThrough(transfers), rt = roundTrip(transfers);
  if (pt)
    signals.push({ key: "pass_through", points: 30, label: "Collected and passed on", evidence: pt.transfers,
      detail: `${pt.customer} received ${usd(pt.received)} from ${pt.senders.length} customers and sent on ${usd(pt.sent)} between ${pt.from} and ${pt.to}` });
  if (rt)
    signals.push({ key: "round_trip", points: 25, label: "Money returned to its origin", evidence: rt.transfers,
      detail: `${usd(rt.started_with)} left ${rt.path[0]} on ${rt.from} and ${usd(rt.returned)} came back on ${rt.to} through ${rt.path.length - 2} others` });
  if (vendors.length)
    signals.push({ key: "vendor_payee", points: 20, label: "Vendor pays a member's account", evidence: vendors.map((v) => v.id),
      detail: vendors.map((v) => `${v.name} (${v.id}) is paid into the account of ${v.customer_id}`).join("; ") });
  const open = members.flatMap((m) => alerts.get(m) ?? []);
  if (open.length)
    signals.push({ key: "alerts", points: Math.min(10, 5 * open.length), label: "Open alerts on members", detail: `${open.length} open`, evidence: open.slice(0, 10) });
  return { score: Math.min(100, sum(signals.map((s) => s.points))), signals, patterns: { pass_through: pt, round_trip: rt } };
}

/** All networks, highest score first. */
export function detect() {
  const since = clock.now() - constants().networks.window_days * DAY;
  const transfers = all("transfers").filter((t) => time(t.ts) >= since).sort((a, b) => time(a.ts) - time(b.ts));
  const out = new Set(exclusions().map((e) => e.ref));
  const links = findLinks(transfers).filter((l) => ![l.ref, `customer:${l.a}`, `customer:${l.b}`].some((r) => out.has(r)));
  const accounts = new Map(all("accounts").map((a) => [a.id, a]));
  const vendors: Payee[] = all("vendors").flatMap((v) => {
    const a = v.bank_account_id && accounts.get(v.bank_account_id);
    return a ? [{ id: v.id, name: v.name, customer_id: a.customer_id, account_id: a.id }] : [];
  });
  const alerts = new Map([...group(all("alerts").filter((a) => a.status === "open" || a.status === "in_review"), (a) => a.customer_id)].map(([c, xs]) => [c, xs.map((a) => a.id)]));
  const held = new Set(activeHolds().map((h) => accounts.get(h.account_id)!.customer_id));
  const runs = new Map(all("runs").filter((r) => r.workflow === "network_case").sort((a, b) => time(a.created_at) - time(b.created_at)).map((r) => [r.subject_id, r]));
  return components([...new Set(links.flatMap((l) => [l.a, l.b]))], links).map((members) => {
    const inside = new Set(members), id = `NET-${members[0].replace(/^C-/, "")}`, run = runs.get(id);
    const moves = transfers.filter((t) => inside.has(t.from_customer) && inside.has(t.to_customer));
    const mine = links.filter((l) => inside.has(l.a)), payees = vendors.filter((v) => inside.has(v.customer_id));
    return {
      id, ...score(members, mine, moves, payees, alerts),
      members: members.map((m) => {
        const c = get("customers", m)!;
        return { id: m, name: c.name, risk_rating: c.risk_rating, customer_since: c.customer_since, open_alerts: alerts.get(m)?.length ?? 0, held: held.has(m) };
      }),
      links: mine, transfers: moves.map((t) => ({ id: t.id, ts: t.ts, from: t.from_customer, to: t.to_customer, amount: t.amount })),
      vendors: payees, moved: round(sum(moves.map((t) => t.amount)), 2), run_id: run?.id ?? null, run_status: run?.status ?? null,
    };
  }).sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1));
}

/** The network as it was known after each event of the window, scored with today's rules. See replay() in backend/app/networks.py. */
export function replay(id: string): Replay | null {
  const network = detect().find((n) => n.id === id);
  if (!network) return null;
  const { window_days, report_score } = constants().networks, now = clock.now(), since = now - window_days * DAY, inside = new Set(network.members.map((m) => m.id));
  const transfers = all("transfers").filter((t) => time(t.ts) >= since - window_days * DAY && time(t.ts) <= now && inside.has(t.from_customer) && inside.has(t.to_customer))
    .sort((a, b) => time(a.ts) - time(b.ts) || (a.id < b.id ? -1 : 1));
  const labels = new Map(network.links.filter((l) => l.kind === "device").map((l) => [l.ref.replace(/^device:/, ""), l.label]));
  const logins = signIns().logins.rows.filter(([d, c]) => labels.has(d) && inside.has(c)).map(([device, customer, first]) => ({ device, customer, at: time(first) }));
  const alerts = all("alerts").filter((a) => (a.status === "open" || a.status === "in_review") && inside.has(a.customer_id))
    .map((a) => ({ id: a.id, customer: a.customer_id, at: time(a.created_at) })).sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
  const payees = (network.vendors as Payee[]).map((v) => { const changed = get("vendors", v.id)!.bank_account_changed_at; return { v, at: changed ? time(changed) : null }; });
  const undated = network.links.filter((l) => l.kind === "phone" || l.kind === "address"), out = new Set(exclusions().map((e) => e.ref));

  const events: [number, string][] = [
    ...logins.slice().sort((a, b) => a.at - b.at || (a.device + a.customer < b.device + b.customer ? -1 : 1)).map((x): [number, string] => [x.at, `${x.customer} first signed in on ${labels.get(x.device)}`]),
    ...payees.flatMap(({ v, at }): [number, string][] => (at === null ? [] : [[at, `${v.name} changed its bank account to one of ${v.customer_id}`]])),
    ...alerts.map((a): [number, string] => [a.at, `Alert on ${a.customer}`]),
    ...transfers.map((t): [number, string] => [time(t.ts), `${usd(t.amount)} from ${t.from_customer} to ${t.to_customer}`]),
  ];
  const happened = new Map<number, string[]>([[since, []]]);
  for (const [at, text] of events.sort((a, b) => a[0] - b[0])) if (at > since && at <= now) happened.set(at, [...(happened.get(at) ?? []), text]);
  if (!happened.has(now)) happened.set(now, []);

  const known = (at: number) => {
    const moves = transfers.filter((t) => time(t.ts) >= at - window_days * DAY && time(t.ts) <= at);
    const users = group(logins.filter((x) => x.at <= at).sort((a, b) => (a.customer < b.customer ? -1 : 1)), (x) => x.device);
    const devices = [...users].sort(([a], [b]) => (a < b ? -1 : 1)).flatMap(([d, xs]) => pairs(xs).map(([a, b]): Link => ({ a: a.customer, b: b.customer, kind: "device", ref: `device:${d}`, label: labels.get(d)!, amount: 0, evidence: [d] })));
    const links = [...devices, ...undated, ...transferLinks(moves)].filter((l) => ![l.ref, `customer:${l.a}`, `customer:${l.b}`].some((r) => out.has(r)));
    const raised = new Map([...group(alerts.filter((a) => a.at <= at), (a) => a.customer)].map(([c, xs]) => [c, xs.map((a) => a.id)]));
    let best: { score: number; members: number; signals: Network["signals"] } = { score: 0, members: 0, signals: [] };
    for (const members of components([...new Set(links.flatMap((l) => [l.a, l.b]))], links)) {
      const here = new Set(members), { score: points, signals } = score(members, links.filter((l) => here.has(l.a)), moves.filter((t) => here.has(t.from_customer) && here.has(t.to_customer)),
        payees.filter((p) => here.has(p.v.customer_id) && (p.at === null || p.at <= at)).map((p) => p.v), raised);
      if (points > best.score || (points === best.score && members.length > best.members)) best = { score: points, members: members.length, signals };
    }
    return best;
  };
  const frames = [...happened].map(([at, events]) => {
    const { score, members, signals } = known(at), done = transfers.filter((t) => time(t.ts) >= since && time(t.ts) <= at);
    return { at: iso(at), events, score, members, transfers: done.length, moved: round(sum(done.map((t) => t.amount)), 2),
      links: [...logins.filter((x) => x.at <= at).map((x) => `${x.customer}:device:${x.device}`), ...payees.filter((p) => p.at === null || p.at <= at).map((p) => `${p.v.id}:${p.v.customer_id}`)].sort(),
      signals: signals.map(({ key, label, points }) => ({ key, label, points })) };
  });
  const first = frames.findIndex((f) => f.score >= report_score), f = frames[first], last = frames.at(-1)!;
  return { id, from: iso(since), to: iso(now), report_score, frames,
    raised: f ? { frame: first, at: f.at, score: f.score, transfers_after: last.transfers - f.transfers, moved_after: round(last.moved - f.moved, 2) } : null };
}
export const networkOf = (customer: string) => detect().find((n) => n.members.some((m) => m.id === customer)) ?? null;

/** Does this vendor's bank account belong to one of our own customers? */
export function payeeLink(vendor: Vendor) {
  const account = get("accounts", vendor.bank_account_id);
  if (!account) return { customer_account: false as const, network: null, held: false };
  const n = networkOf(account.customer_id);
  return { customer_account: true as const, customer_id: account.customer_id, account_id: account.id,
    network: n && n.score >= constants().networks.report_score ? n.id : null, network_score: n?.score ?? null,
    held: activeHolds().some((h) => h.account_id === account.id) };
}

// ---- holds and exclusions

export const activeHolds = () => all("holds").filter((h) => h.released_at === null).sort((a, b) => a.id - b.id);

/** Hold the deposit accounts of these customers. */
export function placeHolds(run_id: string, customers: string[], reason: string): string[] {
  const accounts = all("accounts").filter((a) => customers.includes(a.customer_id) && (a.kind === "checking" || a.kind === "savings")).map((a) => a.id).sort();
  let id = Math.max(0, ...all("holds").map((h) => h.id));
  for (const account_id of accounts) put("holds", { id: ++id, account_id, run_id, reason, placed_at: iso(clock.now()), released_at: null });
  return accounts;
}
export function releaseHold(user: Principal, id: number, reason: string) {
  const hold = get("holds", id);
  if (!hold || hold.released_at !== null) return fail(404, "hold not found");
  patch("holds", id, { released_at: iso(clock.now()) });
  record({ ...by(user), action: "account.hold_released", resource_type: "account", resource_id: hold.account_id, details: { reason } });
  return { released: hold.account_id };
}
export const exclusionView = ({ removed_at: _, ...e }: Exclusion) => e;
export function exclude(user: Principal, ref: string, reason: string) {
  const labels = new Map(detect().flatMap((n) => [...n.links.map((l) => [l.ref, l.label] as const), ...n.members.map((m) => [`customer:${m.id}`, m.name] as const)]));
  if (!labels.has(ref)) fail(404, "This link is not part of any network");
  if (exclusions().some((e) => e.ref === ref)) fail(409, "Already excluded");
  const row = put("exclusions", { id: newId(), ref, label: labels.get(ref)!, reason: reason.trim(), created_by: user.email, created_at: iso(clock.now()), removed_at: null });
  record({ ...by(user), action: "network.link_excluded", resource_type: "network_link", resource_id: ref, details: { reason: row.reason } });
  return exclusionView(row);
}
export function restore(user: Principal, id: string) {
  const row = get("exclusions", id);
  if (!row || row.removed_at !== null) return fail(404, "exclusion not found");
  patch("exclusions", id, { removed_at: iso(clock.now()) });
  record({ ...by(user), action: "network.link_restored", resource_type: "network_link", resource_id: row.ref });
  return { restored: row.ref };
}
