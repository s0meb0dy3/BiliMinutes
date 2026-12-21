// 独立验证真实视频的两种采帧尺寸，不需要后端或模型密钥。
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { captureFrames } from '../../../extension/src/video/frames.js';

const dir = resolve('../dist/extension-e2e');
const context = await chromium.launchPersistentContext('', {
  channel: 'chromium', args: [`--disable-extensions-except=${dir}`, `--load-extension=${dir}`, '--mute-audio'],
});
try {
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  const page = context.pages()[0];
  await page.goto('https://www.bilibili.com/video/BV1jzWL6NE4y/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('video')?.currentTime > 1);
  const key = await page.evaluate(() => {
    const { bvid, pages } = window.__INITIAL_STATE__.videoData;
    return `${bvid}:${pages[0].cid}`;
  });
  const tabId = await worker.evaluate(async () => (await chrome.tabs.query({ active: true }))[0].id);
  for (const paused of [true, false]) {
    const start = await page.evaluate(async paused => {
      const video = document.querySelector('video');
      if (paused) video.pause();
      else await video.play();
      await new Promise(resolve => setTimeout(resolve, 300));
      window.playerEvents = [];
      for (const name of ['pause', 'play', 'seeking', 'ratechange']) {
        video.addEventListener(name, () => window.playerEvents.push(name), { once: true });
      }
      return video.currentTime;
    }, paused);
    const times = paused ? [735000, 736000, 737000] : [1200000, 45000];
    // 在扩展后台执行生产函数本身，不复制解码逻辑。
    const frames = await worker.evaluate(`(${captureFrames.toString()})(${tabId},${JSON.stringify(key)},[${times}],${paused ? 640 : 1280})`);
    assert.deepEqual(frames.map(frame => frame.timeMs), times);
    assert.ok(frames.every(frame => frame.dataUrl.startsWith('data:image/jpeg;base64,') && frame.dataUrl.length > 2000));
    const state = await page.evaluate(() => {
      const video = document.querySelector('video');
      return { time: video.currentTime, paused: video.paused, events: window.playerEvents };
    });
    assert.equal(state.paused, paused);
    assert.deepEqual(state.events, []);
    assert.ok(paused ? state.time === start : state.time > start);
    console.log('通过：', { times, start, ...state });
  }
} finally {
  await context.close();
}
