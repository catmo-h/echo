import {captionSnapshotToken} from '../src/core/captionTiming';
import test,{before} from 'node:test';
import {PlaybackIntent} from '../src/renderer/playbackIntent';
import {consumeLearningShortcut,learningShortcut} from '../src/renderer/shortcuts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {runInNewContext} from 'node:vm';
import {build} from 'esbuild';
import type {Studio} from '../src/renderer/useStudio';
import type {Caption,CaptionJob,PlayerCommand,PlayerState,VideoRecord,SavedSentence,TingjuBridge,SeekReceipt} from '../src/shared/types';

// This suite executes the production hook with a deterministic scheduler and
// explicit player/model fixtures. It is not a browser, media, or microphone test.
const cue=(text:string):Caption=>({id:'shared-cue',start:2,end:4,text,translation:'受控译文 '+text,source:'bilibili'});
const p1:VideoRecord={id:'bilibili:BV59cc94a53c:p1',url:'https://www.bilibili.com/video/BV59cc94a53c/?p=1',title:'Fixture P1',captions:[cue('First part')],position:6,speed:0.5,subtitleMode:'hidden',updatedAt:1};
const p2:VideoRecord={...p1,id:'bilibili:BV59cc94a53c:p2',url:'https://www.bilibili.com/video/BV59cc94a53c/?p=2',title:'Fixture P2',captions:[cue('Second part')],position:9,speed:0.75,subtitleMode:'english'};
const yt:VideoRecord={...p1,id:'fixture6745',url:'https://www.youtube.com/watch?v=fixture6745',title:'Fixture YouTube',captions:[{...cue('YouTube part'),source:'youtube'}],position:12,speed:1,subtitleMode:'both'};
let code:string;
before(async()=>{const result=await build({entryPoints:['src/renderer/useStudio.ts'],bundle:true,write:false,platform:'node',format:'cjs',plugins:[{name:'keyboard-hook-scheduler',setup(builder){builder.onResolve({filter:/^react$/},()=>({path:'react',namespace:'keyboard-hooks'}));builder.onLoad({filter:/.*/,namespace:'keyboard-hooks'},()=>({contents:'export const {useState,useRef,useCallback,useEffect,useMemo}=globalThis.__hooks;'}));}}]});code=result.outputFiles[0].text;});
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
  player:async(command:PlayerCommand)=>{calls.push(structuredClone(command));if(command.type==='seek'){token=`queue-${++serial}`;return {seekToken:token,time:command.time,paused:!command.play};}},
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

function deferred<T>() {
 let resolve!:(value:T)=>void,reject!:(error:Error)=>void;
 const promise=new Promise<T>((yes,no)=>{resolve=yes;reject=no;});
 return {promise,resolve,reject};
}
const sentence=(start:number):Caption=>({...yt.captions[0],id:`cue-${start}`,start,end:start+1});
function receipt(command:PlayerCommand,token='latest'):SeekReceipt|void {
 if(command.type==='seek')return {seekToken:token,time:command.time,paused:!command.play};
}

test('two rapid presses end paused before any player polling update',async()=>{
 const h=harness();try{
  await ready(h,yt);h.calls.length=0;
  h.studio.togglePlayback();h.studio.togglePlayback();await h.settle();
  assert.deepEqual(h.calls,[{type:'pause'}],'the obsolete queued play must not run after the immediate pause');
  h.studio.togglePlayback();await h.settle();
  assert.deepEqual(h.calls.at(-1),{type:'play'},'the next press uses pause intent even without a new poll');
 }finally{h.close();}
});

test('pause interrupts a pending play and its rejection cannot undo the newer toggle',async()=>{
 const h=harness();try{
  await ready(h,yt);const playing=deferred<void>();const calls:PlayerCommand[]=[];let count=0;
  h.bridge.player=async command=>{calls.push(structuredClone(command));if(command.type==='play'&&count++===0)return playing.promise;};
  h.studio.togglePlayback();await h.settle();
  h.emit(yt,{paused:true});h.studio.togglePlayback();await h.settle();
  assert.deepEqual(calls,[{type:'play'},{type:'pause'}]);
  h.studio.togglePlayback();playing.reject(new Error('play aborted by newer pause'));await h.settle();
  assert.deepEqual(calls,[{type:'play'},{type:'pause'},{type:'play'}]);
  assert.equal(h.studio.error,'');
 }finally{h.close();}
});

test('three presses behind a slow command retain the final playing intent',async()=>{
 const h=harness();try{
  await ready(h,yt);const rate=deferred<void>(),calls:PlayerCommand[]=[];
  h.bridge.player=async command=>{calls.push(structuredClone(command));if(command.type==='rate')return rate.promise;};
  const changing=h.studio.commands([{type:'rate',rate:1.25}]);await h.settle();
  h.studio.togglePlayback();h.studio.togglePlayback();h.studio.togglePlayback();await h.settle();
  assert.deepEqual(calls,[{type:'rate',rate:1.25},{type:'pause'}]);
  rate.resolve();await changing;await h.settle();
  assert.deepEqual(calls,[{type:'rate',rate:1.25},{type:'pause'},{type:'play'}]);
 }finally{h.close();}
});

test('pause resolves before an old seek reply and prevents its queued play from executing',async()=>{
 const h=harness();try{
  await ready(h,yt);const seeking=deferred<SeekReceipt|void>(),calls:PlayerCommand[]=[];
  h.bridge.player=async command=>{calls.push(structuredClone(command));if(command.type==='seek')return seeking.promise;};
  const old=h.studio.commands([{type:'seek',time:2,play:true},{type:'play'}]);await h.settle();
  await h.studio.pausePlayback();
  assert.deepEqual(calls,[{type:'seek',time:2,play:true},{type:'pause'}]);
  seeking.resolve({seekToken:'obsolete',time:2,paused:false});await old;await h.settle();
  assert.equal(calls.length,2,'an obsolete successful seek must not replay its old play command');
  h.studio.togglePlayback();await h.settle();assert.equal(calls.at(-1)?.type,'play');
  assert.equal(h.studio.error,'');
 }finally{h.close();}
});

test('a cancelled practice seek remains a practice and restarts its exact range on Space',async()=>{
 const h=harness();try{
  await ready(h,yt);const seeking=deferred<SeekReceipt|void>(),calls:PlayerCommand[]=[];let first=true;
  h.bridge.player=async command=>{calls.push(structuredClone(command));if(command.type==='seek'&&first){first=false;return seeking.promise;}if(command.type==='pause')seeking.reject(new Error('video seek cancelled'));return receipt(command);};
  h.studio.practice('dictation',yt.captions[0]);await h.settle();
  h.studio.togglePlayback();await h.settle();
  assert.equal(h.studio.learning.mode,'dictation');assert.equal(h.studio.learning.phase,'waiting');
  h.studio.togglePlayback();await h.settle();
  assert.deepEqual(calls.at(-1),{type:'seek',time:2,play:true,stopAt:4});
  assert.equal(h.studio.error,'');
 }finally{h.close();}
});

test('pause during a loop seek stops looping until a new explicit press',async()=>{
 const h=harness();try{
  await ready(h,yt);const seeking=deferred<SeekReceipt|void>(),calls:PlayerCommand[]=[];let first=true;
  h.bridge.player=async command=>{calls.push(structuredClone(command));if(command.type==='seek'&&first){first=false;return seeking.promise;}if(command.type==='pause')seeking.reject(new Error('cancelled'));return receipt(command);};
  h.studio.loop(yt.captions[0]);await h.settle();await h.studio.pausePlayback();await h.settle();
  h.emit(yt,{time:4,paused:true,boundaryReached:true,seekToken:'old-boundary'});await h.settle();
  assert.equal(calls.filter(command=>command.type==='seek').length,1);
  assert.equal(h.studio.learning.manualPaused,true);
  h.studio.togglePlayback();await h.settle();
  assert.deepEqual(calls.at(-1),{type:'seek',time:2,play:true,stopAt:4});
 }finally{h.close();}
});

test('a failed pause rejects the speech gate and the next toggle retries pausing actual playback',async()=>{
 const h=harness();try{
  await ready(h,yt);h.emit(yt,{paused:false});await h.settle();const calls:PlayerCommand[]=[];let fail=true;
  h.bridge.player=async command=>{calls.push(structuredClone(command));if(fail){fail=false;throw new Error('pause fixture failed');}};
  await assert.rejects(h.studio.pausePlayback(),/pause fixture failed/);await h.settle();
  h.studio.togglePlayback();await h.settle();
  assert.deepEqual(calls,[{type:'pause'},{type:'pause'}]);
 }finally{h.close();}
});

test('late failure from a previous video cannot clear the new video playback intent',async()=>{
 const h=harness();try{
  await ready(h,yt);const old=deferred<void>(),calls:PlayerCommand[]=[];let first=true;
  h.bridge.player=async command=>{calls.push(structuredClone(command));if(command.type==='play'&&first){first=false;return old.promise;}return receipt(command);};
  h.studio.togglePlayback();await h.settle();
  await h.studio.begin(p2.id);h.emit(p2);await h.settle();
  old.reject(new Error('old page stopped'));await h.settle();h.emit(p2);await h.settle();
  h.studio.togglePlayback();h.studio.togglePlayback();await h.settle();
  assert.equal(calls.at(-1)?.type,'pause');assert.equal(h.studio.error,'');assert.equal(h.studio.selectedId,p2.id);
 }finally{h.close();}
});

test('failed play and skipped recording playback do not leave a fictional playing intent',async()=>{
 const h=harness();try{
  await ready(h,yt);const calls:PlayerCommand[]=[];let fail=true;
  h.bridge.player=async command=>{calls.push(structuredClone(command));if(fail){fail=false;throw new Error('play fixture failed');}};
  h.studio.togglePlayback();await h.settle();h.studio.togglePlayback();await h.settle();
  assert.deepEqual(calls,[{type:'play'},{type:'play'}]);
  h.emit(yt,{paused:false});await h.settle();await h.studio.pausePlayback();h.emit(yt,{paused:true});await h.settle();
  h.studio.setIsRecording(true);await h.studio.commands([{type:'play'}]);h.studio.togglePlayback();
  h.studio.setIsRecording(false);h.studio.togglePlayback();await h.settle();
  assert.equal(calls.at(-1)?.type,'play');
 }finally{h.close();}
});

test('intent ignores pre-dispatch polls, stale completions, and expired-video tickets',()=>{
 const intent=new PlaybackIntent();
 const playing=intent.request(false);intent.observe(false);intent.start(playing);intent.complete(playing);
 assert.equal(intent.paused(true),false,'a poll from before dispatch is not an acknowledgement');
 const paused=intent.request(true);intent.start(paused);intent.complete(playing);intent.discard(playing);
 assert.equal(intent.paused(false),true);
 intent.observe(false);assert.equal(intent.paused(false),true);
 intent.complete(paused);intent.observe(true);assert.equal(intent.paused(false),false,'acknowledged state yields to future native changes');
 const expired=intent.request(false);intent.reset();const current=intent.request(true);intent.complete(expired);intent.discard(expired);
 assert.equal(intent.paused(false),true);intent.discard(current);assert.equal(intent.paused(false),false);
});

test('learning shortcuts consume repeats once and preserve editable fields, IME, modifiers and slider arrows',()=>{
 class ElementFixture {
  constructor(readonly kind='body',readonly inputType='text',readonly isContentEditable=false){}
  closest(selector:string){return selector==='input'?(this.kind==='input'?this:null):(['textarea','select','textbox'].includes(this.kind)||this.isContentEditable?this:null);}
  getAttribute(name:string){return name==='type'?this.inputType:null;}
 }
 const environment=globalThis as unknown as {Element:unknown;HTMLElement:unknown};
 const previous={Element:environment.Element,HTMLElement:environment.HTMLElement};environment.Element=ElementFixture;environment.HTMLElement=ElementFixture;
 try{
  const event=(patch:Record<string,unknown>={})=>({key:' ',code:'Space',keyCode:32,target:new ElementFixture(),prevented:false,stopped:false,
   preventDefault(this:{prevented:boolean}){this.prevented=true;},stopImmediatePropagation(this:{stopped:boolean}){this.stopped=true;},...patch} as unknown as KeyboardEvent&{prevented:boolean;stopped:boolean});
  const first=event();assert.equal(consumeLearningShortcut(first),'toggle');assert.equal(first.prevented,true);assert.equal(first.stopped,true);
  const repeat=event({repeat:true});assert.equal(consumeLearningShortcut(repeat),null);assert.equal(repeat.prevented,true);
  for(const patch of [{target:new ElementFixture('input')},{target:new ElementFixture('textarea')},{target:new ElementFixture('select')},
   {target:new ElementFixture('textbox')},{target:new ElementFixture('span','text',true)},{isComposing:true},{keyCode:229},{altKey:true},{ctrlKey:true},{metaKey:true},{shiftKey:true},
   {composedPath:()=>[new ElementFixture('input'),new ElementFixture()]}]){
   const candidate=event(patch);assert.equal(consumeLearningShortcut(candidate),null);assert.equal(candidate.prevented,false);
  }
  assert.equal(learningShortcut(event({target:new ElementFixture('button')})),'toggle');
  assert.equal(learningShortcut(event({target:new ElementFixture('input','range')})),'toggle');
  assert.equal(learningShortcut(event({key:'ArrowRight',code:'ArrowRight',target:new ElementFixture('input','range')})),null);
  for(const [key,code,expected] of [['r','KeyR','replay'],['t','KeyT','reveal'],['ArrowLeft','ArrowLeft','previous'],['ArrowRight','ArrowRight','next']])
   assert.equal(learningShortcut(event({key,code})),expected);
 }finally{environment.Element=previous.Element;environment.HTMLElement=previous.HTMLElement;}
});


test('caption sync preview pauses without destroying active loop/practice, and switches state only on save',async()=>{
 const h=harness();try{
  await ready(h,yt);h.studio.loop(yt.captions[0]);await h.settle();
  h.emit(yt,{time:5,paused:true});await h.settle();h.calls.length=0;
  const session=await h.studio.prepareCaptionSync();assert.ok(session);
  assert.equal(session.videoId,yt.id);assert.equal(session.time,5);assert.equal(session.duration,20);
  assert.deepEqual(session.captions,yt.captions);assert.notEqual(session.captions,yt.captions);
  assert.deepEqual(h.calls,[{type:'pause'}]);
  assert.ok(h.studio.learning.range,'Loop range remains intact if user cancels sync preview');
  const sent:any[]=[];const result={...yt,captions:[{...yt.captions[0],start:5,end:7}],lastCaptionSync:{id:'revision',captionIds:['shared-cue'],createdAt:1}};
  h.bridge.resyncCaptions=async(id,request)=>{sent.push({id,request});return result;};
  const request={snapshotToken:captionSnapshotToken(session.captions),captionIds:['shared-cue'],anchorCaptionId:'shared-cue',targetTime:5,expected:session.captions,duration:20};
  assert.equal(await h.studio.saveCaptionSync(session,request),true);
  assert.equal(h.studio.learning.range,undefined,'Saving sync exits the stale loop');
  assert.equal(sent.length,1);assert.deepEqual(sent[0].request,request);
  assert.equal(h.studio.video?.captions[0].start,5);assert.equal(h.studio.video?.lastCaptionSync?.id,'revision');
 }finally{h.close();}
});

test('closing sync while pause is pending stops before capturing or issuing further commands',async()=>{
 const h=harness();try{
  await ready(h,yt);const pause=deferred<void>();let active=true;const calls:PlayerCommand[]=[];
  h.bridge.player=async(command)=>{calls.push(structuredClone(command));if(command.type==='pause')await pause.promise;};
  const preparing=h.studio.prepareCaptionSync(()=>active);active=false;pause.resolve();
  assert.equal(await preparing,null);assert.deepEqual(calls,[{type:'pause'}]);
 }finally{h.close();}
});

test('sync refuses unconfirmed pause and active microphone recording',async()=>{
 const h=harness();try{
  await ready(h,yt);h.emit(yt,{paused:false});await h.settle();
  await assert.rejects(h.studio.prepareCaptionSync(),/尚未确认视频暂停/);
  h.studio.setIsRecording(true);h.calls.length=0;
  await assert.rejects(h.studio.prepareCaptionSync(),/停止并保存录音/);assert.equal(h.calls.length,0);
 }finally{h.close();}
});

test('sync context cannot dispatch after reopening the same video and late results cannot change a new video',async()=>{
 const h=harness();try{
  await ready(h,yt);const session=await h.studio.prepareCaptionSync();assert.ok(session);
  const request={snapshotToken:captionSnapshotToken(session.captions),captionIds:['shared-cue'],anchorCaptionId:'shared-cue',targetTime:5,expected:session.captions};
  let calls=0;h.bridge.resyncCaptions=async()=>{calls++;return yt;};
  await h.studio.begin(yt.id);h.emit(yt);await h.settle();
  assert.equal(await h.studio.saveCaptionSync(session,request),false);assert.equal(calls,0);
  const current=await h.studio.prepareCaptionSync();assert.ok(current);
  const pending=deferred<VideoRecord>();h.bridge.resyncCaptions=async()=>pending.promise;
  const saving=h.studio.saveCaptionSync(current,request);
  await h.studio.begin(p2.id);h.emit(p2);await h.settle();pending.resolve({...yt,title:'old sync response'});
  assert.equal(await saving,false);assert.equal(h.studio.video?.id,p2.id);assert.equal(h.studio.notice,'');
 }finally{h.close();}
});

test('undo checks revision again after pausing and keeps a newer revision intact',async()=>{
 const record={...yt,lastCaptionSync:{id:'old',captionIds:['shared-cue'],createdAt:1}};
 const h=harness([record]);try{
  await ready(h,record);const pause=deferred<void>();let undoCalls=0;
  h.bridge.player=async(command)=>{if(command.type==='pause')await pause.promise;};
  h.bridge.undoCaptionSync=async()=>{undoCalls++;return yt;};
  const undo=h.studio.undoCaptionSync();
  h.videoEvent({...record,lastCaptionSync:{id:'new',captionIds:['shared-cue'],createdAt:2}});pause.resolve();
  await assert.rejects(undo,/同步记录已改变/);assert.equal(undoCalls,0);assert.equal(h.studio.video?.lastCaptionSync?.id,'new');
 }finally{h.close();}
});

test('retrying an explicit source repair remains forced instead of reopening cached captions',async()=>{
 const h=harness();try{
  await ready(h,yt);const forces:boolean[]=[];
  h.bridge.prepareVideo=async(_id,force)=>{forces.push(!!force);if(forces.length===1)throw new Error('controlled repair failure');return yt;};
  await h.studio.regenerate();await h.studio.retryCaptions();assert.deepEqual(forces,[true,true]);
 }finally{h.close();}
});
