provider "aws" {
  region = var.aws_region

  default_tags {
    tags = local.tags
  }
}

# CloudFront, ACM and its CloudWatch metrics all live in us-east-1. The edge
# module is therefore applied through this alias, never the app region.
provider "aws" {
  alias  = "edge"
  region = var.edge_region

  default_tags {
    tags = local.tags
  }
}
