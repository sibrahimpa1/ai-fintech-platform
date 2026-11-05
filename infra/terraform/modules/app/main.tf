###############################################################################
# Application tier: ECR, ECS Fargate service, ALB, WAF
#
# Resources are split by concern:
#   ecr.tf  - image repository
#   iam.tf  - task execution role and task role
#   ecs.tf  - cluster, task definition, service, autoscaling
#   alb.tf  - load balancer, listeners, target group
#   waf.tf  - WAFv2 web ACL and logging
###############################################################################

locals {
  name       = "${var.project}-${var.environment}"
  account_id = data.aws_caller_identity.current.account_id
  partition  = data.aws_partition.current.partition
}

data "aws_caller_identity" "current" {}
data "aws_partition" "current" {}
