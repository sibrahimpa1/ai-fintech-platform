/** The fraud model, the decision policy and its simulator. A port of backend/app/fraud. */
import type { Contribution } from "../api.ts";
import { Signer } from "./authority.ts";
import { heldAccounts } from "./bank.ts";
import { all, by, clock, constants, fail, file, get, newId, patch, put, record, transactionsOf } from "./db.ts";
import { DAY, date, fixed, iso, round, time, usd } from "./py.ts";
import type { Alert, Assumptions, Policy, Principal, RawContribution, Txn } from "./types.ts";

// ---- model

/** Human wording for one contribution. */
export function describe({ feature, value: v, contribution }: Omit<Contribution, "text">): string {
  const text: Record<string, () => string> = {
    log_amount: () => `amount ${usd(Math.expm1(v))}`, amount_vs_typical: () => `${fixed(v, 1)}x the customer's typical transaction`,
    night_time: () => (v ? "made at night" : "made during normal hours"), online: () => (v ? "card-not-present" : "card present"),
    foreign: () => (v ? "outside the US" : "domestic"), new_device: () => (v ? "from a new device" : "from a known device"),
    category_risk: () => `merchant category risk ${fixed(v, 2)}`, first_time_merchant: () => (v ? "first purchase at this merchant" : "known merchant"),
    txns_last_hour: () => `${Math.trunc(v)} other transactions in the past hour`, spend_24h_vs_typical: () => `24h spend ${fixed(v, 1)}x typical`,
    log_minutes_since_prev: () => `${fixed(Math.expm1(v), 0)} min since previous transaction`, country_jump: () => (v ? "country changed within 6 hours" : "no country change"),
    atm: () => (v ? "ATM withdrawal" : "not an ATM withdrawal"),
  };
  return `${text[feature]?.() ?? feature} (${contribution > 0 ? "raises" : "lowers"} risk ${fixed(Math.abs(contribution), 2)})`;
}
export const explained = (c: RawContribution): Contribution => ({ ...c, text: c.feature === "structuring" ? c.label : describe(c) });

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
/** Features from the customer's debits of the 30 days before. */
function features(t: Txn): number[] {
  const at = time(t.ts), HOUR = DAY / 24;
  const prior = transactionsOf(t.customer_id).filter((p) => p.direction === "debit" && time(p.ts) < at && time(p.ts) >= at - 30 * DAY && p.id !== t.id);
  const amounts = prior.slice(-40).map((p) => p.amount), typical = amounts.length >= 5 ? median(amounts) : 60;
  const within = (hours: number) => prior.filter((p) => at - time(p.ts) <= hours * HOUR), last = prior.at(-1), hour = new Date(at).getUTCHours();
  const f: Record<string, number> = {
    log_amount: Math.log1p(t.amount), amount_vs_typical: t.amount / typical, night_time: Number(hour < 6 || hour >= 23), online: Number(t.channel === "online"),
    atm: Number(t.channel === "atm"), foreign: Number(t.country !== "US"), new_device: Number(t.new_device), category_risk: constants().features.category_risk[t.category] ?? 0.2,
    first_time_merchant: Number(!prior.some((p) => p.merchant === t.merchant)), txns_last_hour: within(1).length,
    spend_24h_vs_typical: (within(24).reduce((s, p) => s + p.amount, 0) + t.amount) / typical,
    log_minutes_since_prev: Math.log1p(Math.max(0, last ? (at - time(last.ts)) / 60_000 : 24 * 60)), country_jump: Number(within(6).some((p) => p.country !== t.country)),
  };
  return constants().features.names.map((n) => f[n]);
}
interface Model { learning_rate: number; prior: number; roots: number; trees: { left: number[]; right: number[]; feature: number[]; threshold: number[]; value: number[] }[] }
function explain(row: number[]) {
  const m = file<Model>("model"), x = row.map(Math.fround), contrib = row.map(() => 0);
  let logOdds = m.prior;
  for (const t of m.trees) {
    let node = 0;
    while (t.left[node] !== -1) {
      const f = t.feature[node], next = x[f] <= t.threshold[node] ? t.left[node] : t.right[node];
      contrib[f] += m.learning_rate * (t.value[next] - t.value[node]);
      node = next;
    }
    logOdds += m.learning_rate * t.value[node];
  }
  const { names, labels } = constants().features;
  const contributions = contrib.map((c, i): RawContribution => ({ feature: names[i], label: labels[names[i]], value: round(row[i], 3), contribution: c }))
    .sort((a, b) => Math.abs(b.contribution) - Math.abs(a.contribution)).slice(0, 6).filter((c) => Math.abs(c.contribution) > 1e-3).map((c) => ({ ...c, contribution: round(c.contribution, 3) }));
  return { score: round(1 / (1 + Math.exp(-logOdds)), 4), base_log_odds: round(m.prior + m.roots, 3), contributions };
}

export function ingest(user: Principal, body: { account_id: string; amount: number; merchant: string; category: string; channel: string; country: string; new_device: boolean; ts: string | null }) {
  const account = get("accounts", body.account_id);
  if (!account) return fail(404, "account not found");
  const { amount, merchant, category, channel, country, new_device } = body, now = iso(clock.now());
  const txn: Txn = { id: `T${newId().slice(0, 11).toUpperCase()}`, customer_id: account.customer_id, ts: body.ts ? iso(time(body.ts)) : now, amount, direction: "debit", merchant, category, channel,
    country, new_device, nsf: false, is_fraud: false, fraud_score: null };
  const result = explain(features(txn)), policy = activePolicy();
  put("transactions", { ...txn, fraud_score: result.score });
  const held = heldAccounts(txn.customer_id).includes(account.id), decision = result.score >= policy.block_threshold ? "block" : result.score >= policy.review_threshold && amount >= policy.min_review_amount ? "review" : "allow";
  let alert: Alert | null = null;
  if (decision !== "allow") {
    const { id, ts, direction } = txn;
    alert = put("alerts", { id: newId(), transaction_id: id, customer_id: txn.customer_id, score: result.score, contributions: result.contributions, status: "open", workflow_run_id: null,
      created_at: now, transaction: { id, ts, amount, merchant, category, channel, country, new_device, direction } });
  }
  record({ ...by(user), action: "transaction.scored", resource_type: "transaction", resource_id: txn.id, details: { score: result.score, alert: alert?.id ?? null } });
  return { transaction_id: txn.id, score: result.score, alert_id: alert?.id ?? null, base_log_odds: result.base_log_odds, decision: held ? "block" : decision, on_hold: held, policy_version: policy.version,
    contributions: result.contributions.map((c) => ({ ...c, text: describe(c) })) };
}

// ---- numbers the way numpy computes them, so that a sum rounds to the same cent

function pairwise(x: Float64Array, from = 0, n = x.length): number {
  if (n < 8) {
    let s = n ? x[from] : 0;
    for (let i = 1; i < n; i++) s += x[from + i];
    return s;
  }
  if (n > 128) {
    let half = n >> 1;
    half -= half % 8;
    return pairwise(x, from, half) + pairwise(x, from + half, n - half);
  }
  const r = x.slice(from, from + 8);
  let i = 8;
  for (; i < n - (n % 8); i += 8) for (let k = 0; k < 8; k++) r[k] += x[from + i + k];
  let s = r[0] + r[1] + (r[2] + r[3]) + (r[4] + r[5] + (r[6] + r[7]));
  for (; i < n; i++) s += x[from + i];
  return s;
}
/** Generator(PCG64).integers(0, n) from an exported state. */
function randomIndexes(state: { state: string; inc: string }, n: number, count: number): Uint16Array {
  const M64 = (1n << 64n) - 1n, M128 = (1n << 128n) - 1n, MULTIPLIER = 0x2360ed051fc65da44385df649fccf645n, inc = BigInt(state.inc);
  let s = BigInt(state.state), spare = -1;
  const next = () => {
    if (spare >= 0) { const v = spare; spare = -1; return v; }
    s = (s * MULTIPLIER + inc) & M128;
    const x = (s >> 64n) ^ (s & M64), rot = s >> 122n, v = ((x >> rot) | (x << ((64n - rot) & 63n))) & M64;
    spare = Number(v >> 32n);
    return Number(v & 0xffffffffn);
  };
  const out = new Uint16Array(count), threshold = (2 ** 32 - n) % n;
  for (let i = 0; i < count; i++) {
    let m = next() * n;
    while (m % 2 ** 32 < threshold) m = next() * n;
    out[i] = Math.floor(m / 2 ** 32);
  }
  return out;
}
function percentile(sorted: Float64Array, q: number) {
  const at = (sorted.length - 1) * q, i = Math.floor(at), t = at - i, a = sorted[i], b = sorted[Math.min(i + 1, sorted.length - 1)];
  return t >= 0.5 ? b - (b - a) * (1 - t) : a + (b - a) * t;
}

// ---- replay of labelled history

const ROUNDS = 400;
interface Rows { score: Float64Array; amount: Float64Array; fraud: Uint8Array; day: Int32Array; customer: Uint16Array; order: Uint32Array }
interface History { end: number; customers: number; recent: Rows; older: Rows; draws: Uint16Array }
let loaded: History | null = null;
function history(): History {
  const f = file<{ end: string; days: number[]; customers: number; customer: number[]; score: number[]; cents: number[]; fraud: number[]; rng: { state: string; inc: string } }>("replay");
  if (loaded) return loaded;
  const day = f.days.flatMap((n, d) => Array<number>(n).fill(d)).reverse(), split = day.findIndex((d) => d < constants().policy.holdout_days);
  const fraud = new Uint8Array(day.length);
  for (const i of f.fraud) fraud[i] = 1;
  const rows = (a: number, b: number): Rows => {
    const score = Float64Array.from(f.score.slice(a, b), (x) => x / 10_000), days = Int32Array.from(day.slice(a, b));
    // Reviewers take the highest scores first, day by day.
    const order = Uint32Array.from(score, (_, i) => i).sort((i, j) => days[i] - days[j] || score[j] - score[i] || i - j);
    return { score, amount: Float64Array.from(f.cents.slice(a, b), (x) => x / 100), fraud: fraud.slice(a, b), day: days, customer: Uint16Array.from(f.customer.slice(a, b)), order };
  };
  return (loaded = { end: time(f.end), customers: f.customers, recent: rows(split, day.length), older: rows(0, split), draws: randomIndexes(f.rng, f.customers, ROUNDS * f.customers) });
}

type Rule = Pick<Policy, "review_threshold" | "block_threshold" | "min_review_amount">;
function replay(h: Rows, { review_threshold: review, block_threshold: block, min_review_amount: least }: Rule, a: Assumptions) {
  const n = h.score.length, blocked = new Uint8Array(n), queued = new Uint8Array(n), reviewed = new Uint8Array(n);
  const loss = new Float64Array(n), stopped = new Float64Array(n), cost = new Float64Array(n);
  let today = -1, rank = 0;
  for (const i of h.order) {
    if (h.score[i] >= block) { blocked[i] = 1; continue; }
    if (h.score[i] < review || h.amount[i] < least) continue;
    if (h.day[i] !== today) { today = h.day[i]; rank = 0; }
    queued[i] = 1;
    // Work beyond the day's capacity is not reached.
    if (rank++ < a.reviews_per_day) reviewed[i] = 1;
  }
  for (let i = 0; i < n; i++) {
    stopped[i] = h.fraud[i] ? h.amount[i] * (blocked[i] + reviewed[i] * a.review_catch_rate) : 0;
    loss[i] = (h.fraud[i] ? h.amount[i] : 0) - stopped[i];
    cost[i] = loss[i] + reviewed[i] * a.review_cost + (blocked[i] && !h.fraud[i] ? a.false_block_cost : 0);
  }
  return { h, blocked, queued, reviewed, loss, stopped, cost };
}
type Replay = ReturnType<typeof replay>;

function summary({ h, blocked, queued, reviewed, loss, stopped, cost }: Replay) {
  const n = h.score.length, last = h.day[n - 1], days = h.day[0] - last + 1, perDay = new Float64Array(days), interrupted = new Set<number>();
  let frauds = 0, caught = 0, nBlocked = 0, falseBlocks = 0, nQueued = 0, nReviewed = 0;
  for (let i = 0; i < n; i++) {
    nBlocked += blocked[i]; nQueued += queued[i]; nReviewed += reviewed[i];
    if (h.fraud[i]) { frauds++; caught += blocked[i] | reviewed[i]; } else if (blocked[i]) { falseBlocks++; interrupted.add(h.customer[i]); }
    if (queued[i]) perDay[h.day[i] - last]++;
  }
  const total = pairwise(h.amount.filter((_, i) => h.fraud[i])), saved = pairwise(stopped);
  return {
    days, transactions: n, cost: round(pairwise(cost), 2), fraud_total: round(total, 2), fraud_loss: round(pairwise(loss), 2), fraud_stopped: round(saved, 2),
    catch_rate: round(caught / Math.max(1, frauds), 4), value_stopped_rate: total ? round(saved / total, 4) : 0, blocked: nBlocked, false_blocks: falseBlocks,
    customers_interrupted: interrupted.size, queued: nQueued, reviewed: nReviewed, not_reached: nQueued - nReviewed,
    queue_per_day: round(nQueued / days, 1), busiest_day: Math.max(...perDay),
  };
}

/** The saving of b over a, with a 90% interval from resampling customers. */
function saving({ customers, draws }: History, a: Replay, b: Replay) {
  const diff = new Float64Array(customers), row = new Float64Array(customers), totals = new Float64Array(ROUNDS);
  for (let i = 0; i < a.cost.length; i++) diff[a.h.customer[i]] += a.cost[i] - b.cost[i];
  for (let r = 0; r < ROUNDS; r++) {
    for (let i = 0; i < customers; i++) row[i] = diff[draws[r * customers + i]];
    totals[r] = pairwise(row);
  }
  totals.sort();
  return { value: round(pairwise(a.cost) - pairwise(b.cost), 2), low: round(percentile(totals, 0.05), 2), high: round(percentile(totals, 0.95), 2) };
}

/** Searched on the older part of the history only. */
function recommend(h: Rows, a: Assumptions, least: number): Rule {
  const { review_grid, block_grid } = constants().policy;
  let best: (Rule & { cost: number }) | null = null;
  const before = (x: Rule & { cost: number }, y: Rule & { cost: number }) =>
    x.cost - y.cost || x.review_threshold - y.review_threshold || x.block_threshold - y.block_threshold || x.min_review_amount - y.min_review_amount;
  for (const review_threshold of review_grid) for (const block_threshold of block_grid) for (const min_review_amount of new Set([0, least, 50])) {
    if (review_threshold >= block_threshold) continue;
    const rule = { review_threshold, block_threshold, min_review_amount }, found = { ...rule, cost: pairwise(replay(h, rule, a).cost) };
    if (!best || before(found, best) < 0) best = found;
  }
  const { cost: _, ...rule } = best!;
  return rule;
}

export const activePolicy = () => all("policies").find((p) => p.status === "active")!;
let lastSearch: { key: string; rule: Rule } | null = null;

export function simulate(rule: Rule, assumptions: Assumptions) {
  const a = { ...constants().policy.defaults, ...assumptions }, h = history(), now = activePolicy(), { review_threshold, block_threshold, min_review_amount } = rule;
  const candidate = replay(h.recent, rule, a), current = replay(h.recent, now, a), key = JSON.stringify([a, min_review_amount]);
  // The search does not depend on the thresholds being tried.
  if (lastSearch?.key !== key) lastSearch = { key, rule: recommend(h.older, a, min_review_amount) };
  const best = replay(h.recent, lastSearch.rule, a);
  return {
    window: { from: date(h.end - constants().policy.holdout_days * DAY), to: date(h.end) }, assumptions: a,
    candidate: { review_threshold, block_threshold, min_review_amount, ...summary(candidate) },
    current: { version: now.version, review_threshold: now.review_threshold, block_threshold: now.block_threshold, min_review_amount: now.min_review_amount, ...summary(current) },
    saving: saving(h, current, candidate),
    recommended: { ...lastSearch.rule, cost: round(pairwise(best.cost), 2), saving: saving(h, current, best) },
    curve: constants().policy.curve.map((r) => {
      const { cost, fraud_loss, queue_per_day, catch_rate, false_blocks } = summary(replay(h.recent, { review_threshold: r, block_threshold: Math.max(block_threshold, r), min_review_amount }, a));
      return { review_threshold: r, cost, fraud_loss, queue_per_day, catch_rate, false_blocks };
    }),
  };
}

// ---- versions

export function propose(user: Principal, rule: Rule, assumptions: Assumptions, note: string): Policy {
  if (!(rule.review_threshold < rule.block_threshold)) fail(422, "The review threshold has to be below the block threshold");
  const { window, candidate, current, saving, assumptions: used } = simulate(rule, assumptions);
  if (all("policies").some((p) => p.status === "proposed")) fail(409, "Another proposal is waiting for a decision");
  const p = put("policies", { version: Math.max(...all("policies").map((x) => x.version)) + 1, status: "proposed", ...rule, assumptions: used, note: [...note.trim()].slice(0, 300).join(""),
    simulation: { window, candidate, current, saving }, proposed_by: user.email, proposed_at: iso(clock.now()), activated_at: null });
  record({ ...by(user), action: "fraud_policy.proposed", resource_type: "fraud_policy", resource_id: String(p.version),
    details: { review: p.review_threshold, block: p.block_threshold, min_review_amount: p.min_review_amount, note: p.note } });
  return p;
}
function canDecide(user: Principal, p: Policy): string | null {
  const grants = new Signer(user).grants.filter(([g]) => g.authority === "fraud_policy");
  if (!grants.length) return "Needs the Fraud Policy Owner";
  if (p.proposed_by === user.email) return "You proposed this, so someone else has to approve";
  return grants.every(([, parent]) => parent?.user_email === p.proposed_by) ? "You would be acting for the person who proposed this" : null;
}
export function settle(user: Principal, version: number, approve: boolean): Policy {
  const p = get("policies", version);
  if (!p || p.status !== "proposed") return fail(p ? 409 : 404, "There is no open proposal with this version");
  const about = { ...by(user), resource_type: "fraud_policy", resource_id: String(version) }, why = canDecide(user, p);
  if (why) {
    record({ ...about, action: "fraud_policy.denied", outcome: "denied", details: { reason: why } });
    fail(403, why, true);
  }
  if (approve) patch("policies", activePolicy().version, { status: "retired" });
  const settled = patch("policies", version, approve ? { status: "active", activated_at: iso(clock.now()) } : { status: "rejected" });
  record({ ...about, action: approve ? "fraud_policy.activated" : "fraud_policy.rejected", details: { review: p.review_threshold, block: p.block_threshold } });
  return settled;
}
export function withdraw(user: Principal, version: number): Policy {
  const p = get("policies", version);
  if (!p || p.status !== "proposed" || p.proposed_by !== user.email) return fail(409, "Only your own open proposal can be withdrawn");
  record({ ...by(user), action: "fraud_policy.withdrawn", resource_type: "fraud_policy", resource_id: String(version) });
  return patch("policies", version, { status: "rejected" });
}
export function policyView(p: Policy, user?: Principal) {
  if (p.status !== "proposed" || !user) return p;
  const why = canDecide(user, p);
  return { ...p, can_sign: !why, why_not: why, can_withdraw: p.proposed_by === user.email };
}
