output "alb_dns_name" {
  description = "Public DNS name of the ALB. Create a CNAME/alias for your domain pointing here."
  value       = module.app.alb_dns_name
}

output "ecr_repository_url" {
  description = "Push the Ledgerline image here."
  value       = module.app.ecr_repository_url
}

output "ecs_cluster_name" {
  description = "ECS cluster name."
  value       = module.app.cluster_name
}

output "ecs_service_name" {
  description = "ECS service name."
  value       = module.app.service_name
}

output "cognito_user_pool_id" {
  description = "Cognito user pool ID (COGNITO_USER_POOL_ID)."
  value       = module.auth.user_pool_id
}

output "cognito_app_client_id" {
  description = "Cognito app client ID (COGNITO_APP_CLIENT_ID)."
  value       = module.auth.app_client_id
}

output "db_endpoint" {
  description = "RDS PostgreSQL hostname."
  value       = module.database.address
}

output "db_master_secret_arn" {
  description = "ARN of the RDS-managed master credentials secret."
  value       = module.database.master_user_secret_arn
}

output "app_secret_names" {
  description = "Secrets Manager secret names to populate out-of-band."
  value       = module.secrets.secret_names
}

output "documents_bucket" {
  description = "Documents bucket name."
  value       = module.storage.documents_bucket_name
}

output "audit_export_bucket" {
  description = "WORM audit export bucket name."
  value       = module.storage.audit_bucket_name
}

output "waf_web_acl_arn" {
  description = "WAFv2 web ACL attached to the ALB."
  value       = module.app.waf_web_acl_arn
}

output "alarm_topic_arn" {
  description = "SNS topic for CloudWatch alarms."
  value       = module.monitoring.sns_topic_arn
}

output "nat_public_ips" {
  description = "NAT egress IPs (for allow-listing on third-party APIs)."
  value       = module.network.nat_public_ips
}
