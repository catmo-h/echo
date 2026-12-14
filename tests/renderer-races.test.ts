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
before(async()=>{const result=await build({entryPoints:['src/renderer/useStudio.ts'],bundle:true,write:false,platform:'node',format:'cjs',plugins:[{name:'renderer-races-hook-scheduler',setup(builder){builder.onResolve({filter:/^react$/},()=>({path:'react',namespace:'renderer-races'}));builder.onLoad({filter:/.*/,namespace:'renderer-races'},()=>({contents:'export const {useState,useRef,useCallback,useEffect,useMemo}=globalThis.__hooks;'}));}}]});code=result.outputFiles[0].text;});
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
  player:async(command:PlayerCommand)=>{calls.push(structuredClone(command));if(command.type==='seek'){token=`race-${++serial}`;return {seekToken:token,time:command.time,paused:!command.play};}},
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


// Additional QA5 deterministic hook fixtures; no actual media or personal state.
test('QA5 concurrent favorite clicks should retain one logical saved sentence',async()=>{
 const h=harness();try{
  await ready(h,p1);const writes:SavedSentence[]=[],release:Array<()=>void>=[];
  h.bridge.saveSentence=async value=>{writes.push(structuredClone(value));await new Promise<void>(resolve=>release.push(resolve));};
  const first=h.studio.toggleSaved(p1.captions[0]);
  const second=h.studio.toggleSaved(p1.captions[0]);
  assert.equal(writes.length,1,'one pending logical save must not create a second persistent ID');
  release.forEach(fn=>fn());await Promise.all([first,second]);await h.settle();
  assert.equal(h.studio.snapshot?.saved.filter(s=>s.videoId===p1.id&&s.caption.id===p1.captions[0].id).length,1);
 }finally{h.close();}
});

test('QA5 duplicate caption retry must not cancel and release the second pending attempt',async()=>{
 const h=harness();try{
  await ready(h,p1);const requests:Array<{resolve:(value:VideoRecord)=>void;reject:(error:Error)=>void}>=[];
  h.bridge.prepareVideo=()=>new Promise((resolve,reject)=>requests.push({resolve,reject}));
  const first=h.studio.retryCaptions();const second=h.studio.retryCaptions();await h.settle();
  if(requests.length>1){requests[0].reject(new Error('First preparation cancelled by second retry'));await first;await h.settle();}
  assert.equal(h.studio.loading,true,'older cancellation must not hide the second pending preparation');
  assert.equal(requests.length,1,'pending retry should not start another preparation');
  requests.at(-1)!.resolve(p1);await Promise.all([first,second]);await h.settle();
 }finally{h.close();}
});

test('QA5 failed P1 navigation completing after P2 cannot replace P2 state or errors',async()=>{
 const h=harness();try{
  await h.settle();let reject!: (error:Error)=>void;
  h.bridge.navigate=async url=>{if(url===p1.url)await new Promise<void>((_,r)=>reject=r);};
  const first=h.studio.begin(p1.id);await h.settle();
  await h.studio.begin(p2.id);h.emit(p2);await h.settle();
  reject(new Error('P1 navigation timeout fixture'));await first;await h.settle();
  assert.equal(h.studio.selectedId,p2.id);assert.equal(h.studio.video?.id,p2.id);
  assert.equal(h.studio.error,'');assert.equal(h.studio.loading,false);
  assert.equal(h.studio.snapshot?.videos.find(v=>v.id===p1.id)?.position,6);
 }finally{h.close();}
});

test('QA5 retrying failed restore keeps saved position until successful acknowledgement',async()=>{
 const h=harness();try{
  await h.settle();let fail=true;const original=h.bridge.player;
  h.bridge.player=async(command,id)=>{if(command.type==='seek'&&fail)throw new Error('Seek timeout fixture');return original(command,id);};
  await h.studio.begin(p1.id);h.emit(p1);await h.settle();
  h.emit(p1,{time:0});await h.settle();assert.equal(h.saved.length,0);
  fail=false;await h.studio.begin(p1.id);h.emit(p1);await h.settle();
  assert.ok(h.calls.some(c=>c.type==='seek'&&c.time===6));
  h.emit(p1,{time:6.2});await h.settle();assert.equal(h.saved.at(-1)?.position,6.2);
 }finally{h.close();}
});

test('QA5 banner retry of a failed restore releases progress protection on success',async()=>{
 const h=harness();try{
  await h.settle();let fail=true;const original=h.bridge.player;
  h.bridge.player=async(command,id)=>{if(command.type==='seek'&&fail)throw new Error('Seek timeout fixture');return original(command,id);};
  await h.studio.begin(p1.id);h.emit(p1);await h.settle();
  assert.equal(typeof h.studio.errorRetry,'function');
  assert.equal(h.saved.length,0);
  fail=false;await h.studio.runRetry(h.studio.errorRetry!);await h.settle();
  assert.ok(h.calls.some(c=>c.type==='seek'&&c.time===6));
  h.emit(p1,{time:6.2});await h.settle();
  assert.equal(h.saved.at(-1)?.position,6.2,'successful Retry action must release the original restoration guard');
 }finally{h.close();}
});

test('QA5 reloading an in-flight native P2 navigation does not reopen selected P1',async()=>{
 const h=harness();try{
  await ready(h,p1);
  h.emit(p2,{ready:false,loading:true,error:undefined});await h.settle();
  assert.equal(h.studio.selectedId,p1.id,'new native page has not become ready yet');
  await h.studio.runRetry(h.studio.retryVideo);await h.settle();
  assert.equal(h.navigations.at(-1),p2.url,'reload must preserve the intended P2 target');
 }finally{h.close();}
});
