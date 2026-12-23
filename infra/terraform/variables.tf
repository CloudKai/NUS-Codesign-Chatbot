###############################################################################
# Identity and placement
#
# One root stack per course module. var.module_key namespaces every resource,
# S3 prefix, secret, log group and Knowledge Base so module A and module B can
# live in the same account or in two separate accounts without collisions.
###############################################################################

variable "project" {
  description = "Short project slug used in resource names."
  type        = string
  default     = "codesign"

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{1,20}$", var.project))
    error_message = "project must be lowercase letters, digits or dashes (2-21 chars)."
  }
}

variable "module_key" {
  description = <<-EOT
    Course module identifier (for example cde2300 or module2). It becomes part
    of every resource name, the course-material prefix course/<module_key>/ and
    the S3 state key, so a new module is a new tfvars file, not a copy of the
    templates.
  EOT
  type        = string

  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9-]{1,20}$", var.module_key))
    error_message = "module_key must be lowercase letters, digits or dashes (2-21 chars)."
  }
}

variable "module_title" {
  description = "Human-readable module name used in tags and alarm descriptions."
  type        = string
  default     = ""
}

variable "aws_region" {
  description = "Region for the app tier, S3, DSQL, ECR, Bedrock and Secrets Manager."
  type        = string
  default     = "us-west-2"
}

variable "edge_region" {
  description = "Region for CloudFront and ACM. Always us-east-1."
  type        = string
  default     = "us-east-1"

  validation {
    condition     = var.edge_region == "us-east-1"
    error_message = "CloudFront and ACM certificates for CloudFront must be created in us-east-1."
  }
}

variable "tags" {
  description = "Extra tags merged onto every resource."
  type        = map(string)
  default     = {}
}

###############################################################################
# Network (bring your own VPC, or create a small public one)
###############################################################################

variable "create_network" {
  description = "Create a VPC with public subnets. Set false to pass vpc_id and subnet_ids."
  type        = bool
  default     = false
}

variable "network_az_count" {
  description = "Number of public subnets when create_network is true."
  type        = number
  default     = 2
}

variable "vpc_id" {
  description = "Existing VPC for the app instance. Required when create_network is false."
  type        = string
  default     = ""
}

variable "subnet_ids" {
  description = "Existing public subnets (outbound internet needed for ECR, DSQL, S3, Bedrock)."
  type        = list(string)
  default     = []
}

variable "cloudfront_origin_prefix_list_id" {
  description = "Override the managed CloudFront origin-facing prefix list id (default: looked up by name)."
  type        = string
  default     = ""
}

###############################################################################
# Storage: uploads, course materials, deployment bundle
###############################################################################

variable "create_storage" {
  description = "Create the uploads, course-content and deployment-bundle buckets."
  type        = bool
  default     = true
}

variable "uploads_bucket_name" {
  description = "Existing student-upload bucket. Empty means <project>-<module>-uploads."
  type        = string
  default     = ""
}

variable "course_bucket_name" {
  description = "Existing course-content bucket. Empty means <project>-<module>-course."
  type        = string
  default     = ""
}

variable "bundle_bucket_name" {
  description = "Existing deployment-bundle bucket. Empty means <project>-<module>-bundle."
  type        = string
  default     = ""
}

variable "course_materials_prefix" {
  description = "S3 prefix holding this module's lecture notes and readings."
  type        = string
  default     = ""

  validation {
    condition     = var.course_materials_prefix == "" || (can(regex("/$", var.course_materials_prefix)) && !can(regex("^users/", var.course_materials_prefix)))
    error_message = "course_materials_prefix must end with '/' and must not use the users/ namespace."
  }
}

variable "uploads_retention_days" {
  description = "Expire student uploads after this many days. 0 keeps them forever."
  type        = number
  default     = 0
}

###############################################################################
# ECR
###############################################################################

variable "create_ecr" {
  description = "Create the ARM64 app image repository."
  type        = bool
  default     = true
}

variable "ecr_repository_name" {
  description = "Existing ECR repository name. Empty means <project>-<module>-chatbot."
  type        = string
  default     = ""
}

variable "ecr_repository_arn" {
  description = "Existing ECR repository ARN when create_ecr is false and the app reuses a shared image."
  type        = string
  default     = ""
}

variable "ecr_image_tag_mutability" {
  description = "IMMUTABLE is strongly recommended so APP_IMAGE pins a real build."
  type        = string
  default     = "IMMUTABLE"

  validation {
    condition     = contains(["IMMUTABLE", "MUTABLE"], var.ecr_image_tag_mutability)
    error_message = "ecr_image_tag_mutability must be IMMUTABLE or MUTABLE."
  }
}

###############################################################################
# Database (Aurora DSQL)
###############################################################################

variable "create_database" {
  description = "Create the Aurora DSQL cluster used by the app."
  type        = bool
  default     = true
}

variable "database_deletion_protection" {
  description = "Keep deletion protection on the DSQL cluster."
  type        = bool
  default     = true
}

variable "dsql_cluster_arn" {
  description = "Existing Aurora DSQL cluster ARN when create_database is false."
  type        = string
  default     = ""
}

variable "database_name" {
  description = "Logical database name exposed as DSQL_DATABASE."
  type        = string
  default     = "postgres"
}

variable "database_user" {
  description = "Runtime DSQL role. Never admin; admin only runs scripts/init_dsql.py."
  type        = string
  default     = "co_design_app"
}

###############################################################################
# Auth (Cognito user pool + app client)
###############################################################################

variable "create_auth" {
  description = "Create a Cognito user pool, hosted domain and app client for this module."
  type        = bool
  default     = false
}

variable "cognito_domain_prefix" {
  description = "Globally unique Cognito hosted-UI prefix. Empty means <project>-<module>."
  type        = string
  default     = ""
}

variable "cognito_callback_path" {
  description = "Callback path registered on the app client."
  type        = string
  default     = "/api/v1/auth/callback"
}

variable "cognito_refresh_token_days" {
  description = "Refresh-token validity. Controls how long a student stays signed in."
  type        = number
  default     = 30
}

variable "cognito_extra_callback_urls" {
  description = "Additional allowed callback URLs (for example a staging alias)."
  type        = list(string)
  default     = []
}

variable "cognito_extra_logout_urls" {
  description = "Additional allowed sign-out URLs."
  type        = list(string)
  default     = []
}

###############################################################################
# Knowledge Base (Bedrock + S3 Vectors)
###############################################################################

variable "create_knowledge_base" {
  description = "Create a per-module Bedrock Knowledge Base backed by S3 Vectors."
  type        = bool
  default     = false
}

variable "knowledge_base_arn" {
  description = "Existing Knowledge Base ARN when create_knowledge_base is false and course sync is on."
  type        = string
  default     = ""
}

variable "knowledge_base_metadata_filter_mode" {
  description = "required is the production filter; use degraded_unfiltered only before sidecars are ingested and verified."
  type        = string
  default     = "required"

  validation {
    condition     = contains(["required", "degraded_unfiltered"], var.knowledge_base_metadata_filter_mode)
    error_message = "knowledge_base_metadata_filter_mode must be required or degraded_unfiltered."
  }
}

variable "knowledge_base_type" {
  description = "MANAGED for the current CDE2300 course connector; VECTOR for an S3 Vectors index."
  type        = string
  default     = "MANAGED"

  validation {
    condition     = contains(["VECTOR", "MANAGED"], var.knowledge_base_type)
    error_message = "knowledge_base_type must be VECTOR or MANAGED."
  }
}

variable "vector_index_dimension" {
  description = "Embedding dimension of the S3 Vectors index (Titan Text Embeddings V2 = 1024)."
  type        = number
  default     = 1024
}

variable "embedding_model_arn" {
  description = "Embedding model for the Knowledge Base. Empty means Amazon Titan Text Embeddings V2 in aws_region."
  type        = string
  default     = ""
}

variable "knowledge_base_sync_schedule" {
  description = "Optional cron expression for Knowledge Base ingestion."
  type        = string
  default     = ""
}

###############################################################################
# AgentCore runtime
###############################################################################

variable "create_agentcore_runtime" {
  description = "Create the AgentCore runtime and publish the packaged agentcore_runtime/ code."
  type        = bool
  default     = false
}

variable "agentcore_runtime_arn" {
  description = "Existing AgentCore runtime ARN when create_agentcore_runtime is false."
  type        = string
  default     = ""
}

variable "agentcore_runtime_name" {
  description = "AgentCore runtime name. Empty means <project>_<module>_runtime. Underscores are required by AgentCore."
  type        = string
  default     = ""
}

variable "agentcore_artifact_prefix" {
  description = "S3 prefix of the packaged runtime zip in the bundle bucket."
  type        = string
  default     = ""
}

variable "agentcore_container_image_uri" {
  description = "Alternative to the code artifact: run the runtime from this ARM64 image."
  type        = string
  default     = ""
}

variable "agentcore_session_generation" {
  description = "Bump after publishing a runtime version. Terraform prefixes the app's session generation with its module name."
  type        = string
  default     = "1"
}

variable "agentcore_idle_timeout_seconds" {
  description = "AgentCore idle runtime-session timeout."
  type        = number
  default     = 1800
}

variable "agentcore_max_lifetime_seconds" {
  description = "AgentCore maximum runtime-session lifetime."
  type        = number
  default     = 28800
}

###############################################################################
# Edge (CloudFront)
###############################################################################

variable "create_edge" {
  description = "Create the CloudFront distribution and edge policies/monitoring."
  type        = bool
  default     = true
}

variable "cloudfront_distribution_id" {
  description = "Existing distribution id when create_edge is false. Policies are always created."
  type        = string
  default     = ""
}

variable "public_origin" {
  description = "Explicit public https origin. Empty means the CloudFront domain created by this stack."
  type        = string
  default     = ""
}

variable "custom_domain_name" {
  description = "Optional custom hostname (for example module2.example.edu) served by CloudFront."
  type        = string
  default     = ""
}

variable "hosted_zone_id" {
  description = "Route 53 hosted zone id for custom_domain_name. Required with custom_domain_name."
  type        = string
  default     = ""
}

variable "cloudfront_error_rate_threshold_percent" {
  description = "5xx error-rate alarm threshold for the distribution."
  type        = number
  default     = 5
}

###############################################################################
# App tier
###############################################################################

variable "deploy_app_tier" {
  description = <<-EOT
    Create the self-healing EC2 app tier. Keep false for the first apply: the
    tier needs a pushed image and a resolved PUBLIC_ORIGIN. Set true after the
    image exists and the edge is up, then apply again.
  EOT
  type        = bool
  default     = false
}

variable "app_image_uri" {
  description = "Full ARM64 ECR image URI with an immutable tag. Empty means the repository just created (not yet pullable)."
  type        = string
  default     = ""
}

variable "app_tier_capacity" {
  description = "Set 0 for the first role-only apply (IAM role and launch template, no running instance), then 1 to start."
  type        = number
  default     = 1

  validation {
    condition     = contains([0, 1], var.app_tier_capacity)
    error_message = "app_tier_capacity must be 0 or 1; the app tier is deliberately single-instance."
  }
}

variable "instance_type" {
  description = "Instance type. Keep one instance: rate limits and admission ledgers are process-local."
  type        = string
  default     = "t4g.small"

  validation {
    condition     = contains(["t4g.small", "t4g.medium", "t4g.large"], var.instance_type)
    error_message = "instance_type must be one of t4g.small, t4g.medium, t4g.large."
  }
}

variable "compose_version" {
  description = "Docker Compose release installed on the host."
  type        = string
  default     = "v2.29.7"
}

variable "compose_sha256" {
  description = "SHA-256 of the docker-compose-linux-aarch64 binary. Empty skips verification (not recommended)."
  type        = string
  default     = ""

  validation {
    condition     = var.compose_sha256 == "" || can(regex("^[0-9a-f]{64}$", var.compose_sha256))
    error_message = "compose_sha256 must be 64 lowercase hex characters."
  }
}

variable "alert_email" {
  description = "Address that receives alarm and budget notifications."
  type        = string
}

variable "monthly_budget_usd" {
  description = "Monthly account-wide AWS Budgets alert limit when create_account_budget is enabled."
  type        = number
  default     = 200

  validation {
    condition     = var.monthly_budget_usd >= 1
    error_message = "monthly_budget_usd must be at least 1."
  }
}

variable "create_account_budget" {
  description = "Create an account-wide budget alert. Enable in only one stack when courses share an account."
  type        = bool
  default     = true
}

variable "log_retention_days" {
  description = "CloudWatch log retention for the app log group."
  type        = number
  default     = 30

  validation {
    condition     = contains([7, 14, 30, 60, 90, 180, 365], var.log_retention_days)
    error_message = "log_retention_days must be a supported CloudWatch retention value."
  }
}

variable "metric_namespace" {
  description = "Base CloudWatch namespace; Terraform appends the module resource name."
  type        = string
  default     = "CoDesign"
}

variable "schedule_enabled" {
  description = "Scale the group to zero outside class hours."

  type    = bool
  default = false
}

variable "availability_function_arn" {
  description = "Optional shared CloudFront viewer-request function announcing course opening hours."
  type        = string
  default     = ""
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

###############################################################################
# Runtime configuration (the .env written on the host)
###############################################################################

variable "runtime_env" {
  description = <<-EOT
    Extra or overriding application environment values for this module. Merged
    over the production defaults in locals.tf. Stage definitions, tool
    allow-lists and prompt bundles are code (backend/, agentcore_runtime/);
    only their switches (for example STUDENT_STAGE_SELECTION) belong here.
  EOT
  type        = map(string)
  default     = {}
}

variable "runtime_secret_env" {
  description = "Sensitive env values (API keys). Prefer an out-of-band secret update; values here land in Terraform state."
  type        = map(string)
  default     = {}
  sensitive   = true
}

variable "model_provider" {
  description = "agentcore (default), bedrock or openai."
  type        = string
  default     = "agentcore"

  validation {
    condition     = contains(["agentcore", "bedrock", "openai"], var.model_provider)
    error_message = "model_provider must be agentcore, bedrock or openai."
  }
}

variable "agentcore_model_id" {
  description = "Model the AgentCore runtime calls."
  type        = string
  default     = "global.anthropic.claude-haiku-4-5-20251001-v1:0"
}

variable "agentcore_model_region" {
  description = "Region for AgentCore model invokes."
  type        = string
  default     = ""
}

variable "deep_review_model_id" {
  description = "Model used by Deep Review (Sonnet by default)."
  type        = string
  default     = "global.anthropic.claude-sonnet-4-6"
}

variable "guardrail_id" {
  description = "Bedrock guardrail id required by production AgentCore validation."
  type        = string
  default     = ""
}

variable "guardrail_version" {
  description = "Bedrock guardrail version."
  type        = string
  default     = "4"
}

variable "bedrock_invoke_model_arns" {
  description = "Model or inference-profile ARNs the instance may invoke when model_provider is bedrock."
  type        = list(string)
  default     = []
}

variable "guest_access_enabled" {
  description = "Allow the guest (unauthenticated) start path."
  type        = bool
  default     = true
}

variable "student_stage_selection" {
  description = "Students confirm stage moves (true) instead of coach auto-advance."
  type        = bool
  default     = true
}

variable "coach_limits" {
  description = "Process-local coach and upload concurrency limits for one instance."
  type = object({
    max_active_coach_requests_per_notebook = number
    max_active_coach_requests_per_user     = number
    coach_requests_per_minute              = number
    max_concurrent_model_calls             = number
    sync_threadpool_tokens                 = number
  })
  default = {
    max_active_coach_requests_per_notebook = 1
    max_active_coach_requests_per_user     = 2
    coach_requests_per_minute              = 8
    max_concurrent_model_calls             = 120
    sync_threadpool_tokens                 = 120
  }
}
