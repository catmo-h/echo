import test from 'node:test';
import assert from 'node:assert/strict';
import {chmod,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {CaptionService,type CaptionServiceOptions} from '../src/main/captions';
import type {AppSettings,CaptionJob} from '../src/shared/types';

// All downloader output, audio bytes and provider replies below are synthetic.
// No account, platform, model service or installed application is contacted.
const videoId='fixture6745';
const settings:AppSettings={apiBaseUrl:'https://translation.example.test/v1',apiKey:'fixture-translation',chatModel:'fixture',transcriptionProvider:'api',transcriptionProtocol:'openai',transcriptionBaseUrl:'https://speech.example.test/v1',transcriptionApiKey:'fixture-speech',transcriptionModel:'whisper-1',whisperModel:'tiny.en',ytDlpPath:'',ffmpegPath:'',whisperPath:'',proxyUrl:''};
const captionURL=(language='en',extra='')=>`https://www.youtube.com/api/timedtext?v=${videoId}&lang=${language}${extra}`;
const captionJSON=(text:string)=>JSON.stringify({events:[{tStartMs:1000,dDurationMs:1000,segs:[{utf8:text}]}]});
type Evidence=Parameters<NonNullable<CaptionServiceOptions['onEvidence']>>[1];
async function directory(t:test.TestContext){const dir=await mkdtemp(path.join(tmpdir(),'tingju-source-'));t.after(()=>rm(dir,{recursive:true,force:true}));return dir;}
async function downloader(dir:string,metadata:Record<string,{url:string;ext:string}>,files:Record<string,string>,manual='NA',automatic='en-orig,en',exitCode=0){
 const tool=path.join(dir,'downloader'),calls=path.join(dir,'calls.jsonl');
 const code=`#!${process.execPath}\nconst fs=require('node:fs');const args=process.argv.slice(2);fs.appendFileSync(${JSON.stringify(calls)},JSON.stringify(args)+'\\n');if(!args.includes('--skip-download'))process.exit(42);console.log('TJ_MANUAL:'+${JSON.stringify(manual)});console.log('TJ_AUTO:'+${JSON.stringify(automatic)});console.log('TJ_ID:${videoId}');console.log('TJ_REQUESTED:'+${JSON.stringify(JSON.stringify(metadata))});const output=args[args.indexOf('-o')+1];for(const [suffix,content] of Object.entries(${JSON.stringify(files)}))fs.writeFileSync(output+suffix,content);process.exit(${exitCode});\n`;
 await writeFile(tool,code);await chmod(tool,0o755);return {tool,calls};
}
const options=(dir:string):CaptionServiceOptions=>({workDir:path.join(dir,'jobs'),mediaDir:path.join(dir,'absent'),getSettings:()=>settings,getTracks:async()=>[],onJob:()=>{},translate:async()=> '合成译文'});

test('original English survives a later translated-track download failure and provenance excludes signed URLs',async t=>{
 const dir=await directory(t),events:Evidence[]=[];
 const {tool,calls}=await downloader(dir,{'en-orig':{url:captionURL('en','&signature=synthetic-private-url'),ext:'json3'},en:{url:captionURL('uk','&tlang=en'),ext:'json3'}},{'.en-orig.json3':captionJSON('Original speech.'),'.en.json3':captionJSON('Translated speech.')},'NA','en-orig,en',9);
 const service=new CaptionService({...options(dir),getSettings:()=>({...settings,ytDlpPath:tool}),onEvidence:(_id,event)=>events.push(structuredClone(event))});
 const result=await service.prepare(videoId);
 assert.deepEqual(result.map(c=>c.text),['Original speech.']);assert.equal(result[0].source,'automatic');
 const requests=(await readFile(calls,'utf8')).trim().split('\n').map(line=>JSON.parse(line) as string[]);
 assert.equal(requests.length,1,'A good completed caption file must prevent audio fallback after a later 429/download failure');
 assert.equal(requests[0][requests[0].indexOf('--sub-langs')+1],'en-orig,en,en-US,en-GB');
 assert.ok(requests[0].includes('video:TJ_REQUESTED:%(requested_subtitles)j'));
 assert.equal((events[0].data as any).provenance.originalEnglish,true);
 assert.equal((events[0].data as any).provenance.sourceLanguage,'en');
 assert.ok(!JSON.stringify(events).includes('signature'));assert.ok(!JSON.stringify(events).includes('synthetic-private-url'));
});

test('verified human English captions take priority over original automatic captions',async t=>{
 const dir=await directory(t),{tool}=await downloader(dir,{'en-US':{url:captionURL('en-US'),ext:'vtt'},'en-orig':{url:captionURL(),ext:'json3'}},{'.en-US.vtt':'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHuman transcript.','.en-orig.json3':captionJSON('Automatic transcript.')},'en-US','en-orig');
 const result=await new CaptionService({...options(dir),getSettings:()=>({...settings,ytDlpPath:tool})}).prepare(videoId);
 assert.deepEqual(result.map(c=>[c.text,c.source]),[['Human transcript.','youtube']]);
});

test('one unavailable automatic track does not prevent a later original human track from downloading',async t=>{
 const dir=await directory(t),tool=path.join(dir,'downloader');
 // Mirrors yt-dlp's documented per-subtitle failure handling: without
 // ignore-errors an early 429 prevents the next requested language download.
 const selected={'en-orig':{url:captionURL(),ext:'json3'},'en-US':{url:captionURL('en-US'),ext:'json3'}};
 const script=`#!${process.execPath}\nconst fs=require('node:fs'),args=process.argv.slice(2);if(!args.includes('--skip-download'))process.exit(42);console.log('TJ_MANUAL:en-US');console.log('TJ_AUTO:en-orig');console.log('TJ_ID:${videoId}');console.log('TJ_REQUESTED:'+${JSON.stringify(JSON.stringify(selected))});if(!args.includes('--ignore-errors'))process.exit(9);fs.writeFileSync(args[args.indexOf('-o')+1]+'.en-US.json3',${JSON.stringify(captionJSON('Human speech after unavailable track.'))});\n`;
 await writeFile(tool,script);await chmod(tool,0o755);
 const result=await new CaptionService({...options(dir),getSettings:()=>({...settings,ytDlpPath:tool})}).prepare(videoId);
 assert.deepEqual(result.map(c=>[c.text,c.source]),[['Human speech after unavailable track.','youtube']]);
});

test('an English label cannot authorize translated, wrong-video, wrong-format or unidentified downloaded captions',async t=>{
 for(const mode of ['translated-manual','translated-automatic','empty-tlang','wrong-video','wrong-format','missing-language','missing-selected-track','foreign-host'] as const){
  const dir=await directory(t);let url=captionURL(),ext='json3';
  if(mode.startsWith('translated'))url=captionURL('uk','&tlang=en');
  if(mode==='empty-tlang')url=captionURL('en','&tlang=');
  if(mode==='wrong-video')url=url.replace(videoId,'M7lc1UVf-VE');
  if(mode==='wrong-format')ext='vtt';
  if(mode==='missing-language')url=`https://www.youtube.com/api/timedtext?v=${videoId}`;
  if(mode==='foreign-host')url=url.replace('www.youtube.com','captions.example.test');
  const {tool}=await downloader(dir,mode==='missing-selected-track'?{}:{en:{url,ext}},{'.en.json3':captionJSON('Must not be accepted.')},mode==='translated-manual'?'en':'NA','en');
  let fallback=0,evidence=0;const service=new CaptionService({...options(dir),getSettings:()=>({...settings,ytDlpPath:tool}),onEvidence:()=>{evidence++;}});
  (service as any).transcribe=async()=>{fallback++;throw new Error('synthetic no acceptable caption track');};
  await assert.rejects(service.prepare(videoId),/no acceptable caption track/,mode);
  assert.equal(fallback,1,mode);assert.equal(evidence,0,mode);
 }
});

test('platform fetch ignores translated English tracks and keeps the original-language track',async t=>{
 const dir=await directory(t),requested:string[]=[];
 const service=new CaptionService({...options(dir),getTracks:async()=>[{baseUrl:captionURL('uk','&tlang=en'),languageCode:'en'},{baseUrl:captionURL(),languageCode:'en',kind:'asr'}],fetchText:async url=>{requested.push(url);return captionJSON('Original platform speech.');}});
 const result=await service.prepare(videoId);assert.equal(requested.length,1);assert.equal(new URL(requested[0]).searchParams.has('tlang'),false);assert.equal(result[0].text,'Original platform speech.');
});

test('source and parsed evidence failures stop platform and downloaded-caption routes without fallback or publication',async t=>{
 for(const route of ['platform','downloader'] as const)for(const failStage of ['source','parsed'] as const){
  const dir=await directory(t),jobs:CaptionJob[]=[];let fallback=0,published=0,translated=0;
  const {tool}=await downloader(dir,{'en-orig':{url:captionURL(),ext:'json3'}},{'.en-orig.json3':captionJSON('Synthetic source.')});
  const service=new CaptionService({...options(dir),getSettings:()=>({...settings,ytDlpPath:tool}),getTracks:async()=>route==='platform'?[{baseUrl:captionURL(),languageCode:'en'}]:[],fetchText:async()=>captionJSON('Synthetic source.'),onEvidence:(_id,event)=>{if(event.stage===failStage)throw Error('synthetic private disk diagnostic');},onJob:job=>jobs.push(job),onPartial:()=>{published++;},translate:async()=>{translated++;return '不应调用';}});
  (service as any).transcribe=async()=>{fallback++;throw Error('should not fall back');};
  await assert.rejects(service.prepare(videoId),error=>error instanceof Error&&error.name==='CaptionEvidenceError'&&/无法保留字幕来源记录/.test(error.message));
  assert.equal(fallback,0,route+failStage);assert.equal(published,0);assert.equal(translated,0);assert.equal(jobs.at(-1)?.status,'error');assert.ok(!JSON.stringify(jobs).includes('private disk'));
 }
});

test('cancellation between source retention and parsing cannot append a parsed result or publish captions',async t=>{
 const dir=await directory(t),events:string[]=[],jobs:CaptionJob[]=[];let published=0;
 const service=new CaptionService({...options(dir),getTracks:async()=>[{baseUrl:captionURL(),languageCode:'en'}],fetchText:async()=>captionJSON('Synthetic source.'),onEvidence:(_id,event)=>{events.push(event.stage);service.cancel();},onPartial:()=>{published++;},onJob:job=>jobs.push(job)});
 await assert.rejects(service.prepare(videoId),/取消/);assert.deepEqual(events,['source']);assert.equal(published,0);assert.equal(jobs.at(-1)?.status,'cancelled');
});

function syntheticWav(){const b=Buffer.alloc(32044);b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(16000,24);b.writeUInt32LE(32000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(32000,40);return b;}

test('local Whisper, online Whisper and Gemini ASR all stop when raw or parsed evidence cannot be retained',async t=>{
 for(const route of ['local','openai','gemini'] as const)for(const failStage of ['source','parsed'] as const){
  const dir=await directory(t),jobs:CaptionJob[]=[],observed:string[]=[];let published=0,translated=0,requests=0;
  const segments=[{start:.1,end:.8,text:'Synthetic speech.'}];
  const service=new CaptionService({...options(dir),getSettings:()=>({...settings,transcriptionProvider:route==='local'?'local':'api',transcriptionProtocol:route==='gemini'?'gemini':'openai',transcriptionModel:route==='gemini'?'gemini-2.5-flash':'whisper-1',whisperModel:path.join(dir,'synthetic-model')}),fetchImpl:(async()=>{requests++;return route==='gemini'?Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify({segments})}]}}]}):Response.json({segments});}) as typeof fetch,onEvidence:(_id,event)=>{observed.push(event.stage);if(event.stage===failStage)throw Error('synthetic private disk diagnostic');},onJob:job=>jobs.push(job),onPartial:()=>{published++;},translate:async()=>{translated++;return '不应调用';}});
  const internal=service as any;internal.downloadCaptions=async()=>[];
  internal.tools=async()=>({ytDlp:'synthetic-downloader',ffmpeg:'synthetic-ffmpeg',whisper:route==='local'?'synthetic-whisper':undefined});
  internal.pipeMedia=async(stages:{args:string[]}[],_run:unknown,onLine:(line:string)=>void)=>{
   await writeFile(stages.at(-1)!.args.at(-1)!.replace('%04d','0000'),syntheticWav());onLine('chunk-0000.wav');
  };
  internal.run=async(_command:string,args:string[])=>{
   await writeFile(args[args.indexOf('-of')+1]+'.json',JSON.stringify({segments}));return '';
  };
  await assert.rejects(service.prepare(videoId),error=>error instanceof Error&&error.name==='CaptionEvidenceError'&&/无法保留字幕来源记录/.test(error.message),route+failStage);
  assert.deepEqual(observed,failStage==='source'?['source']:['source','parsed']);
  assert.equal(requests,route==='local'?0:1);assert.equal(published,0);assert.equal(translated,0);assert.equal(jobs.at(-1)?.status,'error');assert.ok(!JSON.stringify(jobs).includes('private disk'));
 }
});

test('empty direct platform timedtext body skips writing empty evidence and falls through cleanly to downloader',async t=>{
 const dir=await directory(t),events:Evidence[]=[];
 const {tool}=await downloader(dir,{'en-orig':{url:captionURL('en'),ext:'json3'}},{'.en-orig.json3':captionJSON('Downloaded speech.')});
 const service=new CaptionService({
  ...options(dir),
  getSettings:()=>({...settings,ytDlpPath:tool}),
  getTracks:async()=>[{baseUrl:captionURL('en'),languageCode:'en',kind:'asr'}],
  fetchText:async()=>'   ',
  onEvidence:(_id,event)=>events.push(structuredClone(event))
 });
 const result=await service.prepare(videoId);
 assert.deepEqual(result.map(c=>c.text),['Downloaded speech.']);
 assert.equal(events.length,2,'Only the non-empty downloader track records source + parsed evidence');
 assert.equal((events[0].data as any).provenance.route,'yt-dlp');
});
