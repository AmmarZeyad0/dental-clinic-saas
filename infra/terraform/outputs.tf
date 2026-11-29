output "alb_dns_name" {
  description = "Point your domain's CNAME (or Route 53 alias) here."
  value       = aws_lb.main.dns_name
}

output "ecr_api_url" {
  value = aws_ecr_repository.api.repository_url
}

output "ecr_web_url" {
  value = aws_ecr_repository.web.repository_url
}

output "ecs_cluster" {
  value = aws_ecs_cluster.main.name
}

output "migrate_task_definition" {
  value = aws_ecs_task_definition.migrate.family
}

output "private_subnet_ids" {
  value = aws_subnet.private[*].id
}

output "app_security_group_id" {
  value = aws_security_group.app.id
}

output "uploads_bucket" {
  value = aws_s3_bucket.uploads.bucket
}

output "db_endpoint" {
  value = aws_db_instance.main.address
}
