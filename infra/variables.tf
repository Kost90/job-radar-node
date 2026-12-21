variable "region" {
  type    = string
  default = "eu-north-1"
}

variable "name" {
  description = "Prefix for every resource name. Change it to stand up a second copy (step 9)."
  type        = string
  default     = "job-radar"
}

variable "ssm_prefix" {
  description = "SSM path that holds the secrets. Created by hand, never by Terraform."
  type        = string
  default     = "/job-radar/"

  validation {
    condition     = startswith(var.ssm_prefix, "/") && endswith(var.ssm_prefix, "/")
    error_message = "ssm_prefix must start and end with a slash, e.g. /job-radar/."
  }
}

variable "spreadsheet_id" {
  description = "Google Sheets id: not a secret, useless without the key."
  type        = string
}

variable "sheet_name" {
  type    = string
  default = "Jobs"
}

variable "crawler_memory_size" {
  description = "MB. More memory is also more CPU and network for the ~200 board fetches. 256 ran out of memory and timed out."
  type        = number
  default     = 512
}

variable "crawler_timeout" {
  description = "Seconds."
  type        = number
  default     = 300
}

variable "processor_memory_size" {
  description = "MB."
  type        = number
  default     = 512
}

variable "processor_timeout" {
  description = "Seconds. Also sets the queue's visibility timeout (6x) and the stale window of a claim (2x)."
  type        = number
  default     = 300

  validation {
    # the processor refuses a stale window under 60 s at cold start; 6x must stay within SQS's 12 hours
    condition     = var.processor_timeout >= 30 && var.processor_timeout <= 900
    error_message = "processor_timeout must be 30-900 seconds (CLAIM_STALE_SECONDS = 2x must be at least 60)."
  }
}

variable "dashboard_memory_size" {
  description = "MB."
  type        = number
  default     = 256
}

variable "dashboard_timeout" {
  description = "Seconds. A rebuild takes about one; the rest is room for retries of DynamoDB and S3 calls."
  type        = number
  default     = 60
}

variable "max_receive_count" {
  description = "Deliveries of one message before it moves to the DLQ."
  type        = number
  default     = 3
}

variable "log_retention_days" {
  type    = number
  default = 14
}

variable "reserved_concurrency" {
  description = "Crawler and dashboard, each. 1 = runs never overlap. -1 = no limit (new accounts with a low quota cannot reserve)."
  type        = number
  default     = -1
}

variable "schedule_expression" {
  type    = string
  default = "cron(0 7 * * ? *)"
}

variable "schedule_timezone" {
  type    = string
  default = "Europe/London"
}

variable "schedule_enabled" {
  type    = bool
  default = false
}

variable "enable_ai_and_telegram" {
  description = "Pass the SSM parameter names of the Anthropic key, resume and Telegram bot to the function. Create the parameters first."
  type        = bool
  default     = true
}

variable "llm_model" {
  type    = string
  default = "claude-haiku-5-5"
}

variable "llm_max_jobs" {
  description = "LLM calls per UTC day across all batches and SQS redeliveries: caps the daily spend"
  type        = number
  default     = 50
}

variable "alarm_email" {
  description = "Where CloudWatch alarms are sent. Empty = no email subscription."
  type        = string
  default     = ""
  sensitive   = true
}