variable "project" {
  description = "Project name prefix."
  type        = string
}

variable "environment" {
  description = "Environment name."
  type        = string
}

variable "aws_region" {
  description = "Region, used to scope the CloudWatch Logs service principal."
  type        = string
}

variable "account_id" {
  description = "AWS account ID that owns the keys."
  type        = string
}
