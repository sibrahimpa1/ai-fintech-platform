"""Ops Copilot: a tool-calling agent for analysts (LangGraph + Claude).

The agent answers operational questions ("why was alert X flagged?", "what does the policy
say about...", "what's waiting for approval?") by calling read-only platform tools. It
cannot move money, approve anything or start workflows: actions with side effects stay in
the explicit workflows behind human approval.

Online it is Claude (`ChatAnthropic.bind_tools`) in a LangGraph agent loop. Offline the
same graph runs with `OfflinePlanner`, a small deterministic chat model that picks tools
from the question and summarizes their results, so the tool loop, auditing and UI behave
identically without an API key.
"""

from __future__ import annotations

import json
import re
import uuid
from contextvars import ContextVar
from typing import Any

from langchain_core.language_models import BaseChatModel
from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, SystemMessage, ToolMessage
from langchain_core.outputs import ChatGeneration, ChatResult
from langchain_core.tools import tool
from langgraph.graph import END, START, MessagesState, StateGraph
from langgraph.prebuilt import ToolNode, tools_condition
from sqlalchemy import select

from app.bank import service
from app.config import get_settings
from app.db import SessionLocal
from app.fraud.model import describe
from app.models import Approval, FraudAlert, WorkflowRun
from app.security import audit
from app.security.pii import mask_obj

SYSTEM = """You are Ledgerline's Ops Copilot for credit, payments, fraud and compliance staff.
Use the tools to look things up; never guess numbers, policy terms or customer facts.
- Policy and report questions: call search_documents and cite sources inline as
  [document title, section]. If the passages do not answer it, say so.
- Customer data is masked; never ask for or repeat full identifiers.
- You are read-only. To act (pay, approve, file), point the user to the relevant workflow;
  approvals happen in the Approvals inbox.
- This is an internal operations tool: do not give investment advice.
Keep answers short and concrete."""

_actor: ContextVar[tuple[str, str]] = ContextVar("copilot_actor", default=("system", "system"))


def _log_tool(name: str, args: dict) -> None:
    actor, role = _actor.get()
    db = SessionLocal()
    try:
        audit.record(db, actor=actor, role=role, action="agent.tool_call", resource_type="tool", resource_id=name,
                     details={"args": mask_obj(args)})
    finally:
        db.close()


@tool
def search_documents(query: str) -> str:
    """Search Ledgerline's policies, procedures, fee schedule and financial reports. Returns the
    most relevant passages with document title, section and page for citation."""
    from app.rag.retriever import search

    _log_tool("search_documents", {"query": query})
    db = SessionLocal()
    try:
        hits = search(db, query, k=4)
        return json.dumps([{"document": h.document_title, "section": h.section, "page": h.page,
                            "relevance": round(h.relevance, 2), "text": h.text} for h in hits])
    finally:
        db.close()


@tool
def get_customer(customer_id: str) -> str:
    """Masked customer profile (KYC risk rating, credit score, accounts) and a 90-day cash-flow
    summary. customer_id looks like C-1042."""
    _log_tool("get_customer", {"customer_id": customer_id})
    db = SessionLocal()
    try:
        profile = service.customer_profile(db, customer_id)
        profile["cashflow_90d"] = service.cashflow_summary(db, customer_id)
        return json.dumps(mask_obj(profile), default=str)
    except KeyError as exc:
        return json.dumps({"error": str(exc)})
    finally:
        db.close()


@tool
def get_fraud_alert(alert_id: str) -> str:
    """Explain a fraud/AML alert: model score, the features that drove it (with direction and
    size) and the transaction. Accepts an alert id or a transaction id."""
    _log_tool("get_fraud_alert", {"alert_id": alert_id})
    db = SessionLocal()
    try:
        alert = db.get(FraudAlert, alert_id) or db.execute(
            select(FraudAlert).where(FraudAlert.transaction_id == alert_id)).scalar_one_or_none()
        if alert is None:
            return json.dumps({"error": f"no alert {alert_id}"})
        t = alert.transaction
        return json.dumps({
            "alert_id": alert.id, "status": alert.status, "score": alert.score, "customer_id": alert.customer_id,
            "transaction": {"id": t.id, "ts": t.ts.isoformat(), "amount": abs(t.amount), "merchant": t.merchant,
                            "category": t.category, "channel": t.channel, "country": t.country},
            "drivers": [describe(c) if "value" in c and c["feature"] != "structuring" else c["label"]
                        for c in alert.contributions],
            "workflow_run_id": alert.workflow_run_id,
        })
    finally:
        db.close()


@tool
def get_workflow_run(run_id: str) -> str:
    """Status, outcome and step-by-step trace of a workflow run (loan review, vendor payment or
    alert triage)."""
    _log_tool("get_workflow_run", {"run_id": run_id})
    db = SessionLocal()
    try:
        run = db.get(WorkflowRun, run_id)
        if run is None:
            return json.dumps({"error": f"no run {run_id}"})
        return json.dumps({"id": run.id, "workflow": run.workflow, "title": run.title, "status": run.status,
                           "risk": run.risk_level, "summary": run.summary,
                           "steps": [{"step": s.label, "status": s.status, "detail": s.detail} for s in run.steps]})
    finally:
        db.close()


@tool
def list_pending_approvals() -> str:
    """Actions currently waiting for a human approver, oldest first, with the reasons."""
    _log_tool("list_pending_approvals", {})
    db = SessionLocal()
    try:
        rows = db.execute(select(Approval).where(Approval.status == "pending").order_by(Approval.requested_at)).scalars()
        return json.dumps([{"approval_id": a.id, "run_id": a.run_id, "action": a.action, "amount": a.amount,
                            "required_role": a.required_role, "reasons": a.reasons,
                            "requested_at": a.requested_at.isoformat()} for a in rows])
    finally:
        db.close()


@tool
def operations_metrics() -> str:
    """Headline operations KPIs: workflow volumes and outcomes, automation rate, open alerts,
    pending approvals."""
    from app.api.metrics import overview_numbers

    _log_tool("operations_metrics", {})
    db = SessionLocal()
    try:
        return json.dumps(overview_numbers(db), default=str)
    finally:
        db.close()


TOOLS = [search_documents, get_customer, get_fraud_alert, get_workflow_run, list_pending_approvals,
         operations_metrics]


class OfflinePlanner(BaseChatModel):
    """Deterministic stand-in for Claude: chooses tools by intent, then summarizes results."""

    @property
    def _llm_type(self) -> str:
        return "offline-planner"

    def bind_tools(self, tools, **kwargs):  # tools are fixed; nothing to bind
        return self

    def _plan(self, question: str) -> list[dict]:
        q = question.lower()
        calls: list[dict] = []
        if m := re.search(r"\bC-\d{4,5}\b", question, re.I):
            calls.append({"name": "get_customer", "args": {"customer_id": m.group(0).upper()}})
        if m := re.search(r"\b(AML-[A-Z0-9]+|[a-f0-9]{12}|T[0-9A-Z]{9,13})\b", question):
            name = "get_workflow_run" if "run" in q or "workflow" in q else "get_fraud_alert"
            calls.append({"name": name, "args": {"run_id" if name == "get_workflow_run" else "alert_id": m.group(0)}})
        if re.search(r"pending|approval|inbox|waiting", q):
            calls.append({"name": "list_pending_approvals", "args": {}})
        if re.search(r"\bkpi|metrics|how many|automation rate|volume|overview", q):
            calls.append({"name": "operations_metrics", "args": {}})
        if not calls:
            calls.append({"name": "search_documents", "args": {"query": question}})
        return [{**c, "id": f"call_{uuid.uuid4().hex[:8]}", "type": "tool_call"} for c in calls]

    def _summarize(self, question: str, results: list[ToolMessage]) -> str:
        parts = []
        for msg in results:
            data = json.loads(msg.content)
            if msg.name == "search_documents":
                from app.rag.answer import extractive_answer
                from app.rag.retriever import Hit

                hits = [Hit("", "", d["document"], d["section"], d["page"], d["text"], 0, 0, 0, d["relevance"])
                        for d in data]
                if not hits or hits[0].relevance < get_settings().min_answer_score:
                    parts.append("I couldn't find this in the indexed documents.")
                    continue
                ans = extractive_answer(question, hits)
                for s in ans["sentences"]:
                    h = hits[s["citations"][0] - 1]
                    parts.append(f"{s['text']} [{h.document_title}, {h.section}]")
            elif isinstance(data, dict) and "error" in data:
                parts.append(data["error"])
            elif msg.name == "get_fraud_alert":
                parts.append(f"Alert {data['alert_id']} ({data['status']}) scored {data['score']:.2f} on "
                             f"${data['transaction']['amount']:,.2f} at {data['transaction']['merchant']} "
                             f"({data['transaction']['country']}). Main drivers: " + "; ".join(data["drivers"][:4]) + "."
                             + (f" It is being handled in triage run {data['workflow_run_id']}."
                                if data.get("workflow_run_id") else " No triage run has been started yet."))
            elif msg.name == "get_customer":
                cf = data["cashflow_90d"]
                parts.append(f"Customer {data['id']}: risk rating {data['risk_rating']}, credit score "
                             f"{data['credit_score']}, {len(data['accounts'])} accounts. Last 90 days: verified income "
                             f"${cf['verified_monthly_income']:,.0f}/mo, spend ${cf['monthly_spend']:,.0f}/mo, "
                             f"{cf['nsf_events']} NSF events.")
            elif msg.name == "get_workflow_run":
                parts.append(f"{data['title']}: {data['status'].replace('_', ' ')}. {data['summary'] or ''}".strip())
            elif msg.name == "list_pending_approvals":
                if not data:
                    parts.append("Nothing is waiting for approval.")
                else:
                    lines = [f"- {a['action']} ({a['required_role']}): " + "; ".join(a["reasons"][:2]) for a in data[:6]]
                    parts.append(f"{len(data)} actions are waiting for approval:\n" + "\n".join(lines))
            elif msg.name == "operations_metrics":
                k = data["kpis"]
                parts.append(f"Last 30 days: {k['runs_30d']} workflow runs, {k['automation_rate']:.0%} completed "
                             f"straight-through, {k['pending_approvals']} pending approvals, {k['open_alerts']} open "
                             f"fraud alerts, median time to decision {k['median_decision_minutes']} min.")
        return "\n\n".join(parts) or "I couldn't find anything for that."

    def _generate(self, messages: list[BaseMessage], stop=None, run_manager=None, **kwargs) -> ChatResult:
        last_human = next(m for m in reversed(messages) if isinstance(m, HumanMessage))
        tool_results = []
        for m in reversed(messages):
            if isinstance(m, ToolMessage):
                tool_results.insert(0, m)
            else:
                break
        if tool_results:
            msg = AIMessage(content=self._summarize(str(last_human.content), tool_results))
        else:
            msg = AIMessage(content="", tool_calls=self._plan(str(last_human.content)))
        return ChatResult(generations=[ChatGeneration(message=msg)])


def _model():
    settings = get_settings()
    if settings.llm_mode == "anthropic":
        from app.llm.client import chat_model

        return chat_model("medium", None).bind_tools(TOOLS)
    return OfflinePlanner()


_graph = None


def agent_graph():
    global _graph
    if _graph is None:
        model = _model()

        def agent(state: MessagesState) -> dict:
            return {"messages": [model.invoke([SystemMessage(SYSTEM), *state["messages"]])]}

        g = StateGraph(MessagesState)
        g.add_node("agent", agent)
        g.add_node("tools", ToolNode(TOOLS))
        g.add_edge(START, "agent")
        g.add_conditional_edges("agent", tools_condition)
        g.add_edge("tools", "agent")
        _graph = g.compile()
    return _graph


def ask(question: str, history: list[dict[str, str]], actor: str, role: str) -> dict[str, Any]:
    from app.security.pii import mask_text

    token = _actor.set((actor, role))
    try:
        messages: list[BaseMessage] = []
        for turn in history[-6:]:
            cls = HumanMessage if turn["role"] == "user" else AIMessage
            messages.append(cls(mask_text(turn["content"])))
        messages.append(HumanMessage(mask_text(question)))
        result = agent_graph().invoke({"messages": messages}, {"recursion_limit": 12})
        new = result["messages"][len(messages):]
        calls = [{"name": tc["name"], "args": tc["args"]} for m in new if isinstance(m, AIMessage) for tc in m.tool_calls]
        final = new[-1]
        text = final.content if isinstance(final.content, str) else "".join(
            b.get("text", "") for b in final.content if isinstance(b, dict) and b.get("type") == "text")
        db = SessionLocal()
        try:
            audit.record(db, actor=actor, role=role, action="agent.answer", resource_type="copilot",
                         details={"tools": [c["name"] for c in calls], "provider": get_settings().llm_mode})
        finally:
            db.close()
        return {"answer": text.strip(), "tool_calls": calls, "provider": get_settings().llm_mode}
    finally:
        _actor.reset(token)
