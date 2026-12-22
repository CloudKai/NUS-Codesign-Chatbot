#!/usr/bin/env sh
# Upload one module's lecture notes and readings to its course-content prefix.
#
# The Knowledge Base indexes course/<module_key>/ only, so a file placed here is
# the only way it can ever be retrieved as course evidence for this module.
#
# Usage:
#   sync_course_materials.sh <module_key> <source-dir>
#
# Requires: aws CLI, credentials for the target account, terraform state access
# (run from infra/terraform, or export COURSE_BUCKET / COURSE_PREFIX). The
# uploader uses the approved lectureNotes/readings filter and never deletes.
set -eu

REPO_ROOT="${REPO_ROOT:-$(CDPATH= cd -- "$(dirname "$0")/../../.." && pwd)}"
PYTHON="${PYTHON:-$REPO_ROOT/.venv/bin/python}"
if [ ! -x "$PYTHON" ]; then
  PYTHON="python3"
fi

MODULE_KEY="${1:-}"
SOURCE_DIR="${2:-}"
DELETE_FLAG="${3:-}"
if [ "${DELETE_FLAG}" = "--delete" ]; then
  echo "refusing --delete: remove course objects explicitly and re-run; the filtered uploader never deletes" >&2
  exit 2
fi

if [ -z "${MODULE_KEY}" ] || [ -z "${SOURCE_DIR}" ]; then
  echo "usage: $0 <module_key> <source-dir> [--delete]" >&2
  exit 1
fi
if [ ! -d "${SOURCE_DIR}" ]; then
  echo "source directory not found: ${SOURCE_DIR}" >&2
  exit 1
fi
SOURCE_DIR_ABS="$(CDPATH= cd -- "${SOURCE_DIR}" && pwd)"

STATE_MODULE="$(terraform output -raw module_key 2>/dev/null || true)"
STATE_PREFIX="$(terraform output -raw course_materials_prefix 2>/dev/null || true)"
if [ -n "${STATE_MODULE}" ] && [ "${STATE_MODULE}" != "${MODULE_KEY}" ]; then
  echo "module mismatch: state owns ${STATE_MODULE}, requested ${MODULE_KEY}" >&2
  exit 2
fi
COURSE_BUCKET="${COURSE_BUCKET:-$(terraform output -raw course_bucket 2>/dev/null || true)}"
if [ -n "${STATE_PREFIX}" ]; then
  COURSE_PREFIX="${STATE_PREFIX}"
else
  COURSE_PREFIX="${COURSE_PREFIX:-course/${MODULE_KEY}/}"
fi

if [ -z "${COURSE_BUCKET}" ]; then
  echo "COURSE_BUCKET is empty: run from infra/terraform or export COURSE_BUCKET." >&2
  exit 1
fi

case "${COURSE_PREFIX}" in
  users/*)
    echo "refusing to write course materials into the users/ namespace" >&2
    exit 1
    ;;
esac

echo "Syncing ${SOURCE_DIR_ABS} -> s3://${COURSE_BUCKET}/${COURSE_PREFIX}"

PYTHONPATH="$REPO_ROOT" \
LECTURE_NOTES_DIR="$SOURCE_DIR_ABS" \
COURSE_MATERIALS_PREFIX="$COURSE_PREFIX" \
COURSE_MATERIALS_BUCKET="$COURSE_BUCKET" \
AWS_REGION="${AWS_REGION:-${AWS_DEFAULT_REGION:-us-west-2}}" \
"$PYTHON" "$REPO_ROOT/scripts/sync_course_materials.py" --confirm

echo
echo "Generating canonical course_material_id sidecars for ${COURSE_PREFIX}"
PYTHONPATH="$REPO_ROOT" \
LECTURE_NOTES_DIR="$SOURCE_DIR_ABS" \
COURSE_MATERIALS_PREFIX="$COURSE_PREFIX" \
COURSE_MATERIALS_BUCKET="$COURSE_BUCKET" \
AWS_REGION="${AWS_REGION:-${AWS_DEFAULT_REGION:-us-west-2}}" \
"$PYTHON" "$REPO_ROOT/scripts/sync_course_kb_metadata.py" --confirm

echo
echo "Sidecars uploaded before ingestion. Next: start Knowledge Base ingestion"
echo "  scripts/start_kb_ingestion.sh <knowledge-base-id> <data-source-id>"
