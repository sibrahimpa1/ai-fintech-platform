"""Network investigation: one case for a group of customers acting together.

    load_network -> profile_members -> cite_procedure -> draft_narrative
      -> request_approval (BSA Officer) -> close_out: joint SAR and holds on the members' accounts

The network is captured when the case opens. What the approver signs is that snapshot, even if
new transfers arrive in the meantime.
"""

from __future__ import annotations

from langgraph.graph import END, START, StateGraph

from app import networks
from app.bank import service
from app.evidence import Evidence, narrative
from app.workflows.engine import State, approval_node, finish, policy_citations, register, step
from app.workflows.narratives import signed_narrative, write_claims


def load_network(state: State) -> dict:
    with step(state, "load_network", "Load network and its signals", "tool") as s:
        network = next((n for n in networks.detect(s.db) if n["id"] == state["subject_id"]), None)
        if network is None:
            raise service.NotFound(f"network {state['subject_id']} not found")
        data = {k: network[k] for k in ("id", "score", "signals", "patterns", "members", "links", "transfers", "vendors",
                                        "moved")}
        s.data = data
        s.status = "warn"
        s.detail = f"{len(data['members'])} customers, score {data['score']}, ${data['moved']:,.2f} moved between them"
    return {"ctx": {"network": data}, "flags": [f"{x['label']}: {x['detail']}" for x in data["signals"]]}


def profile_members(state: State) -> dict:
    with step(state, "profile_members", "Profiles and cash flow of the members", "tool") as s:
        rows = []
        for m in state["ctx"]["network"]["members"]:
            cash = service.cashflow_summary(s.db, m["id"], days=30)
            rows.append({"id": m["id"], "name": m["name"], "customer_since": m["customer_since"],
                         "monthly_income": cash["verified_monthly_income"]})
        s.data = {"members": rows}
        s.detail = f"{len(rows)} profiles"
    return {"ctx": {"members": rows}}


def cite_procedure(state: State) -> dict:
    with step(state, "policy_citations", "Retrieve AML procedure sections (RAG)", "rag") as s:
        cites = policy_citations(state, [
            ("Red flags", "many unrelated senders funding one account pass-through activity rapid movement of funds"),
            ("SAR approval", "SAR decision approved by the BSA Officer or Deputy BSA Officer"),
            ("SAR deadline", "SAR filed within 30 calendar days of initial detection"),
            ("Tipping off", "tipping-off prohibition do not tell the customer"),
        ], "aml-kyc-procedures")
        s.data = {"citations": cites}
        s.detail = f"{len(cites)} passages from the BSA/AML and KYC Procedures"
    return {"citations": cites}


def gather_evidence(net: dict) -> tuple[Evidence, dict]:
    ev, ids = Evidence(), {}
    members = [m["id"] for m in net["members"]]
    ids["members"] = ev.add("Members", f"{len(members)} customers: {', '.join(members)}", "Network detection", net["id"])
    for t in net["transfers"]:
        ids[t["id"]] = ev.add("Transfer", f"{t['id']}: ${t['amount']:,.2f} from {t['from']} to {t['to']} on {t['ts'][:10]}",
                              "Core banking", t["id"])
    for x in net["signals"]:
        ids[x["key"]] = ev.add(x["label"], x["detail"], "Network detection", net["id"])
    return ev, ids


def draft_narrative(state: State) -> dict:
    net, flags = state["ctx"]["network"], state.get("flags", [])
    with step(state, "draft_narrative", "Draft joint narrative (LLM)", "llm") as s:
        ev, ids = gather_evidence(net)

        def mock():
            pt, rt = net["patterns"]["pass_through"], net["patterns"]["round_trip"]
            claims = [(f"{len(net['members'])} customers acted together: {', '.join(m['id'] for m in net['members'])}.",
                       [ids["members"]])]
            if "shared_device" in ids:
                claims.append(("Members signed in from the same devices.", [ids["shared_device"]]))
            if pt:
                claims.append((f"{pt['customer']} received ${pt['received']:,.2f} from {len(pt['senders'])} customers and "
                               f"sent on ${pt['sent']:,.2f} between {pt['from']} and {pt['to']}.",
                               [ids["pass_through"]] + [ids[t] for t in pt["transfers"] if t in ids]))
            if rt:
                claims.append((f"${rt['started_with']:,.2f} left {rt['path'][0]} on {rt['from']} and ${rt['returned']:,.2f} "
                               f"came back on {rt['to']}.", [ids["round_trip"]] + [ids[t] for t in rt["transfers"] if t in ids]))
            for v in net["vendors"]:
                claims.append((f"Payments to vendor {v['id']} go to the account of {v['customer_id']}.",
                               [ids["vendor_payee"]]))
            return {"claims": [{"text": t, "evidence": e} for t, e in claims], "recommendation": "file_sar"}

        out = write_claims(state, s, "network_case.narrative", ev, flags, mock)
        s.data = out | {"narrative": narrative(out)}
        s.detail = s.data["narrative"][:240]
    return {"ctx": {"narrative": s.data}, "recommendation": "file_sar"}


def _approval_request(state: State, db) -> dict:
    net = state["ctx"]["network"]
    return {"action": f"File a joint SAR on {len(net['members'])} customers and hold their accounts", "amount": None,
            "stages": [{"authority": "bsa_officer"}],
            "draft": {k: state["ctx"]["narrative"][k] for k in ("version", "claims", "evidence", "edited_by", "unsupported")}
            | {"kind": "sar", "editable": True}}


def close_out(state: State) -> dict:
    net, decision = state["ctx"]["network"], state["approval"]
    members, filing, held = [m["id"] for m in net["members"]], None, []
    with step(state, "close_out", "File SAR and place holds", "action") as s:
        text = signed_narrative(s.db, state["run_id"])
        if decision["decision"] == "approved":
            filing = service.file_sar(s.db, state["run_id"], members, text)
            held = networks.place_holds(s.db, state["run_id"], members, f"{net['id']}: {filing['filing_id']}")
            outcome, status = "sar_filed", "completed"
            summary = (f"Joint SAR {filing['filing_id']} filed on {len(members)} customers, {len(held)} accounts on hold. "
                       f"Approved by {decision['by']}")
        else:
            outcome, status = "closed", "rejected"
            summary = f"No filing; closed by {decision['by']}: {decision.get('comment') or ''}".strip()
        s.db.commit()
        s.data = {"outcome": outcome, "filing": filing, "held_accounts": held}
        s.detail = summary
    finish(state, status, summary, {"outcome": outcome, "filing": filing, "held_accounts": held, "score": net["score"],
                                    "narrative": text}, "high")
    return {}


@register("network_case")
def build() -> StateGraph:
    g = StateGraph(State)
    chain = [("load_network", load_network), ("profile_members", profile_members), ("cite_procedure", cite_procedure),
             ("draft_narrative", draft_narrative), ("request_approval", approval_node(_approval_request)),
             ("close_out", close_out)]
    for name, fn in chain:
        g.add_node(name, fn)
    g.add_edge(START, chain[0][0])
    for (a, _), (b, _) in zip(chain, chain[1:]):
        g.add_edge(a, b)
    g.add_edge(chain[-1][0], END)
    return g
