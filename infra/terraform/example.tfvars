# Copy to prod.tfvars (git-ignored) and fill in.
project         = "clinic"
environment     = "prod"
region          = "me-central-1"
certificate_arn = "arn:aws:acm:me-central-1:123456789012:certificate/xxxxxxxx"
alarm_email     = "you@example.com"

# Pilot sizing. Raise db_multi_az and api_desired_count as clinics join.
db_instance_class = "db.t4g.small"
db_multi_az       = false
api_desired_count = 2
sms_driver        = "console"

# JoFotara has no test environment: true only for the production stack, never staging.
jofotara_allow_live = false
