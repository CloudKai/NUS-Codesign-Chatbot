###############################################################################
# database
#
# Aurora DSQL: serverless, PostgreSQL-compatible, IAM-authenticated. No
# password and no instance class, so a module stack has no idle database cost.
#
# The schema is not created here. Run scripts/init_dsql.py as admin once, then
# GRANT the runtime role (see docs/deploy/AWS_STATELESS_EC2.md).
###############################################################################

variable "name" {
  description = "Resource name prefix (used for tags only; DSQL names its cluster)."
  type        = string
}

variable "region" {
  description = "Region of the cluster, used to build the endpoint."
  type        = string
}

variable "deletion_protection" {
  description = "Keep deletion protection enabled."
  type        = bool
  default     = true
}

variable "kms_key_arn" {
  description = "Optional customer-managed KMS key for the cluster."
  type        = string
  default     = ""
}

variable "multi_region" {
  description = "Optional peer region for a multi-region cluster. Empty is single-region."
  type        = string
  default     = ""
}

resource "aws_dsql_cluster" "this" {
  deletion_protection_enabled = var.deletion_protection
  kms_encryption_key          = var.kms_key_arn != "" ? var.kms_key_arn : null

  dynamic "multi_region_properties" {
    for_each = var.multi_region != "" ? [1] : []
    content {
      witness_region = var.multi_region
    }
  }
}

output "cluster_arn" {
  description = "Cluster ARN for dsql:DbConnect policies."
  value       = aws_dsql_cluster.this.arn
}

output "cluster_identifier" {
  description = "Cluster identifier."
  value       = aws_dsql_cluster.this.identifier
}

output "endpoint" {
  description = "PostgreSQL endpoint for DSQL_ENDPOINT."
  value       = "${aws_dsql_cluster.this.identifier}.dsql.${var.region}.on.aws"
}
