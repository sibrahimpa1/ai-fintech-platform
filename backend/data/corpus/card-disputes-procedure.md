---
id: card-disputes-procedure
title: Card Disputes and Chargebacks Procedure
doc_type: procedure
owner: Card Operations
effective_date: 2026-05-01
version: "2.4"
---

# Card Disputes and Chargebacks Procedure

## 1. Purpose and Scope

This procedure describes how Ledgerline Financial, Inc. receives, investigates, and resolves disputes raised by customers on Ledgerline debit card transactions, and how Card Operations pursues chargebacks with the card network. It applies to signature, PIN, contactless, card-not-present, and digital-wallet transactions on consumer debit cards. ACH and peer-to-peer transfer errors follow the Electronic Payment Errors Procedure.

The Card Disputes team within Card Operations owns this procedure. Customer Support is responsible for intake; Fraud Operations handles disputes that involve account takeover or identity theft; Finance approves write-offs above the dispute team's authority. The procedure is reviewed annually and whenever card network rules change.

## 2. Dispute Intake

Customers may dispute within 60 days of statement date, meaning within 60 days after the date Ledgerline sent or made available the statement on which the transaction first appeared. Disputes may be submitted in the app (preferred), by chat, by phone, or by secure message. Oral disputes are accepted; Ledgerline does not require written confirmation before starting an investigation.

At intake, the agent or app flow captures: the transaction(s) disputed, the dispute reason, whether the customer still has the card, whether the customer recognizes the merchant, and any contact the customer has had with the merchant. If the customer reports the card lost or stolen or reports unrecognized transactions, the card is blocked immediately and a replacement is issued at no cost.

Disputes received after the 60-day window are still logged. Card Operations evaluates whether extenuating circumstances (for example, extended hospitalization) justify accepting the late dispute, and documents the decision. A dispute case number is provided to the customer at intake.

## 3. Provisional Credit

If the investigation cannot be completed within 10 business days, Ledgerline issues provisional credit within 10 business days of receiving the dispute, for the full disputed amount including any related fees. The customer is notified of the provisional credit within 2 business days of it posting, and the customer has full use of the funds.

Provisional credit may be withheld only in the following situations, each documented in the case:

- The account was opened within 30 days of the first disputed transaction (new account), in which case provisional credit is issued within 20 business days;
- The dispute was submitted orally and the customer was asked to, but did not, provide requested supporting information within 10 business days, where permitted.

Provisional credit is not issued for disputes resolved in the customer's favor within the first 10 business days, because final credit posts instead. Reversal of provisional credit after an investigation finds no error requires 5 business days' advance notice to the customer, and Ledgerline honors checks and preauthorized payments up to the reversed amount for 5 business days after the notice.

## 4. Investigation Timelines

Investigations must be completed within 45 days of receiving the dispute when provisional credit has been issued. The extended timeline is 90 days for new accounts (opened within 30 days of the first disputed transaction), foreign transactions (initiated outside the United States), and point-of-sale transactions.

| Situation | Provisional credit by | Investigation complete by |
|---|---|---|
| Standard dispute | 10 business days | 45 days |
| New account (open under 30 days) | 20 business days | 90 days |
| Foreign transaction | 10 business days | 90 days |
| Resolved without provisional credit | Not applicable | 10 business days |

The investigating analyst reviews authorization data, device and location signals, prior transaction history with the merchant, the customer's statement, and merchant evidence. When the investigation finds that an error occurred, the account is corrected within 1 business day of the determination. Results are communicated to the customer within 3 business days of completion, and if no error is found, the explanation must include the customer's right to request the documents relied on.

## 5. Chargeback Reason Codes

When the investigation supports it, Card Operations files a chargeback with the card network to recover the funds from the merchant's bank. Ledgerline groups network reason codes into four internal categories:

| Internal code | Category | Typical evidence |
|---|---|---|
| CB-10 | Fraud (unauthorized transaction) | Customer affidavit, device mismatch, card in customer's possession |
| CB-20 | Not received (merchandise or services) | Expected delivery date, proof of contact with merchant |
| CB-30 | Not as described (or defective) | Description of the defect, return attempt, merchant listing |
| CB-40 | Duplicate (processing error) | Both transaction records showing same amount and merchant |

For not received and not as described disputes, the customer should first attempt to resolve the matter with the merchant, but Ledgerline does not require proof of merchant contact before starting the investigation. Chargebacks must be filed within the card network's filing window, generally 120 days from the transaction date. Merchant representments are reviewed within 10 days of receipt; Ledgerline pursues pre-arbitration only when the disputed amount exceeds $100.

## 6. Fraud Disputes and Customer Liability

Unauthorized transaction disputes (CB-10) are coordinated with Fraud Operations. The customer is asked to confirm whether the card was lost, stolen, or still in their possession, and whether anyone else had permission to use it.

Ledgerline offers a zero liability guarantee for unauthorized debit card transactions reported within 60 days of statement date. For reports after 60 days, Ledgerline still investigates and applies applicable regulatory liability limits. Transactions authorized by the customer, including those made by a person the customer gave the card to, are not unauthorized even if the customer later regrets the purchase.

If a dispute reveals a pattern of fraud (for example, a merchant compromise affecting more than 25 Ledgerline cards), Fraud Operations opens a merchant-level case and may reissue all affected cards proactively. Repeated fraud claims by the same customer (three or more in 12 months) are referred to Fraud Operations for first-party fraud review.

## 7. Write-Off Authority

When a chargeback is lost, not available, or not cost-effective, the disputed amount is written off as an operational loss after the customer has been credited. Write-off authority limits are:

| Role | Per-dispute write-off limit |
|---|---|
| Dispute Analyst | Up to $500 |
| Dispute Team Lead | Up to $2,500 |
| Card Operations Manager | Up to $10,000 |
| Director of Card Operations | Up to $25,000 |
| Chief Financial Officer | Above $25,000 |

Write-offs are aggregated per case, not per transaction; splitting a case to stay within a lower limit is prohibited. Disputes under $25 for which no chargeback right exists may be written off by the analyst without pursuing the merchant. Finance reviews dispute write-offs monthly, and total write-offs above $150,000 in a calendar month are reported to the Operational Risk Committee.

## 8. Customer Communication Templates

All customer communications use templates approved by Compliance. Agents may personalize the greeting and the transaction details but may not change legal content.

- **DSP-01 Acknowledgment:** sent at intake with case number, transactions disputed, and expected timelines.
- **DSP-02 Provisional credit:** confirms the amount and date credited and explains that the credit may be reversed if no error is found.
- **DSP-03 Request for information:** lists documents requested and the 10 business day response window.
- **DSP-04 Resolved in customer's favor:** confirms final credit and closure.
- **DSP-05 No error found:** explains the finding, the reversal date (at least 5 business days after the notice), and the customer's right to request documents.
- **DSP-06 Chargeback update:** used only when the customer asks; never shares merchant bank details.

Templates are sent in the app inbox and by email. Customers who have selected Spanish receive translated templates.

## 9. Quality Assurance and Reporting

Card Operations QA reviews 5% of closed dispute cases each month, plus every case closed with a write-off above $2,500. Key metrics reported monthly to the Operational Risk Committee include volume by reason code, average days to provisional credit, percentage of investigations closed within the 45-day and 90-day windows (target: 99.5%), chargeback win rate, and write-off totals.

Any case that misses a regulatory deadline is logged as a compliance exception, the customer receives final credit for the disputed amount if the deadline missed was the investigation deadline, and Compliance is notified within 1 business day. Dispute records are retained for at least 2 years after resolution, or longer if required by litigation hold.
