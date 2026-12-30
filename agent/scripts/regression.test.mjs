// 纯本地回归：不访问数据库、B 站和模型服务。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAnalysisTools } from '../src/analysis/tools.ts';
import { selectModels } from '../src/ai/models.ts';
import { selectASR } from '../src/ai/asr/index.ts';
import { normalizeTranscript } from '../src/ai/asr/bailian.ts';
import { evidenceTools } from '../src/chat/evidence.ts';
import { publicVideo, videoContext } from '../src/video/public.ts';

test('游客资料必须对应目标分 P，拒绝付费、预览和不完整音轨', () => {
  const key = 'BV1mRsh6AETT:23';
  const view = { bvid: 'BV1mRsh6AETT', title: '样本', desc: '', state: 0, owner: { name: '作者', mid: 1 },
    rights: { pay: 0, ugc_pay: 0, no_share: 0, arc_pay: 0, ugc_pay_preview: 0 },
    pages: [{ page: 2, cid: 23, duration: 60, part: '第二节' }] };
  const play = { hasAudio: true, preview: false, timelength: 60000 };
  assert.equal(videoContext(key, view, play).part, 2);
  assert.equal(videoContext('BV1mRsh6AETT:24', view, play), null);
  assert.equal(videoContext(key, { ...view, rights: { ...view.rights, pay: 1 } }, play), null);
  for (const change of [{ preview: true }, { hasAudio: false }, { timelength: 10000 }]) {
    assert.equal(videoContext(key, view, { ...play, ...change }), null);
  }
});

test('只有服务故障才触发浏览器核验，明确的访问拒绝不得降级', async context => {
  const request = context.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 412 }));
  const key = 'BV1mRsh6AETT:23';
  assert.equal(await publicVideo(key), 'unavailable');
  assert.equal(await publicVideo(key), 'unavailable');
  assert.equal(request.mock.callCount(), 1);
  request.mock.mockImplementation(async () => new Response(null, { status: 403 }));
  assert.equal(await publicVideo('BV1mRsh6AETT:24'), null);
});

test('长视频按关键词分页、时间和句号取证，不把整份稿送进模型', async () => {
  const cues = Array.from({ length: 120 }, (_, index) => ({
    id: String(index + 1), startMs: index * 1000, endMs: index * 1000 + 900,
    speakerId: '0', text: index % 2 ? 'AI 模型' : '其他内容',
  }));
  const tools = evidenceTools(async () => cues);
  const call = async (name, params) => (await tools.find(tool => tool.name === name).execute('test', params)).details.cueIds;
  assert.equal((await call('search_transcript', { keyword: 'ai' })).length, 12);
  assert.equal((await call('search_transcript', { keyword: 'AI', after: 12 }))[0], '26');
  assert.deepEqual(await call('search_transcript', { keyword: '缺失' }), []);
  assert.deepEqual(await call('read_transcript', { seconds: 20, radius: 1 }), ['20', '21', '22']);
  assert.deepEqual(await call('read_transcript', { cueId: 'last', radius: 2 }), ['118', '119', '120']);
  await assert.rejects(call('read_transcript', { cueId: '999' }), /位置/);
  assert.deepEqual(await call('transcribe', {}), []);
});
import { connectMedia, claimRequest, claimUpload, requestFaces, requestAudio } from '../src/media/requests.ts';
import { visionTools } from '../src/chat/vision.ts';
import { chapterFrames } from '../../extension/src/video/preview.ts';

test('章节预览按实际时间表跨行、跨图选帧，无图时不借用下一章的画面', () => {
  const shot = { index: [0, 0, 5, 10, 20, 25, 35, 50], img_x_len: 2, img_y_len: 2,
    img_x_size: 160, img_y_size: 90, image: ['a', 'b'] };
  const ranges = (...times) => times.slice(0, -1).map((ms, i) => ({ ms, endMs: times[i + 1] }));
  const frames = chapterFrames(shot, ranges(0, 8000, 12000, 20000, 35000, 51000));
  assert.deepEqual(frames.map(picks => picks.map(f => f.ms)), [[5000], [10000], [], [25000], [35000, 50000]]);
  assert.deepEqual(frames[1][0], { ms: 10000, sheet: 0, x: 0, y: 90 });
  assert.deepEqual(frames[3][0], { ms: 25000, sheet: 1, x: 0, y: 0 });
  assert.equal(chapterFrames({ ...shot, index: [0, 0] }, ranges(0, 3000))[0][0].ms, 0);
  assert.equal(chapterFrames({ ...shot, index: [0, 6, 12] }, ranges(0, 13000))[0][0].x, 160);
  // 第一章的看点落在 20 秒附近，不影响下一章选图。
  const withPoint = chapterFrames(shot, ranges(0, 24000, 51000), [19500]);
  assert.equal(withPoint[0][0].ms, 20000);
  assert.equal(withPoint[1][0].ms, 35000);
});

test('末章看点晚于最后一张预览图时，仍选离看点最近的一格', () => {
  const shot = { index: [0, 0, 5, 10, 15, 20, 25], img_x_len: 10, img_y_len: 10,
    img_x_size: 480, img_y_size: 270, image: ['a'] };
  const [last] = chapterFrames(shot, [{ ms: 10000, endMs: 30000 }], [28000]);
  assert.equal(last[0].ms, 25000);
});

test('私人画面只能由提问连接提供，纯文本模型只读取进度', async () => {
  const events = [];
  const owner = { userId: 'owner', videoId: 'film', videoKey: 'key', analysis: false, send: event => events.push(event) };
  const other = connectMedia({ ...owner, userId: 'other', analysis: true, send: () => assert.fail('私聊请求不能转交') });
  const close = connectMedia(owner);
  const playback = { timeMs: 12780, paused: false };
  assert.deepEqual(visionTools(owner, playback, false).map(tool => tool.name), ['get_playback_context']);
  const [context, inspect] = visionTools(owner, playback, true);
  assert.match((await context.execute('context', {})).details.label, /00:12.780/);
  const pending = inspect.execute('capture', {});
  const { requestId, times } = events[0];
  assert.deepEqual(times, [12780]);
  assert.equal(claimRequest(requestId, 'other', 'film', 'capture_video'), undefined);
  assert.equal(claimRequest(requestId, 'owner', 'film', 'capture_faces'), undefined);
  claimRequest(requestId, 'owner', 'film', 'capture_video')({
    status: 'ok', frames: [{ timeMs: times[0], image: 'large', preview: 'small', faces: [] }],
  });
  const result = await pending;
  assert.equal(result.content[1].data, 'large');
  assert.deepEqual(result.details.frames, [{ timeMs: 12780, preview: 'small' }]);
  const interrupted = inspect.execute('interrupt', { seconds: [30] });
  close();
  await assert.rejects(interrupted, /未取得视频画面/);
  other();
});
import { openVideoTab, getActiveVideoContext } from '../../extension/src/lib/page.js';

test('各任务独立选模，分析拒绝纯文本模型', () => {
  const models = selectModels({ CHAT_MODEL: 'deepseek:deepseek-v4-pro', TRANSLATION_MODEL: 'openai:gpt-4.1-mini' });
  assert.equal(models.chat.id, 'deepseek-v4-pro');
  assert.equal(models.analysis.id, 'deepseek-flash');
  assert.equal(models.translation.provider, 'openai');
  assert.throws(() => selectModels({ ANALYSIS_MODEL: 'deepseek:deepseek-v4-pro' }), /图片/);
  assert.throws(() => selectModels({ CHAT_MODEL: 'unknown' }), /格式/);
  assert.throws(() => selectModels({ CHAT_MODEL: 'deepseek:unknown' }), /未接入/);
});

test('ASR 新配置优先，旧配置仍可用', () => {
  const legacy = { BAILIAN_API_KEY: 'test', BAILIAN_MODEL: 'old' };
  assert.equal(selectASR(legacy).id, 'old');
  assert.equal(selectASR({ ...legacy, ASR_MODEL: 'bailian:new' }).id, 'new');
  assert.throws(() => selectASR({ ASR_MODEL: 'missing:model' }), /未接入/);
  assert.throws(() => selectASR({}), /BAILIAN_API_KEY/);
});

test('百炼结果按时间排序并保留稳定的句子编号', () => {
  const cues = normalizeTranscript({ transcripts: [{ sentences: [
    { begin_time: 30, end_time: 50, speaker_id: 0, text: '乙' },
    { begin_time: 10, end_time: 20, text: '甲' },
  ] }] });
  assert.deepEqual(cues, [
    { id: '1', startMs: 10, endMs: 20, speakerId: 'unknown', text: '甲' },
    { id: '2', startMs: 30, endMs: 50, speakerId: '0', text: '乙' },
  ]);
});

test('媒体请求限定用户、视频和用途，断开后由另一连接接手', async () => {
  const events = [];
  const client = { videoId: 'video', videoKey: 'test', analysis: true, send: event => events.push(event) };
  const first = connectMedia({ ...client, userId: 'first' });
  const second = connectMedia({ ...client, userId: 'second' });
  const audio = requestAudio('video');
  const { requestId } = events[0];
  assert.equal(claimRequest(requestId, 'second', 'video', 'need_audio'), undefined);
  assert.equal(claimRequest(requestId, 'first', 'other', 'need_audio'), undefined);
  assert.equal(claimRequest(requestId, 'first', 'video', 'capture_faces'), undefined);
  first();
  await Promise.resolve();
  assert.equal(claimRequest(requestId, 'first', 'video', 'need_audio'), undefined);
  const nextId = events[1].requestId;
  claimRequest(nextId, 'second', 'video', 'need_audio')({ status: 'ok' });
  assert.equal(claimRequest(nextId, 'second', 'video', 'need_audio'), undefined);
  assert.equal(await audio, true);
  second();
  const chat = connectMedia({ ...client, userId: 'chat', analysis: false });
  assert.equal((await requestFaces('video', { startMs: 0, endMs: 20, batch: 1 })).status, 'unavailable');
  chat();
});

for (const cause of ['断开', '超时']) {
  test('音频上传中途' + cause + '后允许接手，提交时不再换人', async context => {
    context.mock.timers.enable({ apis: ['setTimeout'] });
    const events = [];
    const client = { videoId: 'upload', videoKey: 'key', analysis: true, send: event => events.push(event) };
    const first = connectMedia({ ...client, userId: 'first' });
    const second = connectMedia({ ...client, userId: 'second' });
    context.after(first);
    context.after(second);
    const task = requestAudio('upload');
    const { requestId } = events[0];
    context.mock.timers.tick(60_000);
    const upload = claimUpload(requestId, 'first', 'upload');
    assert.equal(claimUpload(requestId, 'first', 'upload'), undefined);
    // 上传开始后重新计时，不扣除等待浏览器准备音频的时间。
    context.mock.timers.tick(299_999);
    assert.equal(upload.signal.aborted, false);
    if (cause === '断开') first();
    else context.mock.timers.tick(1);
    await Promise.resolve();
    assert.equal(upload.signal.aborted, true);
    assert.throws(() => upload.beginCommit(), { name: 'AbortError' });
    assert.equal(claimUpload(requestId, 'first', 'upload'), undefined);
    assert.equal(events.length, 2);
    const next = claimUpload(events[1].requestId, 'second', 'upload');
    next.beginCommit();
    second();
    assert.equal(next.signal.aborted, false);
    next.finish({ status: 'ok' });
    assert.equal(await task, true);
  });
}

test('切换采帧连接后，同名候选仍能分别指向两位说话人', async context => {
  const batches = [];
  const join = userId => connectMedia({ userId, videoId: 'faces', videoKey: 'key', analysis: true,
    send({ requestId, batch }) {
      batches.push(batch);
      claimRequest(requestId, userId, 'faces', 'capture_faces')({
        status: 'ok', frames: [{ timeMs: 0, image: 'frame', faces: [{ candidateId: 'c1', avatar: userId }] }],
      });
    },
  });
  const first = join('first');
  context.after(first);
  context.after(join('second'));
  const draft = { summary: '', speakerIds: ['0', '1'], labels: {}, avatars: new Map() };
  const tools = createAnalysisTools('faces', draft, range => requestFaces('faces', range));
  const call = (name, args) => tools.find(tool => tool.name === name).execute('test', args);
  const inspect = () => call('inspect_faces', { startMs: 0, endMs: 1000 });
  assert.match((await inspect()).content[0].text, /1-c1/);
  first();
  assert.match((await inspect()).content[0].text, /2-c1/);
  assert.deepEqual(batches, [1, 2]);
  await call('update_speaker', { speakerId: '0', candidateId: '1-c1' });
  await assert.rejects(call('update_speaker', { speakerId: '1', candidateId: '1-c1' }), /不能分给两位/);
  await call('update_speaker', { speakerId: '1', candidateId: '2-c1' });
  assert.deepEqual([...draft.avatars], [['0', 'first'], ['1', 'second']]);
});

function setup() {
  const draft = { summary: '', cueIds: ['1', '2', '3'], speakerIds: ['0'], labels: { 0: '原名' }, avatars: new Map() };
  const tools = createAnalysisTools('video', draft, async () => ({ status: 'unavailable' }));
  const call = (name, args) => tools.find(tool => tool.name === name).execute('test', args);
  return { draft, call };
}

test('短概述按字符计数，允许短片少写，拒绝空白和超长内容', async () => {
  const { draft, call } = setup();
  const submit = summary => call('update_summary', { summary, highlights: [], chapters: [{ title: '开场', cueId: '1' }] });
  for (const length of [12, 30, 60]) {
    const summary = '字'.repeat(length - 1) + '🎬';
    await submit(summary);
    assert.equal(draft.summary, summary);
  }
  const previous = draft.summary;
  for (const summary of ['  ', '字'.repeat(61)]) {
    await assert.rejects(submit(summary), /1～60/);
    assert.equal(draft.summary, previous);
  }
});

test('看点只引用本视频已有句子，提交失败不会覆盖可用的概述和看点', async () => {
  const { draft, call } = setup();
  const chapters = [{ title: '调研造车', cueId: '1' }];
  const point = cueId => ({ cueId, text: '团队花了两三个月走访车厂。' });
  const body = { summary: '调研改变了他对造车的看法。', summaryFocus: '调研', chapters, highlights: [point('2')] };
  await call('update_summary', body);
  assert.equal(draft.summaryFocus, '调研');
  for (const highlights of [[point('4')], [point('2'), point('2')], [point('3'), point('2')],
    [{ cueId: '2', text: ' ' }], [{ cueId: '1', text: '字'.repeat(37) }], Array(5).fill(point('1'))]) {
    await assert.rejects(call('update_summary', { ...body, summary: '错误的更新', highlights }), /看点/);
    assert.equal(draft.summary, body.summary);
    assert.deepEqual(draft.highlights, body.highlights);
  }
  await call('update_summary', { ...body, summaryFocus: '不在原文中', highlights: [] });
  assert.equal(draft.summaryFocus, undefined);
  assert.deepEqual(draft.highlights, []);
});

test('章节只能从首句开始且顺序引用真实句子', async () => {
  const { draft, call } = setup();
  const submit = ids => call('update_summary', { summary: '一段访谈。', highlights: [], chapters: ids.map(cueId => ({ title: '小节', cueId })) });
  await submit(['1', '3']);
  for (const ids of [['2'], ['1', '4'], ['1', '1'], ['1', '3', '2']]) await assert.rejects(submit(ids), /章节/);
  assert.deepEqual(draft.chapters.map(item => item.cueId), ['1', '3']);
});

test('校验取帧区间和说话人，无效头像不能同时改名', async () => {
  const { draft, call } = setup();
  await assert.rejects(call('inspect_faces', { startMs: 0, endMs: 30000 }), /区间/);
  await assert.rejects(call('update_speaker', { speakerId: '9', label: '新名' }), /无效的说话人/);
  await assert.rejects(call('update_speaker', { speakerId: '0', label: '新名', candidateId: 'c9' }), /已展示/);
  assert.equal(draft.labels[0], '原名');
});

test('分 P 恢复：选中 P2，不存在时打开带 p=2 的地址', async () => {
  // 用两个模拟标签执行扩展注入的原函数，P1 排在 P2 前面。
  const base = 'https://www.bilibili.com/video/BVdemo';
  const tabs = [{ id: 1, url: base }, { id: 2, url: base + '?p=2' }];
  globalThis.window = { __INITIAL_STATE__: { videoData: { bvid: 'BVdemo', pages: [{ page: 1, cid: 10 }, { page: 2, cid: 20 }] } } };
  let selected;
  globalThis.chrome = {
    tabs: {
      query: async query => query.active ? [tabs[1]] : tabs,
      update: async id => { selected = id; },
      create: async ({ url }) => { selected = url; },
    },
    scripting: { executeScript: async ({ target, func }) => {
      globalThis.location = new URL(tabs.find(tab => tab.id === target.tabId).url);
      return [{ result: func() }];
    } },
  };
  const { context } = await getActiveVideoContext();
  assert.equal(context.key, 'BVdemo:20');
  assert.equal(context.url, base + '?p=2');
  await openVideoTab(context.key, '2');
  assert.equal(selected, 2);
  tabs.pop();
  await openVideoTab(context.key, '2');
  assert.equal(selected, base + '?p=2');
  tabs.pop();
  await openVideoTab('BVdemo:10', '1');
  assert.equal(selected, base);
});
