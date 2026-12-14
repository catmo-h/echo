import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveBilibiliVideo} from '../src/main/bilibili';

const key='bilibili:BV59cc94a53c:p2';
const metadata={code:0,data:{bvid:'BV59cc94a53c',title:'English lessons',cid:111,duration:999,pages:[
 {page:1,cid:111,part:'First lesson',duration:57},
 {page:2,cid:'55293386',part:'Dislikes',duration:70}
]}};
const json=(value:unknown)=>new Response(JSON.stringify(value));

test('Bilibili metadata resolves the selected part and its own duration, CID and original title',async()=>{
 let called:URL|undefined,options:RequestInit|undefined;
 const request:typeof fetch=async(input,init)=>{called=new URL(String(input));options=init;return json(metadata);};
 const result=await resolveBilibiliVideo(key,undefined,request);
 assert.deepEqual(result,{videoId:key,url:'https://www.bilibili.com/video/BV59cc94a53c/?p=2',title:'English lessons · P2 Dislikes',duration:70,cid:'55293386'});
 assert.equal(called?.origin,'https://api.bilibili.com');
 assert.equal(called?.pathname,'/x/web-interface/view');
 assert.equal(called?.searchParams.get('bvid'),'BV59cc94a53c');
 assert.equal(options?.redirect,'error');
 assert.equal(new Headers(options?.headers).has('Cookie'),false);
 assert.equal(new Headers(options?.headers).has('Authorization'),false);
});

test('invalid identities never request Bilibili metadata',async()=>{
 let calls=0;const request:typeof fetch=async()=>{calls++;return json(metadata);};
 for(const invalid of ['fixture6745','bilibili:BV59cc94a53c:p0','https://evil.test/video/BV59cc94a53c','bilibili:../secret:p1']){
  await assert.rejects(resolveBilibiliVideo(invalid,undefined,request),/标识/);
 }
 assert.equal(calls,0);
});

test('metadata cannot substitute another video, another part or an imprecise CID',async()=>{
 const cases=[
  {...metadata,data:{...metadata.data,bvid:'BV1PKEJzdEh3'}},
  {...metadata,data:{...metadata.data,pages:metadata.data.pages.slice(0,1)}},
  {...metadata,data:{...metadata.data,pages:[metadata.data.pages[1],metadata.data.pages[1]]}},
  {...metadata,data:{...metadata.data,pages:[{page:2,cid:Number.MAX_SAFE_INTEGER+1,part:'Wrong'}]}},
  {...metadata,data:{...metadata.data,pages:[{page:2,cid:'0',part:'Wrong'}]}},
  {...metadata,data:{...metadata.data,title:''}},
 ];
 for(const value of cases)await assert.rejects(resolveBilibiliVideo(key,undefined,async()=>json(value)),/不一致|分 P|原标题/);
});

test('metadata errors distinguish unavailable access and never expose upstream details',async()=>{
 for(const code of [-101,-403,-404,-412,-352,-500]){
  await assert.rejects(resolveBilibiliVideo(key,undefined,async()=>json({code,message:'private upstream token=secret'})),error=>{
   assert.ok(error instanceof Error);assert.ok(!error.message.includes('secret'));assert.ok(!error.message.includes('token='));
   if(code===-101||code===-403)assert.match(error.message,/登录|权限/);
   if(code===-404)assert.match(error.message,/不存在|不可访问/);
   if(code===-412||code===-352)assert.match(error.message,/限制/);
   return true;
  });
 }
 await assert.rejects(resolveBilibiliVideo(key,undefined,async()=>new Response('private response',{status:403})),/HTTP 403/);
 await assert.rejects(resolveBilibiliVideo(key,undefined,async()=>new Response('{bad JSON')),/格式/);
 await assert.rejects(resolveBilibiliVideo(key,undefined,async()=>new Response('{}',{headers:{'Content-Length':'5000000'}})),/过大/);
});

test('cancelling metadata aborts the active request and pre-cancelled work sends nothing',async()=>{
 const controller=new AbortController();let calls=0,started!:()=>void;
 const ready=new Promise<void>(resolve=>started=resolve);
 const request:typeof fetch=async(_input,init)=>{
  calls++;
  return new Promise<Response>((_resolve,reject)=>{
   init?.signal?.addEventListener('abort',()=>reject(init.signal?.reason),{once:true});started();
  });
 };
 const pending=resolveBilibiliVideo(key,controller.signal,request);
 await ready;controller.abort();
 await assert.rejects(pending,(error:any)=>error.name==='AbortError');
 await assert.rejects(resolveBilibiliVideo(key,controller.signal,request),(error:any)=>error.name==='AbortError');
 assert.equal(calls,1);
});

test('a single-part video keeps its original title and decimal-string content identity',async()=>{
 const result=await resolveBilibiliVideo('bilibili:BV1PKEJzdEh3:p1',undefined,async()=>json({code:0,data:{bvid:'BV1PKEJzdEh3',title:'Me at the zoo',pages:[{page:1,cid:'9007199254740993',part:'Me at the zoo',duration:20}]}}));
 assert.equal(result.cid,'9007199254740993');assert.equal(result.title,'Me at the zoo');
 assert.equal(result.duration,20);
});
