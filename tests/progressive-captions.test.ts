import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import {mkdtemp,mkdir,rm,writeFile,chmod} from 'node:fs/promises';
import path from 'node:path';
import {CaptionService,type CaptionServiceOptions} from '../src/main/captions';
import {captionWindows,preparedUntil} from '../src/main/caption-windows';
import type {AppSettings,Caption,CaptionJob} from '../src/shared/types';

// Synthetic source/tool/model fixtures. Local HTTP requests exercise transport;
// these tests do not claim real platform extraction or recognition accuracy.
const videoId='abcdefghijk';
const settings:AppSettings={apiBaseUrl:'https://translation.example.test/v1',apiKey:'translation-fixture',chatModel:'fixture',transcriptionProvider:'api',transcriptionProtocol:'openai',transcriptionBaseUrl:'https://speech.example.test/v1',transcriptionApiKey:'speech-fixture',transcriptionModel:'whisper-1',whisperModel:'tiny.en',ytDlpPath:'',ffmpegPath:'',whisperPath:'',proxyUrl:''};
const row=(id:string,start:number,end:number,text:string,translation=''):Caption=>({id,start,end,text,translation,source:'youtube'});
const sourceRows=[row('first',0,178,'A complete opening.'),row('crossing',178,184,'The crossing sentence finishes here.'),row('later',184,361,'The next complete sentence.')];
function deferred<T>(){let resolve!:(value:T)=>void;const promise=new Promise<T>(yes=>{resolve=yes;});return{promise,resolve};}
async function directory(t:test.TestContext){await mkdir(path.resolve('work'),{recursive:true});const dir=await mkdtemp(path.resolve('work/progressive-fixture-'));t.after(()=>rm(dir,{recursive:true,force:true}));return dir;}
function options(dir:string,rows=sourceRows,patch:Partial<CaptionServiceOptions>={}):CaptionServiceOptions {
 const payload=JSON.stringify({events:rows.map(c=>({tStartMs:c.start*1000,dDurationMs:(c.end-c.start)*1000,segs:[{utf8:c.text}]}))});
 return{workDir:path.join(dir,'jobs'),mediaDir:path.join(dir,'no-media'),getSettings:()=>settings,getTracks:async()=>[{baseUrl:`https://www.youtube.com/api/timedtext?v=${videoId}&lang=en`,languageCode:'en',format:'json3'}],fetchText:async()=>payload,onJob:()=>{},translate:async text=>'测试译文：'+text,organize:async captions=>captions,...patch};
}
async function server(t:test.TestContext,handler:(req:IncomingMessage,res:ServerResponse,body:string)=>void){
 const instance=createServer((req,res)=>{let body='';req.on('data',chunk=>body+=chunk);req.on('end',()=>handler(req,res,body));});
 await new Promise<void>(resolve=>instance.listen(0,'127.0.0.1',resolve));
 t.after(()=>{instance.closeAllConnections();return new Promise<void>(resolve=>instance.close(()=>resolve()));});
 const address=instance.address();assert.ok(address&&typeof address!=='string');return `http://127.0.0.1:${address.port}`;
}

test('three-minute windows include the entire sentence crossing the boundary and Japanese punctuation',()=>{
 const windows=captionWindows(sourceRows);assert.deepEqual(windows.map(w=>w.map(c=>c.id)),[['first','crossing'],['later']]);assert.equal(windows[0].at(-1)?.end,184);
 const japanese=[row('ja-a',0,179,'まだ話しています'),row('ja-b',179,192,'ここで終わります。'),row('ja-c',192,362,'次の話です。')];
 assert.deepEqual(captionWindows(japanese).map(w=>w.map(c=>c.id)),[['ja-a','ja-b'],['ja-c']]);
 assert.equal(preparedUntil([{...sourceRows[0],translation:'完成'},sourceRows[1],{...sourceRows[2],translation:'先完成的后段'}]),178);
});

test('every target is 180 seconds from the previous ending and guarded punctuation does not cut',()=>{
 const rows=[
  row('a',0,180,'She earned her Ph.D.'),row('b',180,184,'The numbered item 1.2.'),row('c',184,189,'A thought ...'),
  row('d',189,192,'The sentence completes.'),row('e',192,368,'This punctuation is too early.'),row('f',368,375,'「ここで終わります。」'),
  row('g',375,541,'Another short sentence.'),row('h',541,555,'Here is the third end!'),row('tail',555,557,'Last fragment')
 ];
 assert.deepEqual(captionWindows(rows).map(items=>items.at(-1)?.end),[192,375,555,557]);
 assert.deepEqual(captionWindows(rows).flat(),rows);
});

test('organized resume checkpoints each window once before translation and retains it when later translation fails',async t=>{
 const dir=await directory(t);
 const source=[row('first',0,184,'The first window ends here.'),row('second',184,370,'The next window ends here.')];
 const checkpoints:{until:number;translations:string[]}[]=[];
 const published:{until:number;translations:string[]}[]=[];
 const record=(until:number,rows:Caption[])=>({until,translations:rows.map(c=>c.translation)});
 const service=new CaptionService(options(dir,source,{
  organize:undefined,
  onCheckpoint:(_id,rows,_complete,until)=>checkpoints.push(record(until,rows)),
  onPartial:(_id,rows,_complete,until)=>published.push(record(until,rows)),
  translate:async text=>{
   if(text===source[1].text)throw Error('translation HTTP 503 fixture');
   assert.deepEqual(checkpoints,[{until:0,translations:['','']}]);
   assert.deepEqual(published,[]);
   return '首批已翻译';
  }
 }));
 await assert.rejects(service.prepare(videoId,false,source.map(c=>({...c,sentenceVersion:1}))),/HTTP 503/);
 assert.deepEqual(published,[{until:184,translations:['首批已翻译']}]);
 assert.deepEqual(checkpoints.map(c=>c.until),[0,184,184]);
 assert.deepEqual(checkpoints.at(-1),{until:184,translations:['首批已翻译','']});
});

test('unpunctuated streaming ASR waits for an actual pause and then publishes a bilingual window before the remaining source arrives',async t=>{
 const dir=await directory(t),published=deferred<void>(),release=deferred<void>(),organized:number[][]=[],partials:Caption[][]=[];
 const raw=[row('a',0,175,'first synthetic unpunctuated cue'),row('b',175,190,'continuing the sentence'),row('c',190,201,'semantic lookahead'),row('d',203,210,'second window opening'),row('e',210,383,'second window ends.'),row('f',365,540,'third window ends.')];
 const service=new CaptionService(options(dir,[],{getTracks:async()=>[],organize:async rows=>{organized.push(rows.map(c=>c.end));return rows.map(c=>({...c,sentenceVersion:1 as const}));},onPartial:(_id,rows)=>{partials.push(structuredClone(rows));if(preparedUntil(rows)===201)published.resolve();}}));
 (service as any).downloadCaptions=async()=>[];
 (service as any).transcribe=async(_id:string,_dir:string,_run:unknown,accept:(rows:Caption[])=>Promise<void>)=>{
  await accept(raw.slice(0,3));assert.equal(partials.length,0);await accept(raw.slice(3,4));await release.promise;await accept(raw.slice(4));return raw;
 };
 const preparing=service.prepare(videoId);void preparing.catch(()=>{});
 try{
  await Promise.race([published.promise,new Promise((_,reject)=>{setTimeout(()=>reject(Error('First bilingual window was blocked on the remaining ASR source')),1500);})]);
  assert.equal(partials.at(-1)?.length,3);assert.equal(preparedUntil(partials.at(-1)!),201);
 }finally{release.resolve();}
 const result=await preparing;assert.deepEqual(organized,[[175,190,201],[210,383],[540]]);assert.equal(result.length,6);assert.ok(result.every(c=>c.translation));
});

test('the first complete bilingual window is published before organizing the next window',async t=>{
 const dir=await directory(t),events:string[]=[],partials:Caption[][]=[];
 const service=new CaptionService(options(dir,sourceRows,{
  organize:async rows=>{events.push('organize:'+rows[0].start);return rows;},
  translateBatch:async texts=>texts.map(text=>'中文：'+text),
  onPartial:(_id,rows)=>{partials.push(structuredClone(rows));if(preparedUntil(rows)>=184)events.push('first-bilingual');}
 }));
 const result=await service.prepare(videoId);
 assert.equal(result.length,3);assert.ok(result.every(c=>c.translation));
 assert.ok(events.indexOf('first-bilingual')>=0);assert.ok(events.indexOf('first-bilingual')<events.indexOf('organize:184'),JSON.stringify(events));
 assert.deepEqual(partials.map(rows=>rows.length),[2,3]);
 assert.ok(partials.every(rows=>rows.every(c=>c.translation.trim()&&!c.pendingOrganization)));
 assert.deepEqual(partials[1].slice(0,2),partials[0]);
});

test('a real later translation HTTP 503 preserves the previously published bilingual prefix',async t=>{
 const dir=await directory(t),partials:Caption[][]=[],jobs:CaptionJob[]=[];let request=0;
 const url=await server(t,(_req,res)=>{request++;res.writeHead(request===1?200:503,{'content-type':'application/json'});res.end(request===1?JSON.stringify(['第一段中文','跨界完整句中文']):'private fixture provider body');});
 const service=new CaptionService(options(dir,sourceRows,{onJob:job=>jobs.push(job),onPartial:(_id,rows)=>partials.push(structuredClone(rows)),translateBatch:async()=>{const response=await fetch(url);if(!response.ok)throw Error('Translation HTTP '+response.status);return response.json();}}));
 await assert.rejects(service.prepare(videoId),/HTTP 503/);
 assert.equal(preparedUntil(partials.at(-1)!),184);assert.equal(partials.at(-1)![0].translation,'第一段中文');assert.equal(partials.at(-1)![1].translation,'跨界完整句中文');assert.equal(partials.at(-1)!.length,2);
 assert.equal(jobs.at(-1)?.status,'error');assert.ok(!jobs.some(job=>job.status==='complete'));
});

test('cancellation while organizing a later window prevents late publication and completion',async t=>{
 const dir=await directory(t),started=deferred<void>(),later=deferred<Caption[]>(),partials:Caption[][]=[],jobs:CaptionJob[]=[];
 const service=new CaptionService(options(dir,sourceRows,{onPartial:(_id,rows)=>partials.push(structuredClone(rows)),onJob:job=>jobs.push(job),organize:async rows=>{if(rows[0].start>=184){started.resolve();return later.promise;}return rows;}}));
 const preparing=service.prepare(videoId);await started.promise;const count=partials.length;service.cancel(videoId);later.resolve([sourceRows[2]]);
 await assert.rejects(preparing,error=>error instanceof Error&&error.name==='AbortError');assert.equal(partials.length,count);assert.equal(preparedUntil(partials.at(-1)!),184);assert.equal(jobs.at(-1)?.status,'cancelled');
});

test('resuming an incomplete source reacquires the full source and retains completed Chinese',async t=>{
 const dir=await directory(t);let reads=0;const previous=[{...sourceRows[0],translation:'用户已看到的中文'}];
 const opts=options(dir,sourceRows);const getTracks=opts.getTracks;
 const service=new CaptionService({...opts,getTracks:async(...args)=>{reads++;return getTracks(...args);}});
 const result=await service.prepare(videoId,false,previous,false);
 assert.equal(reads,1);assert.equal(result.length,3);assert.equal(result[0].translation,'用户已看到的中文');assert.equal(result.at(-1)?.end,361);
});

test('complete-source continuation does not reacquire or reorganize already saved sentences',async t=>{
 const dir=await directory(t);const previous=[{...sourceRows[0],translation:'已完成的中文'}];
 const service=new CaptionService(options(dir,sourceRows,{getTracks:async()=>{throw Error('Complete source must not be reacquired');},organize:async()=>{throw Error('Saved segmentation must stay fixed');}}));
 assert.deepEqual(await service.prepare(videoId,false,previous,true),previous);
});

test('Japanese original text is retained when continuing a Tencent lesson',async t=>{
 const dir=await directory(t),original=[{...row('ja',0,184,'日本語の原文をそのまま残します。'),source:'tencent' as const}];const seen:string[]=[];
 const service=new CaptionService(options(dir,original,{translate:async text=>{seen.push(text);return '保留日语原文，同时显示中文。';}}));
 const result=await service.prepare('tencent:x1234567890',false,original,true);
 assert.deepEqual(seen,[original[0].text]);assert.equal(result[0].text,original[0].text);assert.equal(result[0].source,'tencent');assert.equal(result[0].translation,'保留日语原文，同时显示中文。');
});

test('ordered online ASR callbacks publish the first chunk while a later HTTP chunk is delayed',{timeout:10000},async t=>{
 const dir=await directory(t),ffmpeg=path.join(dir,'ffmpeg-fixture');
 const script=`#!${process.execPath}\nconst fs=require('node:fs'),path=require('node:path');const dir=path.dirname(process.argv.at(-1));for(let i=0;i<3;i++){const b=Buffer.alloc(32044);b.write('RIFF');b.writeUInt32LE(32036,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(16000,24);b.writeUInt32LE(32000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(32000,40);const file='chunk-'+String(i).padStart(4,'0')+'.wav';fs.writeFileSync(path.join(dir,file),b);console.log(file)}\n`;
 await writeFile(ffmpeg,script);await chmod(ffmpeg,0o755);
 const first=deferred<void>(),second=deferred<void>(),third=deferred<void>(),releaseFirst=deferred<void>(),callbacks:number[]=[],responses=new Map<number,ServerResponse>();
 const answer=(index:number)=>{responses.get(index)!.writeHead(200,{'content-type':'application/json'});responses.get(index)!.end(JSON.stringify({segments:[{start:.1,end:.9,text:'Chunk '+index+'.'}]}));};
 const url=await server(t,(_req,res,body)=>{const index=Number(/filename="chunk-(\d+)\.wav"/.exec(body)![1]);responses.set(index,res);if(index===1)second.resolve();if(index===0)answer(0);if(index===2){answer(2);third.resolve();}});
 await mkdir(path.join(dir,'jobs'),{recursive:true});
 const service=new CaptionService(options(dir,[],{getSettings:()=>({...settings,transcriptionBaseUrl:url})}));
 const run={job:{id:'synthetic-run',videoId,status:'running',stage:'test'},controller:new AbortController(),children:new Set()};
 const preparing=(service as any).transcribeAPI('synthetic-audio',dir,ffmpeg,run,async(rows:Caption[])=>{const index=Number(/Chunk (\d+)/.exec(rows[0].text)![1]);callbacks.push(index);if(index===0){first.resolve();await releaseFirst.promise;}}) as Promise<Caption[]>;
 void preparing.catch(()=>{});
 await Promise.all([first.promise,second.promise]);assert.deepEqual(callbacks,[0]);assert.ok(responses.has(1),'a later request is in flight while first is published');releaseFirst.resolve();await third.promise;assert.deepEqual(callbacks,[0],'chunk two cannot publish ahead of delayed chunk one');answer(1);
 const result=await preparing;assert.deepEqual(callbacks,[0,1,2]);assert.deepEqual(result.map(c=>c.start),[.1,1.1,2.1]);
});

test('resumed raw future windows are organized while published semantic sentences keep their identity',async t=>{
 const dir=await directory(t),first={...sourceRows[0],sentenceVersion:1 as const,translation:'已发布中文'},future={...sourceRows[2],pendingOrganization:true};const organized:string[][]=[];
 const service=new CaptionService(options(dir,sourceRows,{organize:async rows=>{organized.push(rows.map(c=>c.id));return rows.map(c=>({...c,sentenceVersion:1 as const}));}}));
 const result=await service.prepare(videoId,false,[first,future],true);
 assert.deepEqual(organized,[[future.id]]);assert.equal(result[0].id,first.id);assert.equal(result[0].translation,first.translation);assert.ok(result.every(c=>!c.pendingOrganization&&!!c.translation));
});

test('reacquired raw cues recover prior Chinese after semantic regrouping without an untranslated publication',async t=>{
 const dir=await directory(t),raw=[row('a',0,50,'A first'),row('b',60,184,'opening sentence.'),row('later',184,362,'Later.')];
 const previous=[{...row('previous-semantic-id',0,184,'A first opening sentence.','已发布的完整句中文'),sentenceVersion:1 as const}];
 const partials:Caption[][]=[];let translatedFirst=false;
 const service=new CaptionService(options(dir,raw,{onPartial:(_id,rows)=>partials.push(structuredClone(rows)),organize:async rows=>rows[0].start===0?[{...rows[0],id:'new-semantic-id',words:rows.flatMap(c=>c.words!),text:rows.map(c=>c.text).join(' '),end:rows.at(-1)!.end,sentenceVersion:1}]:rows,translate:async text=>{if(text==='A first opening sentence.')translatedFirst=true;return '后段中文';}}));
 const result=await service.prepare(videoId,false,previous,false);
 assert.equal(translatedFirst,false);assert.equal(result[0].translation,previous[0].translation);
 assert.ok(partials.length>0);assert.ok(partials.every(rows=>rows[0].translation===previous[0].translation),'previously published Chinese never disappears while retrying the source');
});

test('local streaming translation HTTP 503 remains an error and does not become user cancellation',{timeout:10000},async t=>{
 const dir=await directory(t),downloader=path.join(dir,'downloader-fixture'),worker=path.join(dir,'worker-fixture.py'),jobs:CaptionJob[]=[];
 await writeFile(downloader,`#!${process.execPath}\nconst fs=require('node:fs'),a=process.argv.slice(2);fs.writeFileSync(a[a.indexOf('-o')+1].replace('%(ext)s','wav'),'explicit synthetic audio fixture');\n`);await chmod(downloader,0o755);
 await writeFile(worker,"import json,time\nprint(json.dumps({'stage':'transcribe','progress':0.5,'segment':{'start':0,'end':180,'text':'A complete synthetic sentence.'}}),flush=True)\nprint(json.dumps({'stage':'transcribe','progress':0.6,'segment':{'start':181,'end':196,'text':'Next sentence for lookahead.'}}),flush=True)\ntime.sleep(5)\n");
 const service=new CaptionService(options(dir,[],{getSettings:()=>({...settings,transcriptionProvider:'local'}),getTracks:async()=>[],onJob:job=>jobs.push(job),translate:async()=>{throw Error('Translation HTTP 503');}}));
 (service as any).downloadCaptions=async()=>[];
 (service as any).tools=async()=>({ytDlp:downloader,whisper:undefined,ffmpeg:undefined,manifest:{python:'/usr/bin/python3',worker,modelDir:dir,defaultModel:'tiny.en'}});
 await assert.rejects(service.prepare(videoId),/HTTP 503/);assert.equal(jobs.at(-1)?.status,'error');assert.ok(!jobs.some(job=>job.status==='cancelled'));
});

test('an overlong automatic word end is treated as estimated without dropping text or timing',async t=>{
 const dir=await directory(t);
 const long:Caption={...row('long',179,207,'私は疲れています'),source:'automatic',pendingOrganization:true,
  words:[{text:'私は疲れています',start:179,end:207}]};
 const service=new CaptionService(options(dir,[],{
  organize:async captions=>{
   const word=captions[0].words![0];
   assert.equal(word.endEstimated,true);
   assert.equal(word.start,179);assert.equal(word.end,207);
   return captions;
  },
 }));
 const result=await service.prepare(videoId,false,[long],true);
 assert.equal(result[0].text,long.text);assert.equal(result[0].start,179);assert.equal(result[0].end,207);
 assert.ok(result[0].translation);assert.equal(long.words![0].endEstimated,undefined);
});
