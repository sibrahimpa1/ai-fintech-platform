variable "project" {
  description = "Project name prefix."
  type        = string
}

variable "environment" {
  description = "Environment name."
  type        = string
}

variable "aws_region" {
  description = "AWS region."
  type        = string
}

# --- network -----------------------------------------------------------------

variable "vpc_id" {
  description = "VPC ID."
  type        = string
}

variable "public_subnet_ids" {
  description = "Public subnets for the ALB."
  type        = list(string)
}

variable "app_subnet_ids" {
  description = "Private app subnets for the ECS tasks."
  type        = list(string)
}

variable "data_subnet_cidrs" {
  description = "Data subnet CIDRs; the service may reach PostgreSQL only there."
  type        = list(string)
}

variable "alb_ingress_cidrs" {
  description = "CIDRs allowed to reach the ALB."
  type        = list(string)
}

variable "acm_certificate_arn" {
  description = "ACM certificate ARN for the HTTPS listener."
  type        = string
}

variable "alb_deletion_protection" {
  description = "Enable ALB deletion protection."
  type        = bool
}

variable "alb_logs_bucket_name" {
  description = "S3 bucket for ALB access logs."
  type        = string
}

variable "alb_log_prefix" {
  description = "Key prefix for ALB access logs."
  type        = string
}

variable "waf_rate_limit" {
  description = "Requests per IP per 5 minutes before blocking."
  type        = number
}

# --- encryption --------------------------------------------------------------

variable "data_kms_key_arn" {
  description = "CMK for S3 objects and ECR images."
  type        = string
}

variable "logs_kms_key_arn" {
  description = "CMK for log groups and Secrets Manager secrets."
  type        = string
}

# --- container ---------------------------------------------------------------

variable "image_tag" {
  description = "Image tag to deploy."
  type        = string
}

variable "task_cpu" {
  description = "Fargate task CPU units."
  type        = number
}

variable "task_memory" {
  description = "Fargate task memory (MiB)."
  type        = number
}

variable "min_count" {
  description = "Minimum task count."
  type        = number
}

variable "max_count" {
  description = "Maximum task count."
  type        = number
}

variable "cpu_target_utilization" {
  description = "Target average CPU % for autoscaling."
  type        = number
}

variable "log_retention_days" {
  description = "Retention for the app and WAF log groups."
  type        = number
}

# --- runtime configuration ---------------------------------------------------

variable "anthropic_model" {
  description = "Value for ANTHROPIC_MODEL."
  type        = string
}

variable "db_host" {
  description = "Value for DB_HOST."
  type        = string
}

variable "db_port" {
  description = "Value for DB_PORT."
  type        = number
}

variable "db_name" {
  description = "Value for DB_NAME."
  type        = string
}

variable "db_user" {
  description = "Value for DB_USER."
  type        = string
}

variable "db_master_secret_arn" {
  description = "RDS-managed master user secret ARN (DB_PASSWORD is read from its `password` key)."
  type        = string
}

variable "cognito_user_pool_id" {
  description = "Value for COGNITO_USER_POOL_ID."
  type        = string
}

variable "cognito_app_client_id" {
  description = "Value for COGNITO_APP_CLIENT_ID."
  type        = string
}

variable "documents_bucket_name" {
  description = "Value for DOCUMENTS_BUCKET."
  type        = string
}

variable "documents_bucket_arn" {
  description = "Documents bucket ARN (task role scope)."
  type        = string
}

variable "audit_bucket_name" {
  description = "Value for AUDIT_EXPORT_BUCKET."
  type        = string
}

variable "audit_bucket_arn" {
  description = "Audit bucket ARN (task role scope)."
  type        = string
}

variable "app_secret_arns" {
  description = "Map of env var name => Secrets Manager ARN, injected as container secrets."
  type        = map(string)
}
