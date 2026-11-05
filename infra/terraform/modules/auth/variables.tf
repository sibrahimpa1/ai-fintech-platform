variable "project" {
  description = "Project name prefix."
  type        = string
}

variable "environment" {
  description = "Environment name."
  type        = string
}

variable "advanced_security_mode" {
  description = "Cognito threat protection mode: OFF, AUDIT or ENFORCED."
  type        = string
}
