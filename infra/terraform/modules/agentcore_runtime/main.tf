###############################################################################
# agentcore_runtime
#
# Publishes agentcore_runtime/ as a Bedrock AgentCore runtime plus its DEFAULT
# endpoint. The code artifact is a zip in S3 (bucket + prefix), built outside
# Terraform because it vendors Linux ARM64 site-packages; see
# infra/terraform/scripts/package_agentcore_runtime.sh.
#
# Keep this module optional: the app can also point at a runtime that already
# exists (var.agentcore_runtime_arn).
###############################################################################

variable "name" {
  description = "Resource name prefix."
  type        = string
}

variable "runtime_name" {
  description = "AgentCore runtime name (letters, digits, underscores)."
  type        = string
}

variable "region" {
  description = "Runtime region."
  type        = string
}

variable "artifact_bucket" {
  description = "Bucket holding the packaged runtime zip."
  type        = string
}

variable "artifact_prefix" {
  description = "S3 prefix of the packaged runtime zip."
  type        = string
}

variable "container_image_uri" {
  description = "Use a container image instead of the S3 code artifact. Empty uses the code artifact."
  type        = string
  default     = ""
}

variable "runtime_runtime" {
  description = "Managed Python runtime for the code artifact."
  type        = string
  default     = "PYTHON_3_14"
}

variable "entry_point" {
  description = "Runtime entry point. OpenTelemetry instrumentation is required by the runtime contract."
  type        = list(string)
  default     = ["opentelemetry-instrument", "main.py"]
}

variable "idle_timeout_seconds" {
  description = "Idle runtime-session timeout."
  type        = number
  default     = 1800
}

variable "max_lifetime_seconds" {
  description = "Maximum runtime-session lifetime."
  type        = number
  default     = 28800
}

variable "model_arns" {
  description = "Bedrock model or inference-profile ARNs the runtime may invoke."
  type        = list(string)
}

variable "environment_variables" {
  description = "Runtime environment (model ids, guardrail, module content switches)."
  type        = map(string)
  default     = {}
}

variable "description" {
  description = "Runtime description shown in the console."
  type        = string
  default     = "Co-design coaching runtime"
}

data "aws_caller_identity" "current" {}

locals {
  account_id = data.aws_caller_identity.current.account_id
}

data "aws_iam_policy_document" "assume" {
  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["bedrock-agentcore.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [local.account_id]
    }
  }
}

resource "aws_iam_role" "runtime" {
  name               = "${var.name}-agentcore"
  assume_role_policy = data.aws_iam_policy_document.assume.json
}

data "aws_iam_policy_document" "runtime" {
  statement {
    sid    = "InvokeCoachingModels"
    effect = "Allow"

    actions = [
      "bedrock:InvokeModel",
      "bedrock:InvokeModelWithResponseStream",
    ]

    resources = var.model_arns
  }

  statement {
    sid    = "ReadCodeArtifact"
    effect = "Allow"

    actions   = ["s3:GetObject", "s3:GetObjectVersion"]
    resources = ["arn:${data.aws_partition.current.partition}:s3:::${var.artifact_bucket}/${var.artifact_prefix}*"]
  }

  dynamic "statement" {
    for_each = var.container_image_uri != "" ? [1] : []
    content {
      sid    = "PullRuntimeImage"
      effect = "Allow"

      actions = [
        "ecr:GetAuthorizationToken",
        "ecr:BatchCheckLayerAvailability",
        "ecr:BatchGetImage",
        "ecr:GetDownloadUrlForLayer",
      ]

      resources = ["*"]
    }
  }

  statement {
    sid    = "RuntimeLogs"
    effect = "Allow"

    actions = [
      "logs:CreateLogGroup",
      "logs:CreateLogStream",
      "logs:PutLogEvents",
      "logs:DescribeLogStreams",
    ]

    resources = ["arn:${data.aws_partition.current.partition}:logs:${var.region}:${local.account_id}:log-group:/aws/bedrock-agentcore/*"]
  }

  statement {
    sid    = "RuntimeTraces"
    effect = "Allow"

    actions = [
      "xray:PutTraceSegments",
      "xray:PutTelemetryRecords",
    ]

    resources = ["*"]
  }

  statement {
    sid    = "WorkloadIdentity"
    effect = "Allow"

    actions = [
      "bedrock-agentcore:GetWorkloadAccessToken",
      "bedrock-agentcore:GetWorkloadAccessTokenForJWT",
    ]

    resources = ["*"]
  }
}

data "aws_partition" "current" {}

resource "aws_iam_role_policy" "runtime" {
  name   = "runtime"
  role   = aws_iam_role.runtime.id
  policy = data.aws_iam_policy_document.runtime.json
}

resource "aws_bedrockagentcore_agent_runtime" "this" {
  agent_runtime_name = var.runtime_name
  description        = var.description
  role_arn           = aws_iam_role.runtime.arn

  agent_runtime_artifact {
    dynamic "code_configuration" {
      for_each = var.container_image_uri == "" ? [1] : []
      content {
        entry_point = var.entry_point
        runtime     = var.runtime_runtime

        code {
          s3 {
            bucket = var.artifact_bucket
            prefix = var.artifact_prefix
          }
        }
      }
    }

    dynamic "container_configuration" {
      for_each = var.container_image_uri != "" ? [1] : []
      content {
        container_uri = var.container_image_uri
      }
    }
  }

  protocol_configuration {
    server_protocol = "HTTP"
  }

  network_configuration {
    network_mode = "PUBLIC"
  }

  lifecycle_configuration {
    idle_runtime_session_timeout = var.idle_timeout_seconds
    max_lifetime                 = var.max_lifetime_seconds
  }

  environment_variables = var.environment_variables
}

# The DEFAULT endpoint is created automatically with the runtime. Creating it
# again here would conflict; the app's AGENTCORE_QUALIFIER is therefore DEFAULT.

output "agent_runtime_arn" {
  description = "Runtime ARN for the instance policy and AGENTCORE_RUNTIME_ARN."
  value       = aws_bedrockagentcore_agent_runtime.this.agent_runtime_arn
}

output "agent_runtime_id" {
  description = "Runtime id."
  value       = aws_bedrockagentcore_agent_runtime.this.agent_runtime_id
}

output "agent_runtime_version" {
  description = "Published runtime version."
  value       = aws_bedrockagentcore_agent_runtime.this.agent_runtime_version
}

output "role_arn" {
  description = "Runtime execution role ARN."
  value       = aws_iam_role.runtime.arn
}
