###############################################################################
# RDS PostgreSQL 16 (with pgvector available as an extension)
#
# The master password is generated and rotated by RDS and stored in Secrets
# Manager (manage_master_user_password). Terraform never sees it, so it never
# lands in state. `CREATE EXTENSION vector` is run by the app's migrations.
###############################################################################

locals {
  name = "${var.project}-${var.environment}"
}

data "aws_partition" "current" {}

resource "aws_db_subnet_group" "this" {
  name       = "${local.name}-postgres"
  subnet_ids = var.data_subnet_ids

  tags = { Name = "${local.name}-postgres" }
}

# --- security group: only the ECS service may connect ------------------------

resource "aws_security_group" "db" {
  name        = "${local.name}-postgres"
  description = "PostgreSQL access from the Ledgerline ECS service only"
  vpc_id      = var.vpc_id

  tags = { Name = "${local.name}-postgres" }
}

resource "aws_vpc_security_group_ingress_rule" "from_app" {
  security_group_id            = aws_security_group.db.id
  description                  = "PostgreSQL from ECS service"
  referenced_security_group_id = var.app_security_group_id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
}

# No egress rules: RDS does not need to initiate connections.

# --- parameter group ---------------------------------------------------------

resource "aws_db_parameter_group" "this" {
  name        = "${local.name}-postgres16"
  family      = "postgres16"
  description = "Ledgerline PostgreSQL 16: TLS enforced, statement logging"

  # Reject any non-TLS client connection.
  parameter {
    name         = "rds.force_ssl"
    value        = "1"
    apply_method = "pending-reboot"
  }

  # Log DDL so schema changes are traceable in CloudWatch.
  parameter {
    name  = "log_statement"
    value = "ddl"
  }

  # Log queries slower than 1s.
  parameter {
    name  = "log_min_duration_statement"
    value = "1000"
  }

  parameter {
    name  = "log_connections"
    value = "1"
  }

  lifecycle {
    create_before_destroy = true
  }
}

# --- enhanced monitoring role ------------------------------------------------

data "aws_iam_policy_document" "monitoring_assume" {
  statement {
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["monitoring.rds.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "monitoring" {
  name               = "${local.name}-rds-monitoring"
  assume_role_policy = data.aws_iam_policy_document.monitoring_assume.json
}

resource "aws_iam_role_policy_attachment" "monitoring" {
  role       = aws_iam_role.monitoring.name
  policy_arn = "arn:${data.aws_partition.current.partition}:iam::aws:policy/service-role/AmazonRDSEnhancedMonitoringRole"
}

# --- log groups (pre-created so they are KMS-encrypted with a retention) -----

resource "aws_cloudwatch_log_group" "postgres" {
  for_each = toset(["postgresql", "upgrade"])

  name              = "/aws/rds/instance/${local.name}-postgres/${each.key}"
  retention_in_days = var.log_retention_days
  kms_key_id        = var.cloudwatch_log_kms_key_arn
}

# --- instance ----------------------------------------------------------------

resource "aws_db_instance" "this" {
  identifier = "${local.name}-postgres"

  engine                     = "postgres"
  engine_version             = var.engine_version
  auto_minor_version_upgrade = true
  instance_class             = var.instance_class

  db_name  = var.db_name
  username = var.username
  port     = 5432

  manage_master_user_password   = true
  master_user_secret_kms_key_id = var.master_secret_kms_key_arn

  allocated_storage     = var.allocated_storage
  max_allocated_storage = var.max_allocated_storage
  storage_type          = "gp3"
  storage_encrypted     = true
  kms_key_id            = var.data_kms_key_arn

  db_subnet_group_name   = aws_db_subnet_group.this.name
  vpc_security_group_ids = [aws_security_group.db.id]
  parameter_group_name   = aws_db_parameter_group.this.name
  publicly_accessible    = false
  multi_az               = var.multi_az

  iam_database_authentication_enabled = true

  backup_retention_period   = var.backup_retention_days
  backup_window             = "02:00-03:00"
  maintenance_window        = "sun:03:30-sun:04:30"
  copy_tags_to_snapshot     = true
  delete_automated_backups  = false
  deletion_protection       = var.deletion_protection
  skip_final_snapshot       = false
  final_snapshot_identifier = "${local.name}-postgres-final"

  performance_insights_enabled          = true
  performance_insights_kms_key_id       = var.data_kms_key_arn
  performance_insights_retention_period = 7 # free tier

  monitoring_interval = 60
  monitoring_role_arn = aws_iam_role.monitoring.arn

  enabled_cloudwatch_logs_exports = ["postgresql", "upgrade"]

  depends_on = [aws_cloudwatch_log_group.postgres]

  tags = { Name = "${local.name}-postgres" }
}
