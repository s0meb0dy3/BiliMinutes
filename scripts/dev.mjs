// 后端和构建监听在后台运行。停止时只处理本项目启动的进程组和 DEV 容器。
import { execFileSync, spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const directory = resolve('artifacts/dev');
const config = `${homedir()}/.config/bili-minutes/dev.env`;
const database = 'postgres://bili_minutes:bili_minutes@127.0.0.1:5433/bili_minutes';
const compose = ['compose', '--env-file', '/dev/null', '-p', 'bili-minutes-dev', '-f', 'agent/docker-compose.yml'];
const server = resolve('agent/src/server.ts');
const vite = resolve('extension/node_modules/vite/bin/vite.js');
const base = { PATH: process.env.PATH, HOME: homedir() };
const run = (command, args, env = process.env) => execFileSync(command, args, { stdio: 'inherit', env });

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
  for (const [name, entry] of [['server', server], ['vite', vite]]) {
    const pid = running(name, entry);
    if (pid) process.kill(-pid, 'SIGTERM');
    rmSync(`${directory}/${name}.pid`, { force: true });
  }
  run('docker', [...compose, 'stop']);
}

if (process.argv[2] === 'stop') {
  stop();
} else {
  if (!existsSync(config)) throw new Error(`请先按 README 配置 ${config}`);
  if (running('server', server) || running('vite', vite)) {
    console.log('DEV 已启动。更新配置后请执行 npm run stop && npm run dev');
    process.exit(0);
  }
  run('docker', [...compose, 'up', '-d', '--wait', 'postgres']);
  run('npm', ['--prefix', 'agent', 'run', 'db:migrate'], { ...base, DATABASE_URL: database });
  start('server', 'agent', ['--watch', `--env-file=${config}`, server], {
    ...base, HOST: '127.0.0.1', PORT: '3100', DATABASE_URL: database, DATA_DIR: `${directory}/data`,
    LANGFUSE_TRACING_ENVIRONMENT: 'development',
  });
  start('vite', 'extension', [vite, 'build', '--watch', '--mode', 'development'], base);
  for (let attempt = 0; attempt < 80; attempt++) {
    await sleep(250);
    const backend = readFileSync(`${directory}/server.log`, 'utf8');
    const frontend = readFileSync(`${directory}/vite.log`, 'utf8');
    if (backend.includes('服务已启动') && frontend.includes('built in')) {
      const health = await fetch('http://127.0.0.1:3100/health');
      if (health.ok) {
        console.log(`DEV 已就绪：http://127.0.0.1:3100\n加载扩展：${resolve('dist/extension-local')}\n日志：${directory}`);
        process.exit(0);
      }
    }
  }
  stop();
  throw new Error(`DEV 启动失败，请查看 ${directory} 下的 server.log 和 vite.log`);
}
