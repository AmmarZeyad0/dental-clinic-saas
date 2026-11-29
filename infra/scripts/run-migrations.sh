#!/usr/bin/env bash
# Runs the one-off migrate task on ECS and fails if it fails.
# Run from infra/terraform after `terraform init`.
set -euo pipefail

out() { terraform output -raw "$1"; }
CLUSTER=$(out ecs_cluster)
TASK_DEF=$(out migrate_task_definition)
SUBNETS=$(terraform output -json private_subnet_ids | jq -r 'join(",")')
SG=$(out app_security_group_id)

echo "Starting migrations on $CLUSTER ($TASK_DEF)"
TASK_ARN=$(aws ecs run-task \
  --cluster "$CLUSTER" \
  --task-definition "$TASK_DEF" \
  --launch-type FARGATE \
  --network-configuration "awsvpcConfiguration={subnets=[$SUBNETS],securityGroups=[$SG],assignPublicIp=DISABLED}" \
  --query 'tasks[0].taskArn' --output text)

echo "Waiting for $TASK_ARN"
aws ecs wait tasks-stopped --cluster "$CLUSTER" --tasks "$TASK_ARN"

EXIT_CODE=$(aws ecs describe-tasks --cluster "$CLUSTER" --tasks "$TASK_ARN" \
  --query 'tasks[0].containers[0].exitCode' --output text)
if [ "$EXIT_CODE" != "0" ]; then
  echo "Migrations failed (exit code $EXIT_CODE). Check the /ecs/<project>-<env>/migrate log group." >&2
  exit 1
fi
echo "Migrations finished"
