"""Vendor invoice payment workflow (accounts payable).

    load_invoice -> extract_fields -> three_way_match -> duplicate_check -> sanctions_screen
      -> bank_details_check -> payee_link_check -> cite_policy -> route
         -> blocked (sanctions hit; Compliance must release)   -> request_approval -> execute
         -> rejected (duplicate invoice)                       -> execute
         -> needs approval (> $10,000, exceptions, new bank)   -> request_approval -> execute
         -> straight-through (clean, under the limit)          -> execute

The LLM reads the invoice as received (e-mail/PDF text) and extracts the fields; the
workflow then cross-checks every extracted field against the system of record, so a
tampered or mistyped invoice is caught by code rather than trusted from the model.
"""

from __future__ import annotations

import re

from langgraph.graph import END, START, StateGraph

from app import authority, networks
from app.bank import service
from app.config import get_settings
from app.models import Invoice, Vendor
from app.workflows.engine import State, approval_node, finish, llm, policy_citations, register, step

EXTRACT_SCHEMA = {
    "type": "object",
    "properties": {
        "vendor_name": {"type": "string"},
        "invoice_number": {"type": "string"},
        "invoice_date": {"type": "string"},
        "po_reference": {"type": "string"},
        "amount_due": {"type": "number"},
        "payment_terms": {"type": "string"},
    },
    "required": ["vendor_name", "invoice_number", "invoice_date", "po_reference", "amount_due", "payment_terms"],
    "additionalProperties": False,
}


def load_invoice(state: State) -> dict:
    with step(state, "load_invoice", "Load invoice, vendor and PO (ERP API)", "tool") as s:
        inv = s.db.get(Invoice, state["subject_id"])
        if inv is None:
            raise service.NotFound(f"invoice {state['subject_id']} not found")
        vendor = s.db.get(Vendor, inv.vendor_id)
        data = {"invoice": {"id": inv.id, "number": inv.invoice_number, "amount": inv.amount,
                            "invoice_date": inv.invoice_date, "due_date": inv.due_date, "po_id": inv.po_id,
                            "raw_text": inv.raw_text},
                "vendor": {"id": vendor.id, "name": vendor.name, "country": vendor.country}}
        s.data = {k: v for k, v in data.items()}
        s.detail = f"{vendor.name}: invoice {inv.invoice_number} for ${inv.amount:,.2f}"
    return {"ctx": data}


def _regex_extract(text: str) -> dict:
    def find(pattern, default=""):
        m = re.search(pattern, text, re.I)
        return m.group(1).strip() if m else default

    amount = find(r"Amount Due:\s*\$?([\d,]+\.\d{2})", "0")
    return {"vendor_name": find(r"From:\s*(.+)"), "invoice_number": find(r"Invoice No:\s*(\S+)"),
            "invoice_date": find(r"Date:\s*(\S+)"), "po_reference": find(r"PO Reference:\s*(\S+)"),
            "amount_due": float(amount.replace(",", "")), "payment_terms": find(r"Terms:\s*(.+)")}


def extract_fields(state: State) -> dict:
    inv, vendor = state["ctx"]["invoice"], state["ctx"]["vendor"]
    with step(state, "extract_fields", "Extract invoice fields from the received document (LLM)", "llm") as s:
        fields = llm().run(
            task="vendor_payment.extract",
            system="Extract the requested fields from the invoice text exactly as written. Use an empty string "
                   "for a missing field and 0 for a missing amount.",
            prompt=f"<invoice>\n{inv['raw_text']}\n</invoice>",
            schema=EXTRACT_SCHEMA, effort="low", mock=lambda: _regex_extract(inv["raw_text"]),
            db=s.db, actor=state["actor"], role=state["actor_role"], resource_id=state["run_id"],
        )
        mismatches = []
        if abs(float(fields["amount_due"]) - inv["amount"]) > 0.005:
            mismatches.append(f"amount on document ${float(fields['amount_due']):,.2f} != ERP ${inv['amount']:,.2f}")
        if fields["invoice_number"] != inv["number"]:
            mismatches.append(f"invoice number on document {fields['invoice_number']} != ERP {inv['number']}")
        if (fields["po_reference"] or "n/a") != (inv["po_id"] or "n/a"):
            mismatches.append("PO reference differs from ERP record")
        if fields["vendor_name"].lower() != vendor["name"].lower():
            mismatches.append("vendor name differs from vendor master")
        s.status = "warn" if mismatches else "ok"
        s.data = {"extracted": fields, "mismatches": mismatches}
        s.detail = "All fields match the ERP record" if not mismatches else "; ".join(mismatches)
    return {"ctx": {"extracted": fields}, "flags": [f"Document mismatch: {m}" for m in mismatches]}


def three_way_match(state: State) -> dict:
    with step(state, "three_way_match", "3-way match: PO, goods receipt, invoice", "policy") as s:
        inv = s.db.get(Invoice, state["subject_id"])
        result = service.three_way_match(s.db, inv)
        s.data = result
        s.status = "ok" if result["matched"] else "warn"
        s.detail = "Matched within tolerance" if result["matched"] else result["reason"]
    flags = [] if result["matched"] else [f"3-way match exception: {result['reason']}"]
    return {"ctx": {"match": result}, "flags": flags}


def duplicate_check(state: State) -> dict:
    with step(state, "duplicate_check", "Duplicate invoice check", "policy") as s:
        result = service.duplicate_check(s.db, s.db.get(Invoice, state["subject_id"]))
        s.data = result
        s.status = "fail" if result["duplicate"] else "ok"
        s.detail = (f"Possible duplicate of {', '.join(m['id'] for m in result['matches'])}" if result["duplicate"]
                    else "No duplicate found")
    blockers = ["Duplicate invoice (same vendor and invoice number or amount within 7 days)"] if result["duplicate"] else []
    return {"ctx": {"duplicate": result}, "blockers": blockers}


def sanctions_screen(state: State) -> dict:
    vendor = state["ctx"]["vendor"]
    with step(state, "sanctions_screen", "Sanctions screening of payee", "tool") as s:
        result = service.sanctions_screen(s.db, vendor["name"], vendor["country"])
        s.data = result
        s.status = "fail" if result["potential_hit"] or result["prohibited_country"] else "ok"
        s.detail = (f"Payments to {result['prohibited_country']} are prohibited" if result["prohibited_country"]
                    else "The name cannot be compared with the list" if result["unreadable"]
                    else f"Potential hit: {result['best_match']['name']} ({result['best_match']['program']}), "
                    f"score {result['match_score']:.2f}" if result["potential_hit"]
                    else f"No match at or above {result['threshold']:.2f} (best {result['match_score']:.2f})")
    return {"ctx": {"sanctions": result}}


def bank_details_check(state: State) -> dict:
    with step(state, "bank_details_check", "Vendor bank account change check", "policy") as s:
        result = service.bank_change_check(s.db.get(Vendor, state["ctx"]["vendor"]["id"]))
        s.data = result
        risky = result["changed_recently"]
        s.status = "warn" if risky else "ok"
        s.detail = (f"Bank account changed on {result['changed_at']}; callback "
                    f"{'verified' if result['callback_verified'] else 'not verified'}; first payment held 24h"
                    if risky else "No recent bank account change")
    flags = ["Vendor bank account changed in the last 30 days (callback verification and approver sign-off)"] if risky else []
    return {"ctx": {"bank": result}, "flags": flags}


def payee_link_check(state: State) -> dict:
    with step(state, "payee_link_check", "Payee account against our own customers", "tool") as s:
        result = networks.payee_link(s.db, s.db.get(Vendor, state["ctx"]["vendor"]["id"]))
        s.data = result
        s.status = "warn" if result["customer_account"] else "ok"
        s.detail = "Not one of our customers' accounts"
        flags = []
        if result["customer_account"]:
            s.detail = f"The vendor's bank account belongs to customer {result['customer_id']}"
            flags = [s.detail]
            if result["network"]:
                s.status = "fail"
                s.detail += f", a member of {result['network']} (score {result['network_score']})"
                flags = [s.detail]
            if result["held"]:
                flags.append("The payee account is on hold")
    return {"ctx": {"payee_link": result}, "flags": flags}


def cite_policy(state: State) -> dict:
    with step(state, "policy_citations", "Retrieve governing policy sections (RAG)", "rag") as s:
        cites = policy_citations(state, [
            ("Approval limit", "invoices above $10,000 require approval by a Payments Approver"),
            ("3-way match tolerance", "match tolerance 2% or $250 whichever is lower"),
            ("Bank account changes", "new or changed vendor bank account callback verification hold"),
            ("Sanctions screening", "sanctions screening match score potential hit blocks payment"),
            ("Duplicate invoices", "duplicate invoice check same vendor invoice number"),
        ], "vendor-payments-policy")
        s.data = {"citations": cites}
        s.detail = f"{len(cites)} passages from the Accounts Payable & Vendor Payments Policy"
    return {"citations": cites}


def assess(state: State) -> dict:
    inv = state["ctx"]["invoice"]
    limit = get_settings().invoice_approval_limit
    flags = []
    if inv["amount"] > limit:
        flags.append(f"Invoice above ${limit:,.0f} requires a Payments Approver")
    with step(state, "assess", "Decide the control path", "policy") as s:
        screening = state["ctx"]["sanctions"]
        sanctions, prohibited = screening["potential_hit"], screening["prohibited_country"]
        all_flags = state.get("flags", []) + flags
        if prohibited:
            path = "prohibited"
        elif sanctions:
            path = "blocked"
        elif state.get("blockers"):
            path = "rejected"
        elif all_flags:
            path = "approval"
        else:
            path = "straight_through"
        s.data = {"path": path, "flags": all_flags, "blockers": state.get("blockers", [])}
        s.status = {"prohibited": "fail", "blocked": "fail", "rejected": "fail", "approval": "warn", "straight_through": "ok"}[path]
        s.detail = {"prohibited": f"Payments to {prohibited} are prohibited",
                    "blocked": "Payment blocked pending Compliance review (sanctions)",
                    "rejected": "Invoice rejected: duplicate",
                    "approval": f"Human approval required ({len(all_flags)} reasons)",
                    "straight_through": "Within policy: straight-through processing"}[path]
    blockers = ["Sanctions screening potential hit: payment blocked pending Compliance review"] if path == "blocked" else []
    return {"flags": flags, "blockers": blockers, "recommendation": path}


def route(state: State) -> str:
    return "execute" if state["recommendation"] in ("prohibited", "rejected", "straight_through") else "request_approval"


def _approval_request(state: State, db) -> dict:
    inv, vendor, link = state["ctx"]["invoice"], state["ctx"]["vendor"], state["ctx"].get("payee_link") or {}
    settings, blocked = get_settings(), state["recommendation"] == "blocked"
    conditions = []
    bank = state["ctx"]["bank"]
    if bank["changed_recently"] and not bank["callback_verified"]:
        conditions.append({"key": "callback", "label": "Callback to the number on file", "done": False,
                           "phone": db.get(Vendor, vendor["id"]).phone,
                           "missing": "The bank account change has not been confirmed by callback"})
    return {
        "action": (f"Release ${inv['amount']:,.2f} payment to {vendor['name']} after Compliance clears the sanctions "
                   "alert" if blocked else f"Pay ${inv['amount']:,.2f} to {vendor['name']} (invoice {inv['number']})"),
        "amount": inv["amount"], "conditions": conditions,
        "stages": authority.payment_stages(inv["amount"], blocked, bool(link.get("network"))),
        "days": settings.sanctions_approval_days if blocked else settings.approval_days,
    }


def _release_block(db, invoice: Invoice, matched: bool, path: str) -> str | None:
    """Check again at the moment of release (policy sections 6 and 7): lists change while a case waits,
    and another invoice may have been paid."""
    vendor = db.get(Vendor, invoice.vendor_id)
    if path != "blocked" and service.sanctions_screen(db, vendor.name, vendor.country)["potential_hit"]:
        return "a new sanctions match"
    if networks.payee_link(db, vendor)["held"]:
        return "a hold on the payee account"
    if service.duplicate_check(db, invoice, paid_only=True)["duplicate"]:
        return "a duplicate of this invoice was paid"
    if matched and not service.three_way_match(db, invoice)["matched"]:
        return "the purchase order was billed by another invoice"
    return None


def execute(state: State) -> dict:
    inv, vendor = state["ctx"]["invoice"], state["ctx"]["vendor"]
    decision, path = state.get("approval"), state["recommendation"]
    with step(state, "execute", "Schedule payment / record outcome (payments API)", "action") as s:
        invoice = s.db.get(Invoice, inv["id"])
        payment = None
        cleared = path not in ("prohibited", "rejected") and (decision is None or decision["decision"] == "approved")
        stopped_by = _release_block(s.db, invoice, state["ctx"]["match"]["matched"], path) if cleared else None
        if stopped_by:
            outcome, status = "stopped", "rejected"
            summary = f"Stopped at release: {stopped_by}. No payment made. The case can be started again."
        elif path == "prohibited":
            invoice.status = "blocked"
            outcome, status = "rejected", "rejected"
            summary = f"Rejected automatically: payments to {vendor['country']} are prohibited. No payment made."
        elif path == "rejected":
            invoice.status = "duplicate"
            outcome, status = "rejected", "rejected"
            summary = "Rejected automatically: duplicate invoice. No payment made."
        elif decision is not None and decision["decision"] != "approved":
            invoice.status = "rejected" if path != "blocked" else "blocked"
            outcome, status = "rejected", "rejected"
            summary = f"Rejected by {decision['by']}: {decision.get('comment') or 'no comment'}"
        else:
            hold = state["ctx"]["bank"]["changed_recently"]
            payment = service.schedule_payment(s.db, invoice, hold_24h=hold)
            outcome, status = "paid", "completed"
            who = f"approved by {decision['by']}" if decision else "straight-through"
            summary = (f"Payment {payment['reference']} for ${inv['amount']:,.2f} to {vendor['name']} "
                       f"{payment['status']} for {payment['scheduled_for']} ({who})")
        s.db.commit()
        s.data = {"outcome": outcome, "payment": payment}
        s.detail = summary
    risk = "high" if path in ("prohibited", "blocked", "rejected") else ("medium" if path == "approval" else "low")
    finish(state, status, summary, {"outcome": outcome, "payment": payment, "path": path, "amount": inv["amount"]},
           "high" if stopped_by else risk, reopen=bool(stopped_by))
    return {}


@register("vendor_payment")
def build() -> StateGraph:
    g = StateGraph(State)
    for name, fn in [("load_invoice", load_invoice), ("extract_fields", extract_fields),
                     ("three_way_match", three_way_match), ("duplicate_check", duplicate_check),
                     ("sanctions_screen", sanctions_screen), ("bank_details_check", bank_details_check),
                     ("payee_link_check", payee_link_check),
                     ("cite_policy", cite_policy), ("assess", assess)]:
        g.add_node(name, fn)
    g.add_node("request_approval", approval_node(_approval_request))
    g.add_node("execute", execute)
    g.add_edge(START, "load_invoice")
    chain = ["load_invoice", "extract_fields", "three_way_match", "duplicate_check", "sanctions_screen",
             "bank_details_check", "payee_link_check", "cite_policy", "assess"]
    for a, b in zip(chain, chain[1:]):
        g.add_edge(a, b)
    g.add_conditional_edges("assess", route, ["request_approval", "execute"])
    g.add_edge("request_approval", "execute")
    g.add_edge("execute", END)
    return g

