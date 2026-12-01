resource "aws_kms_key" "data" {
  description             = "${local.name} patient data (database, files, secrets)"
  enable_key_rotation     = true
  deletion_window_in_days = 30
}

resource "aws_kms_alias" "data" {
  name          = "alias/${local.name}-data"
  target_key_id = aws_kms_key.data.key_id
}

resource "aws_db_subnet_group" "main" {
  name       = local.name
  subnet_ids = aws_subnet.private[*].id
}

resource "aws_db_parameter_group" "main" {
  name   = "${local.name}-pg16"
  family = "postgres16"

  parameter {
    name  = "rds.force_ssl"
    value = "1"
  }
  parameter {
    name  = "log_min_duration_statement"
    value = "1000"
  }
  # Never log statement parameters: they can contain patient data.
  parameter {
    name  = "log_statement"
    value = "none"
  }
}

resource "aws_db_instance" "main" {
  identifier     = local.name
  engine         = "postgres"
  engine_version = "16"
  instance_class = var.db_instance_class

  allocated_storage     = var.db_allocated_storage
  max_allocated_storage = var.db_allocated_storage * 5
  storage_type          = "gp3"
  storage_encrypted     = true
  kms_key_id            = aws_kms_key.data.arn

  db_name  = "clinic"
  username = "clinic_admin"
  # RDS creates and rotates the master password in Secrets Manager.
  manage_master_user_password   = true
  master_user_secret_kms_key_id = aws_kms_key.data.arn

  db_subnet_group_name   = aws_db_subnet_group.main.name
  vpc_security_group_ids = [aws_security_group.db.id]
  parameter_group_name   = aws_db_parameter_group.main.name
  publicly_accessible    = false
  multi_az               = var.db_multi_az

  backup_retention_period   = var.db_backup_retention_days
  backup_window             = "00:00-01:00" # 03:00-04:00 Amman
  maintenance_window        = "fri:01:00-fri:02:00"
  copy_tags_to_snapshot     = true
  deletion_protection       = true
  skip_final_snapshot       = false
  final_snapshot_identifier = "${local.name}-final"

  auto_minor_version_upgrade      = true
  performance_insights_enabled    = true
  performance_insights_kms_key_id = aws_kms_key.data.arn
  enabled_cloudwatch_logs_exports = ["postgresql"]
}

# The API's own login role. The migrate task creates it in Postgres with this
# password and makes it a member of clinic_app (subject to Row-Level Security).
resource "random_password" "app_db" {
  length  = 32
  special = false
}

resource "aws_secretsmanager_secret" "app_db" {
  name       = "${local.name}/app-db"
  kms_key_id = aws_kms_key.data.arn
}

resource "aws_secretsmanager_secret_version" "app_db" {
  secret_id     = aws_secretsmanager_secret.app_db.id
  secret_string = jsonencode({ username = "clinic_api", password = random_password.app_db.result })
}

# Key that encrypts secrets the app stores in the database (each clinic's JoFotara
# Secret-Key). Never replace it: values encrypted with the old key become unreadable.
resource "random_bytes" "data_encryption" {
  length = 32
  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_secretsmanager_secret" "app_crypto" {
  name       = "${local.name}/app-crypto"
  kms_key_id = aws_kms_key.data.arn
}

resource "aws_secretsmanager_secret_version" "app_crypto" {
  secret_id     = aws_secretsmanager_secret.app_crypto.id
  secret_string = jsonencode({ DATA_ENCRYPTION_KEY = random_bytes.data_encryption.base64 })
}

# Provider credentials (SMS). Fill the values in the console; Terraform will not overwrite them.
resource "aws_secretsmanager_secret" "app_config" {
  name       = "${local.name}/app-config"
  kms_key_id = aws_kms_key.data.arn
}

resource "aws_secretsmanager_secret_version" "app_config" {
  secret_id = aws_secretsmanager_secret.app_config.id
  secret_string = jsonencode({
    TWILIO_ACCOUNT_SID = ""
    TWILIO_AUTH_TOKEN  = ""
    TWILIO_FROM        = ""
    SMS_HTTP_URL       = ""
    SMS_HTTP_API_KEY   = ""
    SMS_HTTP_SENDER    = ""
  })
  lifecycle {
    ignore_changes = [secret_string]
  }
}
