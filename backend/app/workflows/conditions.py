"""Facts a person has to establish before an approval can be signed, and edits to a narrative.

The server decides what counts: the callback goes to the number in the vendor master, and a
compensating factor can only be selected if the bank's records support it.
"""

from __future__ import annotations

from sqlalchemy.orm import Session

from app import clock, evidence
from app.models import Approval
from app.security.auth import Principal
from app.workflows.engine import ApprovalError, update_approval


def _replace(approval: Approval, key: str, **fields) -> dict:
    """Return the updated condition; JSON columns need a new list to be saved."""
    if not any(c["key"] == key for c in approval.conditions or []):
        raise ApprovalError(404, "This approval has no such condition")
    approval.conditions = [c | fields if c["key"] == key else c for c in approval.conditions]
    return next(c for c in approval.conditions if c["key"] == key)


def record_callback(db: Session, approval_id: str, user: Principal, contact: str, confirmed: bool,
                    ip: str | None = None) -> Approval:
    def change(approval: Approval) -> dict:
        c = _replace(approval, "callback", done=confirmed, by=user.email, contact=contact, confirmed=confirmed,
                     at=clock.now().isoformat(),
                     missing=None if confirmed else "The vendor did not confirm the new bank account")
        return {"phone": c["phone"], "contact": contact, "confirmed": confirmed}

    return update_approval(db, approval_id, user, "approval.callback_recorded", change, ip)


def set_factor(db: Session, approval_id: str, user: Principal, factor: str, ip: str | None = None) -> Approval:
    def change(approval: Approval) -> dict:
        current = next((c for c in approval.conditions or [] if c["key"] == "factor"), {"options": []})
        option = next((o for o in current["options"] if o["key"] == factor), None)
        if option is None or not option["ok"]:
            raise ApprovalError(422, "The records do not support this factor")
        _replace(approval, "factor", done=True, value=factor, selected_by=user.email, at=clock.now().isoformat())
        return {"factor": factor, "detail": option["detail"]}

    return update_approval(db, approval_id, user, "approval.factor_selected", change, ip)


def edit_draft(db: Session, approval_id: str, user: Principal, version: int, claims: list[dict],
               ip: str | None = None) -> Approval:
    def change(approval: Approval) -> dict:
        draft = approval.draft
        if not draft or not draft.get("editable"):
            raise ApprovalError(409, "This text cannot be edited")
        if draft["version"] != version:
            raise ApprovalError(409, "Someone else edited this text. Reload to see their version.")
        if not any(c["text"].strip() for c in claims):
            raise ApprovalError(422, "The narrative cannot be empty")
        editors = list(dict.fromkeys([*draft["edited_by"], user.email]))
        approval.draft = draft | evidence.draft([c for c in claims if c["text"].strip()], draft["evidence"], version + 1,
                                                editors)
        return {"version": version + 1, "claims": len(approval.draft["claims"]),
                "unsupported": approval.draft["unsupported"]}

    return update_approval(db, approval_id, user, "approval.narrative_edited", change, ip)
