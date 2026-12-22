###############################################################################
# ecr
#
# One ARM64 repository per module. Tags are immutable so APP_IMAGE always names
# a specific build; the instance role can pull but never push.
###############################################################################

variable "name" {
  description = "Resource name prefix."
  type        = string
}

variable "repository_name" {
  description = "Repository name."
  type        = string
}

variable "image_tag_mutability" {
  description = "IMMUTABLE or MUTABLE."
  type        = string
  default     = "IMMUTABLE"
}

variable "image_retention_count" {
  description = "Number of recent images to keep."
  type        = number
  default     = 30
}

resource "aws_ecr_repository" "this" {
  name                 = var.repository_name
  image_tag_mutability = var.image_tag_mutability

  image_scanning_configuration {
    scan_on_push = true
  }

  encryption_configuration {
    encryption_type = "AES256"
  }
}

resource "aws_ecr_lifecycle_policy" "this" {
  repository = aws_ecr_repository.this.name

  policy = jsonencode({
    rules = [
      {
        rulePriority = 1
        description  = "Keep the last ${var.image_retention_count} images"
        selection = {
          tagStatus   = "any"
          countType   = "imageCountMoreThan"
          countNumber = var.image_retention_count
        }
        action = { type = "expire" }
      },
    ]
  })
}

output "repository_name" {
  description = "Repository name."
  value       = aws_ecr_repository.this.name
}

output "repository_arn" {
  description = "Repository ARN, used by the instance pull policy."
  value       = aws_ecr_repository.this.arn
}

output "repository_url" {
  description = "Registry URL for docker push/tag."
  value       = aws_ecr_repository.this.repository_url
}
