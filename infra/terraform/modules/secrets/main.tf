###############################################################################
# Application secrets (Secrets Manager, CMK-encrypted)
#
# Only the secret *containers* are managed here. Values are set out-of-band
# (see infra/README.md) so they never appear in code, plans or state.
# The DB password is not here: RDS manages that secret itself.
###############################################################################

locals {
  name = "${var.project}-${var.environment}"

  # key = env var name injected into the container, value = description
  secrets = {
    ANTHROPIC_API_KEY    = "Anthropic Claude API key"
    JWT_SECRET           = "Signing key for Ledgerline-issued service JWTs"
    FIELD_ENCRYPTION_KEY = "Application-level key for field encryption of sensitive columns"
  }
}

resource "aws_secretsmanager_secret" "this" {
  for_each = local.secrets

  # e.g. ledgerline/prod/anthropic-api-key
  name        = "${var.project}/${var.environment}/${lower(replace(each.key, "_", "-"))}"
  description = "${local.name}: ${each.value}"
  kms_key_id  = var.secrets_kms_key_arn

  recovery_window_in_days = var.recovery_window_in_days
}
