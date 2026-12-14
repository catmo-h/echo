import test from 'node:test';
import assert from 'node:assert/strict';
import {AIService} from '../src/main/ai';
import type {AppSettings,Caption} from '../src/shared/types';

const settings:AppSettings={apiBaseUrl:'https://model.example.test/v1',apiKey:'test-secret-do-not-log',chatModel:'test-model',transcriptionModel:'whisper-1',transcriptionProvider:'local',whisperModel:'tiny.en',ytDlpPath:'',ffmpegPath:'',whisperPath:'',proxyUrl:''};
const captions:Caption[]=[
 {id:'first',start:1.2,end:2.8,text:'Listen closely.',translation:'',source:'youtube'},
 {id:'second',start:3,end:4.8,text:'Try it again.',translation:'',source:'youtube'},
];
const response=(value:unknown)=>new Response(JSON.stringify({choices:[{message:{content:JSON.stringify(value)}}]}),{headers:{'Content-Type':'application/json'}});

test('AI batch translation maps shuffled IDs back to original audio timing',async t=>{
 t.mock.method(globalThis,'fetch',async()=>response({items:[{id:'second',translation:'再试一次。'},{id:'first',translation:'仔细听。'}]}));
 const rows=await new AIService(()=>settings).translateBatch(captions);
 assert.deepEqual(rows.map(c=>[c.id,c.start,c.end,c.translation]),[['first',1.2,2.8,'仔细听。'],['second',3,4.8,'再试一次。']]);
 assert.equal(captions[0].translation,'');
});

test('AI batch translation rejects duplicate, unrelated and missing sentence IDs',async t=>{
 const malformed=[
  [{id:'first',translation:'一'},{id:'first',translation:'重复'},{id:'second',translation:'二'}],
  [{id:'first',translation:'一'},{id:'second',translation:'二'},{id:'elsewhere',translation:'多余'}],
  [{id:'first',translation:'一'}],
 ];
 let current=malformed[0];
 const stub=t.mock.method(globalThis,'fetch',async()=>response({items:current}));
 const ai=new AIService(()=>settings);
 for(const items of malformed){current=items;await assert.rejects(ai.translateBatch(captions),/对应|完整|未翻译/);}
 // Each case exhausts two batch attempts and two isolated attempts, then fails.
 // No row from an invalid batch is reused to hide missing correspondence.
 assert.equal(stub.mock.callCount(),12);
});

test('one malformed batch response is retried without loosening ID checks or losing uncertainty',async t=>{
 let calls=0;
 t.mock.method(globalThis,'fetch',async()=>response(calls++===0?{items:[{id:'first',text:'错误字段'}]}:{items:[{id:'first',translation:'仔细听。'}]}));
 const input=[{...captions[0],text:'[听不清] Listen closely.'}];
 const result=await new AIService(()=>settings).translateBatch(input);
 assert.equal(calls,2);assert.equal(result[0].translation,'[听不清] 仔细听。');
 assert.equal(result[0].id,input[0].id);assert.equal(result[0].start,input[0].start);
});

test('single-sentence translation preserves uncertain recognition markers',async t=>{
 t.mock.method(globalThis,'fetch',async()=>response({translation:'一段译文。'}));
 assert.equal(await new AIService(()=>settings).translate('[听不清] A phrase.'),'[听不清] 一段译文。');
});

test('model requests refuse redirects instead of forwarding authenticated requests',async t=>{
 let options:RequestInit|undefined;
 t.mock.method(globalThis,'fetch',async(_url:unknown,init?:RequestInit)=>{options=init;return response({translation:'测试'});});
 await new AIService(()=>settings).translate('Test.');
 assert.equal(options?.redirect,'error');
 assert.ok(options?.signal instanceof AbortSignal);
});

test('HTTP error bodies containing credentials are never surfaced as a learning answer',async t=>{
 t.mock.method(globalThis,'fetch',async()=>new Response(`upstream rejected ${settings.apiKey}`,{status:401}));
 await assert.rejects(new AIService(()=>settings).translate('Hello.'),error=>{
  assert.ok(error instanceof Error);assert.match(error.message,/验证失败/);assert.ok(!error.message.includes(settings.apiKey));return true;
 });
});

test('cancelling a batch before request sends no model traffic',async t=>{
 const stub=t.mock.method(globalThis,'fetch',async()=>response({items:[]}));
 const controller=new AbortController();controller.abort();
 await assert.rejects(new AIService(()=>settings).translateBatch(captions,controller.signal));
 assert.equal(stub.mock.callCount(),0);
});

test('empty or malformed model content never counts as successful translation',async t=>{
 let index=0;
 t.mock.method(globalThis,'fetch',async()=>index++===0?response({translation:''}):new Response(JSON.stringify({choices:[{message:{content:'{"translation":'}}]})));
 const ai=new AIService(()=>settings);
 await assert.rejects(ai.translate('Hello.'),/缺少/);
 await assert.rejects(ai.translate('Hello.'),/无法识别|不完整/);
});

test('invalid JSON transport bodies cannot leak upstream text into errors',async t=>{
 t.mock.method(globalThis,'fetch',async()=>new Response(`not JSON: ${settings.apiKey}`,{status:200}));
 await assert.rejects(new AIService(()=>settings).translate('Hello.'),error=>{
  assert.ok(error instanceof Error);assert.match(error.message,/无法解析/);assert.ok(!error.message.includes(settings.apiKey));return true;
 });
});

test('malformed public-batch response shape and broken JSON recover through strictly mapped smaller batches',async t=>{
 const input=Array.from({length:12},(_,i)=>({...captions[i%2],id:`caption-${i}`,start:i*3,end:i*3+2,text:`Sentence ${i}.`}));
 const sizes:number[]=[];let largeAttempts=0;
 t.mock.method(globalThis,'fetch',async(_url:unknown,init?:RequestInit)=>{
  const data=JSON.parse(JSON.parse(String(init?.body)).messages.at(-1).content);sizes.push(data.items?.length||1);
  if(data.items?.length===12){
   if(largeAttempts++===0)return response({items:data.items.map((c:any)=>({id:c.id,text:'错误字段不能接受'}))});
   return new Response(JSON.stringify({choices:[{message:{content:'{"items":['}}]}));
  }
  return response({items:[...data.items].reverse().map((c:any)=>({id:c.id,translation:`中文 ${c.text}`}))});
 });
 const rows=await new AIService(()=>settings).translateBatch(input);
 assert.deepEqual(sizes,[12,12,6,6]);
 assert.deepEqual(rows.map(c=>[c.id,c.start,c.end,c.text]),input.map(c=>[c.id,c.start,c.end,c.text]));
 assert.deepEqual(rows.map(c=>c.translation),input.map(c=>`中文 ${c.text}`));
 assert.ok(input.every(c=>c.translation===''));
});

test('invalid IDs are discarded; isolated source requests bind fresh answers to original sentence identities',async t=>{
 const requests:object[]=[];
 t.mock.method(globalThis,'fetch',async(_url:unknown,init?:RequestInit)=>{
  const data=JSON.parse(JSON.parse(String(init?.body)).messages.at(-1).content);requests.push(data);
  if(data.items)return response({items:[{id:'elsewhere',translation:'不得复用这段错误译文'}]});
  return response({translation:data.text==='Listen closely.'?'仔细听。':'再试一次。'});
 });
 const rows=await new AIService(()=>settings).translateBatch(captions);
 assert.deepEqual(rows.map(c=>[c.id,c.start,c.end,c.translation]),[['first',1.2,2.8,'仔细听。'],['second',3,4.8,'再试一次。']]);
 assert.deepEqual(requests.filter((r:any)=>r.text).map((r:any)=>r.text),captions.map(c=>c.text));
 assert.ok(rows.every(c=>!c.translation.includes('错误译文')));
});

test('an empty isolated translation gets one bounded retry and cannot silently omit a sentence',async t=>{
 const input=[{...captions[0],text:'[听不清] Listen closely.'},captions[1]];let isolated=0;
 t.mock.method(globalThis,'fetch',async(_url:unknown,init?:RequestInit)=>{
  const data=JSON.parse(JSON.parse(String(init?.body)).messages.at(-1).content);
  if(data.items)return response({items:[]});
  if(isolated++===0)return response({translation:''});
  return response({translation:data.text.includes('Listen')?'仔细听。':'再试一次。'});
 });
 const rows=await new AIService(()=>settings).translateBatch(input);
 assert.equal(isolated,3);assert.equal(rows.length,2);assert.equal(rows[0].translation,'[听不清] 仔细听。');
 assert.equal(rows[1].translation,'再试一次。');
});

test('authentication, rate limiting and upstream HTTP failures never expand into split requests',async t=>{
 let status=401;
 const stub=t.mock.method(globalThis,'fetch',async()=>new Response('private upstream detail',{status}));
 for(const code of [401,429,503]){status=code;await assert.rejects(new AIService(()=>settings).translateBatch(captions));}
 assert.equal(stub.mock.callCount(),3);
});

test('cancellation after invalid batch retries stops before any smaller or isolated request',async t=>{
 const controller=new AbortController();let calls=0;
 t.mock.method(globalThis,'fetch',async()=>{if(++calls===2)controller.abort();return response({items:[]});});
 await assert.rejects(new AIService(()=>settings).translateBatch(captions,controller.signal));
 assert.equal(calls,2);
});

test('duplicate source IDs are rejected before requesting ambiguous translations',async t=>{
 const stub=t.mock.method(globalThis,'fetch',async()=>response({items:[]}));
 await assert.rejects(new AIService(()=>settings).translateBatch([captions[0],{...captions[1],id:captions[0].id}]),/唯一/);
 assert.equal(stub.mock.callCount(),0);
});

const requestData=(init?:RequestInit)=>JSON.parse(JSON.parse(String(init?.body)).messages.at(-1).content);
const numberedCaptions=(length:number)=>Array.from({length},(_,i)=>({...captions[i%2],id:`caption-${i}`,start:i*3,end:i*3+2,text:`Sentence ${i}.`}));

test('one caption job remembers successful isolated fallback across separate twelve-sentence calls',async t=>{
 const input=numberedCaptions(24),requests:any[]=[];
 t.mock.method(globalThis,'fetch',async(_url:unknown,init?:RequestInit)=>{
  const data=requestData(init);requests.push(data);
  return response(data.items?{items:[]}:{translation:`中文 ${data.text}`});
 });
 const ai=new AIService(()=>settings),controller=new AbortController();
 const first=await ai.translateBatch(input.slice(0,12),controller.signal);
 assert.equal(requests.length,34);
 const second=await ai.translateBatch(input.slice(12),controller.signal);
 assert.equal(requests.length,46);
 assert.ok(requests.slice(34).every(data=>!data.items));
 assert.deepEqual([...first,...second],input.map(c=>({...c,translation:`中文 ${c.text}`})));
 assert.ok(requests[35].context.includes(input[12].text));
});

test('a new job or any model connection change resets isolated mode',async t=>{
 let current={...settings};const requests:any[]=[];
 t.mock.method(globalThis,'fetch',async(_url:unknown,init?:RequestInit)=>{
  const data=requestData(init);requests.push(data);
  return response(data.items?{items:[]}:{translation:`中文 ${data.text}`});
 });
 const ai=new AIService(()=>current),first=new AbortController(),second=new AbortController();
 await ai.translateBatch(captions,first.signal);
 await ai.translateBatch(captions,first.signal);
 assert.equal(requests.length,6);
 let before=requests.length;
 await ai.translateBatch(captions,second.signal);
 assert.equal(requests.length-before,4);assert.ok(requests[before].items);
 for(const change of [{chatModel:'another-model'},{apiBaseUrl:'https://another.example.test/v1'},{apiKey:'replacement-test-key'},{proxyUrl:'http://127.0.0.1:1082'}]){
  current={...current,...change};before=requests.length;
  await ai.translateBatch(captions,second.signal);
  assert.equal(requests.length-before,4);assert.ok(requests[before].items);
 }
});

test('without a signal isolated mode is shared only by chunks of the current call',async t=>{
 const requests:any[]=[];
 t.mock.method(globalThis,'fetch',async(_url:unknown,init?:RequestInit)=>{
  const data=requestData(init);requests.push(data);
  return response(data.items?{items:[]}:{translation:`中文 ${data.text}`});
 });
 const ai=new AIService(()=>settings),input=numberedCaptions(24);
 const result=await ai.translateBatch(input);
 assert.equal(requests.length,46);assert.equal(result.length,24);
 assert.ok(requests.slice(34).every(data=>!data.items));
 await ai.translateBatch(captions);
 assert.equal(requests.length,50);assert.ok(requests[46].items);
});

test('partially successful isolated output never switches a failed chunk into remembered fallback',async t=>{
 let failSecond=true;const requests:any[]=[];
 t.mock.method(globalThis,'fetch',async(_url:unknown,init?:RequestInit)=>{
  const data=requestData(init);requests.push(data);
  return response(data.items?{items:[]}:{translation:failSecond&&data.text===captions[1].text?'':`中文 ${data.text}`});
 });
 const ai=new AIService(()=>settings),controller=new AbortController();
 await assert.rejects(ai.translateBatch(captions,controller.signal),/未翻译/);
 assert.equal(requests.length,5);
 failSecond=false;
 const result=await ai.translateBatch(captions,controller.signal);
 assert.equal(requests.length,9);assert.ok(requests[5].items);assert.equal(result.length,2);
});

test('cancelling a remembered isolated job stops after the in-flight sentence',async t=>{
 const controller=new AbortController();let cancel=false,calls=0;
 t.mock.method(globalThis,'fetch',async(_url:unknown,init?:RequestInit)=>{
  calls++;const data=requestData(init);
  if(cancel)controller.abort();
  return response(data.items?{items:[]}:{translation:`中文 ${data.text}`});
 });
 const ai=new AIService(()=>settings);
 await ai.translateBatch(captions,controller.signal);assert.equal(calls,4);
 cancel=true;
 await assert.rejects(ai.translateBatch(captions,controller.signal));assert.equal(calls,5);
 await assert.rejects(ai.translateBatch(captions,controller.signal));assert.equal(calls,5);
});

test('remembered isolated mode still rejects blank translations and stops on HTTP errors',async t=>{
 let failure:undefined|'blank'|number;const requests:any[]=[];
 t.mock.method(globalThis,'fetch',async(_url:unknown,init?:RequestInit)=>{
  const data=requestData(init);requests.push(data);
  if(typeof failure==='number')return new Response('private upstream detail',{status:failure});
  return response(data.items?{items:[]}:{translation:failure==='blank'?'':`中文 ${data.text}`});
 });
 const ai=new AIService(()=>settings),controller=new AbortController();
 await ai.translateBatch(captions,controller.signal);
 failure='blank';await assert.rejects(ai.translateBatch(captions,controller.signal),/未翻译/);
 assert.equal(requests.length,6);assert.ok(requests.slice(4).every(data=>data.text===captions[0].text));
 for(const status of [401,429,503]){
  failure=status;const before:number=requests.length;
  await assert.rejects(ai.translateBatch(captions,controller.signal));
  assert.equal(requests.length-before,status===503?3:1);
  assert.ok(requests.slice(before).every(data=>data.text===captions[0].text),
    "A gateway retry may repeat the first request but must not continue to later rows.");
 }
});

test('a configuration changed during a successful fallback is not locked into isolated mode',async t=>{
 let current={...settings},changed=false;const requests:any[]=[];
 t.mock.method(globalThis,'fetch',async(_url:unknown,init?:RequestInit)=>{
  const data=requestData(init);requests.push(data);
  if(!data.items&&!changed){current={...current,chatModel:'replacement-model'};changed=true;}
  return response(data.items?{items:[]}:{translation:`中文 ${data.text}`});
 });
 const ai=new AIService(()=>current),controller=new AbortController();
 await ai.translateBatch(captions,controller.signal);assert.equal(requests.length,4);
 await ai.translateBatch(captions,controller.signal);assert.equal(requests.length,8);
 assert.ok(requests[4].items);
});
