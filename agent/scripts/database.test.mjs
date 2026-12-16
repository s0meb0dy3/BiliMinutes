// 只使用临时 PostgreSQL，不加载开发或生产环境配置。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import Fastify from 'fastify';
import { migrate } from 'drizzle-orm/node-postgres/migrator';

const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
const password = randomUUID();
const container = docker('run', '-d', '--rm', '-p', '127.0.0.1::5432', '-e', 'POSTGRES_PASSWORD=' + password, 'postgres:17');
const legacy = mkdtempSync(join(tmpdir(), 'bili-minutes-db-'));
try {
  for (let attempt = 0; attempt < 60; attempt++) {
    if (docker('inspect', '--format', '{{.State.Running}}', container) !== 'true') throw new Error('PostgreSQL 已退出');
    try {
      docker('exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres');
      break;
    } catch (error) {
      if (attempt === 59) throw error;
      await sleep(500);
    }
  }
  const address = docker('port', container, '5432/tcp');
  process.env.DATABASE_URL = 'postgres://postgres:' + password + '@' + address + '/postgres';
  // 数据库模块在导入时读取地址，必须在覆盖环境变量后加载。
  const { db, pool } = await import('../src/db/index.ts');
  const { healthRoutes } = await import('../src/routes/health.ts');
  const app = Fastify();
  try {
    await app.register(healthRoutes);
    const health = () => app.inject({ method: 'GET', url: '/health' });

    // 用仓库的前 3 条迁移还原 v0.4.0，而不是手写一份旧表结构。
    const folder = join(import.meta.dirname, '../drizzle');
    const journal = JSON.parse(readFileSync(join(folder, 'meta/_journal.json'), 'utf8'));
    journal.entries = journal.entries.filter(entry => entry.idx <= 2);
    mkdirSync(join(legacy, 'meta'));
    writeFileSync(join(legacy, 'meta/_journal.json'), JSON.stringify(journal));
    for (const { tag } of journal.entries) copyFileSync(join(folder, tag + '.sql'), join(legacy, tag + '.sql'));
    await migrate(db, { migrationsFolder: legacy });
    assert.equal((await health()).statusCode, 503, '旧库缺少章节字段，不应报告就绪');

    await pool.query(`
      INSERT INTO users (email, password_hash) VALUES ('first@example.com', 'test'), ('second@example.com', 'test');
      INSERT INTO videos (source_key, summary) VALUES ('BVdemo:1', '原有总结');
      INSERT INTO conversations (user_id, video_id, title, updated_at)
        SELECT users.id, videos.id, '旧会话', '2025-01-01' FROM users CROSS JOIN videos;
      INSERT INTO conversations (user_id, video_id, title, updated_at)
        SELECT users.id, videos.id, '新会话', '2025-01-02' FROM users CROSS JOIN videos WHERE email = 'first@example.com';
      INSERT INTO messages (conversation_id, role, content)
        SELECT conversations.id, 'user', jsonb_build_object('text', email || title)
        FROM conversations JOIN users ON users.id = user_id ORDER BY updated_at, email;
    `);
    // 和生产入口一样执行 db:migrate；第二次运行模拟容器重启。
    for (let attempt = 0; attempt < 2; attempt++) {
      execFileSync('npm', ['run', 'db:migrate'], { cwd: join(import.meta.dirname, '..'), stdio: 'inherit' });
      assert.equal((await health()).statusCode, 200);
    }
    const { rows } = await pool.query(`
      SELECT email, title, json_agg(content->>'text' ORDER BY seq) AS history
      FROM conversations JOIN users ON users.id = user_id
      LEFT JOIN messages ON messages.conversation_id = conversations.id
      GROUP BY email, conversations.id ORDER BY email
    `);
    assert.deepEqual(rows, [
      { email: 'first@example.com', title: '新会话', history: ['first@example.com旧会话', 'first@example.com新会话'] },
      { email: 'second@example.com', title: '旧会话', history: ['second@example.com旧会话'] },
    ]);
    assert.deepEqual((await pool.query('SELECT summary, chapters FROM videos')).rows, [{ summary: '原有总结', chapters: null }]);
    console.log('通过：旧库 503 → 升级后 200，重复迁移不丢失总结、消息顺序和账号隔离');
  } finally {
    await app.close();
    await pool.end();
  }
} finally {
  rmSync(legacy, { recursive: true, force: true });
  docker('rm', '-f', container);
}
