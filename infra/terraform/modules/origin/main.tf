###############################################################################
# origin
#
# Stable address for the CloudFront origin. The Elastic IP is created once and
# re-attached by each replacement instance at boot, so the distribution never
# needs to learn a new host name. Ingress is TCP 80 from the AWS-managed
# CloudFront origin-facing prefix list only; there is no SSH (use SSM).
###############################################################################

variable "name" {
  description = "Resource name prefix."
  type        = string
}

variable "vpc_id" {
  description = "VPC for the security group."
  type        = string
}

variable "prefix_list_id" {
  description = "CloudFront origin-facing managed prefix list id. Empty means lookup by name."
  type        = string
  default     = ""
}

variable "app_port" {
  description = "Port Caddy listens on (CloudFront terminates viewer TLS)."
  type        = number
  default     = 80
}

data "aws_ec2_managed_prefix_list" "cloudfront_origin" {
  count = var.prefix_list_id == "" ? 1 : 0

  name = "com.amazonaws.global.cloudfront.origin-facing"
}

locals {
  cloudfront_prefix_list_id = var.prefix_list_id != "" ? var.prefix_list_id : data.aws_ec2_managed_prefix_list.cloudfront_origin[0].id
}

resource "aws_eip" "origin" {
  domain = "vpc"

  tags = { Name = "${var.name}-origin" }
}

resource "aws_security_group" "origin" {
  name        = "${var.name}-origin"
  description = "HTTP from CloudFront origin-facing addresses only. No SSH; use SSM Session Manager."
  vpc_id      = var.vpc_id

  tags = { Name = "${var.name}-origin" }

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_security_group_rule" "cloudfront_http" {
  type              = "ingress"
  description       = "CloudFront origin-facing HTTP"
  security_group_id = aws_security_group.origin.id
  protocol          = "tcp"
  from_port         = var.app_port
  to_port           = var.app_port
  prefix_list_ids   = [local.cloudfront_prefix_list_id]
}

resource "aws_security_group_rule" "all_egress" {
  type              = "egress"
  description       = "Outbound to ECR, DSQL, S3, Bedrock, Secrets Manager"
  security_group_id = aws_security_group.origin.id
  protocol          = "-1"
  from_port         = 0
  to_port           = 0
  cidr_blocks       = ["0.0.0.0/0"]
}

output "eip_allocation_id" {
  description = "Allocation id the instance re-associates at boot."
  value       = aws_eip.origin.allocation_id
}

output "eip_public_ip" {
  description = "Stable origin public IP."
  value       = aws_eip.origin.public_ip
}

output "origin_domain_name" {
  description = "Stable origin host name for the CloudFront origin."
  value       = aws_eip.origin.public_dns
}

output "security_group_id" {
  description = "Security group attached to the instance network interface."
  value       = aws_security_group.origin.id
}

output "prefix_list_id" {
  description = "Resolved CloudFront origin-facing prefix list id."
  value       = local.cloudfront_prefix_list_id
}
