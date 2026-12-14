import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,readFile,chmod} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {CaptionService} from '../src/main/captions';
import type {AppSettings,Caption} from '../src/shared/types';

const settings:AppSettings={apiBaseUrl:'',apiKey:'',chatModel:'',transcriptionModel:'whisper-1',transcriptionProvider:'local',whisperModel:'tiny.en',ytDlpPath:'',ffmpegPath:'',whisperPath:'',proxyUrl:''};
const videoId='fixture6745';
const track={baseUrl:`https://www.youtube.com/api/timedtext?v=${videoId}&lang=en`,languageCode:'en'};
const rows=(n:number):Caption[]=>Array.from({length:n},(_,i)=>({id:`sentence-${i}`,start:i*3,end:i*3+2,text:`Sentence ${i}.`,translation:'',source:'automatic'}));
async function directory(t:test.TestContext){const dir=await mkdtemp(path.join(os.tmpdir(),'tingju-performance-'));t.after(()=>rm(dir,{recursive:true,force:true}));return dir;}

test('one extraction keeps original English ahead of another language variant of automatic English',async t=>{
 const dir=await directory(t),tool=path.join(dir,'downloader'),calls=path.join(dir,'calls');
 const script=`#!${process.execPath}\nconst fs=require('node:fs');const a=process.argv.slice(2);fs.appendFileSync(${JSON.stringify(calls)},'called\\n');console.log('TJ_MANUAL:en-US');console.log('TJ_AUTO:en');console.log('TJ_ID:${videoId}');console.log('TJ_REQUESTED:'+JSON.stringify({'en-US':{url:'https://www.youtube.com/api/timedtext?v=${videoId}&lang=en-US',ext:'vtt'},en:{url:'https://www.youtube.com/api/timedtext?v=${videoId}&lang=en',ext:'vtt'}}));const p=a[a.indexOf('-o')+1];fs.writeFileSync(p+'.en.vtt','WEBVTT\\n\\n00:00:01.000 --> 00:00:02.000\\nAutomatic text.');fs.writeFileSync(p+'.en-US.vtt','WEBVTT\\n\\n00:00:01.000 --> 00:00:02.000\\nOriginal text.');process.exit(9);\n`;
 await writeFile(tool,script);await chmod(tool,0o755);
 const service=new CaptionService({workDir:dir,getSettings:()=>({...settings,ytDlpPath:tool}),getTracks:async()=>[],onJob:()=>{},translate:async()=> '测试'});
 const result=await service.prepare(videoId);assert.equal(result[0].text,'Original text.');assert.equal(result[0].source,'youtube');
 assert.equal((await readFile(calls,'utf8')).trim().split('\n').length,1);
});

test('a captionless video performs one subtitle extraction before requesting audio',async t=>{
 const dir=await directory(t),tool=path.join(dir,'downloader'),calls=path.join(dir,'calls.jsonl');
 const script=`#!${process.execPath}\nconst fs=require('node:fs');const a=process.argv.slice(2);fs.appendFileSync(${JSON.stringify(calls)},JSON.stringify(a)+'\\n');if(a.includes('--skip-download')){console.log('TJ_MANUAL:NA');console.log('TJ_AUTO:NA');console.log('TJ_ID:${videoId}');process.exit(0)}process.exit(17);\n`;
 await writeFile(tool,script);await chmod(tool,0o755);
 const service=new CaptionService({workDir:dir,getSettings:()=>({...settings,ytDlpPath:tool,ffmpegPath:'/usr/bin/true',whisperPath:'/usr/bin/true',whisperModel:path.join(dir,'fixture-model')}),getTracks:async()=>[],onJob:()=>{},translate:async()=> '不应调用'});
 await assert.rejects(service.prepare(videoId),/音频处理流程中断.*下载音频/);
 const requests=(await readFile(calls,'utf8')).trim().split('\n').map(line=>JSON.parse(line));
 assert.equal(requests.length,2);assert.equal(requests.filter(args=>args.includes('--skip-download')).length,1);assert.ok(requests[1].includes('bestaudio/best'));
});

test('whole bilingual windows publish after translation and callback mutations cannot change the job',async t=>{
 const dir=await directory(t);const published:Caption[][]=[];
 const service=new CaptionService({workDir:dir,getSettings:()=>settings,getTracks:async()=>[track],fetchText:async()=> 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nOriginal sentence.',onJob:()=>{},
  onPartial:(id,caps)=>{assert.equal(id,videoId);published.push(structuredClone(caps));caps[0].text='Callback mutation';},
  translate:async()=> 'unused',translateBatch:async texts=>{assert.equal(published.length,0);assert.deepEqual(texts,['Original sentence.']);return ['原句。'];}});
 const result=await service.prepare(videoId);assert.equal(result[0].text,'Original sentence.');assert.equal(result[0].translation,'原句。');assert.equal(published.length,1);assert.equal(published[0][0].translation,'原句。');
});

test('a failed later translation batch resumes from a private draft without re-fetching or re-translating completed rows',async t=>{
 const dir=await directory(t),source=rows(13);let saved:Caption[]=[],calls=0,tracks=0;
 const first=new CaptionService({workDir:dir,getSettings:()=>settings,getTracks:async()=>{tracks++;throw new Error('must not retrieve media');},onJob:()=>{},onCheckpoint:(_id,c)=>saved=c,translate:async()=> 'unused',translateBatch:async text=>{if(++calls===2)throw new Error('later batch failed');return text.map(()=> '已翻译');}});
 await assert.rejects(first.prepare(videoId,false,source),/later batch/);
 assert.equal(saved.filter(c=>c.translation).length,12);assert.ok(source.every(c=>!c.translation));
 const pending:string[][]=[];
 const retry=new CaptionService({workDir:dir,getSettings:()=>settings,getTracks:async()=>{tracks++;throw new Error('must not retrieve media');},onJob:()=>{},translate:async()=> 'unused',translateBatch:async text=>{pending.push(text);return ['最后一句'];}});
 const result=await retry.prepare(videoId,false,saved);
 assert.equal(tracks,0);assert.deepEqual(pending,[['Sentence 12.']]);assert.equal(result[0].translation,'已翻译');assert.equal(result[12].translation,'最后一句');
});

test('resume preserves manual stale translations and force regeneration ignores the seed',async t=>{
 const dir=await directory(t),source=rows(3);source[0].translation='已完成';source[1].translationStale=true;let requested:string[][]=[];
 const service=new CaptionService({workDir:dir,getSettings:()=>settings,getTracks:async()=>[track],fetchText:async()=> 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nFresh audio text.',onJob:()=>{},translate:async()=> 'unused',translateBatch:async text=>{requested.push(text);return text.map(()=> '新译文');}});
 const result=await service.prepare(videoId,false,source);
 assert.deepEqual(requested,[['Sentence 2.']]);assert.equal(result[0].translation,'已完成');assert.equal(result[1].translation,'');assert.equal(result[1].translationStale,true);
 requested=[];const fresh=await service.prepare(videoId,true,source);assert.deepEqual(requested,[['Fresh audio text.']]);assert.equal(fresh.length,1);
});
