output "ecr_repository_url" {
  description = "ECR repository URL to push the image to."
  value       = aws_ecr_repository.this.repository_url
}

output "cluster_name" {
  description = "ECS cluster name."
  value       = aws_ecs_cluster.this.name
}

output "service_name" {
  description = "ECS service name."
  value       = aws_ecs_service.app.name
}

output "service_security_group_id" {
  description = "Security group of the ECS tasks."
  value       = aws_security_group.service.id
}

output "alb_dns_name" {
  description = "ALB DNS name; point your domain's CNAME/alias here."
  value       = aws_lb.this.dns_name
}

output "alb_zone_id" {
  description = "ALB hosted zone ID, for a Route 53 alias record."
  value       = aws_lb.this.zone_id
}

output "alb_arn_suffix" {
  description = "ALB ARN suffix for CloudWatch metrics."
  value       = aws_lb.this.arn_suffix
}

output "target_group_arn_suffix" {
  description = "Target group ARN suffix for CloudWatch metrics."
  value       = aws_lb_target_group.app.arn_suffix
}

output "waf_web_acl_arn" {
  description = "WAFv2 web ACL ARN."
  value       = aws_wafv2_web_acl.this.arn
}

output "app_log_group_name" {
  description = "CloudWatch log group for the application."
  value       = aws_cloudwatch_log_group.app.name
}
