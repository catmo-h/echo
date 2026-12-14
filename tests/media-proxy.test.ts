import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import path from 'node:path';
import {CaptionService} from '../src/main/captions';
import type {AppSettings} from '../src/shared/types';

// A real Python HTTP request through a local synthetic proxy, never a model or platform request.
function service(workDir:string,proxyUrl:string){return new CaptionService({workDir,getSettings:()=>({proxyUrl} as AppSettings),getTracks:async()=>[],onJob:()=>{},translate:async()=>''}) as any;}
const run=()=>({job:{id:'synthetic-proxy-run',videoId:'abcdefghijk'},controller:new AbortController(),children:new Set()});
test('media subprocesses use the configured proxy for model downloads without changing the parent environment',async t=>{
 await mkdir(path.resolve('work'),{recursive:true});const dir=await mkdtemp(path.resolve('work/media-proxy-fixture-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const requests:string[]=[],proxy=createServer((req,res)=>{requests.push(req.url||'');res.end('Explicit synthetic model response');});
 await new Promise<void>(resolve=>proxy.listen(0,'127.0.0.1',resolve));t.after(()=>{proxy.closeAllConnections();return new Promise<void>(resolve=>proxy.close(()=>resolve()));});
 const address=proxy.address();assert.ok(address&&typeof address!=='string');
 const url=`http://127.0.0.1:${address.port}`,names=['HTTP_PROXY','HTTPS_PROXY','http_proxy','https_proxy'],before=names.map(name=>process.env[name]);
 const output=await service(dir,url).run('/usr/bin/python3',['-I','-c',`import os,json,urllib.request;print(json.dumps({'consistent':all(os.environ.get(k)==os.environ['HTTP_PROXY'] for k in ['HTTPS_PROXY','http_proxy','https_proxy']),'body':urllib.request.urlopen('http://models.example.invalid/check',timeout=5).read().decode()}))`],run());
 assert.deepEqual(JSON.parse(output),{consistent:true,body:'Explicit synthetic model response'});assert.deepEqual(requests,['http://models.example.invalid/check']);
 assert.ok(names.every((name,i)=>process.env[name]===before[i]),'Worker proxy configuration must not mutate parent environment');
});

test('credential-bearing proxy URLs are rejected before a media subprocess starts',async t=>{
 const dir=await mkdtemp(path.resolve('work/media-proxy-rejected-'));t.after(()=>rm(dir,{recursive:true,force:true}));const job=run();
 await assert.rejects(async()=>service(dir,'http://synthetic-user:synthetic-password@127.0.0.1:1').run('/unreachable-test-command',[],job),error=>error instanceof Error&&/代理地址/.test(error.message)&&!error.message.includes('synthetic-password'));
 assert.equal(job.children.size,0);
});
