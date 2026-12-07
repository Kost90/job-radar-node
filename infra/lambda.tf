locals {
  crawler_name   = "${var.name}-crawler"
  processor_name = "${var.name}-processor"
}

# ---- crawler (Go): Scheduler → crawl Greenhouse/Ashby/Workable → keyword filter → SQS ----

data "archive_file" "crawler" {
  type             = "zip"
  source_file      = "${path.module}/../crawler/dist/bootstrap" # npm run build:crawler
  output_path      = "${path.module}/.build/${local.crawler_name}.zip"
  output_file_mode = "0755" # the custom runtime executes bootstrap: it must be executable
}

resource "aws_cloudwatch_log_group" "crawler" {
  name              = "/aws/lambda/${local.crawler_name}"
  retention_in_days = var.log_retention_days
}

resource "aws_lambda_function" "crawler" {
  function_name = local.crawler_name
  role          = aws_iam_role.crawler.arn

  runtime       = "provided.al2023"
  architectures = ["arm64"]
  handler       = "bootstrap"

  filename         = data.archive_file.crawler.output_path
  source_code_hash = data.archive_file.crawler.output_base64sha256

  memory_size                    = var.crawler_memory_size
  timeout                        = var.crawler_timeout
  reserved_concurrent_executions = var.reserved_concurrency

  logging_config {
    log_format            = "JSON"
    log_group             = aws_cloudwatch_log_group.crawler.name
    application_log_level = "INFO"
    system_log_level      = "INFO"
  }

  environment {
    variables = {
      QUEUE_URL = aws_sqs_queue.jobs.url
      # the Go runtime does not know the Lambda's memory limit: without this the GC lets the heap
      # grow into the limit and the function stalls; 90% leaves room for stacks and the runtime itself
      GOMEMLIMIT = "${floor(var.crawler_memory_size * 0.9)}MiB"
    }
  }

  depends_on = [aws_iam_role_policy.crawler]
}

# Scheduler invokes asynchronously: on a function error Lambda retries once, then gives up.
# A retry crawls again and re-sends; the processor's DynamoDB claim drops the repeats.
resource "aws_lambda_function_event_invoke_config" "crawler" {
  function_name                = aws_lambda_function.crawler.function_name
  maximum_retry_attempts       = 1
  maximum_event_age_in_seconds = 3600
}

# ---- processor (Node): SQS → DynamoDB claim → LLM score → Google Sheets → Telegram ----

data "archive_file" "processor" {
  type             = "zip"
  source_dir       = "${path.module}/../dist" # npm run build
  output_path      = "${path.module}/.build/${local.processor_name}.zip"
  output_file_mode = "0644" # same zip hash on macOS, Linux and in CI
}

resource "aws_cloudwatch_log_group" "processor" {
  name              = "/aws/lambda/${local.processor_name}"
  retention_in_days = var.log_retention_days
}

resource "aws_lambda_function" "processor" {
  function_name = local.processor_name
  role          = aws_iam_role.processor.arn

  runtime       = "nodejs24.x"
  architectures = ["arm64"]
  handler       = "index.handler"

  filename         = data.archive_file.processor.output_path
  source_code_hash = data.archive_file.processor.output_base64sha256 # new build = new hash = code update

  memory_size = var.processor_memory_size
  timeout     = var.processor_timeout
  # no reserved concurrency: the event source mapping caps it (maximum_concurrency below), and a
  # reservation lower than that cap would throttle batches and burn their receive count

  logging_config {
    log_format            = "JSON"
    log_group             = aws_cloudwatch_log_group.processor.name
    application_log_level = "INFO"
    system_log_level      = "INFO"
  }

  environment {
    variables = merge(
      {
        TABLE_NAME       = aws_dynamodb_table.seen.name
        GOOGLE_KEY_PARAM = local.google_key_param
        SPREADSHEET_ID   = var.spreadsheet_id
        SHEET_NAME       = var.sheet_name
        NODE_OPTIONS     = "--enable-source-maps"
        LLM_MODEL        = var.llm_model
        LLM_MAX_JOBS     = tostring(var.llm_max_jobs)
        # longer than one invocation can live, shorter than the queue's visibility timeout
        CLAIM_STALE_SECONDS = tostring(2 * var.processor_timeout)
        # written jobs are also saved for the public page (dashboard.tf); a failed write is only a warning
        DASHBOARD_TABLE_NAME = aws_dynamodb_table.dashboard.name
      },
      var.enable_ai_and_telegram ? local.ssm_params : {},
    )
  }

  depends_on = [aws_iam_role_policy.processor]
}

resource "aws_lambda_event_source_mapping" "processor" {
  event_source_arn = aws_sqs_queue.jobs.arn
  function_name    = aws_lambda_function.processor.arn

  # wait up to a minute for the whole crawl to arrive, so a day's jobs usually land in one batch,
  # one sheet append and one Telegram message
  batch_size                         = 100
  maximum_batching_window_in_seconds = 60
  function_response_types            = ["ReportBatchItemFailures"] # contracts/processor-response.v1

  scaling_config {
    maximum_concurrency = 2 # the minimum AWS allows; the DynamoDB claim keeps parallel batches safe
  }

  depends_on = [aws_iam_role_policy.processor]
}

# the single function of the first version became the processor: keep its state address
moved {
  from = aws_lambda_function.this
  to   = aws_lambda_function.processor
}

moved {
  from = aws_cloudwatch_log_group.lambda
  to   = aws_cloudwatch_log_group.processor
}
