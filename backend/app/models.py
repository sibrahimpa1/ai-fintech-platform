"""Database models.

Three groups of tables:
- the platform itself: users, documents/chunks, workflow runs, approvals, audit log;
- a synthetic "core banking" system the agents call as tools: customers, accounts,
  transactions, vendors, purchase orders, invoices, payments, loan applications;
- ML outputs: fraud alerts with per-feature explanations.
"""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import (
    JSON,
    Boolean,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app import clock
from app.db import Base, EmbeddingVector


def utcnow() -> datetime:
    return clock.now()


set_clock = clock.freeze


def new_id() -> str:
    return uuid.uuid4().hex[:12]


# ---------------------------------------------------------------- platform


class PlatformMeta(Base):
    """Small key/value facts about this database (demo clock epoch, audit anchor)."""

    __tablename__ = "platform_meta"

    key: Mapped[str] = mapped_column(String(60), primary_key=True)
    value: Mapped[dict] = mapped_column(JSON, default=dict)


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(primary_key=True)
    email: Mapped[str] = mapped_column(String(200), unique=True, index=True)
    name: Mapped[str] = mapped_column(String(120))
    role: Mapped[str] = mapped_column(String(20))  # analyst | approver | admin | auditor
    password_hash: Mapped[str | None] = mapped_column(String(300))
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class Document(Base):
    __tablename__ = "documents"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    title: Mapped[str] = mapped_column(String(300))
    doc_type: Mapped[str] = mapped_column(String(40))
    owner: Mapped[str | None] = mapped_column(String(120))
    version: Mapped[str | None] = mapped_column(String(20))
    effective_date: Mapped[str | None] = mapped_column(String(20))
    source_type: Mapped[str] = mapped_column(String(10))  # md | pdf
    filename: Mapped[str] = mapped_column(String(300))
    sha256: Mapped[str] = mapped_column(String(64))
    pages: Mapped[int] = mapped_column(Integer, default=1)
    classification: Mapped[str] = mapped_column(String(20), default="Internal")
    uploaded_by: Mapped[str] = mapped_column(String(200), default="system")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)

    chunks: Mapped[list[Chunk]] = relationship(
        back_populates="document", cascade="all, delete-orphan", order_by="Chunk.ord"
    )


class Chunk(Base):
    __tablename__ = "chunks"

    id: Mapped[str] = mapped_column(String(80), primary_key=True)
    document_id: Mapped[str] = mapped_column(ForeignKey("documents.id", ondelete="CASCADE"), index=True)
    ord: Mapped[int] = mapped_column(Integer)
    section: Mapped[str] = mapped_column(String(300))
    page: Mapped[int | None] = mapped_column(Integer)
    text: Mapped[str] = mapped_column(Text)
    embedding: Mapped[list[float] | None] = mapped_column(EmbeddingVector())

    document: Mapped[Document] = relationship(back_populates="chunks")


class AnswerRecord(Base):
    """Every grounded answer the assistant gives, kept for review."""

    __tablename__ = "answers"

    id: Mapped[str] = mapped_column(String(12), primary_key=True, default=new_id)
    question: Mapped[str] = mapped_column(Text)
    answer: Mapped[str] = mapped_column(Text)
    citations: Mapped[list] = mapped_column(JSON, default=list)
    grounded: Mapped[bool] = mapped_column(Boolean, default=True)
    support_score: Mapped[float] = mapped_column(Float, default=0.0)
    refused: Mapped[bool] = mapped_column(Boolean, default=False)
    provider: Mapped[str] = mapped_column(String(20))
    latency_ms: Mapped[int] = mapped_column(Integer, default=0)
    asked_by: Mapped[str] = mapped_column(String(200))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, index=True)


class WorkflowRun(Base):
    __tablename__ = "workflow_runs"

    id: Mapped[str] = mapped_column(String(12), primary_key=True, default=new_id)
    workflow: Mapped[str] = mapped_column(String(40), index=True)  # loan_review | vendor_payment | aml_triage
    subject_id: Mapped[str] = mapped_column(String(40))
    title: Mapped[str] = mapped_column(String(300))
    status: Mapped[str] = mapped_column(String(30), index=True)
    risk_level: Mapped[str] = mapped_column(String(10), default="low")
    summary: Mapped[str | None] = mapped_column(Text)
    result: Mapped[dict] = mapped_column(JSON, default=dict)
    provider: Mapped[str] = mapped_column(String(20), default="mock")
    created_by: Mapped[str] = mapped_column(String(200))
    created_role: Mapped[str | None] = mapped_column(String(20))
    # "workflow:subject" while this run owns the case, NULL once the case may be started again.
    # The unique index is what makes "one live run per case" hold under concurrent requests.
    case_key: Mapped[str | None] = mapped_column(String(90), unique=True)
    # Worker lease: a run nobody is renewing is picked up again by the recovery loop.
    lease_token: Mapped[str | None] = mapped_column(String(32))
    lease_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    attempts: Mapped[int | None] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, index=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)

    steps: Mapped[list[WorkflowStep]] = relationship(
        back_populates="run", cascade="all, delete-orphan", order_by="WorkflowStep.ord"
    )
    approvals: Mapped[list[Approval]] = relationship(
        back_populates="run", cascade="all, delete-orphan", order_by="Approval.requested_at"
    )


class WorkflowStep(Base):
    __tablename__ = "workflow_steps"

    id: Mapped[int] = mapped_column(primary_key=True)
    run_id: Mapped[str] = mapped_column(ForeignKey("workflow_runs.id", ondelete="CASCADE"), index=True)
    ord: Mapped[int] = mapped_column(Integer)
    node: Mapped[str] = mapped_column(String(60))
    label: Mapped[str] = mapped_column(String(200))
    kind: Mapped[str] = mapped_column(String(20))  # tool | rag | llm | policy | approval | action
    status: Mapped[str] = mapped_column(String(20), default="ok")  # ok | warn | fail | waiting
    detail: Mapped[str | None] = mapped_column(Text)
    data: Mapped[dict] = mapped_column(JSON, default=dict)
    duration_ms: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)

    run: Mapped[WorkflowRun] = relationship(back_populates="steps")


class Approval(Base):
    __tablename__ = "approvals"

    id: Mapped[str] = mapped_column(String(12), primary_key=True, default=new_id)
    run_id: Mapped[str] = mapped_column(ForeignKey("workflow_runs.id", ondelete="CASCADE"), index=True)
    action: Mapped[str] = mapped_column(String(200))  # what will happen if approved
    reasons: Mapped[list] = mapped_column(JSON, default=list)
    required_role: Mapped[str] = mapped_column(String(20), default="approver")
    amount: Mapped[float | None] = mapped_column(Float)
    status: Mapped[str] = mapped_column(String(20), default="pending", index=True)
    # Signatures needed, in order: [{"authority": "payments_approver"}, ...] (app/authority.py)
    stages: Mapped[list | None] = mapped_column(JSON, default=list)
    # Facts a person has to establish before this may be approved (app/workflows/conditions.py)
    conditions: Mapped[list | None] = mapped_column(JSON, default=list)
    # The document being signed, when there is one: {"version": 2, "claims": [...], ...}
    draft: Mapped[dict | None] = mapped_column(JSON)
    # Hash of the records the approval was requested on; a change voids the request.
    fingerprint: Mapped[str | None] = mapped_column(String(64))
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), index=True)
    requested_by: Mapped[str] = mapped_column(String(200))
    requested_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    decided_by: Mapped[str | None] = mapped_column(String(200))
    decided_role: Mapped[str | None] = mapped_column(String(20))
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    comment: Mapped[str | None] = mapped_column(Text)

    run: Mapped[WorkflowRun] = relationship(back_populates="approvals")
    signatures: Mapped[list[Signature]] = relationship(
        back_populates="approval", cascade="all, delete-orphan", order_by="Signature.stage"
    )


class Signature(Base):
    """One person's decision on one stage of an approval."""

    __tablename__ = "signatures"
    __table_args__ = (UniqueConstraint("approval_id", "stage"), UniqueConstraint("approval_id", "signer"))

    id: Mapped[int] = mapped_column(primary_key=True)
    approval_id: Mapped[str] = mapped_column(ForeignKey("approvals.id", ondelete="CASCADE"), index=True)
    stage: Mapped[int] = mapped_column(Integer)
    authority: Mapped[str] = mapped_column(String(40))
    signer: Mapped[str] = mapped_column(String(200))
    acting_for: Mapped[str | None] = mapped_column(String(200))  # the delegator, if signed under a delegation
    decision: Mapped[str] = mapped_column(String(20))
    comment: Mapped[str | None] = mapped_column(Text)
    draft_version: Mapped[int | None] = mapped_column(Integer)
    signed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)

    approval: Mapped[Approval] = relationship(back_populates="signatures")


class AuthorityGrant(Base):
    """What a person may sign, and up to which amount. A delegation is a grant with a parent."""

    __tablename__ = "authority_grants"

    id: Mapped[str] = mapped_column(String(12), primary_key=True, default=new_id)
    user_email: Mapped[str] = mapped_column(String(200), index=True)
    authority: Mapped[str] = mapped_column(String(40))
    limit: Mapped[float | None] = mapped_column("limit_amount", Float)  # None: no amount limit
    parent_id: Mapped[str | None] = mapped_column(ForeignKey("authority_grants.id"))
    reason: Mapped[str | None] = mapped_column(String(300))
    starts_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_by: Mapped[str] = mapped_column(String(200), default="system")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class AuditEvent(Base):
    """Append-only, hash-chained audit log: hash = sha256(prev_hash + canonical event).

    `v` is the canonical form that was hashed. Version 1 left out the IP address."""

    __tablename__ = "audit_events"

    seq: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=False)
    ts: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, index=True)
    actor: Mapped[str] = mapped_column(String(200), index=True)
    role: Mapped[str] = mapped_column(String(20))
    action: Mapped[str] = mapped_column(String(60), index=True)
    resource_type: Mapped[str] = mapped_column(String(40))
    resource_id: Mapped[str | None] = mapped_column(String(80))
    outcome: Mapped[str] = mapped_column(String(20), default="success")
    details: Mapped[dict] = mapped_column(JSON, default=dict)
    ip: Mapped[str | None] = mapped_column(String(64))
    prev_hash: Mapped[str] = mapped_column(String(64))
    hash: Mapped[str] = mapped_column(String(64), unique=True)
    v: Mapped[int | None] = mapped_column(Integer, default=2)


# ------------------------------------------------------- core banking (synthetic)


class Customer(Base):
    __tablename__ = "customers"

    id: Mapped[str] = mapped_column(String(12), primary_key=True)
    name: Mapped[str] = mapped_column(String(120))
    email: Mapped[str] = mapped_column(String(200))
    phone: Mapped[str] = mapped_column(String(30))
    dob: Mapped[str] = mapped_column(String(10))
    ssn_encrypted: Mapped[str] = mapped_column(Text)  # Restricted: field-level encrypted
    ssn_last4: Mapped[str] = mapped_column(String(4))
    address: Mapped[str] = mapped_column(String(300))
    state: Mapped[str] = mapped_column(String(2))
    credit_score: Mapped[int] = mapped_column(Integer)
    annual_income: Mapped[float] = mapped_column(Float)
    monthly_debt: Mapped[float] = mapped_column(Float)
    employment_months: Mapped[int] = mapped_column(Integer)
    employer: Mapped[str] = mapped_column(String(120))
    risk_rating: Mapped[str] = mapped_column(String(10), default="low")
    pep: Mapped[bool] = mapped_column(Boolean, default=False)
    customer_since: Mapped[str] = mapped_column(String(10))

    accounts: Mapped[list[Account]] = relationship(back_populates="customer")


class Account(Base):
    __tablename__ = "accounts"

    id: Mapped[str] = mapped_column(String(14), primary_key=True)
    customer_id: Mapped[str] = mapped_column(ForeignKey("customers.id"), index=True)
    kind: Mapped[str] = mapped_column(String(20))  # checking | savings | card | loan
    number_encrypted: Mapped[str] = mapped_column(Text)
    number_last4: Mapped[str] = mapped_column(String(4))
    balance: Mapped[float] = mapped_column(Float)
    opened_at: Mapped[str] = mapped_column(String(10))
    status: Mapped[str] = mapped_column(String(20), default="open")
    # Keyed hash of the account number: finds the same account elsewhere without decrypting it.
    number_token: Mapped[str | None] = mapped_column(String(64), index=True)

    customer: Mapped[Customer] = relationship(back_populates="accounts")


class AccountHold(Base):
    """Stops money leaving to or from an account while a filing is being worked."""

    __tablename__ = "account_holds"
    __table_args__ = (UniqueConstraint("account_id", "run_id"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    account_id: Mapped[str] = mapped_column(ForeignKey("accounts.id"), index=True)
    run_id: Mapped[str] = mapped_column(String(12))
    reason: Mapped[str] = mapped_column(String(300))
    placed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    released_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    released_by: Mapped[str | None] = mapped_column(String(200))


class Device(Base):
    __tablename__ = "devices"

    id: Mapped[str] = mapped_column(String(12), primary_key=True)
    label: Mapped[str] = mapped_column(String(80))


class DeviceLogin(Base):
    __tablename__ = "device_logins"

    device_id: Mapped[str] = mapped_column(ForeignKey("devices.id"), primary_key=True)
    customer_id: Mapped[str] = mapped_column(ForeignKey("customers.id"), primary_key=True)
    logins: Mapped[int] = mapped_column(Integer)
    first_seen: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    last_seen: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class Transfer(Base):
    """Money moved between two customers of this bank."""

    __tablename__ = "transfers"

    id: Mapped[str] = mapped_column(String(12), primary_key=True)
    ts: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
    from_account: Mapped[str] = mapped_column(ForeignKey("accounts.id"))
    to_account: Mapped[str] = mapped_column(ForeignKey("accounts.id"))
    from_customer: Mapped[str] = mapped_column(String(12), index=True)
    to_customer: Mapped[str] = mapped_column(String(12), index=True)
    amount: Mapped[float] = mapped_column(Float)


class NetworkExclusion(Base):
    """An analyst's judgement that a link is innocent (a family laptop, a shared flat)."""

    __tablename__ = "network_exclusions"

    id: Mapped[str] = mapped_column(String(12), primary_key=True, default=new_id)
    ref: Mapped[str] = mapped_column(String(80), index=True)  # device:D-101 | address:<hash> | phone:<hash> | customer:C-1
    label: Mapped[str] = mapped_column(String(200))
    reason: Mapped[str] = mapped_column(String(300))
    created_by: Mapped[str] = mapped_column(String(200))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    removed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    removed_by: Mapped[str | None] = mapped_column(String(200))


class Transaction(Base):
    __tablename__ = "transactions"

    id: Mapped[str] = mapped_column(String(14), primary_key=True)
    account_id: Mapped[str] = mapped_column(ForeignKey("accounts.id"), index=True)
    customer_id: Mapped[str] = mapped_column(String(12), index=True)
    ts: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
    amount: Mapped[float] = mapped_column(Float)  # positive = debit/spend, negative = credit
    direction: Mapped[str] = mapped_column(String(6))  # debit | credit
    merchant: Mapped[str] = mapped_column(String(120))
    category: Mapped[str] = mapped_column(String(40))
    channel: Mapped[str] = mapped_column(String(20))  # card_present | online | atm | ach | wire | cash
    country: Mapped[str] = mapped_column(String(2))
    new_device: Mapped[bool] = mapped_column(Boolean, default=False)
    nsf: Mapped[bool] = mapped_column(Boolean, default=False)
    is_fraud: Mapped[bool] = mapped_column(Boolean, default=False)  # synthetic ground truth label
    fraud_score: Mapped[float | None] = mapped_column(Float)
    idempotency_key: Mapped[str | None] = mapped_column(String(80), unique=True)


class FraudAlert(Base):
    __tablename__ = "fraud_alerts"

    id: Mapped[str] = mapped_column(String(12), primary_key=True, default=new_id)
    transaction_id: Mapped[str] = mapped_column(ForeignKey("transactions.id"), unique=True)
    customer_id: Mapped[str] = mapped_column(String(12), index=True)
    score: Mapped[float] = mapped_column(Float)
    contributions: Mapped[list] = mapped_column(JSON, default=list)
    status: Mapped[str] = mapped_column(String(20), default="open", index=True)
    workflow_run_id: Mapped[str | None] = mapped_column(String(12))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)

    transaction: Mapped[Transaction] = relationship()


class FraudPolicy(Base):
    """A versioned set of decision thresholds. Exactly one version is active."""

    __tablename__ = "fraud_policies"

    version: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=False)
    status: Mapped[str] = mapped_column(String(20), default="proposed", index=True)  # proposed | active | retired | rejected
    review_threshold: Mapped[float] = mapped_column(Float)
    block_threshold: Mapped[float] = mapped_column(Float)
    min_review_amount: Mapped[float] = mapped_column(Float, default=0)
    assumptions: Mapped[dict] = mapped_column(JSON, default=dict)
    simulation: Mapped[dict] = mapped_column(JSON, default=dict)
    note: Mapped[str | None] = mapped_column(String(300))
    proposed_by: Mapped[str] = mapped_column(String(200))
    proposed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    activated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class LoanApplication(Base):
    __tablename__ = "loan_applications"

    id: Mapped[str] = mapped_column(String(12), primary_key=True)
    customer_id: Mapped[str] = mapped_column(ForeignKey("customers.id"), index=True)
    amount: Mapped[float] = mapped_column(Float)
    term_months: Mapped[int] = mapped_column(Integer)
    purpose: Mapped[str] = mapped_column(String(120))
    status: Mapped[str] = mapped_column(String(20), default="submitted")
    submitted_at: Mapped[str] = mapped_column(String(10))

    customer: Mapped[Customer] = relationship()


class Vendor(Base):
    __tablename__ = "vendors"

    id: Mapped[str] = mapped_column(String(12), primary_key=True)
    name: Mapped[str] = mapped_column(String(160))
    country: Mapped[str] = mapped_column(String(2))
    phone: Mapped[str] = mapped_column(String(30))
    bank_account_last4: Mapped[str] = mapped_column(String(4))
    bank_account_changed_at: Mapped[str | None] = mapped_column(String(10))
    callback_verified: Mapped[bool] = mapped_column(Boolean, default=True)
    bank_token: Mapped[str | None] = mapped_column(String(64), index=True)


class PurchaseOrder(Base):
    __tablename__ = "purchase_orders"

    id: Mapped[str] = mapped_column(String(12), primary_key=True)
    vendor_id: Mapped[str] = mapped_column(ForeignKey("vendors.id"), index=True)
    amount: Mapped[float] = mapped_column(Float)
    description: Mapped[str] = mapped_column(String(300))
    goods_received: Mapped[bool] = mapped_column(Boolean, default=True)


class Invoice(Base):
    __tablename__ = "invoices"
    __table_args__ = (UniqueConstraint("vendor_id", "invoice_number", "id"),)

    id: Mapped[str] = mapped_column(String(12), primary_key=True)
    vendor_id: Mapped[str] = mapped_column(ForeignKey("vendors.id"), index=True)
    po_id: Mapped[str | None] = mapped_column(String(12))
    invoice_number: Mapped[str] = mapped_column(String(40))
    amount: Mapped[float] = mapped_column(Float)
    invoice_date: Mapped[str] = mapped_column(String(10))
    due_date: Mapped[str] = mapped_column(String(10))
    raw_text: Mapped[str] = mapped_column(Text)  # the invoice as received (e-mail/PDF text)
    status: Mapped[str] = mapped_column(String(20), default="received")

    vendor: Mapped[Vendor] = relationship()


class Payment(Base):
    __tablename__ = "payments"

    id: Mapped[str] = mapped_column(String(12), primary_key=True, default=new_id)
    invoice_id: Mapped[str] = mapped_column(String(12), index=True)
    vendor_id: Mapped[str] = mapped_column(String(12))
    amount: Mapped[float] = mapped_column(Float)
    status: Mapped[str] = mapped_column(String(20))  # scheduled | held | sent
    scheduled_for: Mapped[str] = mapped_column(String(10))
    reference: Mapped[str] = mapped_column(String(40))
    idempotency_key: Mapped[str | None] = mapped_column(String(80), unique=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class RegulatoryFiling(Base):
    """A SAR submitted to the (simulated) e-filing gateway. One per workflow run."""

    __tablename__ = "regulatory_filings"

    id: Mapped[str] = mapped_column(String(20), primary_key=True)
    run_id: Mapped[str] = mapped_column(String(12), unique=True)
    kind: Mapped[str] = mapped_column(String(20), default="sar")
    subjects: Mapped[list] = mapped_column(JSON, default=list)
    narrative_sha256: Mapped[str] = mapped_column(String(64))
    submitted_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class SanctionsEntry(Base):
    __tablename__ = "sanctions_list"

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(200))
    country: Mapped[str] = mapped_column(String(2))
    program: Mapped[str] = mapped_column(String(60))
