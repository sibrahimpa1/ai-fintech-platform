output "secret_arns" {
  description = "Map of container env var name => Secrets Manager secret ARN."
  value       = { for k, s in aws_secretsmanager_secret.this : k => s.arn }
}

output "secret_names" {
  description = "Map of container env var name => Secrets Manager secret name (for `aws secretsmanager put-secret-value`)."
  value       = { for k, s in aws_secretsmanager_secret.this : k => s.name }
}
