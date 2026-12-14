import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { build } from 'esbuild';
import type { Caption, VideoRecord } from '../src/shared/types';

const caption: Caption = { id: 'edit-fixture', start: 1, end: 4, text: 'Original English.', translation: '原来的中文。', source: 'youtube' };
const video: VideoRecord = { id: 'abcdefghijk', url: 'https://www.youtube.com/watch?v=abcdefghijk', title: 'Test fixture', captions: [caption], position: 0, speed: 1, subtitleMode: 'both', updatedAt: 0 };
let bundle: string;
before(async () => {
  const result = await build({ entryPoints: ['src/renderer/Dialogs.tsx'], bundle: true, write: false, platform: 'node', format: 'cjs', external: ['react/jsx-runtime', 'lucide-react'], plugins: [{
    name: 'hook-scheduler', setup(builder) {
      builder.onResolve({ filter: /^react$/ }, () => ({ path: 'react', namespace: 'test-hooks' }));
      builder.onLoad({ filter: /.*/, namespace: 'test-hooks' }, () => ({ contents: 'export const {useState,useRef,useEffect,useCallback,useMemo}=globalThis.__hooks;' }));
    },
  }] });
  bundle = result.outputFiles[0].text;
});

// Exercise the actual dialog handlers and effects with controlled bridge promises.
// The scheduler avoids a browser requirement; native GUI behavior is not asserted.
type Element = { type: unknown; props: Record<string, any> };
function mount(name: 'EditDialog' | 'LanguageDialog' | 'CaptionSyncDialog' | 'RepairCaptionsDialog', properties: Record<string, unknown>, bridge: Record<string, unknown>) {
  const slots: { value?: any; dependencies?: unknown[]; cleanup?: () => void }[] = [];
  const effects: (() => void)[] = [];
  let cursor = 0, dirty = false, tree: unknown, closed = false;
  const hooks = {
    useState(initial: unknown) { const index = cursor++; slots[index] ??= { value: typeof initial === 'function' ? initial() : initial }; return [slots[index].value, (value: any) => { assert.equal(closed, false, 'unmounted dialog must ignore late results'); slots[index].value = typeof value === 'function' ? value(slots[index].value) : value; dirty = true; }]; },
    useRef(initial: unknown) { const index = cursor++; return (slots[index] ??= { value: { current: initial } }).value; },
    useCallback(fn: unknown) { return fn; },
    useMemo(fn: () => unknown) { return fn(); },
    useEffect(fn: () => void | (() => void), dependencies: unknown[]) { const slot = slots[cursor++] ??= {}; if (!slot.dependencies || dependencies.some((value, index) => !Object.is(value, slot.dependencies![index]))) { slot.dependencies = dependencies; effects.push(() => { slot.cleanup?.(); slot.cleanup = fn() || undefined; }); } },
  };
  const module = { exports: {} as Record<string, (properties: Record<string, unknown>) => unknown> };
  runInNewContext(bundle, { module, exports: module.exports, require: createRequire(import.meta.url), __hooks: hooks, window: { tingju: bridge }, console, structuredClone });
  const render = () => { cursor = 0; dirty = false; tree = module.exports[name](properties); effects.splice(0).forEach(effect => effect()); };
  const nodes = (value: unknown): Element[] => Array.isArray(value) ? value.flatMap(nodes) : value && typeof value === 'object' && 'props' in value ? [value as Element, ...nodes((value as Element).props.children)] : [];
  const text = (value: unknown): string => Array.isArray(value) ? value.map(text).join('') : value && typeof value === 'object' && 'props' in value ? text((value as Element).props.children) : typeof value === 'string' ? value : '';
  render();
  return {
    get nodes() { if (dirty) render(); return nodes(tree); },
    get text() { if (dirty) render(); return text(tree); },
    input(index: number, value: string) { this.nodes.filter(node => node.type === 'textarea')[index].props.onChange({ target: { value } }); },
    button(label: string) { const button = this.nodes.find(node => node.type === 'button' && text(node).includes(label)); assert.ok(button, `button ${label} exists`); return button; },
    props(next: Record<string, unknown>) { properties = next; render(); },
    async settle() { for (let i = 0; i < 12; i++) { await Promise.resolve(); if (dirty && !closed) render(); } },
    close() { slots.forEach(slot => slot.cleanup?.()); closed = true; },
  };
}
function deferred<T>() { let resolve!: (value: T) => void, reject!: (error: Error) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
function editHarness(translate: (text: string) => Promise<string>) {
  const saved: VideoRecord[] = [];
  const studio = { video, learning: {}, player: { duration: 20 }, persistVideo: async (value: VideoRecord) => { saved.push(structuredClone(value)); }, setNotice: () => {} };
  return { dialog: mount('EditDialog', { caption, studio, onClose: () => {} }, { translate }), saved };
}

test('late translation cannot attach the previous English result to newer English or mark it reviewed', async () => {
  const pending = deferred<string>();
  const { dialog, saved } = editHarness(async text => { assert.equal(text, 'First revision.'); return pending.promise; });
  dialog.input(0, 'First revision.'); dialog.button('重新翻译').props.onClick();
  dialog.input(0, 'Second revision.'); pending.resolve('第一版的译文。'); await dialog.settle();
  assert.equal(dialog.nodes.filter(node => node.type === 'textarea')[1].props.value, caption.translation);
  assert.match(dialog.text, /已丢弃旧结果/);
  assert.equal(dialog.button('保存修正').props.disabled, false);
  dialog.button('保存修正').props.onClick(); await dialog.settle();
  assert.equal(saved[0].captions[0].text, 'Second revision.');
  assert.equal(saved[0].captions[0].translation, caption.translation);
  assert.equal(saved[0].captions[0].translationStale, true);
  dialog.close();
});

test('manual Chinese edits made while translating survive the response', async () => {
  const pending = deferred<string>(); const { dialog, saved } = editHarness(() => pending.promise);
  dialog.input(0, 'Changed English.'); dialog.button('重新翻译').props.onClick();
  dialog.input(1, '用户核对后的译文。'); pending.resolve('迟到的模型译文。'); await dialog.settle();
  assert.equal(dialog.nodes.filter(node => node.type === 'textarea')[1].props.value, '用户核对后的译文。');
  assert.match(dialog.text, /保留当前编辑/);
  dialog.button('保存修正').props.onClick(); await dialog.settle();
  assert.equal(saved[0].captions[0].translation, '用户核对后的译文。');
  assert.equal(saved[0].captions[0].translationStale, false);
  dialog.close();
});

test('an unchanged request may apply its result; an empty result preserves the current translation and explains failure', async () => {
  const replies = ['  有效的新译文。  ', '   ']; const { dialog, saved } = editHarness(async () => replies.shift()!);
  dialog.input(0, 'Changed English.'); dialog.button('重新翻译').props.onClick(); await dialog.settle();
  assert.equal(dialog.nodes.filter(node => node.type === 'textarea')[1].props.value, '有效的新译文。');
  dialog.button('保存修正').props.onClick(); await dialog.settle();
  assert.equal(saved[0].captions[0].translationStale, false);
  dialog.button('重新翻译').props.onClick(); await dialog.settle();
  assert.match(dialog.text, /翻译结果为空/);
  assert.equal(dialog.nodes.filter(node => node.type === 'textarea')[1].props.value, '有效的新译文。');
  dialog.close();
});

test('an earlier request cannot clear a newer request busy state, and closing ignores its late completion', async () => {
  const first = deferred<string>(), second = deferred<string>(); let calls = 0;
  const { dialog } = editHarness(() => ++calls === 1 ? first.promise : second.promise);
  const click = dialog.button('重新翻译').props.onClick;
  click(); click(); first.resolve('过时译文。'); await dialog.settle();
  assert.equal(dialog.button('重新翻译').props.disabled, true);
  assert.equal(dialog.nodes.filter(node => node.type === 'textarea')[1].props.value, caption.translation);
  dialog.close(); second.resolve('已关闭对话框的译文。'); await dialog.settle();
});

for (const mode of ['lookup', 'explain'] as const) {
  test(`${mode} already ignores the previous caption result after its target changes`, async () => {
    const old = deferred<any>(), current = deferred<any>(); let calls = 0;
    const bridge = { [mode]: () => ++calls === 1 ? old.promise : current.promise };
    const props = { mode, term: 'Original', caption, context: 'Original context', onClose: () => {} };
    const dialog = mount('LanguageDialog', props, bridge);
    dialog.props({ ...props, term: 'Changed', caption: { ...caption, text: 'Changed English.' } });
    const result = (value: string) => mode === 'lookup' ? { term: value, meaning: value, explanation: value } : { translation: value, explanation: value };
    current.resolve(result('当前目标的结果')); await dialog.settle(); old.resolve(result('过时目标的结果')); await dialog.settle();
    assert.match(dialog.text, /当前目标的结果/);
    assert.doesNotMatch(dialog.text, /过时目标的结果/);
    dialog.close();
  });
}

const syncCaptions:Caption[]=[
 {...caption,id:'before',start:1,end:2,text:'Before.'},
 {...caption,id:'chosen',start:5,end:7,text:'Chosen sentence.'},
 {...caption,id:'after',start:10,end:11,text:'Following sentence.'},
];
const syncSession={videoId:video.id,generation:1,time:8,duration:30,captions:syncCaptions};
function syncStudio(patch:Record<string,unknown>={}){
 const requests:unknown[]=[];
 const studio={video:{...video,captions:syncCaptions},prepareCaptionSync:async()=>structuredClone(syncSession),captionSyncCurrent:()=>true,
  saveCaptionSync:async(_session:unknown,request:unknown)=>{requests.push(structuredClone(request));return true;},...patch};
 return {studio,requests};
}

test('sync dialog defaults to one selected sentence and sends exactly its previewed CAS range once',async()=>{
 const pending=deferred<boolean>();let calls=0,closed=0;const requests:any[]=[];
 const {studio}=syncStudio({saveCaptionSync:async(_session:unknown,request:unknown)=>{calls++;requests.push(structuredClone(request));return pending.promise;}});
 const dialog=mount('CaptionSyncDialog',{studio,captionId:'chosen',onClose:()=>closed++},{});
 await dialog.settle();const selects=dialog.nodes.filter(node=>node.type==='select');
 assert.equal(selects[0].props.value,'chosen');assert.equal(selects[1].props.value,'chosen');
 assert.match(dialog.text,/0:08.000/);assert.match(dialog.text,/延后 3.000 秒/);
 const click=dialog.button('保存所选范围').props.onClick;click();click();await dialog.settle();
 assert.equal(calls,1);assert.deepEqual(requests[0].captionIds,['chosen']);assert.deepEqual(requests[0].expected,[syncCaptions[1]]);
 assert.equal(dialog.button('保存所选范围').props.disabled,true);
 pending.resolve(true);await dialog.settle();assert.equal(closed,1);dialog.close();
});

test('sync overlap requires explicitly expanding the end of the range before saving',async()=>{
 const {studio,requests}=syncStudio({prepareCaptionSync:async()=>({...syncSession,time:9})});
 const dialog=mount('CaptionSyncDialog',{studio,captionId:'chosen',onClose:()=>{}},{});await dialog.settle();
 assert.match(dialog.text,/与未选字幕重叠/);assert.equal(dialog.button('保存所选范围').props.disabled,true);
 dialog.nodes.filter(node=>node.type==='select')[1].props.onChange({target:{value:'after'}});await dialog.settle();
 assert.equal(dialog.button('保存所选范围').props.disabled,false);
 dialog.button('保存所选范围').props.onClick();await dialog.settle();
 assert.deepEqual((requests[0] as any).captionIds,['chosen','after']);dialog.close();
});

test('sync keeps the original preview snapshot and blocks saving when its captions change',async()=>{
 const {studio,requests}=syncStudio();const props={studio,captionId:'chosen',onClose:()=>{}};
 const dialog=mount('CaptionSyncDialog',props,{});await dialog.settle();
 dialog.props({...props,studio:{...studio,video:{...studio.video,captions:syncCaptions.map(item=>item.id==='chosen'?{...item,text:'A newer edit.'}:item)}}});
 assert.match(dialog.text,/字幕已在其他任务中变化/);assert.equal(dialog.button('保存所选范围').props.disabled,true);
 dialog.button('保存所选范围').props.onClick();await dialog.settle();assert.equal(requests.length,0);dialog.close();
});

test('closing sync before pause returns ignores the response; backend rejection stays visible for retry',async()=>{
 const pause=deferred<typeof syncSession>();const first=syncStudio({prepareCaptionSync:()=>pause.promise});
 const closed=mount('CaptionSyncDialog',{studio:first.studio,captionId:'chosen',onClose:()=>{}},{});closed.close();pause.resolve(syncSession);await closed.settle();
 let attempts=0;const second=syncStudio({saveCaptionSync:async()=>{attempts++;throw new Error('受控版本冲突');}});
 const dialog=mount('CaptionSyncDialog',{studio:second.studio,captionId:'chosen',onClose:()=>{}},{});await dialog.settle();
 dialog.button('保存所选范围').props.onClick();await dialog.settle();assert.match(dialog.text,/受控版本冲突/);
 assert.equal(dialog.button('保存所选范围').props.disabled,false);assert.equal(attempts,1);dialog.close();
});

test('source repair is explicit, works without media readiness via prepareSourceRepair, and closing while pausing cannot start replacement',async()=>{
 const pause=deferred<boolean>();let generated=0;
 const {studio}=syncStudio({player:{ready:false},prepareSourceRepair:()=>pause.promise,regenerate:async()=>generated++});
 const dialog=mount('RepairCaptionsDialog',{studio,onClose:()=>{}},{});
 assert.match(dialog.text,/重新获取视频原始字幕/);assert.equal(generated,0);
 dialog.button('开始修复').props.onClick();dialog.close();pause.resolve(true);await dialog.settle();assert.equal(generated,0);
 let readyCalls=0;
 const offline=syncStudio({player:{ready:false},prepareSourceRepair:async()=>{readyCalls++;return true;},regenerate:async()=>generated++});
 const dialog2=mount('RepairCaptionsDialog',{studio:offline.studio,onClose:()=>{}},{});
 dialog2.button('开始修复').props.onClick();await dialog2.settle();
 assert.equal(readyCalls,1);assert.equal(generated,1);dialog2.close();
});

test('expanding sync start earlier keeps the original anchor sentence instead of shifting the anchor unexpectedly',async()=>{
 const {studio,requests}=syncStudio({prepareCaptionSync:async()=>({...syncSession,time:1.5})});
 const dialog=mount('CaptionSyncDialog',{studio,captionId:'chosen',onClose:()=>{}},{});await dialog.settle();
 // Expand start to 'before' while keeping anchor on 'chosen'; then pick a valid pause time where 'before' stays >= 0.
 const {studio:studio2,requests:requests2}=syncStudio({prepareCaptionSync:async()=>({...syncSession,time:4.5})});
 const dialog2=mount('CaptionSyncDialog',{studio:studio2,captionId:'chosen',onClose:()=>{}},{});await dialog2.settle();
 const selects=dialog2.nodes.filter(node=>node.type==='select');
 assert.equal(selects.length,3);
 assert.equal(selects[2].props.value,'chosen');
 selects[0].props.onChange({target:{value:'before'}});await dialog2.settle();
 const updatedSelects=dialog2.nodes.filter(node=>node.type==='select');
 assert.equal(updatedSelects[0].props.value,'before');
 assert.equal(updatedSelects[2].props.value,'chosen','Anchor stays on chosen sentence when start expands earlier');
 dialog2.button('保存所选范围').props.onClick();await dialog2.settle();
 assert.deepEqual((requests2[0] as any).captionIds,['before','chosen']);
 assert.equal((requests2[0] as any).anchorCaptionId,'chosen');
 dialog.close();dialog2.close();
});

test('sync dialog invalidates a preview when an unselected neighbouring caption changes',async()=>{
 const {studio,requests}=syncStudio();const properties={studio,captionId:'chosen',onClose:()=>{}};
 const dialog=mount('CaptionSyncDialog',properties,{});await dialog.settle();
 assert.equal(dialog.button('保存所选范围').props.disabled,false);
 const changed={...studio,video:{...studio.video,captions:syncCaptions.map(item=>item.id==='after'?{...item,start:11,text:'Changed neighbour.'}:item)}};
 dialog.props({...properties,studio:changed});
 assert.equal(dialog.button('保存所选范围').props.disabled,true);
 dialog.button('保存所选范围').props.onClick();await dialog.settle();assert.equal(requests.length,0);dialog.close();
});
