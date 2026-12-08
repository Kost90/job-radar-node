# crawler and processor logs --subscription filters--> dashboard (Node) --> S3 data/dashboard.json (web.tf)
# Outside the pipeline: a failure here only leaves the page older. Design: docs/dashboard.md

locals {
  dashboard_name     = "${var.name}-dashboard"
  dashboard_data_key = "data/dashboard.json"

  # only the lines src/dashboard/logs.ts reads: each function's summary line and Lambda's own report
  dashboard_sources = {
    crawler = {
      log_group = aws_cloudwatch_log_group.crawler
      pattern   = "{ ($.type = \"platform.report\") || ($.msg = \"run finished\") || ($.msg = \"run failed\") }"
    }
    processor = {
      log_group = aws_cloudwatch_log_group.processor
      pattern   = "{ ($.type = \"platform.report\") || ($.message = \"batch finished\") || ($.message = \"batch failed\") }"
    }
  }
}

# ---- table: JOB rows from the processor; RUN, DAY, TOTAL and LAST_RUN rows from the dashboard function ----

resource "aws_dynamodb_table" "dashboard" {
  name      = local.dashboard_name
  hash_key  = "kind"
  range_key = "id"

  # With job-radar-seen (1/5) this stays inside the always-free 25 RCU / 25 WCU of the account and region.
  # A rebuild reads about 56 RCU: burst capacity covers it.
  billing_mode   = "PROVISIONED"
  read_capacity  = 10
  write_capacity = 5

  # the all-time counters in TOTAL cannot be rebuilt: the rows they were added from expire
  deletion_protection_enabled = true

  attribute {
    name = "kind"
    type = "S"
  }

  attribute {
    name = "id"
    type = "S"
  }

  ttl {
    attribute_name = "expires_at"
    enabled        = true
  }
}

# ---- function ----

data "archive_file" "dashboard" {
  type             = "zip"
  source_dir       = "${path.module}/../dist-dashboard" # npm run build
  output_path      = "${path.module}/.build/${local.dashboard_name}.zip"
  output_file_mode = "0644" # same zip hash on macOS, Linux and in CI
}

# never subscribe this group to the function: it would invoke itself forever
resource "aws_cloudwatch_log_group" "dashboard" {
  name              = "/aws/lambda/${local.dashboard_name}"
  retention_in_days = var.log_retention_days
}

# Invoked asynchronously. Lambda's default of 2 retries stays: a retried delivery counts what the failed one missed.
resource "aws_lambda_function" "dashboard" {
  function_name = local.dashboard_name
  role          = aws_iam_role.dashboard.arn

  runtime       = "nodejs24.x"
  architectures = ["arm64"]
  handler       = "index.handler"

  filename         = data.archive_file.dashboard.output_path
  source_code_hash = data.archive_file.dashboard.output_base64sha256

  memory_size                    = var.dashboard_memory_size
  timeout                        = var.dashboard_timeout
  reserved_concurrent_executions = var.reserved_concurrency # 1 = rebuilds never overlap; otherwise the S3 ETag check decides

  logging_config {
    log_format            = "JSON"
    log_group             = aws_cloudwatch_log_group.dashboard.name
    application_log_level = "INFO"
    system_log_level      = "INFO"
  }

  environment {
    variables = {
      DASHBOARD_TABLE_NAME = aws_dynamodb_table.dashboard.name
      BUCKET_NAME          = aws_s3_bucket.web.bucket
      DATA_KEY             = local.dashboard_data_key
      CRAWLER_LOG_GROUP    = aws_cloudwatch_log_group.crawler.name
      PROCESSOR_LOG_GROUP  = aws_cloudwatch_log_group.processor.name
      NODE_OPTIONS         = "--enable-source-maps"
    }
  }

  depends_on = [aws_iam_role_policy.dashboard]
}

# ---- role: its logs, its table, one S3 object ----

resource "aws_iam_role" "dashboard" {
  name               = "${local.dashboard_name}-lambda"
  assume_role_policy = data.aws_iam_policy_document.lambda_assume.json
}

data "aws_iam_policy_document" "dashboard" {
  statement {
    sid       = "Logs"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.dashboard.arn}:*"]
  }

  statement {
    sid = "DashboardTable"
    actions = [
      "dynamodb:Query",
      "dynamodb:GetItem",
      "dynamodb:UpdateItem", # also authorizes the TransactWriteItems that counts into TOTAL
      "dynamodb:PutItem",
      "dynamodb:DeleteItem",
    ]
    resources = [aws_dynamodb_table.dashboard.arn]
  }

  statement {
    sid       = "PublishData"
    actions   = ["s3:GetObject", "s3:PutObject"] # GetObject: HeadObject and the If-Match write
    resources = ["${aws_s3_bucket.web.arn}/${local.dashboard_data_key}"]
  }

  # Without it HeadObject on the missing key answers 403 instead of 404 and the first upload never happens.
  # No s3:prefix condition: only list requests carry that key, so HeadObject would get 403 again.
  statement {
    sid       = "SeeMissingData"
    actions   = ["s3:ListBucket"]
    resources = [aws_s3_bucket.web.arn]
  }
}

resource "aws_iam_role_policy" "dashboard" {
  name   = "runtime"
  role   = aws_iam_role.dashboard.id
  policy = data.aws_iam_policy_document.dashboard.json
}

# ---- triggers: log lines of the other two functions, and a daily rebuild ----

resource "aws_lambda_permission" "dashboard_logs" {
  for_each = local.dashboard_sources

  statement_id   = "logs-${each.key}"
  action         = "lambda:InvokeFunction"
  function_name  = aws_lambda_function.dashboard.function_name
  principal      = "logs.amazonaws.com"
  source_arn     = "${each.value.log_group.arn}:*"
  source_account = local.account_id
}

resource "aws_cloudwatch_log_subscription_filter" "dashboard" {
  for_each = local.dashboard_sources

  name            = local.dashboard_name
  log_group_name  = each.value.log_group.name
  filter_pattern  = each.value.pattern
  destination_arn = aws_lambda_function.dashboard.arn

  depends_on = [aws_lambda_permission.dashboard_logs] # CloudWatch Logs test-invokes the function on create
}

# Independent of schedule_enabled: moves the 7- and 21-day windows when there are no runs, and counts missed lines.
resource "aws_scheduler_schedule" "dashboard_rebuild" {
  name                         = "${local.dashboard_name}-rebuild"
  schedule_expression          = "cron(10 0 * * ? *)" # shortly after midnight: the windows are UTC dates
  schedule_expression_timezone = "UTC"

  flexible_time_window {
    mode = "OFF"
  }

  target {
    arn      = aws_lambda_function.dashboard.arn
    role_arn = aws_iam_role.scheduler.arn
    input    = jsonencode({}) # no log lines: rebuild only

    retry_policy {
      maximum_retry_attempts       = 1
      maximum_event_age_in_seconds = 3600
    }
  }
}
