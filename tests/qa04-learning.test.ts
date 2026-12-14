import test,{before} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {runInNewContext} from 'node:vm';
import {build} from 'esbuild';
import type {Studio} from '../src/renderer/useStudio';
import type {Caption,CaptionJob,PlayerCommand,PlayerState,VideoRecord,SavedSentence,TingjuBridge} from '../src/shared/types';

// This suite executes the production hook with a deterministic scheduler and
// explicit player/model fixtures. It is not a browser, media, or microphone test.
const cue=(text:string):Caption=>({id:'shared-cue',start:2,end:4,text,translation:'受控译文 '+text,source:'bilibili'});
const p1:VideoRecord={id:'bilibili:BV59cc94a53c:p1',url:'https://www.bilibili.com/video/BV59cc94a53c/?p=1',title:'Fixture P1',captions:[cue('First part')],position:6,speed:0.5,subtitleMode:'hidden',updatedAt:1};
const p2:VideoRecord={...p1,id:'bilibili:BV59cc94a53c:p2',url:'https://www.bilibili.com/video/BV59cc94a53c/?p=2',title:'Fixture P2',captions:[cue('Second part')],position:9,speed:0.75,subtitleMode:'english'};
const yt:VideoRecord={...p1,id:'fixture6745',url:'https://www.youtube.com/watch?v=fixture6745',title:'Fixture YouTube',captions:[{...cue('YouTube part'),source:'youtube'}],position:12,speed:1,subtitleMode:'both'};
let code:string;
before(async()=>{const result=await build({entryPoints:['src/renderer/useStudio.ts'],bundle:true,write:false,platform:'node',format:'cjs',plugins:[{name:'qa04-hook-scheduler',setup(builder){builder.onResolve({filter:/^react$/},()=>({path:'react',namespace:'qa04'}));builder.onLoad({filter:/.*/,namespace:'qa04'},()=>({contents:'export const {useState,useRef,useCallback,useEffect,useMemo}=globalThis.__hooks;'}));}}]});code=result.outputFiles[0].text;});
function harness(records:VideoRecord[]=[p1,p2,yt]){
 type Slot={value?:any,deps?:unknown[],cleanup?:()=>void};const slots:Slot[]=[],effects:Array<()=>void>=[];let cursor=0,dirty=false,studio:Studio;
 const differs=(slot:Slot,deps:unknown[])=>!slot.deps||deps.some((v,i)=>!Object.is(v,slot.deps![i]));
 const hooks={
  useState(initial:any){const i=cursor++;slots[i]??={value:typeof initial==='function'?initial():initial};return [slots[i].value,(v:any)=>{slots[i].value=typeof v==='function'?v(slots[i].value):v;dirty=true;}];},
  useRef(initial:any){return (slots[cursor++]??={value:{current:initial}}).value;},
  useCallback(fn:any,deps:unknown[]){const slot=slots[cursor++]??={};if(differs(slot,deps)){slot.value=fn;slot.deps=deps;}return slot.value;},
  useMemo(fn:()=>unknown,deps:unknown[]){const slot=slots[cursor++]??={};if(differs(slot,deps)){slot.value=fn();slot.deps=deps;}return slot.value;},
  useEffect(fn:()=>void|(()=>void),deps:unknown[]){const slot=slots[cursor++]??={};if(differs(slot,deps)){slot.deps=deps;effects.push(()=>{slot.cleanup?.();slot.cleanup=fn()||undefined;});}}
 };
 let playerFn=(state:PlayerState)=>{},videoFn=(value:VideoRecord)=>{},jobFn=(value:CaptionJob)=>{};let token='initial',serial=0;
 const calls:PlayerCommand[]=[],saved:VideoRecord[]=[],favorites:SavedSentence[]=[],navigations:string[]=[];
 const bridge={snapshot:async()=>({videos:structuredClone(records),saved:[],recordings:[],settings:{}}),
  onPlayer:(fn:typeof playerFn)=>{playerFn=fn;return()=>{};},onVideo:(fn:typeof videoFn)=>{videoFn=fn;return()=>{};},onJob:(fn:typeof jobFn)=>{jobFn=fn;return()=>{};},
  player:async(command:PlayerCommand)=>{calls.push(structuredClone(command));if(command.type==='seek'){token=`qa04-${++serial}`;return {seekToken:token,time:command.time,paused:!command.play};}},
  navigate:async(url:string)=>{navigations.push(url);},prepareVideo:async(id:string)=>structuredClone(records.find(v=>v.id===id)!),
  saveVideo:async(v:VideoRecord)=>{saved.push(structuredClone(v));},saveSentence:async(s:SavedSentence)=>{favorites.push(structuredClone(s));},removeSentence:async()=>{}
 } as unknown as TingjuBridge;
 const module={exports:{} as {useStudio:()=>Studio}};
 runInNewContext(code,{module,exports:module.exports,__hooks:hooks,crypto:{randomUUID},structuredClone,console,setTimeout:()=>1,clearTimeout:()=>{},window:{tingju:bridge,addEventListener:()=>{},removeEventListener:()=>{}}});
 const render=()=>{cursor=0;dirty=false;studio=module.exports.useStudio();effects.splice(0).forEach(fn=>fn());};
 const settle=async()=>{for(let i=0;i<20;i++){await Promise.resolve();if(dirty)render();}};render();
 const emit=(video:VideoRecord,patch:Partial<PlayerState>={})=>playerFn({videoId:video.id,url:video.url,title:video.title,time:0,duration:20,paused:true,rate:1,ready:true,seekToken:token,...patch});
 return {bridge,calls,saved,favorites,navigations,settle,emit,videoEvent:(value:VideoRecord)=>videoFn(value),jobEvent:(value:CaptionJob)=>jobFn(value),get studio(){if(dirty)render();return studio;},close(){slots.forEach(slot=>slot.cleanup?.());}};
}
async function ready(h:ReturnType<typeof harness>,video:VideoRecord){await h.settle();await h.studio.begin(video.id);h.emit(video);await h.settle();}

test('QA04 P1 to P2 to YouTube restores each record while clearing answers and practice boundaries',async()=>{
 const h=harness();try{
  await ready(h,p1);h.studio.practice('dictation',p1.captions[0]);h.studio.reveal(p1.captions[0],'both');await h.settle();
  for(const target of [p2,yt]){
   h.calls.length=0;await h.studio.begin(target.id);h.emit(target);await h.settle();
   assert.equal(h.studio.selectedId,target.id);assert.equal(h.studio.learning.mode,'watch');assert.equal(h.studio.learning.range,undefined);assert.equal(h.studio.learning.reveal,undefined);
   assert.equal(h.studio.learning.speed,target.speed);assert.equal(h.studio.learning.subtitleMode,target.subtitleMode);assert.equal(h.studio.video?.captions[0].text,target.captions[0].text);
   assert.deepEqual(h.calls,[{type:'pause'},{type:'rate',rate:target.speed},{type:'seek',time:target.position,play:false}]);
  }
  assert.deepEqual(h.navigations,[p1.url,p2.url,yt.url]);
 }finally{h.close();}
});

test('QA04 late Bilibili preparation and job events cannot replace the selected P2 lesson',async()=>{
 const h=harness([{...p1,captions:[]},p2,yt]);try{
  await h.settle();let finish!:(value:VideoRecord)=>void;h.bridge.prepareVideo=()=>new Promise(resolve=>finish=resolve);
  const pending=h.studio.begin(p1.id);await h.settle();await h.studio.begin(p2.id);h.emit(p2);await h.settle();
  h.jobEvent({id:'old-job',videoId:p1.id,status:'error',stage:'failed',error:'Old fixture error'});finish(p1);await pending;await h.settle();
  assert.equal(h.studio.selectedId,p2.id);assert.equal(h.studio.video?.captions[0].text,'Second part');assert.equal(h.studio.job,null);assert.equal(h.studio.error,'');assert.equal(h.studio.loading,false);
  h.videoEvent({...p1,title:'Completed first part'});await h.settle();assert.equal(h.studio.video?.id,p2.id);assert.equal(h.studio.snapshot?.videos.find(v=>v.id===p1.id)?.title,'Completed first part');
 }finally{h.close();}
});

test('QA04 same caption ID across Bilibili parts keeps favorites and review snapshots separated',async()=>{
 const h=harness();try{
  await ready(h,p1);await h.studio.toggleSaved(p1.captions[0]);await ready(h,p2);await h.studio.toggleSaved(p2.captions[0]);
  assert.equal(h.favorites.length,2);assert.deepEqual(h.favorites.map(s=>s.videoId),[p1.id,p2.id]);assert.deepEqual(h.favorites.map(s=>s.url),[p1.url,p2.url]);
  const original=h.favorites[0];h.videoEvent({...p1,captions:[{...p1.captions[0],text:'Edited later',start:7,end:8}]});
  await h.studio.begin(p1.id,original,true);h.emit(p1);await h.settle();
  assert.equal(h.studio.selectedCaption?.text,'First part');assert.equal(h.studio.learning.range?.start,2);assert.equal(h.studio.learning.range?.end,4);assert.equal(h.studio.learning.reveal,undefined);
  assert.equal(h.studio.video?.captions[0].text,'Edited later');
 }finally{h.close();}
});

test('QA04 a manually paused Bilibili loop stays paused across a delayed boundary and explicit P2 change clears it',async()=>{
 const h=harness();try{
  await ready(h,p1);h.studio.loop(p1.captions[0]);await h.settle();h.emit(p1,{time:3,paused:false});h.calls.length=0;
  let release!:()=>void;const original=h.bridge.player;h.bridge.player=async command=>{if(command.type==='pause'){h.calls.push(command);await new Promise<void>(resolve=>release=resolve);return;}return original(command);};
  h.studio.togglePlayback();await h.settle();h.emit(p1,{time:4,paused:true,boundaryReached:true});await h.settle();
  assert.equal(h.calls.filter(c=>c.type==='seek').length,0);assert.equal(h.studio.learning.manualPaused,true);release();await h.settle();h.bridge.player=original;
  await h.studio.begin(p2.id);h.emit(p2);await h.settle();assert.equal(h.studio.learning.range,undefined);assert.equal(h.studio.learning.manualPaused,undefined);
 }finally{h.close();}
});

test('QA04 dictation and shadow practice are exclusive and active recording prevents platform switches',async()=>{
 const h=harness();try{
  await ready(h,p2);h.studio.practice('dictation',p2.captions[0]);h.studio.setPrefs({speed:1,subtitleMode:'both'});h.studio.practice('shadow',p2.captions[0]);await h.settle();
  assert.equal(h.studio.learning.mode,'shadow');assert.equal(h.studio.learning.restore?.speed,0.75);assert.equal(h.studio.learning.restore?.subtitleMode,'english');
  h.studio.setIsRecording(true);const navigations=h.navigations.length;await h.studio.begin(yt.id);h.studio.practice('dictation',p2.captions[0]);h.studio.changePage('settings');
  assert.equal(h.studio.selectedId,p2.id);assert.equal(h.studio.learning.mode,'shadow');assert.equal(h.studio.page,'learn');assert.equal(h.navigations.length,navigations);
  h.studio.setIsRecording(false);h.studio.endPractice();await h.settle();assert.equal(h.studio.learning.mode,'watch');assert.equal(h.studio.learning.speed,0.75);assert.equal(h.studio.learning.subtitleMode,'english');assert.ok(h.calls.some(c=>c.type==='pause'&&c.clearStop));
 }finally{h.close();}
});

test('QA04 native P2 navigation during applied P1 restoration cancels the remaining P1 seek',async()=>{
 const h=harness();try{
  await h.settle();await h.studio.begin(p1.id);
  let release!:()=>void,blocked=false;const original=h.bridge.player;
  h.bridge.player=async command=>{if(command.type==='pause'&&!blocked){blocked=true;h.calls.push(command);await new Promise<void>(resolve=>release=resolve);return;}return original(command);};
  h.emit(p1);await h.settle();assert.equal(blocked,true);
  // The selected page was already ready once. While its restore command waits,
  // the website itself navigates to another part and emits its new ready state.
  h.emit(p2);await h.settle();release();await h.settle();
  assert.equal(h.calls.some(c=>c.type==='seek'&&c.time===p1.position),false,'P1 restoration must not seek the now-ready P2 player');
  assert.equal(h.studio.selectedId,p2.id);
  h.emit(p2);await h.settle();assert.ok(h.calls.some(c=>c.type==='seek'&&c.time===p2.position));
 }finally{h.close();}
});

test('QA04 renderer commands carry the selected identity so native rejects a page switch before its next frame',async()=>{
 const h=harness();try{
  const expected:string[]=[];const original=h.bridge.player;
  h.bridge.player=async(command,id)=>{expected.push(id??'');return original(command,id);};
  await ready(h,p2);h.emit(p2,{time:2.5});await h.settle();h.studio.replay();await h.settle();
  assert.ok(expected.length>=4);assert.ok(expected.every(id=>id===p2.id));
  expected.length=0;await ready(h,yt);h.studio.togglePlayback();await h.settle();
  assert.ok(expected.length>=4);assert.ok(expected.every(id=>id===yt.id));
 }finally{h.close();}
});

test('returning to a saved sentence plays from its original time while ordinary reopening stays paused', async () => {
 const h = harness();
 try {
  await ready(h, p1);
  await h.studio.toggleSaved(p1.captions[0]);
  h.studio.changePage('saved');
  await h.settle();
  h.calls.length = 0;
  await h.studio.begin(p1.id, h.favorites[0]);
  h.emit(p1);
  await h.settle();
  assert.deepEqual(h.calls.filter(command => command.type === 'seek'), [{ type: 'seek', time: 2, play: true }]);
  h.emit(p1, { time: 3, paused: false });
  await h.settle();
  h.studio.changePage('saved');
  await h.settle();
  h.calls.length = 0;
  await h.studio.begin(p1.id);
  h.emit(p1);
  await h.settle();
  assert.ok(h.calls.some(command => command.type === 'seek' && command.play === false));
 } finally { h.close(); }
});

test('QA04 browsing a reloaded current video cannot overwrite its saved progress before Start Listening',async()=>{
 const h=harness();try{
  await ready(h,p1);h.emit(p1,{time:6,paused:true});await h.settle();
  h.studio.changePage('browse');await h.settle();
  assert.equal(h.saved.at(-1)?.position,6,'Leaving the learning page still saves its latest position');
  const savedCount=h.saved.length;
  h.emit(p1,{ready:false,loading:true,time:0,paused:true});
  h.emit(p1,{ready:true,loading:false,time:0,paused:false});await h.settle();
  assert.equal(h.saved.length,savedCount,'Browse playback does not write learning progress');
  assert.equal(h.studio.snapshot?.videos.find(v=>v.id===p1.id)?.position,6);
  h.calls.length=0;await h.studio.begin(p1.id);h.emit(p1);await h.settle();
  assert.ok(h.calls.some(c=>c.type==='seek'&&c.time===6&&c.play===false),'Returning from browse must restore saved 6 seconds, not replace it with fresh-page time 0');
 }finally{h.close();}
});

test('QA04 a rejected restoration protects saved progress until an explicit sentence jump',async()=>{
 const h=harness();try{
  await h.settle();const original=h.bridge.player;
  h.bridge.player=async(command,id)=>{
   if(command.type==='seek'&&command.time===p1.position){h.calls.push(command);throw new Error('恢复定位测试失败');}
   return original(command,id);
  };
  await h.studio.begin(p1.id);h.emit(p1);await h.settle();
  assert.match(h.studio.error,/恢复定位测试失败/);
  h.emit(p1,{time:0,paused:false});await h.settle();
  h.emit(p1,{time:1,paused:false});await h.settle();
  assert.equal(h.saved.length,0,'A failed restore cannot save the page startup clock');
  assert.equal(h.studio.snapshot?.videos.find(v=>v.id===p1.id)?.position,6);
  assert.equal(h.calls.filter(c=>c.type==='seek'&&c.time===6).length,1,'A failed restore must not retry itself on every player frame');
  h.studio.jump(p1.captions[0]);await h.settle();
  h.emit(p1,{time:2.2,paused:false});await h.settle();
  assert.equal(h.saved.at(-1)?.position,2.2,'Explicit sentence selection releases progress protection');
  assert.equal(h.studio.snapshot?.videos.find(v=>v.id===p1.id)?.position,2.2);
 }finally{h.close();}
});
