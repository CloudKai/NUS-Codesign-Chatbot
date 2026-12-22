#!/usr/bin/env sh
# Start (and optionally follow) a Knowledge Base ingestion job.
#
# Terraform never starts ingestion: a plan must not trigger a paid or
# externally visible job. This script is the explicit step after
# sync_course_materials.sh.
#
# Usage:
#   start_kb_ingestion.sh <knowledge-base-id> <data-source-id> [--wait]
#
# Requires: aws CLI, bedrock-agent permissions in the target account.
set -eu

KB_ID="${1:-}"
DS_ID="${2:-}"
WAIT="${3:-}"

if [ -z "${KB_ID}" ] || [ -z "${DS_ID}" ]; then
  echo "usage: $0 <knowledge-base-id> <data-source-id> [--wait]" >&2
  echo "hint: terraform output knowledge_base_id / knowledge_base_data_source_id" >&2
  exit 1
fi

REGION="${AWS_REGION:-${AWS_DEFAULT_REGION:-us-west-2}}"

JOB_ID="$(aws bedrock-agent start-ingestion-job \
  --region "${REGION}" \
  --knowledge-base-id "${KB_ID}" \
  --data-source-id "${DS_ID}" \
  --query 'ingestionJob.ingestionJobId' \
  --output text)"

echo "Started ingestion job ${JOB_ID}"

if [ "${WAIT}" != "--wait" ]; then
  echo "Follow with: aws bedrock-agent get-ingestion-job --region ${REGION} \\"
  echo "  --knowledge-base-id ${KB_ID} --data-source-id ${DS_ID} --ingestion-job-id ${JOB_ID}"
  exit 0
fi

while :; do
  STATUS="$(aws bedrock-agent get-ingestion-job \
    --region "${REGION}" \
    --knowledge-base-id "${KB_ID}" \
    --data-source-id "${DS_ID}" \
    --ingestion-job-id "${JOB_ID}" \
    --query 'ingestionJob.status' --output text)"
  echo "status: ${STATUS}"
  case "${STATUS}" in
    COMPLETE) exit 0 ;;
    FAILED|STOPPED)
      aws bedrock-agent get-ingestion-job \
        --region "${REGION}" \
        --knowledge-base-id "${KB_ID}" \
        --data-source-id "${DS_ID}" \
        --ingestion-job-id "${JOB_ID}" \
        --query 'ingestionJob.failureReasons'
      exit 1
      ;;
  esac
  sleep 15
done
