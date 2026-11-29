# Lets the GitHub Actions deploy workflow assume an AWS role without stored keys (OIDC).
# Only the "production" environment of your repository can assume it.

variable "github_repository" {
  description = "owner/repo allowed to deploy, e.g. AmmarZeyad0/dental-clinic-saas. Empty disables the role."
  type        = string
  default     = ""
}

resource "aws_iam_openid_connect_provider" "github" {
  count           = var.github_repository == "" ? 0 : 1
  url             = "https://token.actions.githubusercontent.com"
  client_id_list  = ["sts.amazonaws.com"]
  thumbprint_list = ["6938fd4d98bab03faadb97b34396831e3780aea1"]
}

data "aws_iam_policy_document" "github_assume" {
  count = var.github_repository == "" ? 0 : 1
  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]
    principals {
      type        = "Federated"
      identifiers = [aws_iam_openid_connect_provider.github[0].arn]
    }
    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:sub"
      values   = ["repo:${var.github_repository}:environment:production"]
    }
  }
}

resource "aws_iam_role" "github_deploy" {
  count              = var.github_repository == "" ? 0 : 1
  name               = "${local.name}-github-deploy"
  assume_role_policy = data.aws_iam_policy_document.github_assume[0].json
}

# The deploy job runs `terraform apply`, which manages every resource here, so it
# needs broad rights. Protect the "production" environment with required reviewers
# in GitHub, and narrow this policy once the infrastructure stops changing.
resource "aws_iam_role_policy_attachment" "github_deploy" {
  count      = var.github_repository == "" ? 0 : 1
  role       = aws_iam_role.github_deploy[0].name
  policy_arn = "arn:aws:iam::aws:policy/AdministratorAccess"
}

output "github_deploy_role_arn" {
  value = var.github_repository == "" ? null : aws_iam_role.github_deploy[0].arn
}
