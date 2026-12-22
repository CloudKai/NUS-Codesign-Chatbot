###############################################################################
# network
#
# Optional small VPC for an account that has none yet. Two public subnets with
# an internet gateway are enough: the app instance only makes outbound calls
# (ECR, DSQL, S3, Bedrock, Secrets Manager) and accepts HTTP from the
# CloudFront origin-facing prefix list.
###############################################################################

variable "name" {
  description = "Resource name prefix."
  type        = string
}

variable "az_count" {
  description = "Number of public subnets to create."
  type        = number
  default     = 2
}

variable "vpc_cidr" {
  description = "CIDR block for the VPC."
  type        = string
  default     = "10.42.0.0/16"
}

resource "aws_vpc" "this" {
  cidr_block           = var.vpc_cidr
  enable_dns_support   = true
  enable_dns_hostnames = true

  tags = { Name = "${var.name}-vpc" }
}

data "aws_availability_zones" "available" {
  state = "available"
}

resource "aws_subnet" "public" {
  count = var.az_count

  vpc_id                  = aws_vpc.this.id
  cidr_block              = cidrsubnet(var.vpc_cidr, 8, count.index)
  availability_zone       = data.aws_availability_zones.available.names[count.index]
  map_public_ip_on_launch = true

  tags = { Name = "${var.name}-public-${count.index + 1}" }
}

resource "aws_internet_gateway" "this" {
  vpc_id = aws_vpc.this.id

  tags = { Name = "${var.name}-igw" }
}

resource "aws_route_table" "public" {
  vpc_id = aws_vpc.this.id

  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.this.id
  }

  tags = { Name = "${var.name}-public" }
}

resource "aws_route_table_association" "public" {
  count = var.az_count

  subnet_id      = aws_subnet.public[count.index].id
  route_table_id = aws_route_table.public.id
}

output "vpc_id" {
  description = "Created VPC id."
  value       = aws_vpc.this.id
}

output "public_subnet_ids" {
  description = "Created public subnet ids."
  value       = aws_subnet.public[*].id
}
