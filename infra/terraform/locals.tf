data "aws_caller_identity" "current" {}
data "aws_partition" "current" {}

locals {
  name        = "${var.project}-${var.module_key}"
  module_name = var.module_title != "" ? var.module_title : var.module_key
  account_id  = data.aws_caller_identity.current.account_id
  partition   = data.aws_partition.current.partition

  # Runtime affinity and custom metrics must stay distinct when courses reuse
  # one AgentCore runtime and one CloudWatch account.
  session_generation = "${local.name}:${var.agentcore_session_generation}"
  metric_namespace   = "${var.metric_namespace}-${local.name}"

  tags = merge(
    {
      Project     = var.project
      Module      = var.module_key
      ModuleTitle = local.module_name
      ManagedBy   = "terraform"
      PartOf      = "co-design-chatbot"
    },
    var.tags,
  )

  # ---------------------------------------------------------------------------
  # Network
  # ---------------------------------------------------------------------------
  vpc_id     = var.vpc_id != "" ? var.vpc_id : try(module.network[0].vpc_id, "")
  subnet_ids = length(var.subnet_ids) > 0 ? var.subnet_ids : try(module.network[0].public_subnet_ids, [])

  # ---------------------------------------------------------------------------
  # Buckets. Names are resolved from variables first so a module can join an
  # existing shared bucket instead of creating a duplicate.
  # ---------------------------------------------------------------------------
  uploads_bucket = var.uploads_bucket_name != "" ? var.uploads_bucket_name : "${local.name}-uploads"
  course_bucket  = var.course_bucket_name != "" ? var.course_bucket_name : "${local.name}-course"
  bundle_bucket  = var.bundle_bucket_name != "" ? var.bundle_bucket_name : "${local.name}-bundle"

  uploads_bucket_arn = "arn:${local.partition}:s3:::${local.uploads_bucket}"
  course_bucket_arn  = "arn:${local.partition}:s3:::${local.course_bucket}"

  # Course materials are namespaced per module so one bucket can serve several
  # modules without a Knowledge Base ever seeing another module's PDFs.
  course_prefix = var.course_materials_prefix != "" ? var.course_materials_prefix : "course/${var.module_key}/"

  # ---------------------------------------------------------------------------
  # Compute, database and retrieval
  # ---------------------------------------------------------------------------
  ecr_repository_url = try(module.ecr[0].repository_url, "")
  ecr_repository_arn = var.ecr_repository_arn != "" ? var.ecr_repository_arn : try(module.ecr[0].repository_arn, "")

  app_image_uri = var.app_image_uri != "" ? var.app_image_uri : local.ecr_repository_url != "" ? "${local.ecr_repository_url}:latest" : ""

  dsql_cluster_arn = var.create_database ? try(module.database[0].cluster_arn, "") : var.dsql_cluster_arn
  dsql_endpoint = (
    var.create_database
    ? try(module.database[0].endpoint, "")
    : var.dsql_cluster_arn != ""
    ? "${element(reverse(split("/", var.dsql_cluster_arn)), 0)}.dsql.${var.aws_region}.on.aws"
    : ""
  )

  embedding_model_arn = var.embedding_model_arn != "" ? var.embedding_model_arn : "arn:${local.partition}:bedrock:${var.aws_region}::foundation-model/amazon.titan-embed-text-v2:0"

  knowledge_base_arn = var.create_knowledge_base ? try(module.knowledge_base[0].arn, "") : var.knowledge_base_arn
  knowledge_base_id = (
    var.create_knowledge_base
    ? try(module.knowledge_base[0].id, "")
    : var.knowledge_base_arn != ""
    ? element(reverse(split("/", var.knowledge_base_arn)), 0)
    : ""
  )

  agentcore_runtime_arn     = var.create_agentcore_runtime ? try(module.agentcore_runtime[0].agent_runtime_arn, "") : var.agentcore_runtime_arn
  agentcore_qualifier       = "DEFAULT"
  agentcore_artifact_prefix = var.agentcore_artifact_prefix != "" ? var.agentcore_artifact_prefix : "agentcore/${var.module_key}/"

  # Inference-profile ids (for example global.anthropic.*) cannot be turned
  # into foundation-model ARNs safely. The release owner supplies the approved
  # profile plus destination-model ARNs for both Fast Chat and Deep Review.
  runtime_model_arns = var.bedrock_invoke_model_arns

  agentcore_model_region = var.agentcore_model_region != "" ? var.agentcore_model_region : var.aws_region

  # ---------------------------------------------------------------------------
  # Edge
  # ---------------------------------------------------------------------------
  distribution_domain = var.create_edge ? try(module.edge[0].distribution_domain_name, "") : ""
  public_origin = (
    var.public_origin != ""
    ? var.public_origin
    : var.custom_domain_name != ""
    ? "https://${var.custom_domain_name}"
    : local.distribution_domain != ""
    ? "https://${local.distribution_domain}"
    : ""
  )

  cloudfront_distribution_id = var.create_edge ? try(module.edge[0].distribution_id, "") : var.cloudfront_distribution_id

  # ---------------------------------------------------------------------------
  # Deployment bundle. The files come straight from this repository so a module
  # cannot drift from the reviewed Compose/Caddy setup.
  # ---------------------------------------------------------------------------
  bundle_files = {
    "compose.prod.yaml"            = "${path.module}/../../compose.prod.yaml"
    "compose.module.override.yaml" = "${path.module}/assets/compose.module.override.yaml"
    "Caddyfile"                    = "${path.module}/../../Caddyfile"
    "scripts/deploy_ecr.sh"        = "${path.module}/../../scripts/deploy_ecr.sh"
  }

  bundle_sha = substr(
    sha256(join("", [for key in sort(keys(local.bundle_files)) : file(local.bundle_files[key])])),
    0,
    16,
  )
  bundle_key = "bundles/${var.module_key}/${local.bundle_sha}.tar.gz"

  # ---------------------------------------------------------------------------
  # Streamlit secrets: the Cognito app-client table FastAPI reads when the
  # matching environment variables are absent. Empty when auth is external.
  # ---------------------------------------------------------------------------
  streamlit_secrets = var.create_auth ? join("\n", [
    "[auth]",
    "# Written by Terraform for ${local.name}. Do not commit.",
    "redirect_uri = \"${local.public_origin}${var.cognito_callback_path}\"",
    "client_id = \"${module.auth[0].client_id}\"",
    "client_secret = \"${module.auth[0].client_secret}\"",
    "server_metadata_url = \"${module.auth[0].server_metadata_url}\"",
    "client_kwargs = { scope = \"openid email profile\", prompt = \"login\" }",
    "",
  ]) : ""

  # ---------------------------------------------------------------------------
  # Runtime environment written to /opt/co-design/.env on the app instance.
  #
  # Matches compose.prod.yaml and the fail-closed production validation in
  # backend/settings.py. Content-specific switches for a new module go through
  # var.runtime_env; stage definitions, tools and prompts stay in code.
  # ---------------------------------------------------------------------------
  base_runtime_env = {
    APP_ENV                                  = "production"
    USE_LOCAL_API                            = "true"
    AUTH_COOKIE_SECURE                       = "true"
    GUEST_ACCESS_ENABLED                     = var.guest_access_enabled ? "true" : "false"
    STUDENT_STAGE_SELECTION                  = var.student_stage_selection ? "true" : "false"
    AUTO_ADVANCE_STAGES                      = var.student_stage_selection ? "false" : "true"
    DATABASE_PROVIDER                        = "dsql"
    DSQL_ENDPOINT                            = local.dsql_endpoint
    DSQL_DATABASE                            = var.database_name
    DSQL_USER                                = var.database_user
    DSQL_SSLROOTCERT                         = "/etc/ssl/certs/ca-certificates.crt"
    FILE_STORAGE_PROVIDER                    = "s3"
    AWS_REGION                               = var.aws_region
    USER_UPLOADS_BUCKET                      = local.uploads_bucket
    COURSE_MATERIALS_BUCKET                  = local.course_bucket
    COURSE_MATERIALS_PREFIX                  = local.course_prefix
    COURSE_MATERIAL_SYNC_ENABLED             = local.knowledge_base_arn != "" ? "true" : "false"
    KNOWLEDGE_BASE_METADATA_FILTER_MODE      = var.knowledge_base_metadata_filter_mode
    KNOWLEDGE_BASE_REGION                    = var.aws_region
    MODEL_PROVIDER                           = var.model_provider
    MOCK_OPENAI                              = "false"
    AGENTCORE_QUALIFIER                      = local.agentcore_qualifier
    AGENTCORE_SESSION_AFFINITY_ENABLED       = "true"
    AGENTCORE_SESSION_GENERATION             = local.session_generation
    AGENTCORE_MODEL_PROVIDER                 = "bedrock"
    AGENTCORE_MODEL_ID                       = var.agentcore_model_id
    AGENTCORE_MODEL_REGION                   = local.agentcore_model_region
    AGENTCORE_TIMEOUT_SECONDS                = "110"
    AGENTCORE_MAX_RETRIES                    = "0"
    DEEP_REVIEW_AGENTCORE_TIMEOUT_SECONDS    = "200"
    DEEP_REVIEW_JOB_TIMEOUT_SECONDS          = "240"
    DEEP_REVIEW_BEDROCK_READ_TIMEOUT_SECONDS = "180"
    DEEP_REVIEW_INTERVAL_TURNS               = "3"
    ROUTER_MODEL_PROVIDER                    = "bedrock"
    ROUTER_MODEL_ID                          = var.agentcore_model_id
    QA_MODEL_PROVIDER                        = "bedrock"
    QA_MODEL_ID                              = var.agentcore_model_id
    COACHING_MODEL_PROVIDER                  = "bedrock"
    COACHING_MODEL_ID                        = var.agentcore_model_id
    REVIEW_INCREMENTAL_MODEL_PROVIDER        = "bedrock"
    REVIEW_INCREMENTAL_MODEL_ID              = var.agentcore_model_id
    REVIEW_DEEP_MODEL_PROVIDER               = "bedrock"
    REVIEW_DEEP_MODEL_ID                     = var.deep_review_model_id
    ROUTER_MIN_CONFIDENCE                    = "0.60"
    GUARDRAIL_VERSION                        = var.guardrail_version
    COACH_STREAM_REPLY_DELTAS_ENABLED        = "true"
    FAST_CHAT_PROMPT_CACHE_ENABLED           = "true"
    FAST_CHAT_RECENT_VERBATIM_MESSAGES       = "6"
    FAST_CHAT_RECENT_HISTORY_MAX_TOKENS      = "3000"
    FAST_CHAT_HISTORY_MESSAGE_MAX_TOKENS     = "1500"
    FAST_CHAT_SOFT_INPUT_TOKENS              = "12000"
    FAST_CHAT_MAX_INPUT_TOKENS               = "16000"
    MAX_ACTIVE_COACH_REQUESTS_PER_NOTEBOOK   = tostring(var.coach_limits.max_active_coach_requests_per_notebook)
    MAX_ACTIVE_COACH_REQUESTS_PER_USER       = tostring(var.coach_limits.max_active_coach_requests_per_user)
    COACH_REQUESTS_PER_MINUTE                = tostring(var.coach_limits.coach_requests_per_minute)
    MAX_CONCURRENT_MODEL_CALLS               = tostring(var.coach_limits.max_concurrent_model_calls)
    SYNC_THREADPOOL_TOKENS                   = tostring(var.coach_limits.sync_threadpool_tokens)
  }

  # Keys that only exist once the referenced resource is known. Keeping them out
  # of the base map stops an empty value from overriding a real setting.
  optional_runtime_env = merge(
    local.knowledge_base_arn != "" ? {
      KNOWLEDGE_BASE_ID   = local.knowledge_base_id
      KNOWLEDGE_BASE_TYPE = var.knowledge_base_type
    } : {},
    local.agentcore_runtime_arn != "" ? { AGENTCORE_RUNTIME_ARN = local.agentcore_runtime_arn } : {},
    var.guardrail_id != "" ? { GUARDRAIL_ID = var.guardrail_id } : {},
    var.model_provider == "bedrock" ? { BEDROCK_MODEL_ID = var.agentcore_model_id } : {},
  )

  runtime_env = merge(
    local.base_runtime_env,
    local.optional_runtime_env,
    var.runtime_env,
    var.runtime_secret_env,
    {
      AGENTCORE_SESSION_GENERATION = local.session_generation
      CO_DESIGN_MODULE_KEY         = var.module_key
      CO_DESIGN_MODULE_TITLE       = local.module_name
    },
  )
}
