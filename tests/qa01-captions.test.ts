import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,chmod,readdir,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {CaptionService} from '../src/main/captions';
import type {AppSettings,CaptionJob,CaptionTrack} from '../src/shared/types';

const key='bilibili:BV59cc94a53c:p2';
const url='https://www.bilibili.com/video/BV59cc94a53c/?p=2';
const settings:AppSettings={apiBaseUrl:'',apiKey:'',chatModel:'',transcriptionModel:'whisper-1',transcriptionProvider:'local',whisperModel:'tiny.en',ytDlpPath:'',ffmpegPath:'',whisperPath:'',proxyUrl:''};
const track:CaptionTrack={provider:'bilibili',videoId:key,cid:'202',format:'bilibili-json',languageCode:'en',baseUrl:'https://i0.hdslb.com/bfs/subtitle/qa01.json'};
const metadata=()=>new Response(JSON.stringify({code:0,data:{bvid:'BV59cc94a53c',title:'QA fixture',pages:[{page:1,cid:101,part:'One',duration:10},{page:2,cid:202,part:'Two',duration:20}]}}));
async function fixture(t:test.TestContext){const root=await mkdtemp(path.join(os.tmpdir(),'tingju-qa01-'));t.after(()=>rm(root,{recursive:true,force:true}));return root;}
async function executable(file:string,script:string){await writeFile(file,`#!${process.execPath}\n${script}\n`);await chmod(file,0o755);}

test('QA01 selected Bilibili P2 completes the entire no-track ASR pipeline using explicit process fixtures',async t=>{
 const root=await fixture(t),workDir=path.join(root,'jobs'),calls=path.join(root,'calls.jsonl');
 const downloader=path.join(root,'downloader'),ffmpeg=path.join(root,'ffmpeg'),whisper=path.join(root,'whisper');
 await executable(downloader,`const fs=require('node:fs');const args=process.argv.slice(2);fs.appendFileSync(${JSON.stringify(calls)},JSON.stringify({tool:'downloader',args})+'\\n');if(!args.includes('--skip-download'))process.stdout.write('explicit synthetic audio');`);
 await executable(ffmpeg,`const fs=require('node:fs');const args=process.argv.slice(2);fs.appendFileSync(${JSON.stringify(calls)},JSON.stringify({tool:'ffmpeg',args})+'\\n');const size=160000,b=Buffer.alloc(44+size);b.write('RIFF');b.writeUInt32LE(36+size,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(16000,24);b.writeUInt32LE(32000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(size,40);fs.writeFileSync(args.at(-1).replace('%04d','0000'),b);process.stdin.resume();process.stdin.once('end',()=>console.log('chunk-0000.wav'));`);
 await executable(whisper,`const fs=require('node:fs');const args=process.argv.slice(2);fs.appendFileSync(${JSON.stringify(calls)},JSON.stringify({tool:'whisper',args})+'\\n');fs.writeFileSync(args[args.indexOf('-of')+1]+'.json',JSON.stringify({segments:[{start:2,end:3.5,text:'The second part.',uncertain:true}]}));`);
 const jobs:CaptionJob[]=[];let translations=0;
 const service=new CaptionService({workDir,mediaDir:path.join(root,'absent'),getSettings:()=>({...settings,ytDlpPath:downloader,ffmpegPath:ffmpeg,whisperPath:whisper,whisperModel:path.join(root,'fixture-model')}),getTracks:async()=>[],fetchImpl:async()=>metadata(),onJob:job=>jobs.push(job),translate:async text=>{translations++;assert.equal(text,'[听不清] The second part.');return '[听不清] 第二部分。';}});
 const rows=await service.prepare(key);assert.equal(rows.length,1);assert.equal(rows[0].source,'automatic');assert.equal(rows[0].start,2);assert.equal(rows[0].end,3.5);assert.equal(translations,1);
 const recorded=(await readFile(calls,'utf8')).trim().split('\n').map(line=>JSON.parse(line));
 const downloads=recorded.filter(c=>c.tool==='downloader');assert.equal(downloads.length,2);assert.equal(downloads.filter(c=>c.args.includes('--skip-download')).length,1);assert.equal(recorded.filter(c=>c.tool==='ffmpeg').length,1);assert.equal(recorded.filter(c=>c.tool==='whisper').length,1);
 for(const call of downloads){assert.equal(call.args.at(-1),url);assert.ok(call.args.includes('--no-playlist'));assert.ok(!call.args.includes('--cookies'));}
 assert.equal(jobs.at(-1)?.status,'complete');assert.equal(jobs.filter(job=>job.status==='complete').length,1);assert.ok(jobs.some(job=>job.stage.includes('未取得可用原文字幕')));
 assert.deepEqual(await readdir(workDir),[]);
});

test('QA01 beginning YouTube while Bilibili metadata is in flight cancels only the old job',async t=>{
 const root=await fixture(t),jobs:CaptionJob[]=[],translated:string[]=[];let started!:()=>void,oldMetadata=0;
 const ready=new Promise<void>(resolve=>started=resolve);
 const service=new CaptionService({workDir:root,getSettings:()=>settings,getTracks:async id=>{assert.equal(id,'fixture6745');return [{baseUrl:'https://www.youtube.com/api/timedtext?v=fixture6745',languageCode:'en'}];},fetchImpl:async(_input,init)=>new Promise<Response>((_resolve,reject)=>{init!.signal!.addEventListener('abort',()=>reject(init!.signal!.reason),{once:true});started();}),fetchText:async()=>JSON.stringify({events:[{tStartMs:1000,dDurationMs:1000,segs:[{utf8:'New video.'}]}]}),onMetadata:()=>oldMetadata++,onJob:job=>jobs.push(job),translate:async text=>{translated.push(text);return '新视频。';}});
 const old=service.prepare(key);const rejected=assert.rejects(old,(error:any)=>error.name==='AbortError');await ready;
 const current=await service.prepare('fixture6745');await rejected;
 assert.equal(current[0].source,'youtube');assert.deepEqual(translated,['New video.']);assert.equal(oldMetadata,0);
 assert.equal(jobs.filter(job=>job.videoId===key).at(-1)?.status,'cancelled');assert.equal(jobs.filter(job=>job.videoId==='fixture6745').at(-1)?.status,'complete');
 assert.deepEqual(await readdir(root),[]);
});

test('QA01 Bilibili captions wholly past the known part duration must not be published as seekable',async t=>{
 const root=await fixture(t),jobs:CaptionJob[]=[];let translated=0;
 const service=new CaptionService({workDir:root,mediaDir:path.join(root,'absent'),getSettings:()=>({...settings,ytDlpPath:path.join(root,'deliberately-missing-downloader')}),getTracks:async()=>[track],fetchImpl:async()=>metadata(),fetchText:async()=>JSON.stringify({body:[{from:100,to:105,content:'Beyond a twenty-second video.'}]}),onJob:job=>jobs.push(job),translate:async()=>{translated++;return '不应成为就绪字幕';}});
 await assert.rejects(service.prepare(key));
 assert.equal(translated,0);assert.equal(jobs.some(job=>job.status==='complete'),false);
});
