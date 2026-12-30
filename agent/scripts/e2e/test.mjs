import { browser, closeBrowsers } from './browser.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { pool } from '../../src/db/index.ts';

function calls() {
  const log = execFileSync('docker', ['logs', process.env.E2E_APP_ID], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  return { asr: log.match(/^E2E ASR/gm)?.length ?? 0, model: log.match(/^E2E LLM/gm)?.length ?? 0 };
}

// 从侧栏点击，再从真实播放器读取时间，不能只检查按钮状态。
async function seek(user, selector) {
  await user.page.bringToFront();
  const expected = await user.read((doc, query) => {
    const button = doc.querySelector(query);
    button.click();
    return Number(button.dataset.timeMs ?? button.dataset.ms) / 1000;
  }, selector);
  const player = user.page.locator('.bpx-player-video-wrap video').first();
  try {
    await user.page.waitForFunction(seconds => {
      const video = document.querySelector('.bpx-player-video-wrap video');
      return !video.paused && !video.seeking && Math.abs(video.currentTime - seconds) < 1.5;
    }, expected, { timeout: 15000 });
  } catch (error) {
    console.error('跳转失败', expected, await player.evaluate(video => ({ time: video.currentTime, paused: video.paused, seeking: video.seeking })),
      await user.read(doc => doc.querySelector('#toast').textContent));
    throw error;
  }
  await player.evaluate(video => video.pause());
  console.log(`通过：${selector} 跳转 ${expected}s`);
}

const ready = doc => doc.querySelector('#job-progress').hidden && !!doc.querySelector('.reader-text');
// 署名换行会改变段落高度，比较用户实际读到的句子，而非绝对滚动值。
function reader(doc) {
  const area = doc.querySelector('.transcript');
  const top = area.getBoundingClientRect().top;
  // 以第一条至少露出半行的原文为准，排除上边缘残留的几个像素。
  const sentence = [...area.querySelectorAll('.sentence')].find(node =>
    [...node.getClientRects()].some(line => line.top + line.height / 2 >= top));
  return { cue: sentence.dataset.cueId, follow: doc.querySelector('#transcript-actions button').textContent };
}
const tools = doc => doc.querySelectorAll('.msg.tool').length;

try {
  const [first, second] = await Promise.all([browser('first'), browser('second')]);
  console.log('通过：两个独立账号注册、识别视频');
  if (await first.read(doc => doc.querySelector('#sidebar').inert)) await first.click('#sidebar-expand');
  await first.click('#sidebar-collapse');
  await first.wait(doc => doc.querySelector('#sidebar').inert && !doc.querySelector('#sidebar-expand').hidden);
  console.log('通过：收起和展开会话栏');
  // 监测两位用户的主播放器，后台分析不应该主动暂停、播放或跳转。
  for (const user of [first, second]) await user.page.evaluate(() => {
    const video = document.querySelector('.bpx-player-video-wrap video');
    window.playerEvents = [];
    for (const event of ['seeking', 'pause', 'play']) video.addEventListener(event, () => window.playerEvents.push(event));
  });
  await Promise.all([first.click('.draft-cta'), second.click('.draft-cta')]);
  await first.wait(doc => !doc.querySelector('#job-progress').hidden);
  await first.click('#tab-chat');
  await first.wait(doc => doc.querySelector('.chat-input')?.disabled === false);
  await first.read(doc => {
    doc.querySelector('.chat-input').value = '用 read_transcript 查看结尾，用一句话说明视频结尾发生了什么，请用 [[cue:句子id]] 引用最后一句原文。';
    doc.querySelector('.chat-send').click();
  });

  // 第二位用户在总结完成前关闭跟随，停在逐字稿中间。
  await second.wait(doc => !!doc.querySelector('.sentence'), 120000);
  assert.equal(await second.read(ready), false);
  await second.click('#transcript-actions button');
  await second.read(async doc => {
    const reader = doc.querySelector('.transcript');
    const anchor = reader.querySelector('[data-cue-id="8"]');
    reader.scrollTop += anchor.getBoundingClientRect().top - reader.getBoundingClientRect().top - 4;
    await new Promise(resolve => doc.defaultView.requestAnimationFrame(resolve));
  });
  const before = await second.read(reader);
  assert.notEqual(before.cue, '1');
  assert.equal(before.follow, '跟随播放：关');
  await second.shot('reading');
  console.log('通过：逐字稿先可用，等待发布总结');
  await first.wait(doc => doc.querySelector('.chat-send').textContent === '发送', 150000);
  await first.shot('answer');
  const toolCount = await first.read(tools);
  assert.ok(toolCount > 0);
  const evidence = await first.read(doc => ({
    actions: [...doc.querySelectorAll('.msg.tool')].map(item => item.textContent.trim()),
    times: [...doc.querySelectorAll('.source-row')].map(item => item.dataset.timeMs),
  }));
  console.log('本轮实际查阅和引用', evidence);
  assert.ok(evidence.times.length > 0);
  await Promise.all([first.wait(ready, 240000), second.wait(ready, 240000)]);
  await second.shot('published');
  const after = await second.read(reader);
  const summary = await first.read(doc => doc.querySelector('.reader-text').textContent);
  assert.equal(await second.read(doc => doc.querySelector('.reader-text').textContent), summary);
  assert.ok([...summary].length > 0 && [...summary].length <= 60);
  // 分别对照落库的看点和原句时间，避免两个侧栏同时漏显示仍能通过。
  const { rows: [saved] } = await pool.query('select highlights, cues from videos join transcripts on transcripts.video_id = videos.id');
  const highlights = saved.highlights.map(point => ({
    text: point.text, ms: saved.cues.find(cue => cue.id === point.cueId).startMs,
  }));
  assert.ok(highlights.length <= 4);
  const points = doc => [...doc.querySelectorAll('.summary-point')].map(node => ({
    text: node.querySelector('span').textContent, ms: Number(node.dataset.timeMs),
  }));
  for (const user of [first, second]) assert.deepEqual(await user.read(points), highlights);
  assert.equal(calls().asr, 1);
  const analysisEvents = await Promise.all([first, second].map(user => user.page.evaluate(() => window.playerEvents)));
  console.log('分析期间两位用户的播放器事件', analysisEvents);
  console.log('共享转写和总结，阅读状态前后对比', before, after, [...summary].length, calls());

  await first.reopen();
  await first.wait(doc => !!doc.querySelector('#chat-host:not([hidden]) .cue-ref'));
  assert.equal(await first.read(tools), toolCount);
  assert.deepEqual(await first.read(doc => [...doc.querySelectorAll('.source-row')].map(item => item.dataset.timeMs)), evidence.times);
  assert.equal(await first.read(doc => doc.querySelectorAll('.msg.me').length), 1);
  await first.shot('history');
  await second.click('#tab-chat');
  await second.wait(doc => doc.querySelector('.chat-input')?.disabled === false);
  assert.equal(await second.read(doc => doc.querySelectorAll('.msg').length), 0);
  console.log('通过：重开后工具卡片数量不变，第二位用户没有私人消息');
  await second.click('#tab-transcript');
  await seek(first, '.cue-ref');
  await seek(first, '.source-row');
  await first.click('#tab-summary');
  await first.wait(doc => !!doc.querySelector('.chapter'));
  if (highlights.length) await seek(first, '.summary-point');
  const playerBefore = await first.page.evaluate(() => document.querySelector('.bpx-player-video-wrap video').currentTime);
  await first.click('.chapter-row:last-child .read-chapter');
  await first.wait(doc => !!doc.querySelector('#transcript-host:not([hidden]) .sentence.located'));
  assert.equal(await first.page.evaluate(() => document.querySelector('.bpx-player-video-wrap video').currentTime), playerBefore);
  await first.click('#tab-summary');
  await seek(first, '.chapter-row:last-child .chapter');
  await first.wait(doc => !!doc.querySelector('.chapter-row:last-child[aria-current="time"]'));
  await first.shot('chapters');
  console.log('通过：看原文不改变播放进度，播放章节后同步高亮');
  await first.click('#tab-transcript');
  await first.wait(doc => !!doc.querySelector('.sentence'));
  await seek(first, '.sentence[data-cue-id="13"]');
  await first.wait(doc => !!doc.querySelector('.sentence.active[data-cue-id="13"]'));
  await seek(second, '.sentence[data-cue-id="13"]');
  await second.wait(doc => !!doc.querySelector('.sentence.active[data-cue-id="13"]'));

  // 短片只有一个翻译批次，两个用户并发只应触发一次模型请求。
  const users = [first, second];
  const previous = calls();
  const count = await first.read(doc => doc.querySelectorAll('.sentence').length);
  await Promise.all(users.map(user => user.click('#transcript-actions button:last-child')));
  for (const user of users) {
    await user.wait(doc => !!doc.querySelector('.translation'), 120000);
    assert.equal(await user.read(doc => doc.querySelectorAll('.translation .sentence').length), count);
  }
  assert.equal(calls().model, previous.model + 1);
  await second.shot('translation');
  console.log(`通过：并发翻译 ${count} 句，新增一次模型调用`);

  const translated = calls();
  await second.click('.video-bar button');
  await second.wait(doc => !!doc.querySelector('.draft-cta'));
  await second.click('.draft-cta');
  await second.wait(ready);
  await second.wait(doc => doc.querySelector('#transcript-actions button:last-child')?.textContent === '显示译文');
  assert.deepEqual(calls(), translated);
  const { rows } = await pool.query(`select (select count(*)::int from videos) videos,
    (select count(*)::int from transcripts) transcripts, (select count(*)::int from conversations) conversations,
    (select count(distinct conversation_id)::int from messages) chats`);
  assert.deepEqual(rows[0], { videos: 1, transcripts: 1, conversations: 2, chats: 1 });
  if (process.argv[3] === '412') {
    // 两个扩展已经完成游客核验，新账号仍不能只凭 ID 取得共享资料或别人的会话。
    const base = 'http://127.0.0.1:3101';
    const { rows: [record] } = await pool.query('select id, video_id from conversations limit 1');
    const registration = await fetch(base + '/auth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'unverified@example.com', password: crypto.randomUUID() }) });
    assert.equal(registration.status, 201);
    const { token } = await registration.json();
    const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'X-Bili-Api': '2' };
    assert.equal((await fetch(base + '/videos/' + record.video_id + '/transcript', { headers })).status, 403);
    assert.equal((await fetch(base + '/conversations', { method: 'POST', headers, body: JSON.stringify({ videoId: record.video_id }) })).status, 403);
    assert.equal((await fetch(base + '/conversations/' + record.id, { headers })).status, 404);
    console.log('通过：412 下两人共用一份资料，第三个账号不能凭 ID 加入或读取私人会话');
  }
  console.log('通过：复用已有结果，数据库记录与调用次数', rows[0], calls());

  // 播放时要求模型看另一个时刻，确保截图并非从正在播放的位置伪造。
  await first.page.bringToFront();
  await first.click('#tab-chat');
  await first.wait(doc => !!doc.querySelector('.playback-context'));
  const position = await first.page.evaluate(async () => {
    const video = document.querySelector('.bpx-player-video-wrap video');
    video.currentTime = 4;
    await new Promise(resolve => video.addEventListener('seeked', resolve, { once: true }));
    video.muted = true;
    await video.play();
    window.playerEvents = [];
    return video.currentTime;
  });
  await first.read(doc => {
    doc.querySelector('.chat-input').value = '先查我提问时的播放位置，再查看第 63 秒的视频画面，简短说说那个画面上有什么。';
    doc.querySelector('.chat-send').click();
  });
  await first.wait(doc => doc.querySelectorAll('.msg.me').length === 2 && doc.querySelector('.chat-send').textContent === '发送', 90000);
  await first.shot('vision');
  await first.wait(doc => doc.querySelector('.frame-link img')?.naturalWidth > 0, 5000);
  const progress = await first.page.evaluate(() => {
    const video = document.querySelector('.bpx-player-video-wrap video');
    return { time: video.currentTime, paused: video.paused, events: window.playerEvents };
  });
  assert.equal(progress.paused, false);
  assert.ok(progress.time > position);
  assert.deepEqual(progress.events, []);
  assert.ok(await first.read(doc => !!doc.querySelector('[data-tool="get_playback_context"]')));
  const selector = '.frame-link[data-time-ms="63000"]';
  await first.wait(doc => !!doc.querySelector('.frame-link[data-time-ms="63000"]'));
  console.log('通过：采集第 63 秒画面，主播放器持续播放', position, progress);
  await first.reopen();
  await first.wait(doc => doc.querySelector('.frame-link img')?.naturalWidth > 0);
  await seek(first, selector);
  const stored = await pool.query(`select content from messages where content->>'toolName' = 'inspect_video'`);
  assert.ok(stored.rows.some(row => row.content.details?.frames?.length));
  assert.ok(stored.rows.every(row => !row.content.content.some(block => block.type === 'image')));
  console.log('通过：恢复画面预览，历史消息不含原尺寸图像');
  assert.deepEqual(analysisEvents, [[], []]);
  assert.deepEqual(after, before);
  console.log('通过：发布前后阅读位置与跟随设置不变');

  // 真实原生侧栏始终绑定阅读会话；新标签页不能冒充原视频提供播放位置。
  await first.read(doc => {
    const input = doc.querySelector('#chat-host .chat-input');
    input.value = '保留在原会话';
    input.dispatchEvent(new doc.defaultView.Event('input', { bubbles: true }));
  });
  const other = await first.page.context().newPage();
  await other.goto('https://www.bilibili.com/video/BV1jzWL6NE4y/', { waitUntil: 'domcontentloaded' });
  await other.bringToFront();
  await first.wait(doc => doc.querySelector('#reader-notice')?.textContent.includes('正在阅读') && !doc.querySelector('.playback-context'));
  await first.click('#reader-notice-open');
  await first.wait(doc => !!doc.querySelector('.playback-context'));
  await other.goto('about:blank');
  await first.page.close();
  await other.bringToFront();
  await first.wait(doc => doc.querySelector('#reader-notice')?.textContent.includes('未关联播放器') && !doc.querySelector('.playback-context'));
  assert.equal(await first.read(doc => doc.querySelector('#chat-host .chat-input').value), '保留在原会话');
  await first.click('#tab-transcript');
  await first.wait(doc => !!doc.querySelector('.sentence'));
  await first.click('#tab-chat');
  assert.equal(await first.read(doc => doc.querySelectorAll('.msg.me').length), 2);
  console.log('通过：切换 B 站视频、返回原视频、关闭原标签页后，解除关联并保留原文、历史和草稿');
} finally {
  await closeBrowsers();
  await pool.end();
}
