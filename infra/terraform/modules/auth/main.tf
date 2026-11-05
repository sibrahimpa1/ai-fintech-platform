###############################################################################
# Cognito user pool for Ledgerline staff
#
# - Users are created by an admin only (no self sign-up).
# - TOTP MFA is mandatory for every user.
# - Threat protection (formerly "advanced security") detects compromised
#   credentials and risky sign-ins; it needs the PLUS feature plan.
# - Groups map 1:1 to application roles and arrive in the `cognito:groups`
#   claim of the ID/access token, which the app's auth layer verifies.
###############################################################################

locals {
  name = "${var.project}-${var.environment}"

  groups = {
    admin    = { precedence = 1, description = "Full administrative access, user and policy management" }
    approver = { precedence = 2, description = "Approves or rejects items prepared by analysts" }
    analyst  = { precedence = 3, description = "Uploads documents and prepares analyses" }
    auditor  = { precedence = 4, description = "Read-only access to records and the audit log" }
  }
}

resource "aws_cognito_user_pool" "this" {
  name = "${local.name}-users"

  user_pool_tier      = var.advanced_security_mode == "OFF" ? "ESSENTIALS" : "PLUS"
  deletion_protection = "ACTIVE"

  username_attributes      = ["email"]
  auto_verified_attributes = ["email"]

  username_configuration {
    case_sensitive = false
  }

  admin_create_user_config {
    allow_admin_create_user_only = true
  }

  mfa_configuration = "ON"

  software_token_mfa_configuration {
    enabled = true
  }

  password_policy {
    minimum_length                   = 14
    require_lowercase                = true
    require_uppercase                = true
    require_numbers                  = true
    require_symbols                  = true
    temporary_password_validity_days = 3
    password_history_size            = 12
  }

  account_recovery_setting {
    recovery_mechanism {
      name     = "verified_email"
      priority = 1
    }
  }

  user_pool_add_ons {
    advanced_security_mode = var.advanced_security_mode
  }

  schema {
    name                = "email"
    attribute_data_type = "String"
    required            = true
    mutable             = true

    string_attribute_constraints {
      min_length = 5
      max_length = 254
    }
  }

  lifecycle {
    # Cognito does not allow schema changes after creation.
    ignore_changes = [schema]
  }
}

# Public SPA client: no secret (cannot be kept secret in a browser), SRP so the
# password never leaves the client, refresh tokens for session renewal.
resource "aws_cognito_user_pool_client" "web" {
  name         = "${local.name}-web"
  user_pool_id = aws_cognito_user_pool.this.id

  generate_secret = false

  explicit_auth_flows = [
    "ALLOW_USER_SRP_AUTH",
    "ALLOW_REFRESH_TOKEN_AUTH",
  ]

  prevent_user_existence_errors = "ENABLED"
  enable_token_revocation       = true

  access_token_validity  = 15
  id_token_validity      = 15
  refresh_token_validity = 8

  token_validity_units {
    access_token  = "minutes"
    id_token      = "minutes"
    refresh_token = "hours"
  }

  read_attributes  = ["email", "email_verified"]
  write_attributes = ["email"]
}

resource "aws_cognito_user_group" "this" {
  for_each = local.groups

  user_pool_id = aws_cognito_user_pool.this.id
  name         = each.key
  description  = each.value.description
  precedence   = each.value.precedence
}
