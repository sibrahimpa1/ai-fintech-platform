variable "project" {
  description = "Project name prefix."
  type        = string
}

variable "environment" {
  description = "Environment name."
  type        = string
}

variable "secrets_kms_key_arn" {
  description = "CMK used to encrypt the secrets."
  type        = string
}

variable "recovery_window_in_days" {
  description = "Days a deleted secret can be restored before it is permanently removed."
  type        = number
  default     = 30
}
