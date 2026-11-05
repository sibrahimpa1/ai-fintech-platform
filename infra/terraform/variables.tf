###############################################################################
# General
###############################################################################

variable "project" {
  description = "Short project name used as the first segment of every resource name."
  type        = string
  default     = "ledgerline"

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{1,11}$", var.project))
    error_message = "project must be 2-12 chars of lowercase letters, digits and hyphens, starting with a letter."
  }
}

variable "environment" {
  description = "Deployment environment (dev, staging or prod). Second segment of every resource name."
  type        = string

  validation {
    condition     = contains(["dev", "staging", "prod"], var.environment)
    error_message = "environment must be one of: dev, staging, prod."
  }
}

variable "aws_region" {
  description = "AWS region to deploy into, e.g. eu-west-1."
  type        = string

  validation {
    condition     = can(regex("^[a-z]{2}(-gov)?-[a-z]+-[0-9]$", var.aws_region))
    error_message = "aws_region must look like a region code, e.g. eu-west-1."
  }
}

variable "data_classification" {
  description = "Value for the DataClassification default tag."
  type        = string
  default     = "confidential"

  validation {
    condition     = contains(["public", "internal", "confidential", "restricted"], var.data_classification)
    error_message = "data_classification must be one of: public, internal, confidential, restricted."
  }
}

###############################################################################
# Network
###############################################################################

variable "vpc_cidr" {
  description = "CIDR block for the VPC. Split into public, private-app and private-data subnets across 2 AZs."
  type        = string
  default     = "10.40.0.0/16"

  validation {
    condition     = can(cidrhost(var.vpc_cidr, 0)) && tonumber(split("/", var.vpc_cidr)[1]) <= 20
    error_message = "vpc_cidr must be a valid IPv4 CIDR of /20 or larger."
  }
}

variable "single_nat_gateway" {
  description = "true = one shared NAT gateway (cheaper, single-AZ egress). false = one NAT gateway per AZ (HA)."
  type        = bool
  default     = true
}

variable "flow_log_retention_days" {
  description = "Retention in days for the VPC flow log group."
  type        = number
  default     = 90
}

###############################################################################
# Database
###############################################################################

variable "db_instance_class" {
  description = "RDS instance class. Graviton (db.t4g / db.m7g / db.r7g) recommended."
  type        = string
  default     = "db.t4g.medium"

  validation {
    condition     = can(regex("^db\\.", var.db_instance_class))
    error_message = "db_instance_class must start with \"db.\"."
  }
}

variable "db_allocated_storage" {
  description = "Initial allocated storage for RDS, in GiB."
  type        = number
  default     = 50

  validation {
    condition     = var.db_allocated_storage >= 20 && var.db_allocated_storage <= 65536
    error_message = "db_allocated_storage must be between 20 and 65536 GiB."
  }
}

variable "db_max_allocated_storage" {
  description = "Upper bound for RDS storage autoscaling, in GiB. Must be >= db_allocated_storage."
  type        = number
  default     = 200
}

variable "db_name" {
  description = "Name of the initial PostgreSQL database."
  type        = string
  default     = "ledgerline"

  validation {
    condition     = can(regex("^[a-z][a-z0-9_]{0,62}$", var.db_name))
    error_message = "db_name must start with a letter and contain only lowercase letters, digits and underscores."
  }
}

variable "db_username" {
  description = "Master username. The password is generated and stored by RDS in Secrets Manager."
  type        = string
  default     = "ledgerline_admin"

  validation {
    condition     = can(regex("^[a-z][a-z0-9_]{0,15}$", var.db_username)) && !contains(["admin", "postgres", "rdsadmin"], var.db_username)
    error_message = "db_username must be 1-16 chars, start with a letter, and not be a reserved name."
  }
}

variable "db_multi_az" {
  description = "Run RDS as Multi-AZ (synchronous standby in the second AZ). Recommended for prod."
  type        = bool
  default     = false
}

variable "db_deletion_protection" {
  description = "Enable RDS deletion protection. Should be true in prod."
  type        = bool
  default     = true
}

variable "db_backup_retention_days" {
  description = "Automated backup retention for RDS, in days."
  type        = number
  default     = 14

  validation {
    condition     = var.db_backup_retention_days >= 7 && var.db_backup_retention_days <= 35
    error_message = "db_backup_retention_days must be between 7 and 35."
  }
}

###############################################################################
# Storage
###############################################################################

variable "audit_retention_days" {
  description = "S3 Object Lock (COMPLIANCE mode) default retention for audit exports, in days. 2555 = ~7 years."
  type        = number
  default     = 2555

  validation {
    condition     = var.audit_retention_days >= 1 && var.audit_retention_days <= 36500
    error_message = "audit_retention_days must be between 1 and 36500."
  }
}

variable "documents_ia_transition_days" {
  description = "Days after which document objects move to S3 Standard-IA."
  type        = number
  default     = 90

  validation {
    condition     = var.documents_ia_transition_days >= 30
    error_message = "S3 requires at least 30 days before a transition to STANDARD_IA."
  }
}

variable "alb_log_retention_days" {
  description = "Days to keep ALB access logs before expiry."
  type        = number
  default     = 365
}

###############################################################################
# Auth
###############################################################################

variable "cognito_advanced_security_mode" {
  description = "Cognito threat protection mode: OFF, AUDIT or ENFORCED. AUDIT/ENFORCED require the PLUS feature plan (extra cost)."
  type        = string
  default     = "ENFORCED"

  validation {
    condition     = contains(["OFF", "AUDIT", "ENFORCED"], var.cognito_advanced_security_mode)
    error_message = "cognito_advanced_security_mode must be OFF, AUDIT or ENFORCED."
  }
}

###############################################################################
# Application
###############################################################################

variable "container_image_tag" {
  description = "Tag of the Ledgerline image in ECR to deploy. Tags are immutable, so use a git SHA or semver."
  type        = string
  default     = "0.1.0"

  validation {
    condition     = can(regex("^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$", var.container_image_tag)) && var.container_image_tag != "latest"
    error_message = "container_image_tag must be a valid Docker tag and must not be \"latest\" (tags are immutable)."
  }
}

variable "anthropic_model" {
  description = "Claude model ID passed to the app as ANTHROPIC_MODEL."
  type        = string
  default     = "claude-opus-5-5"
}

variable "task_cpu" {
  description = "Fargate task CPU units."
  type        = number
  default     = 1024

  validation {
    condition     = contains([256, 512, 1024, 2048, 4096, 8192, 16384], var.task_cpu)
    error_message = "task_cpu must be a valid Fargate CPU value."
  }
}

variable "task_memory" {
  description = "Fargate task memory in MiB. Must be a valid combination with task_cpu."
  type        = number
  default     = 2048
}

variable "service_min_count" {
  description = "Minimum number of running tasks (also the initial desired count)."
  type        = number
  default     = 2

  validation {
    condition     = var.service_min_count >= 1
    error_message = "service_min_count must be at least 1."
  }
}

variable "service_max_count" {
  description = "Maximum number of running tasks for CPU autoscaling."
  type        = number
  default     = 6
}

variable "cpu_target_utilization" {
  description = "Target average CPU % for ECS target-tracking autoscaling."
  type        = number
  default     = 60

  validation {
    condition     = var.cpu_target_utilization >= 10 && var.cpu_target_utilization <= 90
    error_message = "cpu_target_utilization must be between 10 and 90."
  }
}

variable "app_log_retention_days" {
  description = "Retention in days for the application CloudWatch log group."
  type        = number
  default     = 365

  validation {
    condition     = contains([1, 3, 5, 7, 14, 30, 60, 90, 120, 150, 180, 365, 400, 545, 731, 1096, 1827, 2192, 2557, 2922, 3288, 3653], var.app_log_retention_days)
    error_message = "app_log_retention_days must be a retention value supported by CloudWatch Logs."
  }
}

variable "acm_certificate_arn" {
  description = "ARN of an ISSUED ACM certificate (same region) for the ALB HTTPS listener."
  type        = string

  validation {
    condition     = can(regex("^arn:aws[a-z-]*:acm:[a-z0-9-]+:[0-9]{12}:certificate/.+$", var.acm_certificate_arn))
    error_message = "acm_certificate_arn must be an ACM certificate ARN."
  }
}

variable "alb_ingress_cidrs" {
  description = "CIDRs allowed to reach the ALB on 80/443. Narrow this for internal-only deployments."
  type        = list(string)
  default     = ["0.0.0.0/0"]

  validation {
    condition     = alltrue([for c in var.alb_ingress_cidrs : can(cidrhost(c, 0))])
    error_message = "Every entry in alb_ingress_cidrs must be a valid IPv4 CIDR."
  }
}

variable "alb_deletion_protection" {
  description = "Enable deletion protection on the ALB."
  type        = bool
  default     = true
}

variable "waf_rate_limit" {
  description = "Max requests per source IP in any 5-minute window before the WAF rate-based rule blocks it."
  type        = number
  default     = 1000

  validation {
    condition     = var.waf_rate_limit >= 10 && var.waf_rate_limit <= 2000000000
    error_message = "waf_rate_limit must be between 10 and 2,000,000,000."
  }
}

###############################################################################
# Monitoring
###############################################################################

variable "alarm_email" {
  description = "Email address subscribed to the alarm SNS topic. Leave empty to skip the subscription."
  type        = string
  default     = ""

  validation {
    condition     = var.alarm_email == "" || can(regex("^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$", var.alarm_email))
    error_message = "alarm_email must be empty or a valid email address."
  }
}

variable "db_free_storage_alarm_gb" {
  description = "Alarm when RDS free storage falls below this many GiB."
  type        = number
  default     = 10
}
