#!/usr/bin/env bash
set -euo pipefail

fail() { printf '%s\n' "$*" >&2; exit 1; }
: "${HOSTINGER_HOST:?Set the HOSTINGER_HOST Actions secret.}"
: "${HOSTINGER_USER:?Set the HOSTINGER_USER Actions secret.}"
: "${HOSTINGER_SSH_KEY:?Set the HOSTINGER_SSH_KEY Actions secret.}"
: "${HOSTINGER_KNOWN_HOSTS:?Set the HOSTINGER_KNOWN_HOSTS Actions secret.}"
port="${HOSTINGER_PORT:-65002}"
deploy_path="${HOSTINGER_PATH:-/opt/otto-checkout-tool}"
project="${HOSTINGER_COMPOSE_PROJECT:-otto-checkout-tool}"

[[ "$HOSTINGER_HOST" =~ ^[A-Za-z0-9][A-Za-z0-9.-]*$ ]] || fail 'HOSTINGER_HOST must be an IPv4 address or hostname without a URL prefix.'
[[ "$HOSTINGER_USER" =~ ^[a-z_][a-z0-9_-]*$ ]] || fail 'Invalid SSH user.'
[[ "$port" =~ ^[0-9]{1,5}$ ]] && (( 10#$port >= 1 && 10#$port <= 65535 )) || fail 'Invalid SSH port.'
[[ "$deploy_path" =~ ^/(opt|srv|var/www|home/[A-Za-z0-9_-]+)/[A-Za-z0-9_-][A-Za-z0-9_./-]*$ ]] || fail 'Use a dedicated absolute HOSTINGER_PATH, e.g. /opt/otto-checkout-tool.'
[[ "$deploy_path" != *'/../'* && "$deploy_path" != */.. && "$deploy_path" != *'/./'* && "$deploy_path" != */. && "$deploy_path" != */ ]] || fail 'HOSTINGER_PATH must be canonical.'
[[ "$project" =~ ^[a-z0-9][a-z0-9_-]*$ ]] || fail 'Invalid Compose project name.'
[[ -f deploy/hostinger.sh && -f compose.yaml ]] || fail 'Run from the repository root.'

ssh_dir="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/otto-hostinger-ssh.XXXXXX")"
trap 'rm -f -- "$ssh_dir/key" "$ssh_dir/known_hosts"; rmdir -- "$ssh_dir"' EXIT
chmod 700 "$ssh_dir"
printf '%s\n' "$HOSTINGER_SSH_KEY" | tr -d '\r' > "$ssh_dir/key"
printf '%s\n' "$HOSTINGER_KNOWN_HOSTS" | tr -d '\r' > "$ssh_dir/known_hosts"
chmod 600 "$ssh_dir/key" "$ssh_dir/known_hosts"
ssh-keygen -y -P '' -f "$ssh_dir/key" >/dev/null 2>&1 || fail 'SSH key is invalid or passphrase-protected. Use a dedicated deployment key without a passphrase.'
ssh-keygen -l -f "$ssh_dir/known_hosts" >/dev/null 2>&1 || fail 'Invalid known_hosts data.'

ssh_options=(-i "$ssh_dir/key" -p "$port" -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=$ssh_dir/known_hosts" -o ConnectTimeout=20 -o ServerAliveInterval=15 -o ServerAliveCountMax=4)
remote="$HOSTINGER_USER@$HOSTINGER_HOST"
# Validate the destination before rsync is allowed to delete stale source files.
ssh "${ssh_options[@]}" "$remote" bash -s -- --check "$deploy_path" "$project" < deploy/hostinger.sh
printf -v remote_shell '%q ' ssh "${ssh_options[@]}"
rsync --archive --no-owner --no-group --compress --delay-updates --delete-delay \
  --include='/.env.example' \
  --exclude='/.env' --exclude='/.env.*' --exclude='/.git/' --exclude='/.github/' \
  --exclude='/node_modules/' --exclude='/.cache/' --exclude='/data/' \
  --exclude='/artifacts/' --exclude='/test-output/' --exclude='*.zip' \
  --exclude='/.hostinger-deploy.lock' \
  --rsh="$remote_shell" ./ "$remote:$deploy_path/"
ssh "${ssh_options[@]}" "$remote" bash -s -- --deploy "$deploy_path" "$project" < deploy/hostinger.sh
