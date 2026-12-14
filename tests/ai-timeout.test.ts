import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {AIService} from '../src/main/ai';
import type {AppSettings,Caption} from '../src/shared/types';

// Provider responses are explicit fixtures. HTTP transport is real localhost;
// no production endpoint, credential, or user record is used. Node isolates this
// file from other test files, and t.mock restores the deadline/body observers.
const originalTimeout=AbortSignal.timeout;
const originalJson=Response.prototype.json;
const settings:AppSettings={apiBaseUrl:'',apiKey:'',chatModel:'timeout-fixture',transcriptionModel:'whisper-1',transcriptionProvider:'api',whisperModel:'tiny.en',ytDlpPath:'',ffmpegPath:'',whisperPath:'',proxyUrl:''};
const captions:Caption[]=[0,1].map(i=>({id:`timeout-fixture-${i}`,start:i,end:i+1,text:`Fixture sentence ${i}.`,translation:'',source:'automatic'}));

async function stalledProvider(t:test.TestContext,sendHeaders:boolean,recover=false){
 const bodies:string[]=[];
 const server=createServer((req,res)=>{
  let body='';
  req.setEncoding('utf8');req.on('data',chunk=>{body+=chunk;});req.on('end',()=>{
   bodies.push(body);
   if(recover&&bodies.length===2){
    const result={items:captions.map(c=>({id:c.id,translation:'超时后恢复。'}))};
    res.setHeader('Content-Type','application/json');
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(result)}}]}));
    return;
   }
   if(sendHeaders){res.writeHead(200,{'Content-Type':'application/json'});res.flushHeaders();res.write('{');}
   // Keep the response unfinished until the client times out or cancels.
  });
 });
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>{server.closeAllConnections();return new Promise<void>(resolve=>server.close(()=>resolve()));});
 const address=server.address();assert.ok(address&&typeof address!=='string');
 const ai=new AIService(()=>({...settings,apiBaseUrl:`http://127.0.0.1:${address.port}`}));
 return {ai,bodies,requests:()=>bodies.length};
}

for(const sendHeaders of [false,true]){
 test(`AI ${sendHeaders?'body':'header'} timeout stops after one request and reports the timeout`,{timeout:5000},async t=>{
  const provider=await stalledProvider(t,sendHeaders);
  t.mock.method(AbortSignal,'timeout',(delay:number)=>originalTimeout(delay===90000?250:delay));
  let bodyRead=false;
  t.mock.method(Response.prototype,'json',function(this:Response){bodyRead=true;return originalJson.call(this);});
  await assert.rejects(provider.ai.translateBatch(captions),error=>{
   assert.ok(error instanceof Error);
   assert.equal(error.message,'模型服务响应超时，请检查连接或重试。');
   return true;
  });
  assert.equal(bodyRead,sendHeaders,'Body-timeout coverage must actually enter response.json()');
  assert.equal(provider.requests(),1,'Transport timeouts must not enter model-format retries or split batches');
  assert.ok(captions.every(c=>c.translation===''));
 });
}

test('AI cancellation while reading a response body stops without retrying', {timeout:5000},async t=>{
 const provider=await stalledProvider(t,true),controller=new AbortController();
 let entered!:()=>void;
 const bodyStarted=new Promise<void>(resolve=>entered=resolve);
 t.mock.method(Response.prototype,'json',function(this:Response){entered();return originalJson.call(this);});
 const pending=provider.ai.translateBatch(captions,controller.signal);
 const reason=new Error('Explicit test cancellation');
 const rejection=assert.rejects(pending,error=>error===reason);
 await bodyStarted;controller.abort(reason);await rejection;
 assert.equal(provider.requests(),1);
 assert.ok(captions.every(c=>c.translation===''));
});

for(const sendHeaders of [false,true]){
 test(`background AI retries once after a ${sendHeaders?'body':'header'} timeout`,{timeout:5000},async t=>{
  const provider=await stalledProvider(t,sendHeaders,true);
  t.mock.method(AbortSignal,'timeout',(delay:number)=>originalTimeout(delay===90000?250:delay));
  const translated=await provider.ai.translateBatch(captions,new AbortController().signal);
  assert.deepEqual(translated.map(c=>c.translation),['超时后恢复。','超时后恢复。']);
  assert.equal(provider.requests(),2);
  assert.equal(provider.bodies[0],provider.bodies[1],'Retry must use the same model and caption payload');
 });
}

test('two background response timeouts stop without splitting or persisting any translation',{timeout:5000},async t=>{
 const provider=await stalledProvider(t,true),deadlines:AbortController[]=[];
 t.mock.method(AbortSignal,'timeout',(delay:number)=>{
  if(delay!==90000)return originalTimeout(delay);
  const controller=new AbortController();deadlines.push(controller);return controller.signal;
 });
 t.mock.method(Response.prototype,'json',function(this:Response){
  const deadline=deadlines.shift()!;
  setImmediate(()=>deadline.abort());
  return originalJson.call(this);
 });
 await assert.rejects(provider.ai.translateBatch(captions,new AbortController().signal),/模型服务响应超时/);
 assert.equal(provider.requests(),2);
 assert.ok(captions.every(c=>c.translation===''));
});

test('progressive subtitle organization falls back to source boundaries when the model hangs',{timeout:5000},async t=>{
 const provider=await stalledProvider(t,true),deadline=new AbortController();
 const input:Caption[]=[
  {id:'opening',start:0,end:2,text:'She met Dr. Chen.',translation:'',source:'automatic'},
  {id:'pause',start:2,end:3.5,text:'Then she looked around',translation:'',source:'automatic'},
  {id:'japanese',start:5,end:7,text:'「ここで終わります。」',translation:'',source:'automatic'},
  {id:'edited',start:8,end:9,text:'Edited.',translation:'手改译文。',source:'manual'},
 ];
 const pending=provider.ai.organizeCaptions(input,new AbortController().signal,new Set(),undefined,deadline.signal);
 while(provider.requests()===0)await new Promise(resolve=>setTimeout(resolve,10));
 deadline.abort();
 const captions=await pending;
 assert.deepEqual(captions.map(c=>c.text),input.map(c=>c.text));
 assert.deepEqual(captions.at(-1),input.at(-1));
 assert.equal(provider.requests(),1);
});

test('cancelling progressive organization takes precedence over the model deadline',{timeout:5000},async t=>{
 const provider=await stalledProvider(t,true),deadline=new AbortController(),cancel=new AbortController();
 const pending=provider.ai.organizeCaptions(captions,cancel.signal,new Set(),undefined,deadline.signal);
 const reason=new Error('Task cancelled');
 const rejected=assert.rejects(pending,error=>error===reason);
 while(provider.requests()===0)await new Promise(resolve=>setTimeout(resolve,10));
 deadline.abort();cancel.abort(reason);
 await rejected;
 assert.equal(provider.requests(),1);
});
