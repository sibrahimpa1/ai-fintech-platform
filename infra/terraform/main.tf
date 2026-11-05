###############################################################################
# Ledgerline - root module
#
# Wiring order (Terraform resolves the graph, this is just for readers):
#   kms -> network -> storage / secrets / auth -> app <-> database -> monitoring
#
# The app and database modules reference each other (the DB security group
# admits the ECS service SG; the task definition needs the DB endpoint).
# That is fine: dependencies are tracked per resource, not per module, and
# there is no resource-level cycle.
###############################################################################

data "aws_caller_identity" "current" {}

module "kms" {
  source = "./modules/kms"

  project     = var.project
  environment = var.environment
  aws_region  = var.aws_region
  account_id  = data.aws_caller_identity.current.account_id
}

module "network" {
  source = "./modules/network"

  project                 = var.project
  environment             = var.environment
  aws_region              = var.aws_region
  vpc_cidr                = var.vpc_cidr
  single_nat_gateway      = var.single_nat_gateway
  flow_log_retention_days = var.flow_log_retention_days
  logs_kms_key_arn        = module.kms.logs_secrets_key_arn
}

module "storage" {
  source = "./modules/storage"

  project                      = var.project
  environment                  = var.environment
  account_id                   = data.aws_caller_identity.current.account_id
  data_kms_key_arn             = module.kms.data_key_arn
  audit_retention_days         = var.audit_retention_days
  documents_ia_transition_days = var.documents_ia_transition_days
  alb_log_retention_days       = var.alb_log_retention_days
}

module "secrets" {
  source = "./modules/secrets"

  project             = var.project
  environment         = var.environment
  secrets_kms_key_arn = module.kms.logs_secrets_key_arn
}

module "auth" {
  source = "./modules/auth"

  project                = var.project
  environment            = var.environment
  advanced_security_mode = var.cognito_advanced_security_mode
}

module "database" {
  source = "./modules/database"

  project                    = var.project
  environment                = var.environment
  vpc_id                     = module.network.vpc_id
  data_subnet_ids            = module.network.data_subnet_ids
  app_security_group_id      = module.app.service_security_group_id
  data_kms_key_arn           = module.kms.data_key_arn
  master_secret_kms_key_arn  = module.kms.logs_secrets_key_arn
  instance_class             = var.db_instance_class
  allocated_storage          = var.db_allocated_storage
  max_allocated_storage      = var.db_max_allocated_storage
  db_name                    = var.db_name
  username                   = var.db_username
  multi_az                   = var.db_multi_az
  deletion_protection        = var.db_deletion_protection
  backup_retention_days      = var.db_backup_retention_days
  cloudwatch_log_kms_key_arn = module.kms.logs_secrets_key_arn
}

module "app" {
  source = "./modules/app"

  project     = var.project
  environment = var.environment
  aws_region  = var.aws_region

  # Network
  vpc_id              = module.network.vpc_id
  public_subnet_ids   = module.network.public_subnet_ids
  app_subnet_ids      = module.network.app_subnet_ids
  data_subnet_cidrs   = module.network.data_subnet_cidrs
  alb_ingress_cidrs   = var.alb_ingress_cidrs
  acm_certificate_arn = var.acm_certificate_arn

  # Encryption
  data_kms_key_arn = module.kms.data_key_arn
  logs_kms_key_arn = module.kms.logs_secrets_key_arn

  # Container
  image_tag              = var.container_image_tag
  task_cpu               = var.task_cpu
  task_memory            = var.task_memory
  min_count              = var.service_min_count
  max_count              = var.service_max_count
  cpu_target_utilization = var.cpu_target_utilization
  log_retention_days     = var.app_log_retention_days

  # Runtime configuration (becomes container env vars / secrets)
  anthropic_model         = var.anthropic_model
  db_host                 = module.database.address
  db_port                 = module.database.port
  db_name                 = module.database.db_name
  db_user                 = module.database.username
  db_master_secret_arn    = module.database.master_user_secret_arn
  cognito_user_pool_id    = module.auth.user_pool_id
  cognito_app_client_id   = module.auth.app_client_id
  documents_bucket_name   = module.storage.documents_bucket_name
  documents_bucket_arn    = module.storage.documents_bucket_arn
  audit_bucket_name       = module.storage.audit_bucket_name
  audit_bucket_arn        = module.storage.audit_bucket_arn
  alb_logs_bucket_name    = module.storage.alb_logs_bucket_name
  alb_log_prefix          = module.storage.alb_log_prefix
  app_secret_arns         = module.secrets.secret_arns
  alb_deletion_protection = var.alb_deletion_protection
  waf_rate_limit          = var.waf_rate_limit
}

module "monitoring" {
  source = "./modules/monitoring"

  project                   = var.project
  environment               = var.environment
  sns_kms_key_arn           = module.kms.logs_secrets_key_arn
  alarm_email               = var.alarm_email
  alb_arn_suffix            = module.app.alb_arn_suffix
  target_group_arn_suffix   = module.app.target_group_arn_suffix
  ecs_cluster_name          = module.app.cluster_name
  ecs_service_name          = module.app.service_name
  db_instance_identifier    = module.database.identifier
  db_free_storage_threshold = var.db_free_storage_alarm_gb * 1024 * 1024 * 1024
}
