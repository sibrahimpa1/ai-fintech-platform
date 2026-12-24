# Ledgerline

An operations desk for a fictional lender. Loan applications, vendor invoices, fraud alerts and customer networks arrive in one queue. An agent does the checks, and a person with the right authority signs, with the evidence next to the decision.

![Overview: cash flow, the next case to sign, accounts and what needs a person](docs/screenshots/overview.png)

**[Live demo](https://sibrahimpa1.github.io/ai-fintech-platform/)** runs in the browser on a copy of the seeded bank. Drafted texts and document answers in it are samples.

All data is synthetic. The app runs offline, without an API key.

## What it does

**Cases.** LangGraph runs each case step by step (records, policy checks, screening, policy lookup, drafting) and stops when a signature is needed. Code decides the path, not the model.

**Signatures.** Who must sign follows from the amount and the written policy. Everyone has their own limit, large payments need two people, and nobody signs a case they started. Authority can be delegated for a few days. Approvals lapse, and are void if the records behind them change.

**Networks.** Customers linked by devices, contact details and transfers are scored on what they do together: money collected and passed on, money that returns to its origin, a vendor paid into a member's account. Innocent links can be ruled out. A network becomes one case that ends in a joint filing and account holds.

**Network replay.** Move through the last 45 days and see the network as it was known on each day: the links, the money and the score. The first day a case was possible is marked, with what moved after it.

**Evidence.** Each claim in a suspicious activity narrative cites evidence, and code checks its amounts, dates, counts and ids. An unsupported claim blocks the filing.

**Loan stress.** Move the amount or term and see DTI under income loss and rising debt, plus the best offer that passes policy.

**Fraud policy.** Thresholds are versioned. A change is replayed on labelled history with the team's review capacity, scored on days the search did not see, and takes effect when a second person approves it.

**Documents.** Questions are answered from policies and reports with a source per sentence. Figures that do not match their source are marked.

| | |
| --- | --- |
| ![A network case: linked customers, transfers and the decision](docs/screenshots/network-case.png) | ![The case list with status and due dates](docs/screenshots/cases.png) |
| ![Loan stress table and compensating factors](docs/screenshots/loan-review.png) | ![Invoice waiting for a callback](docs/screenshots/vendor-payment.png) |
| ![Fraud policy simulator](docs/screenshots/fraud-policy.png) | ![Answer next to its source](docs/screenshots/documents.png) |
| ![A customer: accounts and cash flow](docs/screenshots/customer.png) | ![Network replay: the score over time and the day a case was first possible](docs/screenshots/network-replay.png) |

## Run it

```bash
docker compose up --build
```

Open http://localhost:8000 and pick a demo user. The first start seeds the database.

For development you need Python 3.11 or later with [uv](https://docs.astral.sh/uv/), and Node 22:

```bash
make install
make dev
```

`make demo` builds the live demo into `frontend/dist-demo`, `make test` runs the tests, `make eval` the document-answer evaluation. To use Claude in place of the offline models, copy `.env.example` to `.env` and set `ANTHROPIC_API_KEY`.

| Demo user | Role | Can sign as |
| --- | --- | --- |
| Maya Okafor | analyst | Starts cases, cannot sign |
| Theo Lindqvist | approver | Payments Approver, Underwriter, Senior Credit Officer, BSA Officer |
| Nadia Brandt | approver | Payments Approver, Controller, Fraud Policy Owner |
| Ines Marchetti | admin | Compliance, BSA Officer, Fraud Policy Owner |
| Rui Tanaka | auditor | Read-only |

Keys: `1` to `7` switch section, `j` and `k` move through the cases, `/` searches.

## How it works

```mermaid
flowchart LR
    UI[React desk] --> API[FastAPI<br/>auth, roles, limits]
    API --> WF[LangGraph cases]
    API --> NET[Network detection]
    API --> SIM[Policy and loan simulators]
    API --> RAG[Document answers]
    WF --> ADP[Banking, payments,<br/>sanctions adapters]
    WF & RAG --> GW[LLM gateway<br/>masks personal data]
    GW --> LLM[Claude or offline models]
    WF --> DB[(Postgres + pgvector<br/>cases, checkpoints, audit)]
```

- **One case, one decision, one payment.** A unique case key, a compare-and-swap on each decision and idempotent payment, booking and filing steps hold when two people click at once or a step runs twice.
- **Crash recovery.** A worker leases the run it executes. If it dies, another continues from the last checkpoint.
- **Audit.** Events are hash-chained and the newest hash is signed with a key kept outside the database, so edits, deletions and a cut-off tail are detected.
- **Personal data.** SSNs and account numbers are encrypted in the database, masked in the API and removed before any model call.
- **Fraud score.** Training and serving share the feature code, and the contributions shown for an alert add up to its score.

API docs are at `/api/docs`. Terraform for AWS is in [`infra/`](infra/README.md).

## Measured

Held-out data; CI fails if document answers fall below their thresholds.

| Fraud model | Model | Hand-written rules |
| --- | ---: | ---: |
| PR-AUC | 0.760 | 0.340 |
| Precision at the review threshold | 83% | 74% |
| Recall at the review threshold | 66% | 27% |

| Document answers, offline models | |
| --- | ---: |
| Right passage in the top 5 | 100% |
| Every key fact in the answer | 76% |
| Citation points to the right document | 96% |
| Unanswerable questions declined | 22% |

Offline, retrieval is strong and refusal is weak: the extractive answerer cannot tell a covered question from a near miss. Details are in [`backend/eval/results.md`](backend/eval/results.md). The Claude path is not measured yet; run `python -m eval.run_eval --provider anthropic` with a key.

## Limits

- Banking, payments, bureau and sanctions systems are local stand-ins behind adapters.
- Fraud labels, costs and network patterns are generated, so the savings shown are illustrative.
- The network replay applies today's rules and today's list of open alerts to earlier days. Shared phones and addresses have no date, so they count from the start.
- Names are compared with the sanctions list in Latin, Cyrillic and Greek letters. A name in another script goes to a person.
- Restoring an old copy of the whole database is not detected by the audit check. That needs the signed hash exported elsewhere.
- Delegation needs users in the local user table, so it does not cover users who exist only in Cognito.
- The Terraform is validated, not deployed.

Built by Senka Ibrahimpašić ([@sibrahimpa1](https://github.com/sibrahimpa1)). MIT, see [LICENSE](LICENSE).
