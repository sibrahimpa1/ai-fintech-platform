"""Who may sign what: the approval matrix from the written policies, per-person limits,
time-boxed delegation, and four-eyes.

An approval lists the authorities it needs, in order. A person can sign the current stage if
they hold that authority, up to the amount, themselves or through a delegation, and none of
these is true:
- they started the run, prepared the document or recorded the callback being relied on;
- they already signed an earlier stage of the same approval;
- they would be acting for someone who is barred for either reason. Otherwise two signatures,
  or a request and its approval, could come from one decision maker through a stand-in.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from app import clock
from app.models import Approval, AuthorityGrant, User
from app.security.auth import Principal

LABELS = {
    "payments_approver": "Payments Approver",
    "controller": "Controller",
    "cfo": "Chief Financial Officer",
    "underwriter": "Underwriter",
    "credit_officer": "Senior Credit Officer",
    "compliance": "Compliance",
    "bsa_officer": "BSA Officer",
    "fraud_policy": "Fraud Policy Owner",
}
MAX_DELEGATION_BUSINESS_DAYS = 10  # vendor payments policy, section 9
SIGNING_ROLES = {"approver", "admin"}


# ---------------------------------------------------------------- matrix

def payment_stages(amount: float, sanctions_hit: bool = False, payee_in_network: bool = False) -> list[dict]:
    """Vendor payments policy, sections 4 and 7."""
    stages = ["compliance"] if sanctions_hit or payee_in_network else []
    if not sanctions_hit or amount > 10_000:
        stages.append("payments_approver")
    if amount > 500_000:
        stages.append("cfo")
    elif amount > 100_000:
        stages.append("controller")
    return [{"authority": a} for a in stages]


def loan_stages(amount: float) -> list[dict]:
    """Consumer credit policy, section 7."""
    return [{"authority": "credit_officer" if amount > 50_000 else "underwriter"}]


# ---------------------------------------------------------------- signers

@dataclass
class Eligibility:
    ok: bool
    reason: str | None = None
    stage: int = 0
    authority: str | None = None
    acting_for: str | None = None


def current_stage(approval: Approval) -> int:
    return sum(1 for s in approval.signatures if s.decision == "approved")


def _stages(approval: Approval) -> list[dict]:
    """Approvals from before the matrix existed only carry a role."""
    return approval.stages or [{"authority": "compliance" if approval.required_role == "admin" else "payments_approver"}]


def stage_authority(approval: Approval) -> str:
    stages = _stages(approval)
    return stages[min(current_stage(approval), len(stages) - 1)]["authority"]


def active(grant: AuthorityGrant, now: datetime) -> bool:
    return (grant.revoked_at is None and clock.aware(grant.starts_at) <= now
            and (grant.expires_at is None or now < clock.aware(grant.expires_at)))


def money(x: float) -> str:
    return f"${x:,.0f}"


class Signer:
    """One user's signing power right now. Loads grants once, then checks any number of cases."""

    def __init__(self, db: Session, user: Principal):
        self.user, self.now = user, clock.now()
        self.grants: list[tuple[AuthorityGrant, AuthorityGrant | None]] = []
        if user.role not in SIGNING_ROLES:
            return
        disabled = set(db.execute(select(User.email).where(User.active.is_(False))).scalars())
        for g in db.execute(select(AuthorityGrant).where(AuthorityGrant.user_email == user.email)).scalars():
            parent = db.get(AuthorityGrant, g.parent_id) if g.parent_id else None
            if not active(g, self.now):
                continue
            # A delegation is only as good as the authority behind it.
            if g.parent_id and (parent is None or not active(parent, self.now) or parent.user_email in disabled):
                continue
            self.grants.append((g, parent))
        self.grants.sort(key=lambda gp: gp[1] is not None)  # prefer the person's own authority

    def check(self, approval: Approval) -> Eligibility:
        idx = min(current_stage(approval), len(_stages(approval)) - 1)
        needed = stage_authority(approval)
        me, no = self.user.email, lambda reason: Eligibility(False, reason, idx, needed)
        if self.user.role not in SIGNING_ROLES:
            return no(f"Needs the {LABELS[needed]}")
        prepared = preparers(approval)
        signed = {e for s in approval.signatures for e in (s.signer, s.acting_for) if e}
        if me in prepared:
            return no(prepared[me])
        if me in signed:
            return no("You already signed this. The next signature has to come from someone else.")
        over, barred = None, None
        for grant, parent in self.grants:
            if grant.authority != needed:
                continue
            limits = [x for x in (grant.limit, parent.limit if parent else None) if x is not None]
            limit = min(limits) if limits else None
            if approval.amount is not None and limit is not None and approval.amount > limit:
                over = max(over or 0, limit)
                continue
            if parent is not None and (parent.user_email in prepared or parent.user_email in signed):
                barred = parent.user_email
                continue
            return Eligibility(True, None, idx, needed, parent.user_email if parent else None)
        if barred:
            return no(f"You would be acting for {barred}, who is already involved in this case")
        if over is not None:
            return no(f"Above your {LABELS[needed]} limit of {money(over)}")
        return no(f"Needs the {LABELS[needed]}")


def preparers(approval: Approval) -> dict[str, str]:
    """Everyone whose work this approval is supposed to check, with the reason shown to them."""
    out = {}
    for c in approval.conditions or []:
        if c.get("key") == "callback" and c.get("by"):
            out[c["by"]] = "You recorded the callback, so someone else has to approve"
    if approval.draft and approval.draft.get("edited_by"):
        for email in approval.draft["edited_by"]:
            out[email] = "You edited this narrative, so someone else has to approve"
    out[approval.requested_by] = out[approval.run.created_by] = "You started this case, so someone else has to approve"
    return out


def holders(db: Session, authority: str, amount: float | None) -> list[str]:
    """Names of people who could sign, for "waiting on"."""
    now, names = clock.now(), {u.email: u for u in db.execute(select(User)).scalars()}
    out = []
    for g in db.execute(select(AuthorityGrant).where(AuthorityGrant.authority == authority)).scalars():
        user = names.get(g.user_email)
        if active(g, now) and user and user.active and (amount is None or g.limit is None or amount <= g.limit):
            out.append(user.name)
    return sorted(set(out))


# ---------------------------------------------------------------- delegation

class GrantError(ValueError):
    pass


def delegate(db: Session, user: Principal, grant_id: str, to_email: str, days: int, limit: float | None,
             reason: str) -> AuthorityGrant:
    now = clock.now()
    parent = db.get(AuthorityGrant, grant_id)
    if parent is None or parent.user_email != user.email or not active(parent, now):
        raise GrantError("You do not hold this authority")
    if parent.parent_id:
        raise GrantError("Delegated authority cannot be passed on")
    to = db.execute(select(User).where(User.email == to_email.lower().strip())).scalar_one_or_none()
    if to is None or not to.active or to.role not in SIGNING_ROLES:
        raise GrantError("This person cannot sign approvals")
    if to.email == user.email:
        raise GrantError("Choose someone else")
    if not 1 <= days <= MAX_DELEGATION_BUSINESS_DAYS:
        raise GrantError(f"A delegation lasts at most {MAX_DELEGATION_BUSINESS_DAYS} business days")
    if limit is not None and limit <= 0:
        raise GrantError("The limit has to be above zero")
    if parent.limit is not None and (limit is None or limit > parent.limit):
        raise GrantError(f"The limit cannot be above your own ({money(parent.limit)})")
    for g in db.execute(select(AuthorityGrant).where(AuthorityGrant.parent_id == parent.id,
                                                     AuthorityGrant.user_email == to.email)).scalars():
        if active(g, now):
            raise GrantError(f"{to.name} already has this delegation")
    grant = AuthorityGrant(user_email=to.email, authority=parent.authority, limit=limit, parent_id=parent.id,
                           reason=reason.strip()[:300] or None, starts_at=now,
                           expires_at=clock.add_business_days(now, days), created_by=user.email)
    db.add(grant)
    db.flush()
    return grant


def revoke(db: Session, user: Principal, grant_id: str) -> AuthorityGrant:
    grant = db.get(AuthorityGrant, grant_id)
    parent = db.get(AuthorityGrant, grant.parent_id) if grant and grant.parent_id else None
    if parent is None or (parent.user_email != user.email and user.role != "admin"):
        raise GrantError("You can only end delegations you gave")
    if grant.revoked_at is None:
        grant.revoked_at = clock.now()
    return grant


def set_limit(db: Session, user: Principal, email: str, authority: str, limit: float | None) -> AuthorityGrant:
    """Admin: give a person an authority or change its limit. Nobody can do this for themselves."""
    if email == user.email:
        raise GrantError("Another admin has to change your own authority")
    if authority not in LABELS:
        raise GrantError("Unknown authority")
    if limit is not None and limit <= 0:
        raise GrantError("The limit has to be above zero")
    target = db.execute(select(User).where(User.email == email)).scalar_one_or_none()
    if target is None or target.role not in SIGNING_ROLES:
        raise GrantError("This person cannot sign approvals")
    now = clock.now()
    for g in db.execute(select(AuthorityGrant).where(AuthorityGrant.user_email == email,
                                                     AuthorityGrant.authority == authority,
                                                     AuthorityGrant.parent_id.is_(None))).scalars():
        if active(g, now):
            g.limit = limit
            return g
    grant = AuthorityGrant(user_email=email, authority=authority, limit=limit, created_by=user.email, starts_at=now)
    db.add(grant)
    db.flush()
    return grant


# (email, authority, limit)
DEMO_GRANTS = [
    ("theo.approver@ledgerline.example", "payments_approver", 250_000),
    ("theo.approver@ledgerline.example", "underwriter", 50_000),
    ("theo.approver@ledgerline.example", "credit_officer", 75_000),
    ("theo.approver@ledgerline.example", "bsa_officer", None),
    ("nadia.controller@ledgerline.example", "controller", 500_000),
    ("nadia.controller@ledgerline.example", "payments_approver", 100_000),
    ("ines.admin@ledgerline.example", "compliance", None),
    ("ines.admin@ledgerline.example", "bsa_officer", None),
    ("ines.admin@ledgerline.example", "fraud_policy", None),
    ("nadia.controller@ledgerline.example", "fraud_policy", None),
]


def seed_grants(db: Session) -> None:
    if db.execute(select(AuthorityGrant.id).limit(1)).first():
        return
    for email, authority, limit in DEMO_GRANTS:
        db.add(AuthorityGrant(user_email=email, authority=authority, limit=limit,
                              starts_at=clock.DEMO_START - timedelta(days=200)))
    db.commit()
