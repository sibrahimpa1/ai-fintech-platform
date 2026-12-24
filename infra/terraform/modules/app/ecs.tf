###############################################################################
# ECS on Fargate (ARM64 / Graviton)
###############################################################################

locals {
  container_name = "ledgerline"
  container_port = 8000

  # Plain (non-secret) configuration. Names must match what the app reads.
  environment = {
    APP_ENV               = "production"
    AWS_REGION            = var.aws_region
    LLM_PROVIDER          = "anthropic"
    ANTHROPIC_MODEL       = var.anthropic_model
    DB_HOST               = var.db_host
    DB_PORT               = tostring(var.db_port)
    DB_NAME               = var.db_name
    DB_USER               = var.db_user
    AUTH_PROVIDER         = "cognito"
    COGNITO_USER_POOL_ID  = var.cognito_user_pool_id
    COGNITO_APP_CLIENT_ID = var.cognito_app_client_id
    DOCUMENTS_BUCKET      = var.documents_bucket_name
    AUDIT_EXPORT_BUCKET   = var.audit_bucket_name
    SEED_DEMO_DATA        = "false"
    TRUSTED_PROXY_HOPS    = "1" # the ALB appends the client address
  }

  # Secrets resolved by the ECS agent at task start; values never touch
  # Terraform state or the task definition.
  secrets = merge(
    var.app_secret_arns,
    # RDS-managed secret is JSON {"username": ..., "password": ...};
    # the ":password::" suffix selects just the password key.
    { DB_PASSWORD = "${var.db_master_secret_arn}:password::" },
  )
}

resource "aws_cloudwatch_log_group" "app" {
  name              = "/ecs/${local.name}/app"
  retention_in_days = var.log_retention_days
  kms_key_id        = var.logs_kms_key_arn
}

resource "aws_ecs_cluster" "this" {
  name = local.name

  setting {
    name  = "containerInsights"
    value = "enabled"
  }
}

resource "aws_ecs_cluster_capacity_providers" "this" {
  cluster_name       = aws_ecs_cluster.this.name
  capacity_providers = ["FARGATE"]

  default_capacity_provider_strategy {
    capacity_provider = "FARGATE"
    weight            = 1
  }
}

resource "aws_ecs_task_definition" "app" {
  family                   = "${local.name}-app"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = var.task_cpu
  memory                   = var.task_memory
  execution_role_arn       = aws_iam_role.execution.arn
  task_role_arn            = aws_iam_role.task.arn

  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "ARM64"
  }

  # Writable scratch space, since the root filesystem is read-only.
  volume {
    name = "tmp"
  }

  container_definitions = jsonencode([
    {
      name      = local.container_name
      image     = "${aws_ecr_repository.this.repository_url}:${var.image_tag}"
      essential = true

      # Hardening: immutable root FS, non-root UID/GID, no privilege escalation.
      readonlyRootFilesystem = true
      user                   = "10001:10001"
      privileged             = false

      linuxParameters = {
        initProcessEnabled = true # reap zombie processes, forward signals
        capabilities       = { drop = ["ALL"] }
      }

      portMappings = [{
        containerPort = local.container_port
        protocol      = "tcp"
      }]

      environment = [for k in sort(keys(local.environment)) : { name = k, value = local.environment[k] }]
      secrets     = [for k in sort(keys(local.secrets)) : { name = k, valueFrom = local.secrets[k] }]

      mountPoints = [{
        sourceVolume  = "tmp"
        containerPath = "/tmp"
        readOnly      = false
      }]

      # Uses the image's Python so the image needs no curl/wget.
      healthCheck = {
        command     = ["CMD-SHELL", "python -c \"import urllib.request; urllib.request.urlopen('http://127.0.0.1:${local.container_port}/api/health', timeout=3)\" || exit 1"]
        interval    = 30
        timeout     = 5
        retries     = 3
        startPeriod = 60
      }

      stopTimeout = 30

      logConfiguration = {
        logDriver = "awslogs"
        options = {
          awslogs-group         = aws_cloudwatch_log_group.app.name
          awslogs-region        = var.aws_region
          awslogs-stream-prefix = "app"
          mode                  = "non-blocking"
          max-buffer-size       = "25m"
        }
      }
    }
  ])
}

# --- service security group ---------------------------------------------------

resource "aws_security_group" "service" {
  name        = "${local.name}-ecs-service"
  description = "Ledgerline ECS tasks"
  vpc_id      = var.vpc_id

  tags = { Name = "${local.name}-ecs-service" }
}

resource "aws_vpc_security_group_ingress_rule" "service_from_alb" {
  security_group_id            = aws_security_group.service.id
  description                  = "App port from the ALB only"
  referenced_security_group_id = aws_security_group.alb.id
  ip_protocol                  = "tcp"
  from_port                    = local.container_port
  to_port                      = local.container_port
}

# HTTPS out: Anthropic API and Cognito JWKS via NAT; AWS APIs via endpoints.
resource "aws_vpc_security_group_egress_rule" "service_https" {
  security_group_id = aws_security_group.service.id
  description       = "HTTPS to AWS endpoints, Anthropic API, Cognito JWKS"
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
}

resource "aws_vpc_security_group_egress_rule" "service_postgres" {
  for_each = toset(var.data_subnet_cidrs)

  security_group_id = aws_security_group.service.id
  description       = "PostgreSQL to the data subnets"
  cidr_ipv4         = each.value
  ip_protocol       = "tcp"
  from_port         = 5432
  to_port           = 5432
}

# --- service -----------------------------------------------------------------

resource "aws_ecs_service" "app" {
  name             = "${local.name}-app"
  cluster          = aws_ecs_cluster.this.id
  task_definition  = aws_ecs_task_definition.app.arn
  desired_count    = var.min_count
  launch_type      = "FARGATE"
  platform_version = "LATEST"

  enable_execute_command            = false
  health_check_grace_period_seconds = 90
  propagate_tags                    = "SERVICE"

  deployment_minimum_healthy_percent = 100
  deployment_maximum_percent         = 200

  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }

  network_configuration {
    subnets          = var.app_subnet_ids
    security_groups  = [aws_security_group.service.id]
    assign_public_ip = false
  }

  load_balancer {
    target_group_arn = aws_lb_target_group.app.arn
    container_name   = local.container_name
    container_port   = local.container_port
  }

  lifecycle {
    # Autoscaling owns the running count after the first apply.
    ignore_changes = [desired_count]
  }

  depends_on = [aws_lb_listener.https]
}

# --- autoscaling -------------------------------------------------------------

resource "aws_appautoscaling_target" "app" {
  service_namespace  = "ecs"
  resource_id        = "service/${aws_ecs_cluster.this.name}/${aws_ecs_service.app.name}"
  scalable_dimension = "ecs:service:DesiredCount"
  min_capacity       = var.min_count
  max_capacity       = var.max_count
}

resource "aws_appautoscaling_policy" "cpu" {
  name               = "${local.name}-cpu-target"
  policy_type        = "TargetTrackingScaling"
  service_namespace  = aws_appautoscaling_target.app.service_namespace
  resource_id        = aws_appautoscaling_target.app.resource_id
  scalable_dimension = aws_appautoscaling_target.app.scalable_dimension

  target_tracking_scaling_policy_configuration {
    target_value       = var.cpu_target_utilization
    scale_in_cooldown  = 300
    scale_out_cooldown = 60

    predefined_metric_specification {
      predefined_metric_type = "ECSServiceAverageCPUUtilization"
    }
  }
}
