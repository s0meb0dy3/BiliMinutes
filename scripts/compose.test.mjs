import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

test('三套环境共用后端构建，隔离数据、端口、密钥和追踪', context => {
  const home = mkdtempSync(join(tmpdir(), 'bili-compose-'));
  context.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, '.config/bili-minutes'), { recursive: true });
  writeFileSync(join(home, '.config/bili-minutes/dev.env'), 'JWT_SECRET=dev\nDATABASE_URL=wrong\nLANGFUSE_TRACING_ENVIRONMENT=wrong\n');
  const production = join(home, 'production.env');
  writeFileSync(production, 'JWT_SECRET=prod\n');

  function config(...args) {
    const result = execFileSync('docker', ['compose', '--env-file', '/dev/null', ...args, 'config', '--format', 'json'], {
      encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home, BILI_ENV_FILE: production,
        DOCKER_CONFIG: process.env.DOCKER_CONFIG ?? join(process.env.HOME, '.docker'),
        BILI_DATA_DIR: '../data',
        POSTGRES_USER: 'user', POSTGRES_PASSWORD: 'password', POSTGRES_DB: 'db', JWT_SECRET: 'temporary' },
    });
    return JSON.parse(result);
  }
  const dev = config('-p', 'bili-minutes-dev', '-f', 'compose.base.yaml', '-f', 'compose.dev.yaml');
  const e2e = config('-p', 'bili-minutes-e2e-test', '-f', 'compose.base.yaml', '-f', 'compose.e2e.yaml');
  const prod = config('-f', 'docker-compose.yml');
  assert.equal(dev.volumes.pgdata.name, 'bili-minutes-dev_pgdata');
  assert.equal(prod.volumes.pgdata.name, 'bili-minutes_pgdata');
  assert.equal(e2e.volumes.pgdata.name, 'bili-minutes-e2e-test_pgdata');
  for (const [stack, environment, secret, port] of [
    [dev, 'development', 'dev', '3100'], [e2e, 'e2e', 'temporary', '3101'], [prod, 'production', 'prod', '3100'],
  ]) {
    const { app, postgres } = stack.services;
    assert.deepEqual(app.build, prod.services.app.build);
    assert.equal(app.environment.DATABASE_URL, 'postgres://user:password@postgres:5432/db');
    assert.equal(app.environment.LANGFUSE_TRACING_ENVIRONMENT, environment);
    assert.equal(app.environment.JWT_SECRET, secret);
    assert.equal(app.ports[0].published, port);
    assert.equal(app.ports[0].host_ip, '127.0.0.1');
    assert.equal(postgres.image, 'postgres:17');
    assert.equal(postgres.volumes[0].source, 'pgdata');
  }
  assert.ok(dev.services.app.command.includes('--watch'));
  assert.equal(dev.services.app.volumes.find(volume => volume.target === '/app/data').source, resolve('artifacts/dev/data'));
  assert.equal(dev.services.postgres.ports[0].published, '5433');
  assert.equal(e2e.services.app.volumes?.length ?? 0, 0);
  assert.equal(e2e.services.postgres.ports[0].host_ip, '127.0.0.1');
  assert.equal(prod.services.app.volumes.find(volume => volume.target === '/app/data').source, resolve('../data'));
  assert.equal(prod.services.postgres.ports?.length ?? 0, 0);
});
