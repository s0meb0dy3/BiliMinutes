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
  process.env.DATA_DIR = join(legacy, 'media');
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
    assert.deepEqual((await pool.query('SELECT summary, summary_focus, highlights, chapters FROM videos')).rows,
      [{ summary: '原有总结', summary_focus: null, highlights: null, chapters: null }]);
    console.log('通过：旧库 503 → 升级后 200，重复迁移不丢失总结、消息顺序和账号隔离');
    await verifyAnalysis(pool);
  } finally {
    await app.close();
    await pool.end();
  }
} finally {
  rmSync(legacy, { recursive: true, force: true });
  docker('rm', '-f', container);
}

// 复用临时库和临时媒体目录，只模拟浏览器采帧，不调用模型。
async function verifyAnalysis(pool) {
  const { createAnalysisTools } = await import('../src/analysis/tools.ts');
  const { publishAnalysis } = await import('../src/analysis/publish.ts');
  const { analyzeVideo, analysisStatus } = await import('../src/analysis/pipeline.ts');
  const { createChatTools } = await import('../src/chat/tools.ts');
  const key = 'BVtest:2';
  const { rows: [video] } = await pool.query(
    "INSERT INTO videos (source_key, title, status, context) VALUES ($1, '访谈', 'ready', $2) RETURNING id",
    [key, { owner: '老UP' }],
  );
  const cues = [
    { id: '1', speakerId: '0', startMs: 0, endMs: 1000, text: '欢迎做客。' },
    { id: '2', speakerId: '1', startMs: 1000, endMs: 2000, text: '大家好。' },
  ];
  await pool.query('INSERT INTO transcripts (video_id, cues) VALUES ($1, $2)', [video.id, JSON.stringify(cues)]);
  const chat = createChatTools(video.id, async () => false);
  assert.deepEqual(chat.map(tool => tool.name), ['search_transcript', 'read_transcript', 'transcribe', 'get_video_info']);
  const draft = { summary: '', labels: {}, speakerIds: ['0', '1'], cueIds: ['1', '2'], avatars: new Map() };
  const avatar = Buffer.from('avatar').toString('base64');
  const tools = createAnalysisTools(video.id, draft, async () => ({
    status: 'ok', frames: [{ timeMs: 0, image: 'frame', faces: [{ candidateId: 'c1', avatar }] }],
  }));
  const call = (name, args = {}) => tools.find(tool => tool.name === name).execute('test', args);
  const info = await call('get_video_info');
  assert.match(info.content[0].text, /视频简介：暂无/);
  assert.equal(info.details.owner.name, '老UP');
  const context = { owner: '某UP', ownerMid: '123', ownerBio: '简介', ownerVerify: '认证', description: '采访', duration: 2, partTitle: '第一期' };
  await pool.query('UPDATE videos SET context = $2 WHERE id = $1', [video.id, context]);
  assert.deepEqual((await call('get_video_info')).details, {
    title: '访谈', owner: { name: '某UP', mid: '123', bio: '简介', verification: '认证' },
    description: '采访', durationSec: 2, part: '第一期',
  });

  await call('inspect_faces', { startMs: 0, endMs: 2000 });
  await Promise.all([
    call('update_speaker', { speakerId: '0', label: '主持人' }),
    call('update_speaker', { speakerId: '1', label: '嘉宾', candidateId: '1-c1' }),
  ]);
  const speakers = async () => (await pool.query('SELECT speakers FROM transcripts WHERE video_id = $1', [video.id])).rows[0].speakers;
  const files = async () => (await pool.query('SELECT kind, label, path FROM files WHERE video_id = $1', [video.id])).rows;
  await assert.rejects(publishAnalysis(video.id, draft), /未生成总结/);
  assert.equal(await speakers(), null);
  assert.deepEqual(await files(), []);

  const chapters = [{ title: '开场', cueId: '1' }];
  const summary = '主持人欢迎嘉宾，嘉宾向大家问好。';
  const highlights = [{ text: '嘉宾向大家问好。', cueId: '2' }];
  await call('update_summary', { summary, summaryFocus: '欢迎嘉宾', highlights, chapters });
  await publishAnalysis(video.id, draft);
  assert.deepEqual(await speakers(), { 0: '主持人', 1: '嘉宾' });
  const published = await pool.query('SELECT summary, summary_focus, highlights, chapters FROM videos WHERE id = $1', [video.id]);
  assert.deepEqual(published.rows, [{ summary, summary_focus: '欢迎嘉宾', highlights, chapters }]);
  const avatars = await files();
  assert.equal(avatars.length, 1);
  assert.equal(avatars[0].kind, 'avatar');
  assert.equal(avatars[0].label, '1');
  assert.equal(readFileSync(join(process.env.DATA_DIR, avatars[0].path), 'utf8'), 'avatar');
  await call('update_speaker', { speakerId: '1', candidateId: null });
  assert.deepEqual(await files(), avatars, '未提交的草稿不能移除已发布头像');

  const cached = analyzeVideo(video.id, key);
  assert.equal(analyzeVideo(video.id, key), cached);
  await cached;
  assert.equal(analysisStatus(video.id, summary), 'ready');
  console.log('通过：新旧视频信息、并发更新说话人、发布头像和章节、复用已有分析');
}
