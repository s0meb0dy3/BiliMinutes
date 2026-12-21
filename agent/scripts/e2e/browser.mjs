import { chromium } from 'playwright-core';
import { resolve } from 'node:path';
import { writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const extension = resolve('../dist/extension-e2e');
const panelPath = 'sidepanel.html';
const contexts = [];

export async function closeBrowsers() {
  await Promise.all(contexts.map(context => context.close()));
}

export async function browser(name) {
  // 每个用户一个临时配置目录，退出时 Playwright 自动清理。
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--mute-audio'],
  });
  contexts.push(context);
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  const page = context.pages()[0];
  const driver = await context.newPage();
  const url = new URL(panelPath, worker.url()).href;
  await driver.goto(url + '#driver');
  await driver.evaluate(path => chrome.sidePanel.setOptions({ path, enabled: true }), panelPath);
  const windowId = await driver.evaluate(async () => (await chrome.windows.getCurrent()).id);
  await page.bringToFront();

  // 控制页只负责开关和获取原生侧栏，所有表单、按钮操作都在侧栏中完成。
  let panel;
  async function open() {
    await driver.evaluate(id => chrome.sidePanel.open({ windowId: id }), windowId);
    panel = await driver.waitForFunction(() => chrome.extension.getViews().find(view => view !== window)?.document,
      undefined, { polling: 100 });
    await wait(doc => !!doc.querySelector('#auth-switch:enabled, #app'));
  }
  async function reopen() {
    await driver.evaluate(id => chrome.sidePanel.close({ windowId: id }), windowId);
    await driver.waitForFunction(() => chrome.extension.getViews().length === 1, undefined, { polling: 100 });
    await open();
  }
  const read = (fn, arg) => panel.evaluate(fn, arg);
  const click = selector => read((doc, query) => doc.querySelector(query).click(), selector);
  async function wait(check, timeout = 20000) {
    const end = Date.now() + timeout;
    do {
      if (await read(check)) return;
      await sleep(250);
    } while (Date.now() < end);
    throw new Error(`${name} 等待超时：${check}，${await read(doc => doc.querySelector('#toast, #auth-error')?.textContent)}`);
  }
  async function shot(label) {
    const session = await context.newCDPSession(page);
    const { targetInfos } = await session.send('Target.getTargets');
    const target = targetInfos.find(item => item.url === url);
    const { sessionId } = await session.send('Target.attachToTarget', { targetId: target.targetId, flatten: false });
    const image = new Promise(resolveImage => session.on('Target.receivedMessageFromTarget', event => {
      const message = JSON.parse(event.message);
      if (message.id === 1) resolveImage(message.result.data);
    }));
    await session.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id: 1, method: 'Page.captureScreenshot' }) });
    writeFileSync(`${process.argv[2]}/${name}-${label}.png`, await image, 'base64');
    await session.detach();
  }
  await open();
  await click('#auth-switch');
  await wait(doc => doc.querySelector('#auth-submit').textContent === '注册');
  await read((doc, email) => {
    doc.querySelector('#email').value = email;
    doc.querySelector('#password').value = crypto.randomUUID();
    doc.querySelector('#auth-submit').click();
  }, `${name}@example.com`);
  await wait(doc => !!doc.querySelector('#app'));
  await page.goto('https://www.bilibili.com/video/BV1mRsh6AETT/', { waitUntil: 'domcontentloaded' });
  // 等 B 站首次自动播放完成初始化，再暂停，避免把延迟到达的 play 事件算作采帧干扰。
  await page.waitForFunction(() => document.querySelector('.bpx-player-video-wrap video')?.currentTime > 1);
  await page.evaluate(async () => {
    const player = document.querySelector('.bpx-player-video-wrap video');
    if (player.paused) return;
    await new Promise(resolve => {
      player.addEventListener('pause', resolve, { once: true });
      player.pause();
    });
  });
  await wait(doc => !!doc.querySelector('.draft-cta'));
  return { page, read, click, wait, shot, reopen };
}
