import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {AIService,type SentenceDiagnostic} from '../src/main/ai';
import {CaptionService,parseCaptionText} from '../src/main/captions';
import {joinCaptionWords,validateSentenceBoundaries,wordsForCaption,retainProtectedCaptions,readingSpanSeconds,DEFAULT_SENTENCE_LIMITS,splitReadableBoundary,sentenceLimits,separatePunctuatedSentences,exceedsSentenceLimit} from '../src/main/sentences';
import {LocalStore,validateVideo} from '../src/main/store';
import type {AppSettings,Caption,CaptionWord,VideoRecord} from '../src/shared/types';

// Synthetic boundary-provider fixtures exercise data conservation, not linguistic quality.
const settings:AppSettings={apiBaseUrl:'http://127.0.0.1:3425',apiKey:'',chatModel:'fixture',transcriptionModel:'',transcriptionProvider:'local',whisperModel:'tiny.en',ytDlpPath:'',ffmpegPath:'',whisperPath:'',proxyUrl:''};
const row=(text:string,start=0,end=6,id='raw'):Caption=>({id,start,end,text,translation:'旧段翻译',source:'youtube'});
const provider=(data:unknown)=>new Response(JSON.stringify({choices:[{message:{content:JSON.stringify(data)}}]}),{headers:{'Content-Type':'application/json'}});
const lesson=(captions:Caption[]):VideoRecord=>({id:'fixture6745',url:'https://www.youtube.com/watch?v=fixture6745',title:'Explicit synthetic fixture',position:0,speed:1,subtitleMode:'both',updatedAt:1,captions});

test('raw parsing preserves a complete long source sentence before semantic reading segmentation',()=>{
 const text='Although the weather was cold and the train was delayed we decided to wait at the station because our friends were coming to meet us and we had promised that we would stay there until they arrived.';
 const captions=parseCaptionText(JSON.stringify({segments:[{start:0,end:30,text}]}),'automatic');
 assert.equal(captions.length,1);assert.equal(captions[0].text,text);assert.equal(captions[0].end,30);
 assert.ok(captions[0].words!.every(w=>w.estimated===true));
});

test('semantic organization joins one complete sentence across a long pause',async t=>{
 t.mock.method(globalThis,'fetch',async()=>provider({sentences:[{start:0,end:6}]}));
 const source=[row('If you need help',0,2,'a'),row('please call me.',3.5,5,'b')];
 const result=await new AIService(()=>settings).organizeCaptions(source);
 assert.equal(result.length,1);assert.equal(result[0].text,'If you need help please call me.');assert.equal(result[0].start,0);assert.equal(result[0].end,5);
 assert.equal(result[0].translation,'');assert.equal(result[0].sentenceVersion,1);
});

test('semantic boundaries preserve every source word and timestamp while replacing paragraph translations',async t=>{
 const words:CaptionWord[]=['I','like','coffee','She','prefers','tea'].map((text,i)=>({text,start:i+.1,end:i+.8}));
 const original={...row(joinCaptionWords(words)),words};const before=structuredClone(original);
 t.mock.method(globalThis,'fetch',async(_url:any,init:any)=>{
  const input=JSON.parse(JSON.parse(init.body).messages.at(-1).content);
  assert.deepEqual(input.words.map(({index,text,start,end}:any)=>({index,text,start,end})),words.map((w,index)=>({index,...w})));
  assert.equal(input.words[0].pause,null);assert.ok(Math.abs(input.words[1].pause-.3)<.00001);
  assert.ok(input.words.every((w:any)=>w.cueId==='raw'&&w.estimated===false&&w.endEstimated===false));
  assert.deepEqual(input.readingLimits,DEFAULT_SENTENCE_LIMITS);
  return provider({sentences:[{start:0,end:2},{start:3,end:5}]});
 });
 const result=await new AIService(()=>settings).organizeCaptions([original]);
 assert.deepEqual(result.map(c=>[c.text,c.start,c.end,c.translation]),[['I like coffee',.1,2.8,''],['She prefers tea',3.1,5.8,'']]);
 assert.deepEqual(result.flatMap(c=>c.words!),words);assert.deepEqual(original,before);
});

test('boundary validation rejects gaps, duplicates, reordering, missing tails, text and invented timing',()=>{
 for(const output of [null,{sentences:[]},{sentences:[{start:1,end:5}]},{sentences:[{start:0,end:2},{start:2,end:5}]},{sentences:[{start:0,end:1},{start:3,end:5}]},{sentences:[{start:0,end:4}]},{sentences:[{start:0,end:6}]},{sentences:[{start:0,end:5,text:'invented'}]},{sentences:[{start:0,end:5}],words:['rewritten']},{sentences:[{start:0,end:1.5},{start:2.5,end:5}]}])assert.throws(()=>validateSentenceBoundaries(output,6));
 assert.deepEqual(validateSentenceBoundaries({sentences:[{start:0,end:2},{start:3,end:5}]},6),[{start:0,end:2},{start:3,end:5}]);
});

test('semantic windows carry the unfinished last sentence without losing or duplicating tokens',async t=>{
 const words=Array.from({length:500},(_,i)=>({text:`w${i}`,start:i*.15,end:i*.15+.12}));const sizes:number[]=[];
 t.mock.method(globalThis,'fetch',async(_url:any,init:any)=>{
  const input=JSON.parse(JSON.parse(init.body).messages.at(-1).content),boundaries:{start:number;end:number}[]=[];sizes.push(input.words.length);let start=0;
  for(let i=0;i<input.words.length;i++)if(Number(input.words[i].text.slice(1))%50===49||i===input.words.length-1){boundaries.push({start,end:i});start=i+1;}
  return provider({sentences:boundaries});
 });
 const result=await new AIService(()=>settings).organizeCaptions([{...row(joinCaptionWords(words),0,500),words}]);
 assert.deepEqual(sizes,[240,240,100]);assert.equal(result.length,10);
 assert.ok(result.every(c=>c.words!.length===50));assert.deepEqual(result.flatMap(c=>c.words!),words);
});

test('oversized semantic results become bounded reading fragments and malformed boundaries retry only twice',async t=>{
 let calls=0;
 t.mock.method(globalThis,'fetch',async(_url:any,init:any)=>{calls++;const input=JSON.parse(JSON.parse(init.body).messages.at(-1).content);return provider({sentences:[{start:0,end:input.words.length-1}]});});
 const result=await new AIService(()=>settings).organizeCaptions([row(Array.from({length:600},(_,i)=>`w${i}`).join(' '),0,100)]);
 assert.ok(result.every(c=>c.words!.length<=60&&readingSpanSeconds(c.words!,0,c.words!.length-1)<=15));
 assert.deepEqual(result.flatMap(c=>c.words!.map(w=>w.text)),Array.from({length:600},(_,i)=>`w${i}`));assert.ok(calls<=8,`${calls} calls must remain bounded`);
 calls=0;t.mock.method(globalThis,'fetch',async()=>{calls++;return provider({sentences:[{start:1,end:5}]});});
 await assert.rejects(new AIService(()=>settings).organizeCaptions([row('I like coffee She prefers tea')]),/连续覆盖/);assert.equal(calls,2);
});

test('a model grouping several explicit sentences cannot retain them as one paragraph',async t=>{
 const input=row('Dr. Smith arrived. He asked why. We explained.',0,6);
 t.mock.method(globalThis,'fetch',async(_url:any,init:any)=>{const words=JSON.parse(JSON.parse(init.body).messages.at(-1).content).words;return provider({sentences:[{start:0,end:words.length-1}]});});
 const result=await new AIService(()=>settings).organizeCaptions([input]);
 assert.deepEqual(result.map(c=>c.text),['Dr. Smith arrived.','He asked why.','We explained.']);
 assert.deepEqual(result.flatMap(c=>c.words),wordsForCaption(input));
});

test('a legitimate long sentence gets reading fragments at clauses without losing any word or timing',async t=>{
 const tokens='Although the weather was cold and the train was delayed we decided to wait at the station because our friends were coming to meet us and we had promised that we would stay there until they arrived and then we could travel together while discussing the plans for our next project and considering how each part would fit into the larger design because we wanted everyone to understand the reasons before making a decision'.split(' ');
 const words=tokens.map((text,i)=>({text,start:i*.3,end:i*.3+.25,cueId:`cue-${Math.floor(i/10)}`,endEstimated:false}));
 const input={...row(joinCaptionWords(words),0,words.at(-1)!.end),words};let calls=0;
 t.mock.method(globalThis,'fetch',async(_url:any,init:any)=>{calls++;const data=JSON.parse(JSON.parse(init.body).messages.at(-1).content);return provider({sentences:[{start:0,end:data.words.length-1}]});});
 const result=await new AIService(()=>settings).organizeCaptions([input]);
 assert.equal(calls,2,'Only this long span is retried once');assert.ok(result.length>1);
 assert.deepEqual(result.flatMap(c=>c.words),words);
 assert.ok(result.every(c=>c.words!.length<=60&&c.end-c.start<=15.001));
 assert.ok(result.slice(1).some(c=>/^(and|because|while|until)\b/i.test(c.text)),'Fallback prefers an available clause start');
});

test('one-word progress responses no longer require 261 calls for 500 words',async t=>{
 const words=Array.from({length:500},(_,i)=>({text:`w${i}`,start:i*.15,end:i*.15+.1}));let calls=0;
 t.mock.method(globalThis,'fetch',async(_url:any,init:any)=>{calls++;const data=JSON.parse(JSON.parse(init.body).messages.at(-1).content);return provider({sentences:data.words.length>1?[{start:0,end:0},{start:1,end:data.words.length-1}]:[{start:0,end:0}]});});
 const result=await new AIService(()=>settings).organizeCaptions([{...row(joinCaptionWords(words),0,75),words}]);
 assert.ok(calls<=8,`${calls} calls`);assert.deepEqual(result.flatMap(c=>c.words),words);assert.ok(result.every(c=>c.words!.length<=60));
});

test('many overlong model spans share a bounded retry budget per window',async t=>{
 const words=Array.from({length:240},(_,i)=>({text:`w${i}`,start:i*20,end:i*20+1}));let calls=0;
 t.mock.method(globalThis,'fetch',async(_url:any,init:any)=>{calls++;const data=JSON.parse(JSON.parse(init.body).messages.at(-1).content);return provider({sentences:Array.from({length:Math.ceil(data.words.length/2)},(_,i)=>({start:i*2,end:Math.min(i*2+1,data.words.length-1)}))});});
 const result=await new AIService(()=>settings).organizeCaptions([{...row(joinCaptionWords(words),0,4800),words}]);
 assert.equal(calls,3,'One window plus at most two targeted semantic retries');assert.deepEqual(result.flatMap(c=>c.words),words);
 assert.ok(result.every(c=>readingSpanSeconds(c.words!,0,c.words!.length-1)<=15));
});

test('estimated display tails are evidence flags, not artificial hard-duration failures',async t=>{
 const words:CaptionWord[]=[{text:'Hello.',start:2,end:90,endEstimated:true,cueId:'display-1'}];
 let request:any;
 t.mock.method(globalThis,'fetch',async(_url:any,init:any)=>{request=JSON.parse(JSON.parse(init.body).messages.at(-1).content);return provider({sentences:[{start:0,end:0}]});});
 const result=await new AIService(()=>settings).organizeCaptions([{...row('Hello.',2,90),words}]);
 assert.equal(result.length,1);assert.deepEqual(result[0].words,words);assert.equal(request.words[0].endEstimated,true);
 assert.equal(readingSpanSeconds(words,0,0),0);
 assert.throws(()=>splitReadableBoundary([{...words[0],endEstimated:false}],{start:0,end:0},sentenceLimits()),/可信时间跨度/);
});

test('sentence diagnostics record actual request/response/validation, are detached and fail closed on archive errors',async t=>{
 const events:SentenceDiagnostic[]=[];let fetches=0,actualBody:any,defaults=0;
 const secretSettings={...settings,apiKey:'SYNTHETIC-SECRET-NOT-A-REAL-KEY'};
 t.mock.method(globalThis,'fetch',async(_url:any,init:any)=>{fetches++;actualBody=JSON.parse(init.body);return provider({sentences:[{start:0,end:1}]});});
 const ai=new AIService(()=>secretSettings,{onSentenceDiagnostic:()=>{defaults++;}});
 const result=await ai.organizeCaptions([row('Hello world.',0,1)],undefined,new Set(),event=>{events.push(structuredClone(event));if(event.response)(event.response as any).sentences=[];});
 assert.equal(result.length,1);assert.equal(defaults,0);
 assert.deepEqual(events.map(e=>e.kind),['request','response','validated','validated']);
 assert.equal(events.at(-1)!.reason,'reading-partition');
 assert.equal(events[0].request!.system,actualBody.messages[0].content);assert.deepEqual(events[0].request!.input,JSON.parse(actualBody.messages[1].content));
 assert.doesNotMatch(JSON.stringify(events),/SYNTHETIC-SECRET|Authorization|apiBaseUrl|127\.0\.0\.1/);
 await assert.rejects(ai.organizeCaptions([row('Hello world.',0,1)],undefined,new Set(),()=>{throw Error('archive full');}),/archive full/);
 assert.equal(fetches,1,'Archive failure before request cannot send a model call');
});

test('locally resynchronized intervals and their words survive organization and regeneration unchanged',async t=>{
 const adjusted={...row('Synchronized paragraph stays whole.',2,8,'adjusted'),timingAdjusted:true};
 t.mock.method(globalThis,'fetch',async()=>{throw Error('Protected row must not reach model');});
 const result=await new AIService(()=>settings).organizeCaptions([adjusted]);assert.deepEqual(result,[adjusted]);
 const fresh=row('one two three four five six',0,10,'fresh');
 const retained=retainProtectedCaptions([fresh],[adjusted]);assert.deepEqual(retained.find(c=>c.id==='adjusted'),adjusted);
});

test('manual and recording-linked spans keep exact IDs, translations and timing, including legacy overlaps',async t=>{
 const manual={...row('A hand corrected paragraph',4,8,'manual'),source:'manual' as const};
 const recorded=row('A recorded paragraph remains intact',10,14,'recorded');
 const overlapping=row('legacy overlapping row',7,9,'overlap');
 const source=[row('First line.',0,2,'first'),manual,overlapping,recorded,row('Final line.',15,17,'last')];
 t.mock.method(globalThis,'fetch',async(_url:any,init:any)=>{const input=JSON.parse(JSON.parse(init.body).messages.at(-1).content);assert.ok(['First line.','Final line.'].includes(input.words.map((w:any)=>w.text).join(' ')));return provider({sentences:[{start:0,end:input.words.length-1}]});});
 const result=await new AIService(()=>settings).organizeCaptions(source,undefined,new Set(['recorded']));
 for(const preserved of [manual,recorded,overlapping])assert.deepEqual(result.find(c=>c.id===preserved.id),preserved);
 assert.equal(result.length,5);
});

test('regeneration retains words outside protected intervals even when legacy IDs collide',()=>{
 const manual={...row('Hand corrected.',2,4,'manual'),source:'manual' as const};
 const fresh={...row('one two three four five six',0,6,'manual'),words:Array.from({length:6},(_,i)=>({text:['one','two','three','four','five','six'][i],start:i,end:i+1}))};
 const result=retainProtectedCaptions([fresh],[manual]);
 assert.deepEqual(result.map(c=>c.text),['one two','Hand corrected.','five six']);assert.deepEqual(result[1],manual);
});

test('late semantic responses after cancellation publish no partial English or false completion',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'tingju-sentence-cancel-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 let finish!:(rows:Caption[])=>void,started!:()=>void,organizingSignal:AbortSignal|undefined;const ready=new Promise<void>(r=>started=r);const published:Caption[][]=[],jobs:string[]=[];
 const service=new CaptionService({getSettings:()=>settings,workDir:directory,getTracks:async()=>[{baseUrl:'https://www.youtube.com/api/timedtext?v=fixture6745',languageCode:'en'}],fetchText:async()=>JSON.stringify({segments:[{start:0,end:6,text:'I like coffee She prefers tea'}]}),onJob:j=>jobs.push(j.status),onPartial:(_id,c)=>published.push(c),translate:async()=>{throw Error('Must not translate after cancellation');},organize:(rows,signal)=>new Promise(resolve=>{organizingSignal=signal;finish=()=>resolve(rows);started();})});
 const task=service.prepare('fixture6745'),rejected=assert.rejects(task,(e:any)=>e.name==='AbortError');await ready;service.cancel('BaW_jenozKc');assert.equal(organizingSignal?.aborted,false,'Recording another video must not cancel this job');service.cancel();finish([]);await rejected;
 assert.deepEqual(published,[]);assert.equal(jobs.at(-1),'cancelled');assert.ok(!jobs.includes('complete'));
});

test('persisted word timing provenance and speech voice IDs are validated and survive reload',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'tingju-sentence-state-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 const store=new LocalStore(directory),caption=row('Old cue timing',0,3);caption.words=wordsForCaption(caption);caption.sentenceVersion=1;
 const record=lesson([caption]);store.saveVideo(record);store.saveSettings({...store.getSettings(),speechVoiceId:'com.apple.voice.fixture'});
 const loaded=new LocalStore(directory);assert.deepEqual(loaded.getVideo(record.id),record);assert.equal(loaded.getSettings().speechVoiceId,'com.apple.voice.fixture');
 assert.throws(()=>store.saveSettings({...store.getSettings(),speechVoiceId:'x'.repeat(301)}));
 for(const bad of [{...caption,sentenceVersion:2},{...caption,words:[{text:caption.text,start:3,end:2}]},{...caption,words:[{text:'different',start:0,end:3}]},{...caption,words:[{text:caption.text,start:0,end:3,estimated:'yes'}]}])assert.throws(()=>validateVideo(lesson([bad as Caption])));
 assert.deepEqual(loaded.getVideo(record.id),record);
});

test('punctuation post-filter preserves ellipses, numbered items, multi-dot abbreviations, quotes and lowercase continuations',()=>{
 const sample='Step 1. In Jan. 2025, U.S. Ph.D. researchers at Yahoo! for AI waited... "Stop. Listen," she said. Then they left.';
 const tokens=sample.split(' ').map((text,i)=>({text,start:i*0.4,end:i*0.4+0.3,endEstimated:true}));
 const parts=separatePunctuatedSentences(tokens,[{start:0,end:tokens.length-1}]);
 const texts=parts.map(b=>joinCaptionWords(tokens.slice(b.start,b.end+1)));
 assert.deepEqual(texts,[
  'Step 1. In Jan. 2025, U.S. Ph.D. researchers at Yahoo! for AI waited... "Stop. Listen," she said.',
  'Then they left.'
 ]);
});

test('onset-only words keep pause null while exposing weak onsetGap/possiblePause cues, and a synthetic 8:55 span splits at clause comma',async t=>{
 const onsetWords:CaptionWord[]=[
  {text:'First',start:533.0,end:533.3,endEstimated:true,cueId:'c0'},
  {text:'trust.',start:533.3,end:534.697,endEstimated:true,cueId:'c0'},
  {text:'So',start:534.697,end:536.0,endEstimated:true,cueId:'c1'}
 ];
 let captured:any;
 t.mock.method(globalThis,'fetch',async(_url:any,init:any)=>{
  captured=JSON.parse(JSON.parse(init.body).messages.at(-1).content);
  return provider({sentences:[{start:0,end:1},{start:2,end:2}]});
 });
 await new AIService(()=>settings).organizeCaptions([{...row(joinCaptionWords(onsetWords),533,536),words:onsetWords}]);
 assert.equal(captured.words[2].pause,null,'Onset-only words never fabricate measured silence');
 assert.equal(captured.words[2].possiblePause,true);
 assert.equal(captured.words[2].onsetGap,1.397);

 // Synthetic 8:55 (534.697s) 41-word / 13.9s onset-span sentence:
 const span855:CaptionWord[]=[
  [534.697,'When'],[535.997,'we'],[535.997,'reached'],[536.497,'the'],[536.697,'meadow'],[537.097,'at'],[537.297,'dawn'],[537.397,'the'],
  [538.397,'guide'],[538.497,'used'],[538.697,'a'],[538.897,'narrow'],[539.097,'trail'],[539.297,'beside'],[539.597,'the'],[539.797,'creek'],
  [540.297,'that'],[541.097,'carries'],[541.397,'rainwater'],[541.597,'down'],[541.797,'the'],[542.197,'hill'],[542.397,'and'],
  [542.897,'we'],[543.497,'paused'],[543.697,'for'],[544.097,'a'],[544.297,'look'],[544.697,'at'],[544.797,'the'],[545.097,'bridge,'],
  [545.897,'then'],[545.997,'crossed'],[546.197,'into'],[547.197,'the'],[547.297,'orchard'],[547.697,'where'],[547.797,'the'],[547.997,'trees'],[548.297,'stood'],[548.597,'quietly.']
 ].map(([start,text],i,arr)=>({text:text as string,start:start as number,end:i+1<arr.length?Math.max((start as number)+0.05,arr[i+1][0] as number):550.697,endEstimated:true,cueId:'c855'}));
 assert.equal(exceedsSentenceLimit(span855,{start:0,end:span855.length-1},DEFAULT_SENTENCE_LIMITS),true);
 const parts=splitReadableBoundary(span855,{start:0,end:span855.length-1},DEFAULT_SENTENCE_LIMITS);
 assert.equal(parts.length,2);
 assert.equal(joinCaptionWords(span855.slice(parts[0].start,parts[0].end+1)).endsWith('look at the bridge,'),true);
 assert.equal(joinCaptionWords(span855.slice(parts[1].start,parts[1].end+1)),'then crossed into the orchard where the trees stood quietly.');
 assert.deepEqual(parts.flatMap(b=>span855.slice(b.start,b.end+1)),span855);
});
