import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {AIService} from '../src/main/ai';
import {CaptionService} from '../src/main/captions';
import {transcribeGemini} from '../src/main/online-asr';
import type {AppSettings,CaptionJob} from '../src/shared/types';

// Only synthetic credentials and audio; no socket or real user data is used.
const marker='synthetic-sensitive-transport-detail';
const settings:AppSettings={apiBaseUrl:'https://model.example.test/v1',apiKey:marker,chatModel:'fixture',transcriptionProvider:'api',transcriptionProtocol:'openai',transcriptionModel:'fixture',transcriptionBaseUrl:'https://asr.example.test/v1',transcriptionApiKey:marker,whisperModel:'tiny.en',ytDlpPath:'',ffmpegPath:'',whisperPath:'',proxyUrl:''};
function failedBodyResponse(){
 return new Response(new ReadableStream({start(controller){controller.error(new Error(marker));}}),{status:401});
}
function sanitizedAuthenticationError(error:unknown){
 assert.ok(error instanceof Error);
 assert.equal(error.message.includes(marker),false,'Body disposal must not expose transport internals');
 assert.match(error.message,/验证失败/);
 return true;
}

test('AI HTTP error stays sanitized when discarding an errored response body',async t=>{
 const previous=globalThis.fetch;
 globalThis.fetch=(async()=>failedBodyResponse()) as typeof fetch;
 t.after(()=>{globalThis.fetch=previous;});
 await assert.rejects(new AIService(()=>settings).translate('Explicit fixture.'),sanitizedAuthenticationError);
});

test('Gemini HTTP error stays sanitized when discarding an errored response body',async()=>{
 await assert.rejects(transcribeGemini({baseUrl:settings.transcriptionBaseUrl!,apiKey:marker,model:'fixture',audio:new Uint8Array([1,2,3]),duration:1,fetchImpl:(async()=>failedBodyResponse()) as typeof fetch}),sanitizedAuthenticationError);
});

test('OpenAI ASR HTTP error stays sanitized in the rejection and job event when body disposal fails',async t=>{
 const dir=await mkdtemp(path.join(tmpdir(),'tingju-disposal-redaction-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const jobs:CaptionJob[]=[];
 const service=new CaptionService({workDir:dir,getSettings:()=>settings,getTracks:async()=>[],onJob:job=>jobs.push(job),translate:async()=> 'synthetic translation',fetchImpl:(async()=>failedBodyResponse()) as typeof fetch});
 const internal=service as any;
 internal.downloadCaptions=async()=>[];
 internal.run=async(_command:string,args:string[],_run:unknown,onLine:(line:string)=>void)=>{
  const wave=Buffer.alloc(32044);wave.write('RIFF');wave.writeUInt32LE(wave.length-8,4);wave.write('WAVEfmt ',8);wave.writeUInt32LE(16,16);wave.writeUInt16LE(1,20);wave.writeUInt16LE(1,22);wave.writeUInt32LE(16000,24);wave.writeUInt32LE(32000,28);wave.writeUInt16LE(2,32);wave.writeUInt16LE(16,34);wave.write('data',36);wave.writeUInt32LE(32000,40);
  await writeFile(path.join(path.dirname(args.at(-1)!),'chunk-0000.wav'),wave);onLine('chunk-0000.wav');return '';
 };
 internal.transcribe=async(_id:string,output:string,run:unknown)=>internal.transcribeAPI('synthetic-audio',output,'synthetic-ffmpeg',run);
 await assert.rejects(service.prepare('fixture6745'),sanitizedAuthenticationError);
 assert.equal(jobs.at(-1)?.status,'error');
 assert.match(jobs.at(-1)?.error||'',/验证失败/);
 assert.equal(JSON.stringify(jobs).includes(marker),false);
 assert.equal(jobs.some(job=>job.status==='complete'),false);
});
