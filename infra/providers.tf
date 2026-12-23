provider "aws" {
  region = var.region

  default_tags {
    tags = {
      Project   = "job-radar"
      Stack     = var.name
      ManagedBy = "terraform"
    }
  }
}

data "aws_caller_identity" "current" {}

# AWS-managed key that encrypts SecureString parameters by default.
# It exists only once a SecureString parameter was created in the account.
data "aws_kms_alias" "ssm" {
  name = "alias/aws/ssm"
}

locals {
  account_id       = data.aws_caller_identity.current.account_id
  google_key_param = "${var.ssm_prefix}google-key"
  ssm_params = {
    ANTHROPIC_KEY_PARAM  = "${var.ssm_prefix}anthropic-key"
    RESUME_PARAM         = "${var.ssm_prefix}resume"
    TELEGRAM_TOKEN_PARAM = "${var.ssm_prefix}telegram-token"
    TELEGRAM_CHAT_PARAM  = "${var.ssm_prefix}telegram-chat-id"
  }
}