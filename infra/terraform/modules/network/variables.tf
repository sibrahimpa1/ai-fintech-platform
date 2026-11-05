variable "project" {
  description = "Project name prefix."
  type        = string
}

variable "environment" {
  description = "Environment name."
  type        = string
}

variable "aws_region" {
  description = "Region, used to build VPC endpoint service names."
  type        = string
}

variable "vpc_cidr" {
  description = "VPC CIDR block."
  type        = string
}

variable "single_nat_gateway" {
  description = "Use one shared NAT gateway instead of one per AZ."
  type        = bool
}

variable "flow_log_retention_days" {
  description = "Flow log retention in days."
  type        = number
}

variable "logs_kms_key_arn" {
  description = "KMS key ARN used to encrypt the flow log group."
  type        = string
}
