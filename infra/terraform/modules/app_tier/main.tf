###############################################################################
# app_tier
#
# Terraform equivalent of infra/aws/app-tier.yaml, extended for per-module
# stacks:
#
#   - one instance (min = max = 1): rate limits and the generation admission
#     ledger are process-local, so a second instance would double every limit
#   - stable Elastic IP re-attached at boot, so the CloudFront origin is fixed
#   - least-privilege instance role: ECR pull, DSQL DbConnect, uploads
#     read/write/delete under users/*, course read under the module prefix,
#     Retrieve only, InvokeAgentRuntime, one secret, one log group
#   - readiness self-heal cron -> CoDesign/ReadyOk -> ASG replacement
#   - log metric filters, alarms, dashboard input and a monthly budget
###############################################################################

variable "name" {
  description = "Resource name prefix."
  type        = string
}

variable "region" {
  description = "App region."
  type        = string
}

variable "subnet_ids" {
  description = "Public subnets for the instance."
  type        = list(string)
}

variable "security_group_id" {
  description = "Origin security group (HTTP from CloudFront only)."
  type        = string
}

variable "eip_allocation_id" {
  description = "Elastic IP the instance re-associates at boot."
  type        = string
}

variable "instance_type" {
  description = "Instance type."
  type        = string
  default     = "t4g.small"
}

variable "capacity" {
  description = "0 creates the IAM role/launch template only; 1 starts the single app instance."
  type        = number
  default     = 1

  validation {
    condition     = contains([0, 1], var.capacity)
    error_message = "capacity must be 0 or 1; the app tier is deliberately single-instance."
  }
}

variable "ami_ssm_parameter" {
  description = "SSM parameter naming the ARM64 AMI."
  type        = string
  default     = "/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64"
}

variable "app_image_uri" {
  description = "Full ARM64 image URI with an immutable tag."
  type        = string
}

variable "ecr_repository_arn" {
  description = "Repository the instance may pull."
  type        = string
}

variable "public_origin" {
  description = "PUBLIC_ORIGIN written to .env (https URL)."
  type        = string
}

variable "bundle_bucket" {
  description = "Bucket holding the deployment bundle."
  type        = string
}

variable "bundle_key" {
  description = "Object name of the deployment bundle."
  type        = string
}

variable "env_secret_arn" {
  description = "Secret with env_file and streamlit_secrets."
  type        = string
}

variable "env_secret_version_id" {
  description = "Runtime configuration revision included in the launch template."
  type        = string
}

variable "compose_version" {
  description = "Docker Compose release."
  type        = string
}

variable "compose_sha256" {
  description = "Expected SHA-256 of the Compose binary. Empty skips verification."
  type        = string
  default     = ""
}

variable "dsql_cluster_arn" {
  description = "Cluster the instance may connect to."
  type        = string
}

variable "uploads_bucket" {
  description = "Student uploads bucket name."
  type        = string
}

variable "course_bucket" {
  description = "Course content bucket name."
  type        = string
}

variable "course_prefix" {
  description = "Module prefix under the course bucket."
  type        = string
}

variable "knowledge_base_arn" {
  description = "Knowledge Base ARN for Retrieve only. Empty grants no Bedrock KB access."
  type        = string
  default     = ""
}

variable "agentcore_runtime_arn" {
  description = "AgentCore runtime ARN for InvokeAgentRuntime. Empty grants no invoke access."
  type        = string
  default     = ""
}

variable "bedrock_invoke_model_arns" {
  description = "Model ARNs for direct Bedrock invokes (MODEL_PROVIDER=bedrock only)."
  type        = list(string)
  default     = []
}

variable "alert_email" {
  description = "Alarm and budget recipient."
  type        = string
}

variable "monthly_budget_usd" {
  description = "Monthly account-wide budget alert limit."
  type        = number
}

variable "create_account_budget" {
  description = "Whether this app tier owns the account-wide budget alert."
  type        = bool
  default     = true
}

variable "log_retention_days" {
  description = "Log retention."
  type        = number
  default     = 30
}

variable "metric_namespace" {
  description = "CloudWatch namespace for app metrics."
  type        = string
  default     = "CoDesign"
}

variable "schedule_enabled" {
  description = "Scale to zero outside class hours."
  type        = bool
  default     = false
}

variable "schedule_stop_cron" {
  description = "UTC cron for scale to zero."
  type        = string
  default     = "0 15 * * *"
}

variable "schedule_start_cron" {
  description = "UTC cron for scale to one."
  type        = string
  default     = "0 22 * * *"
}

# ---------------------------------------------------------------------------
# Logs and alerts
# ---------------------------------------------------------------------------
resource "aws_cloudwatch_log_group" "app" {
  name              = "/co-design/${var.name}/app"
  retention_in_days = var.log_retention_days
}

resource "aws_sns_topic" "alerts" {
  name = "${var.name}-alerts"
}

resource "aws_sns_topic_subscription" "email" {
  topic_arn = aws_sns_topic.alerts.arn
  protocol  = "email"
  endpoint  = var.alert_email
}

# ---------------------------------------------------------------------------
# Instance role
# ---------------------------------------------------------------------------
data "aws_partition" "current" {}
data "aws_region" "current" {}
data "aws_caller_identity" "current" {}

data "aws_iam_policy_document" "assume" {
  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["ec2.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "instance" {
  name               = "${var.name}-app"
  assume_role_policy = data.aws_iam_policy_document.assume.json
}

resource "aws_iam_role_policy_attachment" "ssm" {
  role       = aws_iam_role.instance.name
  policy_arn = "arn:${data.aws_partition.current.partition}:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

data "aws_iam_policy_document" "runtime" {
  statement {
    sid       = "EcrLogin"
    effect    = "Allow"
    actions   = ["ecr:GetAuthorizationToken"]
    resources = ["*"] # AWS does not allow this action to be scoped
  }

  statement {
    sid    = "EcrPull"
    effect = "Allow"

    actions = [
      "ecr:BatchCheckLayerAvailability",
      "ecr:BatchGetImage",
      "ecr:GetDownloadUrlForLayer",
    ]

    resources = [var.ecr_repository_arn]
  }

  statement {
    sid       = "DsqlRuntimeConnect"
    effect    = "Allow"
    actions   = ["dsql:DbConnect"]
    resources = [var.dsql_cluster_arn]
  }

  statement {
    sid       = "UploadsList"
    effect    = "Allow"
    actions   = ["s3:ListBucket"]
    resources = ["arn:${data.aws_partition.current.partition}:s3:::${var.uploads_bucket}"]

    condition {
      test     = "StringLike"
      variable = "s3:prefix"
      values   = ["users/*"]
    }
  }

  statement {
    sid    = "UploadsUsersReadWriteDelete"
    effect = "Allow"

    actions = [
      "s3:GetObject",
      "s3:PutObject",
      "s3:DeleteObject",
    ]

    resources = ["arn:${data.aws_partition.current.partition}:s3:::${var.uploads_bucket}/users/*"]
  }

  statement {
    sid       = "CourseList"
    effect    = "Allow"
    actions   = ["s3:ListBucket"]
    resources = ["arn:${data.aws_partition.current.partition}:s3:::${var.course_bucket}"]

    condition {
      test     = "StringLike"
      variable = "s3:prefix"
      values   = ["${var.course_prefix}*"]
    }
  }

  statement {
    sid       = "CourseReadOnly"
    effect    = "Allow"
    actions   = ["s3:GetObject"]
    resources = ["arn:${data.aws_partition.current.partition}:s3:::${var.course_bucket}/${var.course_prefix}*"]
  }

  statement {
    sid       = "BundleRead"
    effect    = "Allow"
    actions   = ["s3:GetObject"]
    resources = ["arn:${data.aws_partition.current.partition}:s3:::${var.bundle_bucket}/${var.bundle_key}"]
  }

  dynamic "statement" {
    for_each = var.knowledge_base_arn != "" ? [1] : []
    content {
      sid       = "KnowledgeBaseRetrieveOnly"
      effect    = "Allow"
      actions   = ["bedrock:Retrieve"]
      resources = [var.knowledge_base_arn]
    }
  }

  dynamic "statement" {
    for_each = var.agentcore_runtime_arn != "" ? [1] : []
    content {
      sid       = "AgentCoreInvoke"
      effect    = "Allow"
      actions   = ["bedrock-agentcore:InvokeAgentRuntime"]
      resources = [var.agentcore_runtime_arn, "${var.agentcore_runtime_arn}/runtime-endpoint/*"]
    }
  }

  dynamic "statement" {
    for_each = length(var.bedrock_invoke_model_arns) > 0 ? [1] : []
    content {
      sid    = "BedrockInvokeModels"
      effect = "Allow"

      actions = [
        "bedrock:InvokeModel",
        "bedrock:InvokeModelWithResponseStream",
      ]

      resources = var.bedrock_invoke_model_arns
    }
  }

  statement {
    sid       = "HostEnvSecret"
    effect    = "Allow"
    actions   = ["secretsmanager:GetSecretValue"]
    resources = [var.env_secret_arn]
  }

  statement {
    sid    = "AppLogs"
    effect = "Allow"

    actions = [
      "logs:CreateLogStream",
      "logs:PutLogEvents",
      "logs:DescribeLogStreams",
    ]

    resources = [aws_cloudwatch_log_group.app.arn]
  }

  statement {
    sid       = "ReadyMetric"
    effect    = "Allow"
    actions   = ["cloudwatch:PutMetricData"]
    resources = ["*"]

    condition {
      test     = "StringEquals"
      variable = "cloudwatch:namespace"
      values   = [var.metric_namespace]
    }
  }

  statement {
    sid       = "SelfHeal"
    effect    = "Allow"
    actions   = ["autoscaling:SetInstanceHealth"]
    resources = ["arn:${data.aws_partition.current.partition}:autoscaling:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:autoScalingGroup:*:autoScalingGroupName/${var.name}-asg"]
  }

  # Cold boot and replacements attach this course's stable origin IP only to
  # resources tagged as its own app tier.
  statement {
    sid       = "AssociateCourseOriginIp"
    effect    = "Allow"
    actions   = ["ec2:AssociateAddress"]
    resources = ["arn:${data.aws_partition.current.partition}:ec2:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:elastic-ip/${var.eip_allocation_id}"]
  }

  statement {
    sid     = "AssociateTaggedCourseOrigin"
    effect  = "Allow"
    actions = ["ec2:AssociateAddress"]
    resources = [
      "arn:${data.aws_partition.current.partition}:ec2:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:instance/*",
      "arn:${data.aws_partition.current.partition}:ec2:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:network-interface/*",
    ]
    condition {
      test     = "StringEquals"
      variable = "ec2:ResourceTag/Name"
      values   = ["${var.name}-app"]
    }
  }
}

resource "aws_iam_role_policy" "runtime" {
  name   = "app-runtime"
  role   = aws_iam_role.instance.id
  policy = data.aws_iam_policy_document.runtime.json
}

resource "aws_iam_instance_profile" "instance" {
  name = "${var.name}-app"
  role = aws_iam_role.instance.name
}

# ---------------------------------------------------------------------------
# Launch template and group
# ---------------------------------------------------------------------------
locals {
  compose_verify_block = var.compose_sha256 == "" ? join("\n", [
    "echo 'WARNING: compose_sha256 was not pinned; skipping binary verification' >&2",
    ]) : join("\n", [
    "echo '${var.compose_sha256}  /usr/local/lib/docker/cli-plugins/docker-compose' | sha256sum -c -",
  ])
}

resource "aws_launch_template" "app" {
  depends_on = [aws_iam_role_policy.runtime, aws_iam_role_policy_attachment.ssm]

  name_prefix   = "${var.name}-app-"
  image_id      = data.aws_ssm_parameter.ami.value
  instance_type = var.instance_type

  iam_instance_profile {
    arn = aws_iam_instance_profile.instance.arn
  }

  metadata_options {
    http_tokens                 = "required"
    http_put_response_hop_limit = 2
    http_endpoint               = "enabled"
  }

  network_interfaces {
    associate_public_ip_address = true
    security_groups             = [var.security_group_id]
  }

  block_device_mappings {
    device_name = "/dev/xvda"

    ebs {
      volume_size           = 20
      volume_type           = "gp3"
      encrypted             = true
      delete_on_termination = true
    }
  }

  user_data = base64encode(templatefile("${path.module}/user_data.sh.tftpl", {
    region                = var.region
    metric_namespace      = var.metric_namespace
    eip_allocation_id     = var.eip_allocation_id
    compose_version       = var.compose_version
    compose_verify_block  = local.compose_verify_block
    bundle_bucket         = var.bundle_bucket
    bundle_key            = var.bundle_key
    env_secret_arn        = var.env_secret_arn
    env_secret_version_id = var.env_secret_version_id
    app_image_uri         = var.app_image_uri
    ecr_registry          = split("/", var.app_image_uri)[0]
    public_origin         = var.public_origin
    log_group             = aws_cloudwatch_log_group.app.name
  }))

  tag_specifications {
    resource_type = "instance"
    tags          = { Name = "${var.name}-app" }
  }

  tag_specifications {
    resource_type = "volume"
    tags          = { Name = "${var.name}-app" }
  }

  tag_specifications {
    resource_type = "network-interface"
    tags          = merge(var.extra_tags, { Name = "${var.name}-app" })
  }
}

data "aws_ssm_parameter" "ami" {
  name = var.ami_ssm_parameter
}

resource "aws_autoscaling_group" "app" {
  name = "${var.name}-asg"

  min_size         = var.capacity
  max_size         = var.capacity
  desired_capacity = var.capacity

  vpc_zone_identifier       = var.subnet_ids
  health_check_type         = "EC2"
  health_check_grace_period = 600

  launch_template {
    id      = aws_launch_template.app.id
    version = aws_launch_template.app.latest_version
  }

  metrics_granularity = "1Minute"
  enabled_metrics     = ["GroupInServiceInstances", "GroupDesiredCapacity"]

  # Replace the instance on every new launch-template version (new image,
  # bundle, secret or runtime generation) instead of leaving stale containers.
  instance_refresh {
    strategy = "Rolling"

    preferences {
      min_healthy_percentage = 0
      max_healthy_percentage = 100
    }
  }

  tag {
    key                 = "Name"
    value               = "${var.name}-app"
    propagate_at_launch = true
  }

  dynamic "tag" {
    for_each = { for key, value in var.extra_tags : key => value }
    content {
      key                 = tag.key
      value               = tag.value
      propagate_at_launch = true
    }
  }
}

variable "extra_tags" {
  description = "Propagated instance tags."
  type        = map(string)
  default     = {}
}

resource "aws_autoscaling_schedule" "stop" {
  count = var.schedule_enabled && var.capacity > 0 ? 1 : 0

  scheduled_action_name  = "${var.name}-stop"
  autoscaling_group_name = aws_autoscaling_group.app.name
  min_size               = 0
  max_size               = 0
  desired_capacity       = 0
  recurrence             = var.schedule_stop_cron
}

resource "aws_autoscaling_schedule" "start" {
  count = var.schedule_enabled && var.capacity > 0 ? 1 : 0

  scheduled_action_name  = "${var.name}-start"
  autoscaling_group_name = aws_autoscaling_group.app.name
  min_size               = 1
  max_size               = 1
  desired_capacity       = 1
  recurrence             = var.schedule_start_cron
}

# ---------------------------------------------------------------------------
# Metrics, alarms and budget
# ---------------------------------------------------------------------------
resource "aws_cloudwatch_log_metric_filter" "coach_turn_perf" {
  name           = "${var.name}-coach-turn-perf"
  log_group_name = aws_cloudwatch_log_group.app.name
  pattern        = "\"coach_turn_perf\""

  metric_transformation {
    namespace     = var.metric_namespace
    name          = "CoachTurnPerfEvents"
    value         = "1"
    default_value = "0"
  }
}

resource "aws_cloudwatch_log_metric_filter" "rate_limited" {
  name           = "${var.name}-rate-limited"
  log_group_name = aws_cloudwatch_log_group.app.name
  pattern        = "?\"coach_rate_limited\" ?\"rate_limited request_id\""

  metric_transformation {
    namespace     = var.metric_namespace
    name          = "RateLimitedTurns"
    value         = "1"
    default_value = "0"
  }
}

resource "aws_cloudwatch_log_metric_filter" "errors" {
  name           = "${var.name}-errors"
  log_group_name = aws_cloudwatch_log_group.app.name
  pattern        = "?ERROR ?Traceback"

  metric_transformation {
    namespace     = var.metric_namespace
    name          = "AppErrorLines"
    value         = "1"
    default_value = "0"
  }
}

resource "aws_cloudwatch_metric_alarm" "ready" {
  alarm_name        = "${var.name}-ready"
  alarm_description = "The app readiness probe failed for 3 of the last 3 minutes (or stopped reporting)."

  namespace   = var.schedule_enabled ? null : var.metric_namespace
  metric_name = var.schedule_enabled ? null : "ReadyOk"

  statistic           = var.schedule_enabled ? null : "Minimum"
  period              = var.schedule_enabled ? null : 60
  evaluation_periods  = 3
  datapoints_to_alarm = 3
  threshold           = 1
  comparison_operator = "LessThanThreshold"
  treat_missing_data  = "breaching"

  dynamic "metric_query" {
    for_each = var.schedule_enabled ? [1] : []
    content {
      id          = "availability"
      expression  = "IF(desired>0,FILL(ready,0),1)"
      return_data = true
    }
  }
  dynamic "metric_query" {
    for_each = var.schedule_enabled ? {
      desired = { namespace = "AWS/AutoScaling", name = "GroupDesiredCapacity", dimensions = { AutoScalingGroupName = aws_autoscaling_group.app.name } }
      ready   = { namespace = var.metric_namespace, name = "ReadyOk", dimensions = {} }
    } : {}
    content {
      id = metric_query.key
      metric {
        namespace   = metric_query.value.namespace
        metric_name = metric_query.value.name
        dimensions  = metric_query.value.dimensions
        period      = 60
        stat        = "Minimum"
      }
    }
  }

  alarm_actions = [aws_sns_topic.alerts.arn]
}

resource "aws_cloudwatch_metric_alarm" "in_service" {
  alarm_name        = "${var.name}-in-service"
  alarm_description = "No in-service instance in the group."

  namespace   = var.schedule_enabled ? null : "AWS/AutoScaling"
  metric_name = var.schedule_enabled ? null : "GroupInServiceInstances"
  dimensions = var.schedule_enabled ? null : {
    AutoScalingGroupName = aws_autoscaling_group.app.name
  }

  statistic           = var.schedule_enabled ? null : "Minimum"
  period              = var.schedule_enabled ? null : 60
  evaluation_periods  = 5
  datapoints_to_alarm = 5
  threshold           = 1
  comparison_operator = "LessThanThreshold"
  treat_missing_data  = "breaching"

  dynamic "metric_query" {
    for_each = var.schedule_enabled ? [1] : []
    content {
      id          = "availability"
      expression  = "IF(desired>0,FILL(inservice,0),1)"
      return_data = true
    }
  }
  dynamic "metric_query" {
    for_each = var.schedule_enabled ? { desired = "GroupDesiredCapacity", inservice = "GroupInServiceInstances" } : {}
    content {
      id = metric_query.key
      metric {
        namespace   = "AWS/AutoScaling"
        metric_name = metric_query.value
        dimensions  = { AutoScalingGroupName = aws_autoscaling_group.app.name }
        period      = 60
        stat        = "Minimum"
      }
    }
  }

  alarm_actions = [aws_sns_topic.alerts.arn]
}

resource "aws_cloudwatch_metric_alarm" "rate_limited" {
  alarm_name        = "${var.name}-rate-limited"
  alarm_description = "Many coach turns were answered with 429 in 5 minutes. Students are waiting or being refused."

  namespace   = var.metric_namespace
  metric_name = "RateLimitedTurns"

  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 30
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"

  alarm_actions = [aws_sns_topic.alerts.arn]
}

resource "aws_cloudwatch_metric_alarm" "errors" {
  alarm_name        = "${var.name}-errors"
  alarm_description = "A burst of ERROR or Traceback lines in the app logs."

  namespace   = var.metric_namespace
  metric_name = "AppErrorLines"

  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 20
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"

  alarm_actions = [aws_sns_topic.alerts.arn]
}

resource "aws_budgets_budget" "monthly" {
  count        = var.create_account_budget ? 1 : 0
  name         = "${var.name}-monthly"
  budget_type  = "COST"
  limit_amount = tostring(var.monthly_budget_usd)
  limit_unit   = "USD"
  time_unit    = "MONTHLY"

  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 80
    threshold_type             = "PERCENTAGE"
    notification_type          = "ACTUAL"
    subscriber_email_addresses = [var.alert_email]
  }

  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 100
    threshold_type             = "PERCENTAGE"
    notification_type          = "FORECASTED"
    subscriber_email_addresses = [var.alert_email]
  }
}

moved {
  from = aws_budgets_budget.monthly
  to   = aws_budgets_budget.monthly[0]
}

output "autoscaling_group_name" {
  description = "ASG name (used by the readiness self-heal policy)."
  value       = aws_autoscaling_group.app.name
}

output "log_group_name" {
  description = "App log group name."
  value       = aws_cloudwatch_log_group.app.name
}

output "account_budget_name" {
  description = "Account-wide budget owned by this module, or empty when another stack owns it."
  value       = try(aws_budgets_budget.monthly[0].name, "")
}

output "alert_topic_arn" {
  description = "App alarm topic."
  value       = aws_sns_topic.alerts.arn
}

output "instance_role_arn" {
  description = "Instance profile role, for SSM and manual troubleshooting."
  value       = aws_iam_role.instance.arn
}
