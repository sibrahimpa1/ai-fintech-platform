provider "aws" {
  region = var.aws_region

  # Every taggable resource inherits these tags. DataClassification lets
  # security tooling (Config rules, Macie scoping, cost reports) find
  # everything that may hold customer financial data.
  default_tags {
    tags = {
      Project            = var.project
      Environment        = var.environment
      ManagedBy          = "terraform"
      DataClassification = var.data_classification
    }
  }
}
