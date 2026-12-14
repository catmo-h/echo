import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { build } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PracticePanel } from '../src/renderer/Practice';
import { clipBrowserRect } from '../src/renderer/browserBounds';
import type { Studio } from '../src/renderer/useStudio';
import type { Caption, PlayerCommand, PlayerState, SavedSentence, SeekReceipt, TingjuBridge, VideoRecord } from '../src/shared/types';

const caption: Caption = { id: 'same-id', start: 8, end: 13, text: 'Private English answer', translation: '只应主动展开的中文答案', source: 'youtube' };
const video: VideoRecord = { id: 'abcdefghijk', url: 'https://www.youtube.com/watch?v=abcdefghijk', title: 'Test fixture', captions: [caption], position: 42, speed: 0.75, subtitleMode: 'hidden', updatedAt: 0 };
const player: PlayerState = { videoId: video.id, url: video.url, title: video.title, time: 0, duration: 100, paused: true, rate: 1, ready: true };

for (const language of ['none', 'english', 'translation', 'both'] as const) {
  test(`review answer independently respects ${language} reveal`, () => {
    const english = language === 'english' || language === 'both';
    const translation = language === 'translation' || language === 'both';
    const studio = { video, selectedCaption: caption, learning: { mode: 'review', subtitleMode: 'both', phase: 'waiting', reveal: { captionId: caption.id, english, translation } }, snapshot: { saved: [] } } as unknown as Studio;
    const html = renderToStaticMarkup(createElement(PracticePanel, { studio }));
    assert.equal(html.includes(caption.text), english);
    assert.equal(html.includes(caption.translation), translation);
  });
}

test('native browser clip excludes the topbar after scrolling while preserving horizontal extent', () => {
  const slot = { x: 240, y: -80, width: 720, height: 400 };
  const clip = clipBrowserRect(slot, { x: 0, y: 0, width: 1360, height: 900 }, [{ rect: { x: 208, y: 80, width: 760, height: 820 }, x: false, y: true }]);
  assert.deepEqual(clip, { x: 240, y: 80, width: 720, height: 240 });
  assert.equal(slot.y, -80);
});
test('native browser clip intersects nested scroll regions and becomes empty off screen', () => {
  const viewport = { x: 0, y: 0, width: 1360, height: 900 };
  assert.deepEqual(clipBrowserRect({ x: 0, y: 0, width: 800, height: 500 }, viewport, [
    { rect: { x: 200, y: 80, width: 800, height: 700 }, x: true, y: true },
    { rect: { x: 240, y: 100, width: 500, height: 300 }, x: true, y: true },
  ]), { x: 240, y: 100, width: 500, height: 300 });
  assert.equal(clipBrowserRect({ x: 0, y: -500, width: 800, height: 400 }, viewport, []).height, 0);
});

// The production hook runs against a deterministic hook scheduler and the actual
// bridge contract. This tests asynchronous state transitions without a GUI or
// claiming that a mocked player proves YouTube playback or microphone access.
let hookBundle: string;
before(async () => {
  const result = await build({ entryPoints: ['src/renderer/useStudio.ts'], bundle: true, write: false, platform: 'node', format: 'cjs', plugins: [{
    name: 'hook-scheduler', setup(builder) {
      builder.onResolve({ filter: /^react$/ }, () => ({ path: 'react', namespace: 'test-hooks' }));
      builder.onLoad({ filter: /.*/, namespace: 'test-hooks' }, () => ({ contents: 'export const {useState,useRef,useCallback,useEffect,useMemo}=globalThis.__hooks;' }));
    },
  }] });
  hookBundle = result.outputFiles[0].text;
});

function harness(videos: VideoRecord[] = [structuredClone(video)]) {
  type Slot = { value?: any; dependencies?: unknown[]; cleanup?: () => void };
  const slots: Slot[] = [], effects: (() => void)[] = [];
  let cursor = 0, dirty = false, current: Studio;
  const differs = (slot: Slot, dependencies: unknown[]) => !slot.dependencies || dependencies.some((value, index) => !Object.is(value, slot.dependencies![index]));
  const hooks = {
    useState(initial: unknown) { const index = cursor++; if (!slots[index]) slots[index] = { value: typeof initial === 'function' ? initial() : initial }; return [slots[index].value, (value: any) => { slots[index].value = typeof value === 'function' ? value(slots[index].value) : value; dirty = true; }]; },
    useRef(initial: unknown) { const index = cursor++; return (slots[index] ??= { value: { current: initial } }).value; },
    useCallback(fn: unknown, dependencies: unknown[]) { const slot = slots[cursor++] ??= {}; if (differs(slot, dependencies)) { slot.value = fn; slot.dependencies = dependencies; } return slot.value; },
    useMemo(fn: () => unknown, dependencies: unknown[]) { const slot = slots[cursor++] ??= {}; if (differs(slot, dependencies)) { slot.value = fn(); slot.dependencies = dependencies; } return slot.value; },
    useEffect(fn: () => void | (() => void), dependencies: unknown[]) { const slot = slots[cursor++] ??= {}; if (differs(slot, dependencies)) { slot.dependencies = dependencies; effects.push(() => { slot.cleanup?.(); slot.cleanup = fn() || undefined; }); } },
  };
  let onPlayer: (value: PlayerState) => void = () => {};
  let onVideo: (value: VideoRecord) => void = () => {};
  let seekToken = 'initial', seekCount = 0;
  const calls: PlayerCommand[] = [], saved: VideoRecord[] = [];
  const bridge = {
    snapshot: async () => ({ videos: structuredClone(videos), saved: [], recordings: [], settings: {} }),
    onVideo: (fn: typeof onVideo) => { onVideo = fn; return () => {}; }, onJob: () => () => {}, onPlayer: (fn: typeof onPlayer) => { onPlayer = fn; return () => {}; },
    player: async (command: PlayerCommand) => {
      calls.push(structuredClone(command));
      if (command.type === 'seek') { seekToken = `seek-${++seekCount}`; return { seekToken, time: command.time, paused: !command.play }; }
    },
    navigate: async () => {}, prepareVideo: async () => structuredClone(videos[0]),
    saveVideo: async (value: VideoRecord) => { saved.push(structuredClone(value)); },
  } as unknown as TingjuBridge;
  const module = { exports: {} as { useStudio: () => Studio } };
  runInNewContext(hookBundle, { module, exports: module.exports, __hooks: hooks, crypto: { randomUUID }, console, structuredClone,
    setTimeout: () => 1, clearTimeout: () => {}, window: { tingju: bridge, addEventListener: () => {}, removeEventListener: () => {} } });
  const render = () => { cursor = 0; dirty = false; current = module.exports.useStudio(); effects.splice(0).forEach(effect => effect()); };
  const settle = async () => { for (let i = 0; i < 12; i++) { await Promise.resolve(); if (dirty) render(); } };
  render();
  return { bridge, calls, saved, settle, get studio() { if (dirty) render(); return current; }, emitVideo(value: VideoRecord) { onVideo(value); }, emit(value: Partial<PlayerState> = {}) { onPlayer({ ...player, seekToken, ...value }); }, close() { slots.forEach(slot => slot.cleanup?.()); } };
}

test('a bridge navigation timeout retries the requested URL even while the old player is ready', async () => {
  const h = harness(); const target = 'https://www.youtube.com/watch?v=lmnopqrstuv';
  const urls: string[] = []; let fail = true;
  try {
    await h.settle(); h.emit();
    h.bridge.navigate = async url => { urls.push(url); if (fail) throw Error('处理超时，请重试。'); };
    await h.studio.navigate(target); await h.settle();
    assert.match(h.studio.error, /处理超时，请重试。/); assert.ok(h.studio.errorRetry);
    fail = false; await h.studio.runRetry(h.studio.errorRetry!); await h.settle();
    assert.deepEqual(urls, [target, target]); assert.equal(h.studio.error, '');
  } finally { h.close(); }
});

test('a superseded browse navigation cannot publish its late timeout or retry target', async () => {
  const h = harness(); let reject!: (cause: Error) => void;
  try {
    await h.settle();
    h.bridge.navigate = async url => { if (url === video.url) await new Promise<void>((_, r) => { reject = r; }); };
    const old = h.studio.navigate(video.url);
    await h.studio.navigate('https://www.youtube.com/watch?v=lmnopqrstuv');
    reject(Error('Old navigation timeout')); await old; await h.settle();
    assert.equal(h.studio.error, ''); assert.equal(h.studio.errorRetry, null);
  } finally { h.close(); }
});

test('retrying a failed restoration finishes the pending restore before saving progress', async () => {
  const h = harness(); const original = h.bridge.player; let fail = true;
  try {
    await h.settle(); h.emit();
    h.bridge.player = async (command, id) => {
      if (command.type === 'seek' && fail) throw Error('视频跳转等待超时，请重试或重新加载视频。');
      return original(command, id);
    };
    await h.studio.begin(video.id); h.emit(); await h.settle(); await h.settle();
    assert.ok(h.studio.errorRetry); h.emit({ time: 0 }); await h.settle();
    assert.equal(h.saved.length, 0, 'failed restore must protect the saved position');
    fail = false; await h.studio.runRetry(h.studio.errorRetry!); await h.settle();
    h.emit({ time: 43 }); await h.settle();
    assert.equal(h.saved.at(-1)?.position, 43, 'successful retry must release the restore guard');
  } finally { h.close(); }
});

test('a ready video restores progress and speed even when caption preparation is still pending', async () => {
  const h = harness([{ ...video, captions: [] }]);
  try {
    await h.settle();
    let finish!: (video: VideoRecord) => void;
    h.bridge.prepareVideo = () => new Promise(resolve => { finish = resolve; });
    h.emit(); const beginning = h.studio.begin(video.id); h.emit(); await h.settle();
    assert.deepEqual(h.calls, [{ type: 'pause' }, { type: 'rate', rate: 0.75 }, { type: 'seek', time: 42, play: false }]);
    finish({ ...video, captions: [] }); await beginning; await h.settle();
    h.emit({ time: 48 }); await h.settle();
    assert.equal(h.saved.at(-1)?.position, 48);
  } finally { h.close(); }
});

test('retrying a cached video with a failed player reloads and preserves its stored preferences', async () => {
  const h = harness();
  const navigations: string[] = [];
  try {
    await h.settle();
    h.bridge.navigate = async url => { navigations.push(url); };
    h.bridge.prepareVideo = async () => { throw new Error('Cached captions must not be regenerated'); };
    h.emit({ ready: false, time: 0, error: 'YouTube 加载失败' });
    await h.studio.begin(video.id);
    assert.deepEqual(navigations, [video.url]);
    assert.equal(h.studio.learning.subtitleMode, 'hidden');
    assert.equal(h.studio.learning.speed, 0.75);
    assert.equal(h.saved.length, 0, 'failed player time must not overwrite stored position');
    h.emit({ ready: true }); await h.settle();
    assert.deepEqual(h.calls, [{ type: 'pause' }, { type: 'rate', rate: 0.75 }, { type: 'seek', time: 42, play: false }]);
  } finally { h.close(); }
});

test('Bilibili part two restores its own record without falling back to YouTube', async () => {
  const bili={...video,id:'bilibili:BV1xx411c7mD:p2',url:'https://www.bilibili.com/video/BV1xx411c7mD/?p=2',title:'Bilibili part two fixture'};
  const h=harness([bili]);const navigations:string[]=[];
  try {
    await h.settle();h.bridge.navigate=async url=>{navigations.push(url);};
    await h.studio.begin(bili.id);
    assert.deepEqual(navigations,[bili.url]);
    h.emit({videoId:bili.id,url:bili.url});await h.settle();
    assert.equal(h.studio.selectedId,bili.id);
    assert.equal(h.studio.learning.subtitleMode,'hidden');
    assert.deepEqual(h.calls,[{type:'pause'},{type:'rate',rate:0.75},{type:'seek',time:42,play:false}]);
  }finally{h.close();}
});

test('native navigation failures remain dismissible and a new load permits a fresh failure', async () => {
  const h = harness();
  try {
    await h.settle();
    const failure = { ready: false, loading: false, error: 'YouTube 加载超时，请重试。' };
    h.emit(failure); assert.equal(h.studio.error, failure.error);
    h.studio.setError(''); h.emit(failure); assert.equal(h.studio.error, '');
    h.emit({ ready: false, loading: true }); h.emit(failure);
    assert.equal(h.studio.error, failure.error);
    h.emit({ ready: false, loading: true }); assert.equal(h.studio.error, '');
    h.studio.setError('字幕翻译失败'); h.emit({ ready: true });
    assert.equal(h.studio.error, '字幕翻译失败', 'player recovery must not dismiss an unrelated error');
  } finally { h.close(); }
});

test('navigation failure during a loop is not discarded as an old seek frame', async () => {
  const h = harness();
  try {
    await h.settle(); h.emit(); await h.studio.begin(video.id); h.emit(); await h.settle();
    h.studio.loop(caption); await h.settle();
    h.emit({ ready: false, seekToken: undefined, error: '播放器页面已中断，请重试。' });
    assert.equal(h.studio.player.ready, false);
    assert.equal(h.studio.error, '播放器页面已中断，请重试。');
  } finally { h.close(); }
});

test('failed caption preparation releases restoration so another YouTube video can become active', async () => {
  const nextVideo = { ...video, id: 'lmnopqrstuv' };
  const h = harness([{ ...video, captions: [] }, nextVideo]);
  try {
    await h.settle(); h.bridge.prepareVideo = async () => { throw new Error('Caption fixture failed'); };
    h.emit(); await h.studio.begin(video.id); h.emit({ videoId: nextVideo.id }); await h.settle();
    assert.equal(h.studio.selectedId, nextVideo.id);
  } finally { h.close(); }
});

test('queued commands for an earlier video never seek the newly selected video', async () => {
  const nextVideo = { ...video, id: 'lmnopqrstuv' };
  const h = harness([video, nextVideo]);
  try {
    await h.settle(); h.emit(); await h.studio.begin(video.id);
    let release!: () => void;
    h.bridge.player = async command => { h.calls.push(structuredClone(command)); if (command.type === 'pause') await new Promise<void>(resolve => { release = resolve; }); };
    const pending = h.studio.commands([{ type: 'pause' }, { type: 'seek', time: 77, play: true }]);
    await h.settle(); await h.studio.begin(nextVideo.id); release(); await pending;
    assert.deepEqual(h.calls, [{ type: 'pause' }]);
  } finally { h.close(); }
});

test('starting practice cancels a queued progress restoration', async () => {
  const h = harness();
  try {
    await h.settle(); h.emit(); await h.studio.begin(video.id);
    let release!: () => void;
    h.bridge.player = async command => { h.calls.push(structuredClone(command)); if (command.type === 'pause') await new Promise<void>(resolve => { release = resolve; }); };
    h.emit(); await h.settle(); h.studio.practice('dictation', caption); release(); await h.settle();
    assert.equal(h.calls.some(command => command.type === 'seek' && command.time === 42), false);
    assert.equal(h.calls.some(command => command.type === 'seek' && command.time === 8 && command.play), true);
    assert.equal(h.studio.learning.mode, 'dictation');
  } finally { h.close(); }
});

test('recording blocks original playback and caption replacement, including native player events', async () => {
  const h = harness();
  try {
    await h.settle(); h.emit(); await h.studio.begin(video.id); h.studio.jump(caption); await h.settle(); h.calls.length = 0;
    h.studio.setIsRecording(true);
    await h.studio.commands([{ type: 'play' }]);
    h.studio.endLoop(); h.emit({ paused: false }); await h.settle();
    assert.deepEqual(h.calls, [{ type: 'pause' }]);
    await assert.rejects(h.studio.persistVideo(video), /停止录音/);
    await assert.rejects(h.studio.regenerate(), /停止录音/);
    await assert.rejects(h.studio.importCaptions(), /停止录音/);
  } finally { h.close(); }
});

test('caption persistence failure leaves the old caption intact; successful edits stop stale practice ranges', async () => {
  const h = harness();
  try {
    await h.settle(); h.emit(); await h.studio.begin(video.id); h.studio.practice('shadow', caption); await h.settle();
    const edited = { ...video, captions: [{ ...caption, start: 10, end: 15 }] };
    h.bridge.saveVideo = async () => { throw new Error('Disk fixture full'); };
    await assert.rejects(h.studio.persistVideo(edited), /Disk fixture full/);
    assert.equal(h.studio.video?.captions[0].start, 8);
    h.bridge.saveVideo = async () => {};
    await h.studio.persistVideo(edited); await h.settle();
    assert.equal(h.studio.video?.captions[0].start, 10);
    assert.equal(h.studio.learning.mode, 'watch');
    assert.equal(h.studio.learning.range, undefined);
    assert.deepEqual(h.calls.slice(-2), [{ type: 'pause', clearStop: true }, { type: 'rate', rate: 0.75 }]);
  } finally { h.close(); }
});

for (const resegmented of [false, true]) {
  test(`saved review uses its text, translation and timing snapshot after ${resegmented ? 'resegmentation' : 'an edit with the same ID'}`, async () => {
    const latest = { ...caption, id: resegmented ? 'new-segment' : caption.id, text: 'Later edited English', translation: '后来的翻译', start: 25, end: 30 };
    const h = harness([{ ...video, captions: [latest] }]);
    const saved: SavedSentence = { id: 'saved-fixture', videoId: video.id, videoTitle: video.title, url: video.url, caption: structuredClone(caption), familiarity: 'new', createdAt: 1 };
    try {
      await h.settle(); h.emit();
      h.bridge.prepareVideo = async () => { throw new Error('Review must not fetch or translate an already saved snapshot'); };
      await h.studio.begin(video.id, saved, true);
      assert.equal(h.studio.learning.mode, 'review', 'answers must be hidden before the first ready player event');
      assert.equal(h.studio.learning.reveal, undefined);
      h.emit(); await h.settle();
      assert.equal(h.studio.selectedCaption?.text, caption.text);
      assert.equal(h.studio.selectedCaption?.translation, caption.translation);
      assert.equal(h.studio.learning.range?.start, 8);
      assert.equal(h.studio.learning.range?.end, 13);
      assert.equal(h.calls.some(command => command.type === 'seek' && command.time === 8 && command.play), true);
      assert.equal(h.studio.transcriptCaptions.find(item => item.id === caption.id)?.text, caption.text);
      assert.equal(h.studio.video?.captions[0].text, latest.text, 'review must not overwrite the canonical transcript');
      assert.equal(h.studio.video?.captions.length, 1, 'review must not insert a stale segment into stored captions');
      h.emit({ time: 8, paused: false }); h.emit({ time: 13, paused: false }); await h.settle();
      assert.equal(h.studio.learning.phase, 'waiting', 'practice must stop at the saved boundary, not the new boundary');
      h.studio.endPractice(); await h.settle();
      assert.equal(h.studio.transcriptCaptions[0].text, latest.text, 'normal viewing returns to the canonical transcript');
    } finally { h.close(); }
  });
}

test('a short practice waits for seek completion, ignores old frames, and accepts an already-paused boundary', async () => {
  const short = { ...caption, start: 10, end: 10.05 };
  const h = harness([{ ...video, captions: [short] }]);
  try {
    await h.settle(); h.emit(); await h.studio.begin(video.id); h.emit(); await h.settle();
    let complete!: (receipt: SeekReceipt) => void;
    h.bridge.player = async command => {
      h.calls.push(structuredClone(command));
      if (command.type === 'seek') return new Promise<SeekReceipt>(resolve => { complete = resolve; });
    };
    h.studio.practice('dictation', short); await h.settle();
    h.emit({ time: 10.2, paused: false, seekToken: 'short-seek' }); await h.settle();
    assert.equal(h.studio.learning.phase, 'seeking', 'clock events cannot impersonate seek completion');
    complete({ seekToken: 'short-seek', time: 10, paused: false }); await h.settle();
    h.emit({ time: 80, paused: false, seekToken: 'old-seek' }); await h.settle();
    assert.equal(h.studio.learning.phase, 'playing');
    assert.notEqual(h.studio.player.time, 80, 'old frames cannot overwrite the visible playback clock');
    h.emit({ time: 10.2, paused: true, seekToken: 'short-seek' }); await h.settle();
    assert.equal(h.studio.learning.phase, 'waiting', 'no frame within the 50ms sentence is required');
    assert.equal(h.calls.some(command => command.type === 'seek' && command.stopAt === 10.05), true);
  } finally { h.close(); }
});

test('manual loop pause suppresses a boundary already in flight before the pause command resolves', async () => {
  const h = harness();
  try {
    await h.settle(); h.emit(); await h.studio.begin(video.id); h.emit(); await h.settle();
    h.studio.loop(caption); await h.settle();
    const token = h.studio.learning.seekToken!;
    const before = h.calls.filter(command => command.type === 'seek').length;
    const original = h.bridge.player;
    let finish!: () => void;
    h.bridge.player = async command => {
      if (command.type !== 'pause') return original(command);
      h.calls.push(structuredClone(command));
      return new Promise<void>(resolve => { finish = resolve; });
    };
    const pause = h.studio.commands([{ type: 'pause' }]);
    assert.equal(h.studio.learning.manualPaused, true, 'intent is applied when queued, not after native response');
    h.emit({ time: caption.end, paused: true, seekToken: token, boundaryReached: true }); await h.settle();
    assert.equal(h.calls.filter(command => command.type === 'seek').length, before);
    finish(); await pause; h.bridge.player = original;
    await h.studio.commands([{ type: 'play' }]);
    h.emit({ time: caption.end, paused: true, seekToken: token, boundaryReached: true }); await h.settle();
    assert.equal(h.calls.filter(command => command.type === 'seek').length, before + 1);
    assert.equal(h.calls.filter(command => command.type === 'seek').at(-1)?.stopAt, caption.end);
  } finally { h.close(); }
});

test('play at a completed practice boundary replays the target instead of continuing beyond it', async () => {
  const h = harness();
  try {
    await h.settle(); h.emit(); await h.studio.begin(video.id); h.emit(); await h.settle();
    h.studio.practice('dictation', caption); await h.settle();
    h.emit({ time: caption.end, paused: true }); await h.settle();
    assert.equal(h.studio.learning.phase, 'waiting');
    h.studio.togglePlayback(); await h.settle();
    assert.deepEqual(h.calls.at(-1), { type: 'seek', time: caption.start, play: true, stopAt: caption.end });
  } finally { h.close(); }
});

test('previous and next sentence shortcuts use neighboring timestamps in pauses and at transcript edges', async () => {
  const captions = [
    { ...caption, id: 'first', start: 1.2, end: 3.36 },
    { ...caption, id: 'second', start: 5.318, end: 7.974 },
    { ...caption, id: 'third', start: 7.974, end: 15.733 },
    { ...caption, id: 'fourth', start: 16.881, end: 18.881 },
  ];
  const h = harness([{ ...video, captions, position: 0 }]);
  try {
    await h.settle(); h.emit(); await h.studio.begin(video.id); h.emit(); await h.settle();
    for (const [time, previous, next] of [
      [0, 1.2, 1.2], [3.36, 1.2, 5.318], [4.5, 1.2, 5.318],
      [9, 5.318, 16.881], [15.733, 7.974, 16.881], [16.3, 7.974, 16.881],
      [19, 16.881, 16.881],
    ]) {
      for (const direction of [-1, 1]) {
        h.emit({ time, paused: true }); await h.settle(); h.calls.length = 0;
        h.studio.nextCaption(direction); await h.settle();
        assert.deepEqual(h.calls.at(-1), { type: 'seek', time: direction < 0 ? previous : next, play: true }, `time ${time}, direction ${direction}`);
      }
    }
  } finally { h.close(); }
});

test('practice sentence shortcuts use the active target even after its playback boundary', async () => {
  const captions = [
    { ...caption, id: 'first', start: 1, end: 3 },
    { ...caption, id: 'second', start: 5, end: 7 },
    { ...caption, id: 'third', start: 9, end: 11 },
  ];
  const h = harness([{ ...video, captions, position: 0 }]);
  try {
    await h.settle(); h.emit(); await h.studio.begin(video.id); h.emit(); await h.settle();
    h.studio.practice('dictation', captions[1]); await h.settle();
    h.emit({ time: 7, paused: true }); await h.settle();
    assert.equal(h.studio.learning.phase, 'waiting');
    h.studio.nextCaption(1); await h.settle();
    assert.equal(h.studio.learning.mode, 'dictation');
    assert.deepEqual(h.calls.at(-1), { type: 'seek', time: 9, play: true, stopAt: 11 });
  } finally { h.close(); }
});


test('English partials are learnable while preparation waits, and later Chinese preserves the selected sentence and preferences', async () => {
  const h = harness([{ ...video, captions: [] }]);
  try {
    await h.settle(); let finish!: (video: VideoRecord) => void;
    h.bridge.prepareVideo = () => new Promise(resolve => { finish = resolve; });
    h.emit(); const beginning = h.studio.begin(video.id); h.emit({time:8}); await h.settle();
    const partial = {...video, captionStatus:'translating' as const, captions:[{...caption,translation:''}]};
    h.emitVideo(partial); await h.settle(); h.emit({time:8}); await h.settle();
    assert.equal(h.studio.loading,true);assert.equal(h.studio.transcriptCaptions[0].text,caption.text);assert.equal(h.studio.transcriptCaptions[0].translation,'');
    h.studio.jump(h.studio.transcriptCaptions[0]); await h.settle();assert.equal(h.calls.at(-1)?.type,'seek');
    const before = h.studio.learning.subtitleMode;
    h.emitVideo({...video,captionStatus:'ready',position:0,speed:1,subtitleMode:'both'}); await h.settle();
    assert.equal(h.studio.transcriptCaptions[0].translation,caption.translation);assert.equal(h.studio.learning.subtitleMode,before);assert.equal(h.studio.video?.speed,.75);
    finish({...video,captionStatus:'ready'});await beginning;
  } finally {h.close();}
});

test('reopening unfinished captions reads stored content only while explicit continuation and repair use distinct paths', async () => {
  const partial = {...video,captionStatus:'translating' as const,captions:[{...caption,translation:''}]};
  const h=harness([partial]);const forces:Array<boolean|undefined>=[];
  try {
    await h.settle();h.bridge.prepareVideo=async(_id,force)=>{forces.push(force);return {...video,captionStatus:'ready'};};h.emit();
    await h.studio.begin(video.id);await h.settle();assert.deepEqual(forces,[],'opening an unfinished lesson must not auto-run model requests');
    assert.equal(h.studio.transcriptCaptions[0].text,caption.text);
    await h.studio.retryCaptions();await h.settle();assert.equal(forces.at(-1),false);
    await h.studio.regenerate();await h.settle();assert.equal(forces.at(-1),true);
  } finally {h.close();}
});

test('opening a lesson already at zero avoids an unnecessary MSE seek while still pausing and restoring speed',async()=>{
 const h=harness([{...structuredClone(video),position:0}]);
 try{
  await h.settle();const original=h.bridge.player;
  h.bridge.player=async(command,id)=>{if(command.type==='seek'&&command.time===0)throw Error('Synthetic zero-seek stall');return original(command,id);};
  await h.studio.begin(video.id);h.emit({time:0,paused:false});await h.settle();await h.settle();
  assert.equal(h.studio.error,'');assert.ok(h.calls.some(c=>c.type==='pause'));assert.ok(h.calls.some(c=>c.type==='rate'&&c.rate===.75));
  assert.equal(h.calls.some(c=>c.type==='seek'),false);
 }finally{h.close();}
});
test('a zero saved position still seeks when the actual video is away from the start',async()=>{
 const h=harness([{...structuredClone(video),position:0}]);
 try{await h.settle();await h.studio.begin(video.id);h.emit({time:17,paused:true});await h.settle();await h.settle();assert.ok(h.calls.some(c=>c.type==='seek'&&c.time===0&&c.play===false));}
 finally{h.close();}
});

test('adding a bilingual window preserves the media clock, highlighted sentence, A/B loop and practice', async () => {
 const second={...caption,id:'next',start:20,end:24};
 const prefix:VideoRecord={...video,position:0,captionStatus:'translating',captionPreparedUntil:192,captions:[caption,second]};
 const h=harness([prefix]);
 try {
  await h.settle();h.emit();await h.studio.begin(video.id);h.emit();await h.settle();
  h.emit({time:9,paused:false,duration:600});await h.settle();
  const initial=h.studio.player;
  h.emitVideo({...prefix,captionPreparedUntil:375,captions:[...prefix.captions,{...caption,id:'later',start:370,end:375}]});
  await h.settle();
  assert.equal(h.studio.caption?.id,caption.id);
  assert.equal(h.studio.player,initial);
  h.studio.loop(caption,second);await h.settle();
  const loop=h.studio.learning,calls=h.calls.length;
  assert.equal(loop.range?.kind,'segment');
  h.emitVideo({...prefix,captionPreparedUntil:555,captions:[...h.studio.transcriptCaptions,{...caption,id:'third',start:554,end:555}]});
  await h.settle();
  assert.equal(h.studio.learning,loop);assert.equal(h.calls.length,calls);
  h.studio.practice('dictation',second);await h.settle();
  const practice=h.studio.learning,practiceCalls=h.calls.length;
  h.emitVideo({...prefix,captionStatus:'ready',captionPreparedUntil:599,captions:[...h.studio.transcriptCaptions,{...caption,id:'tail',start:598,end:599}]});
  await h.settle();
  assert.equal(h.studio.learning,practice);assert.equal(h.studio.caption?.id,second.id);
  assert.equal(h.calls.length,practiceCalls);assert.equal(h.studio.transcriptCaptions.length,5);
 } finally {h.close();}
});

test('an unprepared seek shows a pending state until the new batch covers the actual player position',async()=>{
 const prefix:VideoRecord={...video,position:0,captionStatus:'translating',captionPreparedUntil:192};
 const h=harness([prefix]);
 try{
  await h.settle();h.emit();await h.studio.begin(video.id);h.emit();await h.settle();
  await h.studio.commands([{type:'seek',time:360,play:false}]);
  h.emit({time:360,duration:600});await h.settle();
  assert.equal(h.studio.captionsPendingHere,true);
  assert.equal(h.studio.selectedCaption,null);assert.equal(h.studio.player.time,360);assert.equal(h.studio.error,'');
  h.emitVideo({...prefix,captionPreparedUntil:375,captions:[caption,{...caption,id:'new',start:358,end:362}]});
  await h.settle();
  assert.equal(h.studio.captionsPendingHere,false);assert.equal(h.studio.caption?.id,'new');assert.equal(h.studio.player.time,360);
 }finally{h.close();}
});

test('leaving or switching a lesson requests cancellation and invalidates a late preparation promise',async()=>{
 const other={...video,id:'lmnopqrstuv',url:'https://www.youtube.com/watch?v=lmnopqrstuv'};
 const h=harness([{...video,captions:[]},other]);let cancelCalls=0;
 try{
  let release!:(value:VideoRecord)=>void;
  h.bridge.cancelJob=async()=>{cancelCalls++;};
  h.bridge.prepareVideo=()=>new Promise(resolve=>{release=resolve;});
  await h.settle();h.emit();
  const preparing=h.studio.begin(video.id);await h.settle();
  h.studio.changePage('browse');assert.equal(cancelCalls,1);
  await h.studio.begin(other.id);assert.equal(cancelCalls,2);
  release(video);await preparing;await h.settle();
  assert.equal(h.studio.selectedId,other.id);
  assert.deepEqual(h.studio.snapshot?.videos.find(v=>v.id===video.id)?.captions,[]);
 }finally{h.close();}
});
