import test from 'node:test';
import assert from 'node:assert/strict';
import {geminiTranscriptionEndpoint,parseGeminiTranscription,transcribeGemini} from '../src/main/online-asr';
const payload=(segments:unknown,finishReason='STOP')=>({candidates:[{finishReason,content:{parts:[{text:JSON.stringify({segments})}]}}]});
test('native ASR endpoint supports local gateway and native or compatible Gemini bases',()=>{
 for(const base of ['http://127.0.0.1:3425','http://127.0.0.1:3425/v1/','http://127.0.0.1:3425/v1beta','http://127.0.0.1:3425/v1beta/openai'])assert.equal(geminiTranscriptionEndpoint(base,'gemini-2.5-flash').href,'http://127.0.0.1:3425/v1beta/models/gemini-2.5-flash:generateContent');
 for(const base of ['http://remote.example','https://user:key@example.com','https://example.com/?secret=key','file:///tmp'])assert.throws(()=>geminiTranscriptionEndpoint(base,'gemini-2.5-flash'));
 for(const model of ['../secret','auto/model','model?key',''])assert.throws(()=>geminiTranscriptionEndpoint('https://example.com',model));
});
test('native ASR rejects malformed, overlapping, millisecond and truncated timestamps',()=>{
 const good=[{start:1.15,end:3.75,text:' First sentence. '},{start:5.16,end:13.56,text:'Second sentence.'}];
 assert.deepEqual(parseGeminiTranscription(payload(good),19.01),good.map(s=>({...s,text:s.text.trim()})));
 assert.deepEqual(parseGeminiTranscription(payload([]),19.01),[]);
 for(const segments of [[{start:1,end:18517,text:'Bad units'}],[{start:-1,end:1,text:'Negative'}],[{start:1,end:1,text:'Empty interval'}],[{start:'1',end:2,text:'Wrong type'}],[{start:0,end:2,text:''}],[{start:1,end:5,text:'One'},{start:2,end:6,text:'Overlap'}]])assert.throws(()=>parseGeminiTranscription(payload(segments),19.01));
 assert.throws(()=>parseGeminiTranscription(payload(good,'MAX_TOKENS'),19.01));
 assert.throws(()=>parseGeminiTranscription({candidates:[]},19.01));
 assert.throws(()=>parseGeminiTranscription(payload([{start:0,end:19,text:'I cannot access the attached audio file.'}]),19.01),/没有读取音频/);
 assert.throws(()=>parseGeminiTranscription(payload([{start:0,end:19,text:'只有中文'}]),19.01),/没有读取音频/);
});
test('native ASR sends real bytes via inlineData and validates only non-thought output',async()=>{
 let calls=0;
 const audio=new Uint8Array([82,73,70,70]);
 const result=await transcribeGemini({baseUrl:'http://127.0.0.1:3425',apiKey:'test-only',model:'gemini-2.5-flash',audio,duration:2,fetchImpl:(async(url,options)=>{
  calls++;assert.equal(new URL(String(url)).pathname,'/v1beta/models/gemini-2.5-flash:generateContent');assert.equal(options?.redirect,'error');
  const body=JSON.parse(String(options?.body));assert.equal(body.contents[0].parts[1].inlineData.data,Buffer.from(audio).toString('base64'));assert.equal(body.contents[0].parts[1].inlineData.mimeType,'audio/wav');
  return Response.json({candidates:[{finishReason:'STOP',content:{parts:[{thought:true,text:'not JSON'},{text:'{"segments":[{"start":0.2,"end":1.6,"text":"Hello."}]}'}]}}]});
 }) as typeof fetch});
 assert.equal(calls,1);assert.deepEqual(result,[{id:'c-200-0',start:0.2,end:1.6,text:'Hello.',translation:'',source:'automatic',words:[{text:'Hello.',start:0.2,end:1.6,estimated:true,endEstimated:true,cueId:'c-200-0'}]}]);
});
test('native ASR refuses unsupported endpoint without falling back to chat or local',async()=>{
 let calls=0;
 await assert.rejects(transcribeGemini({baseUrl:'http://127.0.0.1:3425',apiKey:'test-only',model:'gemini-2.5-flash',audio:new Uint8Array([1]),duration:2,fetchImpl:(async()=>{calls++;return new Response('private upstream detail',{status:404});}) as typeof fetch}),/不支持 Gemini/);
 assert.equal(calls,1);
 const controller=new AbortController();controller.abort();
 await assert.rejects(transcribeGemini({baseUrl:'http://127.0.0.1:3425',apiKey:'test-only',model:'gemini-2.5-flash',audio:new Uint8Array([1]),duration:2,signal:controller.signal,fetchImpl:(async()=>{throw new Error('should not fetch');}) as typeof fetch}),/abort/i);
});
