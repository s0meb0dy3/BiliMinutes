// 后端与数据库交给 Compose，宿主机只运行扩展构建监听。
import { execFileSync, spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const directory = resolve('artifacts/dev');
const config = `${homedir()}/.config/bili-minutes/dev.env`;
const compose = ['compose', '--env-file', '/dev/null', '-p', 'bili-minutes-dev', '-f', 'compose.base.yaml', '-f', 'compose.dev.yaml'];
const vite = resolve('extension/node_modules/vite/bin/vite.js');
const base = { PATH: process.env.PATH, HOME: homedir() };
function docker(...args) {
  execFileSync('docker', [...compose, ...args], { stdio: 'inherit', env: {
    ...base, POSTGRES_USER: 'bili_minutes', POSTGRES_DB: 'bili_minutes', POSTGRES_PASSWORD: 'bili_minutes',
  } });
}

mkdirSync(directory, { recursive: true });
function running(name, entry) {
  const file = `${directory}/${name}.pid`;
  if (!existsSync(file)) return;
  const pid = Number(readFileSync(file, 'utf8'));
  try {
    const command = execFileSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' });
    if (command.includes(entry)) return pid;
  } catch { /* 上次已退出 */ }
}

function start(name, cwd, args, env) {
  const log = openSync(`${directory}/${name}.log`, 'w', 0o600);
  const child = spawn(process.execPath, args, { cwd, env, detached: true, stdio: ['ignore', log, log] });
  closeSync(log);
  writeFileSync(`${directory}/${name}.pid`, String(child.pid));
  child.unref();
}

function stop() {
  for (const [name, entry] of [['server', resolve('agent/src/server.ts')], ['vite', vite]]) {
    const pid = running(name, entry);
    if (pid) process.kill(-pid, 'SIGTERM');
    rmSync(`${directory}/${name}.pid`, { force: true });
  }
  docker('stop');
}

if (process.argv[2] === 'stop') {
  stop();
} else {
  if (!existsSync(config)) throw new Error(`请先按 README 配置 ${config}`);
  if (running('server', resolve('agent/src/server.ts'))) throw new Error('请先用 npm run stop 停止旧版 DEV');
  mkdirSync(`${directory}/data`, { recursive: true });
  docker('up', '-d', '--build', '--wait', '--wait-timeout', '90');
  if (running('vite', vite)) process.exit(0);
  start('vite', 'extension', [vite, 'build', '--watch', '--mode', 'development'], base);
  for (let attempt = 0; attempt < 80; attempt++) {
    await sleep(250);
    const frontend = readFileSync(`${directory}/vite.log`, 'utf8');
    if (frontend.includes('built in')) {
      const health = await fetch('http://127.0.0.1:3100/health');
      if (health.ok) {
        console.log(`DEV 已就绪：http://127.0.0.1:3100\n加载扩展：${resolve('dist/extension-local')}\n日志：${directory}`);
        process.exit(0);
      }
    }
  }
  stop();
  throw new Error(`DEV 启动失败，请查看 docker logs bili-minutes-dev-app-1 和 ${directory}/vite.log`);
}
