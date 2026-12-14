// Real renderer DOM with an explicitly controlled bridge. No platform, API,
// microphone, Keychain or installed-app operation is performed by this check.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { build } from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));
const qa = path.join(root, 'work', 'qa-six-20261114', 'qa1', 'fixed');
const renderer = path.join(qa, 'renderer');
await mkdir(qa, { recursive: true });
const sources = {};
for (const file of ['src/renderer/App.tsx', 'src/renderer/useStudio.ts', 'src/renderer/styles.css']) {
  sources[file] = createHash('sha256').update(await readFile(path.join(root, file))).digest('hex');
}
// This isolated build does not change dist or sign any binaries.
await build({ root, build: { outDir: renderer, emptyOutDir: true } });
const browser = await chromium.launch({
  executablePath: process.env.TINGJU_CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true,
  chromiumSandbox: true,
});
const checks = [], pageErrors = [];
let failure, page;
try {
  page = await browser.newPage({ viewport: { width: 1360, height: 900 }, colorScheme: 'light' });
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => pageErrors.push(String(error)));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'http://127.0.0.1:51799') return route.abort();
    const pathname = decodeURIComponent(url.pathname);
    const file = path.resolve(renderer, '.' + (pathname === '/' ? '/index.html' : pathname));
    if (!file.startsWith(renderer + path.sep)) return route.abort();
    try {
      const body = await readFile(file);
      const contentType = file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : file.endsWith('.svg') ? 'image/svg+xml' : 'text/html';
      await route.fulfill({ status: 200, body, contentType });
    } catch { await route.fulfill({ status: 404, body: 'Fixture asset missing' }); }
  });
  await page.addInitScript(() => {
    const listeners = { player: [], video: [], job: [] };
    const caption = { id: 'fixture-caption', start: 0, end: 6, text: 'This sentence is a UI test fixture.', translation: '这是界面测试素材。', source: 'youtube' };
    const video = { id: 'abcdefghijk', url: 'https://www.youtube.com/watch?v=abcdefghijk', title: '重试按钮测试素材', captions: [caption], position: 0, speed: 1, subtitleMode: 'both', updatedAt: 0 };
    const data = { videos: [video], saved: [], recordings: [], settings: {} };
    let player = { videoId: video.id, url: video.url, title: video.title, time: 0, duration: 120, paused: true, rate: 1, ready: true, loading: false, seekToken: 'fixture-seek' };
    const qa = window.__retryQA = { calls: [], mode: 'resolve', error: '处理超时，请重试。', pending: [], recording: false };
    qa.emit = patch => { player = { ...player, ...patch }; listeners.player.forEach(fn => fn({ ...player })); };
    const listen = kind => fn => { listeners[kind].push(fn); return () => { listeners[kind] = listeners[kind].filter(item => item !== fn); }; };
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) } });
    window.MediaRecorder = class {
      static isTypeSupported() { return true; }
      constructor(_stream, options) { this.mimeType = options?.mimeType || 'audio/mp4'; this.state = 'inactive'; }
      start() { this.state = 'recording'; qa.recording = true; }
      stop() { this.state = 'inactive'; qa.recording = false; this.ondataavailable?.({ data: new Blob(['explicit recorder fixture'], { type: this.mimeType }) }); this.onstop?.(); }
    };
    window.tingju = {
      snapshot: async () => structuredClone(data),
      onPlayer: listen('player'), onVideo: listen('video'), onJob: listen('job'),
      navigate: async (url, provider) => {
        qa.calls.push({ type: 'navigate', url, provider });
        if (qa.mode === 'reject') throw new Error(qa.error);
        if (qa.mode === 'hold') await new Promise((resolve, reject) => qa.pending.push({ resolve, reject }));
      },
      setViewMode: async () => {}, setBrowserBounds: async () => {}, browserBack: async () => {}, stopSpeech: async () => {},
      player: async command => {
        qa.calls.push({ type: 'player', command });
        if (command.type === 'seek') return { seekToken: 'fixture-seek', time: command.time, paused: command.play === false };
      },
      prepareVideo: async () => structuredClone(video),
      saveVideo: async (next, mode) => { if (mode === 'progress') { data.videos = data.videos.map(record => record.id === next.id ? { ...record, ...next } : record); return; } data.videos = [structuredClone(next)]; return next; },
      cancelJob: async () => {},
    };
  });
  const init = async () => {
    await page.goto('http://127.0.0.1:51799/');
    await page.locator('.recent-strip button').waitFor();
    await page.evaluate(() => window.__retryQA.emit({ ready: true, loading: false }));
    await page.getByRole('button', { name: '开始精听', exact: true }).waitFor();
  };
  const learn = async () => {
    await page.getByRole('button', { name: '开始精听', exact: true }).click();
    await page.locator('.current-english').waitFor();
  };
  const search = async url => {
    await page.getByRole('textbox', { name: /搜索 .* 或粘贴链接/ }).fill(url);
    await page.getByRole('button', { name: '搜索', exact: true }).click();
  };
  const navigations = () => page.evaluate(() => window.__retryQA.calls.filter(call => call.type === 'navigate'));
  const resetCalls = () => page.evaluate(() => { window.__retryQA.calls.length = 0; });
  const bannerRetry = () => page.getByRole('alert').getByRole('button', { name: '重试', exact: true });
  const playerRetry = () => page.locator('.player-load-status button');
  const pass = async name => {
    await page.screenshot({ path: path.join(qa, name + '.png'), fullPage: true });
    checks.push(name); console.log('PASS ' + name);
  };
  const expectNavigation = async (url, count = 1) => {
    await page.waitForFunction(expected => window.__retryQA.calls.filter(call => call.type === 'navigate').length >= expected, count);
    const calls = await navigations();
    assert.equal(calls.length, count, 'Retry should issue exactly one navigation');
    assert.equal(calls.at(-1).url, url, 'Retry must retain the requested target URL');
  };
  const oldURL = 'https://www.youtube.com/watch?v=abcdefghijk';
  const requestedURL = 'https://www.youtube.com/watch?v=lmnopqrstuv';

  await init();
  await page.evaluate(() => { window.__retryQA.mode = 'reject'; });
  await search(requestedURL);
  await bannerRetry().waitFor();
  assert.equal(await bannerRetry().isVisible(), true);
  assert.equal(await playerRetry().count(), 0, 'This reproducer needs the stale ready player');
  await resetCalls();
  await page.evaluate(() => { window.__retryQA.mode = 'resolve'; });
  await bannerRetry().click();
  await expectNavigation(requestedURL);
  await page.getByRole('alert').waitFor({ state: 'detached' });
  await pass('search-timeout-old-ready-retries-original-target');

  await init();
  await page.evaluate(() => { window.__retryQA.emit({ ready: false, loading: true }); window.__retryQA.mode = 'reject'; });
  await page.locator('.recent-strip button').click();
  await bannerRetry().waitFor();
  assert.equal(await playerRetry().isVisible(), true);
  await page.screenshot({ path: path.join(qa, 'learning-timeout-visible-retry.png'), fullPage: true });
  await resetCalls();
  await page.evaluate(() => { window.__retryQA.mode = 'resolve'; });
  await bannerRetry().click();
  await expectNavigation(oldURL);
  await pass('learning-timeout-loading-state-has-working-retry');

  await init(); await learn();
  await page.evaluate(() => window.__retryQA.emit({ ready: true, loading: false, error: '视频页面加载超时，请检查网络后重试。' }));
  await playerRetry().waitFor();
  await resetCalls(); await playerRetry().click();
  await expectNavigation(oldURL);
  await pass('ready-player-with-error-explicit-reload-navigates');

  await init();
  await page.evaluate(() => window.__retryQA.emit({ ready: false, loading: false, error: undefined }));
  await playerRetry().waitFor();
  assert.equal(await playerRetry().isVisible(), true);
  await resetCalls(); await playerRetry().click();
  await expectNavigation(oldURL);
  await pass('unready-video-without-error-has-working-reload');

  await init();
  await page.evaluate(() => { window.__retryQA.mode = 'hold'; window.__retryQA.emit({ ready: false, loading: true }); });
  await playerRetry().waitFor();
  await resetCalls();
  // Two synchronous DOM clicks also exercise the ref lock before React renders disabled.
  await playerRetry().evaluate(button => { button.click(); button.click(); });
  await expectNavigation(oldURL);
  await page.waitForFunction(() => window.__retryQA.pending.length === 1);
  assert.equal(await playerRetry().isDisabled(), true);
  await page.evaluate(() => { window.__retryQA.pending[0].resolve(); });
  await page.waitForFunction(() => !document.querySelector('.player-load-status button').disabled);
  assert.equal((await navigations()).length, 1);
  await pass('loading-retry-double-click-starts-one-request');

  await init();
  await page.evaluate(() => { window.__retryQA.mode = 'hold'; });
  await search(requestedURL);
  await page.waitForFunction(() => window.__retryQA.pending.length === 1);
  await page.evaluate(() => { window.__retryQA.mode = 'reject'; window.__retryQA.error = '新目标加载超时，请重试。'; });
  await page.getByRole('button', { name: '浏览 Bilibili', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: '新目标加载超时' }).waitFor();
  await page.evaluate(() => window.__retryQA.pending[0].reject(new Error('旧目标加载超时，请重试。')));
  await page.waitForFunction(() => !document.querySelector('button[aria-label="搜索"]').disabled);
  assert.match(await page.getByRole('alert').innerText(), /新目标加载超时/);
  assert.doesNotMatch(await page.getByRole('alert').innerText(), /旧目标/);
  await resetCalls();
  await page.evaluate(() => { window.__retryQA.mode = 'resolve'; });
  await bannerRetry().click();
  await expectNavigation('https://www.bilibili.com/');
  await pass('late-navigation-timeout-preserves-new-target-retry');

  await init();
  await page.evaluate(() => { window.__retryQA.mode = 'reject'; });
  await search(requestedURL);
  await bannerRetry().waitFor();
  await page.evaluate(() => { window.__retryQA.mode = 'resolve'; window.__retryQA.emit({ ready: false, loading: true }); });
  await playerRetry().waitFor(); await resetCalls();
  await playerRetry().click(); await expectNavigation(requestedURL);
  await pass('player-retry-uses-failed-target-instead-of-stale-url');

  await init(); await learn();
  await page.getByRole('button', { name: '原声跟读', exact: true }).click();
  await page.getByRole('button', { name: '开始录音', exact: true }).click();
  await page.waitForFunction(() => window.__retryQA.recording);
  await page.evaluate(() => window.__retryQA.emit({ ready: false, loading: false, error: '录音中的测试超时，请重试。' }));
  await bannerRetry().waitFor(); await playerRetry().waitFor();
  assert.equal(await bannerRetry().isDisabled(), true);
  assert.equal(await playerRetry().isDisabled(), true);
  await resetCalls();
  await bannerRetry().evaluate(button => button.click());
  await playerRetry().evaluate(button => button.click());
  assert.equal((await navigations()).length, 0);
  await page.getByRole('button', { name: /停止录音/ }).click();
  await page.waitForFunction(() => !document.querySelector('.player-load-status button').disabled);
  await playerRetry().click(); await expectNavigation(oldURL);
  await pass('recording-blocks-both-retries-until-stopped');

  assert.deepEqual(pageErrors, [], 'Renderer produced unhandled errors');
} catch (error) {
  failure = error;
  if (page) await page.screenshot({ path: path.join(qa, 'failure.png'), fullPage: true }).catch(() => {});
} finally {
  await browser.close();
  const report = {
    scope: 'Chromium renderer DOM with controlled navigation and recorder fixtures; no real provider, native network, microphone, Keychain or installed-app claim.',
    command: `${process.execPath} scripts/check-video-retry.mjs`,
    sourceSHA256: sources, passed: !failure, checks, pageErrors,
    ...(failure ? { failure: String(failure.stack || failure) } : {}),
  };
  await writeFile(path.join(qa, 'result.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ passed: report.passed, checks: checks.length, report: path.join(qa, 'result.json') }));
}
if (failure) throw failure;
