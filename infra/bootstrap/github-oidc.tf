# GitHub Actions -> AWS without stored keys.
# Lives in bootstrap on purpose: CI must not be able to create or widen its own roles directly,
# so these are applied by you, locally, like the state bucket.
# Indirectly it still can: the apply role may give a job-radar-* role any policy and run a Lambda as that role.
# Closing that needs a permissions boundary on the project roles.

variable "github_repo" {
  # It must match the "sub" claim of GitHub's OIDC token exactly, or CI can no longer assume the roles. Repositories with
  # immutable subjects have the ids in it: owner@<owner id>/name@<repository id>.
  description = "Repository allowed to use the roles, as in the OIDC subject: owner/name or owner@id/name@id"
  type        = string
}

variable "project_region" {
  description = "Region of the Lambda, DynamoDB table and logs (infra/ var.region)"
  type        = string
  default     = "eu-north-1"
}

variable "project_name" {
  description = "Prefix of the resources the apply role may manage (infra/ var.name)"
  type        = string
  default     = "job-radar"
}

locals {
  account_id = data.aws_caller_identity.current.account_id
  oidc_host  = "token.actions.githubusercontent.com"
  # resources of infra/, including copies like job-radar-scratch (except a copy's web bucket, see web_bucket_arn)
  arn_prefix = "${var.project_region}:${local.account_id}"

  # The exact name from infra/web.tf, no wildcard: bucket ARNs carry no account id, so "job-radar-web-*" would
  # also match buckets of other accounts, and "job-radar-*" the state bucket.
  web_bucket_arn = "arn:aws:s3:::${var.project_name}-web-${local.account_id}"

  # CloudFront is global and its ids are random: no region and no name prefix to limit by, so the apply role is
  # limited by the Project tag instead (default_tags in infra/providers.tf)
  distribution_arns = "arn:aws:cloudfront::${local.account_id}:distribution/*"
  project_tag       = "job-radar"
}

# One per AWS account. If it already exists (e.g. from another project), import it instead.
resource "aws_iam_openid_connect_provider" "github" {
  url            = "https://${local.oidc_host}"
  client_id_list = ["sts.amazonaws.com"]
  # no thumbprint_list: for GitHub, IAM validates the certificate against its own trusted CAs
}

# ---- trust policies: who may assume each role ----

data "aws_iam_policy_document" "trust_plan" {
  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [aws_iam_openid_connect_provider.github.arn]
    }

    condition {
      test     = "StringEquals"
      variable = "${local.oidc_host}:aud"
      values   = ["sts.amazonaws.com"]
    }

    # any pull request in this repository (forks never get a token for this workflow)
    condition {
      test     = "StringEquals"
      variable = "${local.oidc_host}:sub"
      values   = ["repo:${var.github_repo}:pull_request"]
    }
  }
}

data "aws_iam_policy_document" "trust_apply" {
  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [aws_iam_openid_connect_provider.github.arn]
    }

    condition {
      test     = "StringEquals"
      variable = "${local.oidc_host}:aud"
      values   = ["sts.amazonaws.com"]
    }

    # only workflow runs on the main branch
    condition {
      test     = "StringEquals"
      variable = "${local.oidc_host}:sub"
      values   = ["repo:${var.github_repo}:ref:refs/heads/main"]
    }
  }
}

# Role names deliberately do NOT start with "job-radar-": the apply role may manage
# roles with that prefix and must not be able to edit itself directly.
resource "aws_iam_role" "github_plan" {
  name                 = "github-${var.project_name}-plan"
  assume_role_policy   = data.aws_iam_policy_document.trust_plan.json
  max_session_duration = 3600
}

resource "aws_iam_role" "github_apply" {
  name                 = "github-${var.project_name}-apply"
  assume_role_policy   = data.aws_iam_policy_document.trust_apply.json
  max_session_duration = 3600
}

# ---- plan: read-only, never writes, not even the state lock (plan runs with -lock=false) ----

data "aws_iam_policy_document" "plan" {
  statement {
    sid       = "ReadState"
    actions   = ["s3:GetObject"]
    resources = ["${aws_s3_bucket.state.arn}/${var.project_name}/*"]
  }

  statement {
    sid       = "ListState"
    actions   = ["s3:ListBucket"]
    resources = [aws_s3_bucket.state.arn]
  }

  # what terraform refresh reads; configuration only, no table items or log events
  statement {
    sid = "DescribeProjectResources"
    actions = [
      "lambda:GetFunction*",
      "lambda:GetPolicy", # aws_lambda_permission
      "lambda:ListVersionsByFunction",
      "lambda:ListTags",
      "lambda:GetEventSourceMapping",
      "lambda:ListEventSourceMappings",
      "sqs:GetQueueAttributes",
      "sqs:ListQueueTags",
      "dynamodb:Describe*",
      "dynamodb:ListTagsOfResource",
      "logs:DescribeLogGroups",
      "logs:DescribeSubscriptionFilters",
      "logs:ListTagsForResource",
      "logs:ListTagsLogGroup",
      "scheduler:GetSchedule",
      "scheduler:ListTagsForResource",
      "iam:GetRole",
      "iam:GetRolePolicy",
      "iam:ListRolePolicies",
      "iam:ListAttachedRolePolicies",
      "kms:DescribeKey",
      "kms:ListAliases",
      "sns:GetTopicAttributes",
      "sns:GetSubscriptionAttributes",
      "sns:ListSubscriptionsByTopic",
      "sns:ListTagsForResource",
      "cloudwatch:DescribeAlarms",
      "cloudwatch:ListTagsForResource",
      "cloudfront:GetDistribution",
      "cloudfront:GetOriginAccessControl",
      "cloudfront:ListTagsForResource",
    ]
    resources = ["*"]
  }

  # the bucket's configuration, not its objects
  statement {
    sid = "DescribeWebBucket"
    actions = [
      "s3:ListBucket", # HeadBucket: without it the provider takes the bucket for missing and plans to create it
      "s3:GetBucket*",
      # bucket settings whose actions do not start with GetBucket
      "s3:GetAccelerateConfiguration",
      "s3:GetEncryptionConfiguration",
      "s3:GetLifecycleConfiguration",
      "s3:GetReplicationConfiguration",
    ]
    resources = [local.web_bucket_arn]
  }
}

resource "aws_iam_role_policy" "github_plan" {
  name   = "terraform-plan"
  role   = aws_iam_role.github_plan.id
  policy = data.aws_iam_policy_document.plan.json
}

# ---- apply: everything infra/ creates, limited to the project prefix ----

data "aws_iam_policy_document" "apply" {
  statement {
    sid       = "ListState"
    actions   = ["s3:ListBucket"]
    resources = [aws_s3_bucket.state.arn]
  }

  statement {
    sid       = "ReadWriteStateAndLock"
    actions   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
    resources = ["${aws_s3_bucket.state.arn}/${var.project_name}/*"]
  }

  statement {
    sid       = "Lambda"
    actions   = ["lambda:*"]
    resources = ["arn:aws:lambda:${local.arn_prefix}:function:${var.project_name}*"]
  }

  # SQS → processor. Create has no resource type (Resource "*"); the condition keeps it to project functions.
  statement {
    sid       = "CreateEventSourceMapping"
    actions   = ["lambda:CreateEventSourceMapping"]
    resources = ["*"]

    condition {
      test     = "ArnLike"
      variable = "lambda:FunctionArn"
      values   = ["arn:aws:lambda:${local.arn_prefix}:function:${var.project_name}*"]
    }
  }

  statement {
    sid = "ManageEventSourceMappings"
    actions = [
      "lambda:GetEventSourceMapping",
      "lambda:UpdateEventSourceMapping",
      "lambda:DeleteEventSourceMapping",
    ]
    resources = ["arn:aws:lambda:${local.arn_prefix}:event-source-mapping:*"]

    condition {
      test     = "ArnLike"
      variable = "lambda:FunctionArn"
      values   = ["arn:aws:lambda:${local.arn_prefix}:function:${var.project_name}*"]
    }
  }

  # the provider's default_tags; tagging has no lambda:FunctionArn key, and a mapping's ARN is a UUID
  statement {
    sid       = "TagEventSourceMappings"
    actions   = ["lambda:TagResource", "lambda:UntagResource", "lambda:ListTags"]
    resources = ["arn:aws:lambda:${local.arn_prefix}:event-source-mapping:*"]
  }

  statement {
    sid = "Queues"
    actions = [
      "sqs:CreateQueue",
      "sqs:DeleteQueue",
      "sqs:GetQueueAttributes",
      "sqs:SetQueueAttributes",
      "sqs:GetQueueUrl",
      "sqs:ListQueueTags",
      "sqs:TagQueue",
      "sqs:UntagQueue",
    ]
    resources = ["arn:aws:sqs:${local.arn_prefix}:${var.project_name}*"]
  }

  statement {
    sid = "DynamoDB"
    actions = [
      "dynamodb:CreateTable",
      "dynamodb:UpdateTable",
      "dynamodb:DeleteTable",
      "dynamodb:Describe*",
      "dynamodb:UpdateTimeToLive",
      "dynamodb:ListTagsOfResource",
      "dynamodb:TagResource",
      "dynamodb:UntagResource",
    ]
    resources = ["arn:aws:dynamodb:${local.arn_prefix}:table/${var.project_name}*"]
  }

  statement {
    sid       = "Logs"
    actions   = ["logs:*"]
    resources = ["arn:aws:logs:${local.arn_prefix}:log-group:/aws/lambda/${var.project_name}*"]
  }

  statement {
    sid       = "Scheduler"
    actions   = ["scheduler:*"]
    resources = ["arn:aws:scheduler:${local.arn_prefix}:schedule/default/${var.project_name}*"]
  }

  statement {
    sid = "ProjectRoles"
    actions = [
      "iam:CreateRole",
      "iam:DeleteRole",
      "iam:GetRole",
      "iam:UpdateRole",
      "iam:UpdateAssumeRolePolicy",
      "iam:TagRole",
      "iam:UntagRole",
      "iam:PutRolePolicy",
      "iam:GetRolePolicy",
      "iam:DeleteRolePolicy",
      "iam:ListRolePolicies",
      "iam:ListAttachedRolePolicies",
      "iam:ListInstanceProfilesForRole",
    ]
    resources = ["arn:aws:iam::${local.account_id}:role/${var.project_name}-*"]
  }

  statement {
    sid       = "PassProjectRoles"
    actions   = ["iam:PassRole"]
    resources = ["arn:aws:iam::${local.account_id}:role/${var.project_name}-*"]

    condition {
      test     = "StringEquals"
      variable = "iam:PassedToService"
      values   = ["lambda.amazonaws.com", "scheduler.amazonaws.com"]
    }
  }

  statement {
    sid = "AlarmTopic"
    actions = [
      "sns:CreateTopic",
      "sns:DeleteTopic",
      "sns:GetTopicAttributes",
      "sns:SetTopicAttributes",
      "sns:Subscribe",
      "sns:Unsubscribe",
      "sns:GetSubscriptionAttributes",
      "sns:SetSubscriptionAttributes",
      "sns:ListSubscriptionsByTopic",
      "sns:ListTagsForResource",
      "sns:TagResource",
      "sns:UntagResource",
    ]
    resources = ["arn:aws:sns:${local.arn_prefix}:${var.project_name}*"]
  }

  statement {
    sid = "Alarms"
    actions = [
      "cloudwatch:PutMetricAlarm",
      "cloudwatch:DeleteAlarms",
      "cloudwatch:ListTagsForResource",
      "cloudwatch:TagResource",
      "cloudwatch:UntagResource",
    ]
    resources = ["arn:aws:cloudwatch:${local.arn_prefix}:alarm:${var.project_name}*"]
  }

  # the public page: Terraform manages the bucket, the deploy workflow syncs the site into it
  statement {
    sid       = "WebBucket"
    actions   = ["s3:*"]
    resources = [local.web_bucket_arn, "${local.web_bucket_arn}/*"]
  }

  # Create has no resource type (Resource "*"); the condition makes every new distribution carry the project's tag
  statement {
    sid       = "CreateDistribution"
    actions   = ["cloudfront:CreateDistribution"]
    resources = ["*"]

    condition {
      test     = "StringEquals"
      variable = "aws:RequestTag/Project"
      values   = [local.project_tag]
    }
  }

  # creating a distribution with tags needs this too
  statement {
    sid       = "TagDistribution"
    actions   = ["cloudfront:TagResource"]
    resources = [local.distribution_arns]

    condition {
      test     = "StringEquals"
      variable = "aws:RequestTag/Project"
      values   = [local.project_tag]
    }
  }

  statement {
    sid       = "ReadDistributions"
    actions   = ["cloudfront:GetDistribution", "cloudfront:ListTagsForResource"]
    resources = [local.distribution_arns]
  }

  # Keeps CI off other projects' distributions by accident, not by force: TagDistribution could tag one first.
  statement {
    sid = "ManageDistribution"
    actions = [
      "cloudfront:UpdateDistribution",
      "cloudfront:DeleteDistribution",
      "cloudfront:TagResource", # a later tag change sends only the changed tags, without Project
      "cloudfront:UntagResource",
      "cloudfront:CreateInvalidation", # after the site sync
      "cloudfront:GetInvalidation",
    ]
    resources = [local.distribution_arns]

    condition {
      test     = "StringEquals"
      variable = "aws:ResourceTag/Project"
      values   = [local.project_tag]
    }
  }

  statement {
    sid       = "CreateOriginAccessControl"
    actions   = ["cloudfront:CreateOriginAccessControl"] # no resource type
    resources = ["*"]
  }

  # random ids and no tags: cannot be limited to the project
  statement {
    sid = "OriginAccessControls"
    actions = [
      "cloudfront:GetOriginAccessControl",
      "cloudfront:UpdateOriginAccessControl",
      "cloudfront:DeleteOriginAccessControl",
    ]
    resources = ["arn:aws:cloudfront::${local.account_id}:origin-access-control/*"]
  }

  statement {
    sid = "AccountWideReads"
    actions = [
      "logs:DescribeLogGroups",
      "kms:DescribeKey",
      "kms:ListAliases",
      "cloudwatch:DescribeAlarms",
      "lambda:ListEventSourceMappings",
    ]
    resources = ["*"]
  }
}

resource "aws_iam_role_policy" "github_apply" {
  name   = "terraform-apply"
  role   = aws_iam_role.github_apply.id
  policy = data.aws_iam_policy_document.apply.json
}

output "github_plan_role_arn" {
  value = aws_iam_role.github_plan.arn
}

output "github_apply_role_arn" {
  value = aws_iam_role.github_apply.arn
}