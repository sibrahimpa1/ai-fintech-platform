---
id: information-security-policy
title: Information Security and Data Handling Policy
doc_type: policy
owner: Information Security
effective_date: 2026-02-01
version: "6.3"
---

# Information Security and Data Handling Policy

## 1. Purpose, Scope, and Ownership

This policy defines how Ledgerline Financial, Inc. protects the confidentiality, integrity, and availability of information and the systems that process it. It applies to all employees, contractors, interns, and third parties ("workforce members") who access Ledgerline systems or data, on any device and from any location, including cloud environments operated on Ledgerline's behalf.

The Chief Information Security Officer (CISO) owns this policy and is accountable for the information security program. The policy is approved by the Technology and Security Committee and reviewed at least annually. Supporting standards (for example, the Cryptography Standard, the Logging Standard, and the Secure Development Standard) provide detailed requirements and must be consistent with this policy.

Every workforce member completes security awareness training within 14 days of starting and annually thereafter, and acknowledges this policy in writing. Phishing simulations are run monthly; anyone who fails three simulations in 12 months completes remedial training and their manager is notified.

## 2. Data Classification

All Ledgerline information is assigned one of four classification levels. The data owner sets the classification; when in doubt, the higher classification applies.

| Classification | Definition | Examples |
|---|---|---|
| Public | Approved for public release | Published fee schedule, marketing pages, press releases |
| Internal | General business information, low harm if disclosed | Org charts, internal procedures, meeting notes |
| Confidential | Sensitive business or customer information | Customer names and contact details, loan applications, vendor contracts, unreleased financial results |
| Restricted | Highest sensitivity; disclosure causes severe harm or regulatory breach | SSNs, account numbers, card numbers, authentication secrets, SAR information, encryption keys |

SSNs, account numbers and card numbers are Restricted, along with full dates of birth combined with name, biometric templates, and any credential or key material. Restricted data may only be stored in systems approved for Restricted data in the system inventory. Restricted data may not be copied to spreadsheets, chat tools, personal email, or local devices. Confidential data may be shared internally on a need-to-know basis and externally only under a contract with confidentiality terms.

## 3. Encryption and Key Management

All Ledgerline data must be encrypted using AES-256 at rest and TLS 1.2+ in transit, without exception for internal networks. TLS 1.0 and 1.1 and all SSL versions are disabled. Certificates are issued by the internal certificate authority or an approved public CA and have a maximum validity of 398 days.

In addition to storage-level encryption, Restricted fields are encrypted at field level within databases and data stores, so that database administrators and analytics users cannot see plaintext values. Field-level encryption uses keys distinct from the storage encryption keys. Applications decrypt Restricted fields only when needed for a specific business function, and display masked values by default (for example, only the last four digits of an account or card number).

Encryption keys are managed in a hardware security module or the approved cloud key management service. Data encryption keys are rotated at least every 12 months; key encryption keys at least every 24 months. No individual may hold full access to both key material and the encrypted data store. Keys are never stored in source code or configuration files.

## 4. Access Control

Access is granted through role-based access with least privilege: each role receives only the permissions needed for its job functions, and access is requested through the identity governance system with manager and system-owner approval. Shared accounts are prohibited except for documented service accounts, which must have a named owner and credentials stored in the secrets vault.

MFA is required for all workforce accounts, including email, VPN, cloud consoles, source code repositories, and every production system. Phishing-resistant MFA (hardware security keys or platform authenticators) is required for administrators and for any access to Restricted data. SMS-based codes are not permitted for workforce accounts.

Managers and system owners complete quarterly access reviews, certifying or revoking each user's access. Reviews not completed within 15 business days of launch result in the access being suspended. Access is removed within 4 hours of an involuntary termination and by the end of the last working day for voluntary departures. Privileged access to production is granted just-in-time for a maximum of 8 hours per session and requires a linked change or incident ticket.

## 5. Logging and Monitoring

Systems that process Confidential or Restricted data must log authentication events, privilege changes, access to Restricted data, configuration changes, and administrative actions. Logs are forwarded in near real time to the security information and event management (SIEM) platform, which is monitored 24x7 by the Security Operations Center.

Audit logs are retained 7 years and must be tamper-evident. Tamper evidence is achieved through write-once storage and cryptographic hash chaining, and any gap or integrity failure in the log stream generates a high-severity alert. Logs must not contain Restricted data in plaintext; applications must mask SSNs, account numbers, and card numbers before writing log entries.

Clock synchronization to an approved time source is required for all systems so that logs can be correlated. Security monitoring use cases are reviewed quarterly by the Security Operations Center lead.

## 6. Secure Development and Environment Separation

Production, staging, and development environments are logically separated, with separate accounts, networks, and credentials. Developers do not have standing access to production.

Production data is never used in development or testing environments. Development and test environments must use synthetic data or data that has been irreversibly de-identified through the approved masking pipeline and verified by Data Governance. Requests to use de-identified production-derived datasets are approved by the data owner and the CISO's delegate.

All code changes require peer review and must pass automated static analysis, dependency vulnerability scanning, and secrets scanning before merge. Critical vulnerabilities in internet-facing systems must be remediated within 7 days, high within 30 days, medium within 90 days. Annual penetration testing is performed by an independent firm on all customer-facing applications.

## 7. AI and Large Language Model Usage

Ledgerline permits the use of approved AI and large language model (LLM) tools under the following rules, which apply to vendor-hosted models, internally hosted models, and AI features embedded in third-party software:

- Only AI tools listed in the approved AI tools register may be used for Ledgerline work. Using unapproved consumer AI tools with Internal, Confidential, or Restricted data is prohibited.
- Restricted data must be masked before being sent to any third-party model provider. Masking replaces SSNs, account numbers, card numbers, and similar fields with tokens or redaction markers before the request leaves Ledgerline's environment.
- Confidential data may be sent only to providers under contract that prohibits training on Ledgerline data and limits retention to 30 days or less.
- Model outputs used in credit or payment decisions must be reviewed by a human when the policy requires approval. For example, where the Consumer Credit Policy requires a Senior Credit Officer approval, or the Accounts Payable & Vendor Payments Policy requires a Payments Approver, an AI recommendation never substitutes for that approval.
- All AI interactions are logged, including the prompt, retrieved context, model and version, output, and the user, and are retained under the audit log requirements in Section 5.
- AI-generated responses that cite internal policy must include a reference to the source document so a reviewer can verify the answer.

New AI use cases are assessed by the AI Governance Working Group, which includes Information Security, Model Risk Management, Compliance, and Legal, before production use.

## 8. Incident Response

Any workforce member who suspects a security incident, such as a lost device, a phishing compromise, unauthorized access, or data sent to the wrong recipient, must notify Security within 1 hour of discovery through the security hotline or the incident reporting channel. Reporting should not be delayed to gather more facts.

The Incident Response team classifies incidents by severity:

| Severity | Example | Response lead |
|---|---|---|
| SEV-1 | Confirmed compromise of Restricted data or critical system outage | CISO, executive incident commander |
| SEV-2 | Suspected unauthorized access to Confidential data | Incident Response Manager |
| SEV-3 | Contained malware, policy violation without data exposure | Security Operations Center analyst |

For SEV-1 incidents the executive team is briefed within 4 hours, and Legal assesses regulatory notification obligations. Customer notification follows state law and applicable federal requirements, coordinated by Legal and Compliance; notification to the primary regulator, where required, is made within 36 hours of determining that a notification incident has occurred. A post-incident review is completed within 10 business days of closing any SEV-1 or SEV-2 incident.

## 9. Third-Party and Vendor Security

Vendors that store, process, or access Confidential or Restricted data must pass a security risk assessment before contract signature. Vendor risk assessments are performed annually for Critical and High vendors, and include review of an independent assurance report (for example, a SOC 2 Type II report) or a completed security questionnaire with evidence.

Contracts must require the vendor to notify Ledgerline of any security incident affecting Ledgerline data within 24 hours, to support Ledgerline audits, and to return or destroy data at contract end. Vendors may not subcontract processing of Restricted data without Ledgerline's written approval. Vendor Management maintains the vendor inventory jointly with Finance Operations.

## 10. Exceptions and Enforcement

Exceptions to this policy require a documented risk acceptance approved by the CISO; exceptions involving Restricted data also require approval by the Chief Risk Officer. Exceptions are granted for a maximum of 12 months and must include compensating controls and a remediation plan. The exception register is reported to the Technology and Security Committee quarterly.

Violations of this policy may lead to disciplinary action up to and including termination, and may be reported to law enforcement where unlawful activity is suspected.
