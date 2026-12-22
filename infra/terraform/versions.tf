terraform {
  required_version = ">= 1.7.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = ">= 6.75.0, < 7.0.0"
    }
    archive = {
      source  = "hashicorp/archive"
      version = "~> 2.4"
    }
  }

  # Remote state is required for the second and later module (course) stacks.
  # Every stack is named after var.project + var.module_key, so a single bucket
  # with a per-module key keeps them isolated. Configure with -backend-config:
  #   terraform init -backend-config="bucket=<state-bucket>" \
  #                  -backend-config="key=codesign/<module_key>/terraform.tfstate" \
  #                  -backend-config="region=us-west-2" \
  #                  -backend-config="encrypt=true"
  backend "s3" {}
}
