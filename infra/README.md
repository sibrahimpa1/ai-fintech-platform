# Ledgerline infrastructure (AWS, Terraform)

Production-style Terraform for **Ledgerline**, an AI FinTech operations platform. One container image (FastAPI on port 8000, also serving the built React frontend) runs on ECS Fargate behind an ALB and WAF. It uses RDS PostgreSQL 16 with pgvector, S3 for documents and WORM audit archives, Cognito for staff identity, and the Anthropic Claude API for LLM features.

> Status: portfolio project. Nothing here is deployed. The configuration passes `terraform fmt -check -recursive` and `terraform validate` (AWS provider 6.x).

## Layout

```
infra/terraform/
├── versions.tf               # Terraform >= 1.6, hashicorp/aws ~> 6.0
├── providers.tf              # region + default_tags
├── backend.tf                # S3 remote state (commented out)
├── variables.tf              # all inputs, with validation
├── main.tf                   # module wiring
├── outputs.tf
├── terraform.tfvars.example
└── modules/
    ├── network/     # VPC, 3-tier subnets x 2 AZs, NAT, flow logs, VPC endpoints
    ├── kms/         # CMKs: data (RDS/S3/ECR) and logs-secrets (Logs/Secrets Manager/SNS)
    ├── database/    # RDS PostgreSQL 16, TLS-only parameter group, SG
    ├── storage/     # S3: documents, audit (Object Lock), ALB access logs
    ├── auth/        # Cognito user pool, app client, role groups
    ├── secrets/     # Secrets Manager containers for app secrets
    ├── app/         # ECR, ECS cluster/task/service, autoscaling, ALB, WAF
    └── monitoring/  # CloudWatch alarms -> SNS
```

All resource names follow `${project}-${environment}-<purpose>`, e.g. `ledgerline-prod-alb`.

## Architecture

```mermaid
flowchart LR
    user([Staff browser]) -->|HTTPS| waf[AWS WAF<br/>managed rules + rate limit]
    waf --> alb

    subgraph vpc["VPC (2 AZs)"]
        subgraph public["Public subnets"]
            alb[Application Load Balancer<br/>TLS 1.3 / 1.2]
            nat[NAT gateway]
        end
        subgraph app["Private app subnets"]
            ecs[ECS Fargate service<br/>Ledgerline container, ARM64<br/>FastAPI + React]
            vpce[Interface endpoints<br/>Secrets Manager, ECR, Logs]
        end
        subgraph data["Private data subnets (no internet route)"]
            rds[(RDS PostgreSQL 16<br/>pgvector, Multi-AZ optional)]
        end
        s3gw[S3 gateway endpoint]
    end

    alb -->|:8000| ecs
    ecs -->|:5432 TLS| rds
    ecs --> vpce
    ecs --> s3gw
    s3gw --> docs[(S3 documents<br/>SSE-KMS, versioned)]
    s3gw --> audit[(S3 audit exports<br/>Object Lock COMPLIANCE)]
    ecs -->|HTTPS via NAT| nat
    nat --> anthropic[Anthropic Claude API]
    nat --> cognitojwks[Cognito JWKS]

    user -. SRP sign-in + MFA .-> cognito[Amazon Cognito<br/>user pool + groups]
    vpce --> sm[Secrets Manager]
    vpce --> ecr[ECR]
    vpce --> cw[CloudWatch Logs]
    alb -. access logs .-> albl[(S3 ALB logs)]
    kms{{KMS CMKs}} -. encrypts .-> rds & docs & audit & sm & cw
    cwalarms[CloudWatch alarms] --> sns[SNS topic -> email]
```

Request path: browser -> WAF -> ALB (HTTPS) -> ECS task in a private subnet -> RDS in a data subnet. The app verifies Cognito JWTs and reads roles from the `cognito:groups` claim (`analyst`, `approver`, `admin`, `auditor`).

## Security controls

How the configuration answers the questions a FinTech client's security review usually asks:

| Control area | What is implemented | Where |
|---|---|---|
| Encryption at rest | Customer-managed KMS keys with annual automatic rotation. RDS storage and Performance Insights, S3 documents and audit buckets (SSE-KMS, bucket keys), and ECR images use the **data** key. CloudWatch log groups, Secrets Manager secrets (including the RDS master secret) and the SNS topic use the **logs-secrets** key. Bucket policies deny uploads that request a different encryption type. | `kms`, `storage`, `database`, `app` |
| Encryption in transit | ALB HTTPS listener with `ELBSecurityPolicy-TLS13-1-2-2021-06`; HTTP 80 only redirects to HTTPS. RDS parameter `rds.force_ssl=1` rejects non-TLS DB connections. S3 bucket policies deny non-TLS requests and TLS < 1.2. AWS API calls go over TLS through VPC endpoints. | `app/alb.tf`, `database`, `storage` |
| Network isolation | Three subnet tiers. RDS sits in data subnets with no internet route, and its security group admits only the ECS service SG on 5432. Tasks run in private subnets with no public IP and accept traffic only from the ALB SG on 8000. The default security group is locked down. VPC flow logs (ALL traffic) go to an encrypted CloudWatch log group. | `network`, `database`, `app/ecs.tf` |
| Private access to AWS services | S3 gateway endpoint, plus interface endpoints for Secrets Manager, ECR (api + dkr) and CloudWatch Logs, so secrets, images and logs never traverse the NAT. | `network` |
| Least privilege | Separate execution and task roles, each scoped to specific ARNs. Execution role: pull from this one ECR repo, write to this one log group, read only these secrets, and KMS decrypt only via Secrets Manager or ECR. Task role: read/write on the documents bucket, `PutObject` only on the audit bucket (no read, no delete), and KMS only via S3. The trust policy is limited to ECS in this account (confused-deputy protection). No `*FullAccess` policies. | `app/iam.tf` |
| Secrets handling | No secret values in code, variables, plans or state. The RDS master password is generated and rotated by RDS (`manage_master_user_password`). App secrets are empty Secrets Manager containers whose values are set out-of-band. ECS injects them at task start (`secrets` / `valueFrom`), so they never appear in the task definition. | `secrets`, `database`, `app/ecs.tf` |
| WORM audit logs | The app writes a hash-chained audit log in PostgreSQL and exports events to an S3 bucket with **Object Lock in COMPLIANCE mode** (default 2555 days, about 7 years). Nobody can delete or shorten retention on a locked version until it expires, including the root user. This supports SEC 17a-4(f) / FINRA-style record retention. | `storage` |
| Web application firewall | WAFv2 web ACL on the ALB with the AWS Common, Known Bad Inputs and Amazon IP Reputation managed rule groups, plus a per-IP rate-based rule. The common set's 8 KB body-size rule is set to COUNT so document uploads still work. WAF logs go to CloudWatch with the `Authorization` and `Cookie` headers redacted. | `app/waf.tf` |
| Identity and MFA | Cognito pool with **mandatory TOTP MFA**, admin-only user creation (no self sign-up), a 14-character complex password policy with history, and threat protection (`ENFORCED`, PLUS tier). The public SPA client has no secret and uses SRP plus refresh tokens with revocation and short-lived (15 min) access/ID tokens. User-existence errors are suppressed. | `auth` |
| Container hardening | ARM64 Fargate. Read-only root filesystem (writable `/tmp` volume only), non-root UID 10001, all Linux capabilities dropped, ECS Exec disabled, ECR tags immutable with scan on push. | `app/ecs.tf`, `app/ecr.tf` |
| Resilience and recovery | 2 AZs, optional Multi-AZ RDS, optional one NAT per AZ, 14-day automated backups, final snapshot on delete, deletion protection on RDS, ALB and the Cognito pool. ECS deployment circuit breaker with automatic rollback. CPU target-tracking autoscaling. | `database`, `app` |
| Detection and monitoring | CloudWatch alarms for ALB target and ELB 5xx, p95 latency, ECS CPU, RDS CPU and RDS free storage, sent to an encrypted SNS topic. ECS Container Insights and RDS Enhanced Monitoring and Performance Insights are on. PostgreSQL logs (DDL, slow queries, connections) are exported to CloudWatch. | `monitoring`, `database`, `app` |

## Deploying

Prerequisites: an AWS account and credentials with admin rights for the first apply, Terraform >= 1.6, Docker with buildx, and an **issued ACM certificate** in the target region for your domain.

```bash
cd infra/terraform
cp terraform.tfvars.example terraform.tfvars   # edit region, cert ARN, email, etc.
# Optional: uncomment and configure backend.tf for remote state, then:
terraform init
```

### 1. Create the ECR repository and secrets first

The ECS service needs an image and secret values before tasks can start. Bootstrap the repository and secrets with a targeted apply:

```bash
terraform apply -target=module.app.aws_ecr_repository.this -target=module.secrets
```

### 2. Build and push the image (ARM64)

```bash
REGION=eu-west-1                                  # same as aws_region in terraform.tfvars
REPO=$(terraform output -raw ecr_repository_url)
TAG=0.1.0                                         # must match container_image_tag

aws ecr get-login-password --region "$REGION" \
  | docker login --username AWS --password-stdin "${REPO%%/*}"

docker buildx build --platform linux/arm64 -t "$REPO:$TAG" --push ../..
```

The image must run as UID 10001, listen on 8000, serve `GET /api/health`, and write only to `/tmp`.

### 3. Set secret values out-of-band

Values are entered with the AWS CLI so they never touch Terraform. Read them from a prompt or file, not from shell history:

```bash
read -rs ANTHROPIC_KEY
aws secretsmanager put-secret-value \
  --secret-id ledgerline/dev/anthropic-api-key \
  --secret-string "$ANTHROPIC_KEY"

aws secretsmanager put-secret-value \
  --secret-id ledgerline/dev/jwt-secret \
  --secret-string "$(openssl rand -base64 48)"

aws secretsmanager put-secret-value \
  --secret-id ledgerline/dev/field-encryption-key \
  --secret-string "$(openssl rand -base64 32)"
```

`terraform output app_secret_names` lists the exact names. `DB_PASSWORD` needs no action: RDS creates and rotates that secret.

### 4. Apply everything

```bash
terraform plan -out tfplan
terraform apply tfplan
```

Then point your DNS at `terraform output alb_dns_name` (CNAME or Route 53 alias), confirm the SNS subscription email, and create the first admin user:

```bash
POOL=$(terraform output -raw cognito_user_pool_id)
aws cognito-idp admin-create-user --user-pool-id "$POOL" --username admin@example.com \
  --user-attributes Name=email,Value=admin@example.com Name=email_verified,Value=true
aws cognito-idp admin-add-user-to-group --user-pool-id "$POOL" --username admin@example.com --group-name admin
```

### Database extension

`pgvector` is available on RDS PostgreSQL 16 but must be enabled per database. **`CREATE EXTENSION IF NOT EXISTS vector;` runs from the application's migrations** at startup or deploy, not from Terraform. The DB has no public endpoint, so Terraform's PostgreSQL provider could not reach it anyway.

### Rolling out a new version

Push a new immutable tag, set `container_image_tag`, and run `terraform apply`. ECS performs a rolling deployment, and the circuit breaker rolls back automatically if the new tasks fail health checks.

## Cost notes (rough, small dev setup)

Approximate on-demand prices for `eu-west-1` / `us-east-1`, 730 h/month, light traffic. Check the AWS Pricing Calculator before relying on these numbers.

| Item | Assumption | ~USD/month |
|---|---|---|
| ECS Fargate (ARM64) | 2 tasks x 1 vCPU / 2 GB | 60 |
| RDS PostgreSQL | db.t4g.medium Single-AZ, 50 GB gp3, PI 7-day free tier | 60-70 |
| NAT gateway | 1 (single_nat_gateway = true), plus a little data | 35 |
| Interface VPC endpoints | 4 endpoints x 2 AZs | 60 |
| ALB | 1 ALB, low LCU | 20 |
| WAF | 1 web ACL + 4 rules + requests | 10 |
| KMS | 2 CMKs + requests | 2-3 |
| Secrets Manager | 4 secrets (3 app + RDS master) | 2 |
| Cognito | PLUS tier is billed per MAU; a few staff users | < 5 |
| CloudWatch | logs, Container Insights, alarms | 10-20 |
| S3 | small volumes | < 5 |
| **Total** | | **~ $270-300** |

Ways to cut dev cost: set `cognito_advanced_security_mode = "OFF"` (ESSENTIALS tier), run a single task, or drop the interface endpoints and route through the NAT (a security trade-off). Prod with Multi-AZ RDS, one NAT per AZ and larger instances is typically $600-1,000+ before data transfer and Anthropic API usage. The Anthropic API is billed separately by Anthropic.

## Intentionally out of scope

- **CloudTrail, GuardDuty, Security Hub, AWS Config.** Assumed to be enabled at the AWS Organizations level by a central security or log-archive account, as is standard in a multi-account landing zone.
- **Route 53 and ACM issuance.** The certificate ARN is an input. DNS records for the domain are not managed here.
- **CI/CD pipeline.** Image build/push and `terraform apply` are documented as manual steps. A GitHub Actions pipeline with OIDC would go next.
- **Rotation Lambdas for the app secrets.** RDS rotates its own secret. Rotating `JWT_SECRET` / `FIELD_ENCRYPTION_KEY` needs app-aware key versioning first.
- **S3 server access logging, Macie, cross-region replication and backup vaults (AWS Backup).** Usual next steps for a regulated production estate.
- **ECS Exec / bastion.** Deliberately disabled. Break-glass DB access would be added via SSM Session Manager when needed.
- **Multi-environment layout** (Terragrunt or per-env directories) and **policy-as-code** (tfsec/Checkov/OPA in CI).
- **Egress filtering by domain.** Tasks can reach any HTTPS destination through the NAT. AWS Network Firewall with an allow-list (`api.anthropic.com`, Cognito) would tighten this.

## Notes and caveats

- The audit bucket's Object Lock retention is **COMPLIANCE**. Objects written during a test **cannot be deleted for the full retention period**, and the bucket cannot be destroyed while they exist. Lower `audit_retention_days` for throwaway environments *before* writing data.
- Object Lock uploads must carry a `Content-MD5` or an SDK checksum header. Current AWS SDKs add a checksum by default.
- `aws_elb_service_account` covers all commercial regions that predate August 2022. Newer regions use the log-delivery service principal, which is also granted.
- `.terraform.lock.hcl` is committed with hashes for Linux, macOS and Windows so `init` is reproducible on any machine.
