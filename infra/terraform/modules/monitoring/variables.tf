variable "project" {
  description = "Project name prefix."
  type        = string
}

variable "environment" {
  description = "Environment name."
  type        = string
}

variable "sns_kms_key_arn" {
  description = "CMK for the SNS alarm topic."
  type        = string
}

variable "alarm_email" {
  description = "Email subscribed to alarms; empty to skip."
  type        = string
}

variable "alb_arn_suffix" {
  description = "ALB ARN suffix (CloudWatch dimension)."
  type        = string
}

variable "target_group_arn_suffix" {
  description = "Target group ARN suffix (CloudWatch dimension)."
  type        = string
}

variable "ecs_cluster_name" {
  description = "ECS cluster name."
  type        = string
}

variable "ecs_service_name" {
  description = "ECS service name."
  type        = string
}

variable "db_instance_identifier" {
  description = "RDS instance identifier."
  type        = string
}

variable "db_free_storage_threshold" {
  description = "Free storage alarm threshold in bytes."
  type        = number
}

variable "alb_5xx_threshold" {
  description = "5xx responses per 5 minutes before alarming."
  type        = number
  default     = 10
}

variable "latency_p95_threshold_seconds" {
  description = "p95 target response time (seconds) before alarming. LLM calls are slow, so this is generous."
  type        = number
  default     = 5
}
