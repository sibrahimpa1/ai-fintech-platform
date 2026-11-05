# Remote state. Left commented out so `terraform init -backend=false` and local
# experimentation work without an AWS account. For a real deployment, create
# the state bucket once (versioned, SSE-KMS, public access blocked) and
# uncomment one of the locking options below.
#
# terraform {
#   backend "s3" {
#     bucket  = "<state-bucket-name>"
#     key     = "ledgerline/prod/terraform.tfstate"
#     region  = "<aws-region>"
#     encrypt = true
#     # kms_key_id = "arn:aws:kms:<aws-region>:<account-id>:key/<key-id>"
#
#     # Option A (Terraform >= 1.10): native S3 lock file, no DynamoDB needed.
#     use_lockfile = true
#
#     # Option B (older Terraform / existing setups): DynamoDB table with a
#     # "LockID" string partition key. Deprecated in favour of use_lockfile.
#     # dynamodb_table = "<state-lock-table>"
#   }
# }
