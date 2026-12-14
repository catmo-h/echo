import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import path from 'node:path';
import {CaptionService} from '../src/main/captions';
import type {AppSettings} from '../src/shared/types';
const python='/usr/bin/python3';
async function fixture(t:any){await mkdir('work',{recursive:true});const dir=await mkdtemp(path.resolve('work/media-pipe-fixture-'));t.after(()=>rm(dir,{recursive:true,force:true}));const job={job:{id:'synthetic-stream',videoId:'abcdefghijk'},controller:new AbortController(),children:new Set<any>()};const service=new CaptionService({workDir:dir,getSettings:()=>({proxyUrl:''} as AppSettings),getTracks:async()=>[],onJob:()=>{},translate:async()=>''}) as any;return {job,service};}
async function stopped(job:any){for(let i=0;i<100&&job.children.size;i++)await new Promise(r=>setTimeout(r,20));assert.equal(job.children.size,0,'pipeline left a media child running');}
// Synthetic bytes and processes; this verifies actual OS pipes/UTF-8/cancellation,
// never video access or recognition. Real codec and long-video checks are separate.
test('media pipeline streams bytes without a temporary media file and decodes split UTF-8 exactly',async t=>{
 const {job,service}=await fixture(t),lines:string[]=[];
 const consumer="import sys,json,time;data=sys.stdin.buffer.read();raw=(json.dumps({'bytes':len(data),'word':'こんにちは'},ensure_ascii=False)+'\\n').encode();[(sys.stdout.buffer.write(bytes([x])),sys.stdout.buffer.flush(),time.sleep(.001)) for x in raw]";
 await service.pipeMedia([{command:python,args:['-I','-c',"import sys;sys.stdout.buffer.write(b'x'*4194304)"]},{command:python,args:['-I','-c',consumer]}],job,(line:string)=>lines.push(line));
 assert.deepEqual(lines.map(line=>JSON.parse(line)),[{bytes:4194304,word:'こんにちは'}]);await stopped(job);
});
for(const spooled of [false,true])test(`cancelling a ${spooled?'spooled':'direct'} media job terminates its producer and consumer`,async t=>{
 const {job,service}=await fixture(t);
 const spool=spooled?path.join(service.options.workDir,'audio.spool'):undefined;
 const pending=service.pipeMedia([{command:python,args:['-I','-c','import time;time.sleep(30)']},{command:python,args:['-I','-c','import sys;sys.stdin.buffer.read()']}],job,()=>{},spool);
 const outcome=assert.rejects(pending,(e:any)=>e.name==='AbortError');
 for(let i=0;i<50&&job.children.size<2;i++)await new Promise(r=>setTimeout(r,10));
 assert.equal(job.children.size,2);
 job.controller.abort();await outcome;await stopped(job);
});
test('a failed streaming stage stops its siblings and exposes no raw command arguments',async t=>{
 const {job,service}=await fixture(t);
 await assert.rejects(service.pipeMedia([{command:'/synthetic-missing-decoder',args:['synthetic-sensitive-argument']},{command:python,args:['-I','-c','import time;time.sleep(30)']}],job,()=>{}),(e:any)=>/流程中断/.test(e.message)&&!e.message.includes('sensitive'));await stopped(job);
});
test('unterminated oversized recognizer output is bounded and all pipeline children stop',async t=>{
 const {job,service}=await fixture(t);
 await assert.rejects(service.pipeMedia([{command:python,args:['-I','-c',"import sys;sys.stdout.write('x'*1100000)"]},{command:'/bin/cat',args:[]}],job,()=>{}),/返回内容过大/);await stopped(job);
});

test('disk spool completes the download even when recognition has stopped reading', {timeout:5000}, async t=>{
 const {job,service}=await fixture(t);
 const directory=service.options.workDir as string;
 const marker=path.join(directory,'downloaded'),spool=path.join(directory,'audio.spool');
 const producer="import sys,pathlib;sys.stdout.buffer.write(b'x'*4194304);sys.stdout.buffer.flush();pathlib.Path(sys.argv[1]).touch()";
 const consumer="import sys,time,pathlib,json;p=pathlib.Path(sys.argv[1]);deadline=time.monotonic()+2\nwhile not p.exists():\n if time.monotonic()>deadline:sys.exit(17)\n time.sleep(.02)\nprint(json.dumps({'bytes':len(sys.stdin.buffer.read())}))";
 const lines:string[]=[];
 await service.pipeMedia([{command:python,args:['-I','-c',producer,marker]},{command:python,args:['-I','-c',consumer,marker]}],job,(line:string)=>lines.push(line),spool);
 assert.deepEqual(lines.map(line=>JSON.parse(line)),[{bytes:4194304}]);
 await stopped(job);
});
