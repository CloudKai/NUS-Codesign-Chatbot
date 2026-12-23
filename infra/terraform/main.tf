###############################################################################
# Root stack: one course module
#
# Apply order is deliberate and matches the manual steps in
# docs/deploy/AWS_STATELESS_EC2.md:
#
#   1. storage, ECR, DSQL, network, Knowledge Base, AgentCore runtime
#   2. push the ARM64 image and sync the module's materials
#   3. set deploy_app_tier = true: origin EIP, CloudFront, secret, instance
#
# CloudFront -> EIP is a computed chain, so the distribution and the secret that
# carries PUBLIC_ORIGIN can only exist once the tier is being deployed. That is
# why the tier is a second apply, not a flag on the first.
###############################################################################

module "network" {
  source = "./modules/network"
  count  = var.create_network ? 1 : 0

  name     = local.name
  az_count = var.network_az_count
}

module "storage" {
  source = "./modules/storage"
  count  = var.create_storage ? 1 : 0

  name                   = local.name
  uploads_bucket         = local.uploads_bucket
  course_bucket          = local.course_bucket
  bundle_bucket          = local.bundle_bucket
  uploads_retention_days = var.uploads_retention_days
}

module "ecr" {
  source = "./modules/ecr"
  count  = var.create_ecr ? 1 : 0

  name                 = local.name
  repository_name      = var.ecr_repository_name != "" ? var.ecr_repository_name : "${local.name}-chatbot"
  image_tag_mutability = var.ecr_image_tag_mutability
}

module "database" {
  source = "./modules/database"
  count  = var.create_database ? 1 : 0

  name                = local.name
  region              = var.aws_region
  deletion_protection = var.database_deletion_protection
}

# ---------------------------------------------------------------------------
# Module materials: the reviewed PDFs for this module live under
# course/<module_key>/. Terraform creates the bucket and the Knowledge Base; the
# files themselves are synced by scripts/sync_course_materials.sh so content
# stays reviewable in Git rather than in state.
# ---------------------------------------------------------------------------
module "knowledge_base" {
  source = "./modules/knowledge_base"
  count  = var.create_knowledge_base ? 1 : 0

  depends_on = [module.storage]

  name                   = local.name
  region                 = var.aws_region
  course_bucket_arn      = local.course_bucket_arn
  course_prefix          = local.course_prefix
  knowledge_base_type    = var.knowledge_base_type
  embedding_model_arn    = local.embedding_model_arn
  vector_index_dimension = var.vector_index_dimension
}

module "agentcore_runtime" {
  source = "./modules/agentcore_runtime"
  count  = var.create_agentcore_runtime ? 1 : 0

  depends_on = [module.storage]

  name                 = local.name
  runtime_name         = var.agentcore_runtime_name != "" ? var.agentcore_runtime_name : "${replace(local.name, "-", "_")}_runtime"
  region               = var.aws_region
  artifact_bucket      = local.bundle_bucket
  artifact_prefix      = local.agentcore_artifact_prefix
  container_image_uri  = var.agentcore_container_image_uri
  model_arns           = local.runtime_model_arns
  idle_timeout_seconds = var.agentcore_idle_timeout_seconds
  max_lifetime_seconds = var.agentcore_max_lifetime_seconds
  description          = "${local.module_name} co-design runtime"

  environment_variables = merge(
    {
      AGENTCORE_MODEL_PROVIDER                 = "bedrock"
      AGENTCORE_MODEL_ID                       = var.agentcore_model_id
      AGENTCORE_MODEL_REGION                   = local.agentcore_model_region
      AGENTCORE_SESSION_GENERATION             = var.agentcore_session_generation
      COACHING_MODEL_PROVIDER                  = "bedrock"
      COACHING_MODEL_ID                        = var.agentcore_model_id
      REVIEW_INCREMENTAL_MODEL_PROVIDER        = "bedrock"
      REVIEW_INCREMENTAL_MODEL_ID              = var.agentcore_model_id
      REVIEW_DEEP_MODEL_PROVIDER               = "bedrock"
      REVIEW_DEEP_MODEL_ID                     = var.deep_review_model_id
      ROUTER_MODEL_PROVIDER                    = "bedrock"
      ROUTER_MODEL_ID                          = var.agentcore_model_id
      QA_MODEL_PROVIDER                        = "bedrock"
      QA_MODEL_ID                              = var.agentcore_model_id
      FAST_CHAT_PROMPT_CACHE_ENABLED           = lookup(var.runtime_env, "FAST_CHAT_PROMPT_CACHE_ENABLED", "true")
      DEEP_REVIEW_BEDROCK_READ_TIMEOUT_SECONDS = lookup(var.runtime_env, "DEEP_REVIEW_BEDROCK_READ_TIMEOUT_SECONDS", "180")
      CO_DESIGN_MODULE_KEY                     = var.module_key
      CO_DESIGN_MODULE_TITLE                   = local.module_name
      AWS_REGION                               = var.aws_region
    },
    var.guardrail_id != "" ? {
      GUARDRAIL_ID      = var.guardrail_id
      GUARDRAIL_VERSION = var.guardrail_version
    } : {},
    var.knowledge_base_arn != "" || var.create_knowledge_base ? { COURSE_MATERIALS_PREFIX = local.course_prefix } : {},
  )
}

# ---------------------------------------------------------------------------
# Origin and edge. The origin exists only with the app tier because the EIP is
# part of that tier; the edge policies can exist on their own.
# ---------------------------------------------------------------------------
module "origin" {
  source = "./modules/origin"
  count  = var.deploy_app_tier ? 1 : 0

  name           = local.name
  vpc_id         = local.vpc_id
  prefix_list_id = var.cloudfront_origin_prefix_list_id
}

module "edge" {
  source = "./modules/edge"
  count  = var.create_edge || var.cloudfront_distribution_id != "" ? 1 : 0

  providers = {
    aws = aws.edge
  }

  name                         = local.name
  create_distribution          = var.create_edge && var.deploy_app_tier
  existing_distribution_id     = var.cloudfront_distribution_id
  origin_domain_name           = try(module.origin[0].origin_domain_name, "")
  custom_domain_name           = var.custom_domain_name
  hosted_zone_id               = var.hosted_zone_id
  app_region                   = var.aws_region
  alert_email                  = var.alert_email
  error_rate_threshold_percent = var.cloudfront_error_rate_threshold_percent
  metric_namespace             = local.metric_namespace
  availability_function_arn    = var.availability_function_arn
}

module "auth" {
  source = "./modules/auth"
  count  = var.create_auth ? 1 : 0

  name          = local.name
  region        = var.aws_region
  domain_prefix = var.cognito_domain_prefix != "" ? var.cognito_domain_prefix : "${var.project}-${var.module_key}"

  # Before the edge exists (phase 1) PUBLIC_ORIGIN is unknown. Register a
  # localhost callback then so the app client is valid, and let the phase-2
  # apply replace it with the real public origin.
  callback_urls = concat(
    local.public_origin != ""
    ? ["${local.public_origin}${var.cognito_callback_path}"]
    : ["http://127.0.0.1:8000${var.cognito_callback_path}"],
    var.cognito_extra_callback_urls,
  )
  logout_urls = concat(
    local.public_origin != "" ? [local.public_origin] : ["http://127.0.0.1:8501"],
    var.cognito_extra_logout_urls,
  )
  refresh_token_days = var.cognito_refresh_token_days
}

module "secrets" {
  source = "./modules/secrets"

  name              = local.name
  env               = local.runtime_env
  streamlit_secrets = local.streamlit_secrets
}

# ---------------------------------------------------------------------------
# Deployment bundle: the Compose file, Caddyfile and deploy script, taken from
# this repository and uploaded with a content-addressed key. A new bundle key
# changes the launch template, which triggers an instance replacement.
# ---------------------------------------------------------------------------
data "archive_file" "bundle" {
  type        = "tar.gz"
  output_path = "${path.module}/.terraform/bundles/${var.module_key}.tar.gz"

  dynamic "source" {
    for_each = local.bundle_files
    content {
      filename = source.key
      content  = file(source.value)
    }
  }
}

resource "aws_s3_object" "bundle" {
  count = local.bundle_bucket != "" ? 1 : 0

  depends_on = [module.storage]

  bucket                 = local.bundle_bucket
  key                    = local.bundle_key
  source                 = data.archive_file.bundle.output_path
  etag                   = data.archive_file.bundle.output_md5
  server_side_encryption = "AES256"

  tags = { Name = "${local.name}-bundle" }
}

module "app_tier" {
  source = "./modules/app_tier"
  count  = var.deploy_app_tier ? 1 : 0

  name              = local.name
  region            = var.aws_region
  subnet_ids        = local.subnet_ids
  security_group_id = module.origin[0].security_group_id
  eip_allocation_id = module.origin[0].eip_allocation_id

  instance_type = var.instance_type
  capacity      = var.app_tier_capacity
  app_image_uri = local.app_image_uri
  public_origin = local.public_origin

  bundle_bucket         = local.bundle_bucket
  bundle_key            = aws_s3_object.bundle[0].key
  env_secret_arn        = module.secrets.secret_arn
  env_secret_version_id = module.secrets.secret_version_id

  compose_version = var.compose_version
  compose_sha256  = var.compose_sha256

  dsql_cluster_arn = try(module.database[0].cluster_arn, "")
  uploads_bucket   = local.uploads_bucket
  course_bucket    = local.course_bucket
  course_prefix    = local.course_prefix

  knowledge_base_arn        = local.knowledge_base_arn
  agentcore_runtime_arn     = local.agentcore_runtime_arn
  bedrock_invoke_model_arns = var.bedrock_invoke_model_arns

  ecr_repository_arn = local.ecr_repository_arn

  alert_email           = var.alert_email
  monthly_budget_usd    = var.monthly_budget_usd
  create_account_budget = var.create_account_budget
  log_retention_days    = var.log_retention_days
  metric_namespace      = local.metric_namespace
  schedule_enabled      = var.schedule_enabled
  schedule_stop_cron    = var.schedule_stop_cron
  schedule_start_cron   = var.schedule_start_cron

  extra_tags = { Module = var.module_key }
}

###############################################################################
# Preconditions that would otherwise fail 8 minutes into an instance boot.
###############################################################################
check "app_tier_inputs" {
  assert {
    condition     = !var.deploy_app_tier || local.app_image_uri != ""
    error_message = "deploy_app_tier needs app_image_uri (push an ARM64 image to the ECR repository first)."
  }

  assert {
    condition     = !var.deploy_app_tier || local.public_origin != ""
    error_message = "deploy_app_tier needs a resolved PUBLIC_ORIGIN (create_edge or set public_origin)."
  }

  assert {
    condition     = !var.deploy_app_tier || local.bundle_bucket != ""
    error_message = "deploy_app_tier needs a deployment bundle bucket."
  }

  assert {
    condition     = !var.deploy_app_tier || length(local.subnet_ids) > 0
    error_message = "deploy_app_tier needs subnet_ids (or create_network = true)."
  }

  assert {
    condition     = !var.deploy_app_tier || local.vpc_id != ""
    error_message = "deploy_app_tier needs vpc_id (or create_network = true)."
  }

  assert {
    condition     = var.model_provider != "agentcore" || var.guardrail_id != "" || !var.deploy_app_tier
    error_message = "Production AgentCore validation requires guardrail_id and guardrail_version."
  }

  assert {
    condition = (
      var.model_provider != "agentcore"
      || !var.deploy_app_tier
      || var.create_agentcore_runtime
      || var.agentcore_runtime_arn != ""
    )
    error_message = "deploy_app_tier with model_provider=agentcore needs create_agentcore_runtime=true or an existing agentcore_runtime_arn."
  }

  assert {
    condition     = !var.create_agentcore_runtime || length(var.bedrock_invoke_model_arns) > 0
    error_message = "create_agentcore_runtime needs explicit release-approved bedrock_invoke_model_arns: Fast Chat and Deep Review inference-profile plus destination-model ARNs."
  }

  assert {
    condition = (
      !var.deploy_app_tier
      || var.create_ecr
      || var.ecr_repository_arn != ""
    )
    error_message = "deploy_app_tier with create_ecr=false needs ecr_repository_arn for a shared app image."
  }

  assert {
    condition     = var.model_provider != "bedrock" || length(var.bedrock_invoke_model_arns) > 0 || !var.deploy_app_tier
    error_message = "model_provider = bedrock needs bedrock_invoke_model_arns so the instance policy is not a wildcard."
  }

  assert {
    condition = (
      var.create_auth
      || !var.deploy_app_tier
      || try(contains(keys(var.runtime_env), "COGNITO_CLIENT_ID"), false)
      || local.public_origin == ""
    )
    error_message = "Production login needs create_auth, or COGNITO_CLIENT_ID/SECRET/UPLOAD via runtime_env for an existing app client."
  }

  assert {
    condition     = !var.create_knowledge_base || local.course_bucket != ""
    error_message = "create_knowledge_base needs a course content bucket."
  }
}

check "compose_integrity" {
  assert {
    condition     = var.compose_sha256 != "" || !var.deploy_app_tier || var.app_tier_capacity == 0
    error_message = "Pin compose_sha256 before starting the app tier; a capacity-0 role-only apply may omit it."
  }

  assert {
    condition     = !var.deploy_app_tier || var.create_database || var.dsql_cluster_arn != ""
    error_message = "deploy_app_tier needs create_database=true or dsql_cluster_arn so DSQL_ENDPOINT resolves."
  }
}
