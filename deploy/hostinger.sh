#!/usr/bin/env bash
set -euo pipefail

fail() { printf '%s\n' "$*" >&2; exit 1; }
mode="${1:-}"
deploy_path="${2:-}"
project="${3:-}"

[[ "$mode" == '--check' || "$mode" == '--deploy' ]] || fail 'Use --check or --deploy, followed by deployment path and Compose project.'
# This directory is mirrored with rsync --delete. Never accept system roots,
# shell syntax, traversal or symlinks to a different target.
[[ "$deploy_path" =~ ^/(opt|srv|var/www|home/[A-Za-z0-9_-]+)/[A-Za-z0-9_-][A-Za-z0-9_./-]*$ ]] || fail 'Use a dedicated absolute project path, e.g. /opt/otto-checkout-tool.'
[[ "$deploy_path" != *'/../'* && "$deploy_path" != */.. && "$deploy_path" != *'/./'* && "$deploy_path" != */. && "$deploy_path" != */ ]] || fail 'Deployment path must be canonical.'
[[ "$project" =~ ^[a-z0-9][a-z0-9_-]*$ ]] || fail 'Invalid Compose project name.'
command -v realpath >/dev/null || fail 'realpath is required on the VPS.'
[[ "$(realpath -m -- "$deploy_path")" == "$deploy_path" ]] || fail 'Deployment path must not contain symlinks or duplicate separators.'
[[ -d "$deploy_path" && -w "$deploy_path" ]] || fail 'Create the project directory and grant the SSH user write access first.'
[[ -f "$deploy_path/.env" && -r "$deploy_path/.env" ]] || fail 'Set up the production .env on the VPS before the first deployment.'
for executable in docker rsync flock; do
  command -v "$executable" >/dev/null || fail "$executable is required on the VPS."
done
docker info >/dev/null 2>&1 || fail 'The SSH user cannot access Docker.'
docker compose version >/dev/null || fail 'Docker Compose v2 is required.'
if [[ "$mode" == '--check' ]]; then
  printf '%s\n' 'VPS prerequisites verified.'
  exit 0
fi

cd -- "$deploy_path"
[[ -f compose.yaml && -f Dockerfile ]] || fail 'Transferred deployment files are missing.'
exec 9>.hostinger-deploy.lock
flock -w 600 9 || fail 'Another server deployment is still running.'

compose=(docker compose --project-name "$project" --file compose.yaml)
# Quiet validation avoids printing resolved .env secrets into Actions logs.
"${compose[@]}" config --quiet
# Build first: a failed build leaves the currently running app untouched.
"${compose[@]}" build app
# Recreate the proxy as well so a changed bind-mounted Caddyfile is loaded.
# Named volumes are kept. Never run compose down --volumes here.
if ! "${compose[@]}" up --detach --wait --wait-timeout 180 --force-recreate app proxy; then
  "${compose[@]}" ps
  fail 'Containers did not become healthy. Inspect the VPS; no automatic rollback was attempted.'
fi
"${compose[@]}" exec -T app node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
"${compose[@]}" ps
printf '%s\n' 'Deployment complete; application health check passed.'
