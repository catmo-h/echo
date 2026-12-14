import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {CaptionService} from '../src/main/captions';
import {transcribeGemini} from '../src/main/online-asr';
import type {AppSettings,Caption,CaptionJob} from '../src/shared/types';

// Deliberately synthetic credentials/audio; requests are intercepted before any
// socket is opened. Run production prepare/transcribeAPI; only media IO is faked.
const defaults:AppSettings={apiBaseUrl:'https://api.openai.com/v1',apiKey:'qa03-translation-fixture',chatModel:'fixture',transcriptionProvider:'api',transcriptionProtocol:'openai',transcriptionModel:'whisper-1',transcriptionBaseUrl:'https://asr.example.test/v1',transcriptionApiKey:'qa03-speech-fixture',whisperModel:'tiny.en',ytDlpPath:'',ffmpegPath:'',whisperPath:'',proxyUrl:''};
const videoId='fixture6745';
const geminiResult=()=>Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify({segments:[{start:.1,end:.8,text:'Synthetic speech.'}]})}]}}]});
const openAIResult=()=>Response.json({segments:[{start:.1,end:.8,text:'Synthetic speech.'}]});
function deferred<T>(){let resolve!:(v:T)=>void;const promise=new Promise<T>(r=>resolve=r);return {promise,resolve};}
function wav(){const b=Buffer.alloc(32044);b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(16000,24);b.writeUInt32LE(32000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(32000,40);return b;}
async function fixture(t:test.TestContext,configuration:Partial<AppSettings>,fetchImpl:typeof fetch,chunks=1){
 const dir=await mkdtemp(path.join(tmpdir(),'tingju-qa03-security-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const jobs:CaptionJob[]=[],partials:Caption[][]=[];
 const service=new CaptionService({workDir:dir,getSettings:()=>({...defaults,...configuration}),getTracks:async()=>[],fetchImpl,onJob:j=>jobs.push(j),onPartial:(_id,c)=>partials.push(c),translate:async()=> '明确的合成译文'});
 const internal=service as any;
 internal.downloadCaptions=async()=>[];
 internal.run=async(_command:string,args:string[],_run:unknown,onLine:(line:string)=>void)=>{const output=path.dirname(args.at(-1)!);for(let i=0;i<chunks;i++){const file=`chunk-${String(i).padStart(4,'0')}.wav`;await writeFile(path.join(output,file),wav());onLine(file);}return '';};
 internal.transcribe=async(_id:string,output:string,run:unknown)=>internal.transcribeAPI('synthetic-audio',output,'synthetic-media-tool',run);
 return {service,jobs,partials,dir};
}

test('QA03 explicit ASR destinations receive only their own credential, protocol never switches origin',async t=>{
 for(const protocol of ['openai','gemini'] as const){
  for(const base of ['https://asr.example.test/v1','https://generativelanguage.googleapis.com/v1beta','https://api.openai.com/v1']){
   let calls=0;
   const f=await fixture(t,{transcriptionBaseUrl:base,transcriptionProtocol:protocol,transcriptionModel:protocol==='gemini'?'gemini-2.5-flash':'whisper-1'},(async(input,options)=>{
    calls++;assert.equal(new URL(String(input)).origin,new URL(base).origin);assert.equal(options?.redirect,'error');
    const headers=new Headers(options?.headers),actual=headers.get('authorization')||headers.get('x-goog-api-key');
    assert.equal(actual,protocol==='gemini'&&new URL(base).hostname==='generativelanguage.googleapis.com'?defaults.transcriptionApiKey:`Bearer ${defaults.transcriptionApiKey}`);
    assert.ok(!JSON.stringify([String(input),options?.headers,options?.body]).includes(defaults.apiKey));
    return protocol==='gemini'?geminiResult():openAIResult();
   }) as typeof fetch);
   await f.service.prepare(videoId);assert.equal(calls,1);
  }
 }
});

test('QA03 dedicated empty key never borrows translation key; blank override inherits the same base/key pair',async t=>{
 for(const protocol of ['openai','gemini'] as const){
  let requests=0;
  const empty=await fixture(t,{transcriptionApiKey:'',transcriptionProtocol:protocol,transcriptionModel:'gemini-2.5-flash'},(async(_url,options)=>{
   requests++;assert.equal(new Headers(options?.headers).get('authorization'),null);return openAIResult();
  }) as typeof fetch);
  if(protocol==='gemini'){await assert.rejects(empty.service.prepare(videoId),/密钥/);assert.equal(requests,0);}
  else{await empty.service.prepare(videoId);assert.equal(requests,1);}
  const inherited=await fixture(t,{transcriptionBaseUrl:'  ',transcriptionProtocol:protocol,transcriptionModel:'gemini-2.5-flash'},(async(input,options)=>{
   assert.equal(new URL(String(input)).origin,'https://api.openai.com');assert.equal(new Headers(options?.headers).get('authorization'),`Bearer ${defaults.apiKey}`);
   return protocol==='gemini'?geminiResult():openAIResult();
  }) as typeof fetch);
  await inherited.service.prepare(videoId);
 }
});

test('QA03 real Headers validation errors cannot expose a pasted multiline key through jobs or rejection',async t=>{
 for(const protocol of ['openai','gemini'] as const){
  const key='qa03-synthetic-pasted-key\ninvalid';
  let validated=false;
  const f=await fixture(t,{transcriptionProtocol:protocol,transcriptionModel:'gemini-2.5-flash',transcriptionApiKey:key},(async(input,options)=>{
   try{new Request(input,options);}catch(error){assert.ok(error instanceof Error&&error.message.includes(key));validated=true;throw error;}
   throw Error('fixture failed to trigger native Headers validation');
  }) as typeof fetch);
  await assert.rejects(f.service.prepare(videoId),error=>{assert.ok(error instanceof Error);assert.ok(!error.message.includes('qa03-synthetic'));return true;});
  assert.equal(validated,true);assert.ok(!JSON.stringify(f.jobs).includes('qa03-synthetic'));assert.equal(f.jobs.at(-1)?.status,'error');assert.equal(f.partials.length,0);assert.ok(!f.jobs.some(j=>j.status==='complete'));
 }
});

test('QA03 provider transport, response-read, malformed JSON and HTTP errors cannot echo secrets',async t=>{
 for(const protocol of ['openai','gemini'] as const){
  for(const mode of ['transport','body','json','http']){
   const f=await fixture(t,{transcriptionProtocol:protocol,transcriptionModel:'gemini-2.5-flash'},(async()=>{
    if(mode==='transport')throw Error(`arbitrary upstream diagnostic ${defaults.transcriptionApiKey}`);
    if(mode==='body')return new Response(new ReadableStream({start(controller){controller.error(Error(`body diagnostic ${defaults.transcriptionApiKey}`));}}));
    if(mode==='json')return new Response(`{${defaults.transcriptionApiKey}`);
    return new Response(defaults.transcriptionApiKey,{status:401});
   }) as typeof fetch);
   await assert.rejects(f.service.prepare(videoId),error=>{assert.ok(error instanceof Error);assert.ok(!error.message.includes(defaults.transcriptionApiKey!));return true;});
   assert.ok(!JSON.stringify(f.jobs).includes(defaults.transcriptionApiKey!));assert.ok(!f.jobs.some(j=>j.status==='complete'));
  }
 }
});

test('QA03 cancelled ASR that ignores AbortSignal cannot publish captions or complete later',async t=>{
 for(const protocol of ['openai','gemini'] as const){
  const entered=deferred<void>(),reply=deferred<Response>();
  const f=await fixture(t,{transcriptionProtocol:protocol,transcriptionModel:'gemini-2.5-flash'},(async()=>{entered.resolve();return reply.promise;}) as typeof fetch);
  const preparation=f.service.prepare(videoId),rejection=assert.rejects(preparation,/取消/);
  await entered.promise;f.service.cancel();reply.resolve(protocol==='gemini'?geminiResult():openAIResult());await rejection;
  assert.equal(f.jobs.at(-1)?.status,'cancelled');assert.equal(f.partials.length,0);assert.ok(!f.jobs.some(j=>j.status==='complete'));
 }
});

test('QA03 one ASR chunk failing prevents late peer and queued chunks from creating a successful lesson',async t=>{
 const peerEntered=deferred<void>(),peerReply=deferred<Response>(),failReply=deferred<Response>();let count=0;
 const f=await fixture(t,{},(async()=>{count++;if(count===1){peerEntered.resolve();return peerReply.promise;}return failReply.promise;}) as typeof fetch,3);
 const prepare=f.service.prepare(videoId),rejection=assert.rejects(prepare,/503/);await peerEntered.promise;
 failReply.resolve(new Response('synthetic upstream detail',{status:503}));await rejection;
 const before=f.jobs.length;peerReply.resolve(openAIResult());await new Promise<void>(resolve=>setTimeout(resolve,20));
 assert.equal(count,2);assert.equal(f.jobs.length,before);assert.equal(f.jobs.at(-1)?.status,'error');assert.equal(f.partials.length,0);assert.ok(!f.jobs.some(j=>j.status==='complete'));
});

test('QA03 cancelling the first batch retains the private draft and prevents late publication',async t=>{
 const dir=await mkdtemp(path.join(tmpdir(),'tingju-qa03-progress-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const rows:Caption[]=[{id:'synthetic',text:'Test sentence.',start:0,end:1,translation:'',source:'automatic'}];
 const partials:Caption[][]=[],checkpoints:Caption[][]=[],jobs:CaptionJob[]=[],entered=deferred<void>(),reply=deferred<string[]>();
 const service=new CaptionService({workDir:dir,getSettings:()=>defaults,getTracks:async()=>{throw Error('must resume locally');},onJob:j=>jobs.push(j),onPartial:(_id,c)=>partials.push(c),onCheckpoint:(_id,c)=>checkpoints.push(c),translate:async()=>'',translateBatch:async()=>{entered.resolve();return reply.promise;}});
 const prepare=service.prepare(videoId,false,rows),rejection=assert.rejects(prepare,/取消/);await entered.promise;
 assert.equal(partials.length,0);const count=checkpoints.length;assert.ok(count>0);service.cancel();reply.resolve(['不得落盘的迟到译文']);await rejection;
 assert.equal(partials.length,0);assert.equal(checkpoints.length,count);assert.equal(checkpoints.at(-1)![0].translation,'');assert.equal(jobs.at(-1)?.status,'cancelled');assert.ok(!jobs.some(j=>j.status==='complete'));
});

test('QA03 Gemini rejects invalid remote configuration before any credential can leave',async()=>{
 let calls=0;
 for(const base of ['http://remote.example.test','https://user:password@example.test','https://example.test/?key=bad','https://example.test/#bad','file:///tmp/model']){
  await assert.rejects(transcribeGemini({baseUrl:base,apiKey:defaults.transcriptionApiKey!,model:'gemini-2.5-flash',audio:new Uint8Array([1]),duration:1,fetchImpl:(async()=>{calls++;return geminiResult();}) as typeof fetch}));
 }
 assert.equal(calls,0);
});
