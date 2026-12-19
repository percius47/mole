#!/usr/bin/env bash
# Deploy Mole to AWS EC2 via CloudFormation.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
STACK_NAME="${STACK_NAME:-mole-prod}"
TEMPLATE="${ROOT}/deploy/aws/cloudformation-ec2.yaml"
REGION="${AWS_REGION:-${AWS_DEFAULT_REGION:-us-east-1}}"

if [[ -z "${MOLE_API_KEY:-}" ]]; then
  echo "Set MOLE_API_KEY to a strong bearer token before deploying." >&2
  exit 1
fi

if [[ -z "${KEY_NAME:-}" ]]; then
  echo "Set KEY_NAME to an existing EC2 key pair name." >&2
  exit 1
fi

INSTANCE_TYPE="${INSTANCE_TYPE:-t3.small}"
RETENTION_DAYS="${MOLE_RETENTION_DAYS:-14}"
MOLE_IMAGE="${MOLE_IMAGE:-ghcr.io/percius47/mole:latest}"

echo "Deploying stack ${STACK_NAME} in ${REGION}..."
aws cloudformation deploy \
  --region "${REGION}" \
  --template-file "${TEMPLATE}" \
  --stack-name "${STACK_NAME}" \
  --capabilities CAPABILITY_NAMED_IAM \
  --parameter-overrides \
    "KeyName=${KEY_NAME}" \
    "ApiKey=${MOLE_API_KEY}" \
    "InstanceType=${INSTANCE_TYPE}" \
    "RetentionDays=${RETENTION_DAYS}" \
    "MoleImage=${MOLE_IMAGE}"

echo
echo "Stack outputs:"
aws cloudformation describe-stacks \
  --region "${REGION}" \
  --stack-name "${STACK_NAME}" \
  --query 'Stacks[0].Outputs' \
  --output table

HEALTHZ="$(aws cloudformation describe-stacks \
  --region "${REGION}" \
  --stack-name "${STACK_NAME}" \
  --query "Stacks[0].Outputs[?OutputKey=='HealthzUrl'].OutputValue" \
  --output text)"

echo
echo "Verify: curl -fsS '${HEALTHZ}'"
echo "Point apps with:"
echo "  OTEL_EXPORTER_OTLP_ENDPOINT=<OtlpEndpoint>"
echo "  OTEL_EXPORTER_OTLP_HEADERS=\"Authorization=Bearer \${MOLE_API_KEY}\""
echo "  MOLE_ENVIRONMENT=prod|staging|dev"
