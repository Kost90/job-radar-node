output "crawler_function_name" {
  value = aws_lambda_function.crawler.function_name
}

output "processor_function_name" {
  value = aws_lambda_function.processor.function_name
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

output "log_groups" {
  value = [aws_cloudwatch_log_group.crawler.name, aws_cloudwatch_log_group.processor.name]
}

output "schedule" {
  value = "${aws_scheduler_schedule.daily.schedule_expression} ${aws_scheduler_schedule.daily.schedule_expression_timezone}"
}

output "alarm_topic_arn" {
  value = aws_sns_topic.alarms.arn
}
