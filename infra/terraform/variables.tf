variable "project" {
  type    = string
  default = "clinic"
}

variable "environment" {
  type    = string
  default = "prod"
}

variable "region" {
  description = "AWS region. AWS has no region in Jordan; confirm with a lawyer that hosting patient data here is allowed under the PDPL before going live."
  type        = string
  default     = "me-central-1"
}

variable "certificate_arn" {
  description = "ACM certificate ARN for your domain (must be in the same region). HTTPS is mandatory for patient data."
  type        = string
}

variable "api_image_tag" {
  description = "Image tag to deploy for the API/worker (usually the git SHA)."
  type        = string
  default     = "latest"
}

variable "web_image_tag" {
  type    = string
  default = "latest"
}

variable "vpc_cidr" {
  type    = string
  default = "10.20.0.0/16"
}

variable "db_instance_class" {
  type    = string
  default = "db.t4g.small"
}

variable "db_allocated_storage" {
  type    = number
  default = 20
}

variable "db_multi_az" {
  description = "Standby database in a second AZ. Roughly doubles DB cost; turn on once several clinics depend on the system."
  type        = bool
  default     = false
}

variable "db_backup_retention_days" {
  type    = number
  default = 14
}

variable "api_desired_count" {
  type    = number
  default = 2
}

variable "sms_driver" {
  description = "console (log only), twilio, or http. Provider credentials go in the app-config secret."
  type        = string
  default     = "console"
}

variable "alarm_email" {
  description = "Email that receives CloudWatch alarms. Confirm the subscription email AWS sends."
  type        = string
}

variable "jofotara_allow_live" {
  description = "Send e-invoices to the real JoFotara. JoFotara has no test environment: true only for the production stack, never staging."
  type        = bool
  default     = false
}
