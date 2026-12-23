output "module_key" {
  description = "Module this stack owns."
  value       = var.module_key
}

output "name" {
  description = "Resource name prefix used across the stack."
  value       = local.name
}

output "public_origin" {
  description = "PUBLIC_ORIGIN the app is served from. Empty until the edge exists."
  value       = local.public_origin
}

output "uploads_bucket" {
  description = "Student upload bucket name."
  value       = local.uploads_bucket
}

output "course_bucket" {
  description = "Course content bucket name."
  value       = local.course_bucket
}

output "course_materials_prefix" {
  description = "S3 prefix for this module's lecture notes and readings."
  value       = local.course_prefix
}

output "bundle_bucket" {
  description = "Deployment bundle bucket name."
  value       = local.bundle_bucket
}

output "bundle_key" {
  description = "Deployment bundle object the host downloads at boot."
  value       = local.bundle_key
}

output "ecr_repository_url" {
  description = "Registry URL to push the ARM64 image to."
  value       = local.ecr_repository_url
}

output "app_image_uri" {
  description = "Image the instance will pull."
  value       = local.app_image_uri
}

output "dsql_endpoint" {
  description = "DSQL endpoint for scripts/init_dsql.py and DSQL_ENDPOINT."
  value       = local.dsql_endpoint
}

output "dsql_cluster_arn" {
  description = "DSQL cluster ARN used by the instance policy."
  value       = local.dsql_cluster_arn
}

output "knowledge_base_id" {
  description = "Knowledge Base id passed to the app. Empty means course sync is off."
  value       = local.knowledge_base_id
}

output "knowledge_base_arn" {
  description = "Knowledge Base ARN used by the Retrieve-only policy."
  value       = local.knowledge_base_arn
}

output "knowledge_base_data_source_id" {
  description = "Data source id for scripts/start_kb_ingestion.sh."
  value       = try(module.knowledge_base[0].data_source_id, "")
}

output "agentcore_runtime_arn" {
  description = "Runtime the app invokes."
  value       = local.agentcore_runtime_arn
}

output "cloudfront_distribution_id" {
  description = "Distribution id, for cache invalidations and invalidation scripts."
  value       = local.cloudfront_distribution_id
}

output "runtime_secret_name" {
  description = "Secrets Manager secret holding env_file and streamlit_secrets."
  value       = module.secrets.secret_name
}

output "cognito_user_pool_id" {
  description = "Cognito user pool for this module."
  value       = try(module.auth[0].user_pool_id, "")
}

output "cognito_client_id" {
  description = "Cognito app client id."
  value       = try(module.auth[0].client_id, "")
}

output "cognito_client_secret" {
  description = "Cognito app client secret (also written to the runtime secret)."
  value       = try(module.auth[0].client_secret, "")
  sensitive   = true
}

output "metric_namespace" {
  description = "Module-scoped CloudWatch namespace."
  value       = local.metric_namespace
}

output "session_generation" {
  description = "Module-scoped AgentCore session generation salt."
  value       = local.session_generation
}

output "account_budget_name" {
  description = "Account-wide budget owned by this module, or empty when another stack owns it."
  value       = try(module.app_tier[0].account_budget_name, "")
}

output "app_instance_role_arn" {
  description = "Instance role ARN to map to the DSQL runtime role before capacity is raised."
  value       = try(module.app_tier[0].instance_role_arn, "")
}

output "autoscaling_group_name" {
  description = "App Auto Scaling group."
  value       = try(module.app_tier[0].autoscaling_group_name, "")
}

output "app_log_group_name" {
  description = "CloudWatch log group for the containers."
  value       = try(module.app_tier[0].log_group_name, "")
}

output "origin_domain_name" {
  description = "Stable origin host name in front of Caddy."
  value       = try(module.origin[0].origin_domain_name, "")
}

output "next_steps" {
  description = "Ordered commands for the remaining manual steps of this module."
  value = [
    var.create_agentcore_runtime ? "1. package/upload the runtime with infra/terraform/scripts/package_agentcore_runtime.sh --upload, then apply create_agentcore_runtime=true" : "1. Shared AgentCore runtime selected; no runtime packaging needed.",
    "2. docker buildx build --platform linux/arm64 -t ${local.app_image_uri} --push .",
    "3. infra/terraform/scripts/sync_course_materials.sh ${var.module_key} <path-to-materials>  # uploads sidecars too",
    "4. infra/terraform/scripts/start_kb_ingestion.sh ${try(module.knowledge_base[0].id, "<knowledge-base-id>")} ${try(module.knowledge_base[0].data_source_id, "<data-source-id>")} --wait",
    "5. terraform apply -var-file=envs/${var.module_key}.tfvars -var 'deploy_app_tier=true' -var 'app_tier_capacity=0'",
    "6. APP_IAM_ROLE_ARN=$(terraform output -raw app_instance_role_arn) infra/terraform/scripts/init_dsql.sh ${local.dsql_endpoint}  # run printed CREATE ROLE / AWS IAM GRANT / GRANTs",
    "7. terraform apply -var-file=envs/${var.module_key}.tfvars -var 'deploy_app_tier=true' -var 'app_tier_capacity=1' -var 'compose_sha256=<sha256>'",
    "8. Open ${local.public_origin != "" ? local.public_origin : "the distribution domain"} and finish /api/v1/ready",
  ]
}
