# Offline second-course plan check. Mocked providers, no AWS credentials or
# paid API calls. This covers the shared app image + shared AgentCore runtime
# mode while creating isolated data, identity and retrieval resources.

mock_provider "aws" {
  mock_data "aws_iam_policy_document" {
    defaults = {
      json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}"
    }
  }
}
mock_provider "aws" {
  alias = "edge"
  mock_data "aws_iam_policy_document" {
    defaults = {
      json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}"
    }
  }
}
mock_provider "archive" {}

variables {
  project      = "codesign"
  module_key   = "module2"
  module_title = "Module 2: Design for community health"
  aws_region   = "us-west-2"

  alert_email        = "synthetic@example.edu"
  monthly_budget_usd = 150

  create_network = false
  vpc_id         = "vpc-0123456789abcdef0"
  subnet_ids     = ["subnet-0123456789abcdef0", "subnet-0123456789abcdef1"]

  create_storage  = true
  create_database = true
  create_auth     = true
  create_edge     = true

  create_knowledge_base = true
  knowledge_base_type   = "MANAGED"

  create_ecr         = false
  ecr_repository_arn = "arn:aws:ecr:us-west-2:123456789012:repository/codesign-cde2300-chatbot"
  app_image_uri      = "123456789012.dkr.ecr.us-west-2.amazonaws.com/codesign-cde2300-chatbot:reviewed-sha"

  create_agentcore_runtime     = false
  agentcore_runtime_arn        = "arn:aws:bedrock-agentcore:us-west-2:123456789012:runtime/codesign_cde2300_runtime"
  agentcore_session_generation = "20261211-1"

  deploy_app_tier = false
  guardrail_id    = "synthetic-guardrail"

  runtime_env = {
    CO_DESIGN_MODULE_KEY   = "module2"
    CO_DESIGN_MODULE_TITLE = "Module 2: Design for community health"
  }
}

run "module2_shared_artifacts_plan" {
  command = plan

  assert {
    condition     = output.module_key == "module2"
    error_message = "The second course must use its own module key."
  }

  assert {
    condition     = output.course_materials_prefix == "course/module2/"
    error_message = "The second course must use its own material prefix."
  }

  assert {
    condition     = output.app_image_uri == var.app_image_uri
    error_message = "The second course must reuse the reviewed shared image."
  }

  assert {
    condition     = output.agentcore_runtime_arn == var.agentcore_runtime_arn
    error_message = "The second course must reuse the shared AgentCore runtime."
  }

  assert {
    condition     = output.name == "codesign-module2"
    error_message = "Resource names must remain namespaced by module."
  }
}

run "module2_capacity_zero_role_plan" {
  command = plan

  variables {
    # Keep create_edge = true from the top-level variables so this run plans a
    # freshly created CloudFront distribution and the alarm-count path.
    public_origin     = "https://module2.example.edu"
    deploy_app_tier   = true
    app_tier_capacity = 0
    compose_sha256    = ""
  }

  assert {
    condition     = output.app_image_uri == var.app_image_uri
    error_message = "The role-only second plan must still point at the shared image."
  }

  assert {
    condition     = output.course_materials_prefix == "course/module2/"
    error_message = "The role-only second plan must keep its own material prefix."
  }
}
