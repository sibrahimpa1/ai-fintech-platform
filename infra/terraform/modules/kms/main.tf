###############################################################################
# Customer-managed KMS keys
#
# Two keys keep blast radius and key policies small:
#   data         - RDS storage + Performance Insights, S3 documents/audit
#                  buckets, ECR images.
#   logs-secrets - CloudWatch Logs groups, Secrets Manager secrets (incl. the
#                  RDS-managed master password), SNS alarm topic.
#
# Both keys delegate authorisation to IAM via the account root principal
# (the AWS-recommended default), so access is granted only by the
# least-privilege IAM policies elsewhere in this configuration. AWS services
# that act on their own behalf (CloudWatch Logs, CloudWatch alarms -> SNS)
# get explicit, scoped statements.
###############################################################################

locals {
  name = "${var.project}-${var.environment}"
}

data "aws_partition" "current" {}

data "aws_iam_policy_document" "root_access" {
  statement {
    sid       = "EnableIAMPolicies"
    actions   = ["kms:*"]
    resources = ["*"]

    principals {
      type        = "AWS"
      identifiers = ["arn:${data.aws_partition.current.partition}:iam::${var.account_id}:root"]
    }
  }
}

# --- data key ----------------------------------------------------------------

resource "aws_kms_key" "data" {
  description             = "${local.name} data at rest (RDS, S3, ECR)"
  enable_key_rotation     = true
  rotation_period_in_days = 365
  deletion_window_in_days = 30
  policy                  = data.aws_iam_policy_document.root_access.json
}

resource "aws_kms_alias" "data" {
  name          = "alias/${local.name}-data"
  target_key_id = aws_kms_key.data.key_id
}

# --- logs / secrets key ------------------------------------------------------

data "aws_iam_policy_document" "logs_secrets" {
  source_policy_documents = [data.aws_iam_policy_document.root_access.json]

  statement {
    sid = "AllowCloudWatchLogs"
    actions = [
      "kms:Encrypt*",
      "kms:Decrypt*",
      "kms:ReEncrypt*",
      "kms:GenerateDataKey*",
      "kms:Describe*",
    ]
    resources = ["*"]

    principals {
      type        = "Service"
      identifiers = ["logs.${var.aws_region}.amazonaws.com"]
    }

    # Only for log groups in this account and region.
    condition {
      test     = "ArnLike"
      variable = "kms:EncryptionContext:aws:logs:arn"
      values   = ["arn:${data.aws_partition.current.partition}:logs:${var.aws_region}:${var.account_id}:log-group:*"]
    }
  }

  # CloudWatch alarms publish to the KMS-encrypted SNS topic.
  statement {
    sid       = "AllowCloudWatchAlarmsToSNS"
    actions   = ["kms:Decrypt", "kms:GenerateDataKey*"]
    resources = ["*"]

    principals {
      type        = "Service"
      identifiers = ["cloudwatch.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [var.account_id]
    }
  }
}

resource "aws_kms_key" "logs_secrets" {
  description             = "${local.name} logs and secrets"
  enable_key_rotation     = true
  rotation_period_in_days = 365
  deletion_window_in_days = 30
  policy                  = data.aws_iam_policy_document.logs_secrets.json
}

resource "aws_kms_alias" "logs_secrets" {
  name          = "alias/${local.name}-logs-secrets"
  target_key_id = aws_kms_key.logs_secrets.key_id
}
