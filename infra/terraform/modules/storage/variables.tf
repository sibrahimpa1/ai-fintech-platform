variable "project" {
  description = "Project name prefix."
  type        = string
}

variable "environment" {
  description = "Environment name."
  type        = string
}

variable "account_id" {
  description = "AWS account ID, used as a bucket-name suffix and in the ALB log path."
  type        = string
}

variable "data_kms_key_arn" {
  description = "CMK for SSE-KMS on the documents and audit buckets."
  type        = string
}

variable "audit_retention_days" {
  description = "Object Lock COMPLIANCE default retention in days."
  type        = number
}

variable "documents_ia_transition_days" {
  description = "Days before document objects move to STANDARD_IA."
  type        = number
}

variable "alb_log_retention_days" {
  description = "Days to keep ALB access logs."
  type        = number
}
