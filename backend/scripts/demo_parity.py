"""Record what the real backend answers, for the browser demo to be compared with.

People, amounts around every limit, delegations, edits, changed records and passing time are drawn
at random from a fixed seed and sent through the API. Each request is written down with its full
reply; frontend/tests/demo-parity.test.ts sends the same requests to the demo and compares.

    uv run python -m scripts.demo_parity [steps] [seed]
"""

from __future__ import annotations

import gzip
import json
import random
import sys
from datetime import date, timedelta

from scripts import demo_data  # first: it points the backend at a throwaway database

from fastapi.testclient import TestClient
from sqlalchemy import select

from app import authority, clock
from app.bank.seed import DEMO_PASSWORD, DEMO_USERS
from app.config import BACKEND_DIR
from app.db import SessionLocal
from app.main import app
from app.models import (
    Account,
    AccountHold,
    Approval,
    AuthorityGrant,
    Customer,
    FraudAlert,
    FraudPolicy,
    Invoice,
    LoanApplication,
    NetworkExclusion,
    PurchaseOrder,
    SanctionsEntry,
    Transaction,
    User,
    Vendor,
    WorkflowRun,
)
from app.workflows import engine

OUT = BACKEND_DIR.parent / "frontend" / "tests" / "demo-trace.json.gz"
AMOUNTS = [499.99, 5_000, 9_999.99, 10_000, 10_000.01, 49_999, 50_000, 50_000.01, 75_000, 75_000.01, 99_999.99, 100_000, 100_000.01, 250_000,
           250_000.01, 500_000, 500_000.01, 750_000]
LOANS = [500, 1_000, 4_500, 5_000, 5_001, 12_000, 25_000, 25_001, 38_000, 50_000, 50_001, 62_500, 75_000, 75_001]
KINDS = ["loan_review", "vendor_payment", "aml_triage", "network_case"]
WORDS = ["reviewed", "on file", "Confirmed by phone", "sıra Š & <b>x</b>", "late on 2026-10-30", "ok"]


class Trace:
    def __init__(self, seed: int):
        self.rng, self.entries = random.Random(seed), []
        self.now = clock.DEMO_START
        clock.wall = lambda: self.now
        self.http = TestClient(app)  # without its startup: no background loop that acts on its own time
        self.heads = {}
        for email, *_ in DEMO_USERS:
            token = self.http.post("/api/auth/login", json={"email": email, "password": DEMO_PASSWORD}).json()["access_token"]
            self.heads[email] = {"Authorization": f"Bearer {token}"}
            self.entries.append({"login": email, "at": demo_data.ms(self.now)})
        self.people = list(self.heads)
        self.n, self.borrowers = 0, []

    def pick(self, *options):
        return self.rng.choice(options)

    # -------------------------------------------------------- what is written down

    def call(self, method: str, path: str, body=None, user: str | None = None):
        user = user or self.rng.choice(self.people)
        r = self.http.request(method, path, json=body, headers=self.heads[user])
        self.entries.append({"at": demo_data.ms(self.now), "user": user, "method": method, "path": path, "body": body,
                             "status": r.status_code, "reply": r.json()})
        return r

    def change(self, db, row, **fields):
        """Another system changes a record."""
        for k, v in fields.items():
            setattr(row, k, v)
        db.commit()
        if isinstance(row, Vendor):
            self.entries.append({"put": "vendors", "row": demo_data.vendor_row(db, row)})
        else:
            key = "email" if isinstance(row, User) else "id"
            self.entries.append({"patch": {Customer: "customers", Invoice: "invoices", LoanApplication: "loans", User: "users"}[type(row)],
                                 "id": getattr(row, key), "fields": fields})

    def add(self, db, name: str, row, *cols: str):
        db.add(row)
        db.commit()
        self.entries.append({"put": name, "row": {c: demo_data.plain(getattr(row, c)) for c in cols}})

    # -------------------------------------------------------- new cases

    def new_vendor(self, db) -> Vendor:
        self.n += 1
        listed = self.rng.choice(db.execute(select(SanctionsEntry)).scalars().all())
        name = self.pick(f"Harbor Supply {self.n} LLC", f"Nordwind Tools {self.n}", listed.name, listed.name + " Trading Ltd", listed.name[:-2],
                         "Волков Маритиме Традинг", "黄金新月航运", "Trading Volkóv Maritime")
        changed = self.pick(None, None, 0, 5, 29, 30, 31, 90)
        account = self.rng.choice(db.execute(select(Account).where(Account.kind == "checking")).scalars().all()) if self.rng.random() < 0.25 else None
        if self.rng.random() < 0.1:
            account = db.get(Account, self.pick("A-1030-CA", "A-1031-CA")) or account
        v = Vendor(id=f"V-8{self.n:03d}", name=name, country=self.pick("US", listed.country), phone="+1 555 0100", bank_account_last4=f"{self.n:04d}",
                   bank_account_changed_at=None if changed is None else (self.now.date() - timedelta(days=changed)).isoformat(),
                   callback_verified=self.rng.random() < 0.3, bank_token=account.number_token if account else None)
        db.add(v)
        db.commit()
        self.entries.append({"put": "vendors", "row": demo_data.vendor_row(db, v)})
        return v

    def new_invoice(self, db) -> str:
        vendors = db.execute(select(Vendor)).scalars().all()
        v = self.new_vendor(db) if self.rng.random() < 0.5 else self.rng.choice(vendors)
        self.n += 1
        rng, amount = self.rng, self.rng.choice(AMOUNTS + [round(self.rng.uniform(50, 40_000), 2)])
        po = None
        if rng.random() < 0.9:
            po = PurchaseOrder(id=f"PO-8{self.n:03d}", vendor_id=v.id, amount=round(amount * self.pick(1, 1, 1, 0.98, 0.979, 1.02, 1.1), 2),
                               description="Services", goods_received=rng.random() < 0.9)
            if rng.random() < 0.2:  # an order that was billed before, or another vendor's
                po = rng.choice(db.execute(select(PurchaseOrder).order_by(PurchaseOrder.id.desc()).limit(12)).scalars().all())
                amount = self.pick(amount, po.amount, po.amount / 2)
            else:
                self.add(db, "purchase_orders", po, "id", "vendor_id", "amount", "description", "goods_received")
        mine = db.execute(select(Invoice).where(Invoice.vendor_id == v.id)).scalars().all()
        number = self.pick(lambda n: n.replace("-", " 0"), lambda n: n.replace("-", ""), str.lower)(rng.choice(mine).invoice_number) if mine and rng.random() < 0.15 else f"{v.id[2:]}-{self.n:05d}"
        day = self.now.date() - timedelta(days=rng.randint(0, 40))
        shown = amount if rng.random() < 0.85 else amount + self.pick(0.01, 100)
        text = (f"INVOICE\nFrom: {v.name if rng.random() < 0.9 else v.name + ' Group'}\nInvoice No: {number if ' ' not in number else number.split()[0]}\nDate: {day}\n"
                + (f"PO Reference: {po.id}\n" if po and rng.random() < 0.95 else "") + f"Amount Due: ${shown:,.2f}\nTerms: Net 30\n")
        inv = Invoice(id=f"INV-8{self.n:03d}", vendor_id=v.id, po_id=po and po.id, invoice_number=number, amount=amount, invoice_date=day.isoformat(),
                      due_date=(day + timedelta(days=30)).isoformat(), raw_text=text, status="received")
        self.add(db, "invoices", inv, "id", "vendor_id", "po_id", "invoice_number", "amount", "invoice_date", "due_date", "raw_text", "status")
        return inv.id

    def new_loan(self, db) -> str:
        self.n += 1
        c = self.rng.choice(db.execute(select(Customer)).scalars().all())
        if self.borrowers and self.rng.random() < 0.4:
            c = db.get(Customer, self.rng.choice(self.borrowers[-6:]))
        elif self.rng.random() < 0.1:
            c = db.get(Customer, self.pick("C-1201", "C-1204", "C-1030"))
        self.borrowers.append(c.id)
        if self.rng.random() < 0.6:
            self.change(db, c, credit_score=self.pick(600, 639, 640, 699, 700, 719, 720, 760, 810), employment_months=self.pick(0, 5, 6, 23, 24, 80),
                        monthly_debt=float(self.pick(0, 300, 900, 1_800, 2_600)))
        a = LoanApplication(id=f"LA-8{self.n:03d}", customer_id=c.id, amount=float(self.rng.choice(LOANS)), term_months=self.pick(12, 24, 30, 36, 48, 60),
                            purpose=self.pick("Medical", "Home improvement"), status="submitted", submitted_at=(self.now.date() - timedelta(days=self.rng.randint(0, 35))).isoformat())
        self.add(db, "loans", a, "id", "customer_id", "amount", "term_months", "purpose", "status", "submitted_at")
        return a.id

    def subject(self, db, kind: str) -> str:
        if self.rng.random() < 0.05:
            return "NONE-1"
        if kind == "vendor_payment":
            return self.new_invoice(db) if self.rng.random() < 0.75 else self.rng.choice(db.execute(select(Invoice.id)).scalars().all())
        if kind == "loan_review":
            return self.new_loan(db) if self.rng.random() < 0.75 else self.rng.choice(db.execute(select(LoanApplication.id)).scalars().all())
        if kind == "aml_triage":
            return self.rng.choice(db.execute(select(FraudAlert.id).where(FraudAlert.status == "open")).scalars().all() or ["NONE-2"])
        return self.pick("NET-1030", "NET-1030", *self.networks)

    # -------------------------------------------------------- one random act

    def approval(self, db) -> Approval | None:
        rows = db.execute(select(Approval).where(Approval.status == "pending").order_by(Approval.requested_at.desc(), Approval.id)).scalars().all()
        if not rows or self.rng.random() < 0.04:
            rows = db.execute(select(Approval).order_by(Approval.id)).scalars().all()
        return self.rng.choice(rows[:12])

    def start(self, db):
        kind = self.pick("loan_review", "vendor_payment", "vendor_payment", "aml_triage", "network_case")
        subject, user = self.subject(db, kind), self.pick(self.people[0], *self.people)
        r = self.call("POST", "/api/workflows", {"workflow": kind, "subject_id": subject}, user)
        if r.status_code == 202:
            self.call("GET", f"/api/workflows/{r.json()['id']}")
            self.call("GET", f"/api/cases/{kind}/{subject}")

    def bulk(self, db):
        items = [{"workflow": k, "subject_id": self.subject(db, k)} for k in (self.rng.choice(KINDS[:3]) for _ in range(self.rng.randint(0, 4)))]
        r = self.call("POST", "/api/workflows/bulk", {"items": items})
        for run_id in r.json().get("started", []):  # so that the comparison knows its new ids
            self.call("GET", f"/api/workflows/{run_id}")

    def sign(self, db):
        a = self.approval(db)
        able = [e for e, n, r in DEMO_USERS if authority.Signer(db, authority.Principal(e, n, r)).check(a).ok]
        user = self.rng.choice(able) if able and self.rng.random() < 0.75 else self.rng.choice(self.people)
        approve = self.rng.random() < 0.8
        if approve and a.conditions and self.rng.random() < 0.8:
            self.condition(db, a)
        version = a.draft["version"] if a.draft and self.rng.random() < 0.9 else self.pick(None, 1, 7)
        self.call("POST", f"/api/approvals/{a.id}/decision", {"decision": "approved" if approve else self.pick("rejected", "rejected", "maybe"),
                                                              "comment": self.pick(None, "", " ", *WORDS), "draft_version": version}, user)
        self.call("GET", f"/api/workflows/{a.run_id}")

    def condition(self, db, a=None):
        a = a or self.approval(db)
        key = next((c["key"] for c in a.conditions or []), self.pick("callback", "factor"))
        if key == "callback":
            body = {"contact": self.pick("Ana Reyes", " J ", "J", "Lee"), "confirmed": self.rng.random() < 0.85}
        else:
            options = [o["key"] for c in a.conditions or [] for o in c.get("options", []) if o["ok"]]
            body = {"factor": self.rng.choice(options) if options and self.rng.random() < 0.8 else self.pick("score", "reserves", "residual", "none")}
        self.call("POST", f"/api/approvals/{a.id}/{key}", body, self.pick(self.people[0], *self.people))

    def edit(self, db):
        rows = [a for a in db.execute(select(Approval).where(Approval.status == "pending").order_by(Approval.id)).scalars() if a.draft]
        a = self.rng.choice(rows) if rows else self.approval(db)
        d, rng = a.draft or {"version": 1, "claims": [{"text": "x", "evidence": []}], "evidence": []}, self.rng
        claims, ids = [{"text": c["text"], "evidence": list(c["evidence"])} for c in d["claims"]], [e["id"] for e in d["evidence"]] + ["E99"]
        for _ in range(rng.randint(1, 3)):
            c = rng.choice(claims)
            c["text"] = self.pick(
                c["text"], c["text"].replace("0", "1", 1), c["text"].replace(".00", ""), c["text"] + " Seen on November 3, 2026 and 2026-10-30.", c["text"] + " Twelve of 3 at 12%.",
                c["text"].replace("customers", "people"), "  ", "It was $9,000.5 on May 12, by C-1030 and T26AB12345678.", "In March 7 three paid 4.5 to INV-3002,", c["text"] + "\u00a0\nabout  $14,820",
                c["text"] + " Nov 3 and 3 November 2025, 41 of 92.", "It moved $3 million, 2k and twenty-five thousand, 42 percent of two hundred and five.",
                c["text"].replace("2026", "2025"), "The TRANSACTION had ４１ parts, ٣ of them for €30 or 1,2,3.", c["text"].replace("$", ""), "A dozen, one hundred, zero, one. 7f3a92b41c08.")
            if ids and rng.random() < 0.5:
                c["evidence"] = rng.sample(ids, rng.randint(0, min(4, len(ids))))
        if rng.random() < 0.3:
            claims.append({"text": rng.choice(claims)["text"], "evidence": rng.sample(ids, min(2, len(ids)))})
        self.call("PUT", f"/api/approvals/{a.id}/draft", {"version": d["version"] if rng.random() < 0.9 else 9, "claims": claims}, self.pick(self.people[0], *self.people))

    def delegate(self, db):
        grants = db.execute(select(AuthorityGrant).order_by(AuthorityGrant.starts_at, AuthorityGrant.user_email, AuthorityGrant.authority)).scalars().all()
        what = self.rng.random()
        if what < 0.55:
            g = self.rng.choice(grants)
            self.call("POST", "/api/authority/delegations", {"grant_id": g.id if self.rng.random() < 0.95 else "none", "to_email": self.rng.choice(self.people),
                      "days": self.pick(1, 2, 5, 10, 11, 0), "limit": self.pick(None, g.limit, g.limit, 20_000, 0, 1e6), "reason": self.pick("Leave", "ok", "   ", "Cover")},
                      g.user_email if self.rng.random() < 0.85 else None)
        elif what < 0.75:
            lent = [g for g in grants if g.parent_id] or grants
            self.call("DELETE", f"/api/authority/delegations/{self.rng.choice(lent).id}")
        else:
            self.call("PUT", "/api/authority/grants", {"user_email": self.rng.choice(self.people), "authority": self.rng.choice([*authority.LABELS, "king"]),
                      "limit": self.pick(None, *AMOUNTS, -1)}, self.pick(self.people[0], "ines.admin@ledgerline.example", "ines.admin@ledgerline.example"))
        self.call("GET", "/api/authority")

    def rule_out(self, db):
        reply = self.call("GET", "/api/networks").json()["networks"]
        self.networks = [n["id"] for n in reply]
        rows = db.execute(select(NetworkExclusion).order_by(NetworkExclusion.created_at)).scalars().all()
        if rows and self.rng.random() < 0.65:
            self.call("DELETE", f"/api/networks/exclusions/{self.rng.choice(rows).id}")
        elif reply:
            n = self.rng.choice(reply)
            self.call("POST", "/api/networks/exclusions", {"ref": self.pick(self.rng.choice(n["links"])["ref"], f"customer:{self.rng.choice(n['members'])['id']}", "device:none", "bad"),
                                                           "reason": self.pick("Family", "no", " Shared office ")})
        self.call("GET", "/api/networks")
        self.call("GET", f"/api/networks/{self.pick(*self.networks, *self.networks, 'NET-0')}/replay")

    def release(self, db):
        rows = db.execute(select(AccountHold).order_by(AccountHold.id)).scalars().all()
        self.call("POST", f"/api/holds/{self.rng.choice(rows).id if rows else 1}/release", {"reason": "Cleared"})
        self.call("GET", "/api/holds")

    def records(self, db):
        """A record behind a waiting approval changes, or a person leaves."""
        a, r = self.approval(db), self.rng.random()
        if r < 0.12:
            u = db.execute(select(User).where(User.email == self.rng.choice(self.people[1:3]))).scalar_one()
            self.change(db, u, active=False)
            self.delegate(db)
            self.sign(db)
            self.change(db, u, active=True)
        elif a.run.workflow == "vendor_payment":
            inv = db.get(Invoice, a.run.subject_id)
            if self.rng.random() < 0.5:
                self.change(db, inv, amount=inv.amount + 1)
            else:
                self.change(db, db.get(Vendor, inv.vendor_id), bank_account_last4=f"{self.rng.randint(0, 9999):04d}", bank_account_changed_at=self.now.date().isoformat())
        elif a.run.workflow == "loan_review":
            self.change(db, db.get(LoanApplication, a.run.subject_id).customer, monthly_debt=float(self.rng.randint(0, 3_000)))
        self.call("POST", f"/api/approvals/{a.id}/decision", {"decision": "approved"})
        self.call("GET", f"/api/cases/{a.run.workflow}/{a.run.subject_id}")

    def policy(self, db):
        rng, version = self.rng, db.execute(select(FraudPolicy.version).order_by(FraudPolicy.version.desc()).limit(1)).scalar_one()
        body = {"review_threshold": self.pick(0.05, 0.1, 0.237, 0.5, 0.8), "block_threshold": self.pick(0.6, 0.8, 0.95, 1), "min_review_amount": self.pick(0, 25, 50, 199.99),
                "assumptions": self.pick({}, {}, {"reviews_per_day": self.pick(0, 1, 15, 5_001), "review_cost": 11.25}, {"false_block_cost": 80, "review_catch_rate": 0.333})}
        what = rng.random()
        if what < 0.3:
            self.call("POST", "/api/fraud/policy/simulate", body)
        elif what < 0.55:
            self.call("POST", "/api/fraud/policy", body | {"note": self.pick("Fewer false blocks", "no", "Queue is full")})
        elif what < 0.9:
            self.call("POST", f"/api/fraud/policy/{version}/decision", {"approve": rng.random() < 0.6})
        else:
            self.call("DELETE", f"/api/fraud/policy/{version}")
        self.call("GET", "/api/fraud/policy")

    def pay(self, db):
        rng = self.rng
        t = rng.choice(db.execute(select(Transaction).where(Transaction.is_fraud).order_by(Transaction.id).limit(60)).scalars().all())
        self.call("POST", "/api/transactions", {
            "account_id": self.pick(t.account_id, t.account_id, "A-1030-CA", "A-0"), "amount": self.pick(12.5, 80, 640.4, 1_290, 4_999.99, 0), "merchant": self.pick("VoltBox Electronics", t.merchant, "FreshCart Market"),
            "category": self.pick("groceries", "electronics", "gift_cards", "crypto", "cash", "other"), "channel": self.pick("online", "atm", "card_present"),
            "country": self.pick("US", "RO", "NG", "us"), "new_device": rng.random() < 0.5} | ({"ts": f"2026-11-05T03:{rng.randint(10, 59)}:{len(self.entries) % 60:02d}{self.pick('Z', '+02:00', '-05:00')}"} if rng.random() < 0.3 else {}))

    def look(self, db):
        q = self.pick("", "&q=c-10", "&q=LA-", "&q=INV-3", "&q=score", "&q= Harbor ", "&q=%25")
        kind = self.pick("", "", *(f"&kind={k}" for k in KINDS))
        path = self.pick(
            f"/api/cases?view={self.pick('open', 'mine', 'done')}&limit={self.pick(5, 40, 300)}{kind}{q}", f"/api/cases?view=mine&limit=300{kind}", "/api/metrics/overview",
            f"/api/audit?limit=60{self.pick('', '&q=approval', '&q=THEO', '&before=700', '&q=_')}", "/api/audit/verify", "/api/authority", "/api/networks", f"/api/networks/{self.pick(*self.networks)}/replay",
            f"/api/customers?limit=100&q={self.pick('', 'an', 'c-10', '_')}", f"/api/customers/C-{self.rng.randint(1000, 1321)}", f"/api/customers/C-{self.rng.randint(1028, 1036)}",
            f"/api/fraud/alerts/{self.rng.choice(db.execute(select(FraudAlert.id)).scalars().all())}", "/api/auth/me", "/api/documents", "/api/workflows/none", "/api/cases/loan_review/none",
            f"/api/workflows/{self.rng.choice(db.execute(select(WorkflowRun.id)).scalars().all())}")
        self.call("GET", path)
        if self.rng.random() < 0.3:
            loan = self.rng.choice(db.execute(select(LoanApplication.id)).scalars().all())
            self.call("POST", f"/api/loans/{loan}/simulate", {"amount": self.pick(None, *LOANS), "term_months": self.pick(None, 12, 30, 36, 60, 90)})

    def wait(self, db):
        self.now += timedelta(milliseconds=self.pick(60_000, 3_600_000, 20 * 3_600_000, 26 * 3_600_000, 3 * 86_400_000) + self.rng.randint(0, 999))
        if self.now.date() > date(2026, 12, 9):  # stay in reach of the seeded data
            self.now = self.now - timedelta(milliseconds=1)
        if self.rng.random() < 0.5:
            self.entries.append({"expire": engine.expire_overdue(), "at": demo_data.ms(self.now)})

    # -------------------------------------------------------- what chance rarely brings together

    def bill(self, db, vendor: str, amount: float, number: str, days_ago: int, po: str | None = None) -> str:
        self.n += 1
        if po is None:
            po = f"PO-9{self.n:03d}"
            self.add(db, "purchase_orders", PurchaseOrder(id=po, vendor_id=vendor, amount=amount, description="Services", goods_received=True),
                     "id", "vendor_id", "amount", "description", "goods_received")
        day = (self.now.date() - timedelta(days=days_ago)).isoformat()
        inv = Invoice(id=f"INV-9{self.n:03d}", vendor_id=vendor, po_id=po, invoice_number=number, amount=amount, invoice_date=day, due_date=day, status="received",
                      raw_text=f"INVOICE\nFrom: {db.get(Vendor, vendor).name}\nInvoice No: {number}\nDate: {day}\nPO Reference: {po}\nAmount Due: ${amount:,.2f}\nTerms: Net 30\n")
        self.add(db, "invoices", inv, "id", "vendor_id", "po_id", "invoice_number", "amount", "invoice_date", "due_date", "raw_text", "status")
        return inv.id

    def case(self, db, kind: str, subject: str, sign: str | None = None):
        maya, theo = self.people[0], self.people[1]
        run_id = self.call("POST", "/api/workflows", {"workflow": kind, "subject_id": subject}, maya).json().get("id")
        self.call("GET", f"/api/cases/{kind}/{subject}", None, maya)
        if run_id is None:
            return None
        found = self.call("GET", f"/api/workflows/{run_id}", None, maya).json()["approvals"]
        if found and sign:
            self.sign_as(db, found[0]["id"], sign, theo)
        return found[0]["id"] if found else None

    def sign_as(self, db, approval_id: str, decision: str, user: str):
        run_id = self.call("POST", f"/api/approvals/{approval_id}/decision", {"decision": decision, "comment": "ok"}, user).json()["run_id"]
        kind, subject = db.execute(select(WorkflowRun.workflow, WorkflowRun.subject_id).where(WorkflowRun.id == run_id)).one()
        self.call("GET", f"/api/workflows/{run_id}")
        self.call("GET", f"/api/cases/{kind}/{subject}")

    def scenes(self, db):
        """Two invoices on one order and two copies of an invoice, both waiting while the other is paid; a
        paid invoice started again; a payment from an account on hold."""
        theo = self.people[1]
        one = self.bill(db, "V-201", 14_000.0, "SC-1", 30)
        two = self.bill(db, "V-201", 14_000.0, "SC-2", 0, db.get(Invoice, one).po_id)
        for a in [self.case(db, "vendor_payment", i) for i in (one, two)]:
            self.sign_as(db, a, "approved", theo)
        late = self.bill(db, "V-207", 12_600.0, "SC-88", 1)
        waiting = self.case(db, "vendor_payment", late)
        self.case(db, "vendor_payment", self.bill(db, "V-207", 9_400.0, "SC0088", 4))
        self.sign_as(db, waiting, "approved", theo)
        for subject in (late, "INV-3006"):
            self.case(db, "vendor_payment", subject)
        self.call("GET", "/api/networks/NET-1201/replay")
        self.case(db, "network_case", "NET-1201", "approved")
        self.call("POST", "/api/transactions", {"account_id": "A-1201-CH", "amount": 12.5, "merchant": "FreshCart Market", "category": "groceries",
                                                "channel": "card_present"}, self.people[0])

    networks = ("NET-1030",)

    def run(self, steps: int):
        acts = [(self.start, 24), (self.bulk, 3), (self.sign, 30), (self.condition, 6), (self.edit, 9), (self.delegate, 9), (self.rule_out, 3), (self.release, 1),
                (self.records, 5), (self.policy, 3), (self.pay, 4), (self.look, 20), (self.wait, 3)]
        with SessionLocal() as db:
            self.scenes(db)
        for _ in range(steps):
            self.now += timedelta(milliseconds=self.rng.randint(1_000, 90_000))
            with SessionLocal() as db:
                self.rng.choices([a for a, _ in acts], [w for _, w in acts])[0](db)


def main() -> None:
    demo_data.seed()
    steps, seed = [int(x) for x in [*sys.argv[1:], "1500", "20261105"][:2]] if len(sys.argv) != 2 else (int(sys.argv[1]), 20261105)
    trace = Trace(seed)
    trace.run(steps)
    OUT.write_bytes(gzip.compress(json.dumps(trace.entries, ensure_ascii=False).encode(), 6, mtime=0))
    seen: dict = {}
    for e in trace.entries:
        if "path" in e:
            seen[e["status"]] = seen.get(e["status"], 0) + 1
    print(f"{len(trace.entries)} entries, replies {dict(sorted(seen.items()))}", file=sys.stderr)


if __name__ == "__main__":
    main()
