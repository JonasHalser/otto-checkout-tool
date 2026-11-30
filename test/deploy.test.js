import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFile as execFileCb } from 'node:child_process';
import { promisify } from 'node:util';

const execFile = promisify(execFileCb);
const windowsBash = join(process.env.ProgramFiles || 'C:/Program Files', 'Git/bin/bash.exe');
const bash = process.platform === 'win32' ? (existsSync(windowsBash) ? windowsBash : null) : 'bash';
const scriptPath = name => resolve('deploy', name).replaceAll('\\', '/');

test('deployment rejects unsafe target paths before connecting or changing files', { skip: !bash }, async () => {
  const env = { ...process.env, HOSTINGER_HOST: 'example.invalid', HOSTINGER_USER: 'deploy', HOSTINGER_SSH_KEY: 'unused', HOSTINGER_KNOWN_HOSTS: 'unused' };
  for (const path of ['/', '/opt', '/opt/../etc', '/opt/app/..', '/opt/app/', '/opt/app;echo-bad']) {
    await assert.rejects(execFile(bash, [scriptPath('hostinger.sh'), '--check', path, 'otto-checkout-tool']), error => error.code === 1 && /project path|canonical/.test(error.stderr));
    await assert.rejects(execFile(bash, [scriptPath('sync-hostinger.sh')], { env: { ...env, HOSTINGER_PATH: path } }), error => error.code === 1 && /HOSTINGER_PATH/.test(error.stderr));
  }
});

test('VPS deployment keeps the running app on build failure and verifies new containers', { skip: process.platform !== 'linux' }, async () => {
  // No real Docker or SSH: exercise the server script against a fake CLI.
  const prefix = join(homedir(), 'otto-checkout-deploy-test-');
  const dir = mkdtempSync(prefix);
  const bin = join(dir, 'bin'); mkdirSync(bin);
  const log = join(dir, 'docker-calls');
  const envText = 'ENCRYPTION_KEY=fixture-preserve-this\n';
  writeFileSync(join(dir, '.env'), envText);
  writeFileSync(join(dir, 'compose.yaml'), 'services: {}\n');
  writeFileSync(join(dir, 'Dockerfile'), 'FROM scratch\n');
  writeFileSync(join(bin, 'rsync'), '#!/usr/bin/env bash\nexit 0\n', { mode: 0o700 });
  writeFileSync(join(bin, 'docker'), `#!/usr/bin/env bash
set -eu
printf '%s\\n' "$*" >> "$TEST_DOCKER_LOG"
case "$*" in
  info|'compose version') exit 0 ;;
  *'config --quiet') exit "\${TEST_CONFIG_EXIT:-0}" ;;
  *'build app') exit "\${TEST_BUILD_EXIT:-0}" ;;
  *'up --detach'*) exit "\${TEST_UP_EXIT:-0}" ;;
  *'exec -T app node -e'*) exit "\${TEST_HEALTH_EXIT:-0}" ;;
  *' ps') exit 0 ;;
  *) exit 99 ;;
esac
`, { mode: 0o700 });
  const env = { ...process.env, PATH: bin + ':' + process.env.PATH, TEST_DOCKER_LOG: log };
  const run = extra => execFile(bash, [scriptPath('hostinger.sh'), '--deploy', dir, 'otto-checkout-tool'], { env: { ...env, ...extra } });
  try {
    await assert.rejects(run({ TEST_BUILD_EXIT: '17' }));
    let calls = readFileSync(log, 'utf8');
    assert.match(calls, /build app/); assert(!calls.includes('up --detach'));
    writeFileSync(log, '');
    await assert.rejects(run({ TEST_UP_EXIT: '18' }), error => /did not become healthy/.test(error.stderr));
    calls = readFileSync(log, 'utf8'); assert(!calls.includes('exec -T app'));
    writeFileSync(log, '');
    const ok = await run({}); calls = readFileSync(log, 'utf8');
    assert.match(ok.stdout, /health check passed/);
    assert.match(calls, /up --detach --wait --wait-timeout 180 --force-recreate app proxy/);
    assert.match(calls, /exec -T app node -e/);
    assert(!/\bdown\b|volume rm/.test(calls));
    assert.equal(readFileSync(join(dir, '.env'), 'utf8'), envText);
  } finally {
    if (!dir.startsWith(prefix)) throw new Error('Unexpected test cleanup path');
    rmSync(dir, { recursive: true });
  }
});
