output "documents_bucket_name" {
  description = "Documents bucket name."
  value       = aws_s3_bucket.documents.id
}

output "documents_bucket_arn" {
  description = "Documents bucket ARN."
  value       = aws_s3_bucket.documents.arn
}

output "audit_bucket_name" {
  description = "Audit export (Object Lock) bucket name."
  value       = aws_s3_bucket.audit.id
}

output "audit_bucket_arn" {
  description = "Audit export bucket ARN."
  value       = aws_s3_bucket.audit.arn
}

output "alb_logs_bucket_name" {
  description = "ALB access log bucket name."
  # Read from the bucket policy so the ALB is only created after log delivery
  # is permitted (the ALB verifies write access when access logs are enabled).
  value = aws_s3_bucket_policy.alb_logs.bucket
}

output "alb_log_prefix" {
  description = "Key prefix under which ALB access logs are written."
  value       = local.alb_log_prefix
}
