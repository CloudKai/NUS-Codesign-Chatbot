#!/usr/bin/env sh
# Package agentcore_runtime/ and upload it for the AgentCore runtime module.
#
# The AgentCore runtime does not install dependencies from its manifest, so the
# zip must contain Linux ARM64 Python site-packages vendored next to main.py at
# the zip root. This script builds that layout with the official Python image
# (no AWS call until the upload at the end).
#
# Usage:
#   package_agentcore_runtime.sh [--upload]
#
# Environment:
#   PYTHON_IMAGE  default python:3.14-slim
#   ARTIFACT_BUCKET  bundle bucket (terraform output bundle_bucket)
#   ARTIFACT_PREFIX  default agentcore/<module_key>/ (terraform output: see
#                    var.agentcore_artifact_prefix)
set -eu

UPLOAD="${1:-}"

REPO_ROOT="$(CDPATH= cd -- "$(dirname "$0")/../../.." && pwd)"
RUNTIME_DIR="${REPO_ROOT}/agentcore_runtime"
BUILD_DIR="${REPO_ROOT}/infra/terraform/.terraform/agentcore-build"
PYTHON_IMAGE="${PYTHON_IMAGE:-python:3.14-slim}"

if [ ! -f "${RUNTIME_DIR}/main.py" ]; then
  echo "agentcore_runtime/main.py not found" >&2
  exit 1
fi

rm -rf "${BUILD_DIR}"
mkdir -p "${BUILD_DIR}/pkg"

echo "Vendoring ${RUNTIME_DIR}/requirements.txt for linux/arm64"
docker run --rm --platform linux/arm64 \
  -v "${RUNTIME_DIR}:/src:ro" \
  -v "${BUILD_DIR}/pkg:/out" \
  "${PYTHON_IMAGE}" \
  sh -c "pip install --no-cache-dir --target /out -r /src/requirements.txt"

echo "Assembling zip root"
cp -R "${RUNTIME_DIR}/." "${BUILD_DIR}/pkg/"
# Byte-compiled caches and local secrets must never ship in a runtime artifact.
find "${BUILD_DIR}/pkg" -name '__pycache__' -type d -prune -exec rm -rf {} +
find "${BUILD_DIR}/pkg" -name '*.pyc' -delete
rm -f "${BUILD_DIR}/pkg/.env" "${BUILD_DIR}/pkg/secrets.toml"

ZIP="${BUILD_DIR}/agentcore_runtime.zip"
(cd "${BUILD_DIR}/pkg" && zip -qr "${ZIP}" .)

echo "Artifact: ${ZIP}"
if [ "${UPLOAD}" != "--upload" ]; then
  echo "Re-run with --upload and ARTIFACT_BUCKET/ARTIFACT_PREFIX set to publish."
  exit 0
fi

: "${ARTIFACT_BUCKET:?ARTIFACT_BUCKET is required with --upload}"
: "${ARTIFACT_PREFIX:?ARTIFACT_PREFIX is required with --upload}"

aws s3 cp "${ZIP}" "s3://${ARTIFACT_BUCKET}/${ARTIFACT_PREFIX}agentcore_runtime.zip"
echo
echo "Now apply with create_agentcore_runtime = true, then bump"
echo "agentcore_session_generation so warm sessions cannot reuse old code."
