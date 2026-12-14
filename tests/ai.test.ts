import test from 'node:test';
import assert from 'node:assert/strict';
import {AIService,apiEndpoint,parseObject} from '../src/main/ai';
import type {AppSettings} from '../src/shared/types';
test('accepts local service and normalizes compatible API path',()=>{
 assert.equal(apiEndpoint('http://127.0.0.1:3425','chat/completions'),'http://127.0.0.1:3425/v1/chat/completions');
 assert.equal(apiEndpoint('https://example.com/api/v1/','chat/completions'),'https://example.com/api/v1/chat/completions');
});
test('refuses insecure remote addresses and secrets in URLs',()=>{
 for(const url of ['http://example.com','file:///tmp/test','https://user:password@example.com','https://example.com/?key=secret'])assert.throws(()=>apiEndpoint(url,'messages'));
});
test('accepts fenced model object and rejects truncated or array response',()=>{
 assert.deepEqual(parseObject('```json\n{"translation":"你好"}\n```'),{translation:'你好'});
 assert.throws(()=>parseObject('{"translation":'));
 assert.throws(()=>parseObject('[]'));
});
test('local model authorization failures mention gateway account authorization without echoing upstream diagnostics',async()=>{
 const original=globalThis.fetch;globalThis.fetch=async()=>new Response('synthetic-private-auth-diagnostic',{status:401});
 try{
  for(const base of ['http://127.0.0.1:3425/v1','https://translation.example.test/v1']){
   const ai=new AIService(()=>({apiBaseUrl:base,apiKey:'synthetic-only',chatModel:'test'} as AppSettings));
   await assert.rejects(ai.translate('Synthetic test.'),error=>error instanceof Error&&/验证失败/.test(error.message)&&!error.message.includes('synthetic-private')&&/API 密钥无效或未授权/.test(error.message));
  }
 }finally{globalThis.fetch=original;}
});

test('a transient gateway failure replays the same background caption request within its original timeout',async t=>{
 const bodies:string[]=[],signals:(AbortSignal|undefined|null)[]=[];
 t.mock.method(globalThis,'fetch',async (_url:unknown,request:RequestInit)=>{
  bodies.push(String(request.body));signals.push(request.signal);
  if(bodies.length===1)return new Response('private upstream diagnostic',{status:502});
  return Response.json({choices:[{message:{content:JSON.stringify({translation:'连线恢复。'})}}]});
 });
 const ai=new AIService(()=>({apiBaseUrl:'http://127.0.0.1:3425',chatModel:'test'} as AppSettings));
 assert.equal(await ai.translate('Connection restored.','',new AbortController().signal),'连线恢复。');
 assert.equal(bodies.length,2);assert.equal(bodies[1],bodies[0]);assert.equal(signals[1],signals[0]);
});

test('cancelling a caption request during gateway backoff does not send another request',async t=>{
 let calls=0,discarded!:()=>void;
 const firstDiscarded=new Promise<void>(resolve=>{discarded=resolve;});
 t.mock.method(globalThis,'fetch',async ()=>{
  calls++;
  return new Response(new ReadableStream({cancel(){discarded();}}),{status:504});
 });
 const ai=new AIService(()=>({apiBaseUrl:'http://127.0.0.1:3425',chatModel:'test'} as AppSettings));
 const control=new AbortController();
 const result=assert.rejects(ai.translate('Interrupted.','',control.signal),/已取消/);
 await firstDiscarded;
 await new Promise(resolve=>setImmediate(resolve));
 control.abort();await result;
 assert.equal(calls,1);
});
