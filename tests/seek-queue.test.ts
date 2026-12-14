import test,{before} from 'node:test';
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
before(async()=>{const result=await build({entryPoints:['src/renderer/useStudio.ts'],bundle:true,write:false,platform:'node',format:'cjs',plugins:[{name:'seek-queue-hook-scheduler',setup(builder){builder.onResolve({filter:/^react$/},()=>({path:'react',namespace:'seek-queue'}));builder.onLoad({filter:/.*/,namespace:'seek-queue'},()=>({contents:'export const {useState,useRef,useCallback,useEffect,useMemo}=globalThis.__hooks;'}));}}]});code=result.outputFiles[0].text;});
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

test('a sentence click cancels a pending restoration instead of waiting for its deadline',async()=>{
 const h=harness();try{
  await h.settle();const old=deferred<SeekReceipt|void>(),calls:PlayerCommand[]=[];
  let restoring=false,cancellations=0;
  h.bridge.player=async(command,id)=>{
   calls.push(structuredClone(command));
   if(command.type==='pause'&&command.cancelSeek)assert.equal(id,yt.id,'cancellation carries the old expected video identity');
   if(command.type==='seek'&&command.time===yt.position){restoring=true;return old.promise;}
   if(command.type==='pause'&&command.cancelSeek&&restoring){cancellations++;old.reject(new Error('obsolete restore cancelled'));}
   return receipt(command);
  };
  await h.studio.begin(yt.id);h.emit(yt);await h.settle();
  assert.deepEqual(calls.map(c=>c.type),['pause','rate','seek']);
  h.studio.jump(sentence(2));await h.settle();
  assert.equal(cancellations,1);
  assert.deepEqual(calls[3],{type:'pause',cancelSeek:true});
  assert.deepEqual(calls.map(c=>c.type),['pause','rate','seek','pause','seek']);
  assert.deepEqual(calls.filter(c=>c.type==='seek').map(c=>c.type==='seek'&&c.time),[12,2]);
  assert.equal(h.studio.error,'');
  h.emit(yt,{time:2.2});await h.settle();assert.equal(h.saved.at(-1)?.position,2.2);
 }finally{h.close();}
});

test('rapid queued sentence clicks send only the newest seek after the earlier non-seek command',async()=>{
 const h=harness();try{
  await ready(h,yt);const gate=deferred<void>(),calls:PlayerCommand[]=[];
  h.bridge.player=async command=>{calls.push(structuredClone(command));if(command.type==='rate')await gate.promise;return receipt(command);};
  const changing=h.studio.commands([{type:'rate',rate:1.5}]);await h.settle();
  h.studio.jump(sentence(2));h.studio.jump(sentence(6));h.studio.jump(sentence(9));await h.settle();
  assert.deepEqual(calls,[{type:'rate',rate:1.5}]);
  gate.resolve();await changing;await h.settle();
  assert.deepEqual(calls,[{type:'rate',rate:1.5},{type:'seek',time:9,play:true}]);
 }finally{h.close();}
});

test('one cancellation covers a click burst and its late acknowledgement cannot pause the newest seek',async()=>{
 const h=harness();try{
  await ready(h,yt);const old=deferred<SeekReceipt|void>(),cancelAck=deferred<void>();
  const calls:PlayerCommand[]=[];let cancellations=0;
  h.bridge.player=async command=>{
   calls.push(structuredClone(command));
   if(command.type==='seek'&&command.time===2)return old.promise;
   if(command.type==='pause'&&command.cancelSeek){cancellations++;old.reject(new Error('cancel notification precedes pause acknowledgement'));await cancelAck.promise;}
   return receipt(command);
  };
  h.studio.jump(sentence(2));await h.settle();
  h.studio.jump(sentence(4));h.studio.jump(sentence(7));h.studio.jump(sentence(9));await h.settle();
  assert.equal(cancellations,1);
  assert.deepEqual(calls,[{type:'seek',time:2,play:true},{type:'pause',cancelSeek:true}]);
  cancelAck.resolve();await h.settle();
  assert.deepEqual(calls,[{type:'seek',time:2,play:true},{type:'pause',cancelSeek:true},{type:'seek',time:9,play:true}]);
  assert.equal(h.studio.error,'');
 }finally{h.close();}
});

test('superseded seek batches retain their later rate and pause commands in order',async()=>{
 const h=harness();try{
  await ready(h,yt);const old=deferred<SeekReceipt|void>(),calls:PlayerCommand[]=[];
  h.bridge.player=async command=>{calls.push(structuredClone(command));if(command.type==='seek'&&command.time===2)return old.promise;if(command.type==='pause'&&command.cancelSeek)old.reject(new Error('cancelled'));return receipt(command);};
  const first=h.studio.commands([{type:'seek',time:2,play:true},{type:'rate',rate:0.75},{type:'pause',clearStop:true}]);await h.settle();
  const last=h.studio.commands([{type:'seek',time:9,play:true}]);
  await Promise.all([first,last]);await h.settle();
  assert.deepEqual(calls,[{type:'seek',time:2,play:true},{type:'pause',cancelSeek:true},{type:'rate',rate:0.75},{type:'pause',clearStop:true},{type:'seek',time:9,play:true}]);
 }finally{h.close();}
});

test('a seek for another generation/video never sends a cancellation pause to the new page',async()=>{
 const h=harness();try{
  await ready(h,yt);const old=deferred<SeekReceipt|void>();const calls:Array<{command:PlayerCommand,id?:string}>=[];
  h.bridge.player=async(command,id)=>{calls.push({command:structuredClone(command),id});if(command.type==='seek'&&id===yt.id)return old.promise;return receipt(command);};
  h.studio.jump(sentence(2));await h.settle();
  await h.studio.begin(p2.id);h.emit(p2);await h.settle();
  assert.deepEqual(calls,[{command:{type:'seek',time:2,play:true},id:yt.id}]);
  old.reject(new Error('old document disposed by navigation'));await h.settle();
  assert.deepEqual(calls.slice(1),[
   {command:{type:'pause'},id:p2.id},{command:{type:'rate',rate:p2.speed},id:p2.id},
   {command:{type:'seek',time:p2.position,play:false},id:p2.id}
  ]);
  assert.equal(h.studio.selectedId,p2.id);assert.equal(h.studio.error,'');
 }finally{h.close();}
});

test('recording blocks a new playing seek without cancelling the active seek or issuing playback',async()=>{
 const h=harness();try{
  await ready(h,yt);const old=deferred<SeekReceipt|void>(),calls:PlayerCommand[]=[];
  h.bridge.player=async command=>{calls.push(structuredClone(command));if(command.type==='seek')return old.promise;};
  const first=h.studio.commands([{type:'seek',time:2,play:true}]);await h.settle();
  h.studio.setIsRecording(true);
  const blocked=h.studio.commands([{type:'seek',time:9,play:true}]);await h.settle();
  assert.deepEqual(calls,[{type:'seek',time:2,play:true}]);
  old.resolve({seekToken:'original',time:2,paused:true});await Promise.all([first,blocked]);await h.settle();
  assert.equal(calls.length,1);
 }finally{h.close();}
});

test('the newest loop retains its own cue and receipt without becoming manually paused by cancellation',async()=>{
 const h=harness();try{
  await ready(h,yt);const old=deferred<SeekReceipt|void>(),calls:PlayerCommand[]=[];
  h.bridge.player=async command=>{calls.push(structuredClone(command));if(command.type==='seek'&&command.time===2)return old.promise;if(command.type==='pause'&&command.cancelSeek)old.reject(new Error('superseded cue'));return receipt(command,'new-cue');};
  h.studio.loop(sentence(2));await h.settle();
  h.studio.loop(sentence(9));await h.settle();
  assert.equal(h.studio.learning.phase,'playing');assert.equal(h.studio.learning.seekToken,'new-cue');
  assert.equal(h.studio.learning.manualPaused,undefined);
  assert.equal(h.studio.learning.range?.start,9);assert.equal(h.studio.learning.range?.end,10);
  assert.deepEqual(calls.at(-1),{type:'seek',time:9,play:true,stopAt:10});
  assert.equal(h.studio.error,'');
 }finally{h.close();}
});

test('the latest seek protects progress until its own acknowledgement, including after an obsolete success',async()=>{
 const h=harness();try{
  await ready(h,yt);const old=deferred<SeekReceipt|void>(),latest=deferred<SeekReceipt|void>(),cancelAck=deferred<void>();
  const calls:PlayerCommand[]=[];
  h.bridge.player=async command=>{
   calls.push(structuredClone(command));if(command.type==='seek')return command.time===2?old.promise:latest.promise;
   if(command.type==='pause'&&command.cancelSeek){old.resolve({seekToken:'obsolete',time:2,paused:false});await cancelAck.promise;}
  };
  h.studio.jump(sentence(2));await h.settle();h.studio.jump(sentence(9));await h.settle();
  h.emit(yt,{time:2,paused:false});await h.settle();assert.equal(h.saved.length,0);
  cancelAck.resolve();await h.settle();
  h.emit(yt,{time:2.1,paused:false});await h.settle();assert.equal(h.saved.length,0);
  latest.resolve({seekToken:'latest',time:9,paused:false});await h.settle();
  h.emit(yt,{time:9.2,paused:false});await h.settle();h.studio.changePage('browse');await h.settle();assert.equal(h.saved.at(-1)?.position,9.2);
 }finally{h.close();}
});

test('a failed cancellation does not release the next seek before the original operation settles',async()=>{
 const h=harness();try{
  await ready(h,yt);const old=deferred<SeekReceipt|void>(),calls:PlayerCommand[]=[];
  h.bridge.player=async command=>{
   calls.push(structuredClone(command));
   if(command.type==='seek'&&command.time===2)return old.promise;
   if(command.type==='pause'&&command.cancelSeek)throw new Error('cancellation RPC failed fixture');
   return receipt(command);
  };
  h.studio.jump(sentence(2));await h.settle();h.studio.jump(sentence(9));await h.settle();
  assert.deepEqual(calls,[{type:'seek',time:2,play:true},{type:'pause',cancelSeek:true}]);
  assert.equal(h.studio.error,'');
  old.reject(new Error('original seek finally timed out'));await h.settle();
  assert.deepEqual(calls.at(-1),{type:'seek',time:9,play:true});assert.equal(h.studio.error,'');
 }finally{h.close();}
});

test('sentence jump locks active highlight until SeekReceipt arrives and tolerates sub-frame audio keyframe landing',async()=>{
 const captions:Caption[]=[
  {id:'c1',start:2,end:4,text:'First.',translation:'一',source:'youtube'},
  {id:'c2',start:10,end:12,text:'Target.',translation:'二',source:'youtube'}
 ];
 const custom={...yt,captions};
 const h=harness([custom]);
 try{
  await ready(h,custom);
  h.emit(custom,{time:2.5,paused:false});await h.settle();
  assert.equal(h.studio.currentIndex,0);
  const seekGate=deferred<SeekReceipt|void>();
  h.bridge.player=async command=>command.type==='seek'?seekGate.promise:undefined;
  h.studio.jump(captions[1]);await h.settle();
  // Before SeekReceipt arrives, stale player ticks at 2.6s must NOT snap highlight back to c1.
  h.emit(custom,{time:2.6,paused:false});await h.settle();
  assert.equal(h.studio.currentIndex,1);
  assert.equal(h.studio.caption?.id,'c2');
  // Native media lands 15ms early at an audio frame boundary (9.985s for 10.000s target).
  seekGate.resolve({seekToken:'landed-subframe',time:9.985,paused:false});await h.settle();
  h.emit(custom,{time:9.99,paused:false,seekToken:'landed-subframe'});await h.settle();
  assert.equal(h.studio.currentIndex,1,'Sub-frame landing floor keeps target row highlighted until clock crosses 10.000s');
  // Once clock advances normally past target, normal clock tracking resumes.
  h.emit(custom,{time:10.2,paused:false,seekToken:'landed-subframe'});await h.settle();
  assert.equal(h.studio.currentIndex,1);
  h.emit(custom,{time:12.5,paused:false,seekToken:'landed-subframe'});await h.settle();
  assert.equal(h.studio.currentIndex,-1);
 }finally{h.close();}
});


