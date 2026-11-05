###############################################################################
# S3 storage
#
#   documents - uploaded financial documents (SSE-KMS, versioned, IA tiering)
#   audit     - WORM archive of exported audit events (Object Lock COMPLIANCE)
#   alb-logs  - ALB access logs (SSE-S3: ALB log delivery does not support
#               SSE-KMS with a customer-managed key)
#
# Every bucket: public access blocked, ACLs disabled (BucketOwnerEnforced),
# versioning on, and a bucket policy that denies any non-TLS request.
###############################################################################

locals {
  name = "${var.project}-${var.environment}"

  # Account ID suffix keeps globally-unique names predictable without
  # hardcoding anything.
  documents_bucket = "${local.name}-documents-${var.account_id}"
  audit_bucket     = "${local.name}-audit-${var.account_id}"
  alb_logs_bucket  = "${local.name}-alb-logs-${var.account_id}"
  alb_log_prefix   = "alb"
}

data "aws_partition" "current" {}
data "aws_elb_service_account" "this" {}

resource "aws_s3_bucket" "documents" {
  bucket = local.documents_bucket
}

resource "aws_s3_bucket" "audit" {
  bucket = local.audit_bucket

  # Object Lock can only be enabled at bucket creation time.
  object_lock_enabled = true
}

resource "aws_s3_bucket" "alb_logs" {
  bucket = local.alb_logs_bucket
}

locals {
  buckets = {
    documents = aws_s3_bucket.documents
    audit     = aws_s3_bucket.audit
    alb_logs  = aws_s3_bucket.alb_logs
  }
}

# --- controls shared by every bucket -----------------------------------------

resource "aws_s3_bucket_public_access_block" "this" {
  for_each = local.buckets

  bucket                  = each.value.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "this" {
  for_each = local.buckets

  bucket = each.value.id
  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_versioning" "this" {
  for_each = local.buckets

  bucket = each.value.id
  versioning_configuration {
    status = "Enabled"
  }
}

# --- encryption --------------------------------------------------------------

resource "aws_s3_bucket_server_side_encryption_configuration" "kms" {
  for_each = { documents = aws_s3_bucket.documents, audit = aws_s3_bucket.audit }

  bucket = each.value.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm     = "aws:kms"
      kms_master_key_id = var.data_kms_key_arn
    }
    bucket_key_enabled = true # cuts KMS request costs
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "alb_logs" {
  bucket = aws_s3_bucket.alb_logs.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

# --- audit bucket: WORM ------------------------------------------------------

# COMPLIANCE mode: no user, including the root account, can delete or
# overwrite a locked object version or shorten its retention until it expires.
resource "aws_s3_bucket_object_lock_configuration" "audit" {
  bucket = aws_s3_bucket.audit.id

  rule {
    default_retention {
      mode = "COMPLIANCE"
      days = var.audit_retention_days
    }
  }

  depends_on = [aws_s3_bucket_versioning.this]
}

# --- lifecycle ---------------------------------------------------------------

resource "aws_s3_bucket_lifecycle_configuration" "documents" {
  bucket = aws_s3_bucket.documents.id

  rule {
    id     = "tier-to-ia"
    status = "Enabled"
    filter {}

    transition {
      days          = var.documents_ia_transition_days
      storage_class = "STANDARD_IA"
    }

    noncurrent_version_transition {
      noncurrent_days = 30
      storage_class   = "STANDARD_IA"
    }

    abort_incomplete_multipart_upload {
      days_after_initiation = 7
    }
  }

  depends_on = [aws_s3_bucket_versioning.this]
}

resource "aws_s3_bucket_lifecycle_configuration" "audit" {
  bucket = aws_s3_bucket.audit.id

  # Audit exports are rarely read; Glacier Flexible Retrieval keeps the 7-year
  # retention affordable. Object Lock still applies after transition.
  rule {
    id     = "archive"
    status = "Enabled"
    filter {}

    transition {
      days          = 180
      storage_class = "GLACIER"
    }

    abort_incomplete_multipart_upload {
      days_after_initiation = 7
    }
  }

  depends_on = [aws_s3_bucket_versioning.this]
}

resource "aws_s3_bucket_lifecycle_configuration" "alb_logs" {
  bucket = aws_s3_bucket.alb_logs.id

  rule {
    id     = "expire"
    status = "Enabled"
    filter {}

    expiration {
      days = var.alb_log_retention_days
    }

    noncurrent_version_expiration {
      noncurrent_days = 30
    }
  }

  depends_on = [aws_s3_bucket_versioning.this]
}

# --- bucket policies ---------------------------------------------------------

data "aws_iam_policy_document" "tls_only" {
  for_each = local.buckets

  statement {
    sid     = "DenyInsecureTransport"
    effect  = "Deny"
    actions = ["s3:*"]
    resources = [
      each.value.arn,
      "${each.value.arn}/*",
    ]

    principals {
      type        = "*"
      identifiers = ["*"]
    }

    condition {
      test     = "Bool"
      variable = "aws:SecureTransport"
      values   = ["false"]
    }
  }

  statement {
    sid     = "DenyOutdatedTLS"
    effect  = "Deny"
    actions = ["s3:*"]
    resources = [
      each.value.arn,
      "${each.value.arn}/*",
    ]

    principals {
      type        = "*"
      identifiers = ["*"]
    }

    condition {
      test     = "NumericLessThan"
      variable = "s3:TlsVersion"
      values   = ["1.2"]
    }
  }
}

# Objects in the KMS buckets must be written with SSE-KMS (no plaintext or
# SSE-S3 overrides by a client).
data "aws_iam_policy_document" "documents" {
  source_policy_documents = [data.aws_iam_policy_document.tls_only["documents"].json]

  statement {
    sid       = "DenyNonKmsUploads"
    effect    = "Deny"
    actions   = ["s3:PutObject"]
    resources = ["${aws_s3_bucket.documents.arn}/*"]

    principals {
      type        = "*"
      identifiers = ["*"]
    }

    condition {
      test     = "StringNotEquals"
      variable = "s3:x-amz-server-side-encryption"
      values   = ["aws:kms"]
    }
  }
}

data "aws_iam_policy_document" "audit" {
  source_policy_documents = [data.aws_iam_policy_document.tls_only["audit"].json]

  statement {
    sid       = "DenyNonKmsUploads"
    effect    = "Deny"
    actions   = ["s3:PutObject"]
    resources = ["${aws_s3_bucket.audit.arn}/*"]

    principals {
      type        = "*"
      identifiers = ["*"]
    }

    condition {
      test     = "StringNotEquals"
      variable = "s3:x-amz-server-side-encryption"
      values   = ["aws:kms"]
    }
  }
}

# ALB access log delivery. Older regions deliver as the regional ELB account;
# regions launched after Aug 2022 use the log delivery service principal.
# Granting both keeps the module region-agnostic.
data "aws_iam_policy_document" "alb_logs" {
  source_policy_documents = [data.aws_iam_policy_document.tls_only["alb_logs"].json]

  statement {
    sid       = "AllowELBAccountLogDelivery"
    actions   = ["s3:PutObject"]
    resources = ["${aws_s3_bucket.alb_logs.arn}/${local.alb_log_prefix}/AWSLogs/${var.account_id}/*"]

    principals {
      type        = "AWS"
      identifiers = [data.aws_elb_service_account.this.arn]
    }
  }

  statement {
    sid       = "AllowLogDeliveryService"
    actions   = ["s3:PutObject"]
    resources = ["${aws_s3_bucket.alb_logs.arn}/${local.alb_log_prefix}/AWSLogs/${var.account_id}/*"]

    principals {
      type        = "Service"
      identifiers = ["logdelivery.elasticloadbalancing.amazonaws.com"]
    }
  }
}

resource "aws_s3_bucket_policy" "documents" {
  bucket = aws_s3_bucket.documents.id
  policy = data.aws_iam_policy_document.documents.json

  depends_on = [aws_s3_bucket_public_access_block.this]
}

resource "aws_s3_bucket_policy" "audit" {
  bucket = aws_s3_bucket.audit.id
  policy = data.aws_iam_policy_document.audit.json

  depends_on = [aws_s3_bucket_public_access_block.this]
}

resource "aws_s3_bucket_policy" "alb_logs" {
  bucket = aws_s3_bucket.alb_logs.id
  policy = data.aws_iam_policy_document.alb_logs.json

  depends_on = [aws_s3_bucket_public_access_block.this]
}
