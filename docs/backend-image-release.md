# Backend image releases

This repository provides the backend release script and the Cloud Assistant
entry point. The server operator maintains the shared Compose configuration
and runtime environment for Annie.

Use the existing `annie-website` Compose project at `/root/annie-deploy`.
Keep the operator-managed `docker-compose.yml` and
`docker-compose.backend-image.yml` in that directory. Install
[`scripts/deploy-backend-image.sh`](../scripts/deploy-backend-image.sh) at
`/root/annie-deploy/scripts/deploy-backend-image.sh`. Keep the files, directory
and existing runtime environment under root ownership. Use a Compose version
that supports merge overrides with `!reset` and `up --wait`.

Run the release on ECS with the digest published by the backend build.

```bash
/root/annie-deploy/scripts/deploy-backend-image.sh \
  ghcr.io/deepumbrella/annie-backend@sha256:<64-hex-digit-digest>
```

The release pulls the backend image and checks the candidate's Prisma migration
history against the existing PostgreSQL database. It runs the image's Prisma
CLI in a one-off Compose container that inherits the backend's runtime
environment and network. The previous image must also pass this check before
the script replaces the running backend.

Compose updates the backend service, then the script verifies its image ID,
local and public API health, database-backed blog list and CORS for the two
frontend domains. Response bodies and Prisma diagnostics stay out of the
release log. The script retains the previous image locally, attempts to restore
it when replacement verification fails and leaves a pending journal if recovery
cannot complete. Keep the `.backend-deploy` journal and local rollback tag on
the host.

```bash
/root/annie-deploy/scripts/deploy-backend-image.sh --rollback
```

`migrate status` checks migration history. A schema change requires a separate
release plan that accounts for the database backup, compatibility with the
running image and recovery. A Docker image rollback restores application code.
Review new migration files and keep migrations and the Prisma CLI in the
published backend image.

For a Cloud Assistant release, install
[`scripts/cloud-assistant-backend-release.sh`](../scripts/cloud-assistant-backend-release.sh)
as the root-controlled executable `/usr/local/sbin/annie-backend-release`.
The dedicated, login-disabled `annie-backend-release` user should have only the
following sudo permission.

```sudoers
annie-backend-release ALL=(root) NOPASSWD: /usr/local/sbin/annie-backend-release
```

Use a dedicated saved Cloud Assistant command and limit the release role to that
command, the target ECS instance and the `annie-backend-release` user. The entry
point accepts just a `sha256:…` digest or `rollback`. Coordinate full-stack
deployments and schema changes with image releases because they share the
backend Compose service.

## GitHub Actions setup

Save a shell command in Cloud Assistant with the custom parameter `release`,
working directory `/` and user `annie-backend-release`. The workflow sets
a 30-minute command timeout to cover slow registry pulls and health checks.
It waits up to 32 minutes for the execution result. Before retrying a timeout,
verify the ECS execution, deployment lock, running version and journal. A
pending journal triggers recovery on the next deployment.

```bash
#!/bin/bash
set -euo pipefail
release=$(/usr/bin/sed -e '1,/^# release value$/d' -- "$0")
if [[ "$release" != rollback && ! "$release" =~ ^sha256:[a-f0-9]{64}$ ]]; then
    exit 2
fi
exec /usr/bin/sudo -n -- /usr/local/sbin/annie-backend-release "$release"
exit 1
# release value
{{release}}
```

Use the GitHub OIDC issuer `https://token.actions.githubusercontent.com` and
audience `sts.aliyuncs.com`. Give the backend its own RAM role. Match the
repository's OIDC subject for the `production` environment exactly. For the
default legacy subject it is `repo:DeepUmbrella/annie-backend:environment:production`.
Restrict `ecs:InvokeCommand` to the saved command ARN and target instance ARN,
with `ecs:CommandRunAs` equal to `annie-backend-release`. Scope
`ecs:DescribeInvocationResults` to the same resources.

In `annie-backend`, restrict the GitHub `production` environment to the `main`
branch and set these environment variables.

| Variable | Value |
| --- | --- |
| `ALIYUN_ECS_REGION_ID` | ECS region ID |
| `ALIYUN_ECS_INSTANCE_ID` | Target ECS instance ID |
| `ALIYUN_BACKEND_COMMAND_ID` | Saved Cloud Assistant command ID |
| `ALIYUN_OIDC_PROVIDER_ARN` | GitHub OIDC provider ARN |
| `ALIYUN_BACKEND_ROLE_ARN` | Backend release role ARN |

A push or merge to `main` verifies the backend, publishes its image and
automatically calls **Deploy backend to ECS** with the exact digest. Pull
requests only verify. Running **Backend CI and image** manually builds and
publishes without deploying. Automatic deployments check the current main
commit after acquiring the production lock and skip stale builds.
Set the repository Actions variable `AUTO_DEPLOY_DISABLED` to `true` to pause
future automatic deployments. Remove it to resume on the next push.

On `main`, manually run **Deploy backend to ECS** with `preflight` for a
Cloud Assistant dry run, an image digest for a chosen release, or `rollback`
to restore the saved image. Use the invocation ID in the summary to check
Cloud Assistant before retrying a timeout. Schema changes still require a
separate migration plan.
