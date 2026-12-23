# Terraform: one stack per course module

This directory is the infrastructure-as-code path for deploying the co-design
chatbot into an AWS account. It is the Terraform equivalent of
[`infra/aws/app-tier.yaml`](../aws/app-tier.yaml) and
[`infra/aws/edge-monitoring.yaml`](../aws/edge-monitoring.yaml), extended so a
**second course** is a new tfvars file rather than a copy of the templates. The
course changes materials and module metadata; the reviewed app image, AgentCore
runtime code, coaching tools and stage prompts stay shared.

CloudFormation remains in `infra/aws/` for the existing account. Do not run
both against the same resources: pick one owner per stack.

## Why a stack per module

Every resource is named `<project>-<module_key>-...`, and every content path is
namespaced by the module:

| Concern | Namespacing |
| --- | --- |
| Buckets | `<project>-<module>-uploads`, `-course`, `-bundle` |
| Course materials | `s3://<course-bucket>/course/<module_key>/` |
| Knowledge Base | MANAGED connector by default; optional S3 Vectors index per module |
| ECR | shared reviewed app image, or optional `<project>-<module>-chatbot` repository |
| DSQL | its own cluster (serverless, no idle instance cost) |
| Cognito | its own user pool + app client (students do not cross modules) |
| CloudFront | its own distribution and origin Elastic IP |
| Secrets | `<project>-<module>-runtime` (`env_file` + `streamlit_secrets`) |
| State | one key per module in one state bucket |

Because materials, retrieval and auth are separated, module B can never return
module A's PDFs, and a student's identity/PIN in one module cannot reach the
other.

## Layout

```text
infra/terraform/
  versions.tf providers.tf      terraform/provider requirements, S3 backend stanza
  variables.tf locals.tf        all inputs, naming, runtime env, bundle hash
  main.tf outputs.tf            module wiring, preconditions, handoff output
  modules/
    network/                    optional small public VPC
    storage/                    uploads, course, bundle buckets (TLS-only)
    ecr/                        ARM64 repository
    database/                   Aurora DSQL cluster
    auth/                       Cognito user pool, domain, app client
    knowledge_base/             Bedrock KB on MANAGED S3 connector or VECTOR index
    agentcore_runtime/          AgentCore runtime, role and DEFAULT endpoint
    secrets/                    runtime secret (env_file + streamlit_secrets)
    origin/                     Elastic IP + CloudFront-only security group
    edge/                       CloudFront, cache policies, alarm, dashboard
    app_tier/                   ASG, launch template, IAM, alarms, budget
  envs/                         per-module tfvars examples
  scripts/                      the manual steps Terraform must not do
```

Each module is a single `main.tf` with sections. Root files use the usual
Terraform split.

## What Terraform does *not* do

These stay explicit because they are paid, irreversible, or content decisions:

| Step | Command |
| --- | --- |
| Build and push the image | `docker buildx build --platform linux/arm64 -t <app_image_uri> --push .` |
| Upload module materials + sidecars | `scripts/sync_course_materials.sh <module> <dir>` |
| Create the DB schema and map the runtime role | `scripts/init_dsql.sh <dsql-endpoint>` (admin, once; run its printed CREATE ROLE / AWS IAM GRANT / GRANTs) |
| Ingest the Knowledge Base | `scripts/start_kb_ingestion.sh <kb-id> <ds-id> [--wait]` |
| Package the runtime | `scripts/package_agentcore_runtime.sh --upload` |
| Stage definitions, tools, prompts | `backend/learning/stages.py`, `backend/prompts/`, `agentcore_runtime/` |

A `terraform plan` never starts an ingestion job, builds an image, or calls a
model.

## Two deployment modes

1. **Second course in the same account (recommended for materials-only parity).**
   Reuse the reviewed app image and the existing AgentCore runtime ARN. Terraform
   creates isolated uploads/course/bundle buckets, a DSQL cluster, Cognito pool,
   Knowledge Base and CloudFront distribution, while the application code,
   Compose bundle, models, guardrail and coaching tools/prompts stay identical.
   Only `course_materials_prefix = course/<module_key>/` and therefore the
   Knowledge Base content change.
2. **New account or no shared artifacts.** Also create ECR and the AgentCore
   runtime, then push the ARM64 image and package/upload the runtime before the
   app-tier apply.

The example [`envs/module2.tfvars.example`](envs/module2.tfvars.example) uses
mode 1. Switch `create_ecr`/`create_agentcore_runtime` to `true`, leave the
existing-artifact ARNs blank, and follow the packaging steps below for mode 2.

### Two active courses in the existing AWS account

Keep the existing CDE2300 deployment and its current CloudFormation resources
in service. Deploy the second course with its own Terraform state key and
resource names using mode 1. Both student URLs are independently available.

```mermaid
flowchart TB
  subgraph AWS[Same AWS account]
    direction TB
    CF1[CloudFront · CDE2300] --> A1[Existing app tier · CDE2300]
    CF2[CloudFront · second course] --> A2[Terraform app tier · second course]
    A1 --> D1[DSQL · CDE2300]
    A2 --> D2[DSQL · second course]
    A1 --> S1[S3 uploads and materials · CDE2300]
    A2 --> S2[S3 uploads and materials · second course]
    A1 --> K1[Knowledge Base · CDE2300]
    A2 --> K2[Knowledge Base · second course]
    A1 --> C1[Cognito · CDE2300]
    A2 --> C2[Cognito · second course]
    ECR[Shared immutable ARM64 image] -.-> A1
    ECR -.-> A2
    A1 --> R[Shared AgentCore runtime and Bedrock models]
    A2 --> R
  end
```

| Share | Keep separate |
| --- | --- |
| AWS account, app region, VPC and public subnets | App instances, origin IPs and security groups |
| One ECR repository and reviewed image tag | CloudFront distributions, course URLs and Cognito pools |
| AgentCore runtime version, model profiles, guardrail | DSQL clusters, app IAM roles and runtime secrets |
| One account-wide budget alert and cost reporting | S3 student uploads, course buckets, Knowledge Bases and state keys |
| Common code, prompts and release process | App logs, readiness metrics and generation controls |

The app retrieves course evidence using its own Knowledge Base ID and passes
the selected evidence to AgentCore. Terraform adds the module name to the app's
session-generation salt, so identical owner and notebook identifiers in two
modules cannot select the same affinity session. Custom CloudWatch namespaces
are module-specific, so readiness and error metrics from one app cannot mask
the other app's health. Each state owns only the resources it creates.

The app also receives `CO_DESIGN_MODULE_KEY` and `CO_DESIGN_MODULE_TITLE`
from its Terraform variables. The module-aware release uses these values for
the student and lecturer interface, sends the course label with every AgentCore
invoke, and preserves the original CDE2300 defaults for older callers. Only
CDE2300 uses its lecture-specific starter templates and week references; other
modules begin with generic design tools until their own curriculum is configured.
Sharing the AgentCore runtime also shares its configured model profiles and
guardrail. A new runtime version automatically advances its DEFAULT endpoint;
pin a production endpoint before a trial update when existing courses must
retain their current runtime version. Coordinate generation-salt updates with
runtime releases for both app tiers.

Use `create_ecr = false`, `create_agentcore_runtime = false`,
`create_network = false`, and `create_account_budget = false` for the second
course once those shared resources and the account budget exist. Publish an
immutable image to ECR if the current production image is only cached on EC2.
Keep both app tiers at capacity one and `schedule_enabled = false` for
continuous access. The account-wide model quota and budget are shared across
the courses; size each app's generation concurrency for the combined workload.
An AWS Budget sends alerts, and does not stop model generation. A hard shared
generation allowance requires the multi-host admission adapter described in
[Generation admission](../../docs/GENERATION_ADMISSION.md).

For daily access from 08:00 to 02:00 Singapore time, publish the shared
`assets/course_availability.js` CloudFront Function and pass its ARN as
`availability_function_arn`. Set `schedule_enabled = true`,
`schedule_start_cron = "55 23 * * *"`, and
`schedule_stop_cron = "5 18 * * *"` (UTC). The five-minute lead and drain
windows let the instance become ready and existing requests finish after the
edge closes. The scheduled group uses the desired-capacity metric so planned
zero capacity does not trigger its instance and readiness alarms. Apply
configuration changes during the opening window to avoid a capacity-one
Terraform apply starting the closed group early. The shared function serves
the opening-hours page directly from CloudFront. An existing manually hosted
course requires a stable Elastic IP and its own scoped EC2 start/stop schedules.
At 31 days, both schedules use about 1,126 hours; the 750-hour shared promotion
leaves about 376 paid compute hours. Elastic IP and storage charges continue.

This layout retains two small app tiers because each runs its own identity,
retrieval and database configuration. A future shared compute tier could host
two isolated app deployments on one larger instance, but would require
per-workload IAM credentials, independent volumes and routing, capacity
validation, and changes to the existing production origin. Evaluate that only
if measured EC2 savings justify sharing the availability and failure domain.

Before accepting students in the second course, confirm that both public
health checks succeed, the new database starts empty, each course returns its
own materials, authentication and uploads are isolated, and the new app can
be restarted independently. No import or migration of CDE2300 is necessary.

### Compose bundle and defaults

`compose.prod.yaml` keeps its fixed production defaults for the existing
CloudFormation path. Terraform additionally bundles
[`assets/compose.module.override.yaml`](assets/compose.module.override.yaml) and
[`scripts/deploy_ecr.sh`](../../scripts/deploy_ecr.sh) starts Compose with the
override only when it exists beside the bundle. The override reads the
per-module `.env` (course prefix, KB type, region, model/session settings and
coach limits); `PUBLIC_ORIGIN` and the shared production/provider contract stay
in `compose.prod.yaml`. No Terraform-only value can alter the CloudFormation
bundle.

## First apply (same account, shared artifacts)

From `infra/terraform`:

If you authenticate using `aws login`, run Terraform and long DSQL bootstrap
commands through `python3 scripts/with_aws_login.py COMMAND ...`. The bridge
uses an isolated temporary AWS configuration and the CLI's renewable
`credential_process`; it writes no access tokens to disk. This is needed
when the installed Terraform AWS SDK cannot use the login profile directly.
For example, `python3 scripts/with_aws_login.py terraform output -raw module_key`.
Keep the CLI login session active throughout the deployment.

```sh
terraform init \
  -backend-config="bucket=<state-bucket>" \
  -backend-config="key=codesign/<module_key>/terraform.tfstate" \
  -backend-config="region=us-west-2" \
  -backend-config="encrypt=true" \
  -backend-config="use_lockfile=true"

cp envs/module2.tfvars.example envs/<module_key>.tfvars   # then edit
terraform apply -var-file=envs/<module_key>.tfvars
```

Use Terraform 1.10 or later for the S3 lockfile backend option. Before applying
an existing state, check `terraform output -raw module_key` matches the
configuration. Confirm the plan owns only the intended course resources.

Phase 1 creates the module's storage, DSQL cluster, Cognito pool, Knowledge Base,
CloudFront edge policies and, in shared mode, points at the existing image and
runtime. Keep `deploy_app_tier = false` and `create_agentcore_runtime = false`
(the example already does).

### Materials, sidecars and retrieval

```sh
./scripts/sync_course_materials.sh <module_key> ../../lecture_notes/<module>
```

The script uses the Terraform state's `course_materials_prefix` (falling back
to `course/<module_key>/` only without state), rejects a mismatched state
module, and uses the approved `lectureNotes/`/`readings/` uploader. It never
deletes course objects. It then runs
[`scripts/sync_course_kb_metadata.py`](../../scripts/sync_course_kb_metadata.py)
with `--confirm`. That generates the canonical `course_material_id`
`*.metadata.json` sidecars before ingestion. A sidecar failure stops the sync
instead of leaving `required` metadata filters unable to ground citations.

Then start ingestion and wait for `COMPLETE`:

```sh
./scripts/start_kb_ingestion.sh \
  "$(terraform output -raw knowledge_base_id)" \
  "$(terraform output -raw knowledge_base_data_source_id)" --wait
```

`MANAGED` is the default Knowledge Base type, matching the current CDE2300
course connector; `VECTOR` remains an explicit option for a new S3 Vectors
index. The application still ships the CDE2300 stage prompts, tools and
coaching behavior unchanged. A second course changes materials and module
metadata, not the coaching code.

The MANAGED S3 connector explicitly sends the service defaults
(`maxFileSizeInMegaBytes = "500"`, `aclEnabled = false`, image extraction
`ENABLED`) in the normalized JSON order. A narrow `ignore_changes` keeps only
the service-normalized `connector_parameters` string out of update diffs.
Changing the connector scope (course bucket or inclusion prefix) therefore
needs an explicit reviewed migration: update the config, temporarily remove or
adjust that ignore if required, review the data-source update/replacement, then
re-sync and re-ingest the module materials.

### First role-only app-tier apply and DSQL runtime mapping

Fresh Aurora DSQL clusters need a database role, an IAM association and table
grants. The app IAM role does not exist until the app-tier module is created.
Use a capacity-0 apply first:

```sh
terraform apply -var-file=envs/<module_key>.tfvars \
  -var 'deploy_app_tier=true' \
  -var 'app_tier_capacity=0'
```

This creates the instance role and launch template without starting an
instance. It needs a resolved origin and image URI; `compose_sha256` may be
empty until the real start. Then:

```sh
APP_IAM_ROLE_ARN="$(terraform output -raw app_instance_role_arn)" \
  ./scripts/init_dsql.sh "$(terraform output -raw dsql_endpoint)"
```

Run the SQL printed by the script as the DSQL admin, including the fresh-cluster
role and IAM association (not just table grants):

```sql
CREATE ROLE co_design_app WITH LOGIN;
AWS IAM GRANT co_design_app TO '<app_instance_role_arn>';
SELECT has_schema_privilege('co_design_app', 'public', 'USAGE');
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO co_design_app;
```

The schema usage check should return `true`. Aurora DSQL rejects direct
privilege grants on the system-owned `public` schema. The table grants are
still required.

The canonical table-grant line is also printed by
[`scripts/init_dsql.py`](../../scripts/init_dsql.py). `DSQL_ENDPOINT`,
`DSQL_USER`, `DSQL_DATABASE` and `DSQL_SSLROOTCERT` are written to the runtime
`.env`; the app never runs DDL.

### Start the app tier

After the image tag, materials, sidecars and ingestion are ready:

```sh
terraform apply -var-file=envs/<module_key>.tfvars \
  -var 'deploy_app_tier=true' \
  -var 'app_tier_capacity=1' \
  -var 'app_image_uri=<shared-or-module ECR URI:immutable-tag>' \
  -var 'compose_sha256=<sha256 of docker-compose-linux-aarch64>'
```

The launch template pulls the reviewed image and the content-addressed Compose
bundle. The readiness cron executes `python` inside the app container through
`docker compose ... exec -T app`; it does not assume the host can reach the
container's bound port. `cronie` is installed and `crond` is enabled.

## First apply (new account, new artifacts)

Use the same sequence with these differences:

1. Phase 1: `create_ecr = true`, `create_agentcore_runtime = false`.
2. Package and upload the runtime after the bundle bucket exists:

   ```sh
   ARTIFACT_BUCKET="$(terraform output -raw bundle_bucket)" \
   ARTIFACT_PREFIX="agentcore/<module_key>/" \
     ./scripts/package_agentcore_runtime.sh --upload
   terraform apply -var-file=envs/<module_key>.tfvars \
     -var 'create_agentcore_runtime=true'
   ```

   `create_agentcore_runtime = true` requires an explicit release-approved
   `bedrock_invoke_model_arns` list. Include the Fast Chat and Deep Review
   inference-profile ARNs and each destination foundation-model ARN. Do not
   derive these from `global.anthropic.*` ids: those are profile ids, not
   foundation-model ARNs. The shared-runtime mode does not need this list.

3. Push the ARM64 image to `terraform output -raw ecr_repository_url`.
4. Continue with sidecars/ingestion and the capacity-0 role-only apply.

## Second module later

1. Copy `envs/module2.tfvars.example` to `envs/<module_key>.tfvars`, change
   `module_key`, `module_title`, `alert_email`, `cognito_domain_prefix` and the
   existing image/runtime ARNs.
2. Use a new state key: `codesign/<module_key>/terraform.tfstate`.
3. Run the same phases. Nothing is shared except the app image, AgentCore
   runtime, VPC (optional), guardrail and state bucket; DSQL, Cognito, buckets,
   Knowledge Base, course prefix and CloudFront are isolated.

If a module deliberately shares a course bucket, set `create_storage = false`
and pass `course_bucket_name`; the Knowledge Base and IAM still scope to
`course/<module_key>/`.

## Adding content to an existing module

| New thing | Where it goes | Infrastructure impact |
| --- | --- | --- |
| Materials (PDFs, readings) | `s3://<course-bucket>/course/<module>/...` + re-ingest | none; reuse the KB data source |
| A new module's stage set | `backend/learning/stages.py` (code) | none; stages are not infra |
| A new coach tool or function | `backend/`, `agentcore_runtime/` (code) | runtime republish + bump `agentcore_session_generation` |
| More models or a different guardrail | `agentcore_model_id`, `deep_review_model_id`, `guardrail_id` | IAM model ARNs, secret, instance refresh |
| A second class section | new `module_key` | full stack as above |

## Runtime configuration

The host writes `/opt/co-design/.env` from the runtime secret:
`env_file` (a `KEY=value` block) and `streamlit_secrets` (the Cognito `[auth]`
table). Terraform composes `env_file` from production defaults in
`locals.tf` plus `runtime_env`; values in `runtime_secret_env` also land in
Terraform state, so prefer an out-of-band
`aws secretsmanager put-secret-value` for anything genuinely secret.

`COURSE_MATERIAL_SYNC_ENABLED` is derived: it is `true` only when a Knowledge
Base exists, because `backend/settings.py` fails closed on a KB id without a
course bucket, or a course sync without a KB. The env also carries
`DSQL_ENDPOINT`; the Compose override reads the module prefix, KB type, region,
models/session generation and coach limits, while `compose.prod.yaml` keeps the
shared `PUBLIC_ORIGIN` and production defaults.

## Safety invariants preserved

- `MaxSize` is at most 1 (capacity 0 is the role-only bootstrap). Rate limits
  and the generation admission ledger are process-local; a second instance
  doubles every limit.
- The instance role is least privilege: ECR pull on one repo, `dsql:DbConnect`
  on one cluster, uploads under `users/*`, course read under the module prefix,
  `bedrock:Retrieve` only (never `RetrieveAndGenerate`),
  `InvokeAgentRuntime` on one runtime, one secret, one log group,
  `PutMetricData` only in the app namespace, `SetInstanceHealth` on its own
  group.
- No SSH. Ingress is TCP 80 from the CloudFront origin-facing prefix list.
- Buckets block public access and deny non-TLS access; ECR tags are immutable.
- Nothing sensitive is baked into the image; the secret is fetched at boot.

## Cost notes

- DSQL bills database activity and storage; there is no provisioned idle
  database compute instance.
- `MANAGED` matches the current CDE2300 course connector. `VECTOR` on S3 Vectors
  remains explicit for a new index and avoids OpenSearch Serverless' per-hour
  OCU floor; choose it deliberately.
- One `t4g.small` instance runs continuously unless `schedule_enabled = true`.
- The optional monthly AWS Budget measures account-wide spend. Enable
  `create_account_budget` in only one stack and use `monthly_budget_usd` for the
  combined account budget. Monitor module tags alongside shared model usage.

## Validation

```sh
terraform fmt -check -recursive
terraform init -backend=false
terraform validate
terraform test -filter=tests/module2.tftest.hcl
```

`terraform test` uses mocked AWS providers and covers the module2 shared-artifact
inputs without credentials or an AWS call. `terraform plan` with a real account
still needs resolved inputs (VPC, subnets). No apply has been run for this module
yet; treat the first apply as a rehearsal in a non-student account.
