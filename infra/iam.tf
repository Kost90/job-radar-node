data "aws_iam_policy_document" "lambda_assume" {
  statement {
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
  }
}

# ---- crawler role: write its logs, send to the jobs queue. No secrets, no table. ----

resource "aws_iam_role" "crawler" {
  name               = "${local.crawler_name}-lambda"
  assume_role_policy = data.aws_iam_policy_document.lambda_assume.json
}

data "aws_iam_policy_document" "crawler" {
  statement {
    sid       = "Logs"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.crawler.arn}:*"]
  }

  statement {
    sid       = "SendJobs"
    actions   = ["sqs:SendMessage"] # SendMessageBatch is authorized as SendMessage
    resources = [aws_sqs_queue.jobs.arn]
  }
}

resource "aws_iam_role_policy" "crawler" {
  name   = "runtime"
  role   = aws_iam_role.crawler.id
  policy = data.aws_iam_policy_document.crawler.json
}

# ---- processor role: read the queue, the seen table, the secrets; add jobs to the dashboard table ----

resource "aws_iam_role" "processor" {
  name               = "${local.processor_name}-lambda"
  assume_role_policy = data.aws_iam_policy_document.lambda_assume.json
}

data "aws_iam_policy_document" "processor" {
  statement {
    sid       = "Logs"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.processor.arn}:*"]
  }

  # what the event source mapping does on the function's behalf
  statement {
    sid = "ReceiveJobs"
    actions = [
      "sqs:ReceiveMessage",
      "sqs:DeleteMessage",
      "sqs:ChangeMessageVisibility",
      "sqs:GetQueueAttributes",
    ]
    resources = [aws_sqs_queue.jobs.arn]
  }

  statement {
    sid       = "SeenTable"
    actions   = ["dynamodb:PutItem", "dynamodb:DeleteItem", "dynamodb:UpdateItem"] # UpdateItem: confirm (pending → done)
    resources = [aws_dynamodb_table.seen.arn]
  }

  statement {
    sid       = "DashboardJobs"
    actions   = ["dynamodb:PutItem"]
    resources = [aws_dynamodb_table.dashboard.arn]
  }

  statement {
    sid       = "ReadSecrets"
    actions   = ["ssm:GetParameter"]
    resources = ["arn:aws:ssm:${var.region}:${local.account_id}:parameter${var.ssm_prefix}*"]
  }

  statement {
    sid       = "DecryptSecrets"
    actions   = ["kms:Decrypt"]
    resources = [data.aws_kms_alias.ssm.target_key_arn]

    condition {
      test     = "StringEquals"
      variable = "kms:ViaService"
      values   = ["ssm.${var.region}.amazonaws.com"]
    }
  }
}

resource "aws_iam_role_policy" "processor" {
  name   = "runtime"
  role   = aws_iam_role.processor.id
  policy = data.aws_iam_policy_document.processor.json
}

# ---- Scheduler role: may only invoke the crawler (daily run) and the dashboard (daily rebuild) ----

data "aws_iam_policy_document" "scheduler_assume" {
  statement {
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["scheduler.amazonaws.com"]
    }

    # only schedules from this account may use the role (confused deputy protection)
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [local.account_id]
    }
  }
}

resource "aws_iam_role" "scheduler" {
  name               = "${var.name}-scheduler"
  assume_role_policy = data.aws_iam_policy_document.scheduler_assume.json
}

data "aws_iam_policy_document" "scheduler" {
  statement {
    actions   = ["lambda:InvokeFunction"]
    resources = [aws_lambda_function.crawler.arn, aws_lambda_function.dashboard.arn]
  }
}

resource "aws_iam_role_policy" "scheduler" {
  name   = "invoke-function"
  role   = aws_iam_role.scheduler.id
  policy = data.aws_iam_policy_document.scheduler.json
}
