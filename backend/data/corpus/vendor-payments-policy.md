---
id: vendor-payments-policy
title: Accounts Payable & Vendor Payments Policy
doc_type: policy
owner: Finance Operations
effective_date: 2026-04-01
version: "3.1"
---

# Accounts Payable & Vendor Payments Policy

## 1. Purpose and Scope

This policy governs how Ledgerline Financial, Inc. onboards vendors, processes invoices, and releases payments to third parties. It covers all disbursements from corporate operating accounts by ACH, wire, check, or virtual card, including payments to technology providers, marketing agencies, professional services firms, landlords, and contractors. It does not cover payroll, customer refunds, loan disbursements, or intercompany transfers, which are governed by their own procedures.

The policy is owned by Finance Operations and approved by the Chief Financial Officer. Accounts Payable (AP) administers the day-to-day process; Treasury owns bank connectivity and wire release; Compliance owns sanctions screening; Internal Audit tests controls annually.

Every employee who requests, receives, approves, or pays for goods and services must follow this policy. Violations, including splitting purchases to avoid approval thresholds, are escalated to the Controller and may result in disciplinary action.

## 2. Vendor Onboarding

A vendor must be set up in the vendor master file before any invoice can be entered. Vendor setup requires a completed W-9 (or W-8 for foreign vendors), a signed contract or accepted order form, bank account details on the vendor's letterhead or through the vendor portal, and a business owner at Ledgerline who sponsors the relationship.

Before activation, Vendor Management performs a risk tiering:

| Risk tier | Criteria | Required review |
|---|---|---|
| Critical | Access to Restricted data or customer-facing service | Security assessment, financial review, annual reassessment |
| High | Annual spend above $250,000 or access to Confidential data | Security questionnaire, annual reassessment |
| Standard | All others | Sanctions and identity checks only |

All new vendors are screened against sanctions lists before activation. A vendor master record cannot be created and approved by the same person. Vendors inactive for 18 months are automatically deactivated and must be re-verified before reuse.

## 3. Purchase Orders and Three-Way Match

Every invoice needs a purchase order. POs must be raised and approved in the procurement system before the commitment is made to the vendor; after-the-fact POs are tracked as exceptions and reported monthly to the Controller. Recurring services may use a blanket PO valid for up to 12 months.

AP performs a 3-way match (PO, receipt, invoice) before an invoice is eligible for payment. The receipt is the goods-received or services-accepted confirmation recorded by the requester in the procurement system.

The match tolerance is 2% or $250, whichever is lower. For example, on a $5,000 PO the tolerance is $100 (2%), while on a $40,000 PO the tolerance is $250. Invoices outside tolerance are placed on match-exception hold and returned to the requester, who must either obtain a corrected invoice or amend the PO with the original PO approver's sign-off. AP may not adjust an invoice amount to force a match.

Invoices with no matching receipt after 10 business days are escalated to the requester's manager.

## 4. Invoice Approval Thresholds

All invoices are reviewed and entered by an AP clerk. Additional approval depends on amount:

| Invoice amount | Required approval |
|---|---|
| Up to $10,000 | AP clerk (after successful 3-way match) |
| $10,000.01-$100,000 | AP clerk + Payments Approver |
| $100,000.01-$500,000 | AP clerk + Payments Approver + Controller |
| Above $500,000 | AP clerk + Payments Approver + Chief Financial Officer |

Invoices above $10,000 require approval by a Payments Approver in addition to the AP clerk. Payments Approvers are designated in writing by the Controller, and the list is reviewed quarterly. Approval limits are enforced by the AP system and cannot be overridden manually.

Splitting an invoice or purchase into smaller amounts to stay below a threshold is prohibited. AP runs a weekly report of multiple invoices from the same vendor whose combined value within 30 days crosses an approval threshold.

## 5. Vendor Bank Account Changes

Requests to change vendor bank details are the most common vector for payment fraud and receive heightened controls. Any new or changed vendor bank account requires callback verification to a known phone number and approver sign-off. A "known" phone number is one already in the vendor master file or in the signed contract; numbers provided in the change request itself, in an email signature, or on a new invoice may never be used for the callback.

The callback must be performed by a member of Vendor Management who did not receive the change request. The caller records the date, time, number dialed, and the name and title of the vendor contact who confirmed the change. A Payments Approver then signs off in the vendor master workflow.

The first payment to a changed account is held 24 hours after the change is approved, giving the vendor's prior contact time to flag an unauthorized change. Treasury may not release the hold early, including for urgent wires. Any change requested by email only, or accompanied by pressure to pay urgently, must be reported to Security as a suspected business email compromise.

## 6. Duplicate Payment Prevention

The AP system runs a duplicate invoice check at entry and again before each payment run. An invoice is flagged as a potential duplicate if it has the same vendor + invoice number as an existing invoice, or the same vendor + amount within 7 days of another invoice. Invoice numbers are normalized before comparison by removing spaces, dashes, and leading zeros.

Flagged invoices are held until an AP clerk who did not enter the original invoice reviews both documents and either rejects the duplicate or documents why both are valid (for example, two identical monthly subscription charges). Overrides are logged and reviewed monthly by the AP Manager.

If a duplicate payment is discovered after release, AP must request recovery from the vendor within 5 business days and record a receivable. Unrecovered duplicates older than 90 days are escalated to the Controller.

## 7. Sanctions Screening

Ledgerline performs sanctions screening of every payee before every payment, not just at onboarding. Screening runs automatically on the payee name, address, and bank country when the payment batch is created and again immediately before release.

A name match score of 0.85 or higher is a potential hit that blocks payment and goes to Compliance. The payment remains blocked until a Compliance analyst documents whether the match is a false positive. Matches scoring 0.70 to 0.84 are logged for weekly sampling but do not block payment.

Compliance must disposition a blocked payment within 2 business days. A confirmed match is escalated to the BSA Officer, and the payment is rejected or blocked according to sanctions regulations. Finance staff may not contact the vendor about the reason for the block. Payments to vendors with a bank or address in a comprehensively sanctioned jurisdiction are prohibited regardless of match score.

## 8. Payment Terms and Scheduling

Standard terms are net 30 from the invoice date, unless the contract specifies otherwise. Terms shorter than net 15 require Controller approval. Early payment discounts (for example, 2/10 net 30) are taken when the annualized return exceeds Ledgerline's short-term funding cost, as published monthly by Treasury.

AP runs two scheduled ACH payment runs each week, on Tuesday and Thursday. Checks are issued only when the vendor cannot accept electronic payment, and only in the Thursday run. Virtual card payments are preferred for vendors that accept them.

Wire requests must be submitted through the payments platform; email requests are not accepted. The cutoff for same-day wires is 3:00 PM Pacific. Wires approved after the cutoff are released on the next business day. International wires require an additional review of beneficiary bank details and are subject to the same 3:00 PM Pacific cutoff.

## 9. Segregation of Duties

Ledgerline enforces segregation of duties throughout the procure-to-pay cycle. The person who creates a payment cannot approve it. In addition:

- The requester who raises a PO cannot record the receipt for the same PO when the PO exceeds $10,000;
- Users who maintain the vendor master file cannot enter invoices or release payments;
- Treasury staff who release wires cannot create vendors or approve invoices;
- No single user may hold both "payment create" and "payment approve" roles in the payments platform.

The system enforces these conflicts through role design. Any temporary conflicting access (for example, during staff absences) requires Controller approval, may last no longer than 10 business days, and is reviewed by Internal Audit. Access to AP and payments systems is recertified quarterly as part of the access reviews required by the Information Security and Data Handling Policy.

## 10. Exceptions, Monitoring, and Records

Exceptions to this policy require written approval from the Controller, and exceptions involving bank account change controls or sanctions screening are not permitted. AP produces a monthly controls dashboard showing match exceptions, after-the-fact POs, duplicate flags, blocked payments, and days payable outstanding (target: 28-32 days).

Invoices, approvals, callback records, and screening results are retained for 7 years. Internal Audit tests a sample of 40 payments per quarter for compliance with the 3-way match, approval thresholds, and segregation of duties. Findings are reported to the Audit Committee.
