output "user_pool_id" {
  description = "Cognito user pool ID."
  value       = aws_cognito_user_pool.this.id
}

output "user_pool_arn" {
  description = "Cognito user pool ARN."
  value       = aws_cognito_user_pool.this.arn
}

output "user_pool_endpoint" {
  description = "Issuer endpoint (used to build the JWKS URL)."
  value       = aws_cognito_user_pool.this.endpoint
}

output "app_client_id" {
  description = "Web app client ID."
  value       = aws_cognito_user_pool_client.web.id
}

output "group_names" {
  description = "Role groups created in the pool."
  value       = [for g in aws_cognito_user_group.this : g.name]
}
