###############################################################################
# knowledge_base
#
# Each module has a Bedrock Managed Knowledge Base, matching CDE2300, or an
# explicitly selected VECTOR knowledge base on its own S3 Vectors index.
#
# Ingestion is deliberately not run from Terraform: a plan must not start a
# paid or externally visible job. Use scripts/start_kb_ingestion.sh after
# uploading PDFs with scripts/sync_course_materials.sh.
###############################################################################

variable "name" {
  description = "Resource name prefix (used for the KB, vector bucket and index names)."
  type        = string
}

variable "region" {
  description = "Region of the Knowledge Base (the app region)."
  type        = string
}

variable "knowledge_base_type" {
  description = "Retrieval backend. MANAGED matches CDE2300. VECTOR uses S3 Vectors."
  type        = string
  default     = "MANAGED"

  validation {
    condition     = contains(["MANAGED", "VECTOR"], var.knowledge_base_type)
    error_message = "knowledge_base_type must be MANAGED or VECTOR."
  }
}

variable "course_bucket_arn" {
  description = "Course content bucket ARN."
  type        = string
}

variable "course_prefix" {
  description = "S3 prefix for this module's materials, ending with '/'."
  type        = string
}

variable "embedding_model_arn" {
  description = "Embedding model ARN."
  type        = string
}

variable "vector_index_dimension" {
  description = "Embedding dimension. Titan Text Embeddings V2 = 1024."
  type        = number
  default     = 1024
}

variable "chunk_max_tokens" {
  description = "Fixed-size chunk length. Lecture PDFs are long, so keep 512."
  type        = number
  default     = 512
}

variable "chunk_overlap_percentage" {
  description = "Overlap between chunks."
  type        = number
  default     = 20
}

locals {
  use_vectors = var.knowledge_base_type == "VECTOR"
}

moved {
  from = aws_s3vectors_vector_bucket.this
  to   = aws_s3vectors_vector_bucket.this[0]
}

moved {
  from = aws_s3vectors_index.this
  to   = aws_s3vectors_index.this[0]
}

resource "aws_s3vectors_vector_bucket" "this" {
  count              = local.use_vectors ? 1 : 0
  vector_bucket_name = "${var.name}-vectors"
}

resource "aws_s3vectors_index" "this" {
  count              = local.use_vectors ? 1 : 0
  vector_bucket_name = aws_s3vectors_vector_bucket.this[0].vector_bucket_name
  index_name         = "${var.name}-index"

  data_type       = "float32"
  dimension       = var.vector_index_dimension
  distance_metric = "cosine"

  metadata_configuration {
    non_filterable_metadata_keys = ["AMAZON_BEDROCK_TEXT", "AMAZON_BEDROCK_METADATA", "source_url", "ingested_at"]
  }
}

# ---------------------------------------------------------------------------
# Knowledge Base service role: Bedrock reads S3, writes/reads the vector index.
# This role is not the EC2 role and not the AgentCore role.
# ---------------------------------------------------------------------------
data "aws_iam_policy_document" "assume" {
  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["bedrock.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.current.account_id]
    }
  }
}

data "aws_caller_identity" "current" {}

resource "aws_iam_role" "kb" {
  name               = "${var.name}-kb"
  assume_role_policy = data.aws_iam_policy_document.assume.json
}

data "aws_iam_policy_document" "kb" {
  statement {
    sid       = "ListCourseBucket"
    actions   = ["s3:ListBucket"]
    resources = [var.course_bucket_arn]

    condition {
      test     = "StringEquals"
      variable = "aws:ResourceAccount"
      values   = [data.aws_caller_identity.current.account_id]
    }
  }

  statement {
    sid       = "ReadCourseMaterials"
    actions   = ["s3:GetObject"]
    resources = ["${var.course_bucket_arn}/${var.course_prefix}*"]

    condition {
      test     = "StringEquals"
      variable = "aws:ResourceAccount"
      values   = [data.aws_caller_identity.current.account_id]
    }
  }

  dynamic "statement" {
    for_each = local.use_vectors ? [var.embedding_model_arn] : []
    content {
      sid       = "InvokeEmbeddingModel"
      actions   = ["bedrock:InvokeModel"]
      resources = [statement.value]
    }
  }

  dynamic "statement" {
    for_each = aws_s3vectors_index.this
    content {
      sid = "UseVectorIndex"
      actions = [
        "s3vectors:GetIndex",
        "s3vectors:PutVectors",
        "s3vectors:GetVectors",
        "s3vectors:QueryVectors",
        "s3vectors:DeleteVectors",
      ]
      resources = [statement.value.index_arn]
    }
  }
}

resource "aws_iam_role_policy" "kb" {
  name   = "knowledge-base"
  role   = aws_iam_role.kb.id
  policy = data.aws_iam_policy_document.kb.json
}

resource "aws_bedrockagent_knowledge_base" "this" {
  name     = "${var.name}-kb"
  role_arn = aws_iam_role.kb.arn

  knowledge_base_configuration {
    type = var.knowledge_base_type

    dynamic "managed_knowledge_base_configuration" {
      for_each = local.use_vectors ? [] : [true]
      content {
        embedding_model_type = "MANAGED"
      }
    }

    dynamic "vector_knowledge_base_configuration" {
      for_each = local.use_vectors ? [var.embedding_model_arn] : []
      content {
        embedding_model_arn = vector_knowledge_base_configuration.value
      }
    }
  }

  dynamic "storage_configuration" {
    for_each = aws_s3vectors_index.this
    content {
      type = "S3_VECTORS"

      s3_vectors_configuration {
        index_arn = storage_configuration.value.index_arn
      }
    }
  }

  depends_on = [aws_iam_role_policy.kb]
}

resource "aws_bedrockagent_data_source" "course" {
  name                 = "${var.name}-course"
  knowledge_base_id    = aws_bedrockagent_knowledge_base.this.id
  data_deletion_policy = "RETAIN"

  # The connector JSON is normalized by the service (key order/defaults).
  # Keep only that computed string out of update diffs; changing the connector
  # scope (bucket or inclusion prefix) needs an explicit reviewed migration.
  lifecycle {
    ignore_changes = [
      data_source_configuration[0].managed_knowledge_base_connector_configuration[0].connector_parameters,
    ]
  }

  data_source_configuration {
    type = local.use_vectors ? "S3" : "MANAGED_KNOWLEDGE_BASE_CONNECTOR"

    dynamic "managed_knowledge_base_connector_configuration" {
      for_each = local.use_vectors ? [] : [true]
      content {
        # Match the service-normalized JSON order and defaults so a fresh
        # create is stable before the narrow ignore above applies.
        connector_parameters = format(
          "{\"filterConfiguration\":{\"inclusionPrefixes\":%s,\"maxFileSizeInMegaBytes\":\"500\"},\"type\":\"S3\",\"connectionConfiguration\":{\"bucketName\":%s,\"bucketOwnerAccountId\":%s},\"aclEnabled\":false,\"version\":\"1\"}",
          jsonencode([var.course_prefix]),
          jsonencode(split(":::", var.course_bucket_arn)[1]),
          jsonencode(data.aws_caller_identity.current.account_id),
        )

        media_extraction_configuration {
          image_extraction_configuration {
            image_extraction_status = "ENABLED"
          }
        }
      }
    }

    dynamic "s3_configuration" {
      for_each = local.use_vectors ? [var.course_bucket_arn] : []
      content {
        bucket_arn         = s3_configuration.value
        inclusion_prefixes = [var.course_prefix]
      }
    }
  }

  dynamic "vector_ingestion_configuration" {
    for_each = local.use_vectors ? [true] : []
    content {
      chunking_configuration {
        chunking_strategy = "FIXED_SIZE"

        fixed_size_chunking_configuration {
          max_tokens         = var.chunk_max_tokens
          overlap_percentage = var.chunk_overlap_percentage
        }
      }
    }
  }
}

output "arn" {
  description = "Knowledge Base ARN for the instance policy."
  value       = aws_bedrockagent_knowledge_base.this.arn
}

output "id" {
  description = "Knowledge Base id for KNOWLEDGE_BASE_ID."
  value       = aws_bedrockagent_knowledge_base.this.id
}

output "data_source_id" {
  description = "Data source id used by start-ingestion-job."
  value       = aws_bedrockagent_data_source.course.data_source_id
}

output "vector_bucket_name" {
  description = "S3 Vectors bucket name."
  value       = one(aws_s3vectors_vector_bucket.this[*].vector_bucket_name)
}

output "index_name" {
  description = "S3 Vectors index name."
  value       = one(aws_s3vectors_index.this[*].index_name)
}

output "index_arn" {
  description = "S3 Vectors index ARN."
  value       = one(aws_s3vectors_index.this[*].index_arn)
}
