---
id: credit-policy
title: Consumer Credit Policy
doc_type: policy
owner: Credit Risk
effective_date: 2026-07-01
version: "4.2"
---

# Consumer Credit Policy

## 1. Purpose and Scope

This policy sets the standards under which Ledgerline Financial, Inc. ("Ledgerline") originates unsecured consumer personal loans. It applies to every application received through the Ledgerline mobile app, the web application, and the partner referral channel, regardless of whether the decision is made by the automated decision engine or by a human underwriter. The policy is owned by Credit Risk and approved annually by the Board Risk Committee; version 4.2 supersedes version 4.1 (effective January 1, 2026).

The policy does not cover credit cards, secured loans, small business lending, or the overdraft protection line, each of which has a separate product policy. Where a product procedure conflicts with this policy, this policy controls unless the Chief Credit Officer has approved a written exception.

All underwriters, credit analysts, decision-engine engineers, and partner-channel managers must complete annual training on this policy by March 31 of each year. Completion is tracked in the learning management system and reported to the Credit Risk Committee each quarter. Staff who have not completed training lose manual decisioning rights until they do.

## 2. Product Parameters

Ledgerline offers fixed-rate, fully amortizing unsecured personal loans with the following parameters:

| Parameter | Standard |
|---|---|
| Loan amount | $1,000 to $75,000 |
| Term | 12-60 months |
| Rate type | Fixed for the life of the loan |
| Payment frequency | Monthly (bi-weekly available on request) |
| Prepayment penalty | None |
| Origination fee | 0%-6%, set by pricing tier |

Terms are offered in 12-month increments (12, 24, 36, 48, and 60 months). Loans of $5,000 or less are capped at a 36-month term to limit total interest cost relative to principal. Loan purposes accepted include debt consolidation, home improvement, major purchases, medical expenses, and moving costs. Loan proceeds may not be used for post-secondary tuition, the purchase of securities or digital assets, gambling, or any business purpose.

An applicant may hold no more than two open Ledgerline personal loans at a time, and the combined outstanding principal across all Ledgerline personal loans may not exceed $75,000.

## 3. Eligibility Requirements

To be eligible, an applicant must be at least 18 years old (19 in states where the age of majority is higher), a US citizen or permanent resident, and reside in a state where Ledgerline is licensed to lend. The applicant must have a valid Social Security number and a verifiable US residential address; PO boxes are not accepted as the primary address.

**Credit score.** The minimum credit score is 640, measured on the bureau score pulled at application. Applications below 640 are declined automatically and are not eligible for exception. If the applicant has a thin file (fewer than three tradelines), the score must still be at or above 640 and the file is routed to manual underwriting.

**Employment.** Applicants must show a minimum 6 months continuous employment with their current employer or in the same line of work with no gap longer than 30 days. Self-employed applicants must document 2 years self-employment with tax returns (personal returns with all schedules for the two most recent tax years). Retirees and applicants with fixed income (pension, Social Security, annuity) are eligible with an award letter in place of employment history.

**Bankruptcy and collections.** Any bankruptcy discharged within the last 48 months, or any open bankruptcy, results in a decline. Collection accounts with a combined balance above $2,500 opened in the last 24 months must be paid or settled before funding.

## 4. Debt-to-Income Standards

Debt-to-income (DTI) is calculated as total monthly debt payments, including the proposed Ledgerline payment, divided by verified gross monthly income. Monthly debt includes housing payments (rent or mortgage including taxes and insurance), minimum payments on revolving accounts, installment payments, auto leases, and court-ordered obligations such as child support. Debts being refinanced by the new loan are excluded once the payoff is disbursed directly to the creditor.

The maximum debt-to-income (DTI) ratio is 43%. No loan may be approved with a DTI above 43%, and this limit is not eligible for exception.

Applicants with DTI between 36% and 43% need compensating factors. At least one of the following must be documented in the decision record:

- Liquid reserves equal to at least 6 months of the proposed loan payment;
- Credit score of 720 or higher;
- At least 24 months of on-time payment history on a prior Ledgerline loan;
- Debt consolidation that reduces the applicant's total monthly debt payment by at least 10%;
- Residual income (after all debts and estimated living expenses) of at least $2,000 per month.

Applications at or below 36% DTI require no compensating factors. The decision engine flags the 36%-43% band automatically and requires the reviewer to select the compensating factor from a picklist before approval can be recorded.

## 5. Income and Identity Verification

Stated income must be verified before funding for every loan above $10,000 and for any applicant the decision engine flags as high risk. Below $10,000, verification may be waived if the applicant's income is confirmed through a connected payroll or bank-data source.

Acceptable income verification documents:

| Applicant type | Acceptable documents |
|---|---|
| Salaried / hourly | Two most recent pay stubs (dated within 45 days) and most recent W-2 |
| Self-employed | Personal tax returns for 2 most recent years with all schedules; year-to-date profit and loss statement |
| Retired / fixed income | Pension, Social Security, or annuity award letter; 2 most recent bank statements showing deposits |
| Any | Verified payroll data connection or 3 months of connected bank transaction data |

Identity is verified through the customer identification process described in the BSA/AML and KYC Procedures. Underwriters may not override a failed identity verification; such applications are referred to the Fraud Operations team.

Documents must be uploaded through the secure document portal. Documents received by email must be moved to the portal and deleted from the mailbox within one business day.

## 6. Pricing Tiers

Pricing is determined by the applicant's credit score at application, then adjusted within the tier range for term, DTI, and relationship factors. Existing Ledgerline checking customers with direct deposit of at least $1,000 per month receive a 0.25 percentage point APR discount, applied within the tier range.

| Tier | Credit score | APR range | Origination fee |
|---|---|---|---|
| Tier A | 760+ | 7.99%-10.99% | 0%-2% |
| Tier B | 700-759 | 11.49%-15.99% | 2%-4% |
| Tier C | 640-699 | 16.49%-24.99% | 4%-6% |

APR quoted to the customer includes the origination fee. Within a tier, terms of 48 months or longer price at least 1.00 percentage point above the 12-month rate for the same applicant. Pricing grids are reviewed by the Pricing Committee monthly, and any change to tier ranges requires Chief Credit Officer approval and 15 days' notice to Product and Compliance before taking effect.

No loan may be priced outside its tier range. Underwriters have no discretion over APR; rate changes after offer are allowed only to correct a data error.

## 7. Approval Authority

Approval authority is tiered by loan amount and decision path:

| Loan amount | Automated approval | Manual approval authority |
|---|---|---|
| $1,000-$25,000 | Permitted | Underwriter I |
| $25,001-$50,000 | Permitted for Tier A and B | Underwriter II |
| $50,001-$75,000 | Not permitted | Senior Credit Officer |

Loans above $50,000 require approval by a Senior Credit Officer, even when every other criterion is met. The Senior Credit Officer must document the review in the loan origination system before funding.

Automated approval is blocked, and the application routed to manual review, in any of these cases: a fraud model score at or above 0.80; more than 3 NSF (non-sufficient funds) events in the last 90 days on any connected bank account; a thin credit file; a DTI in the 36%-43% band with no compensating factor auto-detected; or an address mismatch between bureau and application.

Applications with a fraud model score at or above 0.80 go to Fraud Operations first and may only return to underwriting once fraud has been cleared. An approval generated by an AI-assisted recommendation must be confirmed by a human approver whenever this policy requires manual approval, consistent with the Information Security and Data Handling Policy.

## 8. Adverse Action and Customer Notices

When an application is declined, approved on less favorable terms than requested, or withdrawn by Ledgerline due to incomplete information, the applicant must receive an adverse action notice within 30 days of the decision. The notice states the principal reasons for the action (up to four), the credit bureau used, the applicant's right to a free copy of the credit report within 60 days, and the applicant's right to dispute inaccurate information.

Reason codes are generated by the decision engine and must map to the approved reason-code library maintained by Compliance. Free-text reasons are not permitted. Counteroffers (for example, a lower amount or a shorter term) count as adverse action unless the applicant accepts the counteroffer.

Incomplete applications receive a notice of incompleteness and have 30 days to provide missing items. If the items are not received, the application is withdrawn and an adverse action notice is issued. Compliance samples 50 adverse action notices per month for accuracy and timeliness.

## 9. Exceptions Process

Exceptions are deviations from a policy standard that management may approve with documented justification. The following standards are hard limits and cannot be excepted: the minimum credit score of 640, the maximum DTI of 43%, the $75,000 maximum loan amount, and the fraud block at a score of 0.80.

Other standards, such as the employment history requirement, the collections threshold, or document recency, may be excepted. An exception request must include the standard being excepted, the mitigating factors, and the requester's recommendation. Authority is as follows:

- Loans up to $25,000: Credit Manager;
- Loans from $25,001 to $50,000: Senior Credit Officer;
- Loans above $50,000: Chief Credit Officer.

No more than 5% of monthly originations by count may be approved with an exception. Credit Risk reports the exception rate to the Credit Risk Committee monthly, and if the rate exceeds 5% for two consecutive months, exception authority below the Chief Credit Officer is suspended until the rate returns below the limit.

## 10. Bank Account Behavior and Fraud Controls

Where the applicant connects a bank account, the decision engine evaluates 90 days of transaction history. More than 3 NSF (non-sufficient funds) events in the last 90 days triggers manual review. Two or more returned loan payments at other lenders in the same period triggers the same review. Underwriters must document whether the NSF events reflect a one-time disruption (for example, a payroll delay) or a persistent pattern.

The fraud model produces a score from 0.00 to 1.00 for every application. Scores from 0.60 to 0.79 add step-up identity verification (a selfie match and document scan) but do not block automated approval. A fraud model score at or above 0.80 blocks automated approval and routes the file to Fraud Operations, which must complete its review within 2 business days.

Funding is made only to a deposit account in the applicant's name. A change to the disbursement account after approval requires re-verification of account ownership and resets the funding timeline by one business day.

## 11. Monitoring, Reporting, and Policy Review

Credit Risk monitors portfolio performance monthly, including vintage loss curves, roll rates, approval rates by tier, and the share of manual decisions. Early-warning triggers include a 30+ day delinquency rate above 4.0% for any monthly vintage at month six, or a Tier C approval share above 35% of monthly originations. A breach of either trigger requires a written analysis to the Credit Risk Committee within 10 business days.

Fair lending testing of approval rates, pricing, and exception usage is performed quarterly by Compliance. Model validation of the decision engine and fraud model is performed annually by Model Risk Management, with any material model change validated before deployment.

This policy is reviewed at least annually. Interim changes require approval from the Chief Credit Officer and notice to the Board Risk Committee at its next meeting.
