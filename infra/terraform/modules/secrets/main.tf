###############################################################################
# secrets
#
# One Secrets Manager secret per module holding the JSON the host unpacks at
# boot:
#
#   { "env_file": "KEY=value\n...", "streamlit_secrets": "[auth]\n..." }
#
# The secret is the only place runtime configuration is stored. Terraform owns
# the non-secret environment; anything genuinely sensitive should be written
# out-of-band with infra/terraform/scripts/put_runtime_secret.py so it never
# enters state.
###############################################################################

variable "name" {
  description = "Secret name prefix."
  type        = string
}

variable "description" {
  description = "Secret description."
  type        = string
  default     = "Co-design runtime env_file and streamlit secrets"
}

variable "env" {
  description = "Non-secret environment variables written to .env on the host."
  type        = map(string)
  default     = {}
}

variable "streamlit_secrets" {
  description = "TOML body written to .streamlit/secrets.toml (Cognito client table)."
  type        = string
  default     = ""
  sensitive   = true
}

variable "recovery_window_days" {
  description = "Days a deleted secret can be recovered. 0 deletes immediately (tests only)."
  type        = number
  default     = 7
}

locals {
  env_file = join("\n", [
    for key in sort(keys(var.env)) : "${key}=${var.env[key]}"
  ])
}

resource "aws_secretsmanager_secret" "this" {
  name                    = "${var.name}-runtime"
  description             = var.description
  recovery_window_in_days = var.recovery_window_days
}

resource "aws_secretsmanager_secret_version" "this" {
  secret_id = aws_secretsmanager_secret.this.id

  secret_string = jsonencode({
    env_file          = local.env_file
    streamlit_secrets = var.streamlit_secrets
  })
}

output "secret_arn" {
  description = "Secret ARN for the instance GetSecretValue policy."
  value       = aws_secretsmanager_secret.this.arn
}

output "secret_version_id" {
  description = "The runtime configuration version that triggers an instance refresh."
  value       = aws_secretsmanager_secret_version.this.version_id
}

output "secret_name" {
  description = "Secret name, for out-of-band updates."
  value       = aws_secretsmanager_secret.this.name
}
