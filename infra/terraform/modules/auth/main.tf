###############################################################################
# auth
#
# One Cognito user pool, hosted UI domain and confidential app client per
# module. The app performs the authorization-code flow itself (FastAPI owns the
# callback); Streamlit only reads the same client from secrets.toml.
#
# Email is the username and the only verified attribute. The refresh-token
# lifetime is what keeps a student signed in; it is set here, not in code.
###############################################################################

variable "name" {
  description = "Resource name prefix."
  type        = string
}

variable "region" {
  description = "Cognito region (the app region)."
  type        = string
}

variable "domain_prefix" {
  description = "Globally unique hosted-UI prefix."
  type        = string
}

variable "callback_urls" {
  description = "Allowed callback URLs. Must match the app's redirect exactly."
  type        = list(string)
}

variable "logout_urls" {
  description = "Allowed sign-out URLs."
  type        = list(string)
}

variable "refresh_token_days" {
  description = "Refresh-token validity in days."
  type        = number
  default     = 30
}

variable "mfa_configuration" {
  description = "OPTIONAL, ON or OFF."
  type        = string
  default     = "OFF"

  validation {
    condition     = contains(["OFF", "OPTIONAL", "ON"], var.mfa_configuration)
    error_message = "mfa_configuration must be OFF, OPTIONAL or ON."
  }
}

variable "deletion_protection" {
  description = "Keep the user pool from accidental deletion."
  type        = bool
  default     = true
}

variable "password_minimum_length" {
  description = "Minimum password length for student accounts."
  type        = number
  default     = 12
}

resource "aws_cognito_user_pool" "this" {
  name                     = "${var.name}-students"
  username_attributes      = ["email"]
  auto_verified_attributes = ["email"]
  mfa_configuration        = var.mfa_configuration
  deletion_protection      = var.deletion_protection ? "ACTIVE" : "INACTIVE"

  dynamic "software_token_mfa_configuration" {
    for_each = var.mfa_configuration == "OFF" ? [] : [1]
    content {
      enabled = true
    }
  }

  username_configuration {
    case_sensitive = false
  }

  password_policy {
    minimum_length                   = var.password_minimum_length
    require_lowercase                = true
    require_uppercase                = true
    require_numbers                  = true
    require_symbols                  = true
    temporary_password_validity_days = 3
  }

  account_recovery_setting {
    recovery_mechanism {
      name     = "verified_email"
      priority = 1
    }
  }

  admin_create_user_config {
    allow_admin_create_user_only = false
  }

  email_configuration {
    email_sending_account = "COGNITO_DEFAULT"
  }

  # A student leaves with their data removed by the application, not by
  # deleting the whole identity here; keep the pool authoritative and durable.
  schema {
    name                     = "email"
    attribute_data_type      = "String"
    required                 = true
    mutable                  = true
    developer_only_attribute = false

    string_attribute_constraints {
      min_length = 5
      max_length = 254
    }
  }
}

resource "aws_cognito_user_pool_domain" "this" {
  domain       = var.domain_prefix
  user_pool_id = aws_cognito_user_pool.this.id
}

resource "aws_cognito_user_pool_client" "this" {
  name         = "${var.name}-app"
  user_pool_id = aws_cognito_user_pool.this.id

  generate_secret = true

  allowed_oauth_flows                  = ["code"]
  allowed_oauth_flows_user_pool_client = true
  allowed_oauth_scopes                 = ["openid", "email", "profile"]
  supported_identity_providers         = ["COGNITO"]

  callback_urls = var.callback_urls
  logout_urls   = var.logout_urls

  explicit_auth_flows = [
    "ALLOW_USER_SRP_AUTH",
    "ALLOW_REFRESH_TOKEN_AUTH",
  ]

  # 30 days of refresh tokens is the long-lived login duration students see.
  refresh_token_validity = var.refresh_token_days
  access_token_validity  = 60
  id_token_validity      = 60

  token_validity_units {
    refresh_token = "days"
    access_token  = "minutes"
    id_token      = "minutes"
  }

  enable_token_revocation                       = true
  prevent_user_existence_errors                 = "ENABLED"
  enable_propagate_additional_user_context_data = false
}

locals {
  hosted_domain = "${var.domain_prefix}.auth.${var.region}.amazoncognito.com"
  issuer        = "https://cognito-idp.${var.region}.amazonaws.com/${aws_cognito_user_pool.this.id}"
}

output "user_pool_id" {
  description = "Cognito user pool id."
  value       = aws_cognito_user_pool.this.id
}

output "client_id" {
  description = "App client id for COGNITO_CLIENT_ID / secrets.toml."
  value       = aws_cognito_user_pool_client.this.id
}

output "client_secret" {
  description = "App client secret for COGNITO_CLIENT_SECRET / secrets.toml."
  value       = aws_cognito_user_pool_client.this.client_secret
  sensitive   = true
}

output "issuer" {
  description = "OIDC issuer URL."
  value       = local.issuer
}

output "server_metadata_url" {
  description = "OIDC discovery document for the app client."
  value       = "${local.issuer}/.well-known/openid-configuration"
}

output "authorize_endpoint" {
  description = "Hosted-UI authorize endpoint."
  value       = "https://${local.hosted_domain}/oauth2/authorize"
}

output "token_endpoint" {
  description = "Hosted-UI token endpoint."
  value       = "https://${local.hosted_domain}/oauth2/token"
}

output "revocation_endpoint" {
  description = "Hosted-UI revocation endpoint."
  value       = "https://${local.hosted_domain}/oauth2/revoke"
}

output "hosted_domain" {
  description = "Hosted-UI host."
  value       = local.hosted_domain
}
