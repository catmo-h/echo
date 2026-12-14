import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {MediaUpdates} from '../src/backend/media-updates';

const digest=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
const dlp=Buffer.from('fixture downloader'),js=Buffer.from('fixture js');
const latest='2026.12.12',pinned='0.9.0';
function fixture(name:string,version:string,body:Buffer){
 const filename=name.replaceAll('-','_')+'-'+version+'-py3-none-any.whl';
 return {info:{name,version,yanked:false,requires_dist:['yt-dlp-ejs==0.9.0; extra == "default"']},
  urls:[{filename,packagetype:'bdist_wheel',url:'https://files.pythonhosted.org/packages/ab/cd/'+'a'.repeat(60)+'/'+filename,
   size:body.length,yanked:false,digests:{sha256:digest(body)}}]};
}
async function setup(t:TestContext){
 const dir=await mkdtemp(join(tmpdir(),'echo-updates-'));
 t.after(()=>rm(dir,{force:true,recursive:true}));
 const core=fixture('yt-dlp',latest,dlp),ejs=fixture('yt-dlp-ejs',pinned,js);
 const requests:string[]=[];
 const conditions={version:'2026.10.26',custom:false,badHash:false,badImport:false,network:false,recovered:false,installed:0};
 const runtime={
  inspect:async()=>({version:conditions.version,recovered:conditions.recovered}),
  install:async(pack:{version:string;ejsVersion:string;ytDlp:Buffer;ejs:Buffer})=>{
   assert.equal(pack.ejsVersion,pinned);assert.deepEqual(pack.ytDlp,dlp);assert.deepEqual(pack.ejs,js);
   if(conditions.badImport)throw Error('sensitive data');
   conditions.installed++;conditions.version=pack.version;
  }
 };
 const fetcher:typeof fetch=async(input,init)=>{
  assert.equal(init?.redirect,'error');assert.equal(init?.credentials,'omit');
  const url=String(input);requests.push(url);
  if(conditions.network)throw Error('sensitive data');
  if(url==='https://pypi.org/pypi/yt-dlp/json')return Response.json(core);
  if(url==='https://pypi.org/pypi/yt-dlp-ejs/0.9.0/json')return Response.json(ejs);
  if(url===core.urls[0].url)return new Response(new Uint8Array(conditions.badHash?Buffer.alloc(dlp.length):dlp));
  if(url===ejs.urls[0].url)return new Response(new Uint8Array(js));
  throw Error('unexpected request');
 };
 const create=()=>new MediaUpdates(dir,runtime,()=>conditions.custom,fetcher);
 return {core,ejs,conditions,requests,create,update:create(),cache:join(dir,'media-version-check.json')};
}
test('auto checks metadata once per day, offers an update without executing it and manual actions bypass cache',async t=>{
 const {update,create,requests,conditions,cache}=await setup(t);
 assert.equal((await update.request('auto')).state,'available');
 assert.equal((await create().request('auto')).state,'available');
 assert.equal(requests.length,1);
 assert.deepEqual(Object.keys(JSON.parse(await readFile(cache,'utf8'))).sort(),['checkedAt','latestVersion']);
 assert.equal(conditions.installed,0);
 await update.request('check');assert.equal(requests.length,2);
 await writeFile(cache,JSON.stringify({checkedAt:0,latestVersion:'2026.12.12'}));
 await create().request('auto');assert.equal(requests.length,3);
 const [a,b]=await Promise.all([update.request('install'),update.request('install')]);
 assert.equal(a.updated,true);assert.deepEqual(a,b);assert.equal(a.currentVersion,latest);
 assert.equal(conditions.installed,1);assert.equal(requests.length,7);
 assert.equal((await update.request('status')).updated,undefined);
 assert.equal((await update.request('install')).updated,undefined);assert.equal(requests.length,8);
});
test('cached metadata never supplies a package or prevents rechecking before install',async t=>{
 const {cache,requests,update,conditions}=await setup(t);
 await writeFile(cache,JSON.stringify({checkedAt:Date.now(),latestVersion:'2028.6.15',url:'https://example.invalid/file'}));
 const result=await update.request('install');
 assert.equal(result.currentVersion,latest);assert.equal(conditions.installed,1);assert.equal(requests.length,4);
 assert(!requests.join('').includes('example.invalid'));
});
test('custom path prevents checks and installs, absent runtime avoids network',async t=>{
 const {update,requests,conditions}=await setup(t);
 conditions.custom=true;
 assert.equal((await update.request('install')).state,'custom');
 assert.equal((await update.request('auto')).state,'custom');
 conditions.custom=false;conditions.version='';
 assert.equal((await update.request('check')).state,'failed');assert.equal(requests.length,0);
});
test('tampered artifact, failed import and network errors retain the active pair and never leak raw errors',async t=>{
 const {conditions,update}=await setup(t);
 for(const issue of ['badHash','badImport','network'] as const){
  conditions[issue]=true;
  const r=await update.request('install');
  assert.equal(r.state,'failed');assert.equal(r.currentVersion,'2026.10.26');assert.doesNotMatch(JSON.stringify(r),/sensitive/);
  conditions[issue]=false;
 }
 assert.equal(conditions.installed,0);
 conditions.recovered=true;assert.equal((await update.request('auto')).state,'recovered');
});
test('metadata rejects invalid dates, project mixups, missing pins, yanks, unknown hosts, oversized and mismatched wheels',async t=>{
 for(const mutate of [
  (x:ReturnType<typeof fixture>)=>{x.info.version='2027.2.30';},
  (x:ReturnType<typeof fixture>)=>{x.info.name='other';},
  (x:ReturnType<typeof fixture>)=>{x.info.requires_dist=[];},
  (x:ReturnType<typeof fixture>)=>{x.urls[0].yanked=true;},
  (x:ReturnType<typeof fixture>)=>{x.urls[0].url=x.urls[0].url.replace('.org/','.org.example.invalid/');},
  (x:ReturnType<typeof fixture>)=>{x.urls[0].size=100*1024*1024;},
  (x:ReturnType<typeof fixture>)=>{x.urls[0].filename='other.whl';}
 ]){
  const {core,update,requests}=await setup(t);
  mutate(core);assert.equal((await update.request('install')).state,'failed');assert.equal(requests.length,1);
 }
 const {ejs,update,requests}=await setup(t);
 ejs.info.version='0.8.0';assert.equal((await update.request('install')).state,'failed');assert.equal(requests.length,2);
});
test('concurrent automatic check and manual installation serialize, newer bundled versions cannot be downgraded',async t=>{
 const {conditions,update,requests}=await setup(t);
 const [check,install]=await Promise.all([update.request('auto'),update.request('install')]);
 assert.equal(check.state,'available');assert.equal(install.updated,true);assert.equal(conditions.installed,1);
 conditions.version='2027.1.1';
 assert.equal((await update.request('install')).state,'current');assert.equal(conditions.installed,1);
 assert.equal(requests.length,6);
});
