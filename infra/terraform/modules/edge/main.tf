###############################################################################
# edge
#
# CloudFront in front of Caddy plus the edge monitoring resources.
#
#   default behaviour            no caching, all cookies/query strings forwarded
#                                (Caddy's allow-list does the route gating)
#   /pilot/assets/* behaviour    content-hashed Vite output, cached one year
#
# Apply through the us-east-1 provider alias: CloudFront and its ACM
# certificate live there, and so do the co-located CloudWatch metrics.
###############################################################################

variable "name" {
  description = "Resource name prefix."
  type        = string
}

variable "create_distribution" {
  description = "Create a distribution. Set false to attach policies to an existing one."
  type        = bool
  default     = true
}

variable "origin_domain_name" {
  description = "Stable origin host name (the Elastic IP public DNS)."
  type        = string
}

variable "existing_distribution_id" {
  description = "Distribution id when create_distribution is false."
  type        = string
  default     = ""
}

variable "custom_domain_name" {
  description = "Optional custom hostname. Requires hosted_zone_id."
  type        = string
  default     = ""
}

variable "hosted_zone_id" {
  description = "Route 53 hosted zone id for custom_domain_name."
  type        = string
  default     = ""
}

variable "app_region" {
  description = "Region of the app tier, used by dashboard widgets."
  type        = string
}

variable "alert_email" {
  description = "Address that receives edge alarm notifications."
  type        = string
}

variable "error_rate_threshold_percent" {
  description = "5xx error-rate alarm threshold."
  type        = number
  default     = 5
}

variable "metric_namespace" {
  description = "App metric namespace shown on the dashboard."
  type        = string
  default     = "CoDesign"
}

variable "availability_function_arn" {
  description = "Optional shared viewer-request opening-hours function."
  type        = string
  default     = ""
}

variable "price_class" {
  description = "CloudFront price class."
  type        = string
  default     = "PriceClass_200"

  validation {
    condition     = contains(["PriceClass_100", "PriceClass_200", "PriceClass_All"], var.price_class)
    error_message = "price_class must be PriceClass_100, PriceClass_200 or PriceClass_All."
  }
}

# ---------------------------------------------------------------------------
# Policies
# ---------------------------------------------------------------------------
resource "aws_cloudfront_cache_policy" "hashed_assets" {
  name        = "${var.name}-hashed-assets"
  comment     = "Vite output under /pilot/assets/ is content-hashed, so it can be cached for a year even though the origin sends no-store."
  min_ttl     = 31536000
  default_ttl = 31536000
  max_ttl     = 31536000

  parameters_in_cache_key_and_forwarded_to_origin {
    enable_accept_encoding_gzip   = true
    enable_accept_encoding_brotli = true

    cookies_config {
      cookie_behavior = "none"
    }

    headers_config {
      header_behavior = "none"
    }

    query_strings_config {
      query_string_behavior = "none"
    }
  }
}

resource "aws_cloudfront_response_headers_policy" "security" {
  name    = "${var.name}-security"
  comment = "Security headers only. Never overrides Cache-Control, so HTML and API stay no-store."

  security_headers_config {
    strict_transport_security {
      access_control_max_age_sec = 31536000
      include_subdomains         = true
      preload                    = false
      override                   = true
    }
    content_type_options {
      override = true
    }
    frame_options {
      frame_option = "DENY"
      override     = true
    }
    referrer_policy {
      referrer_policy = "strict-origin-when-cross-origin"
      override        = true
    }
  }
}

resource "aws_cloudfront_response_headers_policy" "hashed_assets" {
  name    = "${var.name}-hashed-assets-cache-control"
  comment = "Lets browsers keep hashed assets; the origin value stays no-store for everything else."

  custom_headers_config {
    items {
      header   = "Cache-Control"
      value    = "public, max-age=31536000, immutable"
      override = true
    }
  }

  security_headers_config {
    strict_transport_security {
      access_control_max_age_sec = 31536000
      include_subdomains         = true
      preload                    = false
      override                   = true
    }
    content_type_options {
      override = true
    }
    frame_options {
      frame_option = "DENY"
      override     = true
    }
    referrer_policy {
      referrer_policy = "strict-origin-when-cross-origin"
      override        = true
    }
  }
}

# ---------------------------------------------------------------------------
# Optional custom domain
# ---------------------------------------------------------------------------
resource "aws_acm_certificate" "this" {
  count = var.create_distribution && var.custom_domain_name != "" ? 1 : 0

  domain_name       = var.custom_domain_name
  validation_method = "DNS"

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_route53_record" "validation" {
  for_each = var.create_distribution && var.custom_domain_name != "" ? {
    for option in aws_acm_certificate.this[0].domain_validation_options :
    option.domain_name => {
      name   = option.resource_record_name
      record = option.resource_record_value
      type   = option.resource_record_type
    }
  } : {}

  zone_id         = var.hosted_zone_id
  name            = each.value.name
  type            = each.value.type
  records         = [each.value.record]
  ttl             = 60
  allow_overwrite = true
}

resource "aws_acm_certificate_validation" "this" {
  count = var.create_distribution && var.custom_domain_name != "" ? 1 : 0

  certificate_arn         = aws_acm_certificate.this[0].arn
  validation_record_fqdns = [for record in aws_route53_record.validation : record.fqdn]
}

# ---------------------------------------------------------------------------
# Distribution
# ---------------------------------------------------------------------------
resource "aws_cloudfront_distribution" "this" {
  count = var.create_distribution ? 1 : 0

  enabled         = true
  is_ipv6_enabled = true
  comment         = "${var.name} co-design app"
  price_class     = var.price_class
  http_version    = "http2and3"
  aliases         = var.custom_domain_name != "" ? [var.custom_domain_name] : []

  origin {
    domain_name = var.origin_domain_name
    origin_id   = "origin-caddy"

    custom_origin_config {
      http_port                = 80
      https_port               = 443
      origin_protocol_policy   = "http-only"
      origin_ssl_protocols     = ["TLSv1.2"]
      origin_read_timeout      = 60
      origin_keepalive_timeout = 5
    }
  }

  default_cache_behavior {
    target_origin_id       = "origin-caddy"
    viewer_protocol_policy = "redirect-to-https"
    allowed_methods        = ["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"]
    cached_methods         = ["GET", "HEAD"]
    compress               = true

    # Same managed policies as CDE2300. CachingDisabled disallows adding
    # cookies to its cache key; AllViewer forwards them and query strings.
    cache_policy_id            = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad" # Managed-CachingDisabled
    origin_request_policy_id   = "216adef6-5c7f-47e4-b989-5492eafa07d3" # Managed-AllViewer
    response_headers_policy_id = aws_cloudfront_response_headers_policy.security.id

    dynamic "function_association" {
      for_each = var.availability_function_arn == "" ? [] : [var.availability_function_arn]
      content {
        event_type   = "viewer-request"
        function_arn = function_association.value
      }
    }
  }

  ordered_cache_behavior {
    path_pattern           = "/pilot/assets/*"
    target_origin_id       = "origin-caddy"
    viewer_protocol_policy = "redirect-to-https"
    allowed_methods        = ["GET", "HEAD"]
    cached_methods         = ["GET", "HEAD"]
    compress               = true

    cache_policy_id            = aws_cloudfront_cache_policy.hashed_assets.id
    response_headers_policy_id = aws_cloudfront_response_headers_policy.hashed_assets.id
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    cloudfront_default_certificate = var.custom_domain_name == "" ? true : false
    acm_certificate_arn            = var.custom_domain_name != "" ? aws_acm_certificate_validation.this[0].certificate_arn : null
    ssl_support_method             = var.custom_domain_name != "" ? "sni-only" : null
    minimum_protocol_version       = var.custom_domain_name != "" ? "TLSv1.2_2021" : null
  }
}

resource "aws_route53_record" "alias" {
  count = var.create_distribution && var.custom_domain_name != "" ? 1 : 0

  zone_id = var.hosted_zone_id
  name    = var.custom_domain_name
  type    = "A"

  alias {
    name                   = aws_cloudfront_distribution.this[0].domain_name
    zone_id                = aws_cloudfront_distribution.this[0].hosted_zone_id
    evaluate_target_health = false
  }
}

# ---------------------------------------------------------------------------
# Monitoring
# ---------------------------------------------------------------------------
resource "aws_sns_topic" "edge" {
  name = "${var.name}-edge-alerts"
}

resource "aws_sns_topic_subscription" "edge_email" {
  topic_arn = aws_sns_topic.edge.arn
  protocol  = "email"
  endpoint  = var.alert_email
}

locals {
  has_distribution = var.create_distribution || var.existing_distribution_id != ""
  distribution_id  = var.create_distribution ? aws_cloudfront_distribution.this[0].id : var.existing_distribution_id
}

resource "aws_cloudwatch_metric_alarm" "server_error_rate" {
  count = local.has_distribution ? 1 : 0

  alarm_name        = "${var.name}-cloudfront-5xx"
  alarm_description = "CloudFront 5xx error rate is above ${var.error_rate_threshold_percent}%."

  namespace   = "AWS/CloudFront"
  metric_name = "5xxErrorRate"
  dimensions = {
    DistributionId = local.distribution_id
    Region         = "Global"
  }

  statistic           = "Average"
  period              = 300
  evaluation_periods  = 2
  datapoints_to_alarm = 2
  threshold           = var.error_rate_threshold_percent
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"

  alarm_actions = [aws_sns_topic.edge.arn]
}

locals {
  cloudfront_widgets = local.has_distribution ? [
    {
      type   = "metric"
      x      = 0
      y      = 0
      width  = 12
      height = 6
      properties = {
        title  = "CloudFront error rates (%)"
        region = "us-east-1"
        stat   = "Average"
        period = 300
        metrics = [
          ["AWS/CloudFront", "5xxErrorRate", "DistributionId", local.distribution_id, "Region", "Global"],
          [".", "4xxErrorRate", ".", ".", ".", "."],
        ]
      }
    },
    {
      type   = "metric"
      x      = 12
      y      = 0
      width  = 12
      height = 6
      properties = {
        title   = "CloudFront requests"
        region  = "us-east-1"
        stat    = "Sum"
        period  = 300
        metrics = [["AWS/CloudFront", "Requests", "DistributionId", local.distribution_id, "Region", "Global"]]
      }
    },
  ] : []

  app_widgets = [
    {
      type   = "metric"
      x      = 0
      y      = local.has_distribution ? 6 : 0
      width  = 8
      height = 6
      properties = {
        title   = "Readiness probe (1 = ready)"
        region  = var.app_region
        stat    = "Minimum"
        period  = 60
        metrics = [[var.metric_namespace, "ReadyOk"]]
      }
    },
    {
      type   = "metric"
      x      = 8
      y      = local.has_distribution ? 6 : 0
      width  = 8
      height = 6
      properties = {
        title  = "Coach turns logged and rate limited (429)"
        region = var.app_region
        stat   = "Sum"
        period = 300
        metrics = [
          [var.metric_namespace, "CoachTurnPerfEvents"],
          [".", "RateLimitedTurns"],
        ]
      }
    },
    {
      type   = "metric"
      x      = 16
      y      = local.has_distribution ? 6 : 0
      width  = 8
      height = 6
      properties = {
        title   = "App error lines"
        region  = var.app_region
        stat    = "Sum"
        period  = 300
        metrics = [[var.metric_namespace, "AppErrorLines"]]
      }
    },
  ]
}

resource "aws_cloudwatch_dashboard" "this" {
  dashboard_name = "${var.name}-codesign"

  dashboard_body = jsonencode({
    widgets = concat(local.cloudfront_widgets, local.app_widgets)
  })
}

output "distribution_id" {
  description = "Distribution id for the policies and alarm."
  value       = local.distribution_id
}

output "distribution_domain_name" {
  description = "CloudFront domain name (use as PUBLIC_ORIGIN when no custom domain)."
  value       = var.create_distribution ? aws_cloudfront_distribution.this[0].domain_name : ""
}

output "distribution_hosted_zone_id" {
  description = "CloudFront hosted zone id for alias records."
  value       = var.create_distribution ? aws_cloudfront_distribution.this[0].hosted_zone_id : ""
}

output "hashed_assets_cache_policy_id" {
  description = "Attach to the /pilot/assets/* behaviour when reusing an existing distribution."
  value       = aws_cloudfront_cache_policy.hashed_assets.id
}

output "hashed_assets_response_headers_policy_id" {
  description = "Attach to the /pilot/assets/* behaviour when reusing an existing distribution."
  value       = aws_cloudfront_response_headers_policy.hashed_assets.id
}

output "security_response_headers_policy_id" {
  description = "Attach to the default behaviour when reusing an existing distribution."
  value       = aws_cloudfront_response_headers_policy.security.id
}

output "alert_topic_arn" {
  description = "Edge alarm topic."
  value       = aws_sns_topic.edge.arn
}
