import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {spawnSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import path from 'node:path';

// State fixtures execute Swift-produced JavaScript. Real WebKit startup/seek
// evidence is recorded separately in work/seek-timeout-20261114/live-webkit.
mkdirSync(path.resolve('work/seek-timeout-20261114'),{recursive:true});
const directory=mkdtempSync(path.resolve('work/seek-timeout-20261114/readiness-fixture-'));
after(()=>rmSync(directory,{recursive:true,force:true}));
const binary=path.join(directory,'scripts');
const compile=spawnSync('/usr/bin/swiftc',['-swift-version','5','-module-cache-path',path.resolve('work/swift-module-cache'),path.resolve('native/BridgeScripts.swift'),path.resolve('tests/NativeBridgeFixtures.swift'),'-o',binary],{encoding:'utf8'});
assert.equal(compile.status,0,compile.stderr);
const output=spawnSync(binary,[],{encoding:'utf8'});assert.equal(output.status,0,output.stderr);
const scripts=JSON.parse(output.stdout);

function events(){
 const listeners=new Map();
 return {listeners,
  addEventListener(name,callback){if(!listeners.has(name))listeners.set(name,new Set());listeners.get(name).add(callback);},
  removeEventListener(name,callback){listeners.get(name)?.delete(callback);},
  emit(name){for(const callback of [...(listeners.get(name)||[])])callback();}
 };
}
function media(){
 let currentTime=0;
 return {...events(),currentSrc:'blob:synthetic-media-a',readyState:1,duration:120,paused:false,seeking:false,playbackRate:1,pauseCalls:0,assignments:0,
  get currentTime(){return currentTime;},set currentTime(value){this.assignments++;currentTime=value;this.seeking=true;this.emit('seeking');},
  pause(){this.pauseCalls++;this.paused=true;this.emit('pause');},async play(){this.paused=false;},
  finishSeek(){this.seeking=false;this.emit('seeked');}
 };
}
function harness(bilibili=false){
 const state={video:media(),id:'newVideo123',matches:true,ad:false,cid:'222'};
 const player={querySelector:()=>state.video,getVideoData:()=>({video_id:state.matches?state.id:'oldVideo123'}),classList:{contains:()=>state.ad}};
 const document={...events(),title:'Synthetic fixture',querySelector:selector=>selector==='#movie_player'||selector==='.bpx-player-container'?player:selector==='video'?state.video:null};
 const window={};window.top=window;
 const location={href:'https://www.youtube.com/watch?v=newVideo123'};
 let expected='newVideo123';
 if(bilibili){
  location.href='https://www.bilibili.com/video/BV59cc94a53c/?p=2';expected='bilibili:BV59cc94a53c:p2';
  window.player={getManifest:()=>({bvid:'BV59cc94a53c',p:2,cid:state.cid})};
 }
 const timers=new Map();let nextTimer=0,nextToken=0;
 const context=vm.createContext({window,document,location,URL,
  setTimeout(callback){timers.set(++nextTimer,callback);return nextTimer;},clearTimeout:id=>timers.delete(id)});
 const read=()=>vm.runInContext(scripts.state,context);
 const command=command=>{
  context.input=command;context.expected=expected;context.token=`synthetic-${++nextToken}`;
  return vm.runInContext(`(async(command,seekToken,expectedVideoID)=>{${scripts.command}\n})(input,token,expected)`,context);
 };
 return {state,document,window,context,read,command,timers};
}

test('first metadata-only read and direct seek cannot pause or seek before media becomes playable',async()=>{
 for(const bilibili of [false,true]){
  const h=harness(bilibili);
  for(const readiness of [1,2]){
   h.state.video.readyState=readiness;assert.equal(h.read().ready,false);
   await assert.rejects(h.command({type:'seek',time:60,play:false}),/视频尚未准备好/);
   assert.equal(h.state.video.pauseCalls,0);assert.equal(h.state.video.assignments,0);assert.equal(h.timers.size,0);
  }
  h.state.video.readyState=3;assert.equal(h.read().ready,true);
  const pending=h.command({type:'seek',time:60,play:false});
  assert.equal(h.state.video.pauseCalls,1);assert.equal(h.state.video.assignments,1);
  h.state.video.finishSeek();const receipt=await pending;assert.equal(receipt.time,60);assert.equal(receipt.paused,true);
  const ordinary=harness(bilibili);await ordinary.command({type:'pause'});
  assert.equal(ordinary.state.video.pauseCalls,1,'Ordinary pause keeps its existing metadata-only semantics');
 }
});

test('initialized media remains ready during buffering and replacement seeks still require actual completion',async()=>{
 for(const bilibili of [false,true]){
  const h=harness(bilibili);h.state.video.readyState=3;assert.equal(h.read().ready,true);
  for(const readiness of [2,1]){h.state.video.readyState=readiness;assert.equal(h.read().ready,true);}
  const first=h.command({type:'seek',time:10,play:false});const cancelled=assert.rejects(first,/已取消/);
  let settled=false;const latest=h.command({type:'seek',time:60,play:false}).then(receipt=>{settled=true;return receipt;});
  await cancelled;assert.equal(h.read().ready,true);assert.equal(h.state.video.currentTime,60);assert.equal(settled,false);
  h.state.video.emit('seeked');await Promise.resolve();assert.equal(settled,false,'A stale seeked while seeking cannot acknowledge assignment');
  h.state.video.finishSeek();const receipt=await latest;assert.equal(receipt.time,60);assert.equal(receipt.paused,true);assert.equal(h.timers.size,0);
 }
});

test('first-playable state resets on source, identity, node, emptied and navigation changes without listener buildup',()=>{
 for(const boundary of ['source','key','cid','node','emptied','navigation','mismatch','advertisement']){
  const h=harness(boundary==='cid');const original=h.state.video;
  original.readyState=3;assert.equal(h.read().ready,true);
  const prior=h.window.__tingjuMediaReadiness;
  for(let i=0;i<5;i++)h.read();
  assert.equal(original.listeners.get('emptied').size,1);assert.equal(h.document.listeners.get('yt-navigate-start').size,1);
  original.readyState=1;
  if(boundary==='source')original.currentSrc='blob:synthetic-media-b';
  if(boundary==='key'){h.state.id='otherVid456';h.context.location.href='https://www.youtube.com/watch?v=otherVid456';}
  if(boundary==='cid')h.state.cid='333';
  if(boundary==='node')h.state.video=media();
  if(boundary==='emptied')original.emit('emptied');
  if(boundary==='navigation')h.document.emit('yt-navigate-start');
  if(boundary==='mismatch')h.state.matches=false;
  if(boundary==='advertisement')h.state.ad=true;
  assert.equal(h.read().ready,false,`${boundary}: metadata alone cannot inherit earlier readiness`);
  assert.notEqual(h.window.__tingjuMediaReadiness,prior);
  assert.equal(original.listeners.get('emptied').has(prior.dispose),false,`${boundary}: old reset listener removed`);
  assert.equal(h.document.listeners.get('yt-navigate-start').has(prior.dispose),false);
  h.state.matches=true;h.state.ad=false;h.state.video.readyState=3;assert.equal(h.read().ready,true);
  assert.equal(h.state.video.listeners.get('emptied').size,1);assert.equal(h.document.listeners.get('yt-navigate-start').size,1);
 }
});
