# Ledgerline: AI FinTech operations platform

An end-to-end platform for AI-assisted financial operations: **retrieval-augmented answers over financial documents with verified citations**, **multi-step LangGraph agents for credit, payments and AML work that stop for human approval**, **real-time fraud scoring with per-feature explanations**, and the **security layer a financial client expects**: role-based access, field-level encryption, PII masking before any LLM call, and a tamper-evident audit log. AWS infrastructure is defined in Terraform.

Built with **Python, FastAPI, LangGraph / LangChain, Claude (Anthropic API), PostgreSQL + pgvector, React and Terraform**. It runs fully offline with one command, so you can try it in a few minutes without an API key.

![Loan review run waiting for a Senior Credit Officer, with the evidence trail and the drafted credit memo](docs/screenshots/run-loan-review.png)

> Everything here runs on **synthetic data for a fictional company** ("Ledgerline Financial"). It is a technical demo, not financial advice.

---

## The problem

Finance and operations teams want AI to take on document-heavy, rules-heavy work: reading policies, checking invoices, reviewing loan files, triaging fraud alerts. In a regulated business, three things block most AI projects:

1. **Accuracy.** A chatbot that makes up a fee or a deadline is worse than no chatbot. Every answer needs a source, and wrong numbers must be caught.
2. **Control.** An agent must not move money or decline a customer on its own. Sensitive actions need a human, with the evidence in front of them.
3. **Accountability.** Security and compliance teams need to know who did what, what data reached the model, and whether the log itself can be trusted.

## The solution

| Need | What Ledgerline does |
| --- | --- |
| Answers grounded in your documents | Hybrid retrieval (pgvector + BM25), cross-encoder reranking, answers as cited sentences. A verifier checks every number against the cited passage. PDFs are cited by page. |
| Agents that follow the workflow | Explicit LangGraph state machines for loan review, vendor payments and alert triage. Each tool call, policy check and model call is a recorded step. |
| A human approves high-risk actions | Policy thresholds in code decide when the graph pauses (`interrupt()`). Approvers see the reasons, the policy text and the evidence. A run cannot be approved by the person who started it. |
| Fraud detection that can be explained | A gradient-boosted model scores every card transaction in real time, and each alert shows exactly which features raised or lowered the score. |
| Security and audit | JWT or Cognito auth, 4 roles, encrypted SSNs and account numbers, PII masking before LLM calls, and a hash-chained audit log with a one-click integrity check. |
| Production deployment | Docker image, Postgres 16 + pgvector, and Terraform for ECS Fargate, RDS, S3 (KMS, Object Lock), Cognito, WAF and Secrets Manager. |

## Architecture

```mermaid
flowchart LR
    subgraph Client
        UI[React dashboard<br/>approvals, evidence, Q&A, alerts, audit]
    end

    subgraph API[FastAPI service]
        AUTH[Auth + RBAC<br/>JWT / Cognito]
        RAG[RAG pipeline<br/>hybrid search, rerank,<br/>cited answers, verifier]
        WF[LangGraph workflows<br/>loan, payments, AML]
        COP[Ops Copilot<br/>tool-calling agent]
        ML[Fraud model<br/>scoring + explanations]
        GW[LLM gateway<br/>PII masking, audit]
        AUD[Hash-chained<br/>audit log]
        BANK[Core banking, payments,<br/>bureau, sanctions adapters]
    end

    subgraph Data
        PG[(PostgreSQL 16<br/>+ pgvector)]
        CK[(LangGraph<br/>checkpoints)]
    end

    CLAUDE[[Claude API<br/>claude-opus-5-5]]

    UI -->|HTTPS + JWT| AUTH
    AUTH --> RAG & WF & COP & ML
    WF --> BANK & ML & RAG
    WF -->|interrupt / resume| CK
    COP --> RAG & BANK & ML
    RAG & WF & COP --> GW --> CLAUDE
    RAG & WF & BANK & AUD --> PG
    AUTH & WF & GW & COP --> AUD
```

**How a workflow run works.** An analyst starts a run, for example "pay invoice ARC-0092". LangGraph runs each node in turn: ERP lookup, LLM extraction of the invoice fields cross-checked against the record, 3-way match, duplicate check, sanctions screening, bank-change check, and policy retrieval. A routing node written in code (not the LLM) decides the control path: straight-through, auto-reject, approval, or compliance hold. If a human is needed, the graph calls `interrupt()` and its state is checkpointed in Postgres, so a pending approval survives restarts and deploys. When an approver decides, the graph resumes from the same point and executes the action through the payments adapter. Every step and decision is written to the audit chain.

The AWS deployment is in [`infra/`](infra/README.md): VPC with private subnets, ECS Fargate (ARM64, read-only filesystem, non-root user), RDS PostgreSQL with TLS required, KMS-encrypted S3, an Object Lock bucket for WORM audit exports, Cognito with MFA, WAF, Secrets Manager, and CloudWatch alarms.

## Features

### 1. RAG over financial documents, with citations and evaluation
- **Ingestion** of Markdown (with front-matter metadata) and **PDF** (page-level citations, running headers and footers removed). Markdown tables are turned into "column: value" sentences, because policy thresholds and fees live in tables.
- **Hybrid retrieval**: dense vectors (`bge-small-en-v1.5`, ONNX on CPU) in **pgvector with an HNSW index**, plus BM25, combined with weighted reciprocal rank fusion. A **cross-encoder reranker** reorders the top 20 results.
- **Grounded generation**: Claude answers only from numbered passages and returns structured JSON, a list of sentences each with the passages it relies on.
- **Independent verification**: every citation must point to a passage that was actually provided, every number in a sentence must appear in the passages it cites, and the sentence must be semantically close to its source. Sentences that fail are highlighted in the UI.
- **Abstention**: when retrieval relevance is too low, the assistant says the documents don't cover the question.
- **Review log**: every answer is stored with its citations and grounding status for later review.

### 2. Agentic workflows with tool use and approvals (LangGraph)

| Workflow | Steps | When a human is needed |
| --- | --- | --- |
| **Personal loan review** | Core banking lookup, bureau pull, 90-day cash-flow analysis, 7 Consumer Credit Policy checks (DTI, score, NSF, employment...), fraud screen, policy retrieval, **LLM credit memo**, then booking the loan | Any exception, every decline (adverse action), loans above $50,000, fraud score of 0.80 or higher |
| **Vendor invoice payment** | ERP lookup, **LLM field extraction** cross-checked against the record, 3-way match (2% / $250 tolerance), duplicate check, **sanctions screening** (fuzzy matching), bank-change control, then the payments API | Above $10,000, match exceptions, changed bank details (first payment held 24 h). A sanctions hit is a **compliance hold** that only an admin can release. Duplicates are rejected automatically. |
| **Alert triage (fraud/AML)** | Alert with model explanation, KYC profile, structuring analysis (cash deposits just under $10,000), AML procedure retrieval, **LLM SAR narrative**, then filing | Filing a SAR always needs an approver; low-risk alerts are closed with the reasoning recorded |

Plus the **Ops Copilot**: a LangGraph tool-calling agent with read-only tools (`search_documents`, `get_customer`, `get_fraud_alert`, `get_workflow_run`, `list_pending_approvals`, `operations_metrics`). It can explain and look things up but cannot act; actions stay in the workflows behind approval.

### 3. Fraud and AML detection
- **Real-time scoring** (`POST /api/transactions`): features come from the customer's last 30 days (velocity, amount vs. typical, new device, country change within 6 hours, merchant category risk...). The same feature code is used for training and serving, so they can't drift apart.
- **Explanations that add up**: tree path attribution gives each feature's contribution in log-odds, and the contributions plus the base value equal the model's score exactly (tested).
- Evaluated on a **separately generated population** of customers that the model never saw (see the metrics below).

### 4. Secure APIs, dashboard and audit
- **Roles**: `analyst` (start workflows, ask), `approver` (decide), `admin` (documents, compliance holds), `auditor` (read-only, including the audit log). Enforced on every endpoint and reflected in the UI.
- **Segregation of duties**: the person who started a run cannot approve it, and rejecting requires a comment.
- **Restricted data**: SSNs and account numbers are encrypted at the field level (Fernet). APIs return masked values only, and customer views are audited.
- **LLM data handling**: SSNs, card and account numbers, emails and phone numbers are masked before any prompt leaves the platform. The audit log records the prompt's SHA-256, the model, latency, token usage and how many values were masked, never the prompt itself.
- **Tamper-evident audit log**: each event stores the hash of the previous one, and the newest hash is signed with a key the database does not hold. `GET /api/audit/verify` detects edited and deleted rows, a cut-off tail and a recomputed chain.
- Security headers (CSP, HSTS in production, `no-store` on API responses), failed-login limits per address and per account, request size limits, and an upload cannot replace an existing policy unless asked to.

### 5. Decisions
- **Approval matrix.** Signatures needed follow from the amount and the written policy; each person has their own limit. Two-stage approvals need two people, and a delegation (10 business days at most) cannot be used to sign twice or to approve your own request. Approvals lapse, and are void if the records behind them change.
- **Networks.** Customers linked by devices, contact details and transfers are scored on what they do together (money collected and passed on, money that returns to its origin, a vendor paid into a member's account). Innocent links can be excluded and restored. A network opens one case that ends in a joint filing and account holds.
- **Fraud policy.** Thresholds are versioned. A change is replayed on labelled history with the team's review capacity, reported on days the search did not see, and takes effect after a second person approves it.
- **Evidence.** Every claim in a SAR narrative cites evidence, and code checks its amounts, dates, counts and ids against it. Unsupported claims block the filing.
- **Loan stress.** DTI under income loss and rising debt, and the largest amount that passes policy.

### 6. Reliability
- **One case, one decision, one payment.** A unique case key, a compare-and-swap on the decision and idempotent payment, booking and filing steps hold when two people click at once or a step runs twice.
- **Crash recovery.** A worker holds a lease on the run it is executing. If the process dies, another one continues from the last LangGraph checkpoint. Transient failures are retried a limited number of times; a failed run can be continued from the step that failed.
- `GET /api/ready` checks the database and the checkpoint store; `GET /api/health` is liveness only.

## Screenshots

| | |
| --- | --- |
| ![Operations overview](docs/screenshots/overview.png) **Overview**: volumes, automation rate, outcomes, the approval queue | ![Approvals inbox](docs/screenshots/approvals.png) **Approvals inbox**: every pending action with its policy reasons |
| ![Vendor payment blocked by sanctions screening](docs/screenshots/run-vendor-sanctions.png) **Sanctions hold**: near-match on a sanctions list blocks payment until an admin (Compliance) releases it | ![Grounded Q&A with citations](docs/screenshots/documents-qa.png) **Grounded Q&A**: sentence-level citations, verification badge, source passage |
| ![Fraud alerts with explanations](docs/screenshots/fraud-alerts.png) **Fraud alerts**: per-feature contributions and real-time scoring | ![Customer 360](docs/screenshots/customer-360.png) **Customer 360**: masked profile, cash flow, activity, alerts, workflow history |
| ![Ops Copilot](docs/screenshots/copilot.png) **Ops Copilot**: tool calls shown on each answer | ![Audit log](docs/screenshots/audit-log.png) **Audit log**: hash chain verified in one click |
| ![Model quality](docs/screenshots/model-quality.png) **Model quality**: held-out metrics, shown in the app | ![Login](docs/screenshots/login.png) **Demo login**: one click per role |

## Measured quality

Everything is measured on held-out data. Thresholds were tuned only on a separate dev split, and **CI re-runs both evaluations on every push and fails if quality regresses**.

### RAG ([`backend/eval/results.md`](backend/eval/results.md))

110 labeled questions about the 7-document corpus, written as natural paraphrases ("how high can a borrower's debt be relative to income?" rather than "maximum DTI"). The test split has 55 questions, 9 of them unanswerable, and was not used for any tuning.

| Retrieval | Doc recall@1 | Passage hit@1 | Passage hit@5 | MRR |
| --- | ---: | ---: | ---: | ---: |
| BM25 | 80.4% | 69.6% | 93.5% | 0.791 |
| Dense (bge-small) | 95.7% | 82.6% | 100.0% | 0.899 |
| Hybrid (RRF) | 93.5% | 87.0% | 97.8% | 0.915 |
| **Hybrid + cross-encoder rerank** (production) | 93.5% | 84.8% | **100.0%** | **0.920** |

| Answers (offline extractive answerer, no LLM) | Test split |
| --- | ---: |
| Answer contains every key fact | 76.1% |
| Citations pointing to the right document | 96.4% |
| Answers citing a passage that contains the facts | 97.6% |
| Answerable questions wrongly declined | 8.7% |
| Unanswerable questions correctly declined | 22.2% |
| Median latency (retrieve, rerank, answer, verify) | ~0.7 s |

**What the evaluation showed:**
- **Retrieval is strong. The answer step is where an LLM is needed.** The right passage is in the top 5 for every answerable test question, but a deterministic extractive answerer picks the best sentence only 76% of the time and cannot tell a close-but-different question from a covered one. "What's the minimum score for an *auto* loan?" retrieves the personal-loan policy with a high relevance score, and only a model that reads the passage can say "this is about personal loans". That's why abstention is weak offline (22%). With Claude, the generator itself returns `answerable: false`. Run `python -m eval.run_eval --provider anthropic` with an API key to measure that path; it writes `results-anthropic.md`.
- **A small dev set overfits the abstain threshold.** With only 5 unanswerable dev questions, the tuned threshold did not hold up on test. I added 20 new dev questions (10 near-miss unanswerable) and re-tuned, without touching the test split.
- **A lexical "term coverage" gate was tried and rejected.** It raised false refusals to 30%, because users paraphrase: their words often don't appear in the policy at all.
- **Reranking improves ranking overall (MRR 0.915 to 0.920, all answers in the top 5) but not top-1 on every question**, so both are reported.
- **Number verification costs almost nothing and catches the most damaging error in finance**: a wrong figure. A test confirms that "45 calendar days" is flagged when the cited passage says 30.

### Fraud model (`backend/data/models/fraud_metrics.json`)

Gradient-boosted trees trained on 133k transactions, evaluated on 73k transactions from a different customer population (0.88% fraud, with about a third of fraud deliberately "quiet": domestic, known device, normal hours).

| Test set | Model | Hand-written rules |
| --- | ---: | ---: |
| PR-AUC | **0.730** | 0.297 |
| ROC-AUC | **0.987** | 0.787 |
| Precision / recall at the operating threshold (tuned on dev) | **78% / 68%** | 58% / 30% |
| Recall with the same number of alerts as the rules | **47%** | 30% |
| Precision at the 0.80 block threshold | 91% | - |

## Quick start

### Docker (Postgres + pgvector + app, one command)

```bash
docker compose up --build
```

Open http://localhost:8000 and pick a demo user. The first start seeds the database (about 40 s): 320 synthetic customers, 47k transactions, alerts, invoices, loan applications, the document corpus and 30 days of workflow history.

### Local development

Requires Python 3.12 with [uv](https://docs.astral.sh/uv/) and Node 22.

```bash
make install
```

```bash
make dev
```

The API runs on :8000 (SQLite by default) and the dashboard on http://localhost:5173.

### Use Claude instead of the offline models

```bash
cp .env.example .env
```

Set `ANTHROPIC_API_KEY` in `.env` and restart. The app uses `claude-opus-5-5` through LangChain with structured JSON output and an explicit effort level, and enables Anthropic's server-side refusal fallback. Without a key, every LLM step uses a deterministic offline implementation, so the demo, the tests and CI need no secrets.

### Demo accounts

| User | Role | Try |
| --- | --- | --- |
| Maya Okafor | analyst | Start a loan review or vendor payment, ask the documents, triage an alert |
| Theo Lindqvist | approver | Approve or reject in the inbox. You can't approve a run you started. |
| Ines Marchetti | admin | Release the sanctions compliance hold, upload a PDF |
| Rui Tanaka | auditor | Read-only access; verify the audit chain |

The password for every demo user is in [`backend/app/bank/seed.py`](backend/app/bank/seed.py) (local demo only; production uses Cognito).

### Tests and evaluation

```bash
make test
```

```bash
make eval
```

`make test` runs the backend tests (RBAC, forged tokens, audit tampering, PII masking, encryption at rest, citation verification, every workflow path, concurrent decisions, crash recovery, upload limits) and the frontend type-check and build. CI also runs the backend tests against **Postgres 16 + pgvector**, runs the RAG quality gate, validates the Terraform and builds the Docker image.

## API overview

Interactive docs: http://localhost:8000/api/docs

| Endpoint | Purpose |
| --- | --- |
| `POST /api/auth/login`, `GET /api/auth/me` | Local auth (Cognito ID tokens are accepted when `AUTH_PROVIDER=cognito`) |
| `POST /api/ask`, `GET /api/answers` | Grounded Q&A with citations, and the answer review log |
| `GET/POST /api/documents` | Document library and upload (PDF / Markdown, admin) |
| `POST /api/workflows`, `GET /api/workflows/{id}` | Start a workflow (runs in the background), and its full step trace |
| `GET /api/approvals`, `POST /api/approvals/{id}/decision` | Approvals inbox and decisions (resumes the paused graph) |
| `POST /api/transactions` | Ingest and score a card transaction in real time |
| `GET /api/fraud/alerts`, `GET /api/customers/{id}` | Alert queue with explanations, customer 360 |
| `POST /api/copilot` | Tool-calling Ops Copilot |
| `GET /api/audit`, `GET /api/audit/verify` | Audit log and hash-chain verification |
| `GET /api/metrics/overview`, `GET /api/metrics/models` | Dashboard KPIs and model-quality reports |

## Tech stack

| Layer | Technology |
| --- | --- |
| Agents and LLM | LangGraph (state graphs, `interrupt()`, Postgres/SQLite checkpointers), LangChain Core, `langchain-anthropic`, Claude `claude-opus-5-5` |
| Retrieval | pgvector (HNSW, cosine), BM25, fastembed (`bge-small-en-v1.5`, `ms-marco-MiniLM-L-6-v2` cross-encoder, ONNX/CPU), pypdf |
| ML | scikit-learn gradient boosting with tree path attributions, synthetic data generator |
| Backend | Python 3.12, FastAPI, SQLAlchemy 2, PostgreSQL 16 (SQLite for local dev), PyJWT, cryptography |
| Frontend | React 19, TypeScript, Vite, Tailwind CSS 4, Recharts, lucide icons |
| Infrastructure | Docker, Docker Compose, Terraform (AWS: ECS Fargate, RDS, S3, KMS, Cognito, WAF, Secrets Manager, CloudWatch), GitHub Actions |

## Project structure

```
backend/
  app/
    rag/          ingestion, embeddings, BM25, hybrid retriever, reranker, cited answers + verifier
    workflows/    LangGraph engine (approvals, checkpoints), loan / payment / AML graphs, Ops Copilot
    fraud/        features shared by training and serving, model, explanations
    bank/         synthetic data generator, core banking / payments / sanctions adapters, seed
    security/     auth + RBAC, audit hash chain, field encryption, PII masking
    llm/          LLM gateway (Claude via LangChain, masking, auditing, offline mode)
    api/          FastAPI routers
  data/corpus/    7 synthetic financial documents (one rendered to PDF)
  eval/           labeled question set, evaluation and tuning scripts, results
  tests/          backend tests
frontend/         React dashboard
infra/            Terraform for AWS (see infra/README.md)
```

## Roadmap

- Measure the Claude answer path on the eval set and publish it next to the offline numbers
- Query rewriting for heavily paraphrased questions, and an LLM judge for faithfulness on top of the deterministic checks
- Per-approver limits (for example, approvers up to $100k, a second approver above that) and approval expiry
- Outbox-based export of audit events to the S3 Object Lock bucket, plus a SIEM integration
- Alembic migrations and row-level security for multi-entity deployments
- Streaming agent progress to the UI over server-sent events

## Author

Built by Senka Ibrahimpašić ([@sibrahimpa1](https://github.com/sibrahimpa1)).

## License

MIT, see [LICENSE](LICENSE).
