import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import {mkdtemp,rm,writeFile,readFile,chmod,access} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {CaptionService} from '../src/main/captions';
import type {AppSettings,Caption} from '../src/shared/types';

const baseSettings:AppSettings={apiBaseUrl:'https://translation.example.test/v1',apiKey:'translation-fixture-key',chatModel:'',transcriptionModel:'whisper-1',transcriptionProvider:'api',whisperModel:'tiny.en',ytDlpPath:'',ffmpegPath:'',whisperPath:'',proxyUrl:''};
async function fixture(t:test.TestContext,durations=[1.25,2.5,1],gated=false){
 const dir=await mkdtemp(path.join(os.tmpdir(),'tingju-online-pipeline-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const ffmpeg=path.join(dir,'ffmpeg-fixture'),argumentsFile=path.join(dir,'ffmpeg-args.json'),gate=path.join(dir,'decoder-can-finish');
 // A controlled PCM-producing tool fixture; only HTTP transport below is real.
 const script=`#!${process.execPath}\nconst fs=require('node:fs'),path=require('node:path');const a=process.argv.slice(2);fs.writeFileSync(${JSON.stringify(argumentsFile)},JSON.stringify(a));const dir=path.dirname(a.at(-1)),gate=${JSON.stringify(gate)};(async()=>{for(const [i,d] of ${JSON.stringify(durations)}.entries()){const size=Math.round(d*32000),b=Buffer.alloc(44+size);b.write('RIFF');b.writeUInt32LE(36+size,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(16000,24);b.writeUInt32LE(32000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(size,40);const name='chunk-'+String(i).padStart(4,'0')+'.wav';fs.writeFileSync(path.join(dir,name),b);console.log(name);if(i===0&&${gated})while(!fs.existsSync(gate))await new Promise(r=>setTimeout(r,10));}})();\n`;
 await writeFile(ffmpeg,script);await chmod(ffmpeg,0o755);
 const run={job:{id:'fixture',videoId:'fixture6745',status:'running',stage:'test'},controller:new AbortController(),children:new Set()};
 const execute=async(settings:AppSettings,fetchImpl?:typeof fetch,onChunk?:(rows:Caption[])=>Promise<void>,fallback?:(part:unknown,index:number)=>Promise<Caption[]>):Promise<Caption[]>=>{
  const service=new CaptionService({workDir:dir,getSettings:()=>settings,getTracks:async()=>[],onJob:()=>{},translate:async()=>'',fetchImpl});
  return (service as any).transcribeAPI('explicit-audio-fixture',dir,ffmpeg,run,onChunk,fallback);
 };
 return {dir,run,execute,argumentsFile,gate};
}
async function server(t:test.TestContext,handler:(index:number,req:IncomingMessage,res:ServerResponse,body:string)=>void){
 const instance=createServer((req,res)=>{let body='';req.on('data',chunk=>body+=chunk);req.on('end',()=>{const match=/filename="chunk-(\d+)\.wav"/.exec(body);handler(match?Number(match[1]):0,req,res,body);});});
 await new Promise<void>(resolve=>instance.listen(0,'127.0.0.1',resolve));
 t.after(()=>{instance.closeAllConnections();return new Promise<void>(resolve=>instance.close(()=>resolve()));});
 const address=instance.address();assert.ok(address&&typeof address!=='string');return `http://127.0.0.1:${address.port}`;
}
const answer=(res:ServerResponse,index:number)=>{res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({segments:[{start:.25,end:.75,text:`Chunk ${index}.`}]}));};

test('online speech uses at most two real HTTP requests and restores order with exact PCM offsets',{timeout:10000},async t=>{
 const f=await fixture(t);let active=0,maximum=0;const completed:number[]=[],seen:number[]=[];
 const responses=new Map<number,ServerResponse>();let secondSent=false;
 const finish=(index:number)=>{active--;completed.push(index);answer(responses.get(index)!,index);};
 const url=await server(t,(index,req,res)=>{
  assert.equal(req.url,'/v1/audio/transcriptions');assert.equal(req.headers.authorization,'Bearer speech-fixture-key');seen.push(index);active++;maximum=Math.max(maximum,active);
  responses.set(index,res);
  if(index===2){finish(2);finish(0);}
  else if(responses.has(0)&&responses.has(1)&&!secondSent){secondSent=true;finish(1);}
 });
 const result=await f.execute({...baseSettings,transcriptionBaseUrl:url,transcriptionApiKey:'speech-fixture-key'});
 assert.equal(maximum,2);assert.deepEqual([...seen].sort(),[0,1,2]);assert.deepEqual(completed,[1,2,0]);
 assert.deepEqual(result.map(c=>[c.text,c.start,c.end]),[['Chunk 0.',.25,.75],['Chunk 1.',1.5,2],['Chunk 2.',4,4.5]]);
 assert.equal(new Set(result.map(c=>c.id)).size,3);
 const args=JSON.parse(await readFile(f.argumentsFile,'utf8'));assert.equal(args[args.indexOf('-segment_time')+1],'45');
});

test('online speech delivers the first result while the audio decoder is still running',{timeout:10000},async t=>{
 const f=await fixture(t,[1,2],true),published:string[]=[];
 const url=await server(t,(index,_req,res)=>answer(res,index));
 const result=await f.execute({...baseSettings,transcriptionBaseUrl:url},undefined,async rows=>{
  if(!published.length){
   await assert.rejects(access(f.gate),{code:'ENOENT'});
   await writeFile(f.gate,'continue');
  }
  published.push(...rows.map(row=>row.text));
 });
 assert.deepEqual(published,['Chunk 0.','Chunk 1.']);
 assert.deepEqual(result.map(row=>row.start),[.25,1.25]);
});

test('a failed HTTP chunk cancels its peer without queuing more chunks or marking user cancellation',{timeout:10000},async t=>{
 const f=await fixture(t),seen:number[]=[];let peerClosed!:()=>void;const closed=new Promise<void>(resolve=>peerClosed=resolve);
 const responses=new Map<number,ServerResponse>();
 const url=await server(t,(index,_req,res)=>{
  seen.push(index);responses.set(index,res);if(index===0)res.on('close',peerClosed);
  if(responses.has(0)&&responses.has(1)){responses.get(1)!.writeHead(503);responses.get(1)!.end('upstream private fixture body');}
 });
 await assert.rejects(f.execute({...baseSettings,transcriptionBaseUrl:url,transcriptionApiKey:'speech-fixture-key'}),/503/);
 await closed;
 assert.deepEqual([...seen].sort(),[0,1]);assert.equal(f.run.controller.signal.aborted,false);
});

test('user cancellation aborts both active speech requests and prevents queued chunks',async t=>{
 const f=await fixture(t),seen:number[]=[];let ready!:()=>void;const started=new Promise<void>(resolve=>ready=resolve);
 const url=await server(t,(index)=>{seen.push(index);if(seen.length===2)ready();});
 const pending=f.execute({...baseSettings,transcriptionBaseUrl:url,transcriptionApiKey:'speech-fixture-key'});
 await started;f.run.controller.abort();await assert.rejects(pending);
 assert.deepEqual([...seen].sort(),[0,1]);
});

test('dedicated speech configuration never borrows the translation credential and empty override falls back as a pair',async t=>{
 const f=await fixture(t,[1]);const auth:(string|undefined)[]=[];
 const url=await server(t,(index,req,res)=>{auth.push(req.headers.authorization);answer(res,index);});
 await f.execute({...baseSettings,transcriptionBaseUrl:url,transcriptionApiKey:''});
 await f.execute({...baseSettings,apiBaseUrl:url,transcriptionBaseUrl:' ',transcriptionApiKey:'must-not-use-fixture-key'});
 assert.deepEqual(auth,[undefined,'Bearer translation-fixture-key']);
});

test('speech HTTP errors provide friendly messages without echoing upstream bodies',async t=>{
 const f=await fixture(t,[1]);let status=401;
 const url=await server(t,(_index,_req,res)=>{res.writeHead(status);res.end('private-fixture-provider-body');});
 for(const [code,expected] of [[401,/验证失败/],[403,/验证失败/],[429,/繁忙|额度/],[404,/不支持语音转写/]] as const){
  status=code;await assert.rejects(f.execute({...baseSettings,transcriptionBaseUrl:url,transcriptionApiKey:'speech-fixture-key'}),error=>{assert.ok(error instanceof Error);assert.match(error.message,expected);assert.ok(!error.message.includes('private-fixture'));return true;});
 }
});

test('Gemini protocol sends real inline WAV bytes through its native HTTP route',async t=>{
 const f=await fixture(t,[1]);let called=false;
 const url=await server(t,(_index,req,res,body)=>{
  called=true;assert.equal(req.url,'/v1beta/models/gemini-2.5-flash:generateContent');assert.equal(req.headers.authorization,'Bearer speech-fixture-key');
  const payload=JSON.parse(body),audio=payload.contents[0].parts[1].inlineData;assert.equal(audio.mimeType,'audio/wav');assert.equal(Buffer.from(audio.data,'base64').toString('ascii',0,4),'RIFF');
  res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify({segments:[{start:.25,end:.75,text:'Native speech.'}]})}]}}]}));
 });
 const result=await f.execute({...baseSettings,transcriptionProtocol:'gemini',transcriptionModel:'gemini-2.5-flash',transcriptionBaseUrl:url,transcriptionApiKey:'speech-fixture-key'});
 assert.equal(called,true);assert.equal(result[0].text,'Native speech.');assert.equal(result[0].source,'automatic');
});

test('after an online failure, local recognition resumes at the failed PCM part and keeps earlier rows', async t=>{
 const f=await fixture(t,[1.25,1.5,2]);
 const requested:number[]=[],local:number[]=[],published:Caption[]=[];
 const url=await server(t,(index,_req,res)=>{
  requested.push(index);
  if(index===1){res.writeHead(503);res.end('fixture outage');return;}
  answer(res,index);
 });
 const result=await f.execute({...baseSettings,transcriptionBaseUrl:url,fallbackToLocalASR:true},undefined,async rows=>{published.push(...rows);},async(_part,index)=>{
  local.push(index);
  return [{id:'local-row',text:`Locally recovered ${index}.`,translation:'',source:'automatic',start:.2,end:.8}];
 });
 assert.deepEqual(requested,[0,1]);assert.deepEqual(local,[1,2]);
 assert.deepEqual(published,result);
 assert.deepEqual(result.map(row=>row.start),[.25,1.45,2.95]);
 assert.equal(new Set(result.map(row=>row.id)).size,3);
});

test('a downstream translation or publication failure never invokes local ASR fallback', async t=>{
 const f=await fixture(t,[1]);
 const url=await server(t,(index,_req,res)=>answer(res,index));
 let local=0;
 await assert.rejects(f.execute({...baseSettings,transcriptionBaseUrl:url,fallbackToLocalASR:true},undefined,async()=>{throw new Error('translation failure fixture');},async()=>{local++;return [];}),/translation failure fixture/);
 assert.equal(local,0);
});

test('domestic and international speech services preserve sentence and word offsets across audio chunks',async t=>{
 const payloads={
  dashscope:{output:{sentence:{begin_time:250,end_time:750,text:'Test.',words:[{begin_time:250,end_time:750,text:'Test',punctuation:'.'}]}}},
  volcengine:{result:{utterances:[{start_time:250,end_time:750,text:'Test.',words:[{start_time:250,end_time:750,text:'Test.'}]}]}},
  deepgram:{results:{utterances:[{start:.25,end:.75,transcript:'Test.',words:[{start:.25,end:.75,word:'test',punctuated_word:'Test.'}]}]}},
 };
 for(const protocol of ['dashscope','volcengine','deepgram'] as const){
  const f=await fixture(t,[1.25,1]);let calls=0;
  const url=await server(t,(_index,_req,res)=>{calls++;res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(payloads[protocol]));});
  const result=await f.execute({...baseSettings,transcriptionProtocol:protocol,transcriptionModel:protocol==='volcengine'?'volc.bigasr.auc_turbo':'fixture',transcriptionBaseUrl:url,transcriptionApiKey:'speech-fixture'});
  assert.equal(calls,2);
  assert.deepEqual(result.map(c=>[c.start,c.end,c.text]),[[.25,.75,'Test.'],[1.5,2,'Test.']]);
  assert.deepEqual(result.map(c=>[c.words?.[0].start,c.words?.[0].end,!!c.words?.[0].estimated]),[[.25,.75,false],[1.5,2,false]]);
 }
});
