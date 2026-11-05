output "data_key_arn" {
  description = "ARN of the data-at-rest CMK (RDS, S3, ECR)."
  value       = aws_kms_key.data.arn
}

output "logs_secrets_key_arn" {
  description = "ARN of the CMK for CloudWatch Logs, Secrets Manager and SNS."
  value       = aws_kms_key.logs_secrets.arn
}
