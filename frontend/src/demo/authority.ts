/** Who may sign what. A port of backend/app/authority.py. */
import { all, by, clock, constants, fail, get, inBusinessDays, newId, patch, put, record } from "./db.ts";
import { iso, time, usd } from "./py.ts";
import type { Approval, Grant, Principal, User } from "./types.ts";

type Stage = { authority: string };
const stages = (names: string[]): Stage[] => names.map((authority) => ({ authority }));

/** Vendor payments policy, sections 4 and 7. */
export function paymentStages(amount: number, sanctionsHit = false, payeeInNetwork = false): Stage[] {
  const out = sanctionsHit || payeeInNetwork ? ["compliance"] : [];
  if (!sanctionsHit || amount > 10_000) out.push("payments_approver");
  if (amount > 500_000) out.push("cfo");
  else if (amount > 100_000) out.push("controller");
  return stages(out);
}
/** Consumer credit policy, section 7. */
export const loanStages = (amount: number) => stages([amount > 50_000 ? "credit_officer" : "underwriter"]);

export const label = (authority: string) => constants().labels[authority];
export const currentStage = (a: Approval) => a.signatures.filter((s) => s.decision === "approved").length;
const stagesOf = (a: Approval) => (a.stages.length ? a.stages : stages([a.required_role === "admin" ? "compliance" : "payments_approver"]));
export function stageAuthority(a: Approval): string {
  const list = stagesOf(a);
  return list[Math.min(currentStage(a), list.length - 1)].authority;
}
export const active = (g: Grant, now = clock.now()) =>
  g.revoked_at === null && time(g.starts_at) <= now && (g.expires_at === null || now < time(g.expires_at));
const signs = (u: Pick<User, "role">) => constants().signing_roles.includes(u.role);

export interface Eligibility { ok: boolean; reason: string | null; stage: number; authority: string; acting_for: string | null }

/** One person's signing power right now. */
export class Signer {
  user: Principal;
  grants: [Grant, Grant | null][] = [];
  constructor(user: Principal) {
    this.user = user;
    if (!signs(user)) return;
    for (const g of all("grants")) {
      if (g.user_email !== user.email || !active(g)) continue;
      const parent = get("grants", g.parent_id) ?? null;
      // A delegation is only as good as the authority behind it.
      if (g.parent_id && (!parent || !active(parent) || get("users", parent.user_email)?.active === false)) continue;
      this.grants.push([g, parent]);
    }
    this.grants.sort((a, b) => Number(a[1] !== null) - Number(b[1] !== null)); // prefer the person's own authority
  }

  check(approval: Approval): Eligibility {
    const stage = Math.min(currentStage(approval), stagesOf(approval).length - 1);
    const authority = stageAuthority(approval), me = this.user.email;
    const no = (reason: string): Eligibility => ({ ok: false, reason, stage, authority, acting_for: null });
    if (!signs(this.user)) return no(`Needs the ${label(authority)}`);
    const prepared = preparers(approval);
    const signed = new Set(approval.signatures.flatMap((s) => [s.signer, s.acting_for]).filter(Boolean));
    if (prepared.has(me)) return no(prepared.get(me)!);
    if (signed.has(me)) return no("You already signed this. The next signature has to come from someone else.");
    let over: number | null = null, barred: string | null = null;
    for (const [grant, parent] of this.grants) {
      if (grant.authority !== authority) continue;
      const limits = [grant.limit, parent ? parent.limit : null].filter((x) => x !== null);
      const limit = limits.length ? Math.min(...limits) : null;
      if (approval.amount !== null && limit !== null && approval.amount > limit) {
        over = Math.max(over ?? 0, limit);
        continue;
      }
      if (parent && (prepared.has(parent.user_email) || signed.has(parent.user_email))) {
        barred = parent.user_email;
        continue;
      }
      return { ok: true, reason: null, stage, authority, acting_for: parent?.user_email ?? null };
    }
    if (barred) return no(`You would be acting for ${barred}, who is already involved in this case`);
    if (over !== null) return no(`Above your ${label(authority)} limit of ${usd(over, 0)}`);
    return no(`Needs the ${label(authority)}`);
  }
}

/** Everyone whose work this approval is supposed to check, with the reason shown to them. */
function preparers(a: Approval): Map<string, string> {
  const out = new Map<string, string>();
  for (const c of a.conditions) if (c.key === "callback" && c.by) out.set(c.by, "You recorded the callback, so someone else has to approve");
  for (const email of a.draft?.edited_by ?? []) out.set(email, "You edited this narrative, so someone else has to approve");
  for (const email of [a.requested_by, get("runs", a.run_id)!.created_by]) out.set(email, "You started this case, so someone else has to approve");
  return out;
}

/** Names of people who could sign, for "waiting on". */
export function holders(authority: string, amount: number | null): string[] {
  const names = all("grants").filter((g) => g.authority === authority && active(g) && (amount === null || g.limit === null || amount <= g.limit))
    .map((g) => get("users", g.user_email)).filter((u) => u?.active).map((u) => u!.name);
  return [...new Set(names)].sort();
}

// ---- delegation

const refuse = (message: string): never => fail(422, message);

export function delegate(user: Principal, grantId: string, toEmail: string, days: number, limit: number | null, reason: string): Grant {
  const parent = get("grants", grantId), max = constants().max_delegation_days;
  if (!parent || parent.user_email !== user.email || !active(parent)) return refuse("You do not hold this authority");
  if (parent.parent_id) refuse("Delegated authority cannot be passed on");
  const to = get("users", toEmail.toLowerCase().trim());
  if (!to || !to.active || !signs(to)) return refuse("This person cannot sign approvals");
  if (to.email === user.email) refuse("Choose someone else");
  if (!(days >= 1 && days <= max)) refuse(`A delegation lasts at most ${max} business days`);
  if (limit !== null && limit <= 0) refuse("The limit has to be above zero");
  if (parent.limit !== null && (limit === null || limit > parent.limit)) refuse(`The limit cannot be above your own (${usd(parent.limit, 0)})`);
  if (all("grants").some((g) => g.parent_id === parent.id && g.user_email === to.email && active(g))) refuse(`${to.name} already has this delegation`);
  return put("grants", {
    id: newId(), user_email: to.email, authority: parent.authority, limit, parent_id: parent.id, reason: [...reason.trim()].slice(0, 300).join("") || null,
    starts_at: iso(clock.now()), expires_at: inBusinessDays(days), revoked_at: null, created_by: user.email,
  });
}

export function revoke(user: Principal, grantId: string): Grant {
  const grant = get("grants", grantId), parent = get("grants", grant?.parent_id);
  if (!grant || !parent || (parent.user_email !== user.email && user.role !== "admin")) return refuse("You can only end delegations you gave");
  return grant.revoked_at === null ? patch("grants", grant.id, { revoked_at: iso(clock.now()) }) : grant;
}

/** Admin: give a person an authority or change its limit. Nobody can do this for themselves. */
export function setLimit(user: Principal, email: string, authority: string, limit: number | null): Grant {
  if (email === user.email) refuse("Another admin has to change your own authority");
  if (!Object.hasOwn(constants().labels, authority)) refuse("Unknown authority");
  if (limit !== null && limit <= 0) refuse("The limit has to be above zero");
  const target = get("users", email);
  if (!target || !signs(target)) refuse("This person cannot sign approvals");
  const own = all("grants").find((g) => g.user_email === email && g.authority === authority && g.parent_id === null && active(g));
  return own ? patch("grants", own.id, { limit }) : put("grants", {
    id: newId(), user_email: email, authority, limit, parent_id: null, reason: null, starts_at: iso(clock.now()), expires_at: null,
    revoked_at: null, created_by: user.email,
  });
}

export function changeGrant(user: Principal, action: string, g: Grant) {
  record({ ...by(user), action, resource_type: "authority_grant", resource_id: g.id,
    details: { user: g.user_email, authority: g.authority, limit: g.limit, expires_at: g.expires_at, reason: g.reason } });
  return { id: g.id, expires_at: g.expires_at };
}

export function overview() {
  const users = all("users").filter((u) => u.active).sort((a, b) => (a.name < b.name ? -1 : 1));
  const names = new Map(users.map((u) => [u.email, u.name]));
  const name = (email: string) => names.get(email) ?? email;
  const live = new Map(all("grants").filter((g) => active(g)).map((g) => [g.id, g]));
  const order = (g: Grant) => `${g.authority}\n${g.user_email}`;
  const grants = [...live.values()].filter((g) => g.parent_id === null || live.has(g.parent_id)).sort((a, b) => (order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0));
  return {
    grants: grants.map((g) => {
      const parent = g.parent_id ? live.get(g.parent_id)! : null;
      return { id: g.id, user_email: g.user_email, user_name: name(g.user_email), authority: g.authority, label: label(g.authority), limit: g.limit,
        reason: g.reason, from: parent && name(parent.user_email), from_email: parent && parent.user_email, expires_at: g.expires_at };
    }),
    labels: constants().labels, signers: users.filter(signs).map(({ email, name }) => ({ email, name })), max_days: constants().max_delegation_days,
  };
}
