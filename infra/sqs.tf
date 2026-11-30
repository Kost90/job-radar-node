# crawler (Go) --job-matched messages--> jobs queue --event source mapping--> processor (Node)
# A message the processor keeps failing moves to the DLQ after maxReceiveCount; the DLQ alarm emails you.

resource "aws_sqs_queue" "jobs_dlq" {
  name                      = "${var.name}-jobs-dlq"
  message_retention_seconds = 14 * 24 * 3600 # the maximum: time to look at what went wrong
  sqs_managed_sse_enabled   = true           # SSE-SQS: free, no KMS permissions needed
}

resource "aws_sqs_queue" "jobs" {
  name = "${var.name}-jobs"
  # AWS recommends 6x the function timeout, so a slow batch is never delivered twice at the same time.
  # It must also exceed CLAIM_STALE_SECONDS, so a redelivery finds the claim of a dead invocation stale.
  visibility_timeout_seconds = 6 * var.processor_timeout
  message_retention_seconds  = 4 * 24 * 3600 # a crawl is daily: older messages would be re-sent anyway
  sqs_managed_sse_enabled    = true

  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.jobs_dlq.arn
    maxReceiveCount     = var.max_receive_count
  })
}

# only the jobs queue may move messages into the DLQ
resource "aws_sqs_queue_redrive_allow_policy" "jobs_dlq" {
  queue_url = aws_sqs_queue.jobs_dlq.id
  redrive_allow_policy = jsonencode({
    redrivePermission = "byQueue"
    sourceQueueArns   = [aws_sqs_queue.jobs.arn]
  })
}
