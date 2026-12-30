// 本地侧栏回归：加载构建产物，用固定数据控制请求时序，不连接后端或模型。
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';

const dir = resolve('../dist/extension-e2e');
const context = await chromium.launchPersistentContext('', {
  channel: 'chromium', args: [`--disable-extensions-except=${dir}`, `--load-extension=${dir}`],
});
try {
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  const page = context.pages()[0];
  const title = '从零理解 Transformer 的注意力机制';
  const conversation = { id: 'chat', videoId: 'video', videoKey: 'BVdemo:2', videoTitle: title, title };
  // 两张 2×2 拼图。第一张第 2 格为黑帧，第二张加载失败。
  const previews = [];
  await context.route('https://api.bilibili.com/x/player/videoshot**', route => {
    previews.push(new URL(route.request().url()).searchParams);
    return route.fulfill({ json: { code: 0, data: {
      index: [0, 0, 5, 10, 21, 45, 65], img_x_len: 2, img_y_len: 2, img_x_size: 160, img_y_size: 90,
      image: ['//bimp.hdslb.com/test-1.png', '//bimp.hdslb.com/test-2.png'],
    } } });
  });
  const sheets = [];
  const sheet = await page.evaluate(() => {
    const grid = document.createElement('canvas');
    grid.width = 320;
    grid.height = 180;
    const ctx = grid.getContext('2d');
    ctx.fillRect(0, 0, 320, 180);
    for (const [x, color, text] of [[0, '#50358f', 'Query'], [160, '#206553', 'Key']]) {
      ctx.fillStyle = color;
      ctx.fillRect(x, 90, 160, 90);
      ctx.fillStyle = 'white';
      ctx.font = 'bold 24px sans-serif';
      ctx.fillText(text, x + 12, 130);
    }
    return grid.toDataURL().split(',')[1];
  });
  await context.route('https://bimp.hdslb.com/**', route => {
    const path = new URL(route.request().url()).pathname;
    sheets.push(path);
    if (path === '/test-2.png') return route.abort();
    return route.fulfill({ contentType: 'image/png', body: Buffer.from(sheet, 'base64'), headers: { 'Access-Control-Allow-Origin': '*' } });
  });
  const responses = {
    '/health': { ok: true, apiVersion: 2 },
    '/auth/me': { user: { id: 'one', email: 'test@example.com' } },
    '/conversations': { conversations: [conversation] },
    '/videos/video': { video: { analysisStatus: 'running', status: 'transcribing', hasTranscript: false } },
    '/conversations/chat': { messages: [{ content: { role: 'user', content: '学习' } }] },
  };
  const history = Promise.withResolvers();
  let requests = 0;
  const questions = [];
  await context.route('http://127.0.0.1:3101/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/chat') {
      questions.push(route.request().postDataJSON());
      return route.fulfill({ contentType: 'text/event-stream', body: 'data: {"type":"done"}\n\n' });
    }
    if (path === '/conversations/chat') {
      requests++;
      await history.promise;
    }
    await route.fulfill({ json: responses[path] });
  });
  await worker.evaluate(() => chrome.storage.local.set({
    vt_token: 'test', 'uiState:one': { conversationId: 'chat', view: 'chat' },
  }));
  await page.goto(new URL('sidepanel.html', worker.url()).href);
  await page.waitForSelector('#job-progress');
  await page.click('#tab-summary');
  await page.click('#tab-chat');
  history.resolve();
  await page.waitForSelector('.msg.me');
  assert.equal(requests, 1);
  assert.equal(await page.locator('.msg.me').count(), 1);
  for (const width of [320, 360, 420, 520]) {
    await page.setViewportSize({ width, height: 585 });
    const overflow = await page.locator('#job-progress').evaluate(node => node.scrollWidth - node.clientWidth);
    assert.equal(overflow, 0, `${width}px 进度文字溢出`);
  }
  console.log('通过：历史加载中切页不重复，四种宽度的进度条均无溢出');
  // 同一份访谈样例用于前后对照，避免受真实 ASR 和模型输出差异影响。
  const lines = [
    '我们读一句话的时候，不会给每个词分配同样的注意力。模型又是怎么知道哪些词更重要的呢？',
    '我们来看一个例子。小猫跳上了沙发，因为它很累。这里的“它”指的是小猫，还是沙发？',
    '人很容易判断出来，因为我们知道沙发不会累。那模型呢？',
    '这就需要注意力机制。每个词都会生成一个查询向量，然后和其他词的键向量计算相似度。',
    '也就是说，查询向量表达的是我想要找什么信息？',
    '对，得到的分数经过归一化，就变成了注意力权重。我们用它对值向量做加权求和。',
  ];
  const cues = lines.map((text, index) => ({ id: String(index + 1), text, speakerId: String(index % 2), startMs: index * 12000, endMs: (index + 1) * 12000 }));
  responses['/videos/video/transcript'] = { transcript: { cues, speakers: { 0: '主持人', 1: '陈老师' }, avatars: {}, translations: {} } };
  responses['/videos/video'].video = { status: 'ready', analysisStatus: 'ready', hasTranscript: true,
    durationMs: 72000,
    summary: '“它”指小猫还是沙发？注意力机制让模型根据上下文，给相关的词更高的权重。',
    summaryFocus: '根据上下文',
    highlights: [{ text: '沙发不会累，所以“它”指小猫。', cueId: '3' },
      { text: '查询向量表达了要找的信息。', cueId: '5' }, { text: '归一化后的权重用于加权求和。', cueId: '6' }],
    chapters: [{ title: '人是怎么分配注意力的？', cueId: '1' }, { title: '代词与上下文', cueId: '2' }, { title: '查询、键与值', cueId: '4' }, { title: '从相似度到加权求和', cueId: '6' }] };
  await page.setViewportSize({ width: 420, height: 820 });
  await page.click('#tab-transcript');
  await page.waitForSelector('.sentence');
  const out = '../artifacts/reader';
  mkdirSync(out, { recursive: true });
  const shot = name => page.screenshot({ path: `${out}/${name}.png` });
  await shot('after');
  assert.equal(previews.length, 0, '只读转写时不取预览图');
  await page.click('#tab-summary');
  await page.locator('.chapter canvas[data-ready]').nth(1).waitFor();
  assert.deepEqual(Object.fromEntries(previews[0]), { bvid: 'BVdemo', cid: '2', index: '1' });
  const colors = await page.locator('.chapter canvas[data-ready]').evaluateAll(nodes =>
    nodes.map(c => [...c.getContext('2d').getImageData(1, 1, 1, 1).data]));
  assert.deepEqual(colors, [[80, 53, 143, 255], [32, 101, 83, 255]]);
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.chapter canvas[data-ready]')).opacity === '1');
  await shot('summary');
  assert.equal(await page.locator('.reader-text').textContent(), responses['/videos/video'].video.summary);
  assert.equal(await page.locator('.reader-text mark').textContent(), '根据上下文');
  assert.equal(await page.locator('.summary-duration').textContent(), '01:12');
  assert.deepEqual(await page.locator('.summary-speaker').allTextContents(), ['主持人', '陈老师']);
  assert.deepEqual(await page.locator('.summary-point time').allTextContents(), ['00:24', '00:48', '01:00']);
  assert.equal(await page.locator('.chapter-timeline span').count(), 4);
  assert.deepEqual(await page.locator('.chapter time').allTextContents(), ['00:00', '00:12', '00:36', '01:00']);
  // 只验证复制内容，不改动测试机的系统剪贴板。
  await page.evaluate(() => { navigator.clipboard.writeText = async text => { window.copiedNotes = text; }; });
  await page.getByRole('button', { name: '复制笔记' }).click();
  assert.equal(await page.evaluate(() => window.copiedNotes), responses['/videos/video'].video.summary +
    '\n\n核心看点\n00:24  沙发不会累，所以“它”指小猫。\n00:48  查询向量表达了要找的信息。\n01:00  归一化后的权重用于加权求和。' +
    '\n\n视频章节\n00:00  人是怎么分配注意力的？\n00:12  代词与上下文\n00:36  查询、键与值\n01:00  从相似度到加权求和');
  await page.getByRole('button', { name: '看原文：查询、键与值' }).click();
  await page.waitForSelector('.sentence.located[data-cue-id="4"]');
  assert.equal(await page.locator('#transcript-actions button').first().getAttribute('aria-pressed'), 'false');
  await shot('located');
  console.log('通过：复制带时间的章节笔记，离线定位原文并暂停跟随');
  const search = page.getByRole('textbox', { name: '搜索逐字稿' });
  await search.fill('注意力');
  const counter = page.locator('.search-box [aria-live]');
  assert.equal(await counter.textContent(), '1/3');
  await search.press('Enter');
  assert.equal(await counter.textContent(), '2/3');
  assert.equal(await page.evaluate(() => [...CSS.highlights.get('current-match')][0].startContainer.parentElement.dataset.cueId), '4');
  await shot('search');
  await page.click('#tab-summary');
  await page.click('#tab-transcript');
  assert.equal(previews.length, 1);
  assert.deepEqual(sheets, ['/test-1.png', '/test-2.png']);
  console.log('通过：按分 P 加载章节图，黑帧换图，缺图仍可读原文，切页不重复请求');
  assert.equal(await counter.textContent(), '2/3');
  await search.press('Shift+Enter');
  assert.equal(await counter.textContent(), '1/3');
  await search.fill('[*');
  assert.equal(await counter.textContent(), '无结果');
  await search.press('Escape');
  assert.equal(await search.inputValue(), '');

  const sentence = page.locator('.sentence[data-cue-id="4"]');
  const selection = await sentence.evaluate(node => {
    const range = document.createRange();
    const term = '注意力机制';
    const start = node.textContent.indexOf(term);
    range.setStart(node.firstChild, start);
    range.setEnd(node.firstChild, start + term.length);
    const { left, right, top, height } = range.getBoundingClientRect();
    return { left, right, middle: top + height / 2 };
  });
  async function quote() {
    await page.mouse.move(selection.left + 1, selection.middle);
    await page.mouse.down();
    await page.mouse.move(selection.right - 1, selection.middle, { steps: 12 });
    await page.mouse.up();
    assert.equal(await page.evaluate(() => getSelection().toString()), '注意力机制');
    await page.click('.ask-selection', { timeout: 3000 });
  }
  await quote();
  assert.equal(await page.locator('.quote-preview span').textContent(), '注意力机制');
  await page.fill('.chat-input', '这里为什么要计算相似度？');
  await shot('quote');
  await page.click('[aria-label="移除引用"]');
  assert.equal(await page.locator('.quote-preview').count(), 0);
  assert.equal(await page.inputValue('.chat-input'), '这里为什么要计算相似度？');
  assert.equal(questions.length, 0);
  await page.click('#tab-transcript');
  await quote();
  await page.click('.chat-send');
  await page.waitForSelector('.chat-send:text-is("发送"):enabled');
  assert.deepEqual(questions, [{ conversationId: 'chat', text: '引用 00:36（句 4）：「注意力机制」\n\n这里为什么要计算相似度？' }]);
  console.log('通过：章节时间、搜索高亮和快捷键、引用预览、取消和发送');

  // 恢复会话时，上一轮的句子、本轮未读过的句子、虚构编号均不可作为新回答的引用。
  responses['/conversations/chat'].messages = [
    { role: 'user', content: '为什么要计算相似度？' },
    { role: 'toolResult', toolName: 'search_transcript', details: { label: '搜索「相似度」· 命中 1 句', cueIds: ['4'] }, content: [] },
    { role: 'toolResult', toolName: 'read_transcript', details: { label: '阅读第 3–6 句', cueIds: ['3', '4', '5', '6'] }, content: [] },
    { role: 'assistant', content: [{ type: 'text', text: '**相似度决定了每个词应该得到多少注意力。**\n\n模型用查询向量和其他词的键向量比较，找出与当前词相关的信息。[[cue:4]]\n\n这些分数经过归一化就变成权重。权重越大，这个词对最终结果的影响就越大。[[cue:6]][[cue:2]][[cue:999]]' }] },
  ].map(content => ({ content }));
  await page.reload();
  await page.waitForSelector('.source-row');
  assert.deepEqual(await page.locator('.msg.bot .cue-ref').allTextContents(), ['00:36', '01:00']);
  assert.equal(await page.locator('.source-row').count(), 2);
  assert.ok((await page.locator('.source-row').first().textContent()).includes(lines[3]));
  await shot('evidence');
  const research = page.locator('.research-toggle');
  assert.equal(await research.getAttribute('aria-expanded'), 'false');
  assert.match(await research.innerText(), /已查阅 4 句原文/);
  await research.click();
  assert.equal(await page.locator('.msg.tool:visible').count(), 2);
  await shot('research');
  await page.click('.answer-sources summary');
  assert.equal(await page.locator('.source-row').first().isVisible(), false);
  console.log('通过：回答只展示本轮查阅过的原文，证据可收起');

  // 让 A 的回答晚于切换动作到达；不能写进 B，也不能丢掉 B 的草稿。
  const another = { id: 'other', videoId: 'other', videoKey: 'BVsecond:3', title: '第二个视频', videoTitle: '第二个视频' };
  responses['/conversations'].conversations.push(another);
  responses['/videos/other'] = { video: { analysisStatus: 'ready', status: 'ready', hasTranscript: false } };
  responses['/conversations/other'] = { messages: [] };
  await page.setViewportSize({ width: 900, height: 820 });
  await page.reload();
  const active = page.locator('#chat-host');
  const question = active.locator('.chat-input');
  const arrived = Promise.withResolvers();
  const release = Promise.withResolvers();
  await page.route('**/chat', async route => {
    if (new URL(route.request().url()).pathname !== '/chat') return route.fallback();
    arrived.resolve(route.request().postDataJSON());
    await release.promise;
    await route.fulfill({ contentType: 'text/event-stream', body: 'data: {"type":"text","text":"仅属于第一个视频"}\n\ndata: {"type":"done"}\n\n' });
  });
  await question.fill('第一条问题');
  await active.locator('.chat-send').click();
  assert.equal((await arrived.promise).conversationId, 'chat');
  await page.locator('.conv-item').last().click();
  await question.fill('第二个视频的草稿');
  await page.locator('.conv-item').first().click();
  await active.getByRole('button', { name: '停止生成' }).waitFor();
  await page.click('#tab-summary');
  release.resolve();
  await active.getByText('仅属于第一个视频').waitFor({ state: 'attached' });
  await page.locator('.conv-item').last().click();
  assert.equal(await question.inputValue(), '第二个视频的草稿');
  assert.equal(await active.locator('.msg').count(), 0);
  await page.route('**/chat', route => route.abort(), { times: 1 });
  await active.locator('.chat-send').click();
  await active.locator('.msg.error').waitFor();
  console.log('通过：跨会话回答、草稿和网络错误互不干扰');

  await page.route('**/videos/other', route => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await page.reload();
  await page.getByText('连接中断', { exact: false }).waitFor();
  await page.getByText('连接中断', { exact: false }).waitFor({ state: 'hidden', timeout: 4000 });
  await page.route('**/health', route => route.fulfill({ json: { ok: true } }), { times: 1 });
  await page.reload();
  await page.getByText('版本不匹配', { exact: false }).waitFor();
  await page.click('text=重新连接');
  await question.waitFor();
  console.log('通过：503 自动恢复、旧版提示和重新连接');

  // 先按停止，再让旧请求返回，确保下一轮不会接到上一轮的内容。
  const pending = Promise.withResolvers();
  const delayed = Promise.withResolvers();
  await page.route('**/chat', async route => {
    pending.resolve();
    await delayed.promise;
    await route.fulfill({ contentType: 'text/event-stream', body: 'data: {"type":"text","text":"取消后的旧回答"}\n\n' });
  }, { times: 1 });
  await question.fill('请停止这一轮');
  await active.locator('.chat-send').click();
  await pending.promise;
  await active.getByRole('button', { name: '停止生成' }).click();
  await active.getByText('已停止生成').waitFor({ timeout: 3000 });
  delayed.resolve();
  await question.fill('下一轮');
  await active.locator('.chat-send').click();
  await active.getByRole('button', { name: '发送' }).waitFor();
  assert.equal(await active.getByText('取消后的旧回答').count(), 0);
  console.log('通过：停止生成后可以重新提问，迟到的旧回答不回填');

  // 固定课件缩略图，验证重复画面和失败的查阅都不会增加证据数。
  const frames = await page.evaluate(() => ['Query', 'Key', 'Value'].map((label, index) => {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 180;
    const paint = canvas.getContext('2d');
    paint.fillStyle = ['#302950', '#23464a', '#383766'][index];
    paint.fillRect(0, 0, 320, 180);
    paint.fillStyle = '#fff';
    paint.font = 'bold 34px sans-serif';
    paint.fillText(label, 25, 60);
    for (let cell = 0; cell < 8; cell++) {
      paint.fillStyle = ['#b7a1ff', '#91e1c7', '#ffcf85'][(cell + index) % 3];
      paint.fillRect(25 + cell * 34, 80, 28, 26);
    }
    return { timeMs: 36000 + index * 12000, preview: canvas.toDataURL('image/jpeg').split(',')[1] };
  }));
  const sample = responses['/conversations/chat'].messages;
  sample.splice(3, 0, { content: { role: 'toolResult', toolName: 'inspect_video', content: [],
    details: { label: '查看了 3 张视频画面', frames } } });
  await worker.evaluate(() => chrome.storage.local.set({ 'uiState:one': { conversationId: 'chat', view: 'chat' } }));
  await page.setViewportSize({ width: 420, height: 820 });
  await page.reload();
  await page.waitForSelector('.answer-sources .frame-link');
  await page.evaluate(() => Promise.all([...document.querySelectorAll('.frame-link img')].map(image => image.decode())));
  await shot('mixed');
  sample.splice(4, 0, sample[3], { content: { role: 'toolResult', toolName: 'read_transcript', content: [],
    isError: true, details: { cueIds: ['2'], frames: [{ ...frames[0], timeMs: 10 }] } } });
  await page.reload();
  await page.waitForSelector('.research-failed');
  assert.match(await research.innerText(), /4 句原文 · 3 张画面/);
  assert.equal(await page.locator('.frame-link').count(), 3);
  assert.equal(await page.locator('.source-row').count(), 2);
  await research.click();
  for (const width of [320, 360, 420, 520]) {
    await page.setViewportSize({ width, height: 800 });
    assert.ok(await page.locator('.chat-messages').evaluate(node => node.scrollWidth <= node.clientWidth), `${width}px 证据溢出`);
  }
  console.log('通过：画面按时间去重，失败不计入证据，四种宽度均无横向溢出');

  // 长稿中途切换双语时，同一句原文应留在原来的屏幕位置。
  const longCues = Array.from({ length: 180 }, (_, index) => ({ ...cues[index % cues.length],
    id: String(index + 1), startMs: index * 12000, endMs: (index + 1) * 12000 }));
  const transcript = responses['/videos/video/transcript'].transcript;
  transcript.cues = longCues;
  transcript.translations = { 'zh-CN': Object.fromEntries(longCues.map(cue => [cue.id, `译文 ${cue.id}：${cue.text}`])) };
  await page.reload();
  await page.click('#tab-transcript');
  const middle = page.locator('.paragraph-text:not(.translation) .sentence[data-cue-id="91"]');
  await middle.evaluate(node => node.scrollIntoView({ block: 'start' }));
  const top = await middle.evaluate(node => node.getBoundingClientRect().top);
  for (const label of ['显示译文', '隐藏译文']) {
    await page.getByRole('button', { name: label }).click();
    const offset = await middle.evaluate(node => node.getBoundingClientRect().top);
    assert.ok(Math.abs(offset - top) < 2, `${label}后原句偏移 ${offset - top}px`);
  }
  for (const width of [320, 360, 420, 520]) {
    await page.setViewportSize({ width, height: 600 });
    for (const tab of ['summary', 'transcript']) {
      await page.click(`#tab-${tab}`);
      const overflow = await page.locator(`#${tab}-host`).evaluate(host => [host, document.querySelector('#right-tabs'), ...host.querySelectorAll('.reader,.reading-tools,.chapter-row,.summary-point')]
        .some(node => node.scrollWidth > node.clientWidth + 1));
      assert.equal(overflow, false, `${width}px ${tab} 横向溢出`);
    }
  }
  console.log('通过：180 句双语保位，转写和总结四种宽度无横向溢出');

  // 模拟 B 站页面的播放进度和采帧输出，缩略图制作与回传仍走真实扩展代码。
  await page.setViewportSize({ width: 900, height: 800 });
  await page.reload();
  await page.click('#tab-chat');
  await page.evaluate(() => {
    chrome.tabs.query = async () => [{ id: 42, url: 'https://www.bilibili.com/video/BVdemo/' }];
    chrome.scripting.executeScript = async ({ args }) => {
      if (!args) return [{ result: { key: 'BVdemo:2', title: '测试' } }];
      if (args.length === 1) return [{ result: { timeMs: 5000, paused: true } }];
      // 跳转的第二个参数是毫秒数，画面采集的第二个参数是时间数组。
      if (typeof args[1] === 'number') { window.lastSeek = args; return [{ result: true }]; }
      const dataUrl = document.createElement('canvas').toDataURL('image/jpeg');
      return [{ result: { frames: [{ timeMs: 5000, dataUrl }] } }];
    };
  });
  await page.waitForSelector('.playback-context', { timeout: 5000 });
  await page.click('#tab-summary');
  await page.locator('.summary-point').first().click();
  await page.waitForFunction(() => window.lastSeek);
  assert.deepEqual(await page.evaluate(() => window.lastSeek), ['BVdemo:2', 24000, true]);
  await page.locator('.chapter').nth(1).click();
  await page.waitForFunction(() => window.lastSeek[1] === 12000);
  await page.click('#tab-chat');
  console.log('通过：同一章节的看点跳到原话，章节跳到开头');
  const callbacks = [];
  await page.route('**/videos/video/frames', route => {
    callbacks.push(route.request().postDataJSON());
    return route.fulfill({ status: 403, json: { error: { message: '媒体请求已结束' } } });
  });
  const events = [
    { type: 'capture_video', requestId: crypto.randomUUID(), videoId: 'video', videoKey: 'BVdemo:2', times: [5000] },
    { type: 'text', text: '采帧超时后仍可阅读' }, { type: 'done' },
  ];
  await page.route('**/chat', route => route.fulfill({
    contentType: 'text/event-stream', body: events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join(''),
  }), { times: 1 });
  await page.fill('.chat-input', '现在画面上有什么？');
  await page.click('.chat-send');
  await page.getByText('采帧超时后仍可阅读').waitFor({ timeout: 5000 });
  assert.equal(callbacks.length, 1);
  assert.equal(callbacks[0].requestId, events[0].requestId);
  assert.equal(callbacks[0].frames[0].timeMs, 5000);
  assert.equal(await page.locator('.msg.error').count(), 0);
  console.log('通过：过期采帧只回调一次，403 不打断后续回答');

  // 两个侧栏共享真实的扩展存储，验证退出和换号都不需要刷新。
  const peer = await context.newPage();
  await peer.goto(new URL('sidepanel.html', worker.url()).href);
  await peer.locator('.msg.me').first().waitFor({ timeout: 5000 });
  await page.click('#logout');
  for (const panel of [page, peer]) {
    await panel.waitForSelector('#auth-form', { timeout: 5000 });
    assert.equal(await panel.locator('.msg').count(), 0);
  }
  responses['/auth/login'] = { token: 'test-two' };
  responses['/auth/me'] = { user: { id: 'two', email: 'two@example.com' } };
  responses['/conversations'] = { conversations: [] };
  await peer.fill('#email', 'two@example.com');
  await peer.fill('#password', 'test-password');
  await peer.click('#auth-submit');
  for (const panel of [page, peer]) {
    await panel.waitForSelector('#me-email:text-is("two@example.com")', { timeout: 5000 });
    assert.equal(await panel.locator('.msg').count(), 0);
  }
  console.log('通过：退出后两个侧栏都清空历史，换号后同步显示新账号');
} finally {
  await context.close();
}
