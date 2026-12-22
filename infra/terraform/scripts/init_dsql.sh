#!/usr/bin/env sh
# Admin-only Aurora DSQL schema bootstrap for one module stack.
#
# Runs the repository's existing scripts/init_dsql.py. Never run this as the
# runtime role (co_design_app) and never from application startup.
#
# Usage:
#   init_dsql.sh <dsql-endpoint> [--admin-user admin]
#
# The caller must be an IAM identity allowed DbConnectAdmin on the cluster.
set -eu

ENDPOINT="${1:-}"
ADMIN_USER="${2:-admin}"

if [ -z "${ENDPOINT}" ]; then
  echo "usage: $0 <dsql-endpoint> [admin-user]" >&2
  echo "hint: terraform output -raw dsql_endpoint" >&2
  exit 1
fi

REGION="${AWS_REGION:-${AWS_DEFAULT_REGION:-us-west-2}}"
RUNTIME_USER="${RUNTIME_USER:-co_design_app}"
APP_IAM_ROLE_ARN="${APP_IAM_ROLE_ARN:-}"

REPO_ROOT="$(CDPATH= cd -- "$(dirname "$0")/../../.." && pwd)"
cd "${REPO_ROOT}"

# Amazon Root CA 1 is what the DSQL connection verifies against. Keep it in
# $HOME rather than /tmp so a recycled CloudShell session does not lose it.
CERT="${DSQL_SSLROOTCERT:-$HOME/AmazonRootCA1.pem}"
if [ ! -f "${CERT}" ]; then
  echo "Fetching Amazon Root CA 1 to ${CERT}"
  curl -fsSL -o "${CERT}" https://www.amazontrust.com/repository/AmazonRootCA1.pem
fi

echo "Initialising schema on ${ENDPOINT} as ${ADMIN_USER}"
if [ -x "${REPO_ROOT}/.venv/bin/python" ]; then
  PYTHON="${REPO_ROOT}/.venv/bin/python"
else
  PYTHON="python3"
fi

DSQL_ENDPOINT="${ENDPOINT}" \
DSQL_SSLROOTCERT="${CERT}" \
AWS_REGION="${REGION}" \
  "${PYTHON}" scripts/init_dsql.py \
  --endpoint "${ENDPOINT}" \
  --region "${REGION}" \
  --admin-user "${ADMIN_USER}"

cat <<EOF

Schema applied. Fresh DSQL clusters also need a database role and an IAM
association before the runtime can connect. Run these as the admin (once per
module stack; skip CREATE ROLE if it already exists):

  CREATE ROLE ${RUNTIME_USER} WITH LOGIN;
  AWS IAM GRANT ${RUNTIME_USER} TO '${APP_IAM_ROLE_ARN:-<terraform output app_instance_role_arn>}';
  SELECT has_schema_privilege('${RUNTIME_USER}', 'public', 'USAGE');
  GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${RUNTIME_USER};

The public schema usage check should return true. Aurora DSQL does not
support granting privileges on the system-owned public schema directly.
The canonical table-grant output above is from scripts/init_dsql.py. The IAM
role must already exist: run the capacity-0 app-tier apply first, then map
"\$(terraform output -raw app_instance_role_arn)", then raise app_tier_capacity
to 1. Never run the application as admin.
EOF
