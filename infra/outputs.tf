output "crawler_function_name" {
  value = aws_lambda_function.crawler.function_name
}

output "processor_function_name" {
  value = aws_lambda_function.processor.function_name
}

output "dashboard_function_name" {
  value = aws_lambda_function.dashboard.function_name
}

output "queue_url" {
  value = aws_sqs_queue.jobs.url
}

output "dlq_url" {
  value = aws_sqs_queue.jobs_dlq.url
}

output "table_name" {
  value = aws_dynamodb_table.seen.name
}

output "dashboard_table_name" {
  value = aws_dynamodb_table.dashboard.name
}

output "web_bucket" {
  value = aws_s3_bucket.web.bucket
}

output "web_distribution_id" {
  value = aws_cloudfront_distribution.web.id
}

output "web_url" {
  value = "https://${aws_cloudfront_distribution.web.domain_name}"
}

output "log_groups" {
  value = [
    aws_cloudwatch_log_group.crawler.name,
    aws_cloudwatch_log_group.processor.name,
    aws_cloudwatch_log_group.dashboard.name,
  ]
}

output "schedule" {
  value = "${aws_scheduler_schedule.daily.schedule_expression} ${aws_scheduler_schedule.daily.schedule_expression_timezone}"
}

output "alarm_topic_arn" {
  value = aws_sns_topic.alarms.arn
}
