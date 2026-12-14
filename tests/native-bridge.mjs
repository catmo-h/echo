import assert from 'node:assert/strict';
import vm from 'node:vm';
import {spawnSync} from 'node:child_process';

const fixtureBinary=process.argv[2];
const fixture=spawnSync(fixtureBinary,[],{encoding:'utf8'});
if(fixture.status!==0) throw new Error(fixture.stderr || 'Cannot read native bridge scripts');
const scripts=JSON.parse(fixture.stdout);

function appContext(origin='http://127.0.0.1:12345',top=true){
 const messages=[];
 const window={webkit:{messageHandlers:{app:{postMessage:message=>messages.push(message)}}}};
 window.top=top?window:{};
 const context=vm.createContext({window,location:{origin},setTimeout:()=>1,clearTimeout(){},console,Uint8Array});
 vm.runInContext(scripts.app,context);
 return {window,messages};
}
{
 const {window,messages}=appContext();
 const reply=window.tingju.snapshot();
 assert.equal(messages[0].method,'snapshot');
 window.__tingjuResolve({id:messages[0].id,result:{videos:[],saved:[]}});
 assert.deepEqual(await reply,{videos:[],saved:[]});
 const recording=window.tingju.saveRecording({id:'test'},new Uint8Array([12,34,56]));
 assert.equal(JSON.stringify(messages[1].args[1]),'[12,34,56]');
 window.__tingjuResolve({id:messages[1].id,result:null});await recording;
 const loaded=window.tingju.readRecording('test');
 window.__tingjuResolve({id:messages[2].id,result:[56,34,12]});
 assert.deepEqual(Array.from(await loaded),[56,34,12]);
 let received=0;const off=window.tingju.onPlayer(()=>received++);
 window.__tingjuEvent('player',{});off();window.__tingjuEvent('player',{});
 assert.equal(received,1);
 const spoken=window.tingju.speak({requestId:'one',text:'hello'});
 assert.equal(messages.at(-1).method,'speak');window.__tingjuResolve({id:messages.at(-1).id,result:null});await spoken;
 let speechEvent;const offSpeech=window.tingju.onSpeech(value=>speechEvent=value);
 window.__tingjuEvent('speech',{requestId:'one',status:'speaking'});offSpeech();
 assert.equal(speechEvent.status,'speaking');window.__tingjuEvent('speech',{status:'finished'});assert.equal(speechEvent.status,'speaking');
 for(const method of ['openModelSettings','listSpeechVoices','stopSpeech','organizeCaptions','resyncCaptions','undoCaptionSync','setFullscreen','setFullscreenCaption','onFullscreen']) assert.equal(typeof window.tingju[method],'function');
 for(const [method,args] of [['resyncCaptions',['newVideo123',{captionIds:['c-1'],targetTime:4}]],['undoCaptionSync',['newVideo123','synthetic-revision']]]){
  const result=window.tingju[method](...args),message=messages.at(-1);
  assert.equal(message.method,method);assert.equal(JSON.stringify(message.args),JSON.stringify(args));
  window.__tingjuResolve({id:message.id,result:{id:'newVideo123'}});assert.deepEqual(await result,{id:'newVideo123'});
 }
 for(const origin of ['https://www.youtube.com','https://www.bilibili.com','https://v.qq.com','http://127.0.0.1:12346','https://127.0.0.1:12345','http://localhost:12345']){
  const rejected=appContext(origin);assert.equal(rejected.window.tingju,undefined);assert.equal(rejected.messages.length,0);
 }
 const subframe=appContext('http://127.0.0.1:12345',false);assert.equal(subframe.window.tingju,undefined);assert.equal(subframe.messages.length,0);
}

const newID='newVideo123';
const oldID='oldVideo123';
function playerContext({id=newID,dataId=newID,responseId=newID,ad=false,captionTracks=[]}={}){
 const mediaListeners=new Map();let time=4;
 const tracks=[];
 const video={duration:25,paused:false,seeking:false,playbackRate:0.75,readyState:4,playCalls:0,
  get currentTime(){return time;},set currentTime(value){time=value;this.seeking=true;},
  advanceTo(value){time=value;},
  pause(){this.paused=true;this.emit('pause');},async play(){this.playCalls++;this.paused=false;},
  addEventListener(name,callback){if(!mediaListeners.has(name))mediaListeners.set(name,new Set());mediaListeners.get(name).add(callback);},
  removeEventListener(name,callback){mediaListeners.get(name)?.delete(callback);},
  emit(name){for(const callback of [...(mediaListeners.get(name)||[])])callback();},
  finishSeek(){this.seeking=false;this.emit('seeked');},
  addTextTrack(){const track={mode:'disabled',cues:[],addCue(cue){this.cues.push(cue);},removeCue(cue){this.cues=this.cues.filter(item=>item!==cue);}};tracks.push(track);return track;}
 };
 const player={querySelector:()=>video,getVideoData:()=>({video_id:dataId,title:'Current title'}),classList:{contains:()=>ad},getPlayerResponse:()=>({videoDetails:{videoId:responseId},captions:{playerCaptionsTracklistRenderer:{captionTracks}}})};
 const messages=[];const listeners={};
 class Element{constructor(editable=false,range=false){this.editable=editable;this.isContentEditable=editable;this.range=range;}closest(){return this.editable?this:null;}matches(){return this.range;}}
 const document={title:'Page title',querySelector:selector=>selector==='#movie_player'?player:selector==='video'?video:null,addEventListener:(event,callback)=>{listeners[event]=callback;},removeEventListener:(event,callback)=>{if(listeners[event]===callback)delete listeners[event];}};
 const window={addEventListener:(event,callback,capture)=>{listeners[event]=callback;listeners[event+'Capture']=capture;},__tingjuLearning:true,webkit:{messageHandlers:{player:{postMessage:value=>messages.push(value)}}}};window.top=window;
 class VTTCue{constructor(start,end,text){this.startTime=start;this.endTime=end;this.text=text;this.pauseOnExit=false;}}
 const timers=new Map();let timerCount=0;
 const context=vm.createContext({window,document,location:{href:`https://www.youtube.com/watch?v=${id}`},URL,setInterval(){},setTimeout(callback){timers.set(++timerCount,callback);return timerCount;},clearTimeout(id){timers.delete(id);},Element,VTTCue,console});
 return {context,messages,listeners,Element,video,tracks,mediaListeners,timers};
}
let tokenCount=0;
function commandIn(test,command,expectedVideoID=newID){
 test.context.commandInput=command;test.context.seekInput=`test-seek-${++tokenCount}`;test.context.expectedInput=expectedVideoID;
 return vm.runInContext(`(async (command,seekToken,expectedVideoID)=>{${scripts.command}\n})(commandInput,seekInput,expectedInput)`,test.context);
}
{
 const test=playerContext();
 await commandIn(test,{type:'pause'},oldID);
 assert.equal(test.video.paused,false,'A stale ordinary pause must not stop a newly selected video');
 let updates=0;test.context.window.__tingjuEmitPlayer=()=>updates++;
 await commandIn(test,{type:'pause'});await commandIn(test,{type:'pause'});await commandIn(test,{type:'play'});
 assert.ok(updates>=3,'Both ordinary pause and play acknowledge their resulting state immediately');
}
{
 const test=playerContext();const styles=new Map();
 test.context.document.getElementById=id=>styles.get(id);
 test.context.document.createElement=()=>({textContent:'',remove(){styles.delete(this.id);}});
 test.context.document.documentElement={appendChild:style=>styles.set(style.id,style)};
 vm.runInContext(scripts.learn,test.context);
 assert.equal(styles.size,1,'A watch page with a real video enables focused CSS');
 const originalQuery=test.context.document.querySelector;
 test.context.document.querySelector=()=>null;test.context.window.__tingjuSyncLearningMode();
 assert.equal(styles.size,0,'Loading or error pages without a player remain visible');
 test.context.document.querySelector=originalQuery;test.context.location.href='https://www.youtube.com/';
 test.context.window.__tingjuSyncLearningMode();assert.equal(styles.size,0,'Homepage content must remain visible even with a preview video');
 test.context.location.href='https://consent.youtube.com/';test.context.window.__tingjuSyncLearningMode();assert.equal(styles.size,0);
 test.context.location.href=`https://www.youtube.com/watch?v=${newID}`;test.context.window.__tingjuSyncLearningMode();assert.equal(styles.size,1);
 vm.runInContext(scripts.browse,test.context);assert.equal(styles.size,0);
 vm.runInContext(scripts.remote,test.context);
 assert.equal(typeof test.messages.at(-1).documentToken,'string','Native can distinguish a newly committed document from old reload frames');
}
{
 const test=playerContext();test.context.document.querySelector=()=>null;
 assert.equal(await commandIn(test,{type:'pause'}),null,'Opening settings without a video is an idempotent pause');
 assert.equal(await commandIn(test,{type:'pause',clearStop:true}),null);
 await assert.rejects(commandIn(test,{type:'play'}),/视频尚未准备好/);
 await assert.rejects(commandIn(test,{type:'seek',time:10,play:true}),/视频尚未准备好/);
}
{
 const test=playerContext();
 const pending=commandIn(test,{type:'seek',time:10,play:true,stopAt:10.05});test.video.finishSeek();await pending;
 test.context.document.querySelector=()=>null;
 await commandIn(test,{type:'pause'});
 assert.equal(test.video.paused,true,'A detached old video is also paused');
 assert.equal(test.context.window.__tingjuPlaybackControl,undefined);assert.equal(test.tracks[0].cues.length,0);
}
{
 const current=vm.runInContext(scripts.state,playerContext().context);
 assert.equal(current.ready,true);assert.equal(current.title,'Current title');assert.equal(current.videoId,newID);
 const stale=vm.runInContext(scripts.state,playerContext({dataId:oldID}).context);
 assert.equal(stale.ready,false);assert.equal(stale.title,'正在加载视频');
 assert.equal(vm.runInContext(scripts.state,playerContext({ad:true}).context).ready,false);
 const track={baseUrl:'https://www.youtube.com/api/timedtext?v=x',languageCode:'en',name:{simpleText:'English'}};
 const captions=vm.runInContext(scripts.captions,playerContext({captionTracks:[track]}).context);
 assert.equal(captions.ready,true);assert.equal(captions.tracks.length,1);
 const old=vm.runInContext(scripts.captions,playerContext({responseId:oldID,captionTracks:[track]}).context);
 assert.equal(old.ready,false);assert.equal(old.tracks.length,0);
}
{
 const {context,messages,listeners,Element}=playerContext();
 vm.runInContext(scripts.shortcuts,context);
 assert.equal(listeners.keydownCapture,true,'Remote shortcuts attach at window capture');
 function key(overrides={}){
  const event={key:'r',code:'KeyR',target:new Element(),preventDefault(){this.prevented=true;},stopImmediatePropagation(){},...overrides};
  listeners.keydown(event);return event;
 }
 const start=messages.length;
 assert.equal(key().prevented,true);assert.equal(messages.at(-1).event,'shortcut');
 assert.equal(key({repeat:true}).prevented,true);assert.equal(messages.length,start+1,'Held keys must be swallowed without forwarding');
 const release={key:'r',code:'KeyR',preventDefault(){this.prevented=true;},stopImmediatePropagation(){}};listeners.keyup(release);assert.equal(release.prevented,true,'Keyup cannot activate a focused page button');
 for(const patch of [{target:new Element(true)},{isComposing:true},{keyCode:229},{metaKey:true},{ctrlKey:true},{altKey:true},{shiftKey:true},{key:'s',code:'KeyS'}]) assert.notEqual(key(patch).prevented,true);
 assert.equal(messages.length,start+1);
 assert.notEqual(key({composedPath:()=>[new Element(true)]}).prevented,true,'Shadow editable paths retain typing');
 assert.notEqual(key({key:'ArrowLeft',code:'ArrowLeft',target:new Element(false,true)}).prevented,true,'Range arrows retain native adjustment');
 assert.equal(key({code:'Space',key:' '}).prevented,true);assert.equal(messages.length,start+2);
 listeners.blur();assert.equal(key({code:'Space',key:' '}).prevented,true);assert.equal(messages.length,start+3,'Blur releases held keys');
 context.window.__tingjuLearning=false;assert.notEqual(key({code:'Space',key:' '}).prevented,true);
}
{
 const test=playerContext();test.video.paused=true;
 vm.runInContext(scripts.remote,test.context);
 vm.runInContext(scripts.shortcuts,test.context);
 const key=(repeat=false)=>({key:' ',code:'Space',repeat,target:new test.Element(),preventDefault(){},stopImmediatePropagation(){}});
 assert.equal(test.messages.at(-1).paused,true);
 // A platform click has changed the real media before either the queued play
 // event or the next polling tick has reached Echo.
 test.video.paused=false;
 const before=test.messages.length;test.listeners.keydown(key());
 const ordered=test.messages.slice(before);
 assert.equal(ordered.length,2);
 assert.equal(ordered[0].videoId,newID);assert.equal(ordered[0].paused,false);
 assert.equal(ordered[1].event,'shortcut');assert.equal(ordered[1].code,'Space');
 test.listeners.keydown(key(true));
 assert.equal(test.messages.length,before+2,'A repeat adds neither a state refresh nor another shortcut');
 test.listeners.keyup(key());test.video.paused=true;
 test.listeners.keydown(key());
 assert.equal(test.messages.at(-2).paused,true,'A direct platform pause is also fresh before the next physical Space');
 assert.equal(test.messages.at(-1).event,'shortcut');
 test.video.paused=false;test.listeners.play();
 assert.equal(test.messages.at(-1).paused,false,'Native media play events publish state without waiting for polling');
 test.video.paused=true;test.listeners.pause();
 assert.equal(test.messages.at(-1).paused,true,'Native media pause events publish state without waiting for polling');
}
{
 const test=playerContext();let resolved=false;
 const seeking=commandIn(test,{type:'seek',time:10,play:true,stopAt:10.05}).then(value=>{resolved=true;return value;});
 await Promise.resolve();
 assert.equal(resolved,false,'Assigning currentTime must not acknowledge a seek');
 assert.equal(test.video.paused,true,'Seek starts from paused media so a short sentence cannot pass before acknowledgement');
 assert.equal(vm.runInContext(scripts.state,test.context).seekToken,undefined,'Uncompleted seeks cannot tag stale clock frames');
 test.video.emit('seeked');await Promise.resolve();assert.equal(resolved,false,'A stale event while seeking cannot acknowledge');
 test.video.finishSeek();const receipt=await seeking;
 assert.equal(receipt.time,10);assert.equal(receipt.paused,false);
 assert.equal(vm.runInContext(scripts.state,test.context).seekToken,receipt.seekToken);
 assert.equal(test.tracks[0].mode,'hidden');assert.equal(test.tracks[0].cues[0].startTime,10);
 assert.equal(test.tracks[0].cues[0].endTime,10.05,'The browser receives the exact 50ms boundary');
 assert.equal(test.tracks[0].cues[0].pauseOnExit,true);
 await commandIn(test,{type:'pause'});assert.equal(test.tracks[0].cues.length,1,'Mid-practice pause retains its end boundary');
 await commandIn(test,{type:'pause',clearStop:true});assert.equal(test.tracks[0].cues.length,0);
 assert.equal(test.timers.size,0);assert.equal(test.mediaListeners.get('seeked').size,0);
}
{
 const test=playerContext();
 const first=commandIn(test,{type:'seek',time:8,play:true,stopAt:8.05}).then(()=>null,error=>error);
 const second=commandIn(test,{type:'seek',time:9,play:true,stopAt:9.05});
 assert.match((await first).message,/取消/);
 assert.equal(test.tracks[0].cues.length,1,'Cancelled seek cleanup must not remove a newer boundary');
 assert.equal(test.tracks[0].cues[0].startTime,9);
 test.video.finishSeek();const receipt=await second;
 assert.equal(vm.runInContext(scripts.state,test.context).seekToken,receipt.seekToken);
 const replay=commandIn(test,{type:'seek',time:9,play:true});await replay;
 assert.equal(test.tracks[0].cues.length,0,'Ordinary sentence replay clears practice stopping');
}
{
 const test=playerContext();test.context.VTTCue=undefined;
 await assert.rejects(commandIn(test,{type:'seek',time:10,play:true,stopAt:10.05}),/不支持句末自动暂停/);
 assert.equal(test.video.paused,true);assert.equal(test.video.currentTime,4,'Unsupported native boundary must fail before playback');
}
{
 const test=playerContext();
 const pending=commandIn(test,{type:'seek',time:10,play:true,stopAt:10.05});
 const rejected=assert.rejects(pending,/超时/);
 for(const callback of [...test.timers.values()])callback();await rejected;
 assert.equal(test.video.paused,true);assert.equal(test.tracks[0].cues.length,0);
 assert.equal(test.mediaListeners.get('seeked').size,0);
}
{
 const test=playerContext();
 const pending=commandIn(test,{type:'seek',time:10,play:true,stopAt:10.05});
 const rejected=assert.rejects(pending,/取消|切换/);
 test.context.location.href=`https://www.youtube.com/watch?v=${oldID}`;
 vm.runInContext(scripts.state,test.context);await rejected;
 assert.equal(test.context.window.__tingjuPlaybackControl,undefined);assert.equal(test.tracks[0].cues.length,0);
}
{
 const test=playerContext();vm.runInContext(scripts.remote,test.context);
 const pending=commandIn(test,{type:'seek',time:10,play:true,stopAt:10.05});
 test.video.finishSeek();const receipt=await pending;const cue=test.tracks[0].cues[0];
 test.video.advanceTo(10.049);cue.onexit();
 assert.equal(test.video.paused,false,'No early tolerance window may pause a 50ms sentence');
 assert.equal(vm.runInContext(scripts.state,test.context).boundaryReached,false);
 test.video.advanceTo(10.05);test.video.pause();
 assert.equal(test.messages.at(-1).boundaryReached,false,'A pause event may arrive before cue exit and is not boundary proof');
 cue.onexit();
 assert.equal(test.messages.at(-1).boundaryReached,true);assert.equal(test.messages.at(-1).seekToken,receipt.seekToken);
 assert.equal(test.video.paused,true);
 await commandIn(test,{type:'pause'});cue.onexit();
 assert.equal(vm.runInContext(scripts.state,test.context).boundaryReached,false,'Explicit pause disarms queued cue exits');
 const plays=test.video.playCalls;
 await commandIn(test,{type:'play'});
 assert.equal(test.video.playCalls,plays,'Resume at the already-exited boundary must not play beyond it');
 assert.equal(test.video.paused,true);assert.equal(vm.runInContext(scripts.state,test.context).boundaryReached,true);
 const oldExit=cue.onexit;
 const next=commandIn(test,{type:'seek',time:10,play:true,stopAt:10.05});test.video.finishSeek();await next;
 oldExit();assert.equal(vm.runInContext(scripts.state,test.context).boundaryReached,false,'A prior loop cue cannot finish its replacement');
 test.video.advanceTo(10.02);await commandIn(test,{type:'pause'});await commandIn(test,{type:'play'});
 assert.equal(test.video.currentTime,10.02,'Mid-loop resume preserves position');assert.equal(test.video.paused,false);
 test.video.advanceTo(10.05);await commandIn(test,{type:'play',clearStop:true});
 assert.equal(test.tracks[0].cues.length,0);
 assert.equal(test.video.paused,false,'Leaving a loop atomically clears the cue and continues normal playback');
}
{
 const test=playerContext();
 const pending=commandIn(test,{type:'seek',time:10,play:true,stopAt:10.05});test.video.finishSeek();await pending;
 const exit=test.tracks[0].cues[0].onexit;
 test.video.currentTime=12;test.video.emit('seeking');test.video.finishSeek();exit();
 assert.equal(vm.runInContext(scripts.state,test.context).boundaryReached,false,'Seeking across a cue is not natural loop completion');
 assert.equal(test.tracks[0].cues.length,0);
}
{
 const test=playerContext();
 test.video.play=async function(){this.paused=false;this.advanceTo(10.05);this.pause();test.tracks[0].cues[0].onexit();};
 const pending=commandIn(test,{type:'seek',time:10,play:true,stopAt:10.05});test.video.finishSeek();
 const receipt=await pending;
 assert.equal(receipt.boundaryReached,true,'An ultrashort cue may finish before the seek promise is delivered');
 assert.equal(receipt.paused,true);assert.equal(receipt.time,10.05);
}
console.log('Native bridge behavior checks passed: isolation, seek receipts, exact cue boundaries, boundary-event ordering, manual pause disarming, boundary/mid-loop resume, external seeking, cancellation, and failure cleanup. Browser media-clock precision still requires native playback acceptance.');

function bilibiliContext({page=2,cid='222',manifestPage=page,manifestBV='BV59cc94a53c',selectedCID='222'}={}) {
 const test=playerContext();
 const manifest={bvid:manifestBV,aid:123,p:manifestPage,cid};
 const root={querySelector:selector=>selector==='video'?test.video:null};
 test.context.location.href=`https://www.bilibili.com/video/BV59cc94a53c/?p=${page}`;
 test.context.window.player={getManifest:()=>manifest};
 test.context.window.__INITIAL_STATE__={videoData:{bvid:'BV59cc94a53c',aid:123,title:'English lesson',pages:[{page:1,cid:111,part:'One'},{page:2,cid:selectedCID,part:'Two'}]}};
 test.context.document.querySelector=selector=>selector==='.bpx-player-container'?root:null;
 return {...test,manifest};
}
{
 const test=bilibiliContext();const key='bilibili:BV59cc94a53c:p2';
 const state=vm.runInContext(scripts.state,test.context);
 assert.equal(state.provider,'bilibili');assert.equal(state.videoId,key);assert.equal(state.cid,'222');assert.equal(state.ready,true);assert.match(state.title,/P2 Two/);
 const captions=vm.runInContext(scripts.biliCaptions,test.context);assert.equal(captions.cid,'222');assert.equal(captions.videoId,key);assert.equal(captions.ready,true);
 for (const options of [{manifestPage:1},{manifestBV:'BV1PKEJzdEh3'},{selectedCID:'999'},{cid:null}]) {
   const stale=bilibiliContext(options);assert.equal(vm.runInContext(scripts.state,stale.context).ready,false,'URL, runtime P and CID must agree');
   assert.equal(vm.runInContext(scripts.biliCaptions,stale.context).ready,false,'A stale runtime cannot provide captions');
 }
 test.context.location.href='https://www.bilibili.com/video/av123/?p=2';
 assert.equal(vm.runInContext(scripts.state,test.context).videoId,key,'AV aliases normalize from the same runtime manifest');
 test.manifest.aid=456;assert.equal(vm.runInContext(scripts.state,test.context).videoId,null,'Unrelated AV manifest cannot assign a BV');
}
{
 const test=bilibiliContext();test.context.expectedInput='bilibili:BV59cc94a53c:p2';test.context.seekInput='bili-seek-1';test.context.commandInput={type:'seek',time:10,play:true,stopAt:10.05};
 const pending=vm.runInContext(`(async (command,seekToken,expectedVideoID)=>{${scripts.command}\n})(commandInput,seekInput,expectedInput)`,test.context);
 test.video.finishSeek();const receipt=await pending;assert.equal(receipt.seekToken,'bili-seek-1');assert.equal(test.tracks[0].cues[0].pauseOnExit,true);
 test.video.advanceTo(10.05);test.tracks[0].cues[0].onexit();assert.equal(test.video.paused,true);assert.equal(vm.runInContext(scripts.state,test.context).boundaryReached,true);
 test.manifest.p=1;test.manifest.cid='111';test.context.location.href='https://www.bilibili.com/video/BV59cc94a53c/?p=1';
 vm.runInContext(scripts.state,test.context);assert.equal(test.context.window.__tingjuPlaybackControl,undefined,'A P switch disposes the previous sentence boundary and seek token');
}
console.log('Bilibili bridge checks passed: runtime manifest/CID binding, P isolation, AV canonicalization, and shared exact-boundary seek controls. Actual WebKit/site playback remains an integration check.');

function tencentContext({reported='abc123def45',ads=[],videoAd=false}={}){
 const test=playerContext();
 const root={
  querySelector:selector=>selector==='video'?test.video:null,
  querySelectorAll:selector=>selector==='video'?[test.video]:selector==='.txp_ad'?ads:[],
 };
 test.context.getComputedStyle=ad=>({visibility:ad.visibility});
 test.video.getAttribute=name=>name==='data-ad'&&videoAd?'true':null;
 test.context.location.href='https://v.qq.com/x/page/abc123def45.html';
 test.context.document.querySelector=selector=>selector==='#player-container'?root:null;
 test.context.window.__PINIA__={global:{videoInfo:{vid:reported,title:'日语音轨测试'}}};
 return test;
}
{
 const test=tencentContext();const key='tencent:abc123def45';
 const state=vm.runInContext(scripts.state,test.context);
 assert.equal(state.provider,'tencent');assert.equal(state.videoId,key);assert.equal(state.ready,true);assert.equal(state.title,'日语音轨测试');
 assert.equal(vm.runInContext(scripts.tencentCaptions,test.context).ready,true);
 const stale=tencentContext({reported:'other123456'});assert.equal(vm.runInContext(scripts.state,stale.context).ready,false);
 const ad={visibility:'visible',getBoundingClientRect:()=>({width:640,height:360})};
 const hiddenLayer={visibility:'visible',getBoundingClientRect:()=>({width:0,height:0})};
 const hiddenByVisibility={...ad,visibility:'hidden'};
 const ads=[hiddenLayer,hiddenByVisibility,ad];
 const advertisement=tencentContext({ads});
 assert.equal(vm.runInContext(scripts.state,advertisement.context).ready,false,'A visible Tencent ad blocks readiness');
 await assert.rejects(commandIn(advertisement,{type:'seek',time:10,play:false},key),/请等待视频广告结束/);
 ads.pop();
 assert.equal(vm.runInContext(scripts.state,advertisement.context).ready,true,'A hidden ad layer, including one without a layout box, does not block playback');
 assert.equal(vm.runInContext(scripts.tencentCaptions,advertisement.context).ready,true);
 const markedAd=tencentContext({videoAd:true});
 assert.equal(vm.runInContext(scripts.state,markedAd.context).ready,false,'Media explicitly marked as an ad still blocks readiness');
 const pending=commandIn(test,{type:'seek',time:10,play:false},key);test.video.finishSeek();
 const receipt=await pending;assert.equal(receipt.time,10);assert.equal(test.video.paused,true);
 test.context.window.__PINIA__=undefined;
 test.context.location.href='https://v.qq.com/x/page/other123456.html';
 assert.equal(vm.runInContext(scripts.state,test.context).ready,false,'A URL-only SPA episode change cannot relabel the prior media');
 test.video.currentSrc='https://synthetic-media.test/next';
 assert.equal(vm.runInContext(scripts.state,test.context).ready,true,'New episode source releases the stale-media gate');
 const {window,messages}=appContext();let fullscreen;
 const off=window.tingju.onFullscreen(state=>fullscreen=state);
 window.__tingjuEvent('fullscreen',{active:true,mode:'chinese'});assert.equal(fullscreen.mode,'chinese');off();
 const call=window.tingju.setFullscreenCaption({videoId:key,original:'こんにちは。',translation:'你好。',mode:'both'});
 assert.equal(messages.at(-1).method,'setFullscreenCaption');window.__tingjuResolve({id:messages.at(-1).id,result:null});await call;
}
console.log('Tencent bridge checks passed: provider/key, current episode binding, ad readiness rejection, real command-script seeking, and isolated full-screen bridge methods. Synthetic media only.');

// Regression fixtures reproduce media states observed during saved-position
// restoration. They execute the actual Swift-produced JS, without claiming a
// live-site cause or changing a real browser/player.
for(const platform of [
 {name:'YouTube',create:()=>playerContext(),expected:newID},
 {name:'Bilibili',create:()=>bilibiliContext(),expected:'bilibili:BV59cc94a53c:p2'},
 {name:'Tencent',create:()=>tencentContext(),expected:'tencent:abc123def45'}
]){
 for(const duration of [0,-1,Number.NaN,Number.POSITIVE_INFINITY]){
  const test=platform.create();test.video.duration=duration;test.video.advanceTo(0);
  assert.equal(vm.runInContext(scripts.state,test.context).ready,false,`${platform.name}: duration ${duration} cannot make a player ready`);
  const pending=commandIn(test,{type:'seek',time:29.53,play:false},platform.expected);
  const rejected=assert.rejects(pending,/视频|跳转|时长/,`${platform.name}: invalid duration must reject restoration`);
  // Completing any queued media event must not turn a rejected seek into a receipt.
  test.video.finishSeek();await rejected;
  assert.equal(test.video.currentTime,0,'Invalid metadata must not clamp or assign a restore target');
  assert.equal(vm.runInContext(scripts.state,test.context).seekToken,undefined);
  assert.equal(test.timers.size,0);assert.equal(test.tracks.length,0);
 }
 for(const actual of [0,29.53-.251,29.53+.251]){
  const test=platform.create();test.video.duration=56.47;let successfulReceipt=false;
  const pending=commandIn(test,{type:'seek',time:29.53,play:false,stopAt:30.53},platform.expected).then(receipt=>{successfulReceipt=true;return receipt;});
  const rejected=assert.rejects(pending,/跳转|位置|超时/,`${platform.name}: seeked at ${actual} must not acknowledge target 29.53`);
  test.video.advanceTo(actual);test.video.finishSeek();
  await Promise.resolve();await Promise.resolve();
  assert.equal(successfulReceipt,false,'A seeked event alone is not proof of target arrival');
  assert.equal(vm.runInContext(scripts.state,test.context).seekToken,undefined);
  // Either immediate failure or a bounded retry/timeout is acceptable; success is not.
  for(const callback of [...test.timers.values()])callback();await rejected;
  assert.equal(test.video.paused,true);assert.equal(test.video.playCalls,0);
  assert.equal(test.tracks[0].cues.length,0,'A failed restore must clean its practice boundary');
  assert.equal(test.timers.size,0);assert.equal(test.mediaListeners.get('seeked').size,0);
 }
 for(const delta of [-.25,.25]){
  const test=platform.create();test.video.duration=56.47;
  const pending=commandIn(test,{type:'seek',time:29.53,play:false},platform.expected);
  test.video.advanceTo(29.53+delta);test.video.finishSeek();const receipt=await pending;
  assert.equal(receipt.time,29.53+delta,`${platform.name}: exactly 250 ms drift is within the accepted arrival tolerance`);
  assert.equal(receipt.paused,true);assert.equal(test.timers.size,0);
 }
 {
  const test=platform.create();test.video.duration=56.47;
  const pending=commandIn(test,{type:'seek',time:29.53,play:true},platform.expected);
  test.video.advanceTo(0);test.video.finishSeek();
  assert.equal(test.video.currentTime,29.53,`${platform.name}: single retry reassigns target after cold 0s reset`);
  test.video.finishSeek();const receipt=await pending;
  assert.equal(receipt.time,29.53);assert.equal(receipt.paused,false);assert.equal(test.timers.size,0);
 }
 for(const order of ['before-bridge-listener','after-bridge-listener']){
  const test=platform.create();test.video.duration=56.47;let siteResumes=0;
  const siteAutoplay=()=>{siteResumes++;test.video.paused=false;};
  if(order==='before-bridge-listener')test.video.addEventListener('seeked',siteAutoplay);
  const pending=commandIn(test,{type:'seek',time:29.53,play:false},platform.expected);
  assert.equal(test.video.paused,true,'A restore pauses before assigning its target');
  if(order==='after-bridge-listener')test.video.addEventListener('seeked',siteAutoplay);
  test.video.finishSeek();const receipt=await pending;
  assert.equal(siteResumes,1,`${platform.name}: synthetic site autoplay must actually run (${order})`);
  assert.equal(receipt.time,29.53);assert.equal(receipt.paused,true,'play:false must be reasserted after the seeked event handlers finish');
  assert.equal(test.video.paused,true);assert.equal(test.video.playCalls,0);
  test.video.removeEventListener('seeked',siteAutoplay);
  assert.equal(test.mediaListeners.get('seeked').size,0);assert.equal(test.timers.size,0);
 }
}
console.log('Saved-position restore regression checks passed: 22 YouTube/Bilibili cases cover finite positive duration, target arrival tolerance, rejected-receipt cleanup, and play:false surviving site autoplay on seeked.');
