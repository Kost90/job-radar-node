# Lambda error or DLQ message -> CloudWatch alarm -> SNS topic -> email.
# The subscription stays "pending confirmation" until you click the link AWS emails you.

resource "aws_sns_topic" "alarms" {
  name = "${var.name}-alarms"
  # no KMS here: a topic encrypted with the AWS-managed key aws/sns cannot receive CloudWatch alarms
}

resource "aws_sns_topic_subscription" "email" {
  count     = var.alarm_email == "" ? 0 : 1
  topic_arn = aws_sns_topic.alarms.arn
  protocol  = "email"
  endpoint  = var.alarm_email
}

locals {
  functions = {
    crawler   = aws_lambda_function.crawler.function_name
    processor = aws_lambda_function.processor.function_name
    dashboard = aws_lambda_function.dashboard.function_name
  }
}

# Crawler and processor: any failed invocation (an exception in the handler, a timeout, a crash during init).
# crawler: every board failed, or SQS did not take the messages.
# processor: DynamoDB or the sheet failed (the batch is retried; a bad message alone goes to the DLQ instead).
# dashboard: 3 errors = a delivery that failed for good (the first attempt and Lambda's 2 retries). Fewer are normal:
# overlapping rebuilds can conflict on the S3 upload, and the retry repairs it. The pipeline is not affected.
resource "aws_cloudwatch_metric_alarm" "errors" {
  for_each = local.functions

  alarm_name        = "${each.value}-errors"
  alarm_description = "${each.value} failed. Logs: /aws/lambda/${each.value}"
  namespace         = "AWS/Lambda"
  metric_name       = "Errors"
  dimensions        = { FunctionName = each.value }

  statistic           = "Sum"
  period              = 3600
  evaluation_periods  = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  threshold           = each.key == "dashboard" ? 3 : 1
  treat_missing_data  = "notBreaching" # no invocation in the hour = no errors, not "unknown"

  alarm_actions = [aws_sns_topic.alarms.arn]
  ok_actions    = [aws_sns_topic.alarms.arn] # an email when it is green again
}

# A message the processor gave up on: it breaks the contract, or failed max_receive_count times.
resource "aws_cloudwatch_metric_alarm" "dlq" {
  alarm_name        = "${var.name}-jobs-dlq"
  alarm_description = "Jobs in ${aws_sqs_queue.jobs_dlq.name}. Look at them, fix the cause, then redrive them to ${aws_sqs_queue.jobs.name}."
  namespace         = "AWS/SQS"
  metric_name       = "ApproximateNumberOfMessagesVisible"
  dimensions        = { QueueName = aws_sqs_queue.jobs_dlq.name }

  statistic           = "Maximum"
  period              = 300
  evaluation_periods  = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  threshold           = 1
  treat_missing_data  = "notBreaching"

  alarm_actions = [aws_sns_topic.alarms.arn]
  ok_actions    = [aws_sns_topic.alarms.arn]
}

moved {
  from = aws_cloudwatch_metric_alarm.errors
  to   = aws_cloudwatch_metric_alarm.errors["processor"]
}
