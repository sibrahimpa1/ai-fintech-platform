"""Finding customers who act together.

Customers become linked when they log in from the same device, share a phone or address, or
send each other money. Connected customers form a network, and the network is scored on what
its members do together, not on being linked: a family on one laptop is linked, but does not
collect money from four people and send it on the next day.

Two things keep innocent people out:
- a device used by many customers (a branch kiosk) says nothing about any of them, so hubs
  never create links;
- an analyst can exclude a link or a person, with a reason. Exclusions are stored, audited and
  reversible, and the networks are recomputed without them.

Every point in the score names the records it comes from.
"""

from __future__ import annotations

import hashlib
import re
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from app import clock
from app.models import (
    Account,
    AccountHold,
    Customer,
    Device,
    DeviceLogin,
    FraudAlert,
    NetworkExclusion,
    Transfer,
    Vendor,
    WorkflowRun,
)

HUB_SIZE = 8  # more customers than this on one device: a shared terminal
MIN_TRANSFER_TOTAL = 500.0
WINDOW_DAYS = 45
REPORT_SCORE = 40


@dataclass
class Link:
    a: str
    b: str
    kind: str  # device | phone | address | transfer
    ref: str
    label: str
    amount: float = 0.0
    evidence: list[str] = field(default_factory=list)


def _fold(value: str) -> str:
    return re.sub(r"[^a-z0-9]", "", value.lower())


def _ref(kind: str, value: str) -> str:
    return f"{kind}:{hashlib.sha256(value.encode()).hexdigest()[:12]}"


def exclusions(db: Session) -> dict[str, NetworkExclusion]:
    return {e.ref: e for e in db.execute(
        select(NetworkExclusion).where(NetworkExclusion.removed_at.is_(None))).scalars()}


def _links(db: Session, customers: dict[str, Customer], transfers: list[Transfer]) -> list[Link]:
    links: list[Link] = []
    labels = {d.id: d.label for d in db.execute(select(Device)).scalars()}
    users = defaultdict(list)
    for login in db.execute(select(DeviceLogin).order_by(DeviceLogin.customer_id)).scalars():
        users[login.device_id].append(login.customer_id)
    for device, ids in users.items():
        if 2 <= len(ids) <= HUB_SIZE:
            links += [Link(a, b, "device", f"device:{device}", labels[device], evidence=[device])
                      for i, a in enumerate(ids) for b in ids[i + 1:]]
    for kind, attr in (("phone", "phone"), ("address", "address")):
        same = defaultdict(list)
        for c in customers.values():
            if value := _fold(getattr(c, attr) or ""):
                same[value].append(c.id)
        for value, ids in same.items():
            if 2 <= len(ids) <= HUB_SIZE:
                links += [Link(a, b, kind, _ref(kind, value), f"Same {kind}") for i, a in enumerate(ids)
                          for b in ids[i + 1:]]
    pairs = defaultdict(list)
    for t in transfers:
        pairs[tuple(sorted((t.from_customer, t.to_customer)))].append(t)
    for (a, b), ts in pairs.items():
        total = sum(t.amount for t in ts)
        if total >= MIN_TRANSFER_TOTAL:
            links.append(Link(a, b, "transfer", f"transfer:{a}:{b}", f"{len(ts)} transfers", round(total, 2),
                              [t.id for t in ts]))
    return links


def _components(ids: set[str], links: list[Link]) -> list[list[str]]:
    parent = {i: i for i in ids}

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    for link in links:
        parent[find(link.a)] = find(link.b)
    groups = defaultdict(list)
    for i in sorted(ids):
        groups[find(i)].append(i)
    return [g for g in groups.values() if len(g) > 1]


def pass_through(transfers: list[Transfer]) -> dict | None:
    """Money from 3 or more people collected within 3 days and sent on within 2."""
    best = None
    inbound, outbound = defaultdict(list), defaultdict(list)
    for t in transfers:
        inbound[t.to_customer].append(t)
        outbound[t.from_customer].append(t)
    for who, received in inbound.items():
        for first in received:
            start = clock.aware(first.ts)
            group = [t for t in received if start <= clock.aware(t.ts) <= start + timedelta(days=3)]
            senders = {t.from_customer for t in group}
            if len(senders) < 3:
                continue
            last = max(clock.aware(t.ts) for t in group)
            sent = [t for t in outbound[who] if start < clock.aware(t.ts) <= last + timedelta(days=2)]
            got, gone = sum(t.amount for t in group), sum(t.amount for t in sent)
            if gone >= 0.7 * got and (best is None or got > best["received"]):
                best = {"customer": who, "senders": sorted(senders), "received": round(got, 2), "sent": round(gone, 2),
                        "from": start.date().isoformat(), "to": max(clock.aware(t.ts) for t in sent).date().isoformat(),
                        "transfers": [t.id for t in group + sent]}
    return best


def round_trip(transfers: list[Transfer], max_hops: int = 5) -> dict | None:
    """Money that comes back to where it started, each hop later than the one before and of a
    similar amount."""
    ordered = sorted(transfers, key=lambda t: clock.aware(t.ts))
    by_sender = defaultdict(list)
    for t in ordered:
        by_sender[t.from_customer].append(t)

    def walk(path: list[Transfer]) -> list[Transfer] | None:
        last = path[-1]
        if last.to_customer == path[0].from_customer:
            return path if len(path) >= 3 else None
        if len(path) == max_hops:
            return None
        visited = {t.from_customer for t in path[1:]} | {last.to_customer}
        for t in by_sender[last.to_customer]:
            gap = clock.aware(t.ts) - clock.aware(last.ts)
            if timedelta(0) < gap <= timedelta(days=5) and 0.5 <= t.amount / last.amount <= 1.2 \
                    and t.to_customer not in visited:
                if found := walk(path + [t]):
                    return found
        return None

    for t in ordered:
        if found := walk([t]):
            return {"path": [x.from_customer for x in found] + [found[-1].to_customer],
                    "started_with": round(found[0].amount, 2), "returned": round(found[-1].amount, 2),
                    "from": clock.aware(found[0].ts).date().isoformat(),
                    "to": clock.aware(found[-1].ts).date().isoformat(), "transfers": [x.id for x in found]}
    return None


def _score(members: list[str], links: list[Link], transfers: list[Transfer], vendors: list[dict],
           alerts: dict[str, list[str]]) -> tuple[int, list[dict], dict]:
    signals = []
    devices = {}
    for link in links:
        if link.kind == "device":
            devices.setdefault(link.ref, (link.label, set()))[1].update((link.a, link.b))
    if devices:
        widest = max(len(ids) for _, ids in devices.values())
        signals.append({"key": "shared_device", "points": min(25, 5 * widest + 5 * (len(devices) - 1)),
                        "label": "Shared devices",
                        "detail": ", ".join(f"{label}: {len(ids)} customers" for label, ids in devices.values()),
                        "evidence": [r.removeprefix("device:") for r in devices]})
    pt, rt = pass_through(transfers), round_trip(transfers)
    if pt:
        signals.append({"key": "pass_through", "points": 30, "label": "Collected and passed on",
                        "detail": f"{pt['customer']} received ${pt['received']:,.2f} from {len(pt['senders'])} "
                                  f"customers and sent on ${pt['sent']:,.2f} between {pt['from']} and {pt['to']}",
                        "evidence": pt["transfers"]})
    if rt:
        signals.append({"key": "round_trip", "points": 25, "label": "Money returned to its origin",
                        "detail": f"${rt['started_with']:,.2f} left {rt['path'][0]} on {rt['from']} and "
                                  f"${rt['returned']:,.2f} came back on {rt['to']} through {len(rt['path']) - 2} others",
                        "evidence": rt["transfers"]})
    if vendors:
        signals.append({"key": "vendor_payee", "points": 20, "label": "Vendor pays a member's account",
                        "detail": "; ".join(f"{v['name']} ({v['id']}) is paid into the account of {v['customer_id']}"
                                            for v in vendors), "evidence": [v["id"] for v in vendors]})
    open_alerts = [a for m in members for a in alerts.get(m, [])]
    if open_alerts:
        signals.append({"key": "alerts", "points": min(10, 5 * len(open_alerts)), "label": "Open alerts on members",
                        "detail": f"{len(open_alerts)} open", "evidence": open_alerts[:10]})
    return min(100, sum(s["points"] for s in signals)), signals, {"pass_through": pt, "round_trip": rt}


def _vendor_payees(db: Session) -> list[dict]:
    rows = db.execute(select(Vendor, Account).join(Account, Account.number_token == Vendor.bank_token)
                      .where(Vendor.bank_token.is_not(None))).all()
    return [{"id": v.id, "name": v.name, "customer_id": a.customer_id, "account_id": a.id} for v, a in rows]


def detect(db: Session) -> list[dict]:
    """All networks, highest score first."""
    since = clock.now() - timedelta(days=WINDOW_DAYS)
    transfers = list(db.execute(select(Transfer).where(Transfer.ts >= since).order_by(Transfer.ts)).scalars())
    involved = {i for t in transfers for i in (t.from_customer, t.to_customer)}
    customers = {c.id: c for c in db.execute(select(Customer)).scalars()}
    out_refs = exclusions(db)
    links = [link for link in _links(db, customers, transfers)
             if link.ref not in out_refs and f"customer:{link.a}" not in out_refs and f"customer:{link.b}" not in out_refs]
    linked = {i for link in links for i in (link.a, link.b)}
    vendors = _vendor_payees(db)
    alerts = defaultdict(list)
    for a in db.execute(select(FraudAlert).where(FraudAlert.status.in_(("open", "in_review")),
                                                 FraudAlert.customer_id.in_(linked | involved))).scalars():
        alerts[a.customer_id].append(a.id)
    held = {h.account_id for h in db.execute(select(AccountHold).where(AccountHold.released_at.is_(None))).scalars()}
    accounts = defaultdict(list)
    for a in db.execute(select(Account).where(Account.customer_id.in_(linked))).scalars():
        accounts[a.customer_id].append(a.id)
    runs = {r.subject_id: r for r in db.execute(select(WorkflowRun).where(WorkflowRun.workflow == "network_case")
                                                .order_by(WorkflowRun.created_at)).scalars()}
    result = []
    for members in _components(linked, links):
        inside = set(members)
        mine = [link for link in links if link.a in inside]
        moves = [t for t in transfers if t.from_customer in inside and t.to_customer in inside]
        payees = [v for v in vendors if v["customer_id"] in inside]
        score, signals, patterns = _score(members, mine, moves, payees, alerts)
        nid = f"NET-{members[0].removeprefix('C-')}"
        run = runs.get(nid)
        result.append({
            "id": nid, "score": score, "signals": signals, "patterns": patterns,
            "members": [{"id": m, "name": customers[m].name, "risk_rating": customers[m].risk_rating,
                         "customer_since": customers[m].customer_since, "open_alerts": len(alerts.get(m, [])),
                         "held": any(a in held for a in accounts[m])} for m in members],
            "links": [{"a": x.a, "b": x.b, "kind": x.kind, "ref": x.ref, "label": x.label, "amount": x.amount,
                       "evidence": x.evidence} for x in mine],
            "transfers": [{"id": t.id, "ts": clock.aware(t.ts).isoformat(), "from": t.from_customer,
                           "to": t.to_customer, "amount": t.amount} for t in moves],
            "vendors": payees, "moved": round(sum(t.amount for t in moves), 2),
            "run_id": run.id if run else None, "run_status": run.status if run else None,
        })
    return sorted(result, key=lambda n: (-n["score"], n["id"]))


def network_of(db: Session, customer_id: str) -> dict | None:
    return next((n for n in detect(db) if any(m["id"] == customer_id for m in n["members"])), None)


def payee_link(db: Session, vendor: Vendor) -> dict:
    """Does this vendor's bank account belong to one of our own customers?"""
    account = None
    if vendor.bank_token:
        account = db.execute(select(Account).where(Account.number_token == vendor.bank_token)).scalar_one_or_none()
    if account is None:
        return {"customer_account": False, "network": None, "held": False}
    network = network_of(db, account.customer_id)
    return {"customer_account": True, "customer_id": account.customer_id, "account_id": account.id,
            "network": network["id"] if network and network["score"] >= REPORT_SCORE else None,
            "network_score": network["score"] if network else None, "held": is_held(db, account.id)}


def is_held(db: Session, account_id: str) -> bool:
    return db.execute(select(AccountHold.id).where(AccountHold.account_id == account_id,
                                                   AccountHold.released_at.is_(None)).limit(1)).first() is not None


def place_holds(db: Session, run_id: str, customer_ids: list[str], reason: str) -> list[str]:
    """Hold the deposit accounts of these customers, once per run."""
    done = set(db.execute(select(AccountHold.account_id).where(AccountHold.run_id == run_id)).scalars())
    held = []
    for a in db.execute(select(Account).where(Account.customer_id.in_(customer_ids),
                                              Account.kind.in_(("checking", "savings")))
                        .order_by(Account.id)).scalars():
        if a.id not in done:
            db.add(AccountHold(account_id=a.id, run_id=run_id, reason=reason))
        held.append(a.id)
    db.flush()
    return held
