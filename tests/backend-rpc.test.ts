import {after,before,test} from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {spawn,type ChildProcessWithoutNullStreams} from 'node:child_process';
import {createInterface} from 'node:readline';
import {createServer,request as httpRequest,type Server,type ServerResponse} from 'node:http';
import {mkdtemp,mkdir,writeFile,readFile,readdir,stat,symlink,rm,rename} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {captionSnapshotToken} from '../src/core/captionTiming';
import {createHash,randomBytes} from 'node:crypto';
import type {AppSettings,Caption,Recording,SavedSentence,VideoRecord} from '../src/shared/types';

// These tests execute the real stdio service and local HTTP transport. YouTube,
// translation-provider responses and recording bytes are explicitly test fixtures.
let suiteDir:string,binary:string,frontend:string;
before(async()=>{
 suiteDir=await mkdtemp(join(tmpdir(),'tingju-native-rpc-'));binary=join(suiteDir,'backend.cjs');frontend=join(suiteDir,'frontend');
 await mkdir(frontend);await writeFile(join(frontend,'index.html'),'<!doctype html><title>Local test fixture</title>');
 await writeFile(join(frontend,'app.js'),'window.fixtureLoaded=true;');
 await writeFile(join(suiteDir,'outside.json'),'outside-secret-fixture');
 await writeFile(join(suiteDir,'metadata-fixture.cjs'),`const realFetch=globalThis.fetch;globalThis.fetch=(input,options)=>{const url=new URL(String(input));if(url.hostname==='127.0.0.1'&&url.pathname==='/api/hello')return Promise.resolve(Response.json({name:'magpie',version:'synthetic-fixture'}));if(url.hostname==='api.bilibili.com'){if(url.pathname!=='/x/web-interface/view'||url.searchParams.get('bvid')!=='BV13x41117TL')throw new Error('Unexpected metadata fixture request');return Promise.resolve(new Response(JSON.stringify({code:0,data:{bvid:'BV13x41117TL',title:'Bilibili metadata fixture',pages:[{page:1,cid:1001,part:'First',duration:10},{page:2,cid:1002,part:'Second',duration:12}]}}),{status:200,headers:{'Content-Type':'application/json'}}));}return realFetch(input,options);};`);
 await symlink(join(suiteDir,'outside.json'),join(frontend,'linked.json'));
 await build({entryPoints:[resolve('src/backend/service.ts')],outfile:binary,bundle:true,platform:'node',format:'cjs',logLevel:'silent',loader:{'.wav':'binary'}});
});
after(async()=>{if(suiteDir)await rm(suiteDir,{recursive:true,force:true});});

type Message={event?:string;id?:string|number;result?:any;error?:string;port?:number;method?:string;args?:any[];data?:any};
type Reply={resolve:(value:any)=>void;reject:(error:Error)=>void;timer:ReturnType<typeof setTimeout>};
class Rpc {
 readonly process:ChildProcessWithoutNullStreams;
 readonly ready:Promise<Message>;
 readonly exit:Promise<{code:number|null;signal:NodeJS.Signals|null}>;
 readonly events:Message[]=[];
 readonly lines:Message[]=[];
 stderr='';
 private nextId=0;
 private pending=new Map<string|number,Reply>();
 private waiters:Array<{match:(message:Message)=>boolean;resolve:(message:Message)=>void;reject:(error:Error)=>void;timer:ReturnType<typeof setTimeout>}>=[];
 hostHandler?: (request:Message)=>unknown|Promise<unknown>;
 constructor(readonly dataDir:string,readonly key= randomBytes(32).toString('base64')){
  const env={...process.env,TINGJU_DATA_DIR:dataDir,TINGJU_FRONTEND_DIR:frontend,TINGJU_MEDIA_DIR:join(suiteDir,'no-media'),TINGJU_SECRET_KEY:key,TINGJU_PROXY_URL:''};
  this.process=spawn(process.execPath,['--require',join(suiteDir,'metadata-fixture.cjs'),binary],{env,stdio:['pipe','pipe','pipe']});
  this.process.stderr.on('data',chunk=>{this.stderr+=chunk.toString();});
  this.exit=new Promise(resolve=>this.process.once('exit',(code,signal)=>{
   const error=new Error(`Backend exited (${code??signal})`);
   for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(error);}this.pending.clear();
   for(const waiter of this.waiters){clearTimeout(waiter.timer);waiter.reject(error);}this.waiters=[];
   resolve({code,signal});
  }));
  createInterface({input:this.process.stdout,crlfDelay:Infinity}).on('line',line=>{
   let message:Message;try{message=JSON.parse(line);}catch{throw new Error('Backend stdout is not exclusively JSON');}
   this.lines.push(message);
   if(message.id!==undefined&&this.pending.has(message.id)){
    const pending=this.pending.get(message.id)!;clearTimeout(pending.timer);this.pending.delete(message.id);
    message.error?pending.reject(new Error(message.error)):pending.resolve(message.result);
   }
   if(message.event){
    this.events.push(message);
    for(const waiter of [...this.waiters])if(waiter.match(message)){clearTimeout(waiter.timer);this.waiters=this.waiters.filter(w=>w!==waiter);waiter.resolve(message);}
    if(message.event==='hostRequest'&&this.hostHandler){
     Promise.resolve().then(()=>this.hostHandler!(message)).then(result=>this.send({hostResponse:message.id,result}),error=>this.send({hostResponse:message.id,error:error instanceof Error?error.message:String(error)}));
    }
   }
  });
  this.ready=this.event(m=>m.event==='ready'||m.event==='fatal').then(m=>{if(m.event==='fatal')throw new Error(m.error);return m;});
 }
 send(message:unknown){if(this.process.stdin.writable)this.process.stdin.write(JSON.stringify(message)+'\n');}
 call(method:string,...args:unknown[]):Promise<any>{
  const id=++this.nextId;
  return new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>{this.pending.delete(id);reject(new Error(`RPC timed out: ${method}`));},10000);
   this.pending.set(id,{resolve,reject,timer});this.send({id,method,args});
  });
 }
 event(match:(message:Message)=>boolean,timeout=10000):Promise<Message>{
  const existing=this.events.find(match);if(existing)return Promise.resolve(existing);
  return new Promise((resolve,reject)=>{
   const waiter={match,resolve,reject,timer:setTimeout(()=>{this.waiters=this.waiters.filter(w=>w!==waiter);reject(new Error('Event timed out'));},timeout)};this.waiters.push(waiter);
  });
 }
 async stop(){if(this.process.exitCode===null&&this.process.signalCode===null)this.process.stdin.end();return withTimeout(this.exit,3000,'Backend did not stop after EOF');}
}
function withTimeout<T>(promise:Promise<T>,ms:number,label:string):Promise<T>{return new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error(label)),ms);promise.then(v=>{clearTimeout(timer);resolve(v);},e=>{clearTimeout(timer);reject(e);});});}
async function start(label:string,key?:string){const rpc=new Rpc(join(suiteDir,label),key);try{await rpc.ready;return rpc;}catch(error){await rpc.stop().catch(()=>{});throw error;}}
test('media update RPC accepts only predefined actions and respects a custom executable',async()=>{
 const rpc=await start('media-update-rpc');
 try{
  assert.equal((await rpc.call('mediaUpdate','status')).state,'idle');
  await assert.rejects(rpc.call('mediaUpdate','install','https://invalid.example/'),/组件更新操作无效/);
  await assert.rejects(rpc.call('mediaUpdate',{action:'install'}),/组件更新操作无效/);
  await assert.rejects(rpc.call('mediaUpdate','installFromDisk'),/组件更新操作无效/);
  assert.equal((await rpc.call('mediaUpdate','auto')).state,'failed');
  const original=await rpc.call('snapshot');
  await rpc.call('saveSettings',{...original.settings,ytDlpPath:'/usr/bin/true'});
  for(const action of ['status','auto','check','install']){
   const reply=await rpc.call('mediaUpdate',action);
   assert.equal(reply.state,'custom');
   assert.equal(reply.updated,undefined);
  }
  assert.equal((await rpc.call('snapshot')).settings.ytDlpPath,'/usr/bin/true');
 }finally{await rpc.stop();}
});
test('small progress messages persist on restart without accepting new captions or altering the lesson revision',async()=>{
 const id='progress-metadata-only',key=randomBytes(32).toString('base64');
 let rpc=await start(id,key);
 try{
  const revised={...video,captionRevisionId:'current-revision'};
  const progress={id:video.id,position:2.25,speed:.75,subtitleMode:'hidden',updatedAt:42};
  await rpc.call('saveVideo',revised);
  assert.equal(await rpc.call('saveVideo',{...progress,captionRevisionId:'out-of-date'},'progress'),null);
  await assert.rejects(rpc.call('saveVideo',{...progress,position:-1},'progress'),/播放进度/);
  await assert.rejects(rpc.call('saveVideo',{...progress,id:'BaW_jenozKc'},'progress'),/找不到/);
  await rpc.stop();rpc=await start(id,key);
  const records=(await rpc.call('snapshot')).videos;
  assert.deepEqual(records,[{...revised,...progress}]);
 }finally{await rpc.stop();}
});
test('local Magpie connection preserves the selected model, independent speech credentials and encrypted storage',async()=>{
 const rpc=await start('local-magpie-connection');
 try{
  const previous={...(await rpc.call('snapshot')).settings,chatModel:'explicit-model-choice',apiKey:'previous-translation-fixture',transcriptionBaseUrl:'https://speech.example.test/v1',transcriptionApiKey:'independent-speech-fixture'};await rpc.call('saveSettings',previous);
  const updated=await rpc.call('importLocalProvider');assert.equal(updated.chatModel,previous.chatModel);assert.equal(updated.apiKey,'magpie-echo');assert.ok(updated.apiBaseUrl.startsWith('http://127.0.0.1:'));assert.equal(updated.transcriptionApiKey,previous.transcriptionApiKey);assert.equal(updated.transcriptionBaseUrl,previous.transcriptionBaseUrl);
  const disk=await readFile(join(rpc.dataDir,'state.json'),'utf8');assert.ok(!disk.includes('magpie-echo')&&!disk.includes(previous.transcriptionApiKey));
 }finally{await rpc.stop();}
});
async function get(port:number,url:string,host=`127.0.0.1:${port}`,method='GET'):Promise<{status:number;body:string;headers:Record<string,unknown>}>{
 return new Promise((resolve,reject)=>{
  const req=httpRequest({hostname:'127.0.0.1',port,path:url,method,headers:{Host:host}},res=>{let body='';res.setEncoding('utf8');res.on('data',chunk=>{body+=chunk;});res.on('end',()=>resolve({status:res.statusCode!,body,headers:res.headers}));});
  req.on('error',reject);req.setTimeout(3000,()=>req.destroy(new Error('HTTP fixture request timed out')));req.end();
 });
}
const row:Caption={id:'caption-one',start:1,end:2.5,text:'Listen closely.',translation:'仔细听。',source:'youtube'};
const video:VideoRecord={id:'fixture6745',url:'https://www.youtube.com/watch?v=fixture6745',title:'Persistence fixture',captions:[row],position:1.3,speed:.75,subtitleMode:'english',updatedAt:1,captionPipelineVersion:2};
const saved:SavedSentence={id:'favorite-one',videoId:video.id,videoTitle:video.title,url:video.url,caption:row,familiarity:'learning',createdAt:2};
const recording:Recording={id:'recording-one',videoId:video.id,captionId:row.id,createdAt:3,mimeType:'audio/webm',duration:1};

// Existing RPC translation fixtures have a separate explicit boundary response.
function boundaryFixture(data:any,res:ServerResponse):boolean{
 if(!Array.isArray(data.words))return false;
 const sentences:{start:number;end:number}[]=[];let start=0;
 for(let i=0;i<data.words.length;i++)if(/[.!?]$/.test(data.words[i].text)||i===data.words.length-1){sentences.push({start,end:i});start=i+1;}
 res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({sentences})}}]}));return true;
}

test('native RPC announces ready, validates methods and survives null input',async()=>{
 const rpc=await start('protocol');
 try{
  const ready=await rpc.ready;assert.ok(Number.isInteger(ready.port)&&ready.port!>0);
  rpc.send(null);await rpc.event(m=>m.event==='error');
  for(const method of ['nonexistent','constructor','__proto__'])await assert.rejects(rpc.call(method),/不支持/);
  const snapshot=await rpc.call('snapshot');assert.deepEqual(snapshot.videos,[]);assert.deepEqual(snapshot.saved,[]);
  assert.equal(rpc.lines.every(m=>m&&typeof m==='object'),true);
 }finally{await rpc.stop();}
});

test('static server rejects foreign Host, non-read methods, encoded traversal and escaping symlinks',async()=>{
 const rpc=await start('http');
 try{
  const port=(await rpc.ready).port!;
  const normal=await get(port,'/');assert.equal(normal.status,200);assert.match(normal.body,/Local test fixture/);
  assert.equal(normal.headers['x-content-type-options'],'nosniff');assert.match(String(normal.headers['content-security-policy']),/frame-src 'none'/);
  assert.equal((await get(port,'/','attacker.example')).status,403);
  assert.equal((await get(port,'/',undefined,'POST')).status,405);
  for(const target of ['/%2e%2e%2foutside.json','/..%2foutside.json','/linked.json','/%ZZ']){
   const response=await get(port,target);assert.notEqual(response.status,200,target);assert.ok(!response.body.includes('outside-secret-fixture'));
  }
  const head=await get(port,'/',undefined,'HEAD');assert.equal(head.status,200);assert.equal(head.body,'');
 }finally{await rpc.stop();}
});

test('video, favorite, familiarity and recording bytes survive a real backend restart with encrypted credentials',async()=>{
 const key=randomBytes(32).toString('base64');let rpc=await start('persistence',key);
 try{
  const snapshot=await rpc.call('snapshot');const settings:AppSettings={...snapshot.settings,apiBaseUrl:'http://127.0.0.1:3425',apiKey:'rpc-test-secret-value'};
  await rpc.call('saveSettings',settings);await rpc.call('saveVideo',video);await rpc.call('saveSentence',saved);await rpc.call('saveRecording',recording,[1,2,3,255]);
  const disk=await readFile(join(rpc.dataDir,'state.json'),'utf8');assert.ok(!disk.includes(settings.apiKey));assert.ok(!disk.includes(key));assert.match(disk,/encryptedApiKey/);
  await rpc.stop();rpc=await start('persistence',key);
  const restored=await rpc.call('snapshot');assert.equal(restored.settings.apiKey,settings.apiKey);assert.deepEqual(restored.videos,[video]);assert.deepEqual(restored.saved,[saved]);assert.deepEqual(restored.recordings,[recording]);
  assert.deepEqual(await rpc.call('readRecording',recording.id),[1,2,3,255]);
  await assert.rejects(rpc.call('readRecording','../outside'),/格式/);
  await rpc.call('removeRecording',recording.id);await assert.rejects(rpc.call('readRecording',recording.id),/找不到/);
  assert.ok(!rpc.stderr.includes(settings.apiKey));
 }finally{await rpc.stop();}
});

test('wrong key fails startup and leaves the encrypted learning file unchanged',async()=>{
 const rpc=await start('wrong-key');const snapshot=await rpc.call('snapshot');
 await rpc.call('saveSettings',{...snapshot.settings,apiKey:'wrong-key-test-secret'});await rpc.stop();
 const path=join(rpc.dataDir,'state.json'),before=await readFile(path,'utf8');
 const failed=new Rpc(rpc.dataDir,randomBytes(32).toString('base64'));
 await assert.rejects(failed.ready,/学习记录读取失败/);
 assert.equal((await withTimeout(failed.exit,3000,'Failed startup stayed alive')).code,1);
 assert.equal(await readFile(path,'utf8'),before);assert.ok(!failed.stderr.includes('wrong-key-test-secret'));
});

test('prepareVideo performs native host handshake and real local HTTP translation before bilingual completion',async()=>{
 const payloads:any[]=[];
 const mock=createServer((req,res)=>{
  let body='';req.setEncoding('utf8');req.on('data',chunk=>{body+=chunk;});req.on('end',()=>{
   payloads.push({url:req.url,authorization:req.headers.authorization,body:JSON.parse(body)});
   const requestData=JSON.parse(payloads.at(-1).body.messages.at(-1).content);if(boundaryFixture(requestData,res))return;
   res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({items:requestData.items.map((item:any)=>({id:item.id,translation:item.text==='Listen closely.'?'仔细听。':'再试一次。'}))})}}]}));
  });
 });
 await new Promise<void>((resolve,reject)=>{mock.once('error',reject);mock.listen(0,'127.0.0.1',resolve);});
 const rpc=await start('prepare');
 try{
  const base=`http://127.0.0.1:${(mock.address() as {port:number}).port}`;
  const snapshot=await rpc.call('snapshot');await rpc.call('saveSettings',{...snapshot.settings,apiBaseUrl:base,apiKey:'fixture-api-key',chatModel:'fixture-model'});
  const hostCalls:string[]=[];
  rpc.hostHandler=request=>{
   hostCalls.push(request.method!);
   if(request.method==='captionTracks'){assert.deepEqual(request.args,[video.id]);return [{baseUrl:`https://www.youtube.com/api/timedtext?v=${video.id}&lang=en`,languageCode:'en'}];}
   if(request.method==='fetchCaptions'){assert.match(request.args![0],/^https:\/\/www\.youtube\.com\/api\/timedtext/);return 'WEBVTT\n\n00:00:01.000 --> 00:00:02.500\nListen closely.\n\n00:00:03.000 --> 00:00:04.500\nTry it again.';}
   throw new Error('Unexpected host method');
  };
  const result=await rpc.call('prepareVideo',video.id,false,{title:'Caption pipeline fixture'});
  assert.deepEqual(hostCalls,['captionTracks','fetchCaptions']);assert.equal(result.title,'Caption pipeline fixture');
  assert.deepEqual(result.captions.map((c:Caption)=>[c.start,c.end,c.text,c.translation]),[[1,2.5,'Listen closely.','仔细听。'],[3,4.5,'Try it again.','再试一次。']]);
  assert.equal(payloads[0].url,'/v1/chat/completions');assert.equal(payloads[0].authorization,'Bearer fixture-api-key');
  const complete=rpc.events.filter(m=>m.event==='job'&&m.data.status==='complete');assert.equal(complete.length,1);
  assert.equal((await rpc.call('snapshot')).videos[0].captions.length,2);
  assert.equal(result.captionPipelineVersion,2);
  const shard=createHash('sha256').update(video.id).digest('hex'),archive=join(rpc.dataDir,'caption-history',shard,result.captionRevisionId),files=await readdir(archive);
  const evidence=await Promise.all(files.map(async name=>({name,text:await readFile(join(archive,name),'utf8')})));
  assert.ok(evidence.some(e=>e.name.endsWith('-source.json')&&JSON.parse(e.text).content.startsWith('WEBVTT')));
  assert.ok(evidence.some(e=>e.name.endsWith('-parsed.json')&&JSON.parse(e.text).normalization.version===2));
  for(const stage of ['sentence-request','sentence-response','sentence-validated','final'])assert.ok(files.some(name=>name.endsWith('-'+stage+'.json')),stage);
  assert.ok(evidence.every(e=>!e.text.includes('fixture-api-key')&&!e.text.includes('Authorization')&&!e.text.includes('apiBaseUrl')),'History contains transcripts, not credentials or configuration');
  for(const name of files)assert.equal((await stat(join(archive,name))).mode&0o777,0o600);
 }finally{await rpc.stop();await new Promise<void>(resolve=>mock.close(()=>resolve()));}
});

test('Bilibili part identity crosses real stdio, host captions and local translation and survives restart',async()=>{
 // Metadata is intercepted by the child-only preload; captions and translation
 // are fixtures too. This test must not make a request to the real Bili API.
 const mock=createServer((req,res)=>{let body='';req.setEncoding('utf8');req.on('data',chunk=>body+=chunk);req.on('end',()=>{
  const data=JSON.parse(JSON.parse(body).messages.at(-1).content);if(boundaryFixture(data,res))return;res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({items:data.items.map((item:any)=>({id:item.id,translation:'受控测试译文'}))})}}]}));
 });});
 await new Promise<void>((resolve,reject)=>{mock.once('error',reject);mock.listen(0,'127.0.0.1',resolve);});
 const key=randomBytes(32).toString('base64');let rpc=await start('bilibili-prepare',key);
 const id='bilibili:BV13x41117TL:p2',url='https://www.bilibili.com/video/BV13x41117TL/?p=2';
 try{
  const snapshot=await rpc.call('snapshot');await rpc.call('saveSettings',{...snapshot.settings,apiBaseUrl:`http://127.0.0.1:${(mock.address() as {port:number}).port}`,apiKey:'bilibili-test-provider-key',chatModel:'fixture-model'});
  rpc.hostHandler=request=>{
   if(request.method==='captionTracks'){assert.deepEqual(request.args,[id]);return [{baseUrl:'https://aisubtitle.hdslb.com/bfs/subtitle/fixture.json',languageCode:'en',provider:'bilibili',videoId:id,cid:'1002',format:'bilibili-json'}];}
   if(request.method==='fetchCaptions')return JSON.stringify({body:[{from:1.2,to:2.8,content:'A test sentence.'}]});
   throw Error('Unexpected host method');
  };
  const result=await rpc.call('prepareVideo',id,false,{title:'Bilibili RPC fixture'});assert.equal(result.id,id);assert.equal(result.url,url);assert.equal(result.title,'Bilibili metadata fixture · P2 Second');assert.equal(result.captions[0].source,'bilibili');assert.equal(result.captions[0].translation,'受控测试译文');
  await rpc.call('saveVideo',{...result,position:1.8,subtitleMode:'hidden',speed:.5});await rpc.call('saveVideo',video);
  await rpc.stop();rpc=await start('bilibili-prepare',key);
  const restored=await rpc.call('snapshot');assert.equal(restored.videos.length,2);const part=restored.videos.find((v:VideoRecord)=>v.id===id);assert.equal(part.position,1.8);assert.equal(part.subtitleMode,'hidden');assert.equal(part.speed,.5);assert.deepEqual(restored.videos.find((v:VideoRecord)=>v.id===video.id),video);
  await assert.rejects(rpc.call('saveVideo',{...part,url:'https://www.bilibili.com/video/BV13x41117TL/?p=1'}),/地址与标识/);
 }finally{await rpc.stop();await new Promise<void>(resolve=>mock.close(()=>resolve()));}
});

test('cancelJob immediately rejects an unanswered native captionTracks request',async()=>{
 const rpc=await start('cancel');
 try{
  const preparation=rpc.call('prepareVideo',video.id);
  const rejection=assert.rejects(preparation,/取消/);
  await rpc.event(m=>m.event==='hostRequest'&&m.method==='captionTracks');
  const start=Date.now();await rpc.call('cancelJob');await rejection;
  assert.ok(Date.now()-start<1500,'Cancellation should not wait for the 40-second host timeout');
  assert.equal(rpc.events.some(m=>m.event==='job'&&m.data.status==='complete'),false);
  assert.equal((await rpc.call('snapshot')).videos.length,0);
 }finally{await rpc.stop();}
});

test('internal shutdown acknowledges and closes the backend process',async()=>{
 const rpc=await start('shutdown');assert.equal(await rpc.call('shutdown'),null);
 assert.equal((await withTimeout(rpc.exit,3000,'Shutdown did not exit')).code,0);
});

test('stdio EOF before ready exits without leaving a local server alive',async()=>{
 const data=join(suiteDir,'early-eof');
 const child=spawn(process.execPath,[binary],{env:{...process.env,TINGJU_DATA_DIR:data,TINGJU_FRONTEND_DIR:frontend,TINGJU_MEDIA_DIR:join(suiteDir,'no-media'),TINGJU_SECRET_KEY:randomBytes(32).toString('base64')},stdio:['pipe','pipe','pipe']});
 child.stdout.resume();child.stderr.resume();
 const exit=new Promise<number|null>(resolve=>child.once('exit',resolve));child.stdin.end();
 assert.equal(await withTimeout(exit,3000,'EOF before ready left process alive'),0);
});

test('native RPC preserves separate Bilibili parts and never exposes native Chrome import through backend',async()=>{
 const key=randomBytes(32).toString('base64');let rpc=await start('bilibili-parts',key);
 const parts=[1,2].map(page=>({...video,id:`bilibili:BV59cc94a53c:p${page}`,url:`https://www.bilibili.com/video/BV59cc94a53c/?p=${page}`,title:`BBC / P${page}`,position:page*5,captions:[{...row,text:`Part ${page}`,source:'bilibili' as const}]}));
 try{
  await rpc.call('saveVideo',video);for(const part of parts)await rpc.call('saveVideo',part);
  // Cached preparation must not fetch a different part or alter its source URL.
  assert.deepEqual(await rpc.call('prepareVideo',parts[1].id),parts[1]);
  assert.equal(rpc.events.some(m=>m.event==='hostRequest'),false);
  await assert.rejects(rpc.call('saveVideo',{...parts[1],url:parts[0].url}),/地址与标识/);
  for(const method of ['listChromeProfiles','importChromeLogin','mediaCookies','getMediaCookies'])await assert.rejects(rpc.call(method,{provider:'bilibili'}),/不支持/);
  await rpc.stop();rpc=await start('bilibili-parts',key);
  const restored=await rpc.call('snapshot');assert.deepEqual(restored.videos,[video,...parts]);
 }finally{await rpc.stop();}
});

test('a later bilingual batch appends without erasing edits or playback progress',async()=>{
 let reply:(()=>void)|undefined;
 const mock=createServer((req,res)=>{let body='';req.on('data',chunk=>body+=chunk);req.on('end',()=>{const data=JSON.parse(JSON.parse(body).messages.at(-1).content);if(boundaryFixture(data,res))return;const sendTranslation=()=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({items:data.items.map((item:any)=>({id:item.id,translation:'新译文'}))})}}]}));};if(data.items.some((item:any)=>item.text==='Try it again.'))reply=sendTranslation;else sendTranslation();});});
 await new Promise<void>(resolve=>mock.listen(0,'127.0.0.1',resolve));const rpc=await start('progressive-edit');
 try{
  const snapshot=await rpc.call('snapshot');await rpc.call('saveSettings',{...snapshot.settings,apiBaseUrl:`http://127.0.0.1:${(mock.address() as {port:number}).port}`,chatModel:'fixture'});
  rpc.hostHandler=request=>request.method==='captionTracks'?[{baseUrl:`https://www.youtube.com/api/timedtext?v=${video.id}&lang=en`,languageCode:'en'}]:'WEBVTT\n\n00:03:00.000 --> 00:03:02.000\nListen closely.\n\n00:06:01.000 --> 00:06:03.000\nTry it again.';
  const preparation=rpc.call('prepareVideo',video.id);void preparation.catch(()=>{});
  const partial=(await rpc.event(m=>m.event==='video'&&m.data.captionStatus==='translating')).data as VideoRecord;
  assert.equal(partial.captions.length,1);assert.equal(partial.captions[0].translation,'新译文');assert.equal(rpc.events.some(m=>m.event==='job'&&m.data.status==='complete'),false);
  const original=partial.captions[0];const edited:Caption={...original,text:'My correction.',start:180.1,end:181.9,translation:'我的修正',source:'manual' as const,original:{text:original.text,translation:original.translation,start:original.start,end:original.end,source:original.source}};delete edited.words;delete edited.sentenceVersion;
  await rpc.call('saveVideo',{...partial,captions:[edited]});
  await rpc.call('saveVideo',{...partial,position:2,speed:.5,subtitleMode:'hidden'},'progress');
  const recorded={...recording,captionId:original.id};
  await rpc.call('saveRecording',recorded,[1,2,3]);
  await rpc.call('saveSentence',{...saved,id:'progressive-bookmark',caption:edited});
  const deadline=Date.now()+3000;while(!reply&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,5));assert.ok(reply);reply!();
  const complete=await preparation;assert.equal(complete.captionStatus,'ready');assert.deepEqual(complete.captions[0],edited);assert.equal(complete.captions[1].translation,'新译文');assert.equal(complete.position,2);assert.equal(complete.speed,.5);assert.equal(complete.subtitleMode,'hidden');
  // An earlier progress packet cannot overwrite appended captions.
  await rpc.call('saveVideo',{...partial,position:3},'progress');const stored=(await rpc.call('snapshot')).videos[0];assert.equal(stored.captionStatus,'ready');assert.equal(stored.captions[1].translation,'新译文');assert.deepEqual(stored.captions[0],edited);
  const staleEdit=await rpc.call('saveVideo',{...partial,captions:[{...edited,translation:'追加后的手工中文'}]});
  assert.equal(staleEdit.captionStatus,'ready');assert.equal(staleEdit.captionPreparedUntil,363);
  assert.deepEqual(staleEdit.captions[1],complete.captions[1]);assert.equal(staleEdit.captions[0].translation,'追加后的手工中文');
  const learned=await rpc.call('snapshot');
  assert.deepEqual(learned.recordings,[recorded]);assert.deepEqual(await rpc.call('readRecording',recorded.id),[1,2,3]);
  assert.equal(learned.saved[0].caption.id,edited.id);
  const completed=rpc.events.findIndex(event=>event.event==='job'&&event.data.status==='complete');
  assert.ok(completed>rpc.events.findIndex(event=>event.event==='video'&&event.data.captionStatus==='ready'));
 }finally{await rpc.stop();mock.closeAllConnections();await new Promise<void>(resolve=>mock.close(()=>resolve()));}
});

test('a cancelled private draft survives restart without a second host or ASR request',async()=>{
 let respond=false,requests=0;
 const mock=createServer((req,res)=>{let body='';req.on('data',chunk=>body+=chunk);req.on('end',()=>{const data=JSON.parse(JSON.parse(body).messages.at(-1).content);if(boundaryFixture(data,res))return;requests++;if(!respond)return;res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({items:data.items.map((item:any)=>({id:item.id,translation:'恢复的译文'}))})}}]}));});});
 await new Promise<void>(resolve=>mock.listen(0,'127.0.0.1',resolve));const key=randomBytes(32).toString('base64');let rpc=await start('progressive-restart',key);
 try{
  const snapshot=await rpc.call('snapshot');await rpc.call('saveSettings',{...snapshot.settings,apiBaseUrl:`http://127.0.0.1:${(mock.address() as {port:number}).port}`,chatModel:'fixture'});
  rpc.hostHandler=request=>request.method==='captionTracks'?[{baseUrl:`https://www.youtube.com/api/timedtext?v=${video.id}&lang=en`,languageCode:'en'}]:'WEBVTT\n\n00:00:01.000 --> 00:00:02.500\nListen closely.';
  const preparation=rpc.call('prepareVideo',video.id),rejected=assert.rejects(preparation,/取消/);
  const deadline=Date.now()+3000;
  while(!requests&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,5));
  assert.equal(requests,1);assert.equal((await rpc.call('snapshot')).videos.length,0);
  await rpc.call('cancelJob');await rejected;assert.equal((await rpc.call('snapshot')).videos.length,0);
  await rpc.stop();mock.closeAllConnections();respond=true;
  rpc=await start('progressive-restart',key);rpc.hostHandler=()=>{throw Error('Resume must not re-fetch media');};
  const result=await rpc.call('prepareVideo',video.id,false);assert.equal(result.captionStatus,'ready');assert.equal(result.captions[0].translation,'恢复的译文');assert.equal(result.captions[0].text,'Listen closely.');assert.equal(rpc.events.some(m=>m.event==='hostRequest'),false);assert.equal((await rpc.call('snapshot')).videos.length,1);assert.ok(requests>=1);
 }finally{await rpc.stop();mock.closeAllConnections();await new Promise<void>(resolve=>mock.close(()=>resolve()));}
});

test('failed forced regeneration keeps the complete version and retry resumes its new English draft',async()=>{
 let status=503;
 const mock=createServer((req,res)=>{let body='';req.on('data',chunk=>body+=chunk);req.on('end',()=>{const data=JSON.parse(JSON.parse(body).messages.at(-1).content);if(boundaryFixture(data,res))return;if(status!==200){res.statusCode=status;res.end('fixture failure');return;}res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({items:data.items.map((item:any)=>({id:item.id,translation:'重新生成的译文'}))})}}]}));});});
 await new Promise<void>(resolve=>mock.listen(0,'127.0.0.1',resolve));const rpc=await start('progressive-regenerate');
 try{
  const snapshot=await rpc.call('snapshot');await rpc.call('saveSettings',{...snapshot.settings,apiBaseUrl:`http://127.0.0.1:${(mock.address() as {port:number}).port}`,chatModel:'fixture'});await rpc.call('saveVideo',video);
  rpc.hostHandler=request=>request.method==='captionTracks'?[{baseUrl:`https://www.youtube.com/api/timedtext?v=${video.id}&lang=en`,languageCode:'en'}]:'WEBVTT\n\n00:00:01.000 --> 00:00:02.500\nNew transcript.';
  await assert.rejects(rpc.call('prepareVideo',video.id,true),/503/);assert.deepEqual((await rpc.call('snapshot')).videos,[video]);assert.equal(rpc.events.some(m=>m.event==='video'),false);
  status=200;const before=rpc.events.length;rpc.hostHandler=()=>{throw Error('Draft retry must not re-fetch media');};const result=await rpc.call('prepareVideo',video.id,false);
  assert.equal(result.captions[0].text,'New transcript.');assert.equal(result.captions[0].translation,'重新生成的译文');assert.equal(rpc.events.slice(before).some(m=>m.event==='hostRequest'),false);assert.equal(result.position,video.position);
 }finally{await rpc.stop();mock.closeAllConnections();await new Promise<void>(resolve=>mock.close(()=>resolve()));}
});

test('a failed later translation batch resumes only missing rows and keeps earlier bilingual captions',async()=>{
 let fail=true;const batches:string[][]=[];
 const mock=createServer((req,res)=>{let body='';req.on('data',chunk=>body+=chunk);req.on('end',()=>{const data=JSON.parse(JSON.parse(body).messages.at(-1).content);if(boundaryFixture(data,res))return;const texts=data.items.map((item:any)=>item.text);batches.push(texts);if(fail&&texts.includes('Sentence 13.')){res.statusCode=503;res.end('fixture failure');return;}res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({items:data.items.map((item:any)=>({id:item.id,translation:`已译 ${item.text}`}))})}}]}));});});
 await new Promise<void>(resolve=>mock.listen(0,'127.0.0.1',resolve));const rpc=await start('progressive-batches');
 try{
  const snapshot=await rpc.call('snapshot');await rpc.call('saveSettings',{...snapshot.settings,apiBaseUrl:`http://127.0.0.1:${(mock.address() as {port:number}).port}`,chatModel:'fixture'});
  rpc.hostHandler=request=>request.method==='captionTracks'?[{baseUrl:`https://www.youtube.com/api/timedtext?v=${video.id}&lang=en`,languageCode:'en'}]:JSON.stringify({segments:Array.from({length:13},(_,i)=>({start:i*2,end:i*2+1,text:`Sentence ${i+1}.`}))});
  await assert.rejects(rpc.call('prepareVideo',video.id),/503/);
  assert.equal((await rpc.call('snapshot')).videos.length,0,'A half-translated first window is kept in its draft');
  fail=false;const before=batches.length,eventsBefore=rpc.events.length;const result=await rpc.call('prepareVideo',video.id,false);
  assert.deepEqual(batches.slice(before),[['Sentence 13.']]);assert.equal(result.captions.filter((c:Caption)=>c.translation).length,13);assert.equal(rpc.events.slice(eventsBefore).some(m=>m.event==='hostRequest'),false);
 }finally{await rpc.stop();mock.closeAllConnections();await new Promise<void>(resolve=>mock.close(()=>resolve()));}
});

async function sentenceProvider(handler:(data:any,reply:(value:unknown)=>void)=>void){
 const server=createServer((req,res)=>{let body='';req.on('data',chunk=>body+=chunk);req.on('end',()=>{const data=JSON.parse(JSON.parse(body).messages.at(-1).content);handler(data,value=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(value)}}]}));});});});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 return {base:`http://127.0.0.1:${(server.address() as {port:number}).port}`,close:async()=>{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}};
}
const unpunctuated:Caption={id:'old-paragraph',start:0,end:6,text:'I like coffee She prefers tea',translation:'旧段落翻译',source:'youtube'};
const splitFixture={sentences:[{start:0,end:2},{start:3,end:5}]};

test('legacy ready captions require source repair before semantic organization and remain intact',async()=>{
 const rpc=await start('legacy-repair-gate');const legacy={...video};delete legacy.captionPipelineVersion;
 try{await rpc.call('saveVideo',legacy);assert.deepEqual(await rpc.call('prepareVideo',video.id),legacy);await assert.rejects(rpc.call('organizeCaptions',video.id),/修复字幕来源与重复/);assert.deepEqual((await rpc.call('snapshot')).videos,[legacy]);assert.equal(rpc.events.some(m=>m.event==='hostRequest'),false);}finally{await rpc.stop();}
});

test('local resync and undo use real RPC, persist across restart, and leave other captions and attachments untouched',async()=>{
 const key=randomBytes(32).toString('base64');let rpc=await start('local-resync-rpc',key);
 const outside={...row,id:'outside',start:6,end:7,text:'Outside unchanged.',translation:'范围外保持不变。'};
 const initial={...video,captions:[row,outside]},request={snapshotToken:captionSnapshotToken(initial.captions),captionIds:[row.id],anchorCaptionId:row.id,targetTime:2,expected:[row],duration:12};
 try{
  await rpc.call('saveVideo',initial);await rpc.call('saveSentence',saved);await rpc.call('saveRecording',recording,[7,8,9]);
  const moved=await rpc.call('resyncCaptions',video.id,request);assert.equal(moved.captions[0].start,2);assert.equal(moved.captions[0].end,3.5);assert.equal(moved.captions[0].timingAdjusted,true);assert.deepEqual(moved.captions[1],outside);assert.ok(moved.lastCaptionSync.id);
  await assert.rejects(rpc.call('saveVideo',initial),/已经更新/);
  const progress=await rpc.call('saveVideo',{...initial,position:3},'progress');assert.equal(progress.position,3);assert.equal(progress.captions[0].start,2);assert.equal(progress.lastCaptionSync.id,moved.lastCaptionSync.id);
  await assert.rejects(rpc.call('resyncCaptions',video.id,request),/修改/);assert.equal(rpc.events.some(m=>m.event==='hostRequest'),false,'Resync never regenerates or requests video media');
  await rpc.stop();rpc=await start('local-resync-rpc',key);
  const restored=await rpc.call('undoCaptionSync',video.id,moved.lastCaptionSync.id);assert.deepEqual(restored.captions,initial.captions);assert.equal(restored.lastCaptionSync,undefined);
  const snapshot=await rpc.call('snapshot');assert.deepEqual(snapshot.saved,[saved]);assert.deepEqual(snapshot.recordings,[recording]);assert.deepEqual(await rpc.call('readRecording',recording.id),[7,8,9]);
  await assert.rejects(rpc.call('undoCaptionSync',video.id,moved.lastCaptionSync.id),/变化/);
 }finally{await rpc.stop();}
});

test('explicit organization atomically replaces old paragraphs while preserving progress, manual spans, favorites and recordings',async()=>{
 let release!:()=>void,ready!:()=>void,calls=0;const translating=new Promise<void>(resolve=>ready=resolve);
 const mock=await sentenceProvider((data,reply)=>{calls++;if(data.words){assert.equal(data.words.map((w:any)=>w.text).join(' '),unpunctuated.text);reply(splitFixture);}else{release=()=>reply({items:data.items.map((item:any)=>({id:item.id,translation:item.text==='I like coffee'?'我喜欢咖啡':'她更喜欢茶'}))});ready();}});
 const rpc=await start('organize-atomic');
 const manual:Caption={...row,id:'hand-edit',start:8,end:10,text:'Hand corrected paragraph',source:'manual',translation:'保留人工译文'};
 const recorded:Caption={...row,id:'spoken-recording',start:12,end:14,text:'Recorded paragraph stays',translation:'保留录音句'};
 const original={...video,captions:[unpunctuated,manual,recorded]},favorite={...saved,caption:unpunctuated},audio={...recording,captionId:recorded.id};
 try{
  await rpc.call('saveVideo',original);await rpc.call('saveSentence',favorite);await rpc.call('saveRecording',audio,[1,2,3]);
  const snapshot=await rpc.call('snapshot');await rpc.call('saveSettings',{...snapshot.settings,apiBaseUrl:mock.base,chatModel:'boundary-fixture'});
  assert.deepEqual(await rpc.call('prepareVideo',video.id),original);assert.equal(calls,0,'Ready old lessons never reorganize automatically');
  const task=rpc.call('organizeCaptions',video.id);await translating;
  assert.deepEqual((await rpc.call('snapshot')).videos[0],original,'No new transcript is visible before translation finishes');
  await rpc.call('saveVideo',{...original,position:4,speed:.5},'progress');
  release();const result=await task;
  assert.deepEqual(result.captions.map((c:Caption)=>c.text),['I like coffee','She prefers tea',manual.text,recorded.text]);
  assert.deepEqual(result.captions.slice(2),[manual,recorded]);assert.equal(result.captions[0].translation,'我喜欢咖啡');assert.equal(result.captions[1].translation,'她更喜欢茶');
  assert.ok(result.captions[0].words.every((w:any)=>w.estimated===true),'Legacy cue timing is explicitly estimated');
  assert.equal(result.position,4);assert.equal(result.speed,.5);
  const final=await rpc.call('snapshot');assert.deepEqual(final.saved,[favorite]);assert.deepEqual(final.recordings,[audio]);assert.deepEqual(await rpc.call('readRecording',audio.id),[1,2,3]);
  assert.equal(rpc.events.filter(m=>m.event==='video'&&m.data.captions[0].id!==unpunctuated.id).length,1);
 }finally{await rpc.stop();await mock.close();}
});

test('cancelling an organization ignores late translations and keeps the previous lesson unchanged',async()=>{
 let release!:()=>void,ready!:()=>void;const translating=new Promise<void>(resolve=>ready=resolve);
 const mock=await sentenceProvider((data,reply)=>{if(data.words)reply(splitFixture);else{release=()=>reply({items:data.items.map((item:any)=>({id:item.id,translation:'late fixture'}))});ready();}});
 const rpc=await start('organize-cancel'),original={...video,captions:[unpunctuated]};
 try{
  await rpc.call('saveVideo',original);const snapshot=await rpc.call('snapshot');await rpc.call('saveSettings',{...snapshot.settings,apiBaseUrl:mock.base,chatModel:'boundary-fixture'});
  const task=rpc.call('organizeCaptions',video.id),rejection=assert.rejects(task,/取消/);await translating;await rpc.call('cancelJob');release();await rejection;
  assert.deepEqual((await rpc.call('snapshot')).videos[0],original);assert.equal(rpc.events.some(m=>m.event==='video'),false);
  assert.equal(rpc.events.some(m=>m.event==='job'&&m.data.status==='complete'),false);assert.ok(rpc.events.some(m=>m.event==='job'&&m.data.status==='cancelled'));
 }finally{await rpc.stop();await mock.close();}
});

test('manual edits during organization cancel stale results and remain the saved transcript',async()=>{
 let release!:()=>void,ready!:()=>void;const translating=new Promise<void>(resolve=>ready=resolve);
 const mock=await sentenceProvider((data,reply)=>{if(data.words)reply(splitFixture);else{release=()=>reply({items:data.items.map((item:any)=>({id:item.id,translation:'late fixture'}))});ready();}});
 const rpc=await start('organize-edit-race'),original={...video,captions:[unpunctuated]};
 try{
  await rpc.call('saveVideo',original);const snapshot=await rpc.call('snapshot');await rpc.call('saveSettings',{...snapshot.settings,apiBaseUrl:mock.base,chatModel:'boundary-fixture'});
  const task=rpc.call('organizeCaptions',video.id),rejection=assert.rejects(task,/取消/);await translating;
  const edited={...original,captions:[{...unpunctuated,text:'My current correction.',source:'manual'}]};
  await rpc.call('saveVideo',edited);release();await rejection;
  assert.deepEqual((await rpc.call('snapshot')).videos[0],edited);assert.equal(rpc.events.some(m=>m.event==='job'&&m.data.status==='complete'),false);
 }finally{await rpc.stop();await mock.close();}
});

test('new imports use semantic boundaries, remain replaceable by later source repair, and degrade safely when model fails',async()=>{
 const requests:string[]=[];
 const mock=await sentenceProvider((data,reply)=>{
  if(data.words){
   requests.push(data.draft?'review':'boundaries');
   reply(data.words.length===3?{sentences:[{start:0,end:2}]}:splitFixture);
  }else{
   requests.push('translation');
   reply({items:data.items.map((item:any)=>({id:item.id,translation:`译 ${item.text}`}))});
  }
 });
 const rpc=await start('organize-import');
 try{
  const snapshot=await rpc.call('snapshot');await rpc.call('saveSettings',{...snapshot.settings,apiBaseUrl:mock.base,chatModel:'boundary-fixture'});
  const file=join(suiteDir,'sentence-import.vtt');await writeFile(file,'WEBVTT\n\n00:00:00.000 --> 00:00:06.000\n'+unpunctuated.text);
  const result=await rpc.call('importCaptionFile',video.id,file);
  assert.deepEqual(requests,['boundaries','review','translation']);assert.equal(result.captions.length,2);
  assert.ok(result.captions.every((c:Caption)=>c.source==='automatic'&&c.imported===true&&c.sentenceVersion===1&&c.translation===`译 ${c.text}`));
  assert.equal(rpc.events.filter(m=>m.event==='video').length,1);
  // Imported captions are not locked as per-row manual edits: a subsequent source repair can replace them cleanly.
  rpc.hostHandler=request=>request.method==='captionTracks'?[{baseUrl:`https://www.youtube.com/api/timedtext?v=${video.id}&lang=en`,languageCode:'en'}]:'WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nI like coffee.';
  const repaired=await rpc.call('prepareVideo',video.id,true);
  assert.equal(repaired.captions.length,1);assert.equal(repaired.captions[0].text,'I like coffee.');assert.equal(repaired.captions[0].imported,undefined);
  // Model failure keeps the existing lesson intact; an empty video retains only a candidate draft.
  await rpc.call('saveSettings',{...snapshot.settings,apiBaseUrl:'http://127.0.0.1:1',chatModel:'offline'});
  await assert.rejects(rpc.call('importCaptionFile',video.id,file),/原有双语字幕已保留/);
  assert.deepEqual((await rpc.call('snapshot')).videos[0].captions,repaired.captions);
  const freshId='M7lc1UVf-VE';
  const stateBeforeFreshImport=await readFile(join(rpc.dataDir,'state.json'),'utf8');
  await assert.rejects(rpc.call('importCaptionFile',freshId,file),/另存草稿/);
  assert.equal(await readFile(join(rpc.dataDir,'state.json'),'utf8'),stateBeforeFreshImport);
  assert.equal((await rpc.call('snapshot')).videos.some((v:VideoRecord)=>v.id===freshId),false);
 }finally{await rpc.stop();await mock.close();}
});

test('legacy unfinished lessons continue translating fixed IDs and retain completed batches when a later batch fails',async()=>{
 let failSecond=true,firstBatchReplied!:()=>void;
 const firstBatchDone=new Promise<void>(resolve=>firstBatchReplied=resolve);
 const translatedTexts:string[]=[];
 const mock=createServer((req,res)=>{let body='';req.on('data',c=>body+=c);req.on('end',async()=>{
  const data=JSON.parse(JSON.parse(body).messages.at(-1).content);
  if(data.words){res.statusCode=500;res.end('continuation must not re-segment');return;}
  const items=data.items as {id:string;text:string}[];
  translatedTexts.push(...items.map(i=>i.text));
  if(failSecond&&items.some(i=>i.text==='Legacy line 15.')){
   await firstBatchDone;
   await new Promise(resolve=>setTimeout(resolve,25));
   res.statusCode=503;res.end('provider regional error');return;
  }
  res.setHeader('Content-Type','application/json');
  res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({items:items.map(i=>({id:i.id,translation:`中 ${i.text}`}))})}}]}));
  firstBatchReplied();
 });});
 await new Promise<void>(resolve=>mock.listen(0,'127.0.0.1',resolve));
 const rpc=await start('legacy-continue');
 try{
  const snapshot=await rpc.call('snapshot');
  await rpc.call('saveSettings',{...snapshot.settings,apiBaseUrl:`http://127.0.0.1:${(mock.address() as {port:number}).port}`,chatModel:'fixture'});
  const legacyRows:Caption[]=Array.from({length:15},(_,i)=>({id:`legacy-${i+1}`,start:i*2,end:i*2+1.5,text:`Legacy line ${i+1}.`,translation:i<2?`已有译文 ${i+1}`:'',source:'automatic'}));
  const legacyVideo:VideoRecord={id:video.id,url:video.url,title:'Legacy unfinished',captions:legacyRows,position:4,speed:1,subtitleMode:'both',captionStatus:'translating',updatedAt:1};
  await rpc.call('saveVideo',legacyVideo);
  rpc.hostHandler=()=>{throw new Error('Continuation must never re-fetch media');};
  await assert.rejects(rpc.call('continueTranslation',video.id),/503/);
  const mid=(await rpc.call('snapshot')).videos[0] as VideoRecord;
  assert.equal(mid.captionPipelineVersion,undefined,'Legacy unfinished continuation must not falsely stamp v2');
  assert.deepEqual(mid.captions.map(c=>c.id),legacyRows.map(c=>c.id));
  assert.equal(mid.captions[0].translation,'已有译文 1');assert.equal(mid.captions[2].translation,'','The remainder is private until the whole window passes');assert.equal(mid.captions[14].translation,'');
  failSecond=false;translatedTexts.length=0;
  const done=await rpc.call('continueTranslation',video.id);
  assert.equal(done.captionStatus,'ready');assert.deepEqual(translatedTexts,['Legacy line 15.']);
  assert.equal(done.captions[14].translation,'中 Legacy line 15.');assert.equal(done.captions[0].translation,'已有译文 1');
 }finally{await rpc.stop();mock.closeAllConnections();await new Promise<void>(resolve=>mock.close(()=>resolve()));}
});

for(const stage of ['boundaries','translation'])test(`a recording during regeneration ${stage} cancels that video and invalidates incompatible drafts`,async()=>{
 let release!:()=>void,ready!:()=>void;const organizing=new Promise<void>(resolve=>ready=resolve);
 const mock=await sentenceProvider((data,reply)=>{if(data.words&&stage==='translation'){reply(splitFixture);return;}release=()=>reply(data.words?splitFixture:{items:data.items.map((item:any)=>({id:item.id,translation:'late fixture'}))});ready();});
 const rpc=await start('regenerate-recording-race-'+stage),original={...video,captions:[unpunctuated]};
 const audio={...recording,captionId:unpunctuated.id};
 try{
  await rpc.call('saveVideo',original);const snapshot=await rpc.call('snapshot');await rpc.call('saveSettings',{...snapshot.settings,apiBaseUrl:mock.base,chatModel:'boundary-fixture'});
  rpc.hostHandler=request=>request.method==='captionTracks'?[{baseUrl:`https://www.youtube.com/api/timedtext?v=${video.id}&lang=en`,languageCode:'en'}]:JSON.stringify({segments:[{start:0,end:6,text:unpunctuated.text}]});
  const task=rpc.call('prepareVideo',video.id,true),rejection=assert.rejects(task,/取消/);await organizing;
  const file=join(suiteDir,'busy-import-'+stage+'.vtt');await writeFile(file,'WEBVTT\n\n00:00:00.000 --> 00:00:06.000\n'+unpunctuated.text);
  await assert.rejects(rpc.call('importCaptionFile',video.id,file),/正在处理字幕/);await assert.rejects(rpc.call('organizeCaptions',video.id),/正在处理字幕/);
  await rpc.call('saveRecording',audio,[4,5,6]);release();await rejection;
  const final=await rpc.call('snapshot');assert.deepEqual(final.videos,[original]);assert.deepEqual(final.recordings,[audio]);assert.deepEqual(await rpc.call('readRecording',audio.id),[4,5,6]);
  assert.deepEqual(await rpc.call('prepareVideo',video.id),original,'A cancelled regeneration draft must not revive incompatible new IDs');
  assert.equal(rpc.events.some(m=>m.event==='video'&&m.data.captions[0].id!==unpunctuated.id),false);assert.equal(rpc.events.some(m=>m.event==='job'&&m.data.status==='complete'),false);
 }finally{await rpc.stop();await mock.close();}
});

test('a stale-draft cleanup failure cannot claim an atomic organization failed after replacing the old lesson',async()=>{
 const mock=await sentenceProvider((data,reply)=>reply(data.words?splitFixture:{items:data.items.map((item:any)=>({id:item.id,translation:'fixture translation'}))}));
 const rpc=await start('organize-cleanup-failure'),original={...video,captions:[unpunctuated]};
 try{
  await rpc.call('saveVideo',original);const snapshot=await rpc.call('snapshot');await rpc.call('saveSettings',{...snapshot.settings,apiBaseUrl:mock.base,chatModel:'boundary-fixture'});
  // A directory at the expected checkpoint file makes unlink fail deterministically.
  await mkdir(join(rpc.dataDir,'caption-drafts',createHash('sha256').update(video.id).digest('hex')+'.json'));
  await assert.rejects(rpc.call('organizeCaptions',video.id));
  assert.deepEqual((await rpc.call('snapshot')).videos,[original]);assert.equal(rpc.events.some(m=>m.event==='video'),false);assert.equal(rpc.events.some(m=>m.event==='job'&&m.data.status==='complete'),false);
 }finally{await rpc.stop();await mock.close();}
});

test('source repair archives a single-lesson rollback version, and English edits clear unsafe sync undo while Chinese edits keep it',async()=>{
 const mock=await sentenceProvider((data,reply)=>reply(data.words?{sentences:[{start:0,end:data.words.length-1}]}:{items:data.items.map((item:any)=>({id:item.id,translation:`修复译 ${item.text}`}))}));
 const rpc=await start('repair-rollback-and-sync-sanitize');
 const original={...video,captions:[{...row,id:'orig-1',start:1,end:3,text:'Original lesson.',translation:'旧课译文。',words:[{text:'Original',start:1,end:2,endEstimated:true},{text:'lesson.',start:2,end:3,endEstimated:true}],sentenceVersion:1 as const}]};
 try{
  await rpc.call('saveVideo',original);
  const snapshot=await rpc.call('snapshot');await rpc.call('saveSettings',{...snapshot.settings,apiBaseUrl:mock.base,chatModel:'boundary-fixture'});
  const synced=await rpc.call('resyncCaptions',video.id,{snapshotToken:captionSnapshotToken(original.captions),captionIds:['orig-1'],anchorCaptionId:'orig-1',targetTime:1.5,expected:[original.captions[0]],duration:10});
  assert.ok(synced.lastCaptionSync);
  // Editing Chinese keeps undo available; editing English automatically clears unsafe lastCaptionSync.
  const chineseEdited=await rpc.call('saveVideo',{...synced,captions:[{...synced.captions[0],translation:'手改中文译文。'}]});
  assert.equal(chineseEdited.lastCaptionSync?.id,synced.lastCaptionSync.id);
  const englishEdited=await rpc.call('saveVideo',{...chineseEdited,captions:[{...chineseEdited.captions[0],text:'Corrected English.',source:'manual',words:undefined}]});
  assert.equal(englishEdited.lastCaptionSync,undefined);

  // Now repair from source onto a clean non-manual lesson and verify single-lesson rollback.
  await rpc.call('saveVideo',original);
  rpc.hostHandler=request=>request.method==='captionTracks'?[{baseUrl:`https://www.youtube.com/api/timedtext?v=${video.id}&lang=en`,languageCode:'en'}]:'WEBVTT\n\n00:00:02.000 --> 00:00:05.000\nRepaired sentence.';
  const repaired=await rpc.call('prepareVideo',video.id,true);
  assert.equal(repaired.captions[0].text,'Repaired sentence.');
  assert.equal(repaired.hasCaptionRollback,true);
  await rpc.call('saveVideo',{...repaired,position:6.5},'progress');
  const rolledBack=await rpc.call('rollbackCaptions',video.id);
  assert.deepEqual(rolledBack.captions,original.captions);
  assert.equal(rolledBack.position,6.5,'Single-lesson rollback keeps current playback position');
  assert.equal(rolledBack.hasCaptionRollback,undefined);
  await assert.rejects(rpc.call('rollbackCaptions',video.id),/没有可回退/);
 }finally{await rpc.stop();await mock.close();}
});


test('HTTP 503 during import preserves an existing translating lesson and its completed Chinese byte for byte',async()=>{
 const mock=createServer((req,res)=>{let body='';req.on('data',chunk=>body+=chunk);req.on('end',()=>{
  const data=JSON.parse(JSON.parse(body).messages.at(-1).content);
  if(boundaryFixture(data,res))return;
  res.statusCode=503;res.end('Synthetic translation outage');
 });});
 await new Promise<void>(resolve=>mock.listen(0,'127.0.0.1',resolve));
 const rpc=await start('import-translating-http503');
 try{
  const initial={...video,captionStatus:'translating',captions:[row,{...row,id:'pending',start:4,end:5,text:'Still translating.',translation:''}]};
  await rpc.call('saveVideo',initial);
  const settings=(await rpc.call('snapshot')).settings;
  await rpc.call('saveSettings',{...settings,apiBaseUrl:`http://127.0.0.1:${(mock.address() as any).port}`,chatModel:'outage-fixture'});
  const statePath=join(rpc.dataDir,'state.json'),before=await readFile(statePath,'utf8');
  const file=join(suiteDir,'translating-import.vtt');await writeFile(file,'WEBVTT\n\n00:00:00.000 --> 00:00:03.000\nDifferent imported sentence.');
  await assert.rejects(rpc.call('importCaptionFile',video.id,file),/503.*已保留/);
  assert.equal(await readFile(statePath,'utf8'),before,'Failed transaction must not replace state.json or change existing Chinese');
  assert.deepEqual((await rpc.call('snapshot')).videos,[initial]);
  assert.equal(rpc.events.some(m=>m.event==='video'),false);
  const drafts=await readdir(join(rpc.dataDir,'caption-drafts'));
  assert.ok(drafts.some(name=>name.endsWith('.repair.json')),'New failed import is recoverable separately');
 }finally{await rpc.stop();await new Promise<void>((resolve,reject)=>mock.close(error=>error?reject(error):resolve()));}
});

test('a rollback state write failure keeps rollback and progress backups until a retry commits successfully',async()=>{
 const rpc=await start('rollback-write-failure');
 try{
  const current={...video,captions:[{...row,text:'New repaired sentence.'}],captionRevisionId:'repair-fixture'};
  await rpc.call('saveVideo',current);
  const hash=createHash('sha256').update(video.id).digest('hex'),draftDir=join(rpc.dataDir,'caption-drafts');
  const rollbackPath=join(draftDir,hash+'.rollback.json'),progressPath=join(draftDir,hash+'.json');
  await writeFile(rollbackPath,JSON.stringify(video));
  await writeFile(progressPath,JSON.stringify({...current,captionStatus:'translating'}));
  const rollbackBefore=await readFile(rollbackPath,'utf8'),progressBefore=await readFile(progressPath,'utf8');
  const statePath=join(rpc.dataDir,'state.json'),stateBackup=join(rpc.dataDir,'state-fixture-backup.json');
  await rename(statePath,stateBackup);await mkdir(statePath);
  await assert.rejects(rpc.call('rollbackCaptions',video.id),/EISDIR|ENOTDIR|directory/);
  assert.equal(await readFile(rollbackPath,'utf8'),rollbackBefore);assert.equal(await readFile(progressPath,'utf8'),progressBefore);
  assert.deepEqual((await rpc.call('snapshot')).videos[0].captions,current.captions);
  await rm(statePath,{recursive:true});await rename(stateBackup,statePath);
  const restored=await rpc.call('rollbackCaptions',video.id);
  assert.deepEqual(restored.captions,video.captions);
  assert.equal((await readdir(draftDir)).some(name=>name.startsWith(hash)),false);
  assert.deepEqual(JSON.parse(await readFile(statePath,'utf8')).videos[0].captions,video.captions);
 }finally{await rpc.stop();}
});

test('upstream original edits clear chained undo and never leave a stale sync ID blocking the next normal save',async()=>{
 const rpc=await start('chained-sync-invalidation');
 try{
  const initial={...video,captions:[{...row,id:'first',start:1,end:2},{...row,id:'second',start:5,end:6}]};
  await rpc.call('saveVideo',initial);
  const one=await rpc.call('resyncCaptions',video.id,{snapshotToken:captionSnapshotToken(initial.captions),captionIds:['first'],anchorCaptionId:'first',targetTime:1.5,expected:[initial.captions[0]],duration:20});
  const two=await rpc.call('resyncCaptions',video.id,{snapshotToken:captionSnapshotToken(one.captions),captionIds:['second'],anchorCaptionId:'second',targetTime:5.5,expected:[one.captions[1]],duration:20});
  const staleEditor={...two,captions:[{...two.captions[0],text:'Manually corrected upstream English.'},two.captions[1]]};
  const updated=await rpc.call('saveVideo',staleEditor);assert.equal(updated.lastCaptionSync,undefined);
  // The editor that caused invalidation can save again even if it still carries the old ID.
  const repeated=await rpc.call('saveVideo',{...staleEditor,captions:[{...updated.captions[0],translation:'新中文'},updated.captions[1]]});
  assert.equal(repeated.captions[0].translation,'新中文');assert.equal(repeated.lastCaptionSync,undefined);
  await assert.rejects(rpc.call('undoCaptionSync',video.id,two.lastCaptionSync.id),/变化/);
 }finally{await rpc.stop();}
});

test('editing the published first window while the next is organizing preserves manual data without duplicating it in later windows',async()=>{
 let release!:()=>void,ready!:()=>void,held=false,released=false;const nextOrganizing=new Promise<void>(resolve=>ready=resolve);
 const mock=await sentenceProvider((data,reply)=>{
  if(data.words){
   const sentences:{start:number;end:number}[]=[];let start=0;
   for(let i=0;i<data.words.length;i++)if(/[.!?]$/.test(data.words[i].text)||i===data.words.length-1){sentences.push({start,end:i});start=i+1;}
   if(data.words[0].start>=184&&data.words[0].start<364&&!held){held=true;release=()=>reply({sentences});ready();return;}
   reply({sentences});return;
  }
  reply({items:data.items.map((item:any)=>({id:item.id,translation:'合成译文 '+item.text}))});
 });
 const rpc=await start('progressive-edit-first-window');
 try{
  const snapshot=await rpc.call('snapshot');await rpc.call('saveSettings',{...snapshot.settings,apiBaseUrl:mock.base,chatModel:'progressive-fixture'});
  const segments=[{start:0,end:2,text:'First opening.'},{start:178,end:182,text:'First boundary.'},{start:184,end:186,text:'Second opening.'},{start:358,end:362,text:'Second boundary.'},{start:364,end:366,text:'Third opening.'},{start:538,end:542,text:'Third boundary.'}];
  rpc.hostHandler=request=>request.method==='captionTracks'?[{baseUrl:`https://www.youtube.com/api/timedtext?v=${video.id}&lang=en`,languageCode:'en'}]:JSON.stringify({segments});
  const preparing=rpc.call('prepareVideo',video.id);void preparing.catch(()=>{});await nextOrganizing;
  const partial=(await rpc.call('snapshot')).videos[0] as VideoRecord;assert.ok(partial.captionPreparedUntil!>=182);assert.ok(partial.captions[0].translation);
  const original=partial.captions[0];
  const edited:Caption={...original,text:'Manually corrected first sentence.',translation:'手动第一句中文',end:original.end+1.25,source:'manual',words:undefined,timingAdjusted:true,original:{text:original.text,translation:original.translation,start:original.start,end:original.end,source:original.source,words:original.words,sentenceVersion:original.sentenceVersion}};
  await rpc.call('saveVideo',{...partial,captions:partial.captions.map(c=>c.id===original.id?edited:c)});released=true;release();
  const finished=await preparing as VideoRecord;
  assert.equal(finished.captionStatus,'ready');assert.equal(new Set(finished.captions.map(c=>c.id)).size,finished.captions.length);assert.equal(finished.captions.length,6);
  assert.deepEqual(finished.captions.find(c=>c.id===edited.id),JSON.parse(JSON.stringify(edited)));assert.ok(finished.captionPreparedUntil!>=542);assert.ok(finished.captions.every(c=>!c.pendingOrganization));
  const stored=(await rpc.call('snapshot')).videos[0];assert.deepEqual(stored.captions,finished.captions);
 }finally{if(!released&&release){released=true;release();}await rpc.stop();await mock.close();}
});

test('cancelling a later window allows same-video retry and keeps old translation replies off disk',async()=>{
 let hold=true;
 let release!:()=>void,entered!:()=>void;
 const blocked=new Promise<void>(resolve=>entered=resolve);
 const mock=await sentenceProvider((data,reply)=>{
  if(data.words){reply({sentences:[{start:0,end:data.words.length-1}]});return;}
  const items=data.items as {id:string;text:string}[];
  const answer=(translation:string)=>reply({items:items.map(({id})=>({id,translation}))});
  if(hold&&items.some(item=>item.text==='Later cue.')){release=()=>answer('迟到的译文');entered();return;}
  answer(items[0].text==='Later cue.'?'重试后完成':'首批完成');
 });
 const rpc=await start('cancel-window-retry');
 try{
  const snapshot=await rpc.call('snapshot');
  await rpc.call('saveSettings',{...snapshot.settings,apiBaseUrl:mock.base,chatModel:'progressive-fixture'});
  const segments=[{start:179,end:182,text:'Opening cue.'},{start:361,end:363,text:'Later cue.'}];
  rpc.hostHandler=request=>request.method==='captionTracks'?[{baseUrl:`https://www.youtube.com/api/timedtext?v=${video.id}&lang=en`,languageCode:'en'}]:JSON.stringify({segments});
  const preparing=rpc.call('prepareVideo',video.id),cancelled=assert.rejects(preparing,/取消/);await blocked;
  const prefix=(await rpc.call('snapshot')).videos[0];
  assert.equal(prefix.captionPreparedUntil,182);assert.equal(prefix.captions.length,1);
  await rpc.call('cancelJob');
  hold=false;
  const retry=rpc.call('prepareVideo',video.id);
  const result=await retry;await cancelled;
  release();await new Promise(resolve=>setTimeout(resolve,30));
  const after=(await rpc.call('snapshot')).videos[0];
  assert.deepEqual(after,result);
  assert.deepEqual(after.captions.slice(0,1),prefix.captions);
  assert.deepEqual(after.captions.map((c:Caption)=>c.translation),['首批完成','重试后完成']);
  assert.equal(rpc.events.filter(m=>m.event==='job'&&m.data.status==='complete').length,1);
 }finally{await rpc.stop();await mock.close();}
});

test('model settings RPC lists models, tests real HTTP text and speech requests, and leaves preferences unsaved', async t => {
 let requests=0,mode='success';
 const server=createServer((req,res)=>{
  requests++;
  let body='';req.on('data',chunk=>body+=chunk);req.on('end',()=>{
   const respond=(payload:unknown,status=200)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(payload));};
   assert.equal(req.headers.authorization,'Bearer http-test-fixture');
   if(mode==='key')return respond({error:{message:'upstream private-fixture body'}},401);
   if(mode==='model')return respond({error:{code:'model_not_found',message:'upstream private-fixture body'}},400);
   if(mode==='unsupported')return respond({},404);
   if(req.url==='/v1/models'){assert.equal(req.method,'GET');return respond({data:[{id:'one'},{id:'two'},{id:'one'}]});}
   if(req.url==='/v1/chat/completions'){
    assert.equal(JSON.parse(body).model,'rpc-text-fixture');
    return respond({choices:[{message:{content:'OK'}}]});
   }
   assert.equal(req.url,'/v1/audio/transcriptions');
   assert.match(body,/echo-speech-connection-test\.wav/);assert.match(body,/RIFF/);assert.match(body,/verbose_json/);
   if(mode==='no-timestamps')return respond({text:'This is a string without timings.'});
   return respond({segments:[{start:.1,end:1.7,text:'Synthetic HTTP response.'}]});
  });
 });
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>{server.closeAllConnections();return new Promise<void>(resolve=>server.close(()=>resolve()));});
 const rpc=await start('model-settings-probes');t.after(()=>rpc.stop());
 const before=(await rpc.call('snapshot')).settings;
 const baseUrl=`http://127.0.0.1:${(server.address() as {port:number}).port}/v1`;
 const text={baseUrl,apiKey:'http-test-fixture',model:'rpc-text-fixture'};
 await assert.rejects(rpc.call('testTextModel',{...text,model:' '}),/模型名称/);
 await assert.rejects(rpc.call('testSpeechModel',{...text,baseUrl:''},'openai'),/服务地址/);
 assert.equal(requests,0);
 assert.deepEqual(await rpc.call('listModels',text),['one','two']);
 assert.ok((await rpc.call('testTextModel',text)).latencyMs>=0);
 assert.ok((await rpc.call('testSpeechModel',{...text,model:'whisper-1'},'openai')).latencyMs>=0);
 mode='key';await assert.rejects(rpc.call('testTextModel',text),/API 密钥无效或未授权/);
 mode='model';await assert.rejects(rpc.call('testTextModel',text),/网关未找到模型「rpc-text-fixture」/);
 await assert.rejects(rpc.call('testSpeechModel',{...text,model:'whisper-1'},'openai'),/网关未找到模型「whisper-1」/);
 mode='unsupported';await assert.rejects(rpc.call('listModels',text),/手动填写/);
 mode='no-timestamps';await assert.rejects(rpc.call('testSpeechModel',{...text,model:'whisper-1'},'openai'),/时间戳/);
 await assert.rejects(rpc.call('testTextModel',{...text,baseUrl:'http://127.0.0.1:1'}),/无法连接到服务地址（127\.0\.0\.1:1）/);
 assert.deepEqual((await rpc.call('snapshot')).settings,before);
});

test('speech settings use the built-in WAV and vendor-specific requests on loopback, without touching saved settings',async t=>{
 const received:{url:string;headers:import('node:http').IncomingHttpHeaders;body:Buffer}[]=[];
 const timing={start:0.1,end:1.7,text:'Synthetic speech fixture.'};
 const server=createServer((req,res)=>{
  const parts:Buffer[]=[];
  req.on('data',chunk=>parts.push(chunk));
  req.on('end',()=>{
   const url=req.url||'';
   received.push({url,headers:req.headers,body:Buffer.concat(parts)});
   const reply=url.includes('multimodal-generation')?{output:{sentence:{begin_time:100,end_time:1700,text:timing.text}}}:
    url.includes('bigmodel')?{result:{utterances:[{start_time:100,end_time:1700,text:timing.text}]}}:
    url.includes('/listen?')?{results:{utterances:[{...timing,transcript:timing.text}]}}:
    url.includes('generateContent')?{candidates:[{content:{parts:[{text:JSON.stringify({segments:[timing]})}]}}]}:{segments:[timing]};
   res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(reply));
  });
 });
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>{server.closeAllConnections();return new Promise<void>(resolve=>server.close(()=>resolve()));});
 const rpc=await start('speech-vendors');t.after(()=>rpc.stop());
 const original=(await rpc.call('snapshot')).settings;
 const baseUrl='http://127.0.0.1:'+(server.address() as {port:number}).port;
 const wav=await readFile('src/main/assets/speech-connection-test.wav');
 const {speechPresets}=await import('../src/shared/speech-models');
 for (const [id,preset] of Object.entries(speechPresets)) for (const model of preset.models){
  const before=received.length;
  const connection={baseUrl:baseUrl+new URL(preset.baseUrl).pathname,apiKey:id+'-probe-fixture',model};
  const result=await rpc.call('testSpeechModel',connection,preset.protocol);
  assert.ok(result.latencyMs>=0);
  assert.equal(received.length,before+1);
  const {body,headers,url}=received.at(-1)!;
  assert.ok(body.includes(wav)||body.includes(wav.toString('base64')));
  assert.ok(!url.includes(connection.apiKey)&&!body.includes(connection.apiKey));
  if(id==='volcengine')assert.equal(headers['x-api-key'],connection.apiKey);
  else assert.equal(headers.authorization,(id==='deepgram'?'Token ':'Bearer ')+connection.apiKey);
 }
 assert.equal(received.length,11);
 await assert.rejects(rpc.call('testSpeechModel',{baseUrl,model:'a',apiKey:''},'unsupported'),/服务类型/);
 assert.deepEqual((await rpc.call('snapshot')).settings,original);
});
