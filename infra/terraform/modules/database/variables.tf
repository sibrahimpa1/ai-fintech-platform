variable "project" {
  description = "Project name prefix."
  type        = string
}

variable "environment" {
  description = "Environment name."
  type        = string
}

variable "vpc_id" {
  description = "VPC ID."
  type        = string
}

variable "data_subnet_ids" {
  description = "Private data subnet IDs for the DB subnet group."
  type        = list(string)
}

variable "app_security_group_id" {
  description = "Security group of the ECS service; the only source allowed to connect."
  type        = string
}

variable "data_kms_key_arn" {
  description = "CMK for storage and Performance Insights encryption."
  type        = string
}

variable "master_secret_kms_key_arn" {
  description = "CMK used by RDS to encrypt the managed master user secret."
  type        = string
}

variable "cloudwatch_log_kms_key_arn" {
  description = "CMK for the exported PostgreSQL log groups."
  type        = string
}

variable "log_retention_days" {
  description = "Retention for exported PostgreSQL logs."
  type        = number
  default     = 90
}

variable "engine_version" {
  description = "PostgreSQL major (or major.minor) version. Major version 16 supports pgvector."
  type        = string
  default     = "16"
}

variable "instance_class" {
  description = "RDS instance class."
  type        = string
}

variable "allocated_storage" {
  description = "Allocated storage in GiB."
  type        = number
}

variable "max_allocated_storage" {
  description = "Storage autoscaling ceiling in GiB."
  type        = number
}

variable "db_name" {
  description = "Initial database name."
  type        = string
}

variable "username" {
  description = "Master username."
  type        = string
}

variable "multi_az" {
  description = "Enable Multi-AZ."
  type        = bool
}

variable "deletion_protection" {
  description = "Enable deletion protection."
  type        = bool
}

variable "backup_retention_days" {
  description = "Automated backup retention in days."
  type        = number
}
