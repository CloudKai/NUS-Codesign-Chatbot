###############################################################################
# storage
#
# Three buckets, each with one job:
#   uploads  students/ and guests/ write their own files under users/*
#   course   reviewed lecture notes and readings under course/<module>/*
#   bundle   the deployment bundle the host downloads at boot
#
# All three block public access, force TLS, use SSE-S3 (or a KMS key) and keep
# versioning for the course and bundle content so a bad sync can be undone.
###############################################################################

variable "name" {
  description = "Resource name prefix."
  type        = string
}

variable "uploads_bucket" {
  description = "Name of the student upload bucket."
  type        = string
}

variable "course_bucket" {
  description = "Name of the course content bucket."
  type        = string
}

variable "bundle_bucket" {
  description = "Name of the deployment bundle bucket."
  type        = string
}

variable "kms_key_arn" {
  description = "Optional KMS key for SSE-KMS. Empty uses SSE-S3."
  type        = string
  default     = ""
}

variable "uploads_retention_days" {
  description = "Expire uploaded objects after N days. 0 disables expiry."
  type        = number
  default     = 0
}

variable "noncurrent_version_expiration_days" {
  description = "Delete noncurrent course/bundle versions after N days. 0 keeps them."
  type        = number
  default     = 90
}

locals {
  encryption = {
    sse_algorithm     = var.kms_key_arn == "" ? "AES256" : "aws:kms"
    kms_master_key_id = var.kms_key_arn == "" ? null : var.kms_key_arn
  }
}

# ---------------------------------------------------------------------------
# Student uploads
# ---------------------------------------------------------------------------
resource "aws_s3_bucket" "uploads" {
  bucket = var.uploads_bucket
}

resource "aws_s3_bucket_public_access_block" "uploads" {
  bucket = aws_s3_bucket.uploads.id

  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "uploads" {
  bucket = aws_s3_bucket.uploads.id

  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "uploads" {
  bucket = aws_s3_bucket.uploads.id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm     = local.encryption.sse_algorithm
      kms_master_key_id = local.encryption.kms_master_key_id
    }
    bucket_key_enabled = var.kms_key_arn != ""
  }
}

resource "aws_s3_bucket_versioning" "uploads" {
  bucket = aws_s3_bucket.uploads.id

  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "uploads" {
  bucket = aws_s3_bucket.uploads.id

  rule {
    id     = "expire-student-uploads"
    status = var.uploads_retention_days > 0 ? "Enabled" : "Disabled"

    filter {}

    expiration {
      days = var.uploads_retention_days > 0 ? var.uploads_retention_days : 3650
    }

    noncurrent_version_expiration {
      noncurrent_days = 30
    }

    abort_incomplete_multipart_upload {
      days_after_initiation = 3
    }
  }
}

# ---------------------------------------------------------------------------
# Course content
# ---------------------------------------------------------------------------
resource "aws_s3_bucket" "course" {
  bucket = var.course_bucket
}

resource "aws_s3_bucket_public_access_block" "course" {
  bucket = aws_s3_bucket.course.id

  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "course" {
  bucket = aws_s3_bucket.course.id

  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "course" {
  bucket = aws_s3_bucket.course.id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm     = local.encryption.sse_algorithm
      kms_master_key_id = local.encryption.kms_master_key_id
    }
    bucket_key_enabled = var.kms_key_arn != ""
  }
}

resource "aws_s3_bucket_versioning" "course" {
  bucket = aws_s3_bucket.course.id

  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "course" {
  bucket = aws_s3_bucket.course.id

  rule {
    id     = "expire-noncurrent-course-versions"
    status = var.noncurrent_version_expiration_days > 0 ? "Enabled" : "Disabled"

    filter {}

    noncurrent_version_expiration {
      noncurrent_days = var.noncurrent_version_expiration_days > 0 ? var.noncurrent_version_expiration_days : 3650
    }
  }
}

# ---------------------------------------------------------------------------
# Deployment bundle
# ---------------------------------------------------------------------------
resource "aws_s3_bucket" "bundle" {
  bucket = var.bundle_bucket
}

resource "aws_s3_bucket_public_access_block" "bundle" {
  bucket = aws_s3_bucket.bundle.id

  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "bundle" {
  bucket = aws_s3_bucket.bundle.id

  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "bundle" {
  bucket = aws_s3_bucket.bundle.id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm     = local.encryption.sse_algorithm
      kms_master_key_id = local.encryption.kms_master_key_id
    }
    bucket_key_enabled = var.kms_key_arn != ""
  }
}

resource "aws_s3_bucket_versioning" "bundle" {
  bucket = aws_s3_bucket.bundle.id

  versioning_configuration {
    status = "Enabled"
  }
}

# ---------------------------------------------------------------------------
# TLS-only bucket policies. CloudFront and the instance profile use SigV4, so
# plain HTTP access is never needed.
# ---------------------------------------------------------------------------
data "aws_iam_policy_document" "tls_only" {
  for_each = {
    uploads = aws_s3_bucket.uploads.arn
    course  = aws_s3_bucket.course.arn
    bundle  = aws_s3_bucket.bundle.arn
  }

  statement {
    sid    = "DenyInsecureTransport"
    effect = "Deny"

    principals {
      type        = "*"
      identifiers = ["*"]
    }

    actions   = ["s3:*"]
    resources = [each.value, "${each.value}/*"]

    condition {
      test     = "Bool"
      variable = "aws:SecureTransport"
      values   = ["false"]
    }
  }
}

resource "aws_s3_bucket_policy" "this" {
  for_each = {
    uploads = aws_s3_bucket.uploads.id
    course  = aws_s3_bucket.course.id
    bundle  = aws_s3_bucket.bundle.id
  }

  bucket = each.value
  policy = data.aws_iam_policy_document.tls_only[each.key].json
}

output "uploads_bucket" {
  description = "Student upload bucket name."
  value       = aws_s3_bucket.uploads.bucket
}

output "uploads_bucket_arn" {
  description = "Student upload bucket ARN."
  value       = aws_s3_bucket.uploads.arn
}

output "course_bucket" {
  description = "Course content bucket name."
  value       = aws_s3_bucket.course.bucket
}

output "course_bucket_arn" {
  description = "Course content bucket ARN."
  value       = aws_s3_bucket.course.arn
}

output "bundle_bucket" {
  description = "Deployment bundle bucket name."
  value       = aws_s3_bucket.bundle.bucket
}

output "bundle_bucket_arn" {
  description = "Deployment bundle bucket ARN."
  value       = aws_s3_bucket.bundle.arn
}
