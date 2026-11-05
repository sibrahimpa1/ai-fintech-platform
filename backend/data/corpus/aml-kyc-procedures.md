---
id: aml-kyc-procedures
title: BSA/AML and KYC Procedures
doc_type: procedure
owner: BSA/AML Compliance
effective_date: 2026-03-15
version: "5.0"
---

# BSA/AML and KYC Procedures

## 1. Program Overview and Governance

These procedures implement Ledgerline Financial, Inc.'s Bank Secrecy Act and anti-money laundering (BSA/AML) program for all deposit accounts, debit cards, personal loans, and money movement products. They translate the Board-approved BSA/AML Policy into operational steps for Customer Onboarding, Financial Intelligence Unit (FIU) analysts, Fraud Operations, and frontline support staff.

The designated BSA Officer is Dana Whitfield, who reports to the Chief Compliance Officer and has direct access to the Board Risk Committee. The BSA Officer approves these procedures, signs all suspicious activity report filing decisions (or delegates signature to the Deputy BSA Officer in writing), and presents a BSA/AML program report to the Board Risk Committee each quarter.

The program rests on five pillars: internal controls, independent testing (performed annually by an external firm), a designated BSA Officer, training, and customer due diligence including beneficial ownership where applicable. All employees complete BSA/AML training within 30 days of hire and annually thereafter; FIU analysts complete an additional 8 hours of advanced training each year.

## 2. Customer Identification Program (CIP)

Before an account is opened, Ledgerline collects four identifying elements from every customer: full legal name, date of birth (DOB), residential street address, and identification number (a Social Security number or ITIN for US persons; a passport number and country of issuance for non-US persons where permitted).

Identity is verified through documentary and non-documentary methods:

| Method | Description | When used |
|---|---|---|
| Non-documentary | Database match of name, DOB, address, and SSN against credit bureau and identity data sources | Every application |
| Documentary | Government-issued photo ID scan with liveness (selfie) check | When database match is incomplete or identity risk score is elevated |
| Manual review | Onboarding analyst review of documents and discrepancies | When automated checks fail or conflict |

Accounts may not be funded or used until CIP is complete. If identity cannot be verified within 10 calendar days of application, the application is closed and any initial deposit is returned to the originating account. Customers are shown the CIP notice in the application flow before submitting their information. CIP records, including a description of documents relied on and how discrepancies were resolved, are retained per Section 10.

## 3. Customer Risk Rating

Every customer receives a risk rating of low, medium, or high at onboarding, recalculated automatically when profile data or activity changes materially. The rating model weighs occupation, expected activity, product mix, geography, account age, and alert history.

| Risk rating | Typical profile | Periodic review |
|---|---|---|
| Low | Salaried US resident, payroll direct deposit, domestic activity only | Event-driven only |
| Medium | Higher expected cash or wire volume; self-employed; multiple linked accounts | Every 24 months |
| High | PEP, high-risk geography, cash-intensive business income, prior SAR | Every 12 months |

Approximately 82% of customers are rated low, 15% medium, and 3% high. An FIU analyst may raise a rating manually with a documented rationale; lowering a rating set to high by the model requires approval from the BSA Officer or Deputy BSA Officer. Customers rated high are subject to enhanced due diligence before account opening is completed.

## 4. Enhanced Due Diligence

Enhanced due diligence (EDD) is required for politically exposed persons (PEPs), customers with ties to high-risk geographies, customers whose expected activity materially exceeds their stated income, and any customer rated high.

EDD includes, at minimum: verification of source of funds and source of wealth; an adverse media search; a review of expected transaction patterns against stated occupation; and senior approval. For PEPs, the relationship must be approved by the BSA Officer before the account is opened, and the PEP flag remains on the account for at least 12 months after the person leaves public office.

High-risk geographies are maintained on a list owned by the BSA Officer and updated at least semiannually, drawing on international money laundering assessments and government advisories. Residents of comprehensively sanctioned jurisdictions are not eligible for accounts. EDD files must be completed within 15 business days of the trigger; if information is not obtained, the account is restricted to incoming transactions only, and the FIU evaluates whether to exit the relationship.

## 5. Currency Transaction Reports

Cash transactions over $10,000 require a Currency Transaction Report (CTR) within 15 days of the transaction. Ledgerline accepts cash only through its retail cash-deposit network partners, which transmit transaction-level data daily. Multiple cash transactions by or on behalf of the same person during one business day are aggregated; if the total exceeds $10,000, a CTR is required.

The FIU CTR team reviews the daily aggregation report each morning, confirms the conductor and beneficiary, and files the CTR electronically. The 15-day deadline is tracked in the case management system, with an alert at day 10 to the CTR team lead. Late or amended filings are logged and reported to the BSA Officer monthly.

Exemptions from CTR filing are not used at Ledgerline because its customer base is consumer-only. Staff must never advise a customer on how to avoid a CTR, and they may not decline a cash deposit because a CTR will be filed.

## 6. Structuring and Other Red Flags

Structuring is breaking up cash transactions to evade reporting requirements and is a crime regardless of the source of funds. The transaction monitoring system includes scenarios specific to structuring red flags, including:

- Multiple cash deposits just under $10,000 (for example, $9,000 to $9,999) within a rolling 10-day window;
- Cash deposits across several partner locations on the same day totaling more than $10,000;
- A customer asking how to avoid a report, or cancelling a deposit after learning a report will be filed;
- Deposits followed within 48 hours by outbound transfers of a similar amount.

Other red flags include rapid movement of funds through a new account (pass-through activity), many unrelated senders funding one account, peer-to-peer receipts inconsistent with stated occupation, and loan proceeds immediately sent to a third party. Frontline staff who notice red flags must submit an internal unusual activity referral through the referral form within 1 business day; they must not question the customer about suspected money laundering.

## 7. Transaction Monitoring and Alert Triage

The transaction monitoring system runs nightly across all deposit, card, and loan activity using 46 rule-based scenarios plus a machine-learning anomaly score. Alerts are generated into the case management system and assigned by queue.

The alert triage SLA is 5 business days from alert generation to disposition (closed as no further action or escalated to a case). Transaction-monitoring alerts with fraud model score 0.80+ are high priority and are assigned to the senior analyst queue; their target disposition is 2 business days within the overall 5 business day SLA. Alerts involving PEPs, sanctions-adjacent geographies, or prior SAR subjects are also high priority.

| Priority | Criteria | Target |
|---|---|---|
| High | Fraud model score 0.80+, PEP, prior SAR subject | 2 business days |
| Standard | All other alerts | 5 business days |

Scenario thresholds are tuned semiannually using below-the-line testing, and every change is approved by the BSA Officer. Quality assurance reviews 10% of closed alerts each month; an analyst whose QA error rate exceeds 5% in a month receives targeted coaching.

## 8. Suspicious Activity Reports

When a case investigation concludes that activity is suspicious, a suspicious activity report (SAR) is filed within 30 calendar days of initial detection of facts that may constitute a basis for filing. If no suspect has been identified on the date of initial detection, the deadline may be extended by an additional 30 days to identify a suspect, but the SAR must be filed no later than 60 calendar days after initial detection.

The SAR decision is recorded by the investigating analyst and approved by the BSA Officer or Deputy BSA Officer. Continuing activity is reviewed every 90 days after a SAR is filed, and a continuing SAR is filed within 120 days of the prior filing if the activity persists. Violations requiring immediate attention, such as ongoing terrorist financing, are reported to law enforcement by telephone immediately in addition to the SAR filing.

The FIU also evaluates whether to exit the customer. Exits after a SAR require BSA Officer approval and may proceed with 10 days' account closure notice unless law enforcement has requested that the account remain open in writing.

## 9. Confidentiality and Tipping-Off Prohibition

The existence of a SAR, and any information that would reveal whether a SAR was filed or is being considered, is strictly confidential. The tipping-off prohibition means no employee may disclose to the customer, or to anyone outside those with a need to know, that a SAR has been filed or that activity is under investigation.

Customer-facing staff must use neutral scripts when restricting or closing an account for AML reasons, for example: "We've completed a review of your account and have decided to close it in accordance with our account agreement." Staff may not speculate about reasons. Requests from third parties for SAR information, including subpoenas, are forwarded unanswered to the BSA Officer the same business day. SAR documents are stored in a restricted case folder accessible only to the FIU, the BSA Officer, and Legal.

## 10. Record Retention and Independent Testing

BSA records, including CIP records, CTRs, SARs and their supporting documentation, EDD files, and alert dispositions, are subject to record retention of 5 years. CIP identifying information is retained for 5 years after the account is closed; SARs and supporting documentation are retained for 5 years from the filing date. Records are stored in the compliance archive with access logging, consistent with the Information Security and Data Handling Policy.

Independent testing of the BSA/AML program is performed annually and covers CIP, risk rating, monitoring scenario coverage, SAR and CTR timeliness, and training. Findings are tracked to remediation by the BSA Officer, with high-rated findings due within 90 days.
